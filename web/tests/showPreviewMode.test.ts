/** Show Mode's fixtures (showFixtures.ts), their mesh targets on the wire (net/client.ts), and
 * the crossfade its previews draw (fx/deckMix.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ServerMessage } from "@ledmapper/protocol";

import { blendPixels, type Pixels } from "../src/fx/deckMix";
import { LedMapperClient, type SocketLike } from "../src/net/client";
import { decodeClient, encodeServer } from "../src/net/proto";
import { connectedFixtures, meshTargets, pickTargets, previewFixtures, togglePick } from "../src/ui/screens/showFixtures";

const SELF = { key: "lamp:AA", name: "Coil", deviceId: "d1" };
const OTHERS = [{ node: 2, name: "Kish", deviceId: "d2" }, { node: 3, name: "Muir", deviceId: null }];

test("the connected fixture stays in the show; the others follow the pick", () => {
  const on = (pick: "all" | number[], cannot: string | null = null): boolean[] =>
    connectedFixtures(SELF, OTHERS, pick, cannot).map((f) => f.on);
  assert.deepEqual(on("all"), [true, true, true]);
  assert.deepEqual(on([3]), [true, false, true]);
  assert.deepEqual(on([]), [true, false, false]);
  assert.deepEqual(on("all", "not yours"), [true, false, false], "not shown as controlled when they can't be");
  assert.ok(connectedFixtures(SELF, OTHERS, "all", null)[0]!.fixed);
});

test("toggling members: everyone, a short list, and what the mesh can't be told", () => {
  assert.deepEqual(togglePick("all", 2, [2, 3]), [3]);
  assert.equal(togglePick([3], 2, [2, 3]), "all", "all of them again: later joiners are included too");
  assert.deepEqual(togglePick([2, 99], 2, [2, 3]), [], "a member that left is dropped");
  const many = Array.from({ length: 12 }, (_, i) => i + 1);
  assert.equal(togglePick("all", 1, many), null, "11 nodes don't fit one message");
  assert.equal(togglePick(many.slice(0, 7), 8, many)?.length, 8);
  assert.deepEqual(pickTargets([2, 99], [2, 3]), [2]);
});

test("a lamp left out of the show is never reached, not even before the mesh is read", () => {
  assert.deepEqual(meshTargets([3], [3], null, true), [3]);
  assert.deepEqual(meshTargets([], [], null, true), []);
  assert.deepEqual(meshTargets([3], [3], [], true), [], "everyone away: they may come back");
  assert.deepEqual(meshTargets([3], [3], [2, 3], true), [3]);
  assert.deepEqual(meshTargets([3], [3], [2, 3], false), []);
  assert.equal(meshTargets(null, "all", null, true), null, "no choice made: the Mesh switch decides");
  assert.equal(meshTargets(null, "all", [2, 3], true), "all");
  assert.deepEqual(meshTargets(null, [], [2, 3], true), []);
  assert.equal(meshTargets(null, "all", [], true), null);
});

test("nothing connected: the last used fixture, or an example, is ready to play on", () => {
  const saved = [{ id: "a", label: "Coil" }, { id: "b", label: "Kish" }];
  const names = (picked: string[] | null, list = saved): string[] =>
    previewFixtures(list, "b", picked).filter((f) => f.on).map((f) => f.name);
  assert.deepEqual(names(null), ["Kish"]);
  assert.deepEqual(names(["dev:a", "dev:b"]), ["Kish", "Coil"]);
  assert.deepEqual(names([]), [], "turned all of them off");
  assert.deepEqual(names(["dev:gone"]), ["Kish"]);
  assert.deepEqual(names(null, []), ["Resting Deer"]);
});

// -- targets on the wire -------------------------------------------------------------------

type Sent = { type: string } & Record<string, unknown>;

async function connect(features: string[] = []): Promise<{ client: LedMapperClient; last: () => Sent; receive: (m: object) => void }> {
  const sent: Uint8Array[] = [];
  const s: SocketLike = {
    readyState: 0, onopen: null, onclose: null, onerror: null, onmessage: null,
    send: (d: string | Uint8Array) => void sent.push(d as Uint8Array),
    close: () => {},
  } as unknown as SocketLike;
  const client = new LedMapperClient("wss://lamp.test/ws", { socketFactory: () => s, schedule: () => {} });
  const p = client.connect();
  (s as { readyState: number }).readyState = 1;
  (s.onopen as () => void)();
  const codeParams = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };
  const receive = (m: object): void =>
    (s.onmessage as (ev: { data: unknown }) => void)({ data: encodeServer(m as unknown as ServerMessage) });
  (s.onmessage as (ev: { data: unknown }) => void)({
    data: encodeServer({ type: "welcome", sessionId: "s", codeParams, solverBenchMs: null, features } as unknown as ServerMessage),
  });
  await p;
  return { client, last: () => decodeClient(sent.at(-1)!) as unknown as Sent, receive };
}

test("a screen's targets override the whole-mesh switch, and give it back", async () => {
  const { client, last } = await connect();
  const nodes = (): number[] => ((last()["targets"] as { nodes?: number[] } | undefined)?.nodes ?? []);
  client.setMeshAll(true);
  client.setMeshTargets([7, 9]);
  void client.setEffect("rain").catch(() => {});
  assert.equal(last().type, "mesh_send");
  assert.deepEqual(nodes(), [7, 9]);
  assert.ok(!(last()["targets"] as { skipGateway?: boolean }).skipGateway, "the connected fixture plays it too");

  client.setMeshTargets([]);
  assert.equal(client.meshRelays, false);
  client.setUniforms([{ slot: 0, value: [1] }]);
  assert.equal(last().type, "set_uniforms", "nobody else picked: this fixture alone");

  client.setMeshTargets(null);
  client.setUniforms([{ slot: 0, value: [1] }]);
  assert.equal(last().type, "mesh_send");
  assert.deepEqual(nodes(), [], "the switch again: every member");

  client.setMeshAll(false);
  client.setMeshTargets("all");
  client.setUniforms([{ slot: 0, value: [1] }]);
  assert.equal(last().type, "mesh_send");
  assert.throws(() => client.setMeshTargets([1, 2, 3, 4, 5, 6, 7, 8, 9]));
});

test("an effect cued to picked members names them in the share", async () => {
  const { client, last } = await connect();
  client.setMeshTargets([7]);
  void client.submitEffect("rain", new Uint8Array([0x46, 0x58, 0x42, 1, 0, 0, 0, 0]), true, 1).catch(() => {});
  await Promise.resolve();
  assert.equal(last().type, "mesh_send");
  assert.deepEqual((last()["targets"] as { nodes: number[] }).nodes, [7]);
});

test("playing an effect brings the crossfader to it; cueing a deck leaves it", async () => {
  const cued = await connect(["crossfade"]);
  const fxb = new Uint8Array([0x46, 0x58, 0x42, 1, 0, 0, 0, 0]);
  let played = 0;
  cued.client.onPlayed(() => played++);
  const answer = (c: typeof cued, id: string): void => c.receive({ type: "result_ready", mapId: id });
  const cue = cued.client.submitEffect("rain", fxb, true, 0);
  await Promise.resolve();
  answer(cued, "rain");
  await cue;
  assert.equal(cued.last().type, "submit_effect");
  assert.equal(played, 0);
  const play = cued.client.submitEffect("sun", fxb);
  await Promise.resolve();
  answer(cued, "sun");
  await play;
  assert.deepEqual([cued.last().type, cued.last()["position"] ?? 0], ["set_crossfade", 0]);
  assert.equal(played, 1);
});

// -- the crossfade -------------------------------------------------------------------------

const px = (...rgb: number[]): Pixels => ({ data: new Uint8ClampedArray([...rgb, 255]), width: 1, height: 1 });
function mix(a: Pixels | null, b: Pixels | null, t: number, mode = 0): number[] {
  const out = px(9, 9, 9);
  blendPixels(a, b, t, mode, out);
  return [...out.data];
}

test("the previews crossfade like the lamp", () => {
  const red = px(255, 0, 0);
  const blue = px(0, 0, 255);
  assert.deepEqual(mix(red, blue, 0), [255, 0, 0, 255]);
  assert.deepEqual(mix(red, blue, 1), [0, 0, 255, 255]);
  assert.deepEqual(mix(red, blue, 0.2), [204, 0, 51, 255]);
  assert.deepEqual(mix(red, blue, 0.5, 1), [255, 0, 255, 255], "HSV: through magenta at full value");
  assert.deepEqual(mix(px(255, 255, 255), blue, 0.5, 1), [128, 128, 255, 255], "white takes the other hue");
  assert.deepEqual(mix(red, null, 1), [255, 0, 0, 255], "a lone deck shows at full");
  assert.deepEqual(mix(null, blue, 0), [0, 0, 255, 255]);
  assert.deepEqual(mix(null, null, 0.5), [0, 0, 0, 255]);
});

test("HSV hits every hue sector, and sources of other sizes are sampled", () => {
  for (const c of [[200, 90, 10], [90, 200, 10], [10, 200, 90], [10, 90, 200], [90, 10, 200], [200, 10, 90]]) {
    assert.deepEqual(mix(px(...c), px(...c), 0.5, 1), [...c, 255]);
  }
  const wide: Pixels = { data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]), width: 2, height: 1 };
  const out: Pixels = { data: new Uint8ClampedArray(16), width: 4, height: 1 };
  blendPixels(wide, null, 0, 0, out);
  assert.deepEqual([...out.data].filter((_, i) => i % 4 === 0), [255, 255, 0, 0]);
});

test("in HSV a dark deck keeps the other one's colours saturated, as on the lamp", () => {
  const px = (...rgb: number[]): Pixels => ({ data: Uint8ClampedArray.from([...rgb, 255]), width: 1, height: 1 });
  const at = (a: Pixels, b: Pixels, t: number): number[] => {
    const out = px(0, 0, 0);
    blendPixels(a, b, t, 1, out);
    return [...out.data.slice(0, 3)];
  };
  assert.deepEqual(at(px(0, 0, 0), px(255, 0, 0), 0.5), [128, 0, 0]);
  const [r, g, b] = at(px(20, 20, 20), px(0, 255, 0), 0.5) as [number, number, number];
  assert.ok(g > 130 && r === b && r < 5, `${r},${g},${b}`);
  assert.ok(at(px(255, 255, 255), px(0, 255, 0), 0.5)[0]! > 100, "white still fades");
});
