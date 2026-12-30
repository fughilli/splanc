/**
 * The scenes this phone keeps (docs/design/mesh-messaging.md §4, desk D-956): which library
 * effect each lamp set of a mesh shows, cued on every lamp from one instant. A record names
 * library effects (store/effectStore ids); Save compiles them and stores each on every lamp
 * under its short `sc<fnv8>` id (net/scenes.ts sceneEffectId), so the wire scene is built at
 * save time (sceneDefFor) and the ids it used are kept for the cue screens.
 *
 * Lamp sets are named per mesh: a name, the mesh group id it is on the wire (1..255) and
 * its lamps (mesh nodes). The lamps learn their sets from the gateway (net/meshAdmin.ts
 * assignGroups); `applied` remembers what each lamp was last given, so Save sends only
 * the lamps whose sets changed (pendingGroupChanges).
 *
 * Persisted in its own IndexedDB database (`splanc-scenes`), so it never joins the shared
 * `ledmapper` DB's version coordination (as store/deviceEvents.ts); an in-memory backend
 * where IndexedDB is missing (node:test, private windows). The model helpers are pure.
 */

import { SCENE_LIMITS, sceneProblem, sceneSlug, type SceneDef, type SceneEntryDef } from "../net/scenes";

/** Who an entry is for. */
export type SceneTarget =
  /** A named lamp set (its mesh group id). */
  | { kind: "set"; set: number }
  /** Lamps picked one by one (mesh nodes). */
  | { kind: "nodes"; nodes: number[] }
  /** Every lamp an earlier entry didn't name. */
  | { kind: "rest" };

export interface SceneEntryRecord {
  target: SceneTarget;
  /** A library effect (store/effectStore id); "" until one is picked. */
  effect: string;
  /** The crossfade to it, ms (0 = a cut). */
  transitionMs: number;
  /** 0..1; 0 = leave the lamp's brightness alone. */
  brightness: number;
}

export interface SceneRecord {
  /** The scene id on the wire (1..24 bytes, from the name). */
  id: string;
  name: string;
  /** The mesh it is for (MeshState.meshId); 0 = a lamp in no mesh. */
  meshId: number;
  entries: SceneEntryRecord[];
  createdAt: string;
  updatedAt: string;
  /** Last saved to the lamps: when, and the stored id each library effect got. */
  saved?: { at: string; effectIds: Record<string, string> };
}

export interface LampSet {
  /** The mesh group id (1..255). */
  id: number;
  name: string;
  nodes: number[];
}

/** One mesh's lamp sets. */
export interface LampSetBook {
  meshId: number;
  sets: LampSet[];
  /** Lamp names as last seen (node, decimal -> name): entries that pick lamps still read
   * well with the mesh out of reach. */
  names: Record<string, string>;
  /** The sets each lamp was last given (node -> group ids). */
  applied: Record<string, number[]>;
}

/** A lamp is in at most this many sets (the firmware's MeshAssignGroups list). */
export const MAX_SETS_PER_LAMP = 8;

/** The stand-in id the size check uses before the effects are compiled: the same length as
 * a real `sc<fnv8>`, so the encoded size it measures is the one the lamps get. */
const PLACEHOLDER_EFFECT_ID = "sc00000000";

// ---- the model (pure) ---------------------------------------------------------------

export function emptyBook(meshId: number): LampSetBook {
  return { meshId, sets: [], names: {}, applied: {} };
}

/** A new scene: one "everyone" entry with no effect yet, a 1.5 s crossfade. */
export function newScene(name: string, meshId: number, taken: Iterable<string>, nowIso = new Date().toISOString()): SceneRecord {
  return {
    id: sceneSlug(name || "scene", taken),
    name,
    meshId,
    entries: [newSceneEntry({ kind: "rest" })],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function newSceneEntry(target: SceneTarget, effect = ""): SceneEntryRecord {
  return { target, effect, transitionMs: 1500, brightness: 0 };
}

/** The lowest mesh group id no set of this mesh uses (0 = none free). */
export function nextLampSetId(book: Pick<LampSetBook, "sets">): number {
  const used = new Set(book.sets.map((s) => s.id));
  for (let i = 1; i <= 255; i++) if (!used.has(i)) return i;
  return 0;
}

/** The sets a lamp is in (group ids, ascending). */
export function groupsOf(node: number, sets: readonly LampSet[]): number[] {
  return sets
    .filter((s) => s.nodes.includes(node))
    .map((s) => s.id)
    .sort((a, b) => a - b);
}

/** Lamps whose sets differ from what they were last given (a lamp dropped from every set
 * is given [] once). */
export function pendingGroupChanges(book: LampSetBook): { node: number; groups: number[] }[] {
  const nodes = new Set<number>();
  for (const s of book.sets) for (const n of s.nodes) nodes.add(n);
  for (const k of Object.keys(book.applied)) nodes.add(Number(k));
  const out: { node: number; groups: number[] }[] = [];
  for (const node of [...nodes].sort((a, b) => a - b)) {
    const groups = groupsOf(node, book.sets);
    const had = book.applied[String(node)] ?? [];
    if (groups.length === had.length && groups.every((g, i) => g === had[i])) continue;
    out.push({ node, groups });
  }
  return out;
}

/** Why the lamp sets can't be given to the lamps, or null. */
export function lampSetProblem(book: Pick<LampSetBook, "sets">): string | null {
  const names = new Set<string>();
  for (const s of book.sets) {
    if (!s.name.trim()) return "a lamp set needs a name";
    const k = s.name.trim().toLowerCase();
    if (names.has(k)) return `two lamp sets are called “${s.name.trim()}”`;
    names.add(k);
    if (!(Number.isInteger(s.id) && s.id >= 1 && s.id <= 255)) return `lamp set “${s.name}” has no free number`;
  }
  const counts = new Map<number, number>();
  for (const s of book.sets) for (const n of s.nodes) counts.set(n, (counts.get(n) ?? 0) + 1);
  for (const [, c] of counts) if (c > MAX_SETS_PER_LAMP) return `a lamp can be in at most ${MAX_SETS_PER_LAMP} lamp sets`;
  return null;
}

/** The wire scene: each entry's target, and its effect as the stored id `effectIds` maps
 * its library effect to. */
export function sceneDefFor(rec: SceneRecord, effectIds: (libraryId: string) => string): SceneDef {
  return {
    id: rec.id,
    name: rec.name,
    entries: rec.entries.map((e): SceneEntryDef => {
      const t = e.target;
      return {
        ...(t.kind === "set" ? { lampSet: t.set } : {}),
        ...(t.kind === "nodes" ? { nodes: [...t.nodes] } : {}),
        effectId: effectIds(e.effect),
        ...(e.transitionMs > 0 ? { transitionMs: Math.round(e.transitionMs) } : {}),
        ...(e.brightness > 0 ? { brightness: e.brightness } : {}),
      };
    }),
  };
}

/** Why the scene can't be saved yet (shown inline in the editor), or null. The app's own
 * rules first (an entry with no effect or no lamps, a set that is gone, an "everyone else"
 * that hides the entries after it), then the firmware's (net/scenes.ts sceneProblem). */
export function sceneDraftProblem(rec: SceneRecord, book: Pick<LampSetBook, "sets"> | null): string | null {
  if (!rec.name.trim()) return "give the scene a name";
  if (rec.entries.length === 0) return "add at least one entry";
  if (rec.entries.length > SCENE_LIMITS.entries) return `a scene has at most ${SCENE_LIMITS.entries} entries`;
  for (const [i, e] of rec.entries.entries()) {
    const at = `entry ${i + 1}`;
    if (!e.effect) return `${at}: pick an effect`;
    if (e.target.kind === "set") {
      const set = e.target.set;
      if (!book?.sets.some((s) => s.id === set)) return `${at}: its lamp set is gone; pick the lamps again`;
    }
    if (e.target.kind === "nodes" && e.target.nodes.length === 0) return `${at}: pick at least one lamp`;
    if (e.target.kind === "rest" && i < rec.entries.length - 1) {
      return `${at} is for everyone else, so the entries after it never show; move it last`;
    }
  }
  const p = sceneProblem(sceneDefFor(rec, () => PLACEHOLDER_EFFECT_ID));
  return p ? p.replace(/^a scene/, "the scene") : null;
}

/** "Lamp set Stage", "Lamp A, Lamp B", "Everyone else" ("Everyone" when it is the only one). */
export function targetWords(
  t: SceneTarget,
  book: Pick<LampSetBook, "sets"> | null,
  lampName: (node: number) => string,
  only = false,
): string {
  switch (t.kind) {
    case "set": {
      const s = book?.sets.find((x) => x.id === t.set);
      return s ? `Lamp set ${s.name}` : "A lamp set that is gone";
    }
    case "nodes":
      return t.nodes.length === 0 ? "No lamps picked" : t.nodes.map(lampName).join(", ");
    case "rest":
      return only ? "Every lamp" : "Everyone else";
  }
}

/** The scene list's detail line: "3 entries · Embers, Aurora, Calm blue". */
export function sceneDetail(rec: Pick<SceneRecord, "entries">, effectName: (id: string) => string | undefined): string {
  const n = rec.entries.length;
  const names = [...new Set(rec.entries.map((e) => (e.effect ? effectName(e.effect) ?? "a missing effect" : "no effect yet")))];
  return `${n} ${n === 1 ? "entry" : "entries"} · ${names.join(", ")}`;
}

/** The stored id a scene cue shows for one library effect, when it was saved. */
export function storedIdOf(rec: SceneRecord, libraryId: string): string | undefined {
  return rec.saved?.effectIds[libraryId];
}

/** Changed since its last save (or never saved). */
export function sceneUnsaved(rec: SceneRecord): boolean {
  return !rec.saved || rec.saved.at < rec.updatedAt;
}

// ---- storage ------------------------------------------------------------------------

export interface SceneBackend {
  scenes(): Promise<SceneRecord[]>;
  putScene(s: SceneRecord): Promise<void>;
  deleteScene(id: string): Promise<void>;
  books(): Promise<LampSetBook[]>;
  putBook(b: LampSetBook): Promise<void>;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function memorySceneBackend(): SceneBackend {
  const scenes = new Map<string, SceneRecord>();
  const books = new Map<number, LampSetBook>();
  return {
    scenes: async () => [...scenes.values()].map(clone),
    putScene: async (s) => void scenes.set(s.id, clone(s)),
    deleteScene: async (id) => void scenes.delete(id),
    books: async () => [...books.values()].map(clone),
    putBook: async (b) => void books.set(b.meshId, clone(b)),
  };
}

const DB_NAME = "splanc-scenes";
const SCENES = "scenes";
const BOOKS = "lampsets";

export function idbSceneBackend(): SceneBackend {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> =>
    (dbp ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(SCENES)) d.createObjectStore(SCENES, { keyPath: "id" });
        if (!d.objectStoreNames.contains(BOOKS)) d.createObjectStore(BOOKS, { keyPath: "meshId" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = <T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
    db().then(
      (d) =>
        new Promise<T>((resolve, reject) => {
          const tx = d.transaction([store], mode);
          const req = fn(tx.objectStore(store));
          tx.oncomplete = () => resolve(req.result as T);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        }),
    );
  return {
    scenes: () => run<SceneRecord[]>(SCENES, "readonly", (s) => s.getAll()),
    putScene: async (v) => void (await run(SCENES, "readwrite", (s) => s.put(clone(v)))),
    deleteScene: async (id) => void (await run(SCENES, "readwrite", (s) => s.delete(id))),
    books: () => run<LampSetBook[]>(BOOKS, "readonly", (s) => s.getAll()),
    putBook: async (v) => void (await run(BOOKS, "readwrite", (s) => s.put(clone(v)))),
  };
}

type Listener = () => void;

export class SceneStore {
  private readonly listeners = new Set<Listener>();

  constructor(private readonly backend: SceneBackend) {}

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /** Every scene (or one mesh's), by name. Never throws (storage errors: none). */
  async list(meshId?: number): Promise<SceneRecord[]> {
    let all: SceneRecord[];
    try {
      all = await this.backend.scenes();
    } catch {
      return [];
    }
    return all.filter((s) => meshId === undefined || s.meshId === meshId).sort((a, b) => a.name.localeCompare(b.name));
  }

  async get(id: string): Promise<SceneRecord | undefined> {
    return (await this.list()).find((s) => s.id === id);
  }

  /** Keep `s` (replacing one with its id); stamps updatedAt unless `keepStamp`. */
  async put(s: SceneRecord, opts: { keepStamp?: boolean; nowIso?: string } = {}): Promise<SceneRecord> {
    const rec = opts.keepStamp ? clone(s) : { ...clone(s), updatedAt: opts.nowIso ?? new Date().toISOString() };
    await this.backend.putScene(rec);
    this.emit();
    return rec;
  }

  /** Mark `s` saved to the lamps with the stored ids its effects got. */
  async markSaved(s: SceneRecord, effectIds: Record<string, string>, nowIso = new Date().toISOString()): Promise<SceneRecord> {
    const rec: SceneRecord = { ...clone(s), updatedAt: s.updatedAt <= nowIso ? s.updatedAt : nowIso, saved: { at: nowIso, effectIds: { ...effectIds } } };
    await this.backend.putScene(rec);
    this.emit();
    return rec;
  }

  async remove(id: string): Promise<void> {
    await this.backend.deleteScene(id);
    this.emit();
  }

  /** One mesh's lamp sets (an empty book when none yet). */
  async book(meshId: number): Promise<LampSetBook> {
    try {
      const b = (await this.backend.books()).find((x) => x.meshId === meshId);
      return b ? { ...emptyBook(meshId), ...b } : emptyBook(meshId);
    } catch {
      return emptyBook(meshId);
    }
  }

  async putBook(b: LampSetBook): Promise<void> {
    await this.backend.putBook(b);
    this.emit();
  }

  /** Record that `node` now holds `groups` (assignGroups succeeded). */
  async markApplied(meshId: number, node: number, groups: readonly number[]): Promise<void> {
    const b = await this.book(meshId);
    b.applied[String(node)] = [...groups];
    if (groups.length === 0) delete b.applied[String(node)];
    await this.putBook(b);
  }
}

export const sceneStore = new SceneStore(typeof indexedDB !== "undefined" ? idbSceneBackend() : memorySceneBackend());
