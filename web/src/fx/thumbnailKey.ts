/**
 * Cache identity for Effects library thumbnails. Pure (no DOM, no IndexedDB) so
 * the invalidation rules are unit-tested (tests/thumbnailCache.test.ts).
 *
 * A thumbnail is reused only while everything that shapes its pixels is the
 * same. Two parts:
 *
 *   - the CONTENT key ({@link thumbnailKey}): the effect source, its saved
 *     uniform values, the fixture layout it previews on (map id + revision),
 *     and {@link THUMBNAIL_RENDER_VERSION} (the frame pipeline: size, rate,
 *     rasterizer, bundled sample geometry). A different content key is a miss.
 *   - the ENGINE id ({@link fxEngineIdFrom}): a digest of the compiler + VM wasm
 *     the thumbnail was rendered with. Those files have fixed names and change
 *     with every deploy that touches the effects engine. A record from another
 *     engine is still shown (it is almost always right), then re-rendered in
 *     the background and swapped in place: stale-while-revalidate, so an engine
 *     upgrade never blanks the library and never leaves a wrong frame for good.
 */

/** A scene's saved uniform values by name (effects/scene.ts `SceneUniforms`;
 * spelled out here so this module stays dependency-free: the agent bundle
 * compiles it through fx/preview.ts). */
type SceneUniforms = Record<string, number[]>;

/**
 * Bump when the thumbnail frame pipeline changes in a way the content key can't
 * see: the raster size or rate, the rasterizer, the loop finder, the virtual
 * tree, or a bundled sample map's geometry.
 *   1: #724 worker renderer (24×24, 6 fps APNG).
 *   2: hashed content key + engine id (this module).
 */
export const THUMBNAIL_RENDER_VERSION = 2;

export interface ThumbnailKeyInput {
  source: string;
  /** The scene's stable map id (a saved fixture, or a bundled `sample-*`). */
  mapId?: string | undefined;
  /** The saved map's library id + revision, when the map is in the library. */
  mapRevision?: { id: string; updatedAt: string } | undefined;
  uniforms?: SceneUniforms | undefined;
}

/** 64-bit FNV-1a over UTF-16 code units, as 16 hex chars (two 32-bit lanes). */
export function hash64(text: string): string {
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c ^ (a >>> 16), 0x01000193);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** Normalize a number so equal values serialize equally (-0 → 0, NaN → null). */
function num(v: number): number | null {
  if (!Number.isFinite(v)) return null;
  return v === 0 ? 0 : v;
}

/**
 * Uniform values in a canonical form: names sorted, every value an array of
 * numbers. Key order in the saved scene, and -0 vs 0, don't change the key.
 */
export function canonicalUniforms(uniforms: SceneUniforms | undefined): string {
  if (!uniforms) return "";
  const names = Object.keys(uniforms).sort();
  return JSON.stringify(names.map((n) => [n, (uniforms[n] ?? []).map(num)]));
}

/** The content key a thumbnail is stored under (see the module comment). */
export function thumbnailKey(input: ThumbnailKeyInput): string {
  const layout = input.mapId
    ? `${input.mapId}@${input.mapRevision ? `${input.mapRevision.id}:${input.mapRevision.updatedAt}` : "-"}`
    : "";
  return [
    `v${THUMBNAIL_RENDER_VERSION}`,
    hash64(input.source),
    layout ? hash64(layout) : "-",
    input.uniforms ? hash64(canonicalUniforms(input.uniforms)) : "-",
  ].join(":");
}

/** The engine id for a set of wasm digests (hex SHA-256 each), order kept. */
export function fxEngineIdFrom(digests: readonly string[]): string {
  return hash64(digests.join(","));
}

/** Hex digest of wasm bytes: SHA-256 where WebCrypto exists (secure contexts and
 * workers), else a 64-bit FNV-1a over the bytes (plain-http LAN installs). */
export async function digestBytes(bytes: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const d = new Uint8Array(await subtle.digest("SHA-256", bytes));
    return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const u8 = new Uint8Array(bytes);
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < u8.length; i++) {
    a = Math.imul(a ^ u8[i]!, 0x01000193);
    b = Math.imul(b ^ u8[i]! ^ (a >>> 16), 0x01000193);
  }
  return `fnv${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}${u8.length.toString(16)}`;
}

/** "fresh": rendered by the running engine. "stale": show it, then re-render.
 * An unknown running engine (probe failed, offline first run) never churns. */
export function thumbnailFreshness(recordEngine: string | undefined, current: string | undefined): "fresh" | "stale" {
  if (!current) return "fresh";
  return recordEngine === current ? "fresh" : "stale";
}

// -- persisted-cache policy ---------------------------------------------------------

/** Persisted thumbnails kept, at most (one per effect + layout). */
export const THUMBNAIL_MAX_ENTRIES = 400;
/** Persisted thumbnail bytes kept, at most. A 24×24 loop is typically 5–40 KB. */
export const THUMBNAIL_MAX_BYTES = 24 * 1024 * 1024;
/** A thumbnail not shown for this long is dropped (its effect is likely gone). */
export const THUMBNAIL_MAX_IDLE_MS = 60 * 24 * 60 * 60 * 1000;
/** A hit refreshes its last-used time at most this often (saves IndexedDB writes). */
export const THUMBNAIL_TOUCH_MS = 6 * 60 * 60 * 1000;

export interface ThumbnailMeta {
  id: string;
  usedAt: number;
  bytes: number;
}

/**
 * Least-recently-used eviction: everything idle past `maxIdleMs`, then the
 * least recently shown until both the entry and byte caps hold. Pure.
 */
export function selectThumbnailEvictions(
  records: readonly ThumbnailMeta[],
  now: number,
  { maxEntries = THUMBNAIL_MAX_ENTRIES, maxBytes = THUMBNAIL_MAX_BYTES, maxIdleMs = THUMBNAIL_MAX_IDLE_MS } = {},
): string[] {
  const evict: string[] = [];
  const live: ThumbnailMeta[] = [];
  for (const r of records) {
    if (now - r.usedAt >= maxIdleMs) evict.push(r.id);
    else live.push(r);
  }
  live.sort((a, b) => a.usedAt - b.usedAt); // least recently used first
  let bytes = live.reduce((sum, r) => sum + r.bytes, 0);
  let count = live.length;
  for (const r of live) {
    if (count <= maxEntries && bytes <= maxBytes) break;
    evict.push(r.id);
    count--;
    bytes -= r.bytes;
  }
  return evict;
}

// -- in-memory cache ----------------------------------------------------------------

/**
 * A small LRU of decoded-ready thumbnail blobs, bounded by entries and bytes.
 * It makes a list rebuild (search, sort, a tag, coming back to the tab) and a
 * scroll back to a card show its frame in the same task, with no IndexedDB
 * round trip and no blank tile in between. Pure: no DOM.
 */
export class MemoryLru<V extends { bytes: number }> {
  private readonly map = new Map<string, V>();
  private total = 0;

  constructor(
    readonly maxEntries: number,
    readonly maxBytes: number,
    private readonly onEvict?: (value: V) => void,
  ) {}

  get size(): number {
    return this.map.size;
  }

  get bytes(): number {
    return this.total;
  }

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    // Re-insert: Map iteration order is insertion order, so the first key is the LRU.
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: string, value: V): void {
    const old = this.map.get(key);
    if (old !== undefined) {
      this.map.delete(key);
      this.total -= old.bytes;
      if (old !== value) this.onEvict?.(old);
    }
    this.map.set(key, value);
    this.total += value.bytes;
    while (this.map.size > this.maxEntries || (this.total > this.maxBytes && this.map.size > 1)) {
      const [k, v] = this.map.entries().next().value as [string, V];
      this.map.delete(k);
      this.total -= v.bytes;
      this.onEvict?.(v);
    }
  }

  delete(key: string): void {
    const v = this.map.get(key);
    if (v === undefined) return;
    this.map.delete(key);
    this.total -= v.bytes;
    this.onEvict?.(v);
  }

  clear(): void {
    for (const v of this.map.values()) this.onEvict?.(v);
    this.map.clear();
    this.total = 0;
  }
}
