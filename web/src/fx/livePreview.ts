/**
 * Browser VM preview with still and animated playback. The default canvas
 * draws the same grid or tree used by WebM previews. Callers can also supply
 * a fixture renderer and control playback with play(), pause(), and dispose().
 */

import type { FxPreview } from "./preview";
import { prepareEffectFrames } from "./previewVideo";
import { PREVIEW_SIZE, PREVIEW_FPS } from "./previewGrid";

/** Cap live redraws (multiple tiles animate at once; the VM tick is the cost). */
const DRAW_FPS = 30;

/** Shortest time between draws. At the full rate, allow for display timing jitter:
 * a frame arriving a hair early must not be skipped. */
function frameGap(fps: number): number {
  return 1000 / fps - (fps >= PREVIEW_FPS ? 3 : 0);
}

export class LiveEffectPreview {
  private raf = 0;
  private running = false;
  private disposed = false;
  private frame = 0;
  private lastDrawMs = 0;

  constructor(
    private readonly preview: FxPreview,
    private readonly draw: (frame: number, steps: number) => void,
    private readonly drawFps: () => number = () => DRAW_FPS,
  ) {}

  /**
   * Compile `source`, spin up the VM, and bind it to `canvas` (sized to 64×64).
   * Returns null when the source doesn't compile or 2D canvas is unavailable.
   */
  static async create(canvas: HTMLCanvasElement, source: string): Promise<LiveEffectPreview | null> {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const producer = await prepareEffectFrames(source);
    if (!producer) return null;
    const image = ctx.createImageData(PREVIEW_SIZE, PREVIEW_SIZE);
    return new LiveEffectPreview(producer.preview, (frame, steps) => {
      for (let i = 0; i < steps - 1; i++) producer.frame(frame + i, false);
      const rgba = producer.frame(frame + steps - 1);
      image.data.set(rgba);
      ctx.putImageData(image, 0, 0);
    });
  }

  setUniform(slot: number, value: number[]): void {
    this.preview.setUniform(slot, value);
  }

  /** Let effects with state settle briefly before showing a still thumbnail. */
  drawStill(frames = 12): void {
    this.step(frames);
  }

  /**
   * Start (or resume) the animation. No-op if already running or disposed.
   * Paces by REAL elapsed time (not per-rAF) so playback speed is independent of
   * the display refresh — a 120 Hz screen wouldn't run the effect at 2×.
   */
  play(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    this.lastDrawMs = 0;
    const loop = (now: number): void => {
      if (!this.running) return;
      if (this.lastDrawMs === 0) {
        this.lastDrawMs = now;
        this.step(1);
      } else if (now - this.lastDrawMs >= frameGap(this.drawFps())) {
        // Advance the VM by however many 60 fps steps really elapsed (capped so a
        // background stall doesn't cause a huge catch-up burst), draw the last.
        const steps = Math.min(4, Math.max(1, Math.round(((now - this.lastDrawMs) / 1000) * PREVIEW_FPS)));
        this.lastDrawMs = now;
        this.step(steps);
      }
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  /** Tick the VM `n` frames and paint the last. */
  private step(n: number): void {
    this.draw(this.frame, n);
    this.frame += n;
  }

  /** Stop animating but keep the VM (so play() resumes where it left off). */
  pause(): void {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    this.preview.dispose();
  }
}
