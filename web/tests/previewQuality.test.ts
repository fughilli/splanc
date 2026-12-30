/** Live effect previews: native resolution and 60 FPS when they fit, less when they don't. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { planPreviewLevels, PREVIEW_LEVELS, PreviewCost } from "../src/fx/previewQuality";

const BUDGET = 11;

/** Feed measurements for effects costing `fullMs` at native resolution, replanning as the worker does. */
function run(costs: PreviewCost[], fullMs: number[], rounds: number, startAt = 0): number {
  let now = startAt;
  for (let r = 0; r < rounds; r++) {
    costs.forEach((cost, i) => {
      for (let n = 0; n < 32; n++) cost.record(fullMs[i]! * cost.settings.scale ** 2, now);
    });
    now += 500;
    planPreviewLevels(costs, BUDGET, now).forEach((level, i) => costs[i]!.setLevel(level));
  }
  return now;
}

const make = (n: number): PreviewCost[] => Array.from({ length: n }, () => new PreviewCost());
const load = (costs: PreviewCost[], fullMs: number[]): number =>
  costs.reduce((sum, { settings }, i) => sum + (fullMs[i]! * settings.scale ** 2) / settings.every, 0);

test("previews start at native resolution and 60 FPS, and stay there when they fit", () => {
  assert.deepEqual(PREVIEW_LEVELS[0], { scale: 1, every: 1 });
  const costs = make(5);
  assert.deepEqual(planPreviewLevels(costs, BUDGET, 0), [0, 0, 0, 0, 0], "nothing measured yet: no guess");
  run(costs, [1, 1.5, 2, 1, 2], 10);
  assert.deepEqual(costs.map((c) => c.level), [0, 0, 0, 0, 0]);
});

test("a heavy effect gives up quality without dragging the cheap ones down", () => {
  const costs = make(4);
  const ms = [1, 14, 1, 2];
  run(costs, ms, 10);
  assert.deepEqual([costs[0]!.level, costs[2]!.level, costs[3]!.level], [0, 0, 0]);
  assert.ok(costs[1]!.level > 0);
  assert.equal(costs[1]!.settings.every, 1, "resolution goes before frame rate");
  assert.ok(load(costs, ms) <= BUDGET);
});

test("a slow device ends up within budget, and never flip-flops", () => {
  const costs = make(6);
  const ms = [6, 8, 9, 20, 30, 7];
  let now = run(costs, ms, 20);
  assert.ok(load(costs, ms) <= BUDGET, `${load(costs, ms)} ms`);
  const settled = costs.map((c) => c.level);
  for (let i = 0; i < 40; i++) {
    now = run(costs, ms, 1, now);
    assert.deepEqual(costs.map((c) => c.level), settled);
  }
});

test("a very slow effect is recognised within a few frames", () => {
  const [cost] = make(1);
  for (let i = 0; i < 4; i++) cost!.record(50, i * 50);
  assert.ok(planPreviewLevels([cost!], BUDGET, 200)[0]! > 0);
});

test("quality comes back when there is room again", () => {
  const costs = make(4);
  const now = run(costs, [9, 9, 9, 9], 10);
  assert.ok(costs.every((c) => c.level > 0));
  const left = costs.slice(0, 1); // the others scrolled away
  run(left, [7], 40, now);
  assert.equal(left[0]!.level, 0);
});
