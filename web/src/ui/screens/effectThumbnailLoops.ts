import type { EffectScene } from "../../effects/scene";
import type { ThumbnailRender, ThumbnailReply, ThumbnailRequest } from "../../fx/thumbnailFrames";
import { MemoryLru, thumbnailFreshness, thumbnailKey } from "../../fx/thumbnailKey";
import { fxEngineId } from "../../fx/preview";
import { mapStore } from "../../store/mapStore";
import { thumbnailCache } from "../../store/previewCache";
import { loadSceneLayout } from "../../store/previewMap";

// Each render runs the effect VM in the shared worker; a phone stays responsive
// with a few in flight (the rest queue and start as slots free up).
export const MAX_RENDERING = 3;
/** Cards this far outside the viewport (one screen) get their cached frame
 * ready, so a scroll shows them filled. Only on-screen cards render. */
export const PREFETCH_MARGIN = "100% 0px";
/** An idle renderer is shut down after this long (its VM + wasm memory). */
export const WORKER_IDLE_MS = 30_000;
/** Once the first frames are up, check the cached ones against the running
 * engine after this delay (fx/preview.ts fxEngineId). */
const ENGINE_PROBE_DELAY_MS = 2500;
const ENGINE_KEY = "ledmapper.fxThumbEngine";

interface Shown {
  key: string;
  engine: string | undefined;
  poster: Blob;
  loop: Blob | null | undefined;
  bytes: number;
}

/**
 * The last frames per effect, across list rebuilds and visits to the tab: a
 * search keystroke, a sort, a tag or coming back shows each card's frame in the
 * same task instead of a blank tile and an IndexedDB round trip.
 */
export const thumbnailMemory = new MemoryLru<Shown>(240, 12 * 1024 * 1024, (v) => {
  unpin(v.poster);
  if (v.loop) unpin(v.loop);
});

// One object URL per frame blob, kept while the blob is remembered: a card
// scrolled back into view (or a list rebuild) reuses it instead of minting and
// revoking a URL per show. A blob nobody remembers is revoked when its card
// lets go of it.
const urls = new WeakMap<Blob, string>();
const pinned = new Set<Blob>();

function urlOf(blob: Blob): string {
  let url = urls.get(blob);
  if (url === undefined) {
    url = URL.createObjectURL(blob);
    urls.set(blob, url);
  }
  return url;
}

function release(blob: Blob): void {
  if (pinned.has(blob)) return;
  const url = urls.get(blob);
  if (url === undefined) return;
  URL.revokeObjectURL(url);
  urls.delete(blob);
}

function unpin(blob: Blob): void {
  pinned.delete(blob);
  release(blob);
}

/** The running engine, as last measured (persisted, so a warm start can tell
 * fresh frames from stale ones before probing again). */
let currentEngine: string | undefined = readEngine();
const engineListeners = new Set<(previous: string | undefined) => void>();

function readEngine(): string | undefined {
  try {
    return globalThis.localStorage?.getItem(ENGINE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Record the running engine; tiles holding frames from another one re-render. */
export function setThumbnailEngine(engine: string | undefined): void {
  if (!engine || engine === currentEngine) return;
  const previous = currentEngine;
  currentEngine = engine;
  try {
    globalThis.localStorage?.setItem(ENGINE_KEY, engine);
  } catch {
    // Not persisted: the next visit probes again.
  }
  for (const fn of [...engineListeners]) fn(previous);
}

export function thumbnailEngine(): string | undefined {
  return currentEngine;
}

let probed = false;
/** Forget the measured engine (tests: each starts with none known). */
export function resetThumbnailEngineProbe(): void {
  probed = false;
  currentEngine = undefined;
}

interface Request {
  key?: string;
  input?: Omit<ThumbnailRender, "id">;
  job?: number;
  poster?: Blob;
  /** Re-rendering a frame from another engine: runs after the misses. */
  revalidate?: boolean;
}

interface Thumbnail {
  host: HTMLElement;
  id: string;
  source: string;
  scene: EffectScene | undefined;
  request?: Request;
  image?: HTMLImageElement;
  /** The blob whose URL the image shows. */
  blob?: Blob;
  /** Content key of the frame on screen. */
  shownKey?: string;
  /** Engine that rendered the frame on screen. */
  shownEngine?: string;
  /** Bumped per show(): a frame still decoding is dropped if a newer one came. */
  shown?: number;
  near: boolean;
  visible: boolean;
}

/** Visible cards share one worker. Every effect uses the same cache and native
 * image playback path, including the samples seeded on first use.
 *
 * Scheduling: a card within a screen of the viewport gets its cached frame
 * (memory, then IndexedDB); a card on screen that has none, or whose frame came
 * from another engine, queues a render. Renders start top to bottom, misses
 * before revalidations, at most {@link MAX_RENDERING} at once, and are
 * cancelled when the card leaves the screen. */
export class EffectThumbnailLoops {
  private readonly tiles = new Map<Element, Thumbnail>();
  private readonly visible = new Set<Thumbnail>();
  private readonly jobs = new Map<number, Thumbnail>();
  private readonly revisions = new Map<string, ReturnType<typeof mapStore.findByMapId>>();
  private readonly layouts = new Map<string, Promise<Awaited<ReturnType<typeof loadSceneLayout>>>>();
  private readonly observer = typeof IntersectionObserver === "undefined" ? null :
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const tile = this.tiles.get(target);
        if (!tile) continue;
        tile.visible = isIntersecting;
        if (isIntersecting) {
          tile.near = true;
          this.visible.add(tile);
          this.open(tile);
        } else {
          this.visible.delete(tile);
          // Off screen: stop rendering. Keep the frame while it is still near.
          if (tile.near) this.cancel(tile);
          else this.close(tile);
          const mapId = tile.scene?.mapId;
          if (mapId && ![...this.visible].some((row) => row.scene?.mapId === mapId)) {
            this.layouts.delete(mapId);
            this.revisions.delete(mapId);
          }
        }
      }
      this.pump();
    });
  private readonly nearObserver = typeof IntersectionObserver === "undefined" ? null :
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const tile = this.tiles.get(target);
        if (!tile) continue;
        tile.near = isIntersecting;
        if (isIntersecting) this.open(tile);
        else if (!tile.visible) this.close(tile);
      }
      this.pump();
    }, { rootMargin: PREFETCH_MARGIN });
  // A map edit, an animate-setting flip or a return to the tab re-checks the
  // visible tiles. Each keeps its current frame on screen until the new one has
  // decoded and swaps it in place (no blank tile in between: no blipping).
  private readonly unsubscribeMaps = mapStore.subscribe(() => {
    this.revisions.clear();
    this.layouts.clear();
    this.recheck();
  });
  /** The running engine changed: re-render only the frames another engine made
   * (a render in flight is by the running engine already). */
  private readonly onEngine = (): void => {
    for (const tile of this.tiles.values()) {
      if ((!tile.near && !tile.visible) || tile.request?.job !== undefined) continue;
      if (tile.shownKey === undefined || thumbnailFreshness(tile.shownEngine, currentEngine) === "fresh") continue;
      this.cancel(tile);
      this.open(tile);
    }
    this.pump();
  };
  private worker?: Worker;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private nextId = 0;

  private readonly maxRendering: number;
  private held = false;

  /**
   * `maxRendering` caps renders in flight (show mode uses 1: the live session
   * comes first). {@link hold} pauses starting new ones.
   */
  constructor(
    private animate: boolean,
    private readonly makeWorker: () => Worker,
    { maxRendering = MAX_RENDERING }: { maxRendering?: number } = {},
  ) {
    this.maxRendering = maxRendering;
    document.addEventListener("visibilitychange", this.onVisibility);
    engineListeners.add(this.onEngine);
  }

  /** While held, no new render starts (frames already shown keep playing):
   * show mode holds during a crossfade drag or fade so the worker never
   * competes with it. */
  hold(on: boolean): void {
    if (on === this.held) return;
    this.held = on;
    if (!on) this.pump();
  }

  setAnimate(animate: boolean): void {
    if (animate === this.animate) return;
    this.animate = animate;
    this.recheck();
  }

  /** Re-run the lookup for every card with a frame or on screen. */
  private recheck(): void {
    for (const tile of this.tiles.values()) {
      if (!tile.near && !tile.visible) continue;
      this.cancel(tile);
      this.open(tile);
    }
    this.pump();
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      this.layouts.clear();
      this.revisions.clear();
    }
    // Hidden: stop recording, but keep the frame (a hidden page paints nothing),
    // so the tab comes back showing it rather than blank tiles.
    for (const tile of this.tiles.values()) {
      if (!tile.near && !tile.visible) continue;
      if (document.hidden) this.cancel(tile);
      else this.open(tile);
    }
    this.pump();
  };

  observe(host: HTMLElement, id: string, source: string, scene?: EffectScene): void {
    const tile: Thumbnail = { host, id, source, scene, near: false, visible: false };
    this.tiles.set(host, tile);
    if (this.observer) {
      this.observer.observe(host);
      this.nearObserver?.observe(host);
    } else queueMicrotask(() => {
      if (this.tiles.get(host) !== tile || !host.isConnected) return;
      tile.near = tile.visible = true;
      this.visible.add(tile);
      this.open(tile);
      this.pump();
    });
  }

  private open(tile: Thumbnail): void {
    if (tile.request || document.hidden || !tile.host.isConnected) return;
    const request: Request = {};
    tile.request = request;
    // The last frame this effect showed goes up at once; the lookup below
    // confirms it or swaps in the right one.
    const remembered = thumbnailMemory.get(tile.id);
    if (remembered && !tile.image) this.show(tile, this.pick(remembered), remembered.key, remembered.engine);
    void this.prepare(tile, request).catch(() => {});
  }

  private pick(frames: Pick<Shown, "poster" | "loop">): Blob {
    return (this.animate && frames.loop) || frames.poster;
  }

  private async prepare(tile: Thumbnail, request: Request): Promise<void> {
    const scene = tile.scene;
    let map: Awaited<ReturnType<typeof mapStore.findByMapId>>;
    if (scene?.mapId) {
      let revision = this.revisions.get(scene.mapId);
      if (!revision) {
        revision = mapStore.findByMapId(scene.mapId).catch(() => undefined);
        this.revisions.set(scene.mapId, revision);
      }
      map = await revision;
      if (tile.request !== request) return;
    }
    const uniforms = scene?.uniforms;
    const key = thumbnailKey({
      source: tile.source,
      mapId: scene?.mapId,
      mapRevision: map ? { id: map.id, updatedAt: map.updatedAt } : undefined,
      uniforms,
    });
    request.key = key;
    const remembered = thumbnailMemory.get(tile.id);
    const cached = remembered?.key === key ? remembered : await thumbnailCache.get(tile.id, key);
    if (tile.request !== request) return;
    if (cached) {
      if (cached !== remembered) this.remember(tile.id, key, cached.engine, cached.poster, cached.loop);
      request.poster = cached.poster;
      if (tile.shownKey !== key || this.shownBlob(tile) !== this.pick(cached)) this.show(tile, this.pick(cached), key, cached.engine);
      const needsLoop = this.animate && cached.loop === undefined;
      const fresh = thumbnailFreshness(cached.engine, currentEngine) === "fresh";
      this.scheduleEngineProbe();
      if (fresh && !needsLoop) {
        delete tile.request; // done: nothing to render
        return;
      }
      request.revalidate = !fresh;
    }
    if (!tile.visible) {
      // Near but not on screen: renders wait until the card is on screen.
      delete tile.request;
      return;
    }
    let layout: ThumbnailRender["layout"];
    if (scene?.mapId) {
      let loading = this.layouts.get(scene.mapId);
      if (!loading) {
        loading = loadSceneLayout(scene.mapId, map?.id ?? null);
        this.layouts.set(scene.mapId, loading);
      }
      const entry = await loading;
      if (tile.request !== request) return;
      if (entry) layout = { map: entry.map, topology: entry.topology };
    }
    request.input = { source: tile.source, animate: this.animate, layout, uniforms, assetRoot: new URL(".", document.baseURI).href };
    this.pump();
  }

  /** The waiting renders in start order: misses first, then top to bottom. */
  private queued(): Thumbnail[] {
    const waiting = [...this.visible].filter((t) => t.request?.input && t.host.isConnected);
    if (waiting.length < 2) return waiting;
    const top = new Map(waiting.map((t) => [t, t.host.getBoundingClientRect().top]));
    return waiting.sort((a, b) =>
      Number(a.request!.revalidate ?? false) - Number(b.request!.revalidate ?? false) ||
      top.get(a)! - top.get(b)!);
  }

  private pump(): void {
    if (document.hidden || this.held) return;
    for (const tile of this.queued()) {
      if (this.jobs.size >= this.maxRendering) break;
      const request = tile.request!;
      const id = ++this.nextId;
      try {
        if (!this.worker) {
          this.worker = this.makeWorker();
          this.worker.onmessage = this.onReply;
          this.worker.onerror = () => {
            this.worker?.terminate();
            delete this.worker;
            for (const pending of this.jobs.values()) {
              if (pending.request) delete pending.request.job;
            }
            this.jobs.clear();
          };
        }
        this.send({ render: { id, ...request.input! } });
        request.job = id;
        this.jobs.set(id, tile);
      } catch {
        // A worker unavailable on this page leaves the row usable.
      }
      delete request.input;
    }
    this.armIdle();
  }

  /** Shut an idle renderer down; the next miss starts a new one. */
  private armIdle(): void {
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    if (!this.worker || this.jobs.size > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.jobs.size > 0) return;
      this.worker?.terminate();
      delete this.worker;
    }, WORKER_IDLE_MS);
    (this.idleTimer as { unref?: () => void }).unref?.();
  }

  /** After the first cached frames, measure the running engine once per page. */
  private scheduleEngineProbe(): void {
    if (probed || this.probeTimer !== undefined) return;
    probed = true;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = undefined;
      void fxEngineId().then(setThumbnailEngine, () => {});
    }, ENGINE_PROBE_DELAY_MS);
    (this.probeTimer as { unref?: () => void }).unref?.();
  }

  private send(message: ThumbnailRequest): void {
    this.worker?.postMessage(message);
  }

  private onReply = ({ data }: MessageEvent<ThumbnailReply>): void => {
    const tile = this.jobs.get(data.id);
    const request = tile?.request;
    if (!tile || request?.job !== data.id) return;
    if ("poster" in data) {
      // A revalidation keeps its current frame until the whole render is in.
      if (!request.poster && !request.revalidate) this.show(tile, data.poster, request.key, currentEngine);
      if (!request.revalidate || !request.poster) request.poster = data.poster;
      return;
    }
    if ("loop" in data && request.key !== undefined) {
      const poster = data.still ?? request.poster;
      if (poster) {
        const loop = this.animate ? data.loop : undefined;
        if (data.engine) {
          probed = true; // the worker measured it: no separate probe this page
          setThumbnailEngine(data.engine);
        }
        const engine = data.engine ?? currentEngine;
        this.show(tile, loop || poster, request.key, engine);
        this.remember(tile.id, request.key, engine, poster, loop);
        void thumbnailCache.put(tile.id, request.key, poster, loop, engine);
      }
    } else if ("error" in data && tile.shownKey !== undefined && tile.shownKey !== request.key) {
      // The effect no longer renders: don't leave an older version's frame up.
      this.drop(tile);
    }
    this.jobs.delete(data.id);
    delete request.job;
    if (tile.request === request) delete tile.request;
    this.pump();
    // The engine the worker just used is the one this page runs.
    this.scheduleEngineProbe();
  };

  private remember(id: string, key: string, engine: string | undefined, poster: Blob, loop: Blob | null | undefined): void {
    pinned.add(poster);
    if (loop) pinned.add(loop);
    thumbnailMemory.set(id, { key, engine, poster, loop, bytes: poster.size + (loop?.size ?? 0) });
  }

  private readonly blobs = new WeakMap<Thumbnail, Blob>();
  private shownBlob(tile: Thumbnail): Blob | undefined {
    return this.blobs.get(tile);
  }

  private show(tile: Thumbnail, png: Blob, key: string | undefined, engine: string | undefined): void {
    const url = urlOf(png);
    const shown = (tile.shown = (tile.shown ?? 0) + 1);
    const image = document.createElement("img");
    image.alt = "";
    image.className = "fx-thumb-video";
    image.decoding = "async";
    image.setAttribute("elementtiming", "effects-library-thumbnail");
    image.src = url;
    const swap = (): void => {
      if (tile.shown !== shown || !this.tiles.has(tile.host) || (!tile.near && !tile.visible && this.observer)) {
        if (tile.blob !== png) release(png); // superseded, or the tile was released meanwhile
        return;
      }
      if (tile.image?.parentNode) tile.image.replaceWith(image);
      else tile.host.replaceChildren(image);
      const previous = tile.blob;
      tile.image = image;
      tile.blob = png;
      if (previous && previous !== png) release(previous);
    };
    if (key !== undefined) tile.shownKey = key;
    if (engine === undefined) delete tile.shownEngine;
    else tile.shownEngine = engine;
    this.blobs.set(tile, png);
    // The first frame replaces the placeholder at once; a later one replaces the
    // current frame only once it has decoded, so the tile never shows blank.
    if (!tile.image) swap();
    else if (typeof image.decode === "function") void image.decode().then(swap, swap);
    else queueMicrotask(swap);
  }

  /** Stop this tile's render (the frame on screen stays). */
  private cancel(tile: Thumbnail): void {
    const job = tile.request?.job;
    if (job !== undefined) {
      this.jobs.delete(job);
      this.send({ cancel: job });
    }
    delete tile.request;
  }

  /** Remove the frame (the tile shows its placeholder). */
  private drop(tile: Thumbnail): void {
    tile.shown = (tile.shown ?? 0) + 1;
    delete tile.shownKey;
    delete tile.shownEngine;
    this.blobs.delete(tile);
    if (tile.image) {
      tile.image.removeAttribute("src");
      tile.image.remove();
      delete tile.image;
    }
    if (tile.blob) {
      release(tile.blob);
      delete tile.blob;
    }
  }

  /** Far off screen or the list is gone: stop rendering and drop the image. */
  private close(tile: Thumbnail): void {
    this.cancel(tile);
    this.drop(tile);
  }

  reset(): void {
    this.observer?.disconnect();
    this.nearObserver?.disconnect();
    for (const tile of this.tiles.values()) this.close(tile);
    this.tiles.clear();
    this.visible.clear();
    this.layouts.clear();
    this.revisions.clear();
    this.armIdle();
  }

  dispose(): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    engineListeners.delete(this.onEngine);
    this.unsubscribeMaps();
    this.reset();
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    if (this.probeTimer !== undefined) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
      probed = false;
    }
    this.worker?.terminate();
    delete this.worker;
  }
}
