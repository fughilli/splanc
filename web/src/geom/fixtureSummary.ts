/**
 * The fixture at a glance, for every AI surface (docs/design/agent-parity.md): the MCP
 * resource splanc://fixture/summary (agent/src/session.ts), and the FIXTURE block of the
 * in-app agents' system prompt (Acid Mode and the effect editor's AI chat). One
 * definition, so a bring-your-own agent and the in-app agents see the same facts about
 * the same fixture. Pure: no DOM, no protobuf runtime.
 */

import { groupTreeLines, type GroupTreeEntry } from "./groupTree";
import type { LedGroupsDoc } from "./ledGroups";

/** The parts of a MappingBundle the summary reads (structural, so an OutputMap +
 * Topology from the map library works as well as a pulled bundle). */
export interface FixtureSummaryInput {
  map?: {
    mapId?: string;
    ledCount?: number;
    frame?: string;
    leds: readonly { xyz: readonly number[] }[];
    unmapped?: readonly unknown[];
  } | null;
  topology?: {
    segments?: readonly { length: number }[];
    branchPoints?: readonly unknown[];
    associations?: readonly unknown[];
  } | null;
  groups?: LedGroupsDoc | null;
  /** The device's stored groups hash (firmware "led_groups"); 0/absent = none. */
  groupsHash?: number;
}

export interface FixtureSummary {
  map_id: string | null;
  led_count: number;
  mapped_leds: number;
  unmapped_leds: number;
  units: "meters";
  frame: string | null;
  up_axis: "+y";
  bounding_box_m: { min: number[]; max: number[]; size: number[] } | null;
  /** Distance of the mapped LEDs from their centroid (m): how the LEDs are layered
   * (a shell has min ≈ max; a core with outer tips has a wide spread). */
  radius_m: { min: number; p10: number; median: number; p90: number; max: number } | null;
  topology: { segments: number; total_length_m: number; branch_points: number; associated_leds: number } | null;
  groups: { count: number; hash: string; tree: GroupTreeEntry[] } | null;
}

const r3 = (v: number) => +v.toFixed(3);
const hex8 = (v: number) => (v >>> 0).toString(16).padStart(8, "0");

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i]!;
}

/** The fixture summary (the shape of splanc://fixture/summary). */
export function summarizeFixture(b: FixtureSummaryInput): FixtureSummary {
  const leds = b.map?.leds ?? [];
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const c = [0, 0, 0];
  for (const l of leds) {
    for (let k = 0; k < 3; k++) {
      const v = l.xyz[k] ?? 0;
      min[k] = Math.min(min[k]!, v);
      max[k] = Math.max(max[k]!, v);
      c[k]! += v;
    }
  }
  let radius: FixtureSummary["radius_m"] = null;
  if (leds.length) {
    for (let k = 0; k < 3; k++) c[k]! /= leds.length;
    const d = leds.map((l) => Math.hypot((l.xyz[0] ?? 0) - c[0]!, (l.xyz[1] ?? 0) - c[1]!, (l.xyz[2] ?? 0) - c[2]!)).sort((a, z) => a - z);
    radius = { min: r3(d[0]!), p10: r3(quantile(d, 0.1)), median: r3(quantile(d, 0.5)), p90: r3(quantile(d, 0.9)), max: r3(d[d.length - 1]!) };
  }
  const segs = b.topology?.segments ?? [];
  const ledCount = b.map?.ledCount ?? leds.length;
  const g = b.groups;
  return {
    map_id: b.map?.mapId ?? null,
    led_count: ledCount,
    mapped_leds: leds.length,
    unmapped_leds: b.map?.unmapped?.length ?? 0,
    units: "meters",
    frame: b.map?.frame ?? null,
    up_axis: "+y",
    bounding_box_m: leds.length ? { min: min.map(r3), max: max.map(r3), size: max.map((m, k) => r3(m - min[k]!)) } : null,
    radius_m: radius,
    topology: b.topology
      ? {
          segments: segs.length,
          total_length_m: r3(segs.reduce((s, x) => s + x.length, 0)),
          branch_points: b.topology.branchPoints?.length ?? 0,
          associated_leds: b.topology.associations?.length ?? 0,
        }
      : null,
    groups:
      g && g.groups.length > 0
        ? { count: g.groups.length, hash: hex8(b.groupsHash ?? 0), tree: groupTreeLines({ mapId: g.mapId, groups: g.groups }, ledCount, 64) }
        : null,
  };
}

/** Where the summarized map came from, said in the prompt so the model knows whether
 * the preview it sees is the fixture the lights are on. */
export type FixtureSource =
  | { kind: "device"; name?: string }
  | { kind: "library"; name?: string; deviceConnected: boolean }
  | { kind: "sample" };

const fmtM = (m: number) => `${r3(m)} m (${(m / 0.0254).toFixed(1)}″)`;

/** The FIXTURE block of an in-app agent's system prompt: the same facts as the MCP
 * fixture summary, as text. "" for no map. Groups are listed separately
 * (system-prompt.ts fixtureGroupsBlock), so this block only counts them. */
export function fixtureContextBlock(s: FixtureSummary, source: FixtureSource): string {
  if (s.mapped_leds === 0) return "";
  const where =
    source.kind === "device"
      ? `the connected fixture's own map${source.name ? ` (${source.name})` : ""}`
      : source.kind === "library"
        ? `the map "${source.name ?? "untitled"}" from the map library${source.deviceConnected ? " — NOT read from the connected fixture, so it may not match the lights" : ""}`
        : "a generated sample layout, not a real fixture";
  const lines = [
    `FIXTURE (the LED map the preview and led.pos use: ${where}):`,
    `  ${s.led_count} LEDs (${s.mapped_leds} with positions${s.unmapped_leds ? `, ${s.unmapped_leds} unmapped` : ""}); led.idx is the wiring order 0..${s.led_count - 1}.`,
    `  Units: meters, +y up${s.frame ? ` (frame ${s.frame})` : ""}.`,
  ];
  if (s.bounding_box_m) {
    const [x, y, z] = s.bounding_box_m.size;
    lines.push(`  Size: ${fmtM(x!)} × ${fmtM(y!)} × ${fmtM(z!)} (x × y × z).`);
  }
  if (s.radius_m) {
    const r = s.radius_m;
    lines.push(
      `  Distance of LEDs from their centroid: min ${fmtM(r.min)}, median ${fmtM(r.median)}, max ${fmtM(r.max)} (10–90%: ${r3(r.p10)}–${r3(r.p90)} m).`,
    );
  }
  if (s.topology) lines.push(`  Topology: ${s.topology.segments} segments, ${s.topology.branch_points} branch points.`);
  lines.push(
    s.groups
      ? `  LED groups: ${s.groups.count} (listed under FIXTURE GROUPS). Prefer groups over geometry to pick out parts of the fixture.`
      : "  LED groups: none. To single out parts of the fixture (core vs tips, faces…), use led.idx ranges the user gives you, or suggest they define groups in the app (Map → Groups).",
  );
  return lines.join("\n");
}
