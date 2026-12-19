/**
 * The effect-preview thumbnail cache (FUG-80, #724): poster + loop frames per
 * effect in their own IndexedDB database, so they never entangle the shared
 * `ledmapper` DB's version dance (mapStore + effectStore both own that one).
 * Content keys, engine ids and the LRU policy live in fx/thumbnailKey.ts.
 */

import { selectThumbnailEvictions, THUMBNAIL_TOUCH_MS } from "../fx/thumbnailKey";

const DB_NAME = "ledmapper_fxpreview";
// v2 (#724): library thumbnails. v3: thumbnail last-used metadata for LRU.
// v4: the old 30 s webm clip store ("previews") is deleted, freeing its space.
const DB_VERSION = 4;
const OLD_CLIPS = "previews";
const THUMBNAILS = "thumbnails";
/** {id, usedAt, bytes} per thumbnail: eviction reads this, never the images. */
const THUMB_META = "thumbmeta";

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (dbp === null) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (d.objectStoreNames.contains(OLD_CLIPS)) d.deleteObjectStore(OLD_CLIPS);
        if (!d.objectStoreNames.contains(THUMBNAILS)) {
          d.createObjectStore(THUMBNAILS, { keyPath: "id" }).createIndex("createdAt", "createdAt");
        } else if (req.transaction && !d.objectStoreNames.contains(THUMB_META)) {
          // v2 records predate the hashed key (thumbnailKey.ts): none would hit.
          req.transaction.objectStore(THUMBNAILS).clear();
        }
        if (!d.objectStoreNames.contains(THUMB_META)) {
          d.createObjectStore(THUMB_META, { keyPath: "id" }).createIndex("usedAt", "usedAt");
        }
      };
      req.onsuccess = () => {
        const opened = req.result;
        opened.onversionchange = () => {
          opened.close();
          dbp = null;
        };
        dbp = Promise.resolve(opened);
        resolve(opened);
      };
      req.onblocked = () => reject(new Error("A previous tab has the preview cache open"));
      req.onerror = () => {
        dbp = null;
        reject(req.error);
      };
    });
  }
  return dbp;
}

function reqP<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function tx<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore, t: IDBTransaction) => Promise<T> | T,
  store: string | string[] = THUMBNAILS,
): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(store, mode);
        let result: T;
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
        Promise.resolve(fn(t.objectStore(typeof store === "string" ? store : store[0]!), t))
          .then((r) => (result = r))
          .catch(reject);
      }),
  );
}

interface ThumbnailRecord {
  id: string;
  /** Content key (fx/thumbnailKey.ts thumbnailKey). */
  key: string;
  /** Engine id the frames were rendered with (fx/thumbnailKey.ts). */
  engine?: string;
  createdAt: number;
  poster: ArrayBuffer;
  // Undefined means only a still was requested. Null is a verified static effect.
  loop: ArrayBuffer | null | undefined;
}

interface ThumbnailMetaRecord {
  id: string;
  usedAt: number;
  bytes: number;
}

export interface CachedThumbnail {
  poster: Blob;
  loop: Blob | null | undefined;
  engine: string | undefined;
}

/** Library thumbnails, one per effect, persisted with LRU eviction by last use
 * and a byte + entry cap (fx/thumbnailKey.ts selectThumbnailEvictions). */
export const thumbnailCache = {
  async empty(): Promise<boolean> {
    try {
      return !(await tx("readonly", (store) => reqP(store.count()), THUMBNAILS));
    } catch {
      return false;
    }
  },

  async get(id: string, key: string): Promise<CachedThumbnail | undefined> {
    try {
      const record = await tx("readonly", (store) => reqP<ThumbnailRecord | undefined>(store.get(id)), THUMBNAILS);
      if (!record || record.key !== key) return;
      void touchThumbnail(id, record);
      return {
        poster: new Blob([record.poster], { type: "image/png" }),
        loop: record.loop ? new Blob([record.loop], { type: "image/png" }) : record.loop,
        engine: record.engine,
      };
    } catch {
      // A blocked cache is a miss.
    }
  },

  async put(id: string, key: string, poster: Blob, loop: Blob | null | undefined, engine?: string): Promise<void> {
    try {
      const bytes = await Promise.all([poster.arrayBuffer(), loop?.arrayBuffer()]);
      const now = Date.now();
      const record: ThumbnailRecord = {
        id, key, createdAt: now, poster: bytes[0], loop: loop === null ? null : bytes[1],
        ...(engine ? { engine } : {}),
      };
      const size = bytes[0].byteLength + (bytes[1]?.byteLength ?? 0);
      await tx("readwrite", async (store, t) => {
        const current = await reqP<ThumbnailRecord | undefined>(store.get(id));
        // A still never replaces a loop of the same content and engine.
        if (loop === undefined && current?.key === key && current.loop !== undefined &&
            current.engine === engine) return;
        await reqP(store.put(record));
        const meta = t.objectStore(THUMB_META);
        await reqP(meta.put({ id, usedAt: now, bytes: size } satisfies ThumbnailMetaRecord));
        // The write and the bound are atomic across pages sharing the cache.
        // Only the small metadata records are read, never the images.
        const all = await reqP<ThumbnailMetaRecord[]>(meta.getAll());
        for (const old of selectThumbnailEvictions(all, now)) {
          store.delete(old);
          meta.delete(old);
        }
      }, [THUMBNAILS, THUMB_META]);
    } catch {
      // The thumbnail still plays when storage is unavailable.
    }
  },
};

/** Refresh a hit's last-used time, at most every THUMBNAIL_TOUCH_MS. */
async function touchThumbnail(id: string, record: ThumbnailRecord): Promise<void> {
  try {
    await tx("readwrite", async (meta) => {
      const now = Date.now();
      const cur = await reqP<ThumbnailMetaRecord | undefined>(meta.get(id));
      if (cur && now - cur.usedAt < THUMBNAIL_TOUCH_MS) return;
      const bytes = cur?.bytes ?? record.poster.byteLength + (record.loop?.byteLength ?? 0);
      await reqP(meta.put({ id, usedAt: now, bytes } satisfies ThumbnailMetaRecord));
    }, THUMB_META);
  } catch {
    // Best effort: an untouched entry just ages out sooner.
  }
}
