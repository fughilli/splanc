import type { EffectScene } from "../../effects/scene";
import type { ThumbnailRender, ThumbnailReply, ThumbnailRequest } from "../../fx/thumbnailFrames";
import { mapStore } from "../../store/mapStore";
import { thumbnailCache } from "../../store/previewCache";
import { loadSceneLayout } from "../../store/previewMap";

// Change when the renderer or bundled map geometry changes.
const RENDER_VERSION = 1;
const MAX_RENDERING = 12;

interface Request {
  key?: string;
  input?: Omit<ThumbnailRender, "id">;
  job?: number;
  poster?: Blob;
}

interface Thumbnail {
  host: HTMLElement;
  id: string;
  source: string;
  scene: EffectScene | undefined;
  request?: Request;
  image?: HTMLImageElement;
  url?: string;
}

/** Visible cards share one worker. Every effect uses the same cache and native
 * image playback path, including the samples seeded on first use. */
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
  private readonly unsubscribeMaps = mapStore.subscribe(() => {
    this.revisions.clear();
    this.layouts.clear();
    for (const tile of this.visible) {
      if (!tile.scene) continue;
      this.close(tile);
      this.open(tile);
    }
  });
  private worker?: Worker;
  private nextId = 0;

  constructor(private animate: boolean, private readonly makeWorker: () => Worker) {
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  setAnimate(animate: boolean): void {
    if (animate === this.animate) return;
    this.animate = animate;
    for (const tile of this.visible) {
      this.close(tile);
      this.open(tile);
    }
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      this.layouts.clear();
      this.revisions.clear();
    }
    for (const tile of this.visible) {
      if (document.hidden) this.close(tile);
      else this.open(tile);
    }
  };

  observe(host: HTMLElement, id: string, source: string, scene?: EffectScene): void {
    const tile: Thumbnail = { host, id, source, scene };
    this.tiles.set(host, tile);
    if (this.observer) this.observer.observe(host);
    else queueMicrotask(() => {
      if (this.tiles.get(host) !== tile || !host.isConnected) return;
      this.visible.add(tile);
      this.open(tile);
    });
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
    const cached = await thumbnailCache.get(tile.id, key);
    if (tile.request !== request) return;
    if (cached) {
      request.poster = cached.poster;
      this.show(tile, (this.animate && cached.loop) || cached.poster);
      if (!this.animate || cached.loop !== undefined) return;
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

  private pump(): void {
    if (document.hidden) return;
    for (const tile of this.visible) {
      if (this.jobs.size >= MAX_RENDERING) break;
      const request = tile.request;
      if (!request?.input || !tile.host.isConnected) continue;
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
    if (!tile.image) {
      tile.image = document.createElement("img");
      tile.image.alt = "";
      tile.image.className = "fx-thumb-video";
      tile.image.decoding = "sync";
      tile.image.setAttribute("elementtiming", "effects-library-thumbnail");
      tile.host.replaceChildren(tile.image);
    }
    tile.image.src = url;
    if (tile.url) URL.revokeObjectURL(tile.url);
    tile.url = url;
  }

  private close(tile: Thumbnail): void {
    const job = tile.request?.job;
    if (job !== undefined) {
      this.jobs.delete(job);
      this.send({ cancel: job });
    }
    delete tile.request;
    if (tile.image) {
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
