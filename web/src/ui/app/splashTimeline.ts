/**
 * The startup splash's timeline: the drop falls and splashes into the mark
 * (shared/brand/splash/frames.json, `titleFrames`), the finished mark rests for a
 * moment, then the app takes over.
 *
 * Pure (no DOM), so the unit tests can check the timing.
 */

/** Initial hold on the bare backdrop (s), then the approved motion plays. */
export const BLACK = 1 / 30;
/** How long the finished mark rests before the app takes over (s). */
export const REST = 0.4;

/** The finished mark's box in the samples' own units [x0, y0, x1, y1]. */
export const MARK_BOX = [107, 0, 154.6, 45] as const;
/** The stage: a square centred on the finished mark, about twice its size. The falling
 * drop starts above it (the stage doesn't clip). */
export const STAGE_SIZE = 96;
export const STAGE_VIEWBOX = [
  (MARK_BOX[0] + MARK_BOX[2]) / 2 - STAGE_SIZE / 2,
  (MARK_BOX[1] + MARK_BOX[3]) / 2 - STAGE_SIZE / 2,
  STAGE_SIZE,
  STAGE_SIZE,
] as const;

/** The whole splash's length (s) for the given sample times. */
export const splashSeconds = (times: readonly number[]): number => BLACK + (times.at(-1) ?? 0) + REST;

/** The sample on screen `t` seconds in: the nearest one, never interpolated; null during the hold. */
export function splashSample(t: number, times: readonly number[]): number | null {
  if (t < BLACK - 1e-9) return null;
  const at = t - BLACK;
  let best = 0;
  for (let i = 1; i < times.length; i++) {
    if (Math.abs(times[i]! - at) < Math.abs(times[best]! - at)) best = i;
  }
  return best;
}
