/** Pure helpers for the Field capture screen (tested in tests/fieldCaptureModel.test.ts). */

import type { BeatDebugMessage } from "../../net/proto";

/** A float as received (protobuf JSON writes NaN/Infinity as strings). */
export function num(v: number | string | undefined): number {
  if (v === undefined) return NaN;
  return typeof v === "number" ? v : Number(v);
}

export interface PhaseRow {
  key: string;
  /** Beat-phase offset from the reference fixture, ms (null: no lock or no mesh time). */
  offsetMs: number | null;
}

/**
 * Where each fixture's beat is relative to the first locked one's, from their latest
 * views. A view's phase is projected to a common mesh instant with its own tempo; offsets
 * wrap to ±half a beat. That is the sync error you'd see on the lights (mesh time being
 * shared; a fixture that isn't on the mesh has its own clock and is left out).
 */
export function phaseSpread(views: { key: string; beat: BeatDebugMessage | null }[], minConf = 0.2): PhaseRow[] {
  const usable = (b: BeatDebugMessage | null): b is BeatDebugMessage =>
    b !== null && b.mesh === true && b.tMeshUs !== undefined && (b.outBpm ?? 0) > 0 && (b.outConf ?? 0) >= minConf;
  const live = views.map((v) => v.beat).filter(usable);
  if (live.length === 0) return views.map((v) => ({ key: v.key, offsetMs: null }));
  const tRef = Math.max(...live.map((b) => Number(b.tMeshUs)));
  const phaseAt = (b: BeatDebugMessage): number => {
    const beats = ((tRef - Number(b.tMeshUs)) * (b.outBpm ?? 0)) / 60e6;
    return (((b.outPhase ?? 0) + beats) % 1 + 1) % 1;
  };
  const ref = live[0]!;
  const p0 = phaseAt(ref);
  return views.map((v) => {
    if (!usable(v.beat)) return { key: v.key, offsetMs: null };
    let d = phaseAt(v.beat) - p0;
    d -= Math.round(d);
    return { key: v.key, offsetMs: (d * 60000) / (ref.outBpm ?? 120) };
  });
}

/** "1:02:03" / "2:03". */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function megabytes(b: number): string {
  return b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`;
}
