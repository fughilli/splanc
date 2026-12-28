/**
 * Live effect thumbnails (worker side): each visible tile runs the firmware VM
 * and paints its own OffscreenCanvas, at the tile's native resolution and 60 FPS
 * for as long as the device keeps up (previewQuality.ts).
 */

import { BLACK, blendPixels, type Pixels } from "./deckMix";
import { isTopologyAware, usesPersistentPixels } from "./effectTopology";
import { PREVIEW_FPS } from "./previewGrid";
import { planPreviewLevels, PreviewCost } from "./previewQuality";
import { makeFrameProducer, prepareEffectFrames, type FrameProducer, type PreparedEffectFrames } from "./previewVideo";
import type { RoomPlace } from "./preview";
import { withShared } from "./sharedState";
import type { ThumbnailRender } from "./thumbnailFrames";

export interface LiveRender extends ThumbnailRender {
  canvas: OffscreenCanvas;
  /** Native edge of the tile, in device pixels. */
  size: number;
  /** On the show's clock (Show Mode): tiles of one deck run in step, as a mesh does. */
  show?: { deck: number; since: number } | undefined;
  /** Where the fixture is in the room. */
  room?: RoomPlace | undefined;
}

/** The show's clock, and what a deck of the connected lamp held on it. Times on the page
 * and in the worker are both ms since 1970 on the monotonic clock ({@link wallNow}). */
export interface ShowSync {
  /** When the show's time was 0. */
  origin: number;
  /** The lamp's state words for `deck` at show time `time` (s), for its `shared state`. */
  lamp?: { deck: number; time: number; words: Uint32Array } | undefined;
}

/** ms since 1970 that never step: the page's and its worker's performance clocks start at
 * different moments. */
export function wallNow(now: number = performance.now()): number {
  return performance.timeOrigin + now;
}

/** Which tiles a mix blends; null = that deck doesn't take part. */
export interface MixSources {
  id: number;
  a: number | "black" | null;
  b: number | "black" | null;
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
/** A tile on the show's clock runs every frame it missed: the last of them one by one, and
 * a longer gap before those in at most this many larger steps. */
const FINE_FRAMES = 120;
const MAX_COARSE_STEPS = 600;
const COARSE_FRAMES = 6;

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
  /** The show's clock: {@link wallNow} at show time 0. */
  private origin: number | null = null;
  /** The last frame's time (rAF's clock). */
  private now = 0;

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
    if (job.show) {
      this.origin ??= job.show.since;
      this.join(tile, job.show);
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
    if (on) {
      this.frozen.add(id);
      return;
    }
    if (!this.frozen.delete(id)) return;
    // The show went on meanwhile; the effect carries on from where it was paused.
    const tile = this.tiles.get(id);
    if (!tile?.job.show) return;
    this.seek(tile, this.showFrame());
    this.copyShared(tile);
  }

  /** Follow the show's clock and the lamp's `shared state`. */
  sync({ origin, lamp }: ShowSync): void {
    const before = this.origin;
    const moved = before === null ? 0 : (before - origin) * FRAMES_PER_MS;
    // Less than a frame is the clocks' noise: leave the previews running smoothly.
    if (before === null || Math.abs(moved) > 1) {
      this.origin = origin;
      for (const tile of this.tiles.values()) {
        if (tile.job.show) this.seek(tile, Math.max(0, tile.frame + Math.round(moved)));
      }
    }
    if (!lamp) return;
    for (const tile of this.tiles.values()) {
      if (tile.job.show?.deck === lamp.deck && !this.frozen.has(tile.job.id)) this.takeLamp(tile, lamp.time, lamp.words);
    }
  }

  /** Simulation frames of the show due by now. */
  private showFrame(): number {
    return Math.max(0, Math.round((wallNow(Math.max(this.now, performance.now())) - (this.origin ?? 0)) * FRAMES_PER_MS));
  }

  /** Move a tile on the clock, `frame` being the next one to draw: it runs at
   * `frame / PREVIEW_FPS`. The one before it runs here, so that the program knows the clock
   * is there and a phase_sync() goes on from a phase it is then given. */
  private seek(tile: Tile, frame: number): void {
    tile.frame = Math.max(0, frame - 1);
    tile.prepared.preview.seek((tile.frame - 1) / PREVIEW_FPS);
    this.catchUp(tile, frame);
  }

  /** Start a tile that was cued at `since`: run what it missed while it compiled, then take
   * the shared values from a tile that is already running. */
  private join(tile: Tile, { since }: { since: number }): void {
    const due = this.showFrame();
    const cued = Math.round((since - (this.origin ?? since)) * FRAMES_PER_MS);
    this.seek(tile, Math.min(due, Math.max(0, cued)));
    this.catchUp(tile, due);
    this.copyShared(tile);
  }

  private catchUp(tile: Tile, due: number): void {
    const { prepared: { preview }, producer: { ledCount } } = tile;
    const far = due - tile.frame - FINE_FRAMES;
    if (far > 0) {
      const steps = Math.min(MAX_COARSE_STEPS, Math.ceil(far / COARSE_FRAMES));
      const from = tile.frame;
      for (let i = 1; i <= steps; i++) {
        const at = from + (far * i) / steps;
        preview.tick(at / PREVIEW_FPS, far / steps / PREVIEW_FPS, Math.floor(at), ledCount);
      }
      tile.frame = from + far;
    }
    while (tile.frame < due) tile.producer.frame(tile.frame++, false);
  }

  /** As a lamp rejoining a mesh: its `shared state` is what the others hold. */
  private copyShared(tile: Tile): void {
    const { preview, shared } = tile.prepared;
    if (!shared.length || !preview.canWatch) return;
    for (const other of this.tiles.values()) {
      if (other === tile || other.job.show?.deck !== tile.job.show?.deck || other.job.source !== tile.job.source) continue;
      if (this.frozen.has(other.job.id)) continue;
      this.catchUp(tile, other.frame);
      this.setShared(tile, other.frame - 1, other.prepared.preview.state());
      return;
    }
  }

  private takeLamp(tile: Tile, time: number, words: Uint32Array): void {
    const { shared, preview } = tile.prepared;
    if (!shared.length || !preview.canWatch) return;
    const frame = Math.round(time * PREVIEW_FPS);
    if (frame - tile.frame < MAX_CATCH_UP) this.catchUp(tile, frame + 1);
    this.setShared(tile, frame, words);
  }

  /** Give a tile the shared values another fixture held after `frame`, run on to where the
   * tile is. Everything else it holds is its own and stays. */
  private setShared(tile: Tile, frame: number, words: Uint32Array): void {
    const { prepared: { preview, shared }, producer: { ledCount } } = tile;
    const own = preview.state();
    let now = words;
    // Further apart than this, the two clocks don't agree: the values alone are the best guess.
    if (tile.frame - 1 > frame && tile.frame - frame <= FINE_FRAMES * 5) {
      const { clock } = preview;
      const arena = preview.arena();
      const run = (i: number): void => preview.tick(i / PREVIEW_FPS, 1 / PREVIEW_FPS, i, ledCount);
      // Running `frame` first tells the program its clock is there, so that a phase_sync()
      // goes on from the phase it is given instead of working out its own.
      preview.seek((frame - 1) / PREVIEW_FPS);
      run(frame);
      preview.setState(withShared(preview.state(), words, shared));
      for (let i = frame + 1; i < tile.frame; i++) run(i);
      now = preview.state();
      preview.setArena(arena);
      preview.clock = clock;
    }
    preview.setState(withShared(own, now, shared));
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
      const from = (id: number | "black" | null): Pixels | null =>
        id === "black" ? BLACK : id === null ? null : this.images.get(id) ?? null;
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
      this.now = now;
      if (this.origin !== null) {
        // Ease the clock into step with the display (as drawIfDue does a tile's own).
        const elapsed = (wallNow(now) - this.origin) * FRAMES_PER_MS;
        this.origin += ((elapsed - Math.round(elapsed)) / FRAMES_PER_MS) * 0.1;
      }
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
    if (tile.job.show) return this.drawOnShow(tile, now);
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

  /** Draw the show's frame for now. Where a tile of its own drops time it can't keep up
   * with, this one catches up without drawing: it must stay in step with the rest. */
  private drawOnShow(tile: Tile, now: number): void {
    const due = Math.round((wallNow(now) - this.origin!) * FRAMES_PER_MS) + 1;
    const { every } = tile.cost.settings;
    const steps = due - tile.frame;
    if (steps < 1 || ((due + tile.job.id) % every !== 0 && steps < every)) return;
    if (steps > MAX_CATCH_UP) this.catchUp(tile, due - 1);
    const start = performance.now();
    this.advance(tile, due - tile.frame);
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
      if (job.show && old.preview.canWatch) {
        fresh.preview.setState(old.preview.state());
        fresh.preview.clock = old.preview.clock;
      }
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
    size: edge(job, scale), showUnlit: true, preferStrip: true, scalable: true, layout: job.layout, room: job.room, uniforms: job.uniforms,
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
