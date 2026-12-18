// LED groups editor selection + tree model (src/ui/screens/groupSelectModel.ts):
// lasso point-in-polygon, box, invert, add/remove, the nearest-side filter, and
// rename / move of a path prefix with its descendants (led-groups spec §10.5 PR-5).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  allPaths,
  applyOp,
  boxSelect,
  centroidDepth,
  deleteSubtree,
  descendants,
  diffGroups,
  invertSelection,
  lassoSelect,
  leafName,
  nearestSide,
  parentPath,
  pickNearest,
  pointInPolygon,
  rangeIds,
  renamePrefix,
  runCount,
  segmentIds,
  type ScreenPt,
} from "../src/ui/screens/groupSelectModel";

// A 5x5 grid of points 10 px apart, ids row-major; the left half is near the
// camera (depth -1), the right half far (depth +1), the middle column at 0.
const grid: ScreenPt[] = [];
for (let r = 0; r < 5; r++)
  for (let c = 0; c < 5; c++) grid.push({ id: r * 5 + c, x: c * 10, y: r * 10, depth: Math.sign(c - 2) });

test("point in polygon: square, concave L and edges", () => {
  const sq = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  assert.equal(pointInPolygon(5, 5, sq), true);
  assert.equal(pointInPolygon(15, 5, sq), false);
  assert.equal(pointInPolygon(-1, 5, sq), false);
  // L shape: the notch (top-right quadrant) is outside.
  const L = [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
    { x: 5, y: 5 },
    { x: 10, y: 5 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  assert.equal(pointInPolygon(2, 2, L), true);
  assert.equal(pointInPolygon(8, 2, L), false);
  assert.equal(pointInPolygon(8, 8, L), true);
});

test("lasso selects the points inside, sorted; fewer than 3 vertices selects none", () => {
  // A triangle over the top-left corner: (0,0) (25,0) (0,25).
  const tri = [
    { x: -1, y: -1 },
    { x: 26, y: -1 },
    { x: -1, y: 26 },
  ];
  assert.deepEqual(lassoSelect(grid, tri), [0, 1, 2, 5, 6, 10]);
  assert.deepEqual(lassoSelect(grid, tri.slice(0, 2)), []);
});

test("box selects inclusive, from any corner order", () => {
  const ids = [6, 7, 11, 12];
  assert.deepEqual(boxSelect(grid, { x: 10, y: 10 }, { x: 20, y: 20 }), ids);
  assert.deepEqual(boxSelect(grid, { x: 20, y: 20 }, { x: 10, y: 10 }), ids);
  assert.deepEqual(boxSelect(grid, { x: 100, y: 100 }, { x: 200, y: 200 }), []);
});

test("nearest-side filter keeps LEDs no farther than the centroid", () => {
  assert.equal(centroidDepth(grid), 0);
  const near = nearestSide(grid).map((p) => p.id);
  assert.ok(near.every((id) => id % 5 <= 2));
  assert.equal(near.length, 15);
  // Box over the whole grid with the filter: the far columns (3, 4) drop out.
  const all = boxSelect(grid, { x: -1, y: -1 }, { x: 99, y: 99 }, { nearestSide: true });
  assert.equal(all.length, 15);
  assert.ok(!all.includes(4));
  const lasso = lassoSelect(
    grid,
    [
      { x: -1, y: -1 },
      { x: 99, y: -1 },
      { x: 99, y: 99 },
      { x: -1, y: 99 },
    ],
    { nearestSide: true },
  );
  assert.deepEqual(lasso, all);
});

test("tap pick: nearest within 14 px, ties to the nearer LED, none past the radius", () => {
  assert.equal(pickNearest(grid, 11, 9), 6); // (10,10)
  assert.equal(pickNearest(grid, 100, 100), null);
  const tie: ScreenPt[] = [
    { id: 1, x: 0, y: 0, depth: 1 },
    { id: 2, x: 0, y: 0, depth: -1 },
  ];
  assert.equal(pickNearest(tie, 0, 0), 2);
});

test("add / remove / toggle and invert", () => {
  let sel = applyOp(new Set(), [1, 2, 3], "add");
  assert.deepEqual([...sel].sort(), [1, 2, 3]);
  sel = applyOp(sel, [2, 9], "remove");
  assert.deepEqual([...sel].sort(), [1, 3]);
  sel = applyOp(sel, [3, 4], "toggle");
  assert.deepEqual([...sel].sort(), [1, 4]);
  const inv = invertSelection(sel, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual([...inv].sort(), [0, 2, 3, 5]);
  // Invert twice is identity within the map.
  assert.deepEqual([...invertSelection(inv, [0, 1, 2, 3, 4, 5])].sort(), [1, 4]);
  // The input set is not mutated.
  const base = new Set([7]);
  applyOp(base, [8], "add");
  assert.deepEqual([...base], [7]);
});

test("range is inclusive, order-free and clipped to the LED count", () => {
  assert.deepEqual(rangeIds(3, 6, 10), [3, 4, 5, 6]);
  assert.deepEqual(rangeIds(6, 3, 10), [3, 4, 5, 6]);
  assert.deepEqual(rangeIds(8, 50, 10), [8, 9]);
  assert.deepEqual(rangeIds(-5, 1, 10), [0, 1]);
  assert.deepEqual(rangeIds(NaN, 1, 10), []);
});

test("segment select takes every LED on the tapped LED's topology segment", () => {
  const assoc = [0, 1, 2, 3, 4, 5].map((id) => ({
    ledId: id,
    segmentId: id < 3 ? 10 : 11,
    footArclength: 0,
    dPerp: 0,
  }));
  assert.deepEqual(segmentIds(assoc, 1), [0, 1, 2]);
  assert.deepEqual(segmentIds(assoc, 5), [3, 4, 5]);
  assert.deepEqual(segmentIds(assoc, 42), [42]);
});

test("run count", () => {
  assert.equal(runCount([]), 0);
  assert.equal(runCount([1, 2, 3]), 1);
  assert.equal(runCount([5, 1, 2, 9, 10, 3]), 3);
});

const tree = [
  { path: "core.face1", ranges: [0, 10] },
  { path: "tips", ranges: [] as number[] },
  { path: "tips.tip1", ranges: [10, 5] },
  { path: "tips.tip2", ranges: [15, 5] },
  { path: "tips.tip2.base", ranges: [15, 1] },
  { path: "tipsy", ranges: [30, 2] },
];

test("rename a prefix renames all descendants, keeps order, not a lookalike sibling", () => {
  const out = renamePrefix(tree, "tips", "spikes")!;
  assert.deepEqual(
    out.map((g) => g.path),
    ["core.face1", "spikes", "spikes.tip1", "spikes.tip2", "spikes.tip2.base", "tipsy"],
  );
  // Ranges travel with their group.
  assert.deepEqual(out[3]!.ranges, [15, 5]);
});

test("move under another parent, and the refused moves", () => {
  const out = renamePrefix(tree, "tips.tip2", "core.tip2")!;
  assert.deepEqual(
    out.map((g) => g.path),
    ["core.face1", "tips", "tips.tip1", "core.tip2", "core.tip2.base", "tipsy"],
  );
  // Into its own subtree: a cycle.
  assert.equal(renamePrefix(tree, "tips", "tips.tip1.x"), null);
  // Onto an existing group outside the subtree: a collision.
  assert.equal(renamePrefix(tree, "tips.tip1", "tipsy"), null);
  // Same path: unchanged copy.
  assert.deepEqual(renamePrefix(tree, "tips", "tips"), tree);
});

test("delete removes the subtree; helpers on paths", () => {
  assert.deepEqual(
    deleteSubtree(tree, "tips").map((g) => g.path),
    ["core.face1", "tipsy"],
  );
  assert.equal(descendants(tree, "tips").length, 3);
  assert.equal(parentPath("tips.tip2.base"), "tips.tip2");
  assert.equal(parentPath("tips"), "");
  assert.equal(leafName("tips.tip2.base"), "base");
  // Implicit parents appear before their first child.
  assert.deepEqual(allPaths(tree), ["core", "core.face1", "tips", "tips.tip1", "tips.tip2", "tips.tip2.base", "tipsy"]);
});

test("diff: added, removed, changed (ranges or colour)", () => {
  const prev = [
    { path: "a", ranges: [0, 2] },
    { path: "b", ranges: [2, 2] },
    { path: "c", ranges: [4, 2], color: 0xff0000 },
  ];
  const next = [
    { path: "a", ranges: [0, 2] },
    { path: "c", ranges: [4, 2], color: 0x00ff00 },
    { path: "d", ranges: [6, 1] },
  ];
  assert.deepEqual(diffGroups(prev, next), { added: ["d"], removed: ["b"], changed: ["c"] });
});
