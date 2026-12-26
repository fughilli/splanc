/**
 * Scenes' shared model (src/net/scenes.ts; firmware //firmware/schedule scenes.rs): the
 * limits the firmware enforces, the member's own entry, the wire bytes both sides read.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { create, toBinary } from "@bufbuild/protobuf";

import { SceneSchema } from "../src/gen/ledmapper_pb";
import {
  flatSceneState,
  ownEntry,
  SCENE_LIMITS,
  sceneBytes,
  sceneEffectId,
  sceneMessage,
  sceneProblem,
  sceneResultError,
  sceneSlug,
  type SceneDef,
} from "../src/net/scenes";

const rock: SceneDef = {
  id: "rock",
  name: "Rock show",
  entries: [
    { nodes: [0x0102], effectId: "pub", transitionMs: 0 },
    { lampSet: 3, effectId: "follow", transitionMs: 2000, brightness: 0.8 },
    { effectId: "glow", transitionMs: 1500 },
  ],
};

test("a member's own entry is the first that names it, as the firmware picks", () => {
  // scenes.rs a_member_takes_the_first_entry_that_names_it, the same cases.
  assert.equal(ownEntry(rock, 0x0102, [3]), 0, "by node before its lamp set");
  assert.equal(ownEntry(rock, 0x0203, [1, 3]), 1);
  assert.equal(ownEntry(rock, 0x0304, []), 2, "everyone else");
  assert.equal(ownEntry(rock, 0, []), 2, "a lamp on no mesh too");
  const two: SceneDef = { id: "two", name: "", entries: [{ nodes: [7, 8], effectId: "a" }] };
  assert.equal(ownEntry(two, 9, []), -1, "named members only: the others keep their show");
  assert.equal(ownEntry(two, 0, []), -1);
});

test("the web encoder writes the bytes the firmware decoder was tested with", () => {
  // scenes.rs packed_node_lists_decode: Scene{id "p", entries [{nodes [258, 515], effect "a"}]}.
  const m = sceneMessage({ id: "p", name: "", entries: [{ nodes: [258, 515], effectId: "a" }] });
  const b = toBinary(SceneSchema, create(SceneSchema, { id: m.id, entries: m.entries.map((e) => ({ nodes: e.nodes ?? [], effectId: e.effectId })) }));
  assert.deepEqual([...b], [0x0a, 0x01, 0x70, 0x1a, 0x09, 0x12, 0x04, 0x82, 0x02, 0x83, 0x04, 0x1a, 0x01, 0x61]);
  assert.equal(sceneBytes({ id: "p", name: "", entries: [{ nodes: [258, 515], effectId: "a" }] }), b.length);
});

test("the firmware's limits refuse a scene before it is sent", () => {
  assert.equal(sceneProblem(rock), null);
  assert.match(sceneProblem({ ...rock, id: "" })!, /scene id/);
  assert.match(sceneProblem({ ...rock, entries: [] })!, /at least one/);
  const seven = Array.from({ length: 7 }, () => ({ effectId: "a" }));
  assert.match(sceneProblem({ ...rock, entries: seven })!, /at most 6/);
  assert.match(sceneProblem({ ...rock, entries: [{ lampSet: 2, nodes: [5], effectId: "a" }] })!, /not both/);
  assert.match(sceneProblem({ ...rock, entries: [{ effectId: "a", transitionMs: 600_001 }] })!, /transition/);
  assert.match(sceneProblem({ ...rock, entries: [{ effectId: "x".repeat(25) }] })!, /effect id/);
  // Six entries of eight members each is past one mesh message.
  const big = Array.from({ length: 6 }, () => ({ nodes: [0x1111, 0x2222, 0x3333, 0x4444, 0x5555, 0x6666, 0x7777, 0x7778], effectId: "sc0123abcd" }));
  assert.match(sceneProblem({ id: "big", name: "", entries: big })!, new RegExp(`at most ${SCENE_LIMITS.bytes}`));
});

test("ids: an entry's effect from its program, a scene's from its name", () => {
  assert.match(sceneEffectId(new Uint8Array([1, 2, 3])), /^sc[0-9a-f]{8}$/);
  assert.equal(sceneEffectId(new Uint8Array([1, 2, 3])), sceneEffectId(new Uint8Array([1, 2, 3])));
  assert.equal(sceneSlug("Rock show"), "rock-show");
  assert.equal(sceneSlug("Rock show", ["rock-show"]), "rock-show-2");
  assert.equal(sceneSlug("!!!"), "scene");
  assert.ok(sceneSlug("a".repeat(40)).length <= SCENE_LIMITS.id);
});

test("scene_state flattens, and results read as sentences", () => {
  const st = flatSceneState({
    type: "scene_state",
    ids: ["rock"],
    current: "rock",
    entry: 0,
    effectId: "pub",
    cuedUnixMs: "1795589945000",
    result: "SCENE_OK",
    scene: { id: "rock", name: "Rock show", entries: [{ lampSet: 3, effectId: "follow", transitionMs: 2000 }] },
  });
  assert.equal(st.entry, 0, "entry 0 is a real entry when a scene is current");
  assert.equal(st.cuedUnixMs, 1_795_589_945_000);
  assert.deepEqual(st.scene!.entries, [{ lampSet: 3, effectId: "follow", transitionMs: 2000 }]);
  assert.equal(flatSceneState({ type: "scene_state" }).entry, -1);
  assert.equal(sceneResultError("SCENE_OK"), null);
  assert.match(sceneResultError("SCENE_FULL")!, /8 scenes/);
});
