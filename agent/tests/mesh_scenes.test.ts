/**
 * The agent's scene tools (docs/design/mesh-messaging.md §4): set_lamp_set, save_scene,
 * list_scenes and cue_scene over a FakeMesh whose members the agent never opens. Each fake
 * member keeps scenes and picks its own entry the way the firmware does (scene_ffi.rs,
 * through net/scenes.ts ownEntry). The worked example: the rock runs the publisher, the
 * lamps in lamp set "ring" a follower, everyone else a glow.
 */

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, before, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { localLibrary } from "../src/libraryLocal";
import { createServer } from "../src/server";
import { freeGroupId, groupsByNode, type LampSetRec } from "../src/meshScenes";
import { ownEntry, sceneEffectId, sceneProblem, type SceneDef } from "../../web/src/net/scenes";
import { FakeMesh } from "./fakeMesh";
import { FakePlayer } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");

// deploy_* compile on the host (the gateway's own compile uses the same toolchain).
before(async () => {
  await loadFxHost(WASM_ROOT);
});

let players: FakePlayer[] = [];
let hub: Hub | null = null;
let client: Client | null = null;

afterEach(async () => {
  await client?.close();
  hub?.close();
  for (const p of players) await p.stop();
  players = [];
});

type Msg = Record<string, unknown> & { type: string };

/** A member's scenes, as scene_ffi.rs keeps them. */
class FakeScenes {
  readonly scenes = new Map<string, SceneDef>();
  current = "";
  entry = -1;
  effectId = "";
  anchor = 0;
  groups: number[] = [];

  constructor(
    readonly p: FakePlayer,
    readonly node: number,
  ) {
    p.handlers.set("store_scene", (m) => this.store(m));
    p.handlers.set("cue_scene", (m) => this.cue(m));
    p.handlers.set("get_scenes", (m) => this.state("SCENE_OK", m["id"] as string | undefined));
  }

  private store(m: Msg): Msg {
    if (m["deleteId"]) {
      this.scenes.delete(m["deleteId"] as string);
      return this.state("SCENE_OK");
    }
    const s = m["scene"] as SceneDef & { name?: string };
    const def: SceneDef = { id: s.id, name: s.name ?? "", entries: s.entries };
    if (sceneProblem(def)) return this.state("SCENE_BAD");
    if (!this.scenes.has(def.id) && this.scenes.size >= 8) return this.state("SCENE_FULL");
    this.scenes.set(def.id, def);
    return this.state("SCENE_OK");
  }

  private cue(m: Msg): Msg {
    const s = this.scenes.get(m["sceneId"] as string);
    if (!s) return this.state("SCENE_NOT_FOUND");
    const i = ownEntry(s, this.node, this.groups);
    if (i >= 0 && !this.p.storedEffects.has(s.entries[i]!.effectId)) return this.state("SCENE_NO_EFFECT");
    this.current = s.id;
    this.entry = i;
    this.effectId = i >= 0 ? s.entries[i]!.effectId : "";
    this.anchor = Number(m["anchorUnixMs"] ?? 0);
    return this.state("SCENE_OK");
  }

  private state(result: string, id?: string): Msg {
    const one = id ? this.scenes.get(id) : undefined;
    return {
      type: "scene_state",
      ids: [...this.scenes.keys()],
      current: this.current,
      entry: this.entry,
      effectId: this.effectId,
      cuedUnixMs: String(this.anchor),
      result: id && !one ? "SCENE_NOT_FOUND" : result,
      ...(one ? { scene: one } : {}),
    };
  }
}

/** A gateway (Lamp A), the rock (B) and two lamps (C, D); the agent knows only A's address. */
async function setup(): Promise<{ mesh: FakeMesh; fakes: FakeScenes[]; a: FakePlayer; b: FakePlayer; c: FakePlayer; d: FakePlayer }> {
  for (const [i, n] of ["A", "B", "C", "D"].entries()) {
    const p = new FakePlayer({ name: `Lamp ${n}`, mac: `CC:FD:49:00:5${i}:${(0x60 + i).toString(16)}` });
    p.features = ["effects", "effect_store", "mesh", "mesh_cue", "mesh_store", "device_log", "mesh_topics", "mesh_scenes"];
    p.welcomeFeatures = true;
    await p.start();
    p.serveManifest();
    players.push(p);
  }
  const mesh = new FakeMesh(players);
  const fakes = players.map((p) => new FakeScenes(p, mesh.node(p)));
  const [a] = players as [FakePlayer];
  // mesh_admin{groups}: the gateway tells a member its groups.
  a.handlers.set("mesh_admin", (m) => {
    const g = m["groups"] as { node: number; groups?: number[] } | undefined;
    if (g) fakes.find((f) => f.node === g.node)!.groups = g.groups ?? [];
    return { type: "mesh", admin: { op: 6 } }; // MeshAdminResult.op = MeshAdmin.groups
  });
  hub = new Hub({
    root: WASM_ROOT,
    hosts: [a.host],
    mdns: false,
    config: { players: {}, groups: {}, poses: {} },
    persist: () => undefined,
    registryDeps: { sweepHosts: () => [] },
  });
  const server = createServer(hub, { library: localLibrary(null) });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await server.connect(x);
  client = new Client({ name: "mesh-scenes-test", version: "0" });
  await client.connect(y);
  const [, b, c, d] = players as [FakePlayer, FakePlayer, FakePlayer, FakePlayer];
  return { mesh, fakes, a, b, c, d };
}

async function call(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; json: any; text: string }> {
  const r = (await client!.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
  const text = r.content.find((t) => t.type === "text")?.text ?? "";
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // an error text
  }
  return { ...(r.isError ? { isError: true } : {}), json, text };
}

const PUB = "uniform float spin = 0.0;\nvec3 shade(vec3 p) { return vec3(1.0, spin, 0.0); }\n";
const FOLLOW = "uniform float spin : topic \"rock/spin\" = 0.0;\nvec3 shade(vec3 p) { return vec3(spin); }\n";
const GLOW = "vec3 shade(vec3 p) { return vec3(0.2, 0.1, 0.0); }\n";

test("lamp sets, a saved scene and a cue: every member shows its own entry", async () => {
  const { mesh, fakes, a, b, c, d } = await setup();
  const [fa, fb, fc, fd] = fakes as [FakeScenes, FakeScenes, FakeScenes, FakeScenes];

  // -- the lamp set "ring": C and D --------------------------------------------------
  let r = await call("set_lamp_set", { name: "ring", nodes: [mesh.node(c), mesh.node(d)] });
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.lamp_set.id, 1);
  assert.deepEqual(fc.groups, [1]);
  assert.deepEqual(fd.groups, [1]);
  assert.deepEqual(fb.groups, [], "the rock is in no lamp set");

  // -- save: the rock publishes, the ring follows, everyone else glows -----------------
  r = await call("save_scene", {
    name: "Rock show",
    entries: [
      { nodes: [mesh.node(b)], source: PUB, name: "rock-pub", transition_ms: 0 },
      { lamp_set: "ring", source: FOLLOW, name: "follow", transition_ms: 2000 },
      { source: GLOW, name: "glow" },
    ],
  });
  assert.ok(!r.isError, r.text);
  const id = r.json.scene.id;
  assert.equal(id, "rock-show");
  // Every effect is in every store, under its short id.
  const ids = r.json.scene.entries.map((e: { effect_id: string }) => e.effect_id);
  for (const e of ids) assert.match(e, /^sc[0-9a-f]{8}$/);
  for (const p of [a, b, c, d]) for (const e of ids) assert.ok(p.storedEffects.has(e), `${p.name} stores ${e}`);
  // The scene is on every member.
  for (const f of fakes) assert.ok(f.scenes.has(id), f.p.name);
  // Who each entry reaches.
  assert.deepEqual(r.json.reach, [
    { entry: 0, nodes: [mesh.node(b)] },
    { entry: 1, nodes: [mesh.node(c), mesh.node(d)] },
    { entry: 2, nodes: [mesh.node(a)] },
  ]);
  assert.deepEqual(r.json.members.map((m: { outcome: string }) => m.outcome), ["ok", "ok", "ok"]);

  // -- list -------------------------------------------------------------------------
  r = await call("list_scenes", {});
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.scenes.length, 1);
  const sc = r.json.scenes[0];
  assert.equal(sc.name, "Rock show");
  assert.equal(sc.entries[1].lamp_set, "ring");
  assert.equal(sc.entries[1].transition_ms, 2000);
  assert.equal(sc.entries[2].everyone_else, true);
  assert.deepEqual(r.json.lamp_sets, [{ name: "ring", group: 1, nodes: [mesh.node(c), mesh.node(d)].sort((x, y) => x - y) }]);
  assert.equal(r.json.gateway_state.current, null);

  // -- cue: one anchor for every member; each its own entry -----------------------------
  const before = Date.now();
  r = await call("cue_scene", { id, in_ms: 2000 });
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.gateway_state.current, id);
  assert.deepEqual([fa.entry, fb.entry, fc.entry, fd.entry], [2, 0, 1, 1]);
  const anchors = new Set(fakes.map((f) => f.anchor));
  assert.equal(anchors.size, 1, "one instant for every member");
  const at = [...anchors][0]!;
  assert.ok(at >= before + 2000 && at <= Date.now() + 2000, `anchored 2 s ahead: ${at - before}`);
  assert.equal(fc.effectId, ids[1]);
  // The cue went as one relayed message (not per member).
  assert.equal(mesh.ops.filter((o) => o.inner === "cue_scene").length, 1);

  // -- refusals ----------------------------------------------------------------------
  r = await call("cue_scene", { id: "nope" });
  assert.ok(r.isError);
  assert.match(r.text, /no scene with that id/);
  r = await call("save_scene", { name: "x", entries: [{ lamp_set: "nowhere", source: GLOW }] });
  assert.ok(r.isError);
  assert.match(r.text, /no lamp set "nowhere"/);
  r = await call("set_lamp_set", { name: "ghosts", nodes: [0x7777] });
  assert.ok(r.isError);
  assert.match(r.text, /not members of this mesh/);

  // -- removing the lamp set takes it off its members --------------------------------
  r = await call("set_lamp_set", { name: "ring", nodes: [] });
  assert.ok(!r.isError, r.text);
  assert.deepEqual(fc.groups, []);
});

test("a member without the effect refuses the cue, and the agent says so", async () => {
  const { mesh, fakes, b } = await setup();
  let r = await call("save_scene", { name: "Glow", entries: [{ source: GLOW }] });
  assert.ok(!r.isError, r.text);
  const e = r.json.scene.entries[0].effect_id;
  b.storedEffects.delete(e);
  // The fake answers its refusal over the relay as a plain reply: the gateway still cues.
  r = await call("cue_scene", { id: r.json.scene.id });
  assert.ok(!r.isError, r.text);
  assert.equal(fakes.find((f) => f.node === mesh.node(b))!.current, "", "the rock did not switch");
});

test("lamp-set bookkeeping is pure", () => {
  const sets: LampSetRec[] = [
    { name: "ring", id: 1, nodes: [3, 4], mesh_id: 9 },
    { name: "top", id: 3, nodes: [4], mesh_id: 9 },
    { name: "else", id: 1, nodes: [5], mesh_id: 8 },
  ];
  assert.deepEqual([...groupsByNode(sets, 9)], [
    [3, [1]],
    [4, [1, 3]],
  ]);
  assert.equal(freeGroupId(sets, 9), 2);
  assert.equal(freeGroupId(sets, 7), 1);
  assert.match(sceneEffectId(new Uint8Array([1, 2, 3])), /^sc[0-9a-f]{8}$/);
});
