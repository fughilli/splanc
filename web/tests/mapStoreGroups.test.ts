/**
 * LED groups in the map library (docs/design/led-groups.md §2.7, §10.5): mapStore
 * keeps a map's groups (setGroups, groupCount) and carries them through the .binpb
 * and library bundles; an old bundle without groups still imports. The device
 * groups cache (store/deviceGroups.ts) records a pull with the device's own hash.
 *
 * Runs the real stores over an in-memory IndexedDB (tests/fakeIdb.ts).
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { OutputMap, Topology } from "@ledmapper/protocol";
import { installFakeIndexedDb } from "./fakeIdb";

const idb = installFakeIndexedDb();

import { mapStore } from "../src/store/mapStore";
import { deviceGroups, recordFromPull } from "../src/store/deviceGroups";
import { decodeMappingBundle, encodeMappingBundle } from "../src/net/proto";
import type { LedGroupsDoc } from "../src/geom/ledGroups";

function map(mapId: string, leds = 8): OutputMap {
  return {
    mapId,
    createdAt: "2026-12-13T12:00:00Z",
    units: "meters",
    frame: "gravity_leveled",
    ledCount: leds,
    leds: Array.from({ length: leds }, (_, i) => ({
      id: i,
      xyz: [i * 0.1, 0, 0],
      confidence: 1,
      nViews: 3,
      rmsReprojPx: 0.5,
      parallaxDeg: 10,
    })),
    unmapped: [],
    trajectory: [],
    stats: { rmsReprojPxGlobal: 0.5, medianParallaxDeg: 10, warnings: [] },
  } as unknown as OutputMap;
}
const topo = (mapId: string): Topology => ({ mapId, branchPoints: [], segments: [], associations: [] });
const groups = (mapId: string): LedGroupsDoc => ({
  mapId,
  groups: [
    { path: "tips.tip1", ranges: [0, 2] },
    { path: "tips.tip2", ranges: [4, 2], color: 0x00ff00 },
    { path: "core", ranges: [2, 2, 6, 2] },
  ],
});

beforeEach(() => idb.clear());

test("setGroups saves, counts and removes a map's groups", async () => {
  const id = await mapStore.create({ map: map("g-1"), source: "capture" });
  assert.equal((await mapStore.get(id))?.groups, undefined);
  assert.equal((await mapStore.getSummary(id))?.groupCount, undefined);

  await mapStore.setGroups(id, groups("g-1"));
  assert.deepEqual((await mapStore.get(id))?.groups, groups("g-1"));
  assert.equal((await mapStore.getSummary(id))?.groupCount, 3);

  await mapStore.setGroups(id, null);
  assert.equal((await mapStore.get(id))?.groups, undefined);
  assert.equal((await mapStore.getSummary(id))?.groupCount, undefined);
});

test("create and duplicate keep the groups", async () => {
  const id = await mapStore.create({ map: map("g-2"), groups: groups("g-2") });
  assert.equal((await mapStore.getSummary(id))?.groupCount, 3);
  const copy = await mapStore.duplicate(id);
  assert.deepEqual((await mapStore.get(copy!))?.groups, groups("g-2"));
});

test(".binpb export / import round-trips the groups", async () => {
  const id = await mapStore.create({ map: map("g-3"), topology: topo("g-3"), groups: groups("g-3") });
  const bytes = await mapStore.exportBundle(id);
  assert.deepEqual(decodeMappingBundle(bytes).groups, groups("g-3"));
  idb.clear();
  const back = await mapStore.importBundle(bytes);
  assert.deepEqual((await mapStore.get(back))?.groups, groups("g-3"));
  assert.equal((await mapStore.getSummary(back))?.groupCount, 3);
});

test("an old bundle without groups imports with none", async () => {
  const bytes = encodeMappingBundle({ map: map("g-4"), topology: topo("g-4") });
  const id = await mapStore.importBundle(bytes);
  assert.equal((await mapStore.get(id))?.groups, undefined);
});

test("the library bundle carries each map's groups", async () => {
  await mapStore.create({ map: map("g-5"), topology: topo("g-5"), groups: groups("g-5"), name: "With" });
  await mapStore.create({ map: map("g-6"), topology: topo("g-6"), name: "Without" });
  const lib = await mapStore.exportLibraryBundle();
  idb.clear();
  const r = await mapStore.importLibraryBundle(lib, { mode: "rename" });
  assert.equal(r.imported, 2);
  const all = await mapStore.list();
  const withG = all.find((m) => m.name === "With")!;
  const without = all.find((m) => m.name === "Without")!;
  assert.deepEqual((await mapStore.get(withG.id))?.groups, groups("g-5"));
  assert.equal((await mapStore.get(without.id))?.groups, undefined);
});

test("the device groups cache records a pull with the device's hash", async () => {
  const bundle = { map: map("d-1"), topology: topo("d-1"), groups: groups("d-1"), groupsHash: 0xdeadbeef };
  const rec = recordFromPull("aa:bb:cc:dd:ee:ff", bundle, new Date("2026-12-13T00:00:00Z"));
  assert.deepEqual(rec, {
    deviceId: "aa:bb:cc:dd:ee:ff",
    mapId: "d-1",
    ledCount: 8,
    groupsHash: 0xdeadbeef,
    groups: groups("d-1"),
    seenAt: "2026-12-13T00:00:00.000Z",
  });
  await deviceGroups.put(rec);
  assert.deepEqual(await deviceGroups.get("aa:bb:cc:dd:ee:ff"), rec);
  assert.equal((await deviceGroups.list()).length, 1);
  await deviceGroups.delete("aa:bb:cc:dd:ee:ff");
  assert.equal(await deviceGroups.get("aa:bb:cc:dd:ee:ff"), undefined);

  const none = recordFromPull("x", { map: map("d-2"), topology: topo("d-2"), groupsHash: 0 });
  assert.deepEqual(none.groups, { mapId: "d-2", groups: [] });
  assert.equal(none.groupsHash, 0);
});
