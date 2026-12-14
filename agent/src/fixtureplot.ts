/**
 * plot_fixture's scene: one or more fixtures' LED maps (every LED in output
 * order, unmapped ones interpolated exactly as export_map does —
 * web/src/geom/mapExport.ts exportRows), placed by their room poses, coloured by
 * index / confidence / segment / channel / fixture or an effect frame, plus the
 * numeric summary the agent reads alongside the image.
 */

import type { MappingBundle } from "../../web/src/net/proto";
import { exportRows } from "../../web/src/geom/mapExport";
import type { Pose } from "./config";
import { category, confidenceColor, plotScene, ramp, type PlotPoint, type PlotResult, type RGB, type Vec3 } from "./plot";
import { applyPose, bbox } from "./room";
import { autoColor, resolveGroups, type LedGroupsDoc } from "../../web/src/geom/ledGroups";

export type ColorBy = "index" | "confidence" | "segment" | "channel" | "fixture" | "effect" | "group";

export interface SceneFixture {
  name: string;
  bundle: MappingBundle;
  /** Per-channel LED counts (hardware config); absent = one channel. */
  channels?: number[];
  /** Room pose; absent = the fixture's own map frame. */
  pose?: Pose;
  posed?: boolean;
  /** An effect frame: colour by LED id (map ids). */
  effect?: Map<number, RGB>;
  /** The fixture's LED groups (colour by group). */
  groups?: LedGroupsDoc | null;
}

const NO_GROUP: RGB = [90, 90, 100];

/** Colour by group (§6 plot_fixture color_by "group"): each LED takes the colour of the
 * child of `parent` it belongs to (the first child in order, as group_index), or of the
 * top-level group when `parent` is absent; non-members grey. Colours come from the
 * group's own colour, else autoColor by child index. */
export function groupColoring(
  doc: LedGroupsDoc | null | undefined,
  ledCount: number,
  parent?: string,
): { colorOf: (led: number) => RGB; legend: { color: RGB; label: string }[]; missing: boolean } {
  if (!doc || doc.groups.length === 0) return { colorOf: () => NO_GROUP, legend: [], missing: parent !== undefined };
  const res = resolveGroups(doc, ledCount);
  const kids = parent === undefined ? res.roots : (res.byPath.get(parent)?.children ?? []);
  const own = new Map(doc.groups.map((g) => [g.path, g.color ?? 0]));
  const rgb = (v: number): RGB => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const colors = kids.map((k, i) => rgb(own.get(k) || autoColor(i)));
  const idx = new Int32Array(ledCount).fill(-1);
  kids.forEach((k, i) => {
    for (const id of res.byPath.get(k)?.members ?? []) if (idx[id] === -1) idx[id] = i;
  });
  const legend = kids.map((k, i) => ({ color: colors[i]!, label: `${k}: ${res.byPath.get(k)?.members.length ?? 0} LEDs` }));
  return {
    colorOf: (led) => (led >= 0 && led < ledCount && idx[led]! >= 0 ? colors[idx[led]!]! : NO_GROUP),
    legend,
    missing: parent !== undefined && !res.byPath.has(parent),
  };
}

const r3 = (v: number) => +v.toFixed(3);

/** Build the plot points + summary for `fixtures`, coloured by `colorBy`. */
export function buildScene(fixtures: SceneFixture[], colorBy: ColorBy, opts: { group?: string } = {}) {
  const groupLegend: { color: RGB; label: string }[] = [];
  const points: PlotPoint[] = [];
  const summary: Record<string, unknown>[] = [];
  let chain = 0;
  fixtures.forEach((f, fi) => {
    const map = f.bundle.map;
    if (!map) {
      summary.push({ name: f.name, error: "no stored map" });
      return;
    }
    const rows = exportRows(map, { topology: f.bundle.topology ?? null, channels: f.channels ?? null });
    const n = rows.length;
    const segIds = [...new Set(rows.map((r) => r.segment).filter((s) => s >= 0))].sort((a, b) => a - b);
    const pts: Vec3[] = [];
    let lastChannel = -1;
    const grp = colorBy === "group" ? groupColoring(f.groups, n, opts.group) : null;
    if (grp) for (const l of grp.legend) if (!groupLegend.some((x) => x.label === l.label)) groupLegend.push(l);
    for (const row of rows) {
      const xyz = (f.pose ? applyPose(f.pose, row.xyz as Vec3) : row.xyz) as Vec3;
      pts.push(xyz);
      if (row.channel !== lastChannel) {
        chain++;
        lastChannel = row.channel;
      }
      let color: RGB;
      switch (colorBy) {
        case "confidence":
          color = row.mapped ? confidenceColor(row.confidence) : [150, 150, 160];
          break;
        case "segment":
          color = category(row.segment < 0 ? -1 : segIds.indexOf(row.segment));
          break;
        case "channel":
          color = category(row.channel);
          break;
        case "fixture":
          color = category(fi);
          break;
        case "effect":
          color = f.effect?.get(row.index) ?? [0, 0, 0];
          break;
        case "group":
          color = grp!.colorOf(row.index);
          break;
        default:
          color = ramp(n > 1 ? row.index / (n - 1) : 0);
      }
      points.push({ xyz, color, mapped: row.mapped, index: row.index, fixture: fi, chain });
    }
    const box = bbox(pts);
    const mapped = rows.filter((r) => r.mapped).length;
    const channels = new Map<number, number>();
    for (const r of rows) channels.set(r.channel, (channels.get(r.channel) ?? 0) + 1);
    summary.push({
      name: f.name,
      led_count: n,
      mapped,
      interpolated: n - mapped,
      ...(n - mapped > 0 ? { interpolated_ids: idRanges(rows.filter((r) => !r.mapped).map((r) => r.index)) } : {}),
      channels: [...channels.entries()].map(([channel, leds]) => ({ channel, leds })),
      segments: segIds.length,
      ...(grp ? { groups: grp.legend.map((l) => l.label), ...(grp.missing ? { group_missing: opts.group } : {}) } : {}),
      ...(f.pose ? { pose: { ...f.pose, posed: f.posed ?? true } } : {}),
      bounding_box_m: box
        ? { min: box.min.map(r3), max: box.max.map(r3), size: box.max.map((m, k) => r3(m - box.min[k]!)) }
        : null,
    });
  });
  const legend =
    colorBy === "group"
      ? [...groupLegend.slice(0, 12), { color: NO_GROUP, label: "GREY = IN NO GROUP" }]
      : legendFor(colorBy, fixtures, points);
  return { points, summary, legend };
}

function legendFor(colorBy: ColorBy, fixtures: SceneFixture[], points: PlotPoint[]): { color: RGB; label: string }[] {
  const hollow = points.some((p) => !p.mapped);
  const tail = hollow ? [{ color: [150, 150, 160] as RGB, label: "RING = INTERPOLATED" }] : [];
  switch (colorBy) {
    case "confidence":
      return [
        { color: confidenceColor(0), label: "CONF 0" },
        { color: confidenceColor(0.5), label: "0.5" },
        { color: confidenceColor(1), label: "1" },
        ...tail,
      ];
    case "fixture":
      return [...fixtures.map((f, i) => ({ color: category(i), label: f.name })), ...tail];
    case "channel":
      return [...[...new Set(points.map((p) => p.chain))].slice(0, 6).map((_, i) => ({ color: category(i), label: `CH ${i}` })), ...tail];
    case "segment":
      return [{ color: category(-1), label: "NO SEGMENT" }, { color: category(0), label: "SEGMENTS: ONE COLOUR EACH" }, ...tail];
    case "effect":
      return [{ color: [120, 126, 140], label: "OUTLINE = LED POSITION" }, ...tail];
    default:
      return [
        { color: ramp(0), label: "INDEX 0" },
        { color: ramp(0.5), label: "MID" },
        { color: ramp(1), label: "LAST" },
        ...tail,
      ];
  }
}

/** "0-3,7,9-12" */
function idRanges(ids: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < ids.length; ) {
    let j = i;
    while (j + 1 < ids.length && ids[j + 1] === ids[j]! + 1) j++;
    out.push(i === j ? `${ids[i]}` : `${ids[i]}-${ids[j]}`);
    i = j + 1;
  }
  return out.join(",");
}

/** Largest PNG plot_fixture returns (base64 grows it by 4/3; the relay/bridge
 * frames and MCP hosts are comfortable well below 1 MB). */
export const MAX_PLOT_BYTES = 512 * 1024;

/** Render, shrinking the image until the PNG fits MAX_PLOT_BYTES. */
export function renderScene(
  points: PlotPoint[],
  opts: Parameters<typeof plotScene>[1],
): PlotResult & { shrunk: boolean } {
  let size = opts.size ?? 768;
  for (;;) {
    const r = plotScene(points, { ...opts, size });
    if (r.png.length <= MAX_PLOT_BYTES || size <= 384) return { ...r, shrunk: size !== (opts.size ?? 768) };
    size = Math.max(384, Math.floor(size * 0.75));
  }
}
