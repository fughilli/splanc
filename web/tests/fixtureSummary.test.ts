/**
 * The fixture summary every AI surface shares (src/geom/fixtureSummary.ts): the MCP's
 * splanc://fixture/summary and the in-app agents' FIXTURE prompt block.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { fixtureContextBlock, summarizeFixture } from "../src/geom/fixtureSummary";

// A 3-LED core 0.1 m from the origin and 2 tips 0.4 m out.
const leds = [
  { xyz: [0.1, 0, 0] },
  { xyz: [-0.1, 0, 0] },
  { xyz: [0, 0.1, 0] },
  { xyz: [0, 0.4, 0] },
  { xyz: [0, -0.4, 0] },
];
const map = { mapId: "m1", ledCount: 6, frame: "gravity_leveled", leds, unmapped: [5] };
const groups = { mapId: "m1", groups: [{ path: "core.face1", ranges: [0, 3] }, { path: "tips.tip1", ranges: [3, 2] }] };

test("summarizeFixture: counts, bounding box, LED distances from the centroid, groups", () => {
  const s = summarizeFixture({ map, groups, groupsHash: 0xabc });
  assert.equal(s.map_id, "m1");
  assert.equal(s.led_count, 6);
  assert.equal(s.mapped_leds, 5);
  assert.equal(s.unmapped_leds, 1);
  assert.equal(s.units, "meters");
  assert.equal(s.up_axis, "+y");
  assert.deepEqual(s.bounding_box_m, { min: [-0.1, -0.4, 0], max: [0.1, 0.4, 0], size: [0.2, 0.8, 0] });
  // centroid (0, 0.02, 0): the core sits ~0.1 m out, the tips ~0.4 m.
  assert.equal(s.radius_m!.min, 0.08);
  assert.equal(s.radius_m!.max, 0.42);
  assert.equal(s.topology, null);
  assert.deepEqual(s.groups, {
    count: 2,
    hash: "00000abc",
    tree: [
      { path: "core", leds: 3, children: ["face1"] },
      { path: "tips", leds: 2, children: ["tip1"] },
    ],
  });
});

test("summarizeFixture: an empty bundle", () => {
  const s = summarizeFixture({});
  assert.equal(s.led_count, 0);
  assert.equal(s.bounding_box_m, null);
  assert.equal(s.radius_m, null);
  assert.equal(s.groups, null);
  assert.equal(fixtureContextBlock(s, { kind: "sample" }), "");
});

test("fixtureContextBlock: says which map it is, its size in m and inches, and points at the groups", () => {
  const s = summarizeFixture({ map, groups });
  const dev = fixtureContextBlock(s, { kind: "device", name: "DISTIRA" });
  assert.match(dev, /^FIXTURE \(the LED map the preview and led\.pos use: the connected fixture's own map \(DISTIRA\)\):/);
  assert.match(dev, /6 LEDs \(5 with positions, 1 unmapped\); led\.idx is the wiring order 0\.\.5\./);
  assert.match(dev, /Units: meters, \+y up \(frame gravity_leveled\)\./);
  assert.match(dev, /Size: 0\.2 m \(7\.9″\) × 0\.8 m \(31\.5″\) × 0 m \(0\.0″\)/);
  assert.match(dev, /min 0\.08 m \(3\.1″\), median /);
  assert.match(dev, /LED groups: 2 \(listed under FIXTURE GROUPS\)/);

  const lib = fixtureContextBlock(summarizeFixture({ map }), { kind: "library", name: "Tree", deviceConnected: true });
  assert.match(lib, /the map "Tree" from the map library — NOT read from the connected fixture/);
  assert.match(lib, /LED groups: none\./);
  const offline = fixtureContextBlock(summarizeFixture({ map }), { kind: "library", name: "Tree", deviceConnected: false });
  assert.doesNotMatch(offline, /NOT read from the connected fixture/);
  assert.match(fixtureContextBlock(summarizeFixture({ map }), { kind: "sample" }), /a generated sample layout, not a real fixture/);
});
