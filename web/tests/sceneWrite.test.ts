/**
 * Saving, cueing and deleting scenes through the lamp (net/sceneWrite.ts), the lamp sets
 * Save gives the lamps, the scene arms of loops and schedules (net/loop.ts,
 * net/schedule.ts, the loop builder's store plan) and the scene entries of a lamp's
 * Events (store/deviceEvents.ts).
 */

import "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();

import type { ClientMessage } from "@ledmapper/protocol";
import type { MeshResultInfo, MeshStateInfo } from "../src/net/mesh";
import { flatSceneState, sceneEffectId, type SceneDef, type SceneState } from "../src/net/scenes";
import {
  CUE_LEAD_MS,
  applyLampSets,
  cueSceneOn,
  deleteSceneOn,
  outcomeSummary,
  sceneOnMesh,
  writeScene,
  type SceneClient,
} from "../src/net/sceneWrite";
import { emptyBook, newScene, newSceneEntry, type SceneRecord } from "../src/store/sceneStore";
import { entryFromWire, entryToWire, newEntry, newSceneEntry as loopSceneEntry, timeline, validateLoop, newLoop } from "../src/net/loop";
import { actionLabel, ruleFromWire, ruleToWire, validateRule, type ScheduleRule } from "../src/net/schedule";
import { actionFor, detailComplete } from "../src/ui/screens/scheduleModel";
import { storePlan } from "../src/ui/screens/loopBuilder";
import { isAbnormal, mergeEvent, sceneEvent } from "../src/store/deviceEvents";
import { eventMeta, eventTitle } from "../src/ui/screens/deviceEventsSheet";

const SRC: Record<string, { name: string; source: string }> = {
  "fx-a": { name: "Embers", source: "a" },
  "fx-b": { name: "Calm blue", source: "bb" },
};
const compile = async (src: string) => ({ ok: true, bytecode: new TextEncoder().encode(`fxb:${src}`) });
const idOf = (src: string): string => sceneEffectId(new TextEncoder().encode(`fxb:${src}`));

function rec(): SceneRecord {
  const s = newScene("Rock show", 7, [], "2026-12-24T10:00:00.000Z");
  s.entries = [newSceneEntry({ kind: "set", set: 1 }, "fx-a"), newSceneEntry({ kind: "rest" }, "fx-b")];
  return s;
}

const ok = (over: Partial<SceneState> = {}): SceneState => ({ ...flatSceneState({ type: "scene_state" }), ...over });

interface Fake extends SceneClient {
  log: string[];
  sent: ClientMessage[];
  scenes: SceneDef[];
}

function fakeClient(o: { mesh?: boolean; result?: SceneState; memberFail?: boolean } = {}): Fake {
  const log: string[] = [];
  const sent: ClientMessage[] = [];
  const scenes: SceneDef[] = [];
  const meshState: MeshStateInfo | null = o.mesh ? { on: true, member: true, node: 1, meshId: 7, members: [{ node: 1 }, { node: 2 }, { node: 3 }] } : null;
  const result = (): MeshResultInfo => ({
    opId: 1,
    complete: true,
    members: [
      { node: 2, status: "MESH_MEMBER_OK" },
      o.memberFail ? ({ node: 3, status: "MESH_MEMBER_FAILED", code: 1 } as never) : { node: 3, status: "MESH_MEMBER_OK" },
    ],
  });
  return {
    log,
    sent,
    scenes,
    welcome: { features: o.mesh ? ["mesh", "mesh_scenes"] : ["mesh_scenes"] },
    meshState,
    ...(o.mesh
      ? {
          meshSend: async (inner: ClientMessage) => {
            sent.push(inner);
            log.push(`meshSend:${(inner as { type?: string }).type}`);
            return result();
          },
          meshStoreEffect: async (id: string) => {
            log.push(`meshStore:${id}`);
            return { reply: {}, mesh: result() };
          },
        }
      : {}),
    storeEffect: async (id: string) => void log.push(`store:${id}`),
    storeScene: async (def: SceneDef) => {
      scenes.push(def);
      log.push("storeScene");
      return o.result ?? ok({ ids: [def.id] });
    },
    deleteScene: async (id: string) => {
      log.push(`delete:${id}`);
      return o.result ?? ok();
    },
    cueScene: async (id: string) => {
      log.push(`cue:${id}`);
      return o.result ?? ok({ current: id, entry: 1 });
    },
    getScenes: async () => ok({ ids: ["rock-show"], current: "rock-show", entry: 0 }),
  };
}

test("a lamp in no mesh: effects stored under their sc ids, then the scene", async () => {
  const c = fakeClient();
  assert.equal(sceneOnMesh(c), false);
  const status: string[] = [];
  const r = await writeScene(c, rec(), { effect: (id) => SRC[id], compile, onStatus: (t) => status.push(t) });
  assert.deepEqual(c.log, [`store:${idOf("a")}`, `store:${idOf("bb")}`, "storeScene"]);
  assert.deepEqual(r.effectIds, { "fx-a": idOf("a"), "fx-b": idOf("bb") });
  assert.deepEqual(c.scenes[0]!.entries.map((e) => e.effectId), [idOf("a"), idOf("bb")]);
  assert.equal(c.scenes[0]!.entries[0]!.lampSet, 1);
  assert.equal(r.outcome, null);
  assert.match(status[0]!, /Storing Embers on the lamp \(1 of 2\)/);
});

test("the lamp's refusal and a compile error throw, in words", async () => {
  await assert.rejects(
    writeScene(fakeClient({ result: ok({ result: "SCENE_FULL" }) }), rec(), { effect: (id) => SRC[id], compile }),
    /keeps 8 scenes/,
  );
  await assert.rejects(
    writeScene(fakeClient(), rec(), { effect: (id) => SRC[id], compile: async () => ({ ok: false }) }),
    /Embers doesn't compile/,
  );
  await assert.rejects(writeScene(fakeClient(), rec(), { effect: () => undefined, compile }), /no longer in your library/);
});

test("on a mesh every write goes to every lamp, after unlocking; refusals are kept per lamp", async () => {
  const c = fakeClient({ mesh: true, memberFail: true });
  assert.equal(sceneOnMesh(c), true);
  let unlocked = 0;
  const r = await writeScene(c, rec(), {
    effect: (id) => SRC[id],
    compile,
    unlock: async () => (unlocked++, true),
  });
  assert.equal(unlocked, 1);
  assert.deepEqual(c.log, [`meshStore:${idOf("a")}`, `meshStore:${idOf("bb")}`, "meshSend:store_scene"]);
  const inner = c.sent[0] as unknown as { scene: { id: string; entries: { effectId: string }[] } };
  assert.equal(inner.scene.id, "rock-show");
  assert.ok(r.outcome);
  const sum = outcomeSummary("Saved", r.outcome, (n) => `Lamp ${n}`);
  assert.equal(sum.ok, false);
  assert.equal(sum.line, "Saved on 2 of 3 lamps");
  assert.deepEqual(sum.members.find((m) => m.node === 3), { node: 3, name: "Lamp 3", ok: false, text: "Couldn't apply it" });

  await assert.rejects(
    writeScene(fakeClient({ mesh: true }), rec(), { effect: (id) => SRC[id], compile, unlock: async () => false }),
    /can't command the mesh/,
  );
});

test("a mesh cue carries one anchor 1.5 s ahead; a lamp cue goes direct", async () => {
  const c = fakeClient({ mesh: true });
  const r = await cueSceneOn(c, "rock-show", { nowMs: 1_000_000 });
  const msg = c.sent[0] as unknown as { type: string; sceneId: string; anchorUnixMs: string };
  assert.equal(msg.type, "cue_scene");
  assert.equal(msg.sceneId, "rock-show");
  assert.equal(msg.anchorUnixMs, String(1_000_000 + CUE_LEAD_MS));
  assert.equal(r.state?.current, "rock-show");
  assert.equal(outcomeSummary("Cued", r.outcome, String).line, "Cued on all 3 lamps");

  const lamp = fakeClient();
  const l = await cueSceneOn(lamp, "rock-show");
  assert.deepEqual(lamp.log, ["cue:rock-show"]);
  assert.equal(l.state?.entry, 1);
  assert.equal(outcomeSummary("Cued", l.outcome, String).line, "Cued on this lamp");
  await assert.rejects(cueSceneOn(fakeClient({ result: ok({ result: "SCENE_NO_EFFECT" }) }), "x"), /names an effect its store lacks/);
});

test("delete: a scene that is already gone counts as deleted", async () => {
  assert.equal(await deleteSceneOn(fakeClient({ result: ok({ result: "SCENE_NOT_FOUND" }) }), "x"), null);
  await assert.rejects(deleteSceneOn(fakeClient({ result: ok({ result: "SCENE_NO_STORE" }) }), "x"), /no filesystem/);
  const m = fakeClient({ mesh: true });
  await deleteSceneOn(m, "rock-show");
  assert.deepEqual(m.sent[0], { type: "store_scene", deleteId: "rock-show" });
});

test("lamp sets: each changed lamp gets its list; a failure is retried next save", async () => {
  const ops: unknown[] = [];
  const client = {
    getMesh: async () => ({}),
    meshAdmin: async (op: unknown) => {
      ops.push(op);
      if ((op as { groups?: { node: number } }).groups?.node === 0x12) return { error: "MESH_ADMIN_NOT_MEMBER" };
      return {};
    },
  };
  const book = { ...emptyBook(7), sets: [{ id: 1, name: "Stage", nodes: [0x10, 0x12] }] };
  const applied: [number, number[]][] = [];
  const failed = await applyLampSets(client, book, { onApplied: async (n, g) => void applied.push([n, g]) });
  assert.deepEqual(ops, [{ groups: { node: 0x10, groups: [1] } }, { groups: { node: 0x12, groups: [1] } }]);
  assert.deepEqual(applied, [[0x10, [1]]]);
  assert.equal(failed.length, 1);
  assert.equal(failed[0]!.node, 0x12);
  // Nothing changed: nothing sent.
  ops.length = 0;
  assert.deepEqual(await applyLampSets(client, { ...book, applied: { [0x10]: [1], [0x12]: [1] } }, { onApplied: async () => {} }), []);
  assert.equal(ops.length, 0);
});

test("loops: an entry can cue a scene (scene_id on the wire, no store place)", () => {
  const e = loopSceneEntry("rock-show", 120);
  assert.deepEqual(entryToWire(e), { effectId: "", durationS: 120, sceneId: "rock-show" });
  assert.deepEqual(entryFromWire(entryToWire(e)), e);
  assert.equal(entryFromWire({ effectId: "fx", durationS: 60 }).sceneId, undefined);
  const l = { ...newLoop(1, "Show"), entries: [e, newEntry("fx-embers", 120)] };
  assert.equal(validateLoop(l), null);
  assert.match(validateLoop({ ...l, entries: [{ ...e, sceneId: "x".repeat(33) }] })!, /scene id is too long/);
  assert.equal(timeline(l)[0]!.sceneId, "rock-show");
  const plan = storePlan(l.entries, { effects: [], capacity: 16 }, new Map([["fx-embers", { id: "fx-embers", name: "Embers", source: "" }]]));
  assert.deepEqual(plan.ids, ["fx-embers"]);
  assert.deepEqual(plan.missing, []);
});

test("schedules: a rule can cue a scene", () => {
  const r: ScheduleRule = {
    id: 4,
    enabled: true,
    label: "",
    when: "time",
    minuteOfDay: 20 * 60,
    offsetMin: 0,
    daysMask: 0,
    action: { kind: "scene", sceneId: "rock-show" },
  };
  const w = ruleToWire(r);
  assert.deepEqual(w.scene, { sceneId: "rock-show" });
  assert.deepEqual(ruleFromWire(w).action, { kind: "scene", sceneId: "rock-show" });
  assert.equal(validateRule(r), null);
  assert.match(validateRule({ ...r, action: { kind: "scene", sceneId: "" } })!, /pick a scene/);
  assert.equal(actionLabel(r.action, undefined, undefined, (id) => (id === "rock-show" ? "Rock show" : undefined)), 'Cue scene "Rock show"');
  assert.equal(actionLabel(r.action), 'Cue scene "rock-show"');
  const fresh = actionFor("scene", null);
  assert.deepEqual(fresh, { kind: "scene", sceneId: "" });
  assert.equal(detailComplete(fresh), false);
  assert.equal(detailComplete(r.action), true);
});

test("Events: a scene saved, cued or refused, with each lamp's answer", () => {
  const good = sceneEvent("dev", { action: "cued", sceneId: "rock-show", sceneName: "Rock show", ok: true, line: "Cued on all 3 lamps" }, 1000);
  assert.equal(isAbnormal(good), false);
  assert.equal(eventTitle(good), "Scene “Rock show” cued");
  const bad = sceneEvent(
    "dev",
    {
      action: "saved",
      sceneId: "rock-show",
      sceneName: "Rock show",
      ok: false,
      line: "Saved on 2 of 3 lamps",
      members: [
        { node: 2, name: "Lamp A", ok: true, text: "Saved" },
        { node: 3, name: "Lamp B", ok: false, text: "Effect store full: delete an effect on it first" },
      ],
    },
    2000,
  );
  assert.equal(isAbnormal(bad), true);
  assert.equal(eventTitle(bad), "Scene “Rock show” saved, refused by 1 lamp");
  assert.match(eventMeta(bad, 3000), /Saved on 2 of 3 lamps · Lamp A: Saved · Lamp B: Effect store full/);
  const refused = sceneEvent("dev", { action: "cued", sceneId: "x", sceneName: "", ok: false, line: "Refused: busy" }, 3000);
  assert.equal(eventTitle(refused), "Scene “x” not cued");
  // Each is its own entry (newest first).
  const { events } = mergeEvent(mergeEvent([], good).events, bad);
  assert.deepEqual(events.map((e) => e.at), [2000, 1000]);
});
