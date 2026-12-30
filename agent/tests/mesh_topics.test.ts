/**
 * The agent's mesh tools for topics (docs/design/mesh-messaging.md §5): get_mesh's member
 * details, list_topics, publish_topic, and deploy_effect / deploy_driver by mesh node,
 * through a gateway, over a FakeMesh whose members the agent never opens. The worked
 * example: the rock runs a publisher driver, the lamps a subscriber effect.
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
import { MESH_SEND_TYPES, topicGraph } from "../src/bridge/mesh";
import { decodeMember } from "../../web/src/net/meshMember";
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

// -- member records, as firmware/player_app/member_record.rs writes them ------------------

const enc = new TextEncoder();
function row(f: (r: Uint8Array, v: DataView) => void): Uint8Array {
  const r = new Uint8Array(40);
  f(r, new DataView(r.buffer));
  return r;
}
const ident = (caps: number, name: string) =>
  row((r, v) => {
    r[1] = caps;
    v.setUint16(2, 120, true);
    v.setUint32(4, 0xabcd, true);
    r.set(enc.encode(name), 8);
  });
const version = (s: string) => row((r) => ((r[0] = 1), r.set(enc.encode(s), 4)));
const program = (slot: number, hash: number, id: string) =>
  row((r, v) => {
    r[0] = 2;
    r[1] = slot;
    r[2] = 1;
    v.setUint32(4, hash, true);
    r.set(enc.encode(id), 8);
  });
const topic = (role: number, name: string, o: { flags?: number; origin?: number; rateX10?: number; ageMs?: number; lost?: number; p50?: number } = {}) =>
  row((r, v) => {
    r[0] = 3;
    r[1] = role;
    r[2] = 1;
    r[3] = o.flags ?? 0;
    v.setUint16(4, o.origin ?? 0, true);
    v.setUint16(6, o.rateX10 ?? 0, true);
    v.setUint32(8, o.ageMs ?? 0xffffffff, true);
    v.setUint16(12, o.lost ?? 0, true);
    v.setUint16(14, o.p50 ?? 0xffff, true);
    r[16] = name.length;
    r.set(enc.encode(name), 17);
  });
const publisher = (hz: number, mesh: boolean, sent: number, prefix = "") =>
  row((r, v) => {
    r[0] = 4;
    r[1] = mesh ? 1 : 0;
    v.setUint16(2, hz, true);
    v.setUint32(4, sent, true);
    r[12] = prefix.length;
    r.set(enc.encode(prefix), 13);
  });
const cat = (...rows: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(rows.length * 40);
  rows.forEach((r, i) => out.set(r, i * 40));
  return out;
};

const CAP_IMU = 1;
const CAP_DRIVER = 2;
const CAP_DECKS = 4;
const CAP_TOPICS = 8;
const CAP_MESH = 16;

/** A gateway (Lamp A), the rock (B: a driver publishing rock/spin) and a lamp (C: an
 * effect following it); the agent knows only A's address. */
async function setup(): Promise<{ mesh: FakeMesh; a: FakePlayer; b: FakePlayer; c: FakePlayer }> {
  for (const [i, n] of ["A", "B", "C"].entries()) {
    const p = new FakePlayer({ name: `Lamp ${n}`, mac: `CC:FD:49:00:4${i}:${(0x50 + i).toString(16)}` });
    p.features = ["effects", "mesh", "mesh_cue", "device_log", "drivers", "mesh_topics"];
    p.welcomeFeatures = true;
    await p.start();
    p.serveManifest();
    players.push(p);
  }
  const mesh = new FakeMesh(players);
  const [a, b, c] = players as [FakePlayer, FakePlayer, FakePlayer];
  const nb = mesh.node(b);
  mesh.records.set(mesh.node(a), cat(ident(CAP_DECKS | CAP_TOPICS | CAP_MESH, "Lamp A"), version("1.20.0"), program(0, 0x11, "follow")));
  mesh.records.set(
    nb,
    cat(
      ident(CAP_IMU | CAP_DRIVER | CAP_DECKS | CAP_TOPICS | CAP_MESH, "Rock"),
      version("1.20.0"),
      program(2, 0x22, "rock-spin"),
      publisher(20, true, 400, "rock/"),
      topic(0, "rock/spin", { flags: 1, rateX10: 200, ageMs: 40 }),
    ),
  );
  mesh.records.set(
    mesh.node(c),
    cat(
      ident(CAP_DECKS | CAP_TOPICS | CAP_MESH, "Lamp C"),
      version("1.20.0"),
      program(0, 0x33, "follow"),
      publisher(0, false, 0),
      topic(2, "rock/spin", { flags: 0x10, origin: nb, ageMs: 45 }),
      topic(1, "rock/spin", { flags: 1, origin: nb, rateX10: 196, ageMs: 45, lost: 3, p50: 4 }),
    ),
  );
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
  client = new Client({ name: "mesh-topics-test", version: "0" });
  await client.connect(y);
  return { mesh, a, b, c };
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

test("get_mesh names every member, its firmware, capabilities, programs and topics", async () => {
  const { mesh, b, c } = await setup();
  const r = await call("get_mesh", {});
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.gateway_info.name, "Lamp A");
  assert.deepEqual(r.json.gateway_info.programs, [{ slot: "deck_a", id: "follow", hash: "00000011", renders: true }]);
  const rb = r.json.members.find((m: { node: number }) => m.node === mesh.node(b));
  assert.equal(rb.name, "Rock");
  assert.equal(rb.version, "1.20.0");
  assert.deepEqual(rb.capabilities, ["imu", "driver", "decks", "topics", "mesh"]);
  assert.deepEqual(rb.programs, [{ slot: "driver", id: "rock-spin", hash: "00000022" }]);
  assert.deepEqual(rb.topics, { publishes: ["rock/spin"], publish: { hz: 20, scope: "mesh", prefix: "rock/" } });
  assert.match(rb.firmware, /^[0-9a-f]{8}$/, "the firmware word rides along");
  const rc = r.json.members.find((m: { node: number }) => m.node === mesh.node(c));
  assert.deepEqual(rc.topics.subscribes, ["rock/spin"]);
  assert.deepEqual(rc.topics.hears, ["rock/spin"]);
  // details: false is the old, quick answer.
  const quick = await call("get_mesh", { details: false });
  assert.equal(quick.json.gateway_info, undefined);
  assert.equal(quick.json.members[0].name, undefined);
});

test("get_mesh says which member could not be read, and still lists it", async () => {
  const { mesh, c } = await setup();
  mesh.records.delete(mesh.node(c));
  const r = await call("get_mesh", {});
  const rc = r.json.members.find((m: { node: number }) => m.node === mesh.node(c));
  assert.match(rc.details_error, /doesn.t know that mesh member/);
  assert.equal(rc.node, mesh.node(c));
});

test("list_topics joins publishers, subscribers and where each topic is heard", async () => {
  const { mesh, b, c } = await setup();
  const r = await call("list_topics", {});
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.topics.length, 1);
  const t = r.json.topics[0];
  assert.equal(t.name, "rock/spin");
  assert.deepEqual(t.publishers, [{ node: mesh.node(b), name: "Rock", width: 1, rate_hz: 20, scope: "mesh", age_ms: 40 }]);
  assert.deepEqual(t.subscribers, [{ node: mesh.node(c), name: "Lamp C", decks: ["A"], effects: ["follow"], width: 1, from: "Rock", age_ms: 45 }]);
  assert.deepEqual(t.heard_at, [{ node: mesh.node(c), name: "Lamp C", from: "Rock", rate_hz: 19.6, lost: 3, latency_p50_ms: 4, age_ms: 45 }]);
  assert.deepEqual(r.json.publishers, [{ node: mesh.node(b), name: "Rock", hz: 20, scope: "mesh", prefix: "rock/", sent: 400 }]);
});

test("publish_topic sets a topic everywhere, or publish settings on the named members only", async () => {
  const { mesh, a, b, c } = await setup();
  // A value for every member and the gateway: subscribed effects follow it.
  let r = await call("publish_topic", { name: "show/level", values: [0.75] });
  assert.ok(!r.isError, r.text);
  for (const p of [a, b, c]) assert.deepEqual(p.topics.get("show/level"), [0.75], p.name);
  // The rock alone starts publishing, 20 Hz, flooded, under "rock/": not the gateway.
  r = await call("publish_topic", { hz: 20, scope: "mesh", prefix: "rock/", nodes: [mesh.node(b)] });
  assert.ok(!r.isError, r.text);
  assert.deepEqual(b.publish, { hz: 20, meshScope: true, prefix: "rock/" });
  assert.equal(a.publish, null, "the gateway was not named");
  assert.equal(c.publish, null);
  assert.equal(r.json.gateway_applied, false);
  // The gateway's own node alone: set directly.
  r = await call("publish_topic", { hz: 5, nodes: [mesh.node(a)] });
  assert.ok(!r.isError, r.text);
  assert.equal(r.json.gateway_applied, true);
  for (let i = 0; i < 50 && a.publish === null; i++) await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(a.publish, { hz: 5, meshScope: false, prefix: "" });
  // Refusals: no values and no settings; a bad name.
  assert.ok((await call("publish_topic", { name: "x" })).isError);
  assert.ok((await call("publish_topic", { name: "Bad Name", values: [1] })).isError);
});

test("deploy_driver and deploy_effect reach members by mesh node, through the gateway", async () => {
  const { mesh, a, b, c } = await setup();
  const drv = await call("deploy_driver", {
    source: "export float spin;\nvoid poll() { spin = 1.0; }\n",
    interval_ms: 20,
    name: "rock-spin",
    nodes: [mesh.node(b)],
  });
  assert.ok(!drv.isError, drv.text);
  assert.deepEqual(drv.json.members, [{ node: mesh.node(b), outcome: "ok" }]);
  assert.match(drv.json.driver_hash, /^[0-9a-f]{8}$/);
  assert.equal(b.driver?.["name"], "rock-spin");
  assert.equal(a.driver, null, "the gateway was not named");
  assert.equal(c.driver, null);
  const fx = await call("deploy_effect", {
    effect_id: "follow",
    source: "uniform float spin = 0.0;\nvec3 shade(vec3 p) { return vec3(spin); }\n",
    nodes: [mesh.node(c)],
  });
  assert.ok(!fx.isError, fx.text);
  assert.deepEqual(fx.json.members, [{ node: mesh.node(c), outcome: "ok" }]);
  assert.ok(c.received.some((m) => m.type === "submit_effect" && m["effectId"] === "follow"), "the member loaded it");
  assert.ok(!a.received.some((m) => m.type === "submit_effect"), "the gateway did not");
  assert.ok(!b.received.some((m) => m.type === "submit_effect"));
});

test("mesh_send relays what the firmware relays, and points the rest at their tools", async () => {
  assert.ok(MESH_SEND_TYPES.includes("set_topic"));
  assert.ok(MESH_SEND_TYPES.includes("set_schedule"));
  assert.ok(!MESH_SEND_TYPES.includes("submit_driver"));
  await setup();
  const r = await call("mesh_send", { message: { type: "submit_driver" } });
  assert.ok(r.isError);
  assert.match(r.text, /has its own tool/);
  const ok = await call("mesh_send", { message: { type: "set_topic", name: "show/level", values: [1] } });
  assert.ok(!ok.isError, ok.text);
});

test("the topic graph is pure: records in, topics out", () => {
  const rec = (rows: Uint8Array[]) => decodeMember(cat(...rows));
  const g = topicGraph([
    { node: 1, info: rec([ident(0, "P"), topic(0, "a", { rateX10: 10 })]) },
    { node: 2, info: rec([ident(0, "S"), program(1, 0, "fx"), topic(2, "a", { flags: 0x20 })]) },
  ]);
  assert.deepEqual(g.topics.map((t) => [t.name, t.publishers.length, t.subscribers.length]), [["a", 1, 1]]);
  assert.deepEqual(g.topics[0]!.subscribers[0], { node: 2, name: "S", decks: ["B"], effects: ["fx"], width: 1, value: "none yet (the effect's default)" });
});
