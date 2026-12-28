/** Show Mode's folder tabs (showFolders.ts), crossfader drag math (crossfaderDrag.ts) and
 * tile dragging (showTileDrag.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";

import { deckIsLive, dragStart, dragValue } from "../src/ui/screens/crossfaderDrag";
import { deckAt, pressBecomes } from "../src/ui/screens/showTileDrag";
import { folderTabs, inFolder, validView } from "../src/ui/screens/showFolders";

const LIB = [
  { id: "a", folder: "Set 10" },
  { id: "b" },
  { id: "c", folder: "Set 2" },
  { id: "d", folder: " Set 2 " },
  { id: "e", folder: "all" },
];

test("folder tabs: All, folders in natural order, then Ungrouped", () => {
  assert.deepEqual(folderTabs(LIB).map((t) => [t.label, t.count]), [
    ["All", 5], ["all", 1], ["Set 2", 2], ["Set 10", 1], ["Ungrouped", 1],
  ]);
  assert.deepEqual(folderTabs([{}, { folder: "" }]), [], "no folders, no tabs");
  assert.equal(folderTabs([{ folder: "x" }]).length, 2, "no Ungrouped tab when it would be empty");
});

test("a folder lists its own effects, even one named like a built-in tab", () => {
  assert.deepEqual(inFolder(LIB, "folder:Set 2").map((e) => e.id), ["c", "d"]);
  assert.deepEqual(inFolder(LIB, "folder:all").map((e) => e.id), ["e"]);
  assert.deepEqual(inFolder(LIB, "none").map((e) => e.id), ["b"]);
  assert.equal(inFolder(LIB, "all").length, 5);
});

test("a remembered folder that is gone falls back to All", () => {
  const tabs = folderTabs(LIB);
  assert.equal(validView(tabs, "folder:Set 2"), "folder:Set 2");
  assert.equal(validView(tabs, "folder:Gone"), "all");
  assert.equal(validView(tabs, null), "all");
  assert.equal(validView([], "folder:Set 2"), "all");
});

const TRACK = { left: 100, width: 348 }; // 300 px of travel with a 48 px thumb

test("a finger anywhere moves the fader by its travel, without a jump", () => {
  const start = dragStart(0, 400, TRACK, 48, false);
  assert.equal(dragValue(start, 400, 300), 0, "landing far from the thumb changes nothing");
  assert.equal(dragValue(start, 430, 300), 0.1);
  assert.equal(dragValue(start, 900, 300), 1);
  assert.equal(dragValue(start, 0, 300), 0);
  assert.equal(dragValue({ value: 0.4, x: 5 }, 50, 0), 0.4, "no travel, no movement");
});

test("a mouse press off the thumb jumps there; on the thumb it doesn't", () => {
  assert.equal(dragStart(0, 274, TRACK, 48, true).value, 0.5);
  assert.equal(dragStart(0, 440, TRACK, 48, true).value, 1);
  assert.equal(dragStart(0.5, 290, TRACK, 48, true).value, 0.5);
});

test("a deck is on the lights unless the fader is all the way over to the other", () => {
  assert.deepEqual([0, 0.5, 1].map((x) => [deckIsLive(0, x), deckIsLive(1, x)]), [[true, false], [true, true], [false, true]]);
  assert.equal(deckIsLive(1, 0.02), true, "a little is still live");
});

test("a tile lands on the deck it is over, and nowhere else", () => {
  const area = { left: 100, right: 300, top: 50, bottom: 150 };
  assert.equal(deckAt(120, 100, area), 0);
  assert.equal(deckAt(280, 100, area), 1);
  assert.equal(deckAt(120, 200, area), null);
  assert.equal(deckAt(90, 100, area), null);
});

test("a moving finger scrolls the tiles or carries one; a mouse always carries", () => {
  assert.equal(pressBecomes(2, 3, false, true), "press");
  assert.equal(pressBecomes(2, -30, false, true), "scroll");
  assert.equal(pressBecomes(2, -30, false, false), "drag", "nothing to scroll");
  assert.equal(pressBecomes(30, 4, false, true), "drag", "sideways");
  assert.equal(pressBecomes(2, -30, true, true), "drag");
});
