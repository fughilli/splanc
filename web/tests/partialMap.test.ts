/**
 * A lamp's partial map (geom/mapComplete.ts): lamps up to firmware 1.19.6 rebuild the map
 * they hand out from what they drive at this start, so a map longer than that comes back
 * with the full led_count but only the first LEDs listed. Such a copy is never stored as
 * the map (from the library it could be sent back and replace the full map on the lamp),
 * a whole pull replaces a partial copy saved before this check, and "Send to device" /
 * the supplementary scan refuse a partial map whatever its origin (mapDetail.ts,
 * capture.ts use isPartialMap).
 *
 * Runs the real store over an in-memory IndexedDB (tests/fakeIdb.ts).
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { OutputMap, Topology } from "@ledmapper/protocol";
import { installFakeIndexedDb } from "./fakeIdb";

const idb = installFakeIndexedDb();

import { mapStore } from "../src/store/mapStore";
import { decodeMappingBundle, encodeMappingBundle } from "../src/net/proto";
import {
  isPartialMap,
  listedLeds,
  PARTIAL_MAP_GROUPS_TEXT,
  PARTIAL_MAP_SEND_TEXT,
  PARTIAL_MAP_TEXT,
  PartialMapError,
} from "../src/geom/mapComplete";

/** `ledCount` LEDs named; ids [0, listed) listed, `unmapped` of them as unmapped. */
function map(mapId: string, ledCount: number, listed = ledCount, unmapped: number[] = []): OutputMap {
  return {
    mapId,
    createdAt: "2026-12-27T12:00:00Z",
    units: "meters",
    frame: "gravity_leveled",
    ledCount,
    leds: Array.from({ length: listed }, (_, i) => i)
      .filter((i) => !unmapped.includes(i))
      .map((i) => ({ id: i, xyz: [i * 0.01, 0, 0], confidence: 1, nViews: 3, rmsReprojPx: 0.5, parallaxDeg: 10 })),
    unmapped,
    trajectory: [],
    stats: { rmsReprojPxGlobal: 0.5, medianParallaxDeg: 10, warnings: [] },
  } as unknown as OutputMap;
}

const topo = (mapId: string): Topology => ({ mapId, branchPoints: [], segments: [], associations: [] });

beforeEach(() => idb.clear());

test("whole maps: every id below ledCount listed, with a position or as unmapped", () => {
  assert.equal(isPartialMap(map("a", 10)), false);
  assert.equal(isPartialMap(map("a", 10, 10, [3, 4])), false, "unmapped LEDs are listed");
  assert.equal(listedLeds(map("a", 10, 10, [3, 4])), 10);
  assert.equal(isPartialMap(map("a", 0, 0)), false);
  assert.equal(isPartialMap(null), false);
});

test("a lamp's partial copy: full ledCount, the first LEDs listed", () => {
  assert.equal(isPartialMap(map("a", 1024, 512)), true);
  assert.equal(isPartialMap(map("a", 2048, 256)), true, "the P4 safe start's 256 of 2,048");
  assert.equal(listedLeds(map("a", 1024, 512)), 512);
  // Duplicates and ids past ledCount don't make up for missing ones.
  const m = map("a", 4, 2);
  m.leds.push({ ...m.leds[0]! }, { ...m.leds[1]!, id: 9 });
  assert.equal(isPartialMap(m), true);
});

test("the texts are plain: no memory or capacity talk", () => {
  for (const t of [PARTIAL_MAP_TEXT, PARTIAL_MAP_SEND_TEXT, PARTIAL_MAP_GROUPS_TEXT, new PartialMapError().message]) {
    assert.doesNotMatch(t, /memory|RAM|capacity|limit|heap|firmware/i);
  }
});

test("a partial pull is never stored", async () => {
  await assert.rejects(
    mapStore.importBundleObject({ map: map("cut-1", 1024, 512), topology: topo("cut-1") }, { source: "pull" }),
    (e: unknown) => e instanceof PartialMapError,
  );
  assert.equal((await mapStore.list()).length, 0);
  assert.equal(await mapStore.findByMapId("cut-1"), undefined, "nothing stored under its map id");
});

test("a partial copy exported to a file and imported is refused too", async () => {
  const bytes = encodeMappingBundle({ map: map("cut-2", 300, 100), topology: topo("cut-2") });
  await assert.rejects(mapStore.importBundle(bytes, { source: "import" }), PartialMapError);
  assert.equal((await mapStore.list()).length, 0);
});

test("a whole pull replaces a partial copy saved before this check", async () => {
  // Saved by an older app (create() has no check: that is how old copies got in).
  const old = await mapStore.create({ map: map("dev-5", 120, 64), source: "pull", deviceMapId: "dev-5" });
  assert.equal(isPartialMap((await mapStore.get(old))!.map), true);
  const id = await mapStore.importBundleObject({ map: map("dev-5", 120), topology: topo("dev-5") }, { source: "pull" });
  assert.equal(id, old, "the same library entry");
  const rec = (await mapStore.get(id))!;
  assert.equal(isPartialMap(rec.map), false);
  assert.equal(rec.map.leds.length, 120);
  assert.equal((await mapStore.list()).length, 1);
});

test("a partial pull of a map the library holds whole opens the whole copy, unchanged", async () => {
  const whole = await mapStore.create({ map: map("dev-6", 120), source: "capture" });
  const id = await mapStore.importBundleObject({ map: map("dev-6", 120, 64), topology: topo("dev-6") }, { source: "pull" });
  assert.equal(id, whole);
  assert.equal((await mapStore.get(id))!.map.leds.length, 120, "never shortened");
});

test("a partial copy round-trips the wire unchanged, so the check sees what a 1.19.6 lamp sends", () => {
  const back = decodeMappingBundle(encodeMappingBundle({ map: map("cut-3", 1024, 512), topology: topo("cut-3") }));
  assert.equal(back.map.ledCount, 1024);
  assert.equal(isPartialMap(back.map), true);
});
