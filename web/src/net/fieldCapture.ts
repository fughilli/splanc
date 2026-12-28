/**
 * Field capture: record what one or more fixtures hear and how their beat nodes behave,
 * for replay and debugging off the venue (the app's Field capture screen).
 *
 * Per fixture, from its telemetry pushes (subscribe_telemetry with pcm + beat_hz):
 * - **Audio:** the microphone as the analyser hears it (16 kHz mono, G.711 mu-law, exactly
 *   the bytes the fixture sent). Samples the link lost are filled with silence so the file
 *   keeps the fixture's timeline; each fill is logged.
 * - **Events** (JSON lines, `k` = kind): `beat` (the BeatDebug view), `pcm` (once a second:
 *   the byte offset in the audio, the fixture's sample index and its mesh time, to align
 *   fixtures), `gap`, `restart` (the stream began again: a reconnect), `link` (connected /
 *   lost / subscribed), `mark` (the user's markers, on every fixture at once). Every line
 *   has `rx`: the phone's clock (ms since the session started).
 *
 * Export: one uncompressed .tar per session: per fixture `<name>.wav` (mu-law WAV, format
 * 7) and `<name>.jsonl`, plus `session.json`.
 */

import type { BeatDebugMessage } from "./proto";
import type { PcmPush } from "./client";

/** G.711 mu-law silence. */
const MULAW_SILENCE = 0xff;
/** A gap longer than this is not filled (a fixture that was away for minutes): the audio
 * jumps, and the `gap` event says by how much. */
const MAX_FILL_SAMPLES = 16_000 * 30;

export interface TrackStats {
  /** Audio bytes (= samples) recorded, fills included. */
  samples: number;
  gaps: number;
  lostSamples: number;
  restarts: number;
  beats: number;
  /** The newest beat view (live display). */
  lastBeat: BeatDebugMessage | null;
  /** rx of the newest push of any kind, ms. */
  lastRx: number;
}

/** One fixture's recording in memory until the next {@link BoardTrack.drain}. */
export class BoardTrack {
  private audio: Uint8Array[] = [];
  private events: string[] = [];
  /** The fixture's next sample index (-1: none yet). */
  private next = -1;
  private lastPcmLog = -Infinity;
  readonly stats: TrackStats = { samples: 0, gaps: 0, lostSamples: 0, restarts: 0, beats: 0, lastBeat: null, lastRx: 0 };

  constructor(readonly key: string, readonly name: string) {}

  private event(rx: number, k: string, body: Record<string, unknown>): void {
    this.events.push(JSON.stringify({ rx: Math.round(rx), k, ...body }));
  }

  onPcm(p: PcmPush, rx: number): void {
    this.stats.lastRx = rx;
    if (this.next >= 0 && p.first < this.next - p.mulaw.length) {
      // The index went backwards: the fixture started a new stream (a resubscribe).
      this.stats.restarts++;
      this.event(rx, "restart", { at: this.stats.samples, from: this.next, first: p.first });
      this.next = p.first;
    }
    if (this.next < 0) this.next = p.first;
    let skip = 0;
    if (p.first > this.next) {
      const lost = p.first - this.next;
      this.stats.gaps++;
      this.stats.lostSamples += lost;
      const fill = Math.min(lost, MAX_FILL_SAMPLES);
      this.event(rx, "gap", { at: this.stats.samples, lost, filled: fill });
      if (fill > 0) this.pushAudio(new Uint8Array(fill).fill(MULAW_SILENCE));
    } else if (p.first < this.next) {
      skip = this.next - p.first; // overlap (a resent push)
    }
    if (skip < p.mulaw.length) {
      if (rx - this.lastPcmLog >= 1000) {
        this.lastPcmLog = rx;
        this.event(rx, "pcm", {
          at: this.stats.samples,
          first: p.first + skip,
          rate: p.rateHz,
          ...(p.tMeshUs !== null ? { t_mesh_us: p.tMeshUs + Math.round(((skip * 1e6) / p.rateHz)) } : {}),
        });
      }
      this.pushAudio(p.mulaw.subarray(skip));
    }
    this.next = Math.max(this.next, p.first + p.mulaw.length);
  }

  private pushAudio(b: Uint8Array): void {
    this.audio.push(b.slice());
    this.stats.samples += b.length;
  }

  onBeat(m: BeatDebugMessage, rx: number): void {
    this.stats.lastRx = rx;
    this.stats.beats++;
    this.stats.lastBeat = m;
    const { type: _t, ...body } = m;
    this.event(rx, "beat", body);
  }

  link(rx: number, state: string, detail: Record<string, unknown> = {}): void {
    this.event(rx, "link", { state, ...detail });
  }

  mark(rx: number, label: string): void {
    this.event(rx, "mark", { label, at: this.stats.samples });
  }

  /** Everything recorded since the last drain (for the store), and forget it. */
  drain(): { audio: Uint8Array; events: string } {
    const n = this.audio.reduce((a, b) => a + b.length, 0);
    const audio = new Uint8Array(n);
    let at = 0;
    for (const b of this.audio) {
      audio.set(b, at);
      at += b.length;
    }
    const events = this.events.length > 0 ? this.events.join("\n") + "\n" : "";
    this.audio = [];
    this.events = [];
    return { audio, events };
  }
}

/** A WAV header for `bytes` of 8-bit G.711 mu-law (WAVE_FORMAT_MULAW = 7) at `rateHz`. */
export function mulawWavHeader(bytes: number, rateHz: number): Uint8Array {
  const h = new Uint8Array(58);
  const dv = new DataView(h.buffer);
  const tag = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) h[at + i] = s.charCodeAt(i);
  };
  tag(0, "RIFF");
  dv.setUint32(4, 50 + bytes + (bytes & 1), true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  dv.setUint32(16, 18, true);
  dv.setUint16(20, 7, true); // mu-law
  dv.setUint16(22, 1, true);
  dv.setUint32(24, rateHz, true);
  dv.setUint32(28, rateHz, true);
  dv.setUint16(32, 1, true);
  dv.setUint16(34, 8, true);
  dv.setUint16(36, 0, true); // cbSize
  tag(38, "fact");
  dv.setUint32(42, 4, true);
  dv.setUint32(46, bytes, true);
  tag(50, "data");
  dv.setUint32(54, bytes, true);
  return h;
}

/** A file for {@link tarParts}: its parts (Blobs stay on disk until read) and total size. */
export interface TarFile {
  name: string;
  parts: BlobPart[];
  size: number;
}

/** A POSIX ustar archive of `files`, as Blob parts (nothing is copied). */
export function tarParts(files: TarFile[], mtimeS = Math.floor(Date.now() / 1000)): BlobPart[] {
  const out: BlobPart[] = [];
  for (const f of files) {
    const h = new Uint8Array(512);
    const put = (at: number, len: number, s: string): void => {
      for (let i = 0; i < Math.min(len, s.length); i++) h[at + i] = s.charCodeAt(i) & 0x7f;
    };
    const oct = (at: number, len: number, v: number): void => put(at, len - 1, v.toString(8).padStart(len - 1, "0"));
    put(0, 100, f.name);
    oct(100, 8, 0o644);
    oct(108, 8, 0);
    oct(116, 8, 0);
    oct(124, 12, f.size);
    oct(136, 12, mtimeS);
    put(148, 8, "        ");
    h[156] = "0".charCodeAt(0);
    put(257, 6, "ustar");
    put(263, 2, "00");
    let sum = 0;
    for (const b of h) sum += b;
    put(148, 7, sum.toString(8).padStart(6, "0") + "\0");
    out.push(h as unknown as BlobPart, ...f.parts);
    const pad = (512 - (f.size % 512)) % 512;
    if (pad) out.push(new Uint8Array(pad) as unknown as BlobPart);
  }
  out.push(new Uint8Array(1024) as unknown as BlobPart);
  return out;
}

/** A file-name-safe version of a fixture's name. */
export function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "fixture";
}
