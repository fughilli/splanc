/**
 * Proposed LED groups from a fixture's geometry and topology (docs/design/led-groups.md
 * §6 "Heuristics"): the agent's `suggest_groups` and the app's "Suggest groups" share it.
 * It only PROPOSES: nothing here writes a fixture's groups.
 *
 *  - tips: the branches that end away from the centre. With topology: segments with a
 *    free end (or an end on a degree-1 branch point) that lies >= 1.15 x the median LED
 *    radius from the centroid, attached to the rest (a lone segment with both ends free is
 *    the whole strip, not a branch). Without topology: LEDs at or past the 80th radius
 *    percentile (and >= 1.15 x the median radius), split into runs of consecutive ids
 *    (neighbours within 2.5 x the median spacing), each grown inward while it stays out
 *    from the core; fewer than 3 such runs is no spiky shape (a straight strip's two ends).
 *    `tips.tipK`, K by lowest LED id from 1.
 *  - core: every LED not in a tip.
 *  - faces: core LEDs as unit directions from the centroid, spherical k-means for
 *    k in {4, 6, 8, 12, 20}, the best mean silhouette (ties: the smaller k); clusters of
 *    fewer than 3 LEDs merge into their nearest. `core.faceK`, by lowest id.
 *  - segments: `seg.s<id>`, one per topology segment. channels: `ch.ch<c>`. bands:
 *    `bands.b0..b3`, quartiles of height (+y).
 *
 * Each proposal reports its id-run count: many runs make a bigger group module.
 * Pure (no DOM).
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { exportRows } from "./mapExport";
import { idsToRanges, runCount } from "./ledGroups";

export type SuggestKind = "tips" | "core" | "faces" | "segments" | "channels" | "bands";
export const SUGGEST_KINDS: readonly SuggestKind[] = ["tips", "core", "faces", "segments", "channels", "bands"];
export const DEFAULT_SUGGEST_KINDS: readonly SuggestKind[] = ["tips", "core", "faces"];

type V3 = [number, number, number];

export interface SuggestInput {
  /** Every LED's position by id (mapped, or interpolated between mapped neighbours). */
  positions: V3[];
  topology?: Topology | null;
  /** Per-channel LED counts (hardware config), channel 0 first. */
  channels?: readonly number[] | null;
}

export interface SuggestedGroup {
  path: string;
  /** Flat [start, count, ...], sorted and merged. */
  ranges: number[];
  leds: number;
  /** Id runs (what drives the module size). */
  runs: number;
  why: string;
}

export interface SuggestResult {
  groups: SuggestedGroup[];
  stats: { fragmentation: Record<string, number> };
  /** Why a requested kind proposed nothing, or what was cut. */
  notes: string[];
}

/** The suggestion input of a stored map: every LED in output order, unmapped ones
 * interpolated exactly as export_map does. */
export function suggestInput(map: OutputMap, topology?: Topology | null, channels?: readonly number[] | null): SuggestInput {
  const rows = exportRows(map, { topology: topology ?? null, channels: channels ?? null });
  return { positions: rows.map((r) => [r.xyz[0], r.xyz[1], r.xyz[2]] as V3), topology: topology ?? null, channels: channels ?? null };
}

// -- small vector helpers -------------------------------------------------------------

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]!;
}
function centroid(ps: V3[]): V3 {
  const c: V3 = [0, 0, 0];
  for (const p of ps) for (let k = 0; k < 3; k++) c[k] = c[k]! + p[k]!;
  return ps.length ? [c[0] / ps.length, c[1] / ps.length, c[2] / ps.length] : c;
}

// -- tips -----------------------------------------------------------------------------

function tipsFromTopology(inp: SuggestInput, radius: number[], medR: number, c: V3): number[][] | null {
  const topo = inp.topology;
  if (!topo || topo.segments.length === 0 || topo.associations.length === 0) return null;
  const degree = new Map<number, number>();
  for (const s of topo.segments) {
    for (const e of [s.a, s.b]) if (e >= 0) degree.set(e, (degree.get(e) ?? 0) + 1);
  }
  const ledsOf = new Map<number, number[]>();
  for (const a of topo.associations) {
    if (a.ledId < 0 || a.ledId >= inp.positions.length) continue;
    ledsOf.set(a.segmentId, [...(ledsOf.get(a.segmentId) ?? []), a.ledId]);
  }
  const n = inp.positions.length;
  const tips: number[][] = [];
  for (const s of topo.segments) {
    const freeA = s.a < 0 || degree.get(s.a) === 1;
    const freeB = s.b < 0 || degree.get(s.b) === 1;
    if (!freeA && !freeB) continue;
    if (freeA && freeB) continue; // a lone segment is the whole strip, not a branch
    const leds = (ledsOf.get(s.id) ?? []).sort((x, y) => x - y);
    if (leds.length === 0 || leds.length > n / 2) continue;
    // The free end: the polyline's end, else the associated LED farthest out.
    const poly = (s.polyline ?? []) as unknown as V3[];
    const end = poly.length ? (freeA ? poly[0]! : poly[poly.length - 1]!) : null;
    const rEnd = end ? len(sub(end, c)) : Math.max(...leds.map((i) => radius[i]!));
    if (rEnd >= 1.15 * medR) tips.push(leds);
  }
  return tips;
}

function tipsFromGeometry(inp: SuggestInput, radius: number[], medR: number): number[][] {
  const ps = inp.positions;
  const n = ps.length;
  if (n < 8) return [];
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) gaps.push(len(sub(ps[i]!, ps[i - 1]!)));
  const step = 2.5 * Math.max(median(gaps), 1e-6);
  const near = (i: number, j: number) => len(sub(ps[i]!, ps[j]!)) <= step;
  const p80 = quantile(radius, 0.8);
  const seedMin = Math.max(p80, 1.15 * medR);
  const seed = radius.map((r) => r >= seedMin && r > 0);
  const comps: [number, number][] = [];
  for (let i = 0; i < n; ) {
    if (!seed[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < n && seed[j + 1] && near(j, j + 1)) j++;
    comps.push([i, j]);
    i = j + 1;
  }
  // Grow each run inward (along ids, both ways) while it stays out from the core and
  // the strip is continuous.
  const grow = 1.05 * medR;
  const taken = new Uint8Array(n);
  const tips: number[][] = [];
  for (const [a0, b0] of comps) {
    let a = a0;
    let b = b0;
    while (a > 0 && !taken[a - 1] && !seed[a - 1] && radius[a - 1]! >= grow && near(a - 1, a)) a--;
    while (b + 1 < n && !taken[b + 1] && !seed[b + 1] && radius[b + 1]! >= grow && near(b, b + 1)) b++;
    const ids: number[] = [];
    for (let k = a; k <= b; k++) {
      taken[k] = 1;
      ids.push(k);
    }
    tips.push(ids);
  }
  // A spiky shape has several protrusions; one or two are a strip's ends.
  if (tips.length < 3) return [];
  const total = tips.reduce((s, t) => s + t.length, 0);
  return total > 0.6 * n ? [] : tips;
}

// -- faces (spherical k-means) ------------------------------------------------------------

const FACE_KS = [4, 6, 8, 12, 20] as const;

function kmeans(dirs: V3[], k: number, iters = 30): number[] {
  // Deterministic farthest-point init from the first direction.
  const centers: V3[] = [dirs[0]!];
  const best = dirs.map((d) => dot(d, centers[0]!));
  while (centers.length < k) {
    let pick = 0;
    for (let i = 1; i < dirs.length; i++) if (best[i]! < best[pick]!) pick = i;
    centers.push(dirs[pick]!);
    for (let i = 0; i < dirs.length; i++) best[i] = Math.max(best[i]!, dot(dirs[i]!, dirs[pick]!));
  }
  const lab = new Array<number>(dirs.length).fill(0);
  for (let it = 0; it < iters; it++) {
    let moved = false;
    for (let i = 0; i < dirs.length; i++) {
      let b = 0;
      let bv = -Infinity;
      for (let c = 0; c < k; c++) {
        const v = dot(dirs[i]!, centers[c]!);
        if (v > bv) {
          bv = v;
          b = c;
        }
      }
      if (lab[i] !== b) {
        lab[i] = b;
        moved = true;
      }
    }
    for (let c = 0; c < k; c++) {
      const s: V3 = [0, 0, 0];
      for (let i = 0; i < dirs.length; i++) if (lab[i] === c) for (let q = 0; q < 3; q++) s[q] = s[q]! + dirs[i]![q]!;
      const l = len(s);
      if (l > 1e-9) centers[c] = [s[0] / l, s[1] / l, s[2] / l];
    }
    if (!moved && it > 0) break;
  }
  return lab;
}

/** Mean silhouette with angular distance (1 - cos), on at most ~600 sampled points. */
function silhouette(dirs: V3[], lab: number[], k: number): number {
  const stride = Math.max(1, Math.ceil(dirs.length / 600));
  const idx: number[] = [];
  for (let i = 0; i < dirs.length; i += stride) idx.push(i);
  let total = 0;
  for (const i of idx) {
    const sum = new Float64Array(k);
    const cnt = new Float64Array(k);
    for (const j of idx) {
      if (j === i) continue;
      const lj = lab[j]!;
      sum[lj] = sum[lj]! + 1 - dot(dirs[i]!, dirs[j]!);
      cnt[lj] = cnt[lj]! + 1;
    }
    const own = lab[i]!;
    if (cnt[own] === 0) continue; // a singleton scores 0
    const a = sum[own]! / cnt[own]!;
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== own && cnt[c]! > 0) b = Math.min(b, sum[c]! / cnt[c]!);
    if (!Number.isFinite(b)) continue;
    total += (b - a) / Math.max(a, b, 1e-12);
  }
  return total / Math.max(1, idx.length);
}

function faces(ids: number[], ps: V3[], c: V3): number[][] {
  const dirs: V3[] = [];
  const keep: number[] = [];
  for (const i of ids) {
    const v = sub(ps[i]!, c);
    const l = len(v);
    if (l < 1e-9) continue;
    dirs.push([v[0] / l, v[1] / l, v[2] / l]);
    keep.push(i);
  }
  let bestLab: number[] | null = null;
  let bestK = 0;
  let bestS = -Infinity;
  for (const k of FACE_KS) {
    if (dirs.length < 3 * k) break;
    const lab = kmeans(dirs, k);
    const s = silhouette(dirs, lab, k);
    if (s > bestS + 1e-6) {
      bestS = s;
      bestLab = lab;
      bestK = k;
    }
  }
  if (!bestLab) return [];
  const clusters: number[][] = Array.from({ length: bestK }, () => []);
  bestLab.forEach((l, i) => clusters[l]!.push(i));
  // Merge clusters under 3 LEDs into the nearest (by mean direction).
  const mean = (cl: number[]): V3 => {
    const s: V3 = [0, 0, 0];
    for (const i of cl) for (let q = 0; q < 3; q++) s[q] = s[q]! + dirs[i]![q]!;
    const l = len(s) || 1;
    return [s[0] / l, s[1] / l, s[2] / l];
  };
  for (;;) {
    const small = clusters.findIndex((cl) => cl.length > 0 && cl.length < 3);
    if (small < 0) break;
    const m = mean(clusters[small]!);
    let to = -1;
    let tv = -Infinity;
    clusters.forEach((cl, j) => {
      if (j === small || cl.length === 0) return;
      const v = dot(m, mean(cl));
      if (v > tv) {
        tv = v;
        to = j;
      }
    });
    if (to < 0) break;
    clusters[to]!.push(...clusters[small]!);
    clusters[small] = [];
  }
  return clusters
    .filter((cl) => cl.length > 0)
    .map((cl) => cl.map((i) => keep[i]!).sort((a, b) => a - b))
    .sort((a, b) => a[0]! - b[0]!);
}

// -- the proposal -------------------------------------------------------------------------

/** Propose groups for a fixture (§6). Proposes only. */
export function suggestGroups(
  inp: SuggestInput,
  opts: { kinds?: readonly SuggestKind[]; maxGroups?: number } = {},
): SuggestResult {
  const kinds = new Set(opts.kinds && opts.kinds.length ? opts.kinds : DEFAULT_SUGGEST_KINDS);
  const maxGroups = Math.max(1, Math.floor(opts.maxGroups ?? 64));
  const ps = inp.positions;
  const n = ps.length;
  const out: SuggestedGroup[] = [];
  const notes: string[] = [];
  const add = (path: string, ids: number[], why: string) => {
    if (ids.length === 0) return;
    const ranges = idsToRanges(ids);
    out.push({ path, ranges, leds: ids.length, runs: runCount(ranges), why });
  };
  if (n === 0) return { groups: [], stats: { fragmentation: {} }, notes: ["the fixture has no LEDs"] };
  const c = centroid(ps);
  const radius = ps.map((p) => len(sub(p, c)));
  const medR = median(radius);

  let tipIds: number[][] = [];
  if (kinds.has("tips") || kinds.has("core") || kinds.has("faces")) {
    const viaTopo = tipsFromTopology(inp, radius, medR, c);
    tipIds = (viaTopo ?? tipsFromGeometry(inp, radius, medR)).sort((a, b) => a[0]! - b[0]!);
    if (kinds.has("tips")) {
      if (tipIds.length === 0) notes.push("no tips: nothing branches out away from the centre (a strip, ring or plain shape)");
      tipIds.forEach((ids, k) =>
        add(
          `tips.tip${k + 1}`,
          ids,
          viaTopo
            ? "a topology branch whose free end lies away from the centre"
            : "a run of LEDs far out from the centre (no topology: by radius and wiring order)",
        ),
      );
    }
  }
  const inTip = new Uint8Array(n);
  for (const t of tipIds) for (const i of t) inTip[i] = 1;
  const coreIds: number[] = [];
  for (let i = 0; i < n; i++) if (!inTip[i]) coreIds.push(i);
  const faceIds = kinds.has("faces") ? faces(coreIds, ps, c) : [];
  if (kinds.has("faces")) {
    if (faceIds.length === 0) notes.push("no faces: too few core LEDs to cluster");
    faceIds.forEach((ids, k) =>
      add(`core.face${k + 1}`, ids, `a cluster of core LEDs facing one way from the centre (${faceIds.length} faces)`),
    );
  }
  // core: listed directly only when its faces don't already make it up.
  if (kinds.has("core") && (faceIds.length === 0 || !kinds.has("faces")) && tipIds.length > 0) {
    add("core", coreIds, "every LED that isn't in a tip");
  }
  if (kinds.has("segments")) {
    const segs = inp.topology?.segments ?? [];
    if (segs.length === 0) notes.push("no segments: the fixture has no topology");
    const byId = new Map<number, number[]>();
    for (const a of inp.topology?.associations ?? []) {
      if (a.ledId >= 0 && a.ledId < n) byId.set(a.segmentId, [...(byId.get(a.segmentId) ?? []), a.ledId]);
    }
    for (const s of [...segs].sort((x, y) => x.id - y.id)) {
      if (s.id >= 0) add(`seg.s${s.id}`, byId.get(s.id) ?? [], "one topology segment");
    }
  }
  if (kinds.has("channels")) {
    const ch = (inp.channels ?? []).map((x) => Math.max(0, Math.floor(x)));
    if (ch.length < 2 || ch.reduce((s, x) => s + x, 0) !== n) notes.push("no channels: the fixture has one output channel");
    else {
      let at = 0;
      ch.forEach((count, i) => {
        add(`ch.ch${i}`, Array.from({ length: count }, (_, k) => at + k), `output channel ${i}`);
        at += count;
      });
    }
  }
  if (kinds.has("bands")) {
    const ys = ps.map((p) => p[1]);
    const q = [quantile(ys, 0.25), quantile(ys, 0.5), quantile(ys, 0.75)];
    const band = (y: number) => (y <= q[0]! ? 0 : y <= q[1]! ? 1 : y <= q[2]! ? 2 : 3);
    const bands: number[][] = [[], [], [], []];
    ps.forEach((p, i) => bands[band(p[1])]!.push(i));
    bands.forEach((ids, b) => add(`bands.b${b}`, ids, `height quartile ${b} (0 = lowest, +y up)`));
  }
  if (out.length > maxGroups) {
    notes.push(`${out.length} groups proposed: kept the first ${maxGroups} (max_groups)`);
    out.length = maxGroups;
  }
  return { groups: out, stats: { fragmentation: Object.fromEntries(out.map((g) => [g.path, g.runs])) }, notes };
}
