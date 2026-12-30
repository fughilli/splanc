/**
 * Scenes kept on this phone (store/sceneStore.ts): the model (new scenes, lamp sets and
 * the group changes Save gives the lamps, the wire scene, the editor's inline problems,
 * the words the lists show) and the store itself on its memory backend.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENE_LIMITS } from "../src/net/scenes";
import {
  SceneStore,
  emptyBook,
  groupsOf,
  lampSetProblem,
  memorySceneBackend,
  newScene,
  newSceneEntry,
  nextLampSetId,
  pendingGroupChanges,
  sceneDefFor,
  sceneDetail,
  sceneDraftProblem,
  sceneUnsaved,
  targetWords,
  type LampSetBook,
  type SceneRecord,
} from "../src/store/sceneStore";

const T0 = "2026-12-24T10:00:00.000Z";

function book(): LampSetBook {
  return {
    ...emptyBook(7),
    sets: [
      { id: 1, name: "Stage", nodes: [0x10, 0x11] },
      { id: 2, name: "Bar", nodes: [0x11, 0x12] },
    ],
  };
}

function scene(): SceneRecord {
  const s = newScene("Rock show", 7, [], T0);
  s.entries = [
    { ...newSceneEntry({ kind: "set", set: 1 }, "fx-a"), transitionMs: 2000 },
    { ...newSceneEntry({ kind: "nodes", nodes: [0x12] }, "fx-b"), brightness: 0.5 },
    newSceneEntry({ kind: "rest" }, "fx-a"),
  ];
  return s;
}

const names: Record<number, string> = { 0x10: "Lamp A", 0x11: "Lamp B", 0x12: "Lamp C" };
const lampName = (n: number): string => names[n] ?? `Fixture ${n}`;

test("a new scene gets a unique id from its name and one everyone entry", () => {
  const s = newScene("Rock show", 7, ["rock-show"], T0);
  assert.equal(s.id, "rock-show-2");
  assert.equal(s.meshId, 7);
  assert.equal(s.entries.length, 1);
  assert.deepEqual(s.entries[0]!.target, { kind: "rest" });
  assert.equal(s.entries[0]!.effect, "");
  assert.equal(s.entries[0]!.transitionMs, 1500);
  assert.equal(newScene("", 0, [], T0).id, "scene");
});

test("lamp sets: the next free id, a lamp's sets, and what Save must give the lamps", () => {
  const b = book();
  assert.equal(nextLampSetId(b), 3);
  assert.equal(nextLampSetId({ sets: [{ id: 2, name: "x", nodes: [] }] }), 1);
  assert.deepEqual(groupsOf(0x11, b.sets), [1, 2]);
  assert.deepEqual(groupsOf(0x99, b.sets), []);

  // Nothing given yet: every lamp in a set gets its list.
  assert.deepEqual(pendingGroupChanges(b), [
    { node: 0x10, groups: [1] },
    { node: 0x11, groups: [1, 2] },
    { node: 0x12, groups: [2] },
  ]);
  // Given already: nothing to send.
  b.applied = { [0x10]: [1], [0x11]: [1, 2], [0x12]: [2] };
  assert.deepEqual(pendingGroupChanges(b), []);
  // Lamp C leaves Bar: it is sent an empty list once.
  b.sets[1]!.nodes = [0x11];
  assert.deepEqual(pendingGroupChanges(b), [{ node: 0x12, groups: [] }]);
});

test("lamp set problems: a name, unique names, at most 8 sets per lamp", () => {
  assert.equal(lampSetProblem(book()), null);
  assert.match(lampSetProblem({ sets: [{ id: 1, name: " ", nodes: [] }] })!, /needs a name/);
  assert.match(lampSetProblem({ sets: [{ id: 1, name: "Stage", nodes: [] }, { id: 2, name: "stage", nodes: [] }] })!, /two lamp sets/);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, name: `S${i}`, nodes: [5] }));
  assert.match(lampSetProblem({ sets: many })!, /at most 8/);
});

test("the wire scene names each entry's lamps and its stored effect", () => {
  const def = sceneDefFor(scene(), (lib) => (lib === "fx-a" ? "sc0000000a" : "sc0000000b"));
  assert.deepEqual(def, {
    id: "rock-show",
    name: "Rock show",
    entries: [
      { lampSet: 1, effectId: "sc0000000a", transitionMs: 2000 },
      { nodes: [0x12], effectId: "sc0000000b", transitionMs: 1500, brightness: 0.5 },
      { effectId: "sc0000000a", transitionMs: 1500 },
    ],
  });
});

test("the editor's problems: name, effect, gone set, no lamps, everyone else last, size", () => {
  const b = book();
  assert.equal(sceneDraftProblem(scene(), b), null);

  const noName = { ...scene(), name: " " };
  assert.match(sceneDraftProblem(noName, b)!, /give the scene a name/);

  const noFx = scene();
  noFx.entries[1]!.effect = "";
  assert.match(sceneDraftProblem(noFx, b)!, /entry 2: pick an effect/);

  const gone = scene();
  gone.entries[0]!.target = { kind: "set", set: 9 };
  assert.match(sceneDraftProblem(gone, b)!, /entry 1: its lamp set is gone/);
  assert.match(sceneDraftProblem(scene(), null)!, /lamp set is gone/);

  const noLamps = scene();
  noLamps.entries[1]!.target = { kind: "nodes", nodes: [] };
  assert.match(sceneDraftProblem(noLamps, b)!, /pick at least one lamp/);

  const restFirst = scene();
  restFirst.entries.reverse();
  assert.match(sceneDraftProblem(restFirst, b)!, /entry 1 is for everyone else.*move it last/);

  const tooMany = scene();
  while (tooMany.entries.length <= SCENE_LIMITS.entries) tooMany.entries.unshift(newSceneEntry({ kind: "set", set: 1 }, "fx-a"));
  assert.match(sceneDraftProblem(tooMany, b)!, /at most 6 entries/);

  // The firmware's 190-byte limit, measured with ids as long as the real ones.
  const big = scene();
  big.name = "A very long scene name x";
  big.entries = Array.from({ length: 5 }, (_, i) => newSceneEntry({ kind: "nodes", nodes: [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000 + i] }, "fx-a"));
  big.entries.push(newSceneEntry({ kind: "rest" }, "fx-b"));
  assert.match(sceneDraftProblem(big, { sets: [] })!, /bytes encoded/);
});

test("words: an entry's lamps and a scene's detail line", () => {
  const b = book();
  assert.equal(targetWords({ kind: "set", set: 1 }, b, lampName), "Lamp set Stage");
  assert.equal(targetWords({ kind: "set", set: 9 }, b, lampName), "A lamp set that is gone");
  assert.equal(targetWords({ kind: "nodes", nodes: [0x10, 0x12] }, b, lampName), "Lamp A, Lamp C");
  assert.equal(targetWords({ kind: "rest" }, b, lampName), "Everyone else");
  assert.equal(targetWords({ kind: "rest" }, b, lampName, true), "Every lamp");
  const fx: Record<string, string> = { "fx-a": "Embers" };
  assert.equal(sceneDetail(scene(), (id) => fx[id]), "3 entries · Embers, a missing effect");
});

test("the store keeps scenes per mesh, marks them saved and keeps lamp sets", async () => {
  const st = new SceneStore(memorySceneBackend());
  let changes = 0;
  st.subscribe(() => changes++);
  const a = await st.put(scene(), { nowIso: T0 });
  await st.put({ ...newScene("Calm", 0, [a.id], T0) }, { nowIso: T0 });
  assert.deepEqual((await st.list()).map((s) => s.name), ["Calm", "Rock show"]);
  assert.deepEqual((await st.list(7)).map((s) => s.id), ["rock-show"]);
  assert.ok(sceneUnsaved(a));

  const saved = await st.markSaved(a, { "fx-a": "sc0000000a" }, "2026-12-24T10:05:00.000Z");
  assert.equal(sceneUnsaved(saved), false);
  assert.equal((await st.get("rock-show"))!.saved!.effectIds["fx-a"], "sc0000000a");
  // An edit after the save makes it unsaved again.
  const edited = await st.put(saved, { nowIso: "2026-12-24T10:06:00.000Z" });
  assert.ok(sceneUnsaved(edited));

  assert.deepEqual(await st.book(7), emptyBook(7));
  await st.putBook(book());
  await st.markApplied(7, 0x11, [1, 2]);
  assert.deepEqual((await st.book(7)).applied, { [String(0x11)]: [1, 2] });
  await st.markApplied(7, 0x11, []);
  assert.deepEqual((await st.book(7)).applied, {});

  await st.remove("rock-show");
  assert.equal(await st.get("rock-show"), undefined);
  assert.ok(changes >= 7);
});
