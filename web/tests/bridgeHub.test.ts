/**
 * The app's shared connection to the paired bridge (src/net/bridgeHub.ts) and the choice
 * between a lamp's own address and the bridge (src/net/lampPath.ts).
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const store = new Map<string, string>();
(globalThis as Record<string, unknown>)["localStorage"] = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

import { bridgeHub, loadCreds, saveCreds } from "../src/net/bridgeHub";
import type { LiveSocket } from "../src/net/bridgeLive";
import type { SocketLike } from "../src/net/client";
import { LampPath } from "../src/net/lampPath";
import type { LivePlayer } from "../src/net/liveProtocol";
import { deviceStore } from "../src/store/deviceStore";
import { canControl } from "../src/ui/app/lampList";

const tick = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms));

const player = (n: number, over: Partial<LivePlayer> = {}): LivePlayer => ({
  id: `58:E6:C5:00:00:0${n}`, name: `Lamp ${n}`, host: `192.168.1.2${n}`, connected: false, reach: "seen", features: [], lock: null, effect: null, ...over,
});

class FakeSock implements LiveSocket {
  static all: FakeSock[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor() {
    FakeSock.all.push(this);
  }
  send(d: string): void {
    this.sent.push(d);
  }
  close(): void {
    this.readyState = 3;
  }
  welcome(players: LivePlayer[], frames: number | undefined = 1): void {
    this.readyState = 1;
    this.onopen?.();
    this.recv({ t: "welcome", v: 1, bridge: { id: "b", version: "1.24.0" }, via: "relay", lan: null, players, rooms: {}, tick_ms: 33, ...(frames ? { frames } : {}) });
  }
  recv(m: unknown): void {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

beforeEach(async () => {
  FakeSock.all = [];
  saveCreds(null);
  bridgeHub.setOptions({ factory: () => new FakeSock(), preferLan: false });
});

const pair = (token = "t1"): void => saveCreds({ relay: "https://relay.test", token, clientId: "client-0001", name: "Phone" });

test("one connection for every user; its fixtures by MAC or, without one, by address", async () => {
  pair();
  const a = bridgeHub.use();
  const b = bridgeHub.use();
  assert.equal(FakeSock.all.length, 1);
  assert.equal(bridgeHub.state, "connecting");
  FakeSock.all[0]!.welcome([player(1, { connected: true, reach: "connected" }), player(2)]);
  await tick();
  assert.equal(bridgeHub.state, "live");
  assert.equal(bridgeHub.version, "1.24.0");
  assert.equal(bridgeHub.lamp({ mac: "58e6c5000001" })?.name, "Lamp 1");
  assert.equal(bridgeHub.lamp({ url: "wss://192.168.1.22/ws" })?.name, "Lamp 2");
  // Another lamp at an address the bridge remembers for a different one.
  assert.equal(bridgeHub.lamp({ mac: "58:E6:C5:00:00:99", url: "wss://192.168.1.22/ws" }), undefined);
  assert.equal(bridgeHub.holds({ mac: player(1).id }), true);
  assert.equal(bridgeHub.holds({ mac: player(2).id }), false);
  // Let go because nobody used it: free for a direct connection.
  FakeSock.all[0]!.recv({ t: "players", players: [player(1, { connected: true, reach: "connected", idle: true })], rooms: {} });
  assert.equal(bridgeHub.holds({ mac: player(1).id }), false);
  a();
  b();
});

test("what the bridge said is there before the next connection, and gone after unpairing", async () => {
  pair("t2");
  const release = bridgeHub.use();
  FakeSock.all[0]!.welcome([player(1, { connected: true, reach: "connected" })]);
  await tick();
  assert.equal(bridgeHub.passesFrames, true);
  // Same browser, new pairing: nothing of the old bridge.
  pair("t3");
  assert.equal(FakeSock.all.length, 2, "a new pairing connects anew while in use");
  saveCreds(null);
  assert.equal(bridgeHub.paired, false);
  assert.deepEqual([...bridgeHub.players], []);
  release();
});

test("the bridge looks for new lamps when the app comes, and its answer is listed", async () => {
  pair("t4");
  const release = bridgeHub.use();
  const s = FakeSock.all[0]!;
  s.welcome([player(1)]);
  await tick();
  const asked = s.sent.map((d) => JSON.parse(d) as Record<string, unknown>).filter((m) => m["op"] === "players");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!["refresh"], true);
  bridgeHub.search();
  assert.equal(s.sent.filter((d) => d.includes('"players"')).length, 1, "not again right away");
  s.recv({ t: "r", id: asked[0]!["id"], ok: true, data: { players: [player(1), player(2)], rooms: {} } });
  await tick();
  assert.deepEqual(bridgeHub.players.map((p) => p.name), ["Lamp 1", "Lamp 2"]);
  release();
});

test("an older bridge: its fixtures are listed but not usable through it", async () => {
  pair("t4");
  const release = bridgeHub.use();
  FakeSock.all[0]!.welcome([player(1)], 0);
  await tick();
  assert.equal(bridgeHub.passesFrames, false);
  assert.equal(bridgeHub.usable(bridgeHub.lamp({ mac: player(1).id })), false);
  release();
});

test("an older bridge: Show mode offers its lamps whose own address this app has used", async () => {
  pair("t6");
  const release = bridgeHub.use();
  // "connected" is also what it says of a lamp it has let go.
  FakeSock.all.at(-1)!.welcome([player(1, { connected: true, reach: "connected" }), player(2), player(3, { reach: "unreachable" })], 0);
  await tick();
  const lamps = [1, 2, 3].map((n) => deviceStore.upsert(`wss://192.168.1.2${n}/ws`, `Lamp ${n}`));
  for (const n of [1, 3]) deviceStore.markWssOk(`wss://192.168.1.2${n}/ws`);
  assert.deepEqual(lamps.map(canControl), [true, false, false]);
  release();
});

test("the user's name for the bridge survives what the connection saves", async () => {
  pair("t5");
  bridgeHub.rename("Home bridge");
  const release = bridgeHub.use();
  FakeSock.all.at(-1)!.welcome([player(1)]);
  await tick();
  assert.equal(bridgeHub.title, "Home bridge");
  assert.equal(loadCreds()?.token, "t5");
  release();
});

// -- the way to a lamp ---------------------------------------------------------------------

function sock(name: string, log: string[]): SocketLike {
  log.push(name);
  return { readyState: 0, send: () => undefined, close: () => log.push(`${name} closed`), onopen: null, onclose: null, onerror: null, onmessage: null };
}

test("a failed attempt or a dropped link is followed by the other way", () => {
  const log: string[] = [];
  const p = new LampPath({ direct: () => sock("direct", log), bridge: () => sock("bridge", log), directFirst: () => true, directTimeoutMs: 50 });
  const idleChecks = [0, 1, 2].map(() => (p.factory("wss://x/ws"), p.idleCheck()));
  assert.deepEqual(log, ["direct", "bridge", "direct"]);
  assert.deepEqual(idleChecks, [true, false, true]);
  assert.equal(p.current, "direct");
});

test("only the bridge, when this browser can't open the lamp's own address", () => {
  const log: string[] = [];
  const p = new LampPath({ direct: null, bridge: () => sock("bridge", log), directFirst: () => true });
  p.factory("wss://x/ws");
  p.factory("wss://x/ws");
  assert.deepEqual(log, ["bridge", "bridge"]);
});

test("an address that doesn't answer is given up soon, so the bridge has its turn", async () => {
  const log: string[] = [];
  const p = new LampPath({ direct: () => sock("direct", log), bridge: () => sock("bridge", log), directFirst: () => true, directTimeoutMs: 10 });
  p.factory("wss://x/ws");
  await tick(30);
  assert.deepEqual(log, ["direct", "direct closed"]);
});
