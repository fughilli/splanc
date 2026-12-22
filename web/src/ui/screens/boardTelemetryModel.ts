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
