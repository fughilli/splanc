/**
 * "Control the whole mesh" through a lamp that can't be the mesh's gateway (a field P4 mesh:
 * every lamp an ESP32-P4 + C6 on firmware 1.19.1). The P4's player core answered every
 * mesh_send with error{unsupported} ("handled by the firmware, not the player core"), which
 * the app threw: no effect, slider, brightness or crossfade reached even the connected lamp.
 *
 * Now a P4 whose Welcome doesn't say "mesh_gw" is known up front (net/mesh.ts
 * deviceCanGateway): its whole-mesh changes go to it alone, and the user is told. Any other
 * lamp that answers a mesh_send "unsupported" is treated the same from then on.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, MeshSendRefused, type SocketLike } from "../src/net/client";
import { decodeClient, encodeServer } from "../src/net/proto";
import { isReplaced } from "../src/net/effectLane";
import { deviceCanGateway, meshFallbackNotice, MESH_NO_GATEWAY } from "../src/net/mesh";
import { writeTarget } from "../src/net/groupWrite";

type Sent = { type: string } & Record<string, unknown>;

class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType?: string;
  sent: Uint8Array[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    if (!(data instanceof Uint8Array)) throw new Error("expected binary frame");
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  all(): Sent[] {
    return this.sent.map((s) => decodeClient(s) as unknown as Sent);
  }
  last(): Sent {
    return this.all()[this.sent.length - 1]!;
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };

/** The P4 player's Welcome features on 1.19.1 (ota_inapp + its front end's "mesh"). */
const P4_1191 = ["effects", "ota_inapp", "fx_wide", "ota_deflate", "mesh"];

async function meshClient(features: string[]): Promise<{ client: LedMapperClient; s: FakeSocket; fellBack: string[]; setNow: (t: number) => void; run: () => void }> {
  const sockets: FakeSocket[] = [];
  let now = 1000;
  const later: (() => void)[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => now,
    schedule: (fn) => void later.push(fn),
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features });
  await p;
  client.setMeshAll(true);
  const fellBack: string[] = [];
  client.onMeshFallback((c) => fellBack.push(c));
  return { client, s, fellBack, setNow: (t) => void (now = t), run: () => later.splice(0).forEach((fn) => fn()) };
}

const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** What the P4's player core answers a mesh_send on 1.19.1. */
function unsupported(s: FakeSocket): void {
  s.receive({ type: "error", code: "unsupported", message: "handled by the firmware, not the player core" });
}

test("which lamps can be the gateway", () => {
  assert.equal(deviceCanGateway({ features: ["effects", "mesh", "mesh_cue"] }), true, "a C6 player in a mesh");
  assert.equal(deviceCanGateway({ features: ["effects", "mesh"] }), true, "a C6 player before mesh_cue");
  assert.equal(deviceCanGateway({ features: P4_1191 }), false, "a P4 on 1.19.1");
  assert.equal(deviceCanGateway({ features: [...P4_1191, "mesh_gw"] }), true, "a P4 whose front end is the gateway");
  assert.equal(deviceCanGateway({ features: ["effects"] }), false, "no mesh at all");
  assert.equal(deviceCanGateway(null), false);
  assert.match(meshFallbackNotice(MESH_NO_GATEWAY), /this lamp only/);
  assert.match(meshFallbackNotice(MESH_NO_GATEWAY), /ESP32-C6 lamps can/);
});

test("a 1.19.1 P4: effects, sliders, brightness and crossfades go to it alone, and the user is told", async () => {
  const { client, s, fellBack } = await meshClient(P4_1191);
  assert.equal(client.meshAll, true, "the user's switch is kept");
  assert.equal(client.meshRelays, false, "but nothing is relayed through this lamp");

  // The effect (the field report): a plain submit_effect, no mesh_send.
  const fx = client.submitEffect("rain", new Uint8Array(64), true);
  await tick();
  assert.equal(s.last().type, "submit_effect");
  s.receive({ type: "result_ready", mapId: "rain" });
  assert.equal((await fx).mapId, "rain");

  const sw = client.setEffect("rain");
  assert.equal(s.last().type, "set_effect");
  s.receive({ type: "playback_state", active: true, effect: "rain" });
  await sw;

  client.setUniforms([{ slot: 1, value: [0.5] }]);
  assert.equal(s.last().type, "set_uniforms");

  const br = client.setBrightness(0.4);
  assert.equal(s.last().type, "set_brightness");
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: P4_1191 });
  await br;

  const xf = client.setCrossfade(0.5);
  assert.equal(s.last().type, "set_crossfade");
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: P4_1191 });
  await xf;

  assert.ok(!s.all().some((m) => m.type === "mesh_send"), "no mesh_send ever went out");
  assert.ok(fellBack.length > 0 && fellBack.every((c) => c === MESH_NO_GATEWAY), "told why the others didn't change");

  // Group writes (schedules, loops) go to this lamp; an explicit mesh send fails at once.
  assert.deepEqual(writeTarget({ welcome: { features: P4_1191 }, meshAll: true, meshState: { on: true, member: true, node: 1, members: [{ node: 1 }, { node: 2 }] } }), { kind: "lamp" });
  await assert.rejects(client.meshSend({ type: "set_brightness", brightness: 1 } as never), (e: unknown) => e instanceof MeshSendRefused && e.reason === MESH_NO_GATEWAY);
});

test("a P4 that says mesh_gw is the gateway: whole-mesh control goes through it", async () => {
  const { client, s, fellBack, run } = await meshClient([...P4_1191, "mesh_gw"]);
  assert.equal(client.meshRelays, true);
  client.setUniforms([{ slot: 1, value: [0.5] }]);
  assert.equal(s.last().type, "mesh_send");
  const fx = client.submitEffect("rain", new Uint8Array(64), true);
  await tick();
  const share = s.last();
  assert.equal(share.type, "mesh_send");
  s.receive({ type: "result_ready", mapId: "rain" });
  // It plays once the lamps have answered.
  s.receive({ type: "mesh", result: { opId: share["opId"], complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }] } });
  await tick();
  run();
  await fx;
  assert.deepEqual(fellBack, []);
});

// A lamp not known up front (it says "mesh" and nothing else) that answers mesh_send
// "unsupported": each kind of whole-mesh change still lands on it.

test("an effect a lamp answers 'unsupported' to as a mesh share loads on it alone", async () => {
  const { client, s, fellBack } = await meshClient(["effects", "mesh"]);
  const p = client.submitEffect("rain", new Uint8Array(64), true);
  await tick();
  assert.equal(s.last().type, "mesh_send");
  unsupported(s);
  await tick();
  const direct = s.last();
  assert.equal(direct.type, "submit_effect");
  assert.equal(direct["effectId"], "rain");
  s.receive({ type: "result_ready", mapId: "rain" });
  assert.equal((await p).mapId, "rain");
  assert.deepEqual(fellBack, [MESH_NO_GATEWAY]);
  assert.equal(client.meshRelays, false, "from now on it goes direct");
  client.setUniforms([{ slot: 1, value: [0.2] }]);
  assert.equal(s.last().type, "set_uniforms");
});

test("slider moves a lamp answers 'unsupported' to are re-sent to it alone; the other answers are dropped", async () => {
  const { client, s, fellBack } = await meshClient(["effects", "mesh"]);
  const errors: string[] = [];
  client.events = { onServerError: (code) => errors.push(code) };
  client.setUniforms([{ slot: 1, value: [0.5] }]);
  client.setUniforms([{ slot: 1, value: [0.25] }]);
  assert.deepEqual(s.all().slice(-2).map((m) => m.type), ["mesh_send", "mesh_send"]);
  unsupported(s);
  // Both moves again, in order, to this lamp.
  const resent = s.all().slice(-2);
  assert.deepEqual(resent.map((m) => m.type), ["set_uniforms", "set_uniforms"]);
  assert.deepEqual(resent.map((m) => (m["values"] as { value: number[] }[])[0]!.value[0]), [0.5, 0.25]);
  // The second mesh_send's identical answer is no error for the user.
  const n = s.sent.length;
  unsupported(s);
  assert.equal(s.sent.length, n, "nothing sent twice");
  assert.deepEqual(errors, []);
  assert.deepEqual(fellBack, [MESH_NO_GATEWAY]);
  client.setUniforms([{ slot: 1, value: [0.3] }]);
  assert.equal(s.last().type, "set_uniforms");
});

test("a crossfade and a brightness change answered 'unsupported' land on the lamp, and their requests resolve", async () => {
  const { client, s, fellBack } = await meshClient(["effects", "mesh"]);
  const xf = client.setCrossfade(0.75);
  assert.equal(s.last().type, "mesh_send");
  unsupported(s);
  assert.equal(s.last().type, "set_crossfade");
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: ["effects", "mesh"] });
  await xf;
  const br = client.setBrightness(0.3);
  assert.equal(s.last().type, "set_brightness", "direct from the first refusal on");
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: ["effects", "mesh"] });
  await br;
  assert.equal(fellBack[0], MESH_NO_GATEWAY);
});

test("an 'unsupported' with no whole-mesh send in flight is an ordinary error", async () => {
  const { client, s, setNow } = await meshClient(["effects", "mesh"]);
  client.setUniforms([{ slot: 1, value: [0.1] }]);
  setNow(1000 + 10_000); // long after that send
  const p = client.setEffect("x");
  // set_effect is relayable: it went as a mesh_send too, so its "unsupported" is the gateway's.
  assert.equal(s.last().type, "mesh_send");
  unsupported(s);
  assert.equal(s.last().type, "set_effect");
  s.receive({ type: "playback_state", active: true, effect: "x" });
  await p;
  // Past the moment the other mesh_sends' answers are dropped, and not relayable: an
  // unsupported reply goes to its waiter as before.
  setNow(1000 + 30_000);
  const q = client.listKeypoints();
  unsupported(s);
  await assert.rejects(q, (e: unknown) => (e as { code?: string }).code === "unsupported");
});

test("a send to one other lamp waits for that lamp's answer, not for the gateway's receipt", async () => {
  const { client, s } = await meshClient([...P4_1191, "mesh_gw"]);
  const sent = client.meshSend({ type: "delete_schedule", id: 9 } as never, { nodes: [2], skipGateway: true, timeoutMs: 4000 });
  const opId = s.last().opId;
  let settled = false;
  void sent.then(() => (settled = true));
  s.receive({ type: "mesh", result: { opId } });
  await tick();
  assert.equal(settled, false, "only received so far");
  s.receive({ type: "mesh", result: { opId, members: [{ node: 2, latencyMs: 56 }], complete: true } });
  assert.deepEqual((await sent).members?.map((m) => m.node), [2]);
});

test("taps while an effect is on its way: the last one plays next, the ones between never go out", async () => {
  const { client, s, run } = await meshClient([...P4_1191, "mesh_gw"]);
  const shares = (): Sent[] => s.all().filter((m) => m.type === "mesh_send");
  const said: string[] = [];
  client.onEffectProgress((p) => said.push(`${p.effectId} ${p.phase}${p.took !== undefined ? ` ${p.took} of ${p.lamps}` : ""}`));
  const fxb = new Uint8Array(64);
  const first = client.submitEffect("rain", fxb, true);
  await tick();
  const between = client.submitEffect("fog", fxb, true);
  const dropped = assert.rejects(between, (e: unknown) => isReplaced(e));
  const last = client.submitEffect("sun", fxb, true);
  await dropped;
  const op = shares()[0]!["opId"] as number;
  s.receive({ type: "result_ready", mapId: "rain" });
  // Somebody else's report doesn't count, and neither does the gateway's own answer.
  s.receive({ type: "mesh", result: { opId: op + 1000, complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }] } });
  await tick();
  assert.equal(shares().length, 1, "the next waits for the lamps");
  s.receive({ type: "mesh", result: { opId: op, complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_MISSING" }] } });
  await tick();
  run(); // the lamps have switched
  await first;
  await tick();
  assert.equal(shares().length, 2);
  s.receive({ type: "result_ready", mapId: "sun" });
  s.receive({ type: "mesh", result: { opId: shares()[1]!["opId"], complete: true, members: [{ node: 2, status: "MESH_MEMBER_OK" }, { node: 3, status: "MESH_MEMBER_OK" }] } });
  await tick();
  run();
  await last;
  assert.ok(!said.some((x) => x.startsWith("fog starting") || x.startsWith("fog sent")), said.join(", "));
  assert.ok(said.includes("rain sent 2 of 3"), said.join(", "));
  assert.equal(said.at(-1), "sun sent 3 of 3");
  client.close();
});
