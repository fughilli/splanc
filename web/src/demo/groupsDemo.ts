/**
 * `?demo=groups` / `?demo=groups-device` (LED groups editor screenshots and the
 * layout guard, tools/ui_layout/groups_scenarios.py): give the "Resting Deer"
 * sample map a nested set of LED groups and open its Groups panel. With
 * `groups-device`, the connected demo controller (needs `device`) stores LED
 * groups and holds this map with DIFFERENT groups, so the panel shows its
 * "Device has different groups" banner.
 */

import type { OutputMap, Topology } from "@ledmapper/protocol";
import { idsToRanges, naturalSortGroups, type LedGroupDef, type LedGroupsDoc } from "../geom/ledGroups";
import { encodeMappingBundle } from "../net/proto";
import { mapStore } from "../store/mapStore";
import { appState } from "../ui/app/state";

const SAMPLE = "sample-maxa";

/** Nested demo groups: height bands (4), the first topology segments as edges
 * (the first edge with a 3rd-level "tip"), and an overlapping accent. */
export function demoGroups(map: OutputMap, topo: Topology | null): LedGroupsDoc {
  const leds = [...map.leds].sort((a, b) => a.xyz[1] - b.xyz[1]);
  const groups: LedGroupDef[] = [];
  const q = Math.ceil(leds.length / 4);
  const bandNames = ["base", "low", "high", "top"];
  for (let i = 0; i < 4; i++) {
    groups.push({ path: `bands.${bandNames[i]}`, ranges: idsToRanges(leds.slice(i * q, (i + 1) * q).map((l) => l.id)) });
  }
  const segs = new Map<number, number[]>();
  for (const a of topo?.associations ?? []) {
    const s = segs.get(a.segmentId) ?? [];
    s.push(a.ledId);
    segs.set(a.segmentId, s);
  }
  const edges = [...segs.values()].filter((s) => s.length >= 4).slice(0, 6);
  if (edges.length === 0) {
    // No topology: split the wiring order into six runs instead.
    const n = Math.floor(map.ledCount / 6);
    for (let i = 0; i < 6; i++) edges.push(Array.from({ length: n }, (_, k) => i * n + k));
  }
  edges.forEach((ids, i) => {
    const sorted = [...ids].sort((a, b) => a - b);
    if (i === 0) {
      groups.push({ path: `edges.edge${i + 1}`, ranges: idsToRanges(sorted.slice(0, -3)) });
      groups.push({ path: `edges.edge${i + 1}.tip`, ranges: idsToRanges(sorted.slice(-3)) });
    } else {
      groups.push({ path: `edges.edge${i + 1}`, ranges: idsToRanges(sorted) });
    }
  });
  groups.push({ path: "accent", ranges: idsToRanges(leds.slice(-Math.ceil(leds.length / 10)).map((l) => l.id)), color: 0xffffff });
  return naturalSortGroups({ mapId: map.mapId, groups });
}

export async function setupGroupsDemo(withDevice: boolean): Promise<void> {
  // The app seeds its sample maps at boot; wait for the deer.
  let id: string | undefined;
  for (let i = 0; i < 80 && !id; i++) {
    id = (await mapStore.list()).find((m) => m.deviceMapId === SAMPLE)?.id;
    if (!id) await new Promise((r) => setTimeout(r, 100));
  }
  if (!id) return;
  const rec = await mapStore.get(id);
  if (!rec) return;
  const doc = demoGroups(rec.map, rec.topology ?? null);
  await mapStore.setGroups(id, doc);
  if (withDevice) setupDeviceGroups(rec.map, rec.topology ?? null, doc);
  location.hash = `#/map/${id}/groups`;
}

/** The connected demo controller stores groups and holds this map with a
 * different set (the accent dropped, one band renamed). */
function setupDeviceGroups(map: OutputMap, topology: Topology | null, local: LedGroupsDoc): void {
  const client = appState.client;
  if (!client) return;
  const welcome = {
    type: "welcome",
    sessionId: "demo",
    deviceName: "Living Room",
    mac: "AA:BB:CC:12:34:56",
    features: ["effects", "stored_map", "led_groups", "fx_link", "decks"],
    codeParams: { ledCount: map.ledCount },
  };
  Object.defineProperty(client, "welcome", { configurable: true, get: () => welcome });
  const deviceGroups: LedGroupsDoc = {
    mapId: map.mapId,
    groups: local.groups
      .filter((g) => g.path !== "accent")
      .map((g) => (g.path === "bands.top" ? { ...g, path: "bands.crown" } : g)),
  };
  const bundle = encodeMappingBundle({
    map,
    topology: topology ?? { mapId: map.mapId, branchPoints: [], segments: [], associations: [] },
    groups: deviceGroups,
  });
  const c = client as unknown as Record<string, unknown>;
  c["peekStoredMap"] = async (peekLen = 192) => ({
    totalLen: bundle.length,
    hasTopology: true,
    prefix: bundle.subarray(0, peekLen),
    hasGroups: true,
    groupsHash: 0x5eed1234,
  });
  c["pullStoredMap"] = async () => ({
    map,
    topology,
    groups: deviceGroups,
    groupsHash: 0x5eed1234,
  });
  c["submitGroups"] = async () => ({ type: "result_ready", mapId: map.mapId });
  c["listStoredEffects"] = async () => ({ type: "effect_list", effects: [] });
}
