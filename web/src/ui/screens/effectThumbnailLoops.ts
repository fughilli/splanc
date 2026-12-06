import type { EffectScene } from "../../effects/scene";
import { isTopologyAware, mayAnimate } from "../../fx/effectTopology";
import { PREVIEW_FPS } from "../../fx/previewGrid";
import { prepareEffectFrames, type PreparedEffectFrames } from "../../fx/previewVideo";
import { blendThumbnailFrame, repeatsThumbnailStart, thumbnailDifference } from "../../fx/thumbnailLoop";
import { loadSceneLayout } from "../../store/previewMap";
import { STARTER_ANIMATION_SUFFIX, starterThumbnail } from "./starterThumbnails";

const SIZE = 24;
const FPS = 12;
const FRAME_MS = 1000 / FPS;
const MIN_LOOP_FRAMES = 3 * FPS;
const MAX_CAPTURE_FRAMES = 12 * FPS;
const FADE_FRAMES = 9;
const FREEZE_CHECK_FRAMES = 3 * FPS;
const STEPS_PER_FRAME = PREVIEW_FPS / FPS;
// Keep a full desktop grid moving at once. Only a few of those recordings
// advance on each display frame.
const MAX_RECORDINGS = 12;
const MAX_PREPARATIONS = 2;
const MAX_SAMPLES_PER_FRAME = 3;
const SAMPLE_BUDGET_MS = 4;
// Visible loops stay usable. Limit how many pixels are retained offscreen.
const MAX_CACHE_BYTES = 3 * 1024 * 1024;
const FRAME_BYTES = SIZE * SIZE * 4;

interface Recording {
  producer: PreparedEffectFrames;
  frames: ImageData[];
  nextAt: number;
  travelled: number;
  mayAnimate: boolean;
}

interface Thumbnail {
  host: HTMLElement;
  id: string;
  source: string;
  scene?: EffectScene | undefined;
  sceneKey: string;
  starter?: string;
  image?: HTMLImageElement;
  context?: CanvasRenderingContext2D;
  recording?: Recording;
  loop?: ImageData[];
  playbackStart?: number;
  displayedFrame: number;
  failed: boolean;
}

interface CachedLoop {
  source: string;
  sceneKey: string;
  frames: ImageData[];
}

/** Record frames as the card plays, then replay the pixels after freeing its VM. */
export class EffectThumbnailLoops {
  private readonly tiles = new Map<Element, Thumbnail>();
  private readonly visible = new Set<Thumbnail>();
  private readonly preparing = new Set<Thumbnail>();
  private readonly cache = new Map<string, CachedLoop>();
  private cachedBytes = 0;
  private readonly observer = typeof IntersectionObserver === "undefined" ? null :
    new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const tile = this.tiles.get(target);
        if (!tile) continue;
        if (isIntersecting) this.enter(tile);
        else this.leave(tile);
      }
      this.pump();
    });
  private recordings = 0;
  private preparingPoster = false;
  private raf = 0;

  constructor(private animate: boolean) {
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  setAnimate(animate: boolean): void {
    if (animate === this.animate) return;
    this.animate = animate;
    this.cache.clear();
    this.cachedBytes = 0;
    for (const tile of this.visible) {
      this.stopRecording(tile);
      delete tile.loop;
      delete tile.playbackStart;
    }
    this.pump();
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      for (const tile of this.visible) {
        delete tile.playbackStart;
        this.removeStarterImage(tile);
      }
    }
    this.pump();
  };

  observe(host: HTMLElement, id: string, source: string, scene?: EffectScene): void {
    const tile: Thumbnail = {
      host, id, source, scene, sceneKey: scene ? JSON.stringify(scene) : "",
      displayedFrame: -1, failed: false,
    };
    const starter = scene ? undefined : starterThumbnail(id, source);
    if (starter) tile.starter = starter;
    this.tiles.set(host, tile);
    if (this.observer) this.observer.observe(host);
    else queueMicrotask(() => {
      if (this.tiles.get(host) !== tile || !host.isConnected) return;
      this.enter(tile);
      this.pump();
    });
  }

  private enter(tile: Thumbnail): void {
    if (this.visible.has(tile)) return;
    this.visible.add(tile);
    if (tile.starter) return;
    const cached = this.takeCached(tile.id);
    if (cached?.source !== tile.source || cached.sceneKey !== tile.sceneKey) return;
    const ctx = this.context(tile);
    if (!ctx) return;
    tile.loop = cached.frames;
    ctx.putImageData(cached.frames[0]!, 0, 0);
    tile.displayedFrame = 0;
  }

  private showStarterImage(tile: Thumbnail, starter: string): void {
    const url = `${starter}${this.animate ? STARTER_ANIMATION_SUFFIX : ".png"}`;
    if (tile.image?.src === url) return;
    this.removeStarterImage(tile);
    const image = document.createElement("img");
    image.alt = "";
    image.className = "fx-thumb-video";
    image.decoding = "async";
    image.setAttribute("elementtiming", "effects-library-thumbnail");
    image.addEventListener("error", () => {
      if (tile.image !== image) return;
      this.removeStarterImage(tile);
      delete tile.starter;
      this.pump();
    }, { once: true });
    tile.image = image;
    image.src = url;
    tile.host.replaceChildren(image);
  }

  private removeStarterImage(tile: Thumbnail): void {
    const image = tile.image;
    if (!image) return;
    delete tile.image;
    image.removeAttribute("src");
    image.remove();
  }

  private context(tile: Thumbnail): CanvasRenderingContext2D | null {
    if (tile.context) return tile.context;
    const canvas = document.createElement("canvas");
    canvas.width = SIZE;
    canvas.height = SIZE;
    canvas.className = "fx-thumb-video";
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    tile.context = ctx;
    tile.host.replaceChildren(canvas);
    return ctx;
  }

  private leave(tile: Thumbnail): void {
    this.visible.delete(tile);
    this.removeStarterImage(tile);
    this.stopRecording(tile);
    if (tile.loop) {
      this.takeCached(tile.id);
      this.cache.set(tile.id, { source: tile.source, sceneKey: tile.sceneKey, frames: tile.loop });
      this.cachedBytes += tile.loop.length * FRAME_BYTES;
      for (const id of this.cache.keys()) {
        if (this.cachedBytes <= MAX_CACHE_BYTES) break;
        this.takeCached(id);
      }
    }
    delete tile.loop;
    delete tile.playbackStart;
    tile.failed = false;
  }

  private takeCached(id: string): CachedLoop | undefined {
    const cached = this.cache.get(id);
    if (cached) {
      this.cache.delete(id);
      this.cachedBytes -= cached.frames.length * FRAME_BYTES;
    }
    return cached;
  }

  private pump(): void {
    if (document.hidden) {
      this.syncClock();
      return;
    }
    for (const tile of this.visible) {
      if (!tile.host.isConnected) continue;
      if (tile.starter) {
        this.showStarterImage(tile, tile.starter);
        continue;
      }
      if (this.recordings + this.preparing.size >= MAX_RECORDINGS || this.preparing.size >= MAX_PREPARATIONS) continue;
      if (tile.loop || tile.recording || tile.failed || this.preparing.has(tile)) continue;
      void this.prepare(tile);
    }
    if (this.animate && !this.preparingPoster && this.preparing.size < MAX_PREPARATIONS) {
      for (const tile of this.visible) {
        if (!tile.host.isConnected || tile.starter || tile.context || tile.recording || tile.failed || this.preparing.has(tile)) continue;
        // Paint one frame on cards waiting for a recording slot.
        this.preparingPoster = true;
        void this.prepare(tile, true);
        break;
      }
    }
    this.syncClock();
  }

  private async prepare(tile: Thumbnail, poster = false): Promise<void> {
    this.preparing.add(tile);
    try {
      const scene = tile.scene;
      const layout = scene ? await loadSceneLayout(scene.mapId) : undefined;
      if (document.hidden || !this.visible.has(tile) || !tile.host.isConnected) return;
      const producer = await prepareEffectFrames(tile.source, {
        size: SIZE, showUnlit: true, preferStrip: true, layout, uniforms: scene?.uniforms,
      });
      if (document.hidden || !this.visible.has(tile) || !tile.host.isConnected) {
        producer?.preview.dispose();
        return;
      }
      if (!producer) {
        tile.failed = true;
        return;
      }
      if (poster) {
        try {
          const ctx = this.context(tile);
          if (!ctx) throw new Error("No thumbnail canvas context");
          const image = ctx.createImageData(SIZE, SIZE);
          image.data.set(producer.frame(0));
          ctx.putImageData(image, 0, 0);
        } finally {
          producer.preview.dispose();
        }
      } else {
        tile.recording = { producer, frames: [], nextAt: 0, travelled: 0, mayAnimate: mayAnimate(tile.source) };
        this.recordings++;
      }
    } catch {
      tile.failed = true;
    } finally {
      this.preparing.delete(tile);
      if (poster) this.preparingPoster = false;
      this.pump();
    }
  }

  private recordFrame(tile: Thumbnail, recording: Recording, now: number): void {
    const ctx = this.context(tile);
    if (!ctx) throw new Error("No thumbnail canvas context");
    const index = recording.frames.length;
    const last = this.animate
      ? index * STEPS_PER_FRAME
      : isTopologyAware(tile.source) ? 47 : 11;
    const start = this.animate && index > 0 ? last - STEPS_PER_FRAME + 1 : 0;
    for (let i = start; i < last; i++) recording.producer.frame(i, false);
    const image = ctx.createImageData(SIZE, SIZE);
    image.data.set(recording.producer.frame(last));

    const first = recording.frames[0];
    const fadeStart = MAX_CAPTURE_FRAMES - FADE_FRAMES;
    if (first) {
      recording.travelled = Math.max(recording.travelled, thumbnailDifference(first, image));
      const finished = index === MAX_CAPTURE_FRAMES - 1;
      if (recording.travelled === 0 && (finished || (index >= FREEZE_CHECK_FRAMES && !recording.mayAnimate))) {
        this.finishRecording(tile, [first], 0, now);
        return;
      }
      if (index >= MIN_LOOP_FRAMES + 2 && index < fadeStart &&
        repeatsThumbnailStart(recording.frames, image, recording.travelled)) {
        // The two preceding frames matched loop frames zero and one.
        ctx.putImageData(recording.frames[2]!, 0, 0);
        this.finishRecording(tile, recording.frames.slice(0, index - 2), 2, now);
        return;
      }
    }
    if (index >= fadeStart) {
      const fadeFrame = index - fadeStart;
      blendThumbnailFrame(image, recording.frames[fadeFrame]!, fadeFrame / (FADE_FRAMES - 1));
    }
    ctx.putImageData(image, 0, 0);
    recording.frames.push(image);
    if (!this.animate) {
      this.finishRecording(tile, recording.frames, 0, now);
    } else if (recording.frames.length === MAX_CAPTURE_FRAMES) {
      // The final blended frame equals the last skipped head frame.
      this.finishRecording(tile, recording.frames.slice(FADE_FRAMES), index - FADE_FRAMES, now);
    } else {
      // Catch small display-timing errors without rushing frames after a stall.
      recording.nextAt = Math.max(recording.nextAt + FRAME_MS, now + FRAME_MS / 2);
      if (index === 0) recording.nextAt = now + FRAME_MS;
    }
  }

  private finishRecording(tile: Thumbnail, frames: ImageData[], index: number, now: number): void {
    tile.loop = frames;
    tile.displayedFrame = index;
    tile.playbackStart = now - index * FRAME_MS;
    this.stopRecording(tile);
  }

  private stopRecording(tile: Thumbnail): void {
    if (!tile.recording) return;
    tile.recording.producer.preview.dispose();
    delete tile.recording;
    this.recordings--;
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (document.hidden) return;
    const due: Array<{ tile: Thumbnail; recording: Recording }> = [];
    for (const tile of this.visible) {
      if (tile.recording) {
        if (tile.recording.nextAt <= now) due.push({ tile, recording: tile.recording });
      } else if (tile.loop && tile.loop.length > 1) {
        tile.playbackStart ??= now;
        const frame = Math.floor((now - tile.playbackStart) / FRAME_MS) % tile.loop.length;
        if (frame === tile.displayedFrame) continue;
        tile.context?.putImageData(tile.loop[frame]!, 0, 0);
        tile.displayedFrame = frame;
      }
    }
    // Serving the oldest deadline first starts newly visible cards promptly
    // and shares time between recordings if the display can't keep up.
    due.sort((a, b) => a.recording.nextAt - b.recording.nextAt);
    const deadline = performance.now() + SAMPLE_BUDGET_MS;
    for (let i = 0; i < Math.min(due.length, MAX_SAMPLES_PER_FRAME); i++) {
      if (i > 0 && performance.now() >= deadline) break;
      const { tile, recording } = due[i]!;
      try {
        this.recordFrame(tile, recording, now);
      } catch {
        this.stopRecording(tile);
        tile.failed = true;
      }
    }
    this.pump();
  };

  private syncClock(): void {
    const playing = !document.hidden &&
      (this.recordings > 0 || [...this.visible].some((tile) => (tile.loop?.length ?? 0) > 1));
    if (playing && !this.raf) this.raf = requestAnimationFrame(this.tick);
    if (!playing && this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  reset(): void {
    this.observer?.disconnect();
    this.tiles.clear();
    for (const tile of this.visible) this.leave(tile);
    this.syncClock();
  }

  dispose(): void {
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.reset();
    this.cache.clear();
    this.cachedBytes = 0;
  }
}
