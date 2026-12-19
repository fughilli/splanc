/**
 * Show mode's staged incoming uniforms (src/effects/showStaging.ts): edits to
 * the deck the lamps don't show stay in the app, and reach the device right
 * before the first crossfade that shows that deck, in that order, for that
 * effect only.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  StagedUniforms,
  crossfadeWithStaged,
  deckWeight,
  liveDeck,
  otherDeck,
  stagesAt,
  type CrossfadeSink,
} from "../src/effects/showStaging";
import type { UniformValueFlat } from "../src/net/proto";

class Sink implements CrossfadeSink {
  log: Array<{ kind: "uniforms"; values: UniformValueFlat[]; commit?: boolean; deck?: number; effectId?: string } | { kind: "crossfade"; position: number; mode?: number }> = [];
  setUniforms(values: UniformValueFlat[], commit?: boolean, deck?: number, effectId?: string): boolean {
    this.log.push({ kind: "uniforms", values, ...(commit !== undefined ? { commit } : {}), ...(deck !== undefined ? { deck } : {}), ...(effectId ? { effectId } : {}) });
    return true;
  }
  sendCrossfade(position: number, mode?: number): boolean {
    this.log.push({ kind: "crossfade", position, ...(mode !== undefined ? { mode } : {}) });
    return true;
  }
}

test("deck weights and roles follow the crossfade", () => {
  assert.equal(deckWeight(0, 0), 1);
  assert.equal(deckWeight(1, 0), 0);
  assert.equal(deckWeight(1, 0.25), 0.25);
  assert.equal(liveDeck(0), 0);
  assert.equal(liveDeck(0.5), 0, "a tie stays on A");
  assert.equal(liveDeck(0.51), 1);
  assert.equal(otherDeck(liveDeck(1)), 0);
  assert.equal(stagesAt(1, 0), true, "the deck the lamps don't show stages");
  assert.equal(stagesAt(1, 0.01), false, "once it has any weight, edits go out now");
});

test("staged values overlay the device's, for their effect only", () => {
  const s = new StagedUniforms();
  const base = [{ slot: 0, value: [1, 0, 0] }, { slot: 3, value: [1] }];
  s.set(1, "fxB", 0, [0, 1, 0]);
  assert.deepEqual(s.merged(1, "fxB", base), [{ slot: 0, value: [0, 1, 0] }, { slot: 3, value: [1] }]);
  assert.deepEqual(s.merged(1, "other", base), base, "another effect on the deck sees none of it");
  assert.deepEqual(s.merged(0, "fxB", base), base, "the other deck is untouched");
  s.cued(1, "fxB");
  assert.ok(s.pending(1), "re-cueing the same effect keeps the staging");
  s.cued(1, "fxC");
  assert.equal(s.pending(1), false, "cueing another effect drops it");
  s.set(1, "fxB", 0, [0, 1, 0]);
  s.set(1, "fxD", 3, [0.5]);
  assert.deepEqual([...s.get(1)!.values.keys()], [3], "staging for a new effect starts over");
});

test("nothing is sent while the staged deck has no weight", () => {
  const s = new StagedUniforms();
  const sink = new Sink();
  s.set(1, "fxB", 0, [0, 1, 0]);
  crossfadeWithStaged(sink, s, 0, 0, 0, true);
  assert.deepEqual(sink.log, [{ kind: "crossfade", position: 0, mode: 0 }]);
  assert.ok(s.pending(1));
});

test("a Take sends the incoming deck's staged values first, then the crossfade", () => {
  const s = new StagedUniforms();
  const sink = new Sink();
  s.set(1, "fxB", 0, [0, 1, 0]);
  s.set(1, "fxB", 3, [0.5]);
  s.set(1, "fxB", 0, [0, 0, 1]); // the latest edit of a slot wins
  const sent = crossfadeWithStaged(sink, s, 0, 0.02, 1, true);
  assert.deepEqual(sent, [1]);
  assert.deepEqual(sink.log, [
    { kind: "uniforms", values: [{ slot: 0, value: [0, 0, 1] }, { slot: 3, value: [0.5] }], commit: false, deck: 1, effectId: "fxB" },
    { kind: "crossfade", position: 0.02, mode: 1 },
  ]);
  assert.equal(s.pending(1), false, "sent once");
  crossfadeWithStaged(sink, s, 0.02, 0.5, 1, true);
  assert.equal(sink.log.filter((m) => m.kind === "uniforms").length, 1, "later fader moves send only the crossfade");
});

test("staging for deck A rides a fade back from B; no effect id without fx_values_for", () => {
  const s = new StagedUniforms();
  const sink = new Sink();
  s.set(0, "fxA", 1, [0.2]);
  crossfadeWithStaged(sink, s, 1, 0.9, 0, false);
  assert.deepEqual(sink.log[0], { kind: "uniforms", values: [{ slot: 1, value: [0.2] }], commit: false, deck: 0 });
  assert.equal(sink.log[1]!.kind, "crossfade");
});

test("a jump straight across sends both decks' staged values before the crossfade", () => {
  const s = new StagedUniforms();
  const sink = new Sink();
  s.set(1, "fxB", 0, [1]);
  s.set(0, "fxA", 0, [2]);
  // From 0 (A only) to 1 (B only): B becomes visible; A was visible already.
  crossfadeWithStaged(sink, s, 0, 1, 0, true);
  assert.deepEqual(sink.log.map((m) => m.kind), ["uniforms", "crossfade"]);
  assert.ok(s.pending(0), "deck A's staging waits for a fade back");
});
