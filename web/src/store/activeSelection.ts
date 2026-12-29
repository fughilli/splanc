/**
 * The lamp the user chose, kept where a killed browser can't lose it (soak finding F5).
 *
 * The active device used to live only in localStorage (`ledmapper.activeDevice`). Chrome
 * commits localStorage lazily: a write sits in the browser process for at least 5 s, and
 * longer once the page has written a lot (commits are rate-limited per hour; this app
 * rewrites its device list on every probe and welcome). `am force-stop`, the system
 * killing Chrome, or a crash drops whatever was not committed yet. In the soak the user
 * chose lamp A, Chrome was force-stopped 26 s later, and the app came back on lamp B, the
 * selection on disk from before.
 *
 * So every change of selection is ALSO written to IndexedDB at once, one small record in
 * its own transaction with durability "strict" (on disk when it completes; no debounce).
 * The record carries the lamp's MAC as well as its record id, so the selection follows the
 * lamp when its record id changes (a MAC merge, a record moved to its MAC id) even if the
 * device list the id lives in was itself lost with the uncommitted localStorage.
 *
 * On startup {@link loadSelection} takes the newest of the IndexedDB record, the
 * localStorage copy of it, and (older installs) the bare `ledmapper.activeDevice` id.
 */

/** One saved choice: who, and when (ms; strictly increasing within a page). */
export interface ActiveSelection {
  /** The device record id; null = the user disconnected (nothing to reconnect to). */
  id: string | null;
  /** The lamp's hardware MAC when known ("" until its first welcome). */
  mac: string;
  /** Its display name and address when chosen (for the log; never used to pick a lamp). */
  label: string;
  url: string;
  /** The last address of a lamp saved under its own name (KnownDevice.lastAddr), "" else. */
  lastAddr: string;
  at: number;
}

/** localStorage copy of the record (synchronous, but not durable on its own). */
export const SELECTION_KEY = "ledmapper.activeSelection";
/** The pre-F5 bare active id (still written: the soak harness and older code read it). */
const LEGACY_ACTIVE_KEY = "ledmapper.activeDevice";

const DB_NAME = "splanc-selection";
const DB_VERSION = 1;
const STORE = "activeSelection";
const RECORD_ID = "active";

let lastAt = 0;
let dbp: Promise<IDBDatabase> | null = null;
/** Writes in issue order (IndexedDB orders overlapping readwrite transactions too). */
let chain: Promise<void> = Promise.resolve();

function stamp(): number {
  lastAt = Math.max(Date.now(), lastAt + 1);
  return lastAt;
}

function db(): Promise<IDBDatabase> {
  if (dbp === null) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    dbp.catch(() => (dbp = null));
  }
  return dbp;
}

function hasIdb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function idbPut(sel: ActiveSelection): Promise<void> {
  return db().then(
    (d) =>
      new Promise<void>((resolve, reject) => {
        // "strict": the record is flushed to disk before `complete` fires. One tiny write
        // per user choice, so the cost doesn't matter; losing it does.
        const t = d.transaction([STORE], "readwrite", { durability: "strict" });
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
        t.objectStore(STORE).put({ id: RECORD_ID, sel });
      }),
  );
}

function idbGet(): Promise<ActiveSelection | null> {
  return db().then(
    (d) =>
      new Promise<ActiveSelection | null>((resolve, reject) => {
        const t = d.transaction([STORE], "readonly");
        const r = t.objectStore(STORE).get(RECORD_ID) as IDBRequest<{ sel?: unknown } | undefined>;
        t.oncomplete = () => resolve(sanitize(r.result?.sel));
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

function sanitize(v: unknown): ActiveSelection | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o["at"] !== "number" || !Number.isFinite(o["at"])) return null;
  if (o["id"] !== null && typeof o["id"] !== "string") return null;
  const str = (k: string): string => (typeof o[k] === "string" ? (o[k] as string) : "");
  return { id: (o["id"] as string | null) || null, mac: str("mac"), label: str("label"), url: str("url"), lastAddr: str("lastAddr"), at: o["at"] as number };
}

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Save the user's choice now: synchronously to localStorage (what this page reads back
 * at once) and, without waiting, durably to IndexedDB. The returned promise settles when
 * the durable write has completed (or failed: then only the localStorage copy remains).
 */
export function saveSelection(s: { id: string | null; mac?: string; label?: string; url?: string; lastAddr?: string }): Promise<void> {
  const sel: ActiveSelection = { id: s.id, mac: s.mac ?? "", label: s.label ?? "", url: s.url ?? "", lastAddr: s.lastAddr ?? "", at: stamp() };
  try {
    localStorage.setItem(SELECTION_KEY, JSON.stringify(sel));
  } catch {
    /* the durable copy below still goes */
  }
  if (!hasIdb()) return Promise.resolve();
  chain = chain.then(() => idbPut(sel)).catch(() => undefined);
  return chain;
}

/** The selection as last saved in this page (localStorage copy), or null. */
export function currentSelection(): ActiveSelection | null {
  try {
    return sanitize(JSON.parse(lsGet(SELECTION_KEY) ?? "null"));
  } catch {
    return null;
  }
}

/** Every durable write issued so far has settled (tests; a page about to go away). */
export function selectionSettled(): Promise<void> {
  return chain;
}

/** Where a loaded selection came from (logged on restore). */
export type SelectionSource = "idb" | "localStorage" | "legacy" | "none";

/**
 * The newest saved choice at startup: the IndexedDB record, its localStorage copy, or an
 * older install's bare active id (dated 0, so any record outranks it).
 */
export async function loadSelection(): Promise<{ sel: ActiveSelection | null; source: SelectionSource }> {
  let durable: ActiveSelection | null = null;
  if (hasIdb()) {
    try {
      durable = await idbGet();
    } catch {
      durable = null;
    }
  }
  const local = currentSelection();
  const legacyId = lsGet(LEGACY_ACTIVE_KEY);
  const legacy: ActiveSelection | null = legacyId ? { id: legacyId, mac: "", label: "", url: "", lastAddr: "", at: 0 } : null;
  let best: { sel: ActiveSelection | null; source: SelectionSource } = { sel: null, source: "none" };
  for (const [sel, source] of [
    [legacy, "legacy"],
    [local, "localStorage"],
    [durable, "idb"],
  ] as const) {
    // Ties go to the later entry (the durable record).
    if (sel && (best.sel === null || sel.at >= best.sel.at)) best = { sel, source };
  }
  if (best.sel) lastAt = Math.max(lastAt, best.sel.at);
  return best;
}
