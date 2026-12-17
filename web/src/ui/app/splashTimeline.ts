/**
 * The startup splash's timeline: the Pi bridge's boot animation
 * (pi/bridge/tools/gen_boot_frames.py, build_hdmi_frames), the reference consumer
 * of the canonical splash motion in shared/brand/splash/frames.json.
 *
 * Pure (no DOM), so the unit tests can hold it to the bridge's numbers. The
 * layout is the bridge's own: a 128×64 stage (its OLED panel; the HDMI output is
 * the same layout scaled), the logo 120 wide at y 8, the LED row at y 53. The
 * pixel boxes below are the bridge's rasterized mark/wordmark boxes for
 * web/public/icons/splanc.svg; the splash test pins that file's hash, so a logo
 * change fails there and these must be re-derived from gen_boot_frames.py.
 */

export const STAGE_W = 128;
export const STAGE_H = 64;
/** Initial hold on the bare backdrop (s), then the approved splash plays. */
export const BLACK = 1 / 30;
/** The intro's length (s); the app takes over after it. */
export const SECONDS = 2.0;

/** Logo units → stage px: scale = LOGO_W / logo width; the logo's top at LOGO_Y. */
export const LOGO_TRANSFORM = { scale: 0.7794333104550768, ox: 3.57355177058394, oy: 7.999844012868974 };
/** The finished mark's and wordmark's pixel boxes on the stage [x0, y0, x1, y1). */
export const MARK_PX = [87, 8, 124, 43] as const;
export const WORD_PX = [4, 17, 82, 41] as const;
/** The LED row: dot centres (x) on y DOTS_Y. */
export const DOTS_X = [5, 14, 22, 30, 39, 48, 56, 64, 73, 82, 90, 98, 107, 116, 124] as const;
export const DOTS_Y = 53;
/** The glint's band, top/bottom (the logo's height plus 2 px each side). */
export const GLINT_TOP = 6;
export const GLINT_BOTTOM = 44.579774162044416; // LOGO_Y + logo height × scale + 2
export const GLINT_OPACITY = 0.65;

const MARK_CX = (MARK_PX[0] + MARK_PX[2]) / 2;
/** The mark starts centred on the stage and glides to its place in the logo. */
export const START_DX = STAGE_W / 2 - MARK_CX;
/** The wordmark is wiped in away from the mark (the splash throws it out). */
export const WIPE_FROM_RIGHT = MARK_CX > (WORD_PX[0] + WORD_PX[2]) / 2;

export const easeOut = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
export function easeInOut(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;
}
export const phase = (t: number, a: number, b: number): number => clamp01((t - a) / (b - a));
function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

/** The saved sample nearest to `t` (s), clamped at either end: no interpolation. */
export function sampleIndex(times: readonly number[], t: number): number {
  let best = 0;
  for (let i = 1; i < times.length; i++) {
    if (Math.abs(times[i]! - t) < Math.abs(times[best]! - t)) best = i;
  }
  return best;
}

/** An LED dot: centre x, width (the chase's head is wider and white), colour index. */
export interface Dot {
  x: number;
  head: boolean;
}

export interface SplashState {
  /** The titleFrames sample on screen, or null during the initial hold. */
  sample: number | null;
  /** The mark's horizontal offset from its place in the logo (stage px). */
  dx: number;
  /** The wordmark's revealed span: clip from x to x + w (stage px); null = hidden. */
  wipe: { x: number; w: number } | null;
  /** The scan line's left edge while the wipe runs, else null. */
  bar: number | null;
  /** The LEDs lit so far (chase order). */
  dots: Dot[];
  /** The glint band's left x at the top edge, or null outside the glint. */
  glint: number | null;
}

/** The bridge's HDMI frame at `t` seconds into the intro, for the given sample times. */
export function splashState(t: number, times: readonly number[]): SplashState {
  const sample = t >= BLACK - 1e-9 ? sampleIndex(times, t - BLACK) : null;
  const dx = START_DX * (1 - easeInOut(phase(t, 0.45, 0.9)));

  let wipe: SplashState["wipe"] = null;
  let bar: number | null = null;
  const w = easeOut(phase(t, 0.7, 1.25));
  if (w > 0) {
    const span = (WORD_PX[2] - WORD_PX[0] + 3) * w;
    const edge = WIPE_FROM_RIGHT ? WORD_PX[2] + 1 - span : WORD_PX[0] - 1 + span;
    wipe = WIPE_FROM_RIGHT ? { x: edge, w: STAGE_W - edge } : { x: 0, w: edge };
    if (w < 1) bar = WIPE_FROM_RIGHT ? edge - 2 : edge + 1;
  }

  const dots: Dot[] = [];
  DOTS_X.forEach((x, i) => {
    const onAt = 0.95 + i * 0.045;
    if (t >= onAt) dots.push({ x, head: t - onAt < 0.09 });
  });

  const g = phase(t, 1.4, 1.85);
  const glint = g > 0 && g < 1 ? -20 + (STAGE_W + 40) * easeInOut(g) : null;
  return { sample, dx, wipe, bar, dots, glint };
}

/** The LED row's colours: the bridge's hue sweep (HSV h = i/15 × 0.83, s 0.7, v 1). */
export function ledColour(i: number): string {
  const h = (i / DOTS_X.length) * 0.83;
  const s = 0.7;
  const k = (n: number) => (n + h * 6) % 6;
  const f = (n: number) => 1 - s * Math.max(0, Math.min(k(n), 4 - k(n), 1));
  const byte = (v: number) => Math.round(v * 255);
  return `rgb(${byte(f(5))}, ${byte(f(3))}, ${byte(f(1))})`;
}
