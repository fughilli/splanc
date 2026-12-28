/**
 * Field capture sessions on the phone (IndexedDB): the session's metadata, and its
 * fixtures' recordings as chunks appended every few seconds while it runs, so a crash or
 * a killed tab loses seconds, not the night. Export assembles one .tar of Blobs without
 * reading them into memory (net/fieldCapture.ts: tarParts).
 */

import { mulawWavHeader, safeName, tarParts, type TarFile } from "../net/fieldCapture";

const DB_NAME = "splanc-fieldcapture";
const DB_VERSION = 1;
const SESSIONS = "sessions";
const CHUNKS = "chunks";

export interface FieldBoardMeta {
  key: string;
  name: string;
  samples: number;
  gaps: number;
  lostSamples: number;
  beats: number;
}

export interface FieldSessionMeta {
  id: string;
  startedAt: string;
  /** null while recording (or if the app died mid-session: still exportable). */
  endedAt: string | null;
  label: string;
  boards: FieldBoardMeta[];
  /** Audio + event bytes stored. */
  bytes: number;
  rateHz: number;
  marks: { rx: number; label: string }[];
}

interface Chunk {
  id?: number;
  session: string;
  board: string;
  audio: Blob;
  events: Blob;
}

/** A byte array as a Blob part (TS's lib types reject a Uint8Array<ArrayBufferLike>). */
function bytes_(b: Uint8Array): BlobPart {
  return b as unknown as BlobPart;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

class FieldCaptureStore {
  private dbp: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (this.dbp === null) {
      this.dbp = new Promise((resolve, reject) => {
        const r = indexedDB.open(DB_NAME, DB_VERSION);
        r.onupgradeneeded = () => {
          const db = r.result;
          if (!db.objectStoreNames.contains(SESSIONS)) db.createObjectStore(SESSIONS, { keyPath: "id" });
          if (!db.objectStoreNames.contains(CHUNKS)) {
            db.createObjectStore(CHUNKS, { keyPath: "id", autoIncrement: true }).createIndex("session", "session");
          }
        };
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    }
    return this.dbp;
  }

  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore, c: IDBObjectStore) => Promise<T> | T): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction([SESSIONS, CHUNKS], mode);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
      Promise.resolve(fn(tx.objectStore(SESSIONS), tx.objectStore(CHUNKS)))
        .then((r) => (result = r))
        .catch(reject);
    });
  }

  async put(meta: FieldSessionMeta): Promise<void> {
    await this.tx("readwrite", (s) => {
      s.put(meta);
    });
  }

  /** Append one fixture's audio + event lines (in recording order). */
  async append(session: string, board: string, audio: Uint8Array, events: string): Promise<void> {
    if (audio.length === 0 && events.length === 0) return;
    const c: Chunk = {
      session,
      board,
      audio: new Blob([audio as unknown as BlobPart]),
      events: new Blob([events]),
    };
    await this.tx("readwrite", (_s, ch) => {
      ch.add(c);
    });
  }

  async list(): Promise<FieldSessionMeta[]> {
    const all = await this.tx("readonly", (s) => req(s.getAll() as IDBRequest<FieldSessionMeta[]>));
    return all.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async delete(id: string): Promise<void> {
    await this.tx("readwrite", async (s, ch) => {
      s.delete(id);
      const keys = await req(ch.index("session").getAllKeys(id));
      for (const k of keys) ch.delete(k);
    });
  }

  /** The session as one .tar: per fixture `<name>.wav` + `<name>.jsonl`, and session.json. */
  async exportTar(id: string): Promise<{ blob: Blob; name: string }> {
    const meta = await this.tx("readonly", (s) => req(s.get(id) as IDBRequest<FieldSessionMeta | undefined>));
    if (!meta) throw new Error("no such capture");
    const chunks = await this.tx("readonly", (_s, ch) => req(ch.index("session").getAll(id) as IDBRequest<Chunk[]>));
    chunks.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
    const files: TarFile[] = [];
    const used = new Set<string>();
    for (const b of meta.boards) {
      let base = safeName(b.name);
      for (let i = 2; used.has(base); i++) base = `${safeName(b.name)}-${i}`;
      used.add(base);
      const mine = chunks.filter((c) => c.board === b.key);
      const audio = mine.map((c) => c.audio);
      const bytes = audio.reduce((a, x) => a + x.size, 0);
      // RIFF chunks are word-aligned: an odd data chunk gets a pad byte after it.
      const pad: BlobPart[] = bytes & 1 ? [bytes_(new Uint8Array(1))] : [];
      files.push({ name: `${base}.wav`, parts: [bytes_(mulawWavHeader(bytes, meta.rateHz)), ...audio, ...pad], size: 58 + bytes + pad.length });
      const ev = mine.map((c) => c.events);
      files.push({ name: `${base}.jsonl`, parts: ev, size: ev.reduce((a, x) => a + x.size, 0) });
    }
    const manifest = new TextEncoder().encode(JSON.stringify({ ...meta, format: "splanc-field-capture/1" }, null, 1));
    files.push({ name: "session.json", parts: [bytes_(manifest)], size: manifest.length });
    const stamp = meta.startedAt.replace(/[:.]/g, "-").replace(/-\d+Z$/, "Z");
    const name = `splanc-capture-${safeName(meta.label) !== "fixture" ? `${safeName(meta.label)}-` : ""}${stamp}.tar`;
    return { blob: new Blob(tarParts(files), { type: "application/x-tar" }), name };
  }
}

export const fieldCaptureStore = new FieldCaptureStore();
