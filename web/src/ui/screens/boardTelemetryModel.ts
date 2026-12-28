/**
 * Board telemetry (boardTelemetry.ts): the DOM-free parts — the time-windowed
 * sample series behind the rolling plots, their window statistics, and the
 * one-line labels the panels show. Kept apart so node tests reach them without
 * a DOM.
 */

import type { BoardPowerStateMessage } from "../../net/proto";

/** One timed sample. */
export interface Sample {
  t: number; // ms (any monotonic clock)
  v: number;
}

/** A rolling series holding the last `windowMs` of samples (oldest first). */
export class Series {
  readonly samples: Sample[] = [];
  constructor(readonly windowMs: number) {}

  push(t: number, v: number): void {
    if (!Number.isFinite(v)) return;
    this.samples.push({ t, v });
    const cutoff = t - this.windowMs;
    let drop = 0;
    while (drop < this.samples.length && this.samples[drop]!.t < cutoff) drop++;
    if (drop > 0) this.samples.splice(0, drop);
  }

  clear(): void {
    this.samples.length = 0;
  }

  get last(): number | null {
    const s = this.samples[this.samples.length - 1];
    return s ? s.v : null;
  }
}

export interface WindowStats {
  min: number;
  max: number;
  avg: number;
  n: number;
}

/** Min / time-weighted mean / max of a series' window (null when empty). The mean
 * weights each sample by the time until the next one, so a poll gap doesn't skew it;
 * a single sample is its own mean. */
export function windowStats(s: readonly Sample[]): WindowStats | null {
  if (s.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const p of s) {
    if (p.v < min) min = p.v;
    if (p.v > max) max = p.v;
  }
  if (s.length === 1) return { min, max, avg: s[0]!.v, n: 1 };
  let area = 0;
  let span = 0;
  for (let i = 0; i + 1 < s.length; i++) {
    const dt = s[i + 1]!.t - s[i]!.t;
    if (dt <= 0) continue;
    area += s[i]!.v * dt;
    span += dt;
  }
  const avg = span > 0 ? area / span : s.reduce((a, p) => a + p.v, 0) / s.length;
  return { min, max, avg, n: s.length };
}

/** Power in watts from millivolts and milliamps (negative current reads as 0 W). */
export function watts(mv: number, ma: number): number {
  return (mv / 1000) * (Math.max(0, ma) / 1000);
}

export function fmtV(mv: number): string {
  return `${(mv / 1000).toFixed(2)} V`;
}

export function fmtA(ma: number): string {
  return Math.abs(ma) >= 1000 ? `${(ma / 1000).toFixed(2)} A` : `${Math.round(ma)} mA`;
}

export function fmtW(w: number): string {
  return w >= 10 ? `${w.toFixed(1)} W` : `${w.toFixed(2)} W`;
}

/** The input line: the PD contract, or the USB default the firmware budgets for. */
export function inputLabel(s: BoardPowerStateMessage): string {
  if (!s.pd) return `USB default, no PD (budgeting ${fmtV(s.contractMv || 5000)} · ${fmtA(s.contractMa || 0)})`;
  return `USB PD ${fmtV(s.contractMv)} · ${fmtA(s.contractMa)} (${fmtW(watts(s.contractMv, s.contractMa))})`;
}

/** The LED rail's setpoint line: what is saved, what is driven, and why they differ. */
export function railSetpointLabel(s: BoardPowerStateMessage): string {
  const want = Math.round(s.ledSupplyMv / 1000);
  const driven = Math.round(s.ledSupplyDrivenMv / 1000);
  if (s.failsafe && want !== 12 && driven === 5) return `${driven} V (fail-safe: a 12 V switch reset the board)`;
  return want === driven ? `${driven} V` : `${want} V set, ${driven} V driven`;
}

/** The rail's state, with its fault when faulted. */
export function railStateLabel(s: BoardPowerStateMessage): string {
  if (s.railState === "fault") return `fault${s.railFault ? ` (${s.railFault.replace("_", " ")})` : ""}`;
  return s.railState || "—";
}

/** The current limiter's scale as a percentage (256 = none). */
export function limiterPct(limitQ8: number): number {
  return Math.round((Math.min(256, Math.max(0, limitQ8)) / 256) * 100);
}

/** Board temperature from milli-degrees C. */
export function fmtTemp(mdeg: number): string {
  return `${(mdeg / 1000).toFixed(1)} °C`;
}

/** The power-plot series keys, in draw order. */
export const POWER_SERIES = ["railV", "railMa", "port0Ma", "port1Ma", "railW", "totalW"] as const;
export type PowerSeriesKey = (typeof POWER_SERIES)[number];

/** One poll's values for each power series. "Total" adds the Qwiic port to the rail. */
export function powerSampleValues(s: BoardPowerStateMessage): Record<PowerSeriesKey, number> {
  const p0 = s.ports[0];
  const p1 = s.ports[1];
  const railW = watts(s.railMv, s.railMa);
  return {
    railV: s.railMv / 1000,
    railMa: s.railMa,
    port0Ma: p0 ? p0.ma : 0,
    port1Ma: p1 ? p1.ma : 0,
    railW,
    totalW: railW + watts(s.qwiicMv, s.qwiicMa),
  };
}

/** Euclidean length of a vector (sensor magnitudes). */
export function norm(v: readonly number[]): number {
  return Math.sqrt(v.reduce((a, x) => a + x * x, 0));
}

// -- Pose (6DoF) ------------------------------------------------------------------

/** Rotate `v` by the unit quaternion `q` = (w, x, y, z). */
export function rotate(q: readonly number[], v: readonly [number, number, number]): [number, number, number] {
  const [w, x, y, z] = (q.length === 4 ? q : [1, 0, 0, 0]) as [number, number, number, number];
  // v + 2w(u × v) + 2u × (u × v), u = (x, y, z)
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** Heading of the board's +x axis, degrees clockwise from world +x (magnetic north once
 * the compass is locked), 0..360. Uses the quaternion's yaw (Z-Y-X). */
export function headingDeg(q: readonly number[]): number {
  if (q.length !== 4) return 0;
  const [w, x, y, z] = q as [number, number, number, number];
  const yaw = Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
  // Yaw is counter-clockwise about +z (up); a compass heading turns the other way.
  const deg = (-yaw * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

/** Tilt from level, degrees: the angle between the board's +z and world up. */
export function tiltDeg(q: readonly number[]): number {
  const up = rotate(q, [0, 0, 1]);
  return (Math.acos(Math.max(-1, Math.min(1, up[2]))) * 180) / Math.PI;
}

export interface Seg2 {
  a: [number, number];
  b: [number, number];
  /** "board" outline, "top" (the component side, so a flip is visible), or an axis. */
  kind: "board" | "top" | "x" | "y" | "z";
}

/** splanc.mini's outline, mm (68 x 55) and a nominal thickness, centred. */
const BOARD: [number, number, number] = [68, 55, 4];

/** The board as line segments in a fixed isometric-ish view of the WORLD frame (z up,
 * world +x = north to the right, +y into the screen), scaled to fit `size` px around
 * the origin. Plus the board's own axes (x red, y green, z blue), 0.6 x the half-length. */
export function poseSegments(q: readonly number[], size: number): Seg2[] {
  const [hx, hy, hz] = [BOARD[0] / 2, BOARD[1] / 2, BOARD[2] / 2];
  const k = (0.42 * size) / Math.hypot(hx, hy);
  // Camera: yaw 30°, elevation 25° (world z up -> screen up).
  const cy = Math.cos(Math.PI / 6), sy = Math.sin(Math.PI / 6);
  const ce = Math.cos((25 * Math.PI) / 180), se = Math.sin((25 * Math.PI) / 180);
  const view = (p: [number, number, number]): [number, number] => {
    const xr = cy * p[0] - sy * p[1];
    const yr = sy * p[0] + cy * p[1];
    return [k * xr, -k * (ce * p[2] + se * yr)];
  };
  const corner = (sx: number, sy2: number, sz: number) => view(rotate(q, [sx * hx, sy2 * hy, sz * hz]));
  const segs: Seg2[] = [];
  const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
  for (const sz of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const [a0, a1] = ring[i]!;
      const [b0, b1] = ring[(i + 1) % 4]!;
      segs.push({ a: corner(a0, a1, sz), b: corner(b0, b1, sz), kind: sz > 0 ? "top" : "board" });
    }
  }
  for (const [c0, c1] of ring) segs.push({ a: corner(c0, c1, -1), b: corner(c0, c1, 1), kind: "board" });
  const o = view([0, 0, 0]);
  const L = 0.6 * hx;
  segs.push({ a: o, b: view(rotate(q, [L, 0, 0])), kind: "x" });
  segs.push({ a: o, b: view(rotate(q, [0, L, 0])), kind: "y" });
  segs.push({ a: o, b: view(rotate(q, [0, 0, L])), kind: "z" });
  return segs;
}

/** The compass line: what the magnetometer is doing, in words. */
export function compassLabel(s: { magState?: number; magExcitation?: number; magRejected?: number; quat: number[] }): {
  text: string;
  cls: string;
} {
  switch (s.magState ?? 0) {
    case 1: {
      const pct = Math.min(99, Math.round(((s.magExcitation ?? 0) / 0.15) * 100));
      return { text: `calibrating: turn the board about two axes (${pct}%)`, cls: "tm-warn" };
    }
    case 2:
      return { text: `${headingDeg(s.quat).toFixed(0)}° from magnetic north`, cls: "tm-ok" };
    case 3:
      return { text: `${headingDeg(s.quat).toFixed(0)}° (last reading rejected: a magnet or motor nearby?)`, cls: "tm-warn" };
    default:
      return { text: "no magnetometer (yaw drifts)", cls: "" };
  }
}
