/** Show Mode's empty decks are black (ui/screens/showEmptyDeck.ts, fx/deckMix.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";

import { BRIDGE_FIRMWARE } from "../src/net/mesh";
import { BLACK, blendPixels, type Pixels } from "../src/fx/deckMix";
import { BLACK_ID, EmptyDecks, startsWithoutBlack, versionHash } from "../src/ui/screens/showEmptyDeck";

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function lamp(fails = false) {
  const log: string[] = [];
  const decks = new EmptyDecks({
    load: async (deck) => {
      log.push(`black ${deck}`);
      await tick();
      if (fails) throw new Error("no");
    },
    onChange: () => {},
  });
  const cue = (deck: 0 | 1, name: string) => decks.cue(deck, async () => { log.push(`${name} ${deck}`); await tick(); });
  return { decks, log, cue };
}

test("cueing beside an empty deck blacks that one out first, once", async () => {
  const { decks, log, cue } = lamp();
  await decks.fill(0);
  await cue(1, "rain");
  assert.deepEqual(log, ["black 0", "rain 1"]);
  assert.deepEqual([decks.isBlack(0), decks.isBlack(1)], [true, false]);
  await decks.fill(0);
  assert.equal(log.length, 2);
  await cue(0, "sun");
  assert.equal(decks.isBlack(0), false, "the cue replaced it");
});

test("black never lands on top of a cue, and uploads go one at a time", async () => {
  const { decks, log, cue } = lamp();
  await Promise.all([
    decks.fill(1).then(() => cue(0, "sun")),
    decks.fill(0).then(() => cue(1, "rain")),
  ]);
  assert.deepEqual(log.slice(0, 2).sort(), ["black 0", "black 1"]);
  assert.deepEqual(log.slice(2).sort(), ["rain 1", "sun 0"]);
  assert.deepEqual([decks.isBlack(0), decks.isBlack(1)], [false, false]);
  const pending = cue(0, "moon");
  await decks.fill(0);
  await pending;
  assert.equal(log.at(-1), "moon 0");
});

test("a lamp that refuses black still gets its cue, and stale answers are ignored", async () => {
  const { decks, log, cue } = lamp(true);
  await decks.fill(0);
  assert.equal(decks.isBlack(0), false);
  await cue(1, "rain");
  assert.equal(log.at(-1), "rain 1");
  const ok = lamp();
  const before = performance.now();
  await tick();
  await ok.decks.fill(0);
  ok.decks.read(0, null, before);
  assert.equal(ok.decks.isBlack(0), true, "asked before it was loaded");
  ok.decks.read(0, null, performance.now());
  assert.equal(ok.decks.isBlack(0), false);
  ok.decks.read(1, BLACK_ID, performance.now());
  assert.equal(ok.decks.isBlack(1), true, "left there by an earlier visit");
});

test("an effect fades in from a black deck", () => {
  const red: Pixels = { data: Uint8ClampedArray.of(200, 0, 0, 255), width: 1, height: 1 };
  const at = (t: number, mode: number): number => {
    const out: Pixels = { data: new Uint8ClampedArray(4), width: 1, height: 1 };
    blendPixels(BLACK, red, t, mode, out);
    assert.equal(out.data[1], 0);
    return out.data[0]!;
  };
  for (const mode of [0, 1]) assert.deepEqual([0, 0.25, 0.5, 1].map((t) => at(t, mode)), [0, 50, 100, 200]);
});

test("only firmware that won't start with the black gets it on deck A", () => {
  for (const fw of ["1.20.0", "1.21.3", "0.0.0-dev"]) assert.equal(startsWithoutBlack(fw), true, String(fw));
  for (const fw of ["1.19.5", "1.19.5-12-gabc1234", undefined, null]) assert.equal(startsWithoutBlack(fw), false, String(fw));
  // A mesh member tells the FNV-1a of its version.
  assert.equal(versionHash("splanc-bridge"), BRIDGE_FIRMWARE);
  assert.equal(startsWithoutBlack("1.20.0", [versionHash("1.20.0")]), true);
  assert.equal(startsWithoutBlack("1.20.0", [versionHash("1.20.0"), versionHash("1.19.5")]), false);
  assert.equal(startsWithoutBlack("1.20.0", [undefined]), false, "not heard yet");
});
