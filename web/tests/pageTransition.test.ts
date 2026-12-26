import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { changePage } from "../src/ui/app/pageTransition";
import { columnsFor, tileSize } from "../src/ui/screens/tilePinch";

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g["document"];
});

test("without view transitions the page swaps at once", async () => {
  g["document"] = {};
  let swapped = false;
  const done = changePage(() => { swapped = true; });
  assert.ok(swapped);
  await done;
});

test("a blend waits for the new page's content, but not for long", async () => {
  g["document"] = {
    getAnimations: () => [],
    startViewTransition: (update: () => Promise<void>) => {
      const updateCallbackDone = Promise.resolve().then(update);
      return { updateCallbackDone, ready: updateCallbackDone, finished: updateCallbackDone };
    },
  };
  let listed = false;
  await changePage(() => new Promise<void>((resolve) => setTimeout(() => { listed = true; resolve(); }, 20)));
  assert.ok(listed);
  const start = performance.now();
  await changePage(() => new Promise<void>(() => {}));
  assert.ok(performance.now() - start < 1000);
});

test("a tile size fits a whole number of tiles across, at any width", () => {
  for (const width of [350, 366, 700, 851]) {
    for (let columns = 2; columns <= 7; columns++) {
      const size = tileSize(width, 8, columns);
      // What `repeat(auto-fill, minmax(size, 1fr))` makes of it.
      assert.equal(Math.floor((width + 8) / (size + 8)), columns);
      assert.equal(columnsFor(width, 8, size), columns);
    }
  }
  assert.equal(columnsFor(366, 8, 5), 7); // no smaller than a fingertip
  assert.equal(columnsFor(366, 8, 900), 2);
});
