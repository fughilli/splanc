/**
 * The device's deck crossfade on preview pixels: firmware keypoint::blend_rgb8 (mode 0 =
 * linear RGB, 1 = HSV along the shorter hue arc). A deck that plays nothing (null) doesn't
 * take part: the other one shows at full wherever the fader is (player_app fx_shade_decks).
 * Show Mode puts black on an empty deck ({@link BLACK}) to fade from and to the dark.
 */

export interface Pixels {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

/** A deck with the black effect. */
export const BLACK: Pixels = { data: Uint8ClampedArray.of(0, 0, 0, 255), width: 1, height: 1 };

const HSV = 1;
const fract = (v: number): number => v - Math.floor(v);

function hue(r: number, g: number, b: number, max: number, d: number): number {
  if (d <= 0) return 0;
  const h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return fract(h / 6);
}

/** Blend one pixel of `a` (at `i`) and `b` (at `j`) into `out` (at `o`), in HSV. */
function blendHsv(a: Uint8ClampedArray, i: number, b: Uint8ClampedArray, j: number, t: number, out: Uint8ClampedArray, o: number): void {
  const ar = a[i]!, ag = a[i + 1]!, ab = a[i + 2]!;
  const br = b[j]!, bg = b[j + 1]!, bb = b[j + 2]!;
  const va = Math.max(ar, ag, ab), vb = Math.max(br, bg, bb);
  const da = va - Math.min(ar, ag, ab), db = vb - Math.min(br, bg, bb);
  const sa = va > 0 ? da / va : 0, sb = vb > 0 ? db / vb : 0;
  let ha = hue(ar, ag, ab, va, da), hb = hue(br, bg, bb, vb, db);
  // A grey end borrows the other's hue, so a fade from white doesn't sweep through red.
  if (sa <= 1e-4) ha = hb;
  else if (sb <= 1e-4) hb = ha;
  let d = hb - ha;
  if (d > 0.5) d -= 1;
  else if (d < -0.5) d += 1;
  const h6 = fract(ha + t * d) * 6;
  // By brightness too: a dark deck has no saturation of its own to wash the other out with.
  const wa = (1 - t) * va * va, wb = t * vb * vb;
  const s = wa + wb > 0 ? (wa * sa + wb * sb) / (wa + wb) : 0, v = va + t * (vb - va);
  const sector = Math.floor(h6), f = h6 - sector;
  const p = v * (1 - s), q = v * (1 - s * f), u = v * (1 - s * (1 - f));
  out[o] = sector === 1 ? q : sector === 2 || sector === 3 ? p : sector === 4 ? u : v;
  out[o + 1] = sector === 0 ? u : sector === 1 || sector === 2 ? v : sector === 3 ? q : p;
  out[o + 2] = sector === 2 ? u : sector === 3 || sector === 4 ? v : sector === 5 ? q : p;
}

/** Fill `out` with the blend. The sources may be other sizes (each preview picks its own
 * resolution): they are sampled to `out`'s. */
export function blendPixels(a: Pixels | null, b: Pixels | null, position: number, mode: number, out: Pixels): void {
  const t = !b ? 0 : !a ? 1 : Math.min(1, Math.max(0, position));
  // The deck shown alone, or deck B over deck A.
  const top = t <= 0 ? a : b;
  const base = t > 0 && t < 1 ? a : null;
  const dst = out.data;
  if (!top) {
    for (let o = 0; o < dst.length; o += 4) {
      dst[o] = dst[o + 1] = dst[o + 2] = 0;
      dst[o + 3] = 255;
    }
    return;
  }
  let o = 0;
  for (let y = 0; y < out.height; y++) {
    const topRow = Math.floor((y * top.height) / out.height) * top.width;
    const baseRow = base ? Math.floor((y * base.height) / out.height) * base.width : 0;
    for (let x = 0; x < out.width; x++, o += 4) {
      const j = (topRow + Math.floor((x * top.width) / out.width)) * 4;
      if (!base) {
        dst[o] = top.data[j]!;
        dst[o + 1] = top.data[j + 1]!;
        dst[o + 2] = top.data[j + 2]!;
      } else {
        const i = (baseRow + Math.floor((x * base.width) / out.width)) * 4;
        if (mode === HSV) blendHsv(base.data, i, top.data, j, t, dst, o);
        else for (let c = 0; c < 3; c++) dst[o + c] = base.data[i + c]! + t * (top.data[j + c]! - base.data[i + c]!);
      }
      dst[o + 3] = 255;
    }
  }
}
