import type { EffectScene } from "../../effects/scene";
import type { ThumbnailRender, ThumbnailReply, ThumbnailRequest } from "../../fx/thumbnailFrames";
import { mapStore } from "../../store/mapStore";
import { thumbnailCache } from "../../store/previewCache";
import { loadSceneLayout } from "../../store/previewMap";

// Change when the renderer or bundled map geometry changes.
const RENDER_VERSION = 2; // 2: the map's LED groups
// Each render runs the effect VM in the shared worker; a phone stays responsive
// with a few in flight (the rest queue and start as slots free up).
export const MAX_RENDERING = 3;
/** Live tiles are drawn at native resolution up to this many pixels per edge. */
const MAX_LIVE_EDGE = 256;
/** The last frame of tiles that went off screen or whose list closed, by effect: up at
 * once when the effect is next listed, until it is running again. */
const lastFrames = new Map<string, HTMLCanvasElement>();
const MAX_LAST_FRAMES = 60;
const FADE_MS = 160;

interface Request {
  key?: string;
  input?: Omit<ThumbnailRender, "id">;
  job?: number;
  /** Running live in the worker, which paints `canvas`. */
  live?: { id: number; canvas: HTMLCanvasElement; size: number };
  poster?: Blob;
}

interface Thumbnail {
  host: HTMLElement;
  id: string;
  source: string;
  scene: EffectScene | undefined;
  request?: Request;
  image?: HTMLImageElement | HTMLCanvasElement;
  /** The frame `image` is fading in over. */
  under?: Element | undefined;
  /** Live rendering failed for this effect; use a recording. */
  recorded?: boolean;
  url?: string;
  /** Bumped per show(): a frame still decoding is dropped if a newer one came. */
  shown?: number;
}

/** The browser can hand a canvas to the worker (iOS 16.4 and later). */
function canRunLive(): boolean {
  return typeof HTMLCanvasElement !== "undefined" && "transferControlToOffscreen" in HTMLCanvasElement.prototype;
}

function frameKey(tile: Thumbnail): string {
  return `${tile.id} ${JSON.stringify(tile.scene ?? null)} ${tile.source}`;
}

function isLiveCanvas(image: Element): image is HTMLCanvasElement {
  return image.classList.contains("fx-thumb-live");
}

function keepLastFrame(tile: Thumbnail, canvas: HTMLCanvasElement): void {
  const key = frameKey(tile);
  canvas.classList.remove("fx-thumb-over");
  lastFrames.delete(key);
  lastFrames.set(key, canvas);
  if (lastFrames.size > MAX_LAST_FRAMES) lastFrames.delete(lastFrames.keys().next().value!);
}

/** Visible cards share one worker. `live` cards run the effect in it at the tile's
 * native resolution (liveTiles.ts); the others play a small cached recording. */
export class EffectThumbnailLoops {
  private readonly tiles = new Map<Element, Thumbnail>();
  private readonly visible = new Set<Thumbnail>();
  private readonly jobs = new Map<number, Thumbnail>();
  private readonly lives = new Map<number, Thumbnail>();
  private readonly revisions = new Map<string, ReturnType<typeof mapStore.findByMapId>>();
  private readonly layouts = new Map<string, Promise<Awaited<ReturnType<typeof loadSceneLayout>>>>();
  private readonly observer = typeof IntersectionObserver === "undefined" ? null :
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const tile = this.tiles.get(target);
        if (!tile) continue;
        if (isIntersecting) {
          this.visible.add(tile);
          this.open(tile);
        } else {
          this.visible.delete(tile);
          this.close(tile);
          const mapId = tile.scene?.mapId;
          if (mapId && ![...this.visible].some((row) => row.scene?.mapId === mapId)) {
            this.layouts.delete(mapId);
            this.revisions.delete(mapId);
          }
        }
      }
      this.pump();
    });
  // A map edit, an animate-setting flip or a return to the tab re-checks the
  // visible tiles. Each keeps its current frame on screen until the new one has
  // decoded and swaps it in place (no blank tile in between: no blipping).
  private readonly unsubscribeMaps = mapStore.subscribe(() => {
    this.revisions.clear();
    this.layouts.clear();
    for (const tile of this.visible) {
      if (!tile.scene) continue;
      this.cancel(tile);
      this.open(tile);
    }
  });
  private worker?: Worker;
  private nextId = 0;

  constructor(private animate: boolean, private readonly makeWorker: () => Worker, private live = false) {
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  setAnimate(animate: boolean, live = this.live): void {
    if (animate === this.animate && live === this.live) return;
    this.animate = animate;
    this.live = live;
    for (const tile of this.visible) {
      this.cancel(tile);
      this.open(tile);
    }
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      this.layouts.clear();
      this.revisions.clear();
    }
    this.send({ pause: document.hidden });
    // Hidden: pause live cards and stop recording, but keep the frame (a hidden page paints nothing),
    // so the tab comes back showing it rather than blank tiles.
    for (const tile of this.visible) {
      if (!document.hidden) this.open(tile);
      else if (!tile.request?.live) this.cancel(tile);
    }
  };

  observe(host: HTMLElement, id: string, source: string, scene?: EffectScene): void {
    const tile: Thumbnail = { host, id, source, scene };
    this.tiles.set(host, tile);
    const last = lastFrames.get(frameKey(tile));
    if (last && this.live) {
      lastFrames.delete(frameKey(tile));
      this.place(tile, last);
    }
    if (this.observer) this.observer.observe(host);
    else queueMicrotask(() => {
      if (this.tiles.get(host) !== tile || !host.isConnected) return;
      this.visible.add(tile);
      this.open(tile);
    });
  }

  /** The tiles changed size: redraw the live ones that got too large for their canvas. */
  resize(): void {
    for (const tile of this.visible) {
      const drawn = tile.request?.live?.size;
      if (drawn === undefined || this.liveSize(tile) <= drawn * 1.15) continue;
      this.cancel(tile);
      this.open(tile);
    }
  }

  private liveSize(tile: Thumbnail): number {
    const edge = (tile.host.clientWidth || 56) * (window.devicePixelRatio || 1);
    return Math.min(MAX_LIVE_EDGE, Math.max(24, Math.round(edge)));
  }

  private open(tile: Thumbnail): void {
    if (tile.request || document.hidden || !tile.host.isConnected) return;
    const request: Request = {};
    tile.request = request;
    void this.prepare(tile, request).catch(() => {});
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
    const key = JSON.stringify([
      RENDER_VERSION, tile.source, scene?.mapId, map?.id, map?.updatedAt,
      uniforms && Object.keys(uniforms).sort().map(name => [name, uniforms[name]]),
    ]);
    request.key = key;
    const live = this.live && !tile.recorded && canRunLive();
    const cached = await thumbnailCache.get(tile.id, key);
    if (tile.request !== request) return;
    if (cached) {
      request.poster = cached.poster;
      // Something to look at while the live render starts.
      if (!live || !tile.image) this.show(tile, (this.animate && !live && cached.loop) || cached.poster);
      if (!live && (!this.animate || cached.loop !== undefined)) return;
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
      if (entry) layout = { map: entry.map, topology: entry.topology, groups: "groups" in entry ? entry.groups : undefined };
    }
    const input = { source: tile.source, animate: this.animate, layout, uniforms, assetRoot: new URL(".", document.baseURI).href };
    if (live) {
      this.startLive(tile, request, input);
      return;
    }
    request.input = input;
    this.pump();
  }

  private startLive(tile: Thumbnail, request: Request, input: Omit<ThumbnailRender, "id">): void {
    if (document.hidden || !tile.host.isConnected) {
      delete tile.request; // reopened when the page is shown
      return;
    }
    const id = ++this.nextId;
    const canvas = document.createElement("canvas");
    canvas.className = "fx-thumb-video fx-thumb-live";
    const size = this.liveSize(tile);
    try {
      const offscreen = canvas.transferControlToOffscreen();
      this.ensureWorker().postMessage({ live: { id, ...input, canvas: offscreen, size } } satisfies ThumbnailRequest, [offscreen]);
      request.live = { id, canvas, size };
      this.lives.set(id, tile);
    } catch {
      this.useRecording(tile);
    }
  }

  private useRecording(tile: Thumbnail): void {
    tile.recorded = true;
    this.cancel(tile);
    this.open(tile);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.makeWorker();
    this.worker = worker;
    worker.onmessage = this.onReply;
    worker.onerror = () => {
      worker.terminate();
      delete this.worker;
      for (const pending of this.jobs.values()) {
        if (pending.request) delete pending.request.job;
      }
      this.jobs.clear();
      this.lives.clear(); // their last frames stay up
    };
    return worker;
  }

  private pump(): void {
    if (document.hidden) return;
    for (const tile of this.visible) {
      if (this.jobs.size >= MAX_RENDERING) break;
      const request = tile.request;
      if (!request?.input || !tile.host.isConnected) continue;
      const id = ++this.nextId;
      try {
        this.ensureWorker();
        this.send({ render: { id, ...request.input } });
        request.job = id;
        this.jobs.set(id, tile);
      } catch {
        // A worker unavailable on this page leaves the row usable.
      }
      delete request.input;
    }
  }

  private send(message: ThumbnailRequest): void {
    this.worker?.postMessage(message);
  }

  private onReply = ({ data }: MessageEvent<ThumbnailReply>): void => {
    const running = this.lives.get(data.id);
    if (running) {
      const canvas = running.request?.live?.canvas;
      if ("painted" in data && canvas) {
        running.shown = (running.shown ?? 0) + 1;
        this.place(running, canvas);
      } else if ("error" in data) {
        this.useRecording(running);
      }
      return;
    }
    const tile = this.jobs.get(data.id);
    const request = tile?.request;
    if (!tile || request?.job !== data.id) return;
    if ("poster" in data) {
      if (!request.poster) this.show(tile, data.poster);
      request.poster = data.poster;
      return;
    }
    if ("loop" in data && request.poster && request.key !== undefined) {
      const loop = this.animate ? data.loop : undefined;
      if (loop) this.show(tile, loop);
      void thumbnailCache.put(tile.id, request.key, data.still ?? request.poster, loop);
    }
    this.jobs.delete(data.id);
    delete request.job;
    this.pump();
  };

  private show(tile: Thumbnail, png: Blob): void {
    const url = URL.createObjectURL(png);
    const shown = (tile.shown = (tile.shown ?? 0) + 1);
    const image = document.createElement("img");
    image.alt = "";
    image.className = "fx-thumb-video";
    image.decoding = "sync";
    image.setAttribute("elementtiming", "effects-library-thumbnail");
    image.src = url;
    const swap = (): void => {
      if (tile.shown !== shown || !tile.request) {
        URL.revokeObjectURL(url); // superseded, or the tile was released meanwhile
        return;
      }
      this.place(tile, image, url);
    };
    // The first frame replaces the placeholder at once; a later one replaces the
    // current frame only once it has decoded, so the tile never shows blank.
    if (!tile.image || typeof image.decode !== "function") swap();
    else void image.decode().then(swap, swap);
  }

  private place(tile: Thumbnail, image: HTMLImageElement | HTMLCanvasElement, url?: string): void {
    const old = tile.image;
    tile.under?.remove();
    tile.under = undefined;
    if (old && isLiveCanvas(old) && old.parentNode && isLiveCanvas(image) &&
      typeof image.animate === "function") {
      // A run starts over from its first frame: fade to it from the last one.
      tile.under = old;
      old.after(image);
      image.classList.add("fx-thumb-over");
      image.animate([{ opacity: 0 }, { opacity: 1 }], FADE_MS).onfinish = () => {
        image.classList.remove("fx-thumb-over");
        if (tile.under !== old) return;
        old.remove();
        tile.under = undefined;
      };
    } else if (old?.parentNode) old.replaceWith(image);
    else tile.host.replaceChildren(image);
    if (tile.url) URL.revokeObjectURL(tile.url);
    tile.image = image;
    if (url) tile.url = url;
    else delete tile.url;
  }

  /** Stop this tile's render (the frame on screen stays). */
  private cancel(tile: Thumbnail): void {
    const job = tile.request?.job;
    if (job !== undefined) {
      this.jobs.delete(job);
      this.send({ cancel: job });
    }
    const live = tile.request?.live;
    if (live) {
      this.lives.delete(live.id);
      this.send({ cancel: live.id });
    }
    delete tile.request;
  }

  /** Off screen or the list is gone: stop rendering and drop the image. */
  private close(tile: Thumbnail): void {
    this.cancel(tile);
    tile.shown = (tile.shown ?? 0) + 1;
    tile.under?.remove();
    tile.under = undefined;
    if (tile.image) {
      if (isLiveCanvas(tile.image)) keepLastFrame(tile, tile.image);
      tile.image.removeAttribute("src");
      tile.image.remove();
      delete tile.image;
    }
    if (tile.url) {
      URL.revokeObjectURL(tile.url);
      delete tile.url;
    }
  }

  reset(): void {
    this.observer?.disconnect();
    for (const tile of this.visible) this.close(tile);
    this.tiles.clear();
    this.visible.clear();
    this.layouts.clear();
    this.revisions.clear();
  }

  dispose(): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.unsubscribeMaps();
    this.reset();
    this.worker?.terminate();
    delete this.worker;
  }
}
