/**
 * Live effect thumbnails (worker side): each visible tile runs the firmware VM
 * and paints its own OffscreenCanvas, at the tile's native resolution and 60 FPS
 * for as long as the device keeps up (previewQuality.ts).
 */

import { blendPixels } from "./deckMix";
import { isTopologyAware, usesPersistentPixels } from "./effectTopology";
import { PREVIEW_FPS } from "./previewGrid";
import { planPreviewLevels, PreviewCost } from "./previewQuality";
import { makeFrameProducer, prepareEffectFrames, type FrameProducer, type PreparedEffectFrames } from "./previewVideo";
import type { ThumbnailRender } from "./thumbnailFrames";

export interface LiveRender extends ThumbnailRender {
  canvas: OffscreenCanvas;
  /** Native edge of the tile, in device pixels. */
  size: number;
}

/** Which tiles a mix blends; null = that deck shows nothing. */
export interface MixSources {
  id: number;
  a: number | null;
  b: number | null;
}

/** A tile that shows two others through the crossfader. */
export interface MixRender extends MixSources {
  canvas: OffscreenCanvas;
  size: number;
}

interface Mix {
  sources: MixSources;
  ctx: OffscreenCanvasRenderingContext2D;
  image: ImageData;
}

type Values = { slot: number; value: number[] }[];

/** Per 60 Hz frame (16.7 ms), leaving room to present and to take messages. */
const BUDGET_MS = 11;
const PLAN_EVERY_MS = 500;
/** After a stall, catch up at most this many simulation frames. */
const MAX_CATCH_UP = 4;
const FRAMES_PER_MS = PREVIEW_FPS / 1000;

interface Tile {
  job: LiveRender;
  ctx: OffscreenCanvasRenderingContext2D;
  prepared: PreparedEffectFrames;
  producer: FrameProducer;
  image: ImageData;
  cost: PreviewCost;
  /** When simulation frame 0 was due; undefined until the first frame. */
  epoch?: number;
  /** Simulation frames run so far. */
  frame: number;
}

type Schedule = (frame: (now: number) => void) => unknown;
const nextFrame: Schedule = (frame) =>
  typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(frame)
    : setTimeout(() => frame(performance.now()), 1000 / PREVIEW_FPS);

export class LiveTiles {
  private readonly tiles = new Map<number, Tile>();
  private readonly wanted = new Set<number>();
  private paused = false;
  private scheduled = false;
  private plannedAt = 0;
  // Keyed by tile id and kept apart from `tiles`: they may arrive while it compiles, and a
  // still (no motion) has no entry there.
  private readonly images = new Map<number, ImageData>();
  private readonly frozen = new Set<number>();
  private readonly values = new Map<number, Values>();
  private readonly mixes = new Map<number, Mix>();
  private fader = { position: 0, mode: 0 };
  private mixDue = false;

  constructor(private readonly painted: (id: number) => void, private readonly schedule: Schedule = nextFrame) {}

  /** Throws when the effect doesn't compile or the canvas can't be drawn to. */
  async add(job: LiveRender): Promise<void> {
    this.wanted.add(job.id);
    const ctx = job.canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("No 2D canvas in this worker");
    const prepared = await prepareEffectFrames(job.source, options(job, 1));
    if (!prepared) throw new Error("Effect could not be compiled");
    if (!this.wanted.has(job.id)) {
      prepared.preview.dispose();
      return;
    }
    const tile: Tile = {
      job, ctx, prepared, producer: prepared, image: imageFor(job, ctx, prepared, 1), cost: new PreviewCost(), frame: 0,
    };
    this.applyValues(job.id, prepared);
    this.images.set(job.id, tile.image);
    if (!job.animate) {
      // Advance a little so even a sparse wave is visible in the still.
      try {
        this.advance(tile, isTopologyAware(job.source) ? 48 : 12);
      } finally {
        prepared.preview.dispose();
      }
      this.touchMixes();
      this.painted(job.id);
      return;
    }
    this.tiles.set(job.id, tile);
    this.advance(tile, 1);
    this.painted(job.id);
    this.run();
  }

  remove(id: number): void {
    this.wanted.delete(id);
    this.tiles.get(id)?.prepared.preview.dispose();
    this.tiles.delete(id);
    this.images.delete(id);
    this.frozen.delete(id);
    this.values.delete(id);
    this.mixes.delete(id);
  }

  /** Hold a tile on its current frame (a paused deck). */
  setFrozen(id: number, on: boolean): void {
    if (on) this.frozen.add(id);
    else this.frozen.delete(id);
  }

  /** Set a tile's uniforms live, by slot. */
  setValues(id: number, values: Values): void {
    this.values.set(id, values);
    const tile = this.tiles.get(id);
    if (tile) this.applyValues(id, tile.prepared);
  }

  private applyValues(id: number, { preview }: PreparedEffectFrames): void {
    for (const { slot, value } of this.values.get(id) ?? []) preview.setUniform(slot, value);
  }

  addMix({ canvas, size, ...sources }: MixRender): void {
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    canvas.width = size;
    canvas.height = size;
    this.mixes.set(sources.id, { sources, ctx, image: new ImageData(size, size) });
    this.touchMixes();
  }

  setMixSources(sources: MixSources): void {
    const mix = this.mixes.get(sources.id);
    if (!mix) return;
    mix.sources = sources;
    this.touchMixes();
  }

  setFader(position: number, mode: number): void {
    this.fader = { position, mode };
    this.touchMixes();
  }

  private touchMixes(): void {
    this.mixDue = this.mixes.size > 0;
    this.run();
  }

  private paintMixes(): void {
    this.mixDue = false;
    for (const { sources: { a, b }, ctx, image } of this.mixes.values()) {
      const from = (id: number | null): ImageData | null => (id === null ? null : this.images.get(id) ?? null);
      blendPixels(from(a), from(b), this.fader.position, this.fader.mode, image);
      ctx.putImageData(image, 0, 0);
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.run();
  }

  private run(): void {
    if (this.scheduled || this.paused || (!this.tiles.size && !this.mixDue)) return;
    this.scheduled = true;
    this.schedule((now) => {
      this.scheduled = false;
      if (this.paused) return;
      for (const tile of [...this.tiles.values()]) {
        try {
          this.drawIfDue(tile, now);
        } catch {
          this.remove(tile.job.id); // its last frame stays up
        }
      }
      if (this.mixDue) this.paintMixes();
      if (now - this.plannedAt >= PLAN_EVERY_MS) {
        this.plannedAt = now;
        this.plan(now);
      }
      this.run();
    });
  }

  private drawIfDue(tile: Tile, now: number): void {
    if (this.frozen.has(tile.job.id)) return;
    tile.epoch ??= now - tile.frame / FRAMES_PER_MS;
    const elapsed = (now - tile.epoch) * FRAMES_PER_MS;
    const due = Math.round(elapsed) + 1;
    let steps = due - tile.frame;
    const { every } = tile.cost.settings;
    if (steps < 1) return;
    // At reduced rates, neighbouring tiles take turns.
    if ((due + tile.job.id) % every !== 0 && steps < every) return;
    if (steps > MAX_CATCH_UP) {
      tile.epoch += (steps - MAX_CATCH_UP) / FRAMES_PER_MS;
      steps = MAX_CATCH_UP;
    }
    // Ease the clock into step with the display. Between two of its refreshes, the
    // smallest timing jitter would skip one frame and double the next.
    tile.epoch += ((elapsed - Math.round(elapsed)) / FRAMES_PER_MS) * 0.1;
    const start = performance.now();
    this.advance(tile, steps);
    const end = performance.now();
    tile.cost.record(end - start, end);
  }

  private advance(tile: Tile, steps: number): void {
    const last = tile.frame + steps - 1;
    while (tile.frame < last) tile.producer.frame(tile.frame++, false);
    tile.producer.frame(tile.frame++);
    tile.ctx.putImageData(tile.image, 0, 0);
    this.mixDue = this.mixes.size > 0;
  }

  private async rescale(tile: Tile, scale: number): Promise<void> {
    const { job } = tile;
    const old = tile.prepared;
    // The VM carries its state over to a new LED count, except per-LED buffers:
    // their old contents would land on the wrong pixels, so those start afresh.
    const fresh = usesPersistentPixels(job.source) ? await prepareEffectFrames(job.source, options(job, scale)) : null;
    if (this.tiles.get(job.id) !== tile || tile.prepared !== old || tile.cost.settings.scale !== scale) {
      fresh?.preview.dispose();
      return;
    }
    if (fresh) {
      old.preview.dispose();
      tile.prepared = fresh;
      this.applyValues(job.id, fresh);
    }
    tile.producer = fresh ?? makeFrameProducer(old.preview, job.source, options(job, scale));
    const image = imageFor(job, tile.ctx, tile.producer, scale);
    tile.image = image;
    this.images.set(job.id, image);
    // Resizing cleared the canvas: paint before it is presented.
    this.advance(tile, 1);
  }

  private plan(now: number): void {
    const tiles = [...this.tiles.values()];
    const levels = planPreviewLevels(tiles.map((tile) => tile.cost), BUDGET_MS, now);
    tiles.forEach((tile, i) => {
      const before = tile.cost.settings.scale;
      tile.cost.setLevel(levels[i]!);
      const { scale } = tile.cost.settings;
      if (scale !== before) this.rescale(tile, scale).catch(() => this.remove(tile.job.id));
    });
  }
}

function options(job: LiveRender, scale: number) {
  return {
    size: edge(job, scale), showUnlit: true, preferStrip: true, scalable: true, layout: job.layout, uniforms: job.uniforms,
  };
}

function edge(job: LiveRender, scale: number): number {
  return Math.max(24, Math.round(job.size * scale));
}

/** Size the canvas and wrap the producer's reused pixel buffer, without copying. */
function imageFor(job: LiveRender, ctx: OffscreenCanvasRenderingContext2D, { pixels }: FrameProducer, scale: number): ImageData {
  const size = edge(job, scale);
  ctx.canvas.width = size;
  ctx.canvas.height = size;
  return new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), size, size);
}
