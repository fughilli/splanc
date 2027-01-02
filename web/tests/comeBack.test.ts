/**
 * A lamp hands a session idle for 15 s to any newcomer. The app must not cause that with its
 * own bridge, and must get its lamp back (src/ui/app/comeBack.ts) without fighting whoever
 * else uses it. The real connection manager and devices list, simulated lamps and bridge.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import { bridgeHub, saveCreds } from "../src/net/bridgeHub";
import type { LedMapperClient } from "../src/net/client";
import type { LiveSocket } from "../src/net/bridgeLive";
import { deviceStore } from "../src/store/deviceStore";
import { COME_BACK_GAP_MS, COME_BACK_MS, ComeBack } from "../src/ui/app/comeBack";
import { editorLamp } from "../src/ui/app/editorLamp";
import { appState } from "../src/ui/app/state";
import { DeviceBrowserScreen } from "../src/ui/screens/deviceSheet";
import { FakeLan, advance, settle, type FakePlayer } from "./deviceFakes";

const HOST = "192.168.2.18";
const MAC = "58:E6:C5:00:00:AA";
let lan: FakeLan;
let lamp: FakePlayer;
let restoreWs: () => void = () => undefined;

const KNOWN = { id: MAC, name: "Desk Lamp", host: HOST, connected: false, reach: "seen", features: [], lock: null, effect: null };

/** The published bridge software: a search connects to every lamp it isn't using. */
class FakeBridge implements LiveSocket {
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  constructor(private readonly players: unknown[] = [KNOWN]) {
    queueMicrotask(() => {
      this.onopen?.();
      this.say({ t: "welcome", v: 1, bridge: { id: "b", version: "1.19.5" }, via: "relay", lan: null, players: this.players, rooms: {}, tick_ms: 33 });
    });
  }
  send(d: string): void {
    const m = JSON.parse(d) as Record<string, unknown>;
    if (m["op"] !== "players") return;
    if (m["refresh"] === true) take();
    this.say({ t: "r", id: m["id"], ok: true, data: { players: this.players, rooms: {} } });
  }
  close(): void {
    this.readyState = 3;
  }
  private say(m: unknown): void {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
}

const sockets = () => lan.sockets.filter((s) => s.host === HOST);
/** Another client connects while the lamp's session is idle. */
function take(): void {
  sockets().at(-1)!.serverClose(4001, "taken over by another client");
}

beforeEach(async () => {
  localStorage.clear();
  dom.document.hidden = true; // the background prober parked
  lan = new FakeLan();
  restoreWs = lan.install();
  lamp = lan.add(HOST, { mac: MAC, deviceName: "Desk Lamp" });
  const url = `wss://${HOST}/ws`;
  deviceStore.markWssOk(url);
  appState.connect(url, "Desk Lamp", { trustedBefore: true });
  await advance(3000);
  assert.equal(appState.client?.isConnected, true);
});

afterEach(async () => {
  appState.disconnect();
  saveCreds(null);
  await settle();
  await advance(COME_BACK_GAP_MS, 1000);
  restoreWs();
  localStorage.clear();
});

test("idle with a bridge connected, then the devices list: the app keeps its lamp", async () => {
  bridgeHub.setOptions({ factory: () => new FakeBridge(), preferLan: false });
  saveCreds({ relay: "https://relay.test", token: "t", clientId: "c", name: "Bridge" });
  const client = appState.client!;
  await advance(20_000, 500);
  const release = bridgeHub.use();
  await advance(1000);
  assert.equal(bridgeHub.state, "live");
  const list = DeviceBrowserScreen();
  void list.onMount?.();
  await advance(5000);
  assert.equal(appState.client, client);
  assert.equal(client.takenOver, false);
  await client.getStatus(); // still in control
  assert.equal(sockets().length, 1);
  list.onUnmount?.();
  release();
});

test("a lamp just set up is listed before the bridge has found it", async () => {
  bridgeHub.setOptions({ factory: () => new FakeBridge([]), preferLan: false });
  saveCreds({ relay: "https://relay.test", token: "t2", clientId: "c", name: "Bridge" });
  const release = bridgeHub.use();
  const list = DeviceBrowserScreen();
  void list.onMount?.();
  await advance(2000);
  assert.equal(bridgeHub.state, "live");
  assert.deepEqual([...bridgeHub.players], []);
  assert.match(list.el.textContent ?? "", /Desk Lamp/);
  list.onUnmount?.();
  release();
});

test("taken by a client that only looked: back by itself, once", async () => {
  take();
  await settle();
  assert.equal(appState.status.error, null);
  await advance(COME_BACK_MS[0] + 1500);
  assert.equal(appState.client?.isConnected, true);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${HOST}/ws`);
  // Taken again soon: no tug-of-war, the next try is the user's.
  const n = sockets().length;
  take();
  await advance(COME_BACK_GAP_MS * 2, 1000);
  assert.equal(sockets().length, n);
  assert.match(appState.status.error ?? "", /Tap Connect to take it back/);
});

test("somebody took it to use it: three tries, never again, whatever is touched here", async () => {
  lamp.mode = "refuse"; // in use
  take();
  await advance(12_000, 500);
  assert.equal(sockets().length, 4, "three tries, all while the other client can't be idle for 15 s yet");
  assert.equal(appState.client, null);
  lamp.mode = "answer"; // they paused for 15 s: it would accept a newcomer
  dom.document.dispatchEvent(new Event("pointerdown"));
  dom.document.dispatchEvent(new Event("click"));
  await advance(10 * 60_000, 5000);
  assert.equal(sockets().length, 4);
  // Asked for, it connects.
  appState.connect(`wss://${HOST}/ws`, "Desk Lamp", { trustedBefore: true });
  await advance(2000);
  assert.equal((appState.client as LedMapperClient | null)?.isConnected, true);
});

test("the first try fails: the second gets it back", async () => {
  lamp.refuseNext = 1;
  take();
  await advance(COME_BACK_MS[0] + 500);
  assert.equal(appState.status.error, null);
  await advance(COME_BACK_MS[1] - COME_BACK_MS[0] + 1000);
  assert.equal(appState.client?.isConnected, true);
});

test("disconnecting ends it", async () => {
  take();
  await settle();
  appState.disconnect();
  await advance(60_000, 1000);
  assert.equal(appState.client, null);
  assert.equal(appState.status.error, null);
});

test("Show mode's other lamps come back too", async () => {
  appState.disconnect();
  await settle();
  const rec = deviceStore.list()[0]!;
  const peer = appState.openPeer(rec, () => undefined)!;
  await advance(1000);
  assert.equal(peer.client.isConnected, true);
  take();
  await advance(COME_BACK_MS[0] + 1000);
  assert.equal(peer.client.isConnected, true);
  lamp.mode = "refuse";
  await advance(COME_BACK_GAP_MS, 1000);
  take();
  await advance(30_000, 500);
  const n = sockets().length;
  await advance(30_000, 500);
  assert.equal(sockets().length, n);
  peer.close();
  await advance(5000);
  assert.equal(sockets().length, n);
});

test("hidden page: no try", () => {
  Object.defineProperty(dom.document, "visibilityState", { value: "hidden", configurable: true });
  assert.equal(new ComeBack(() => undefined).taken(), false);
  Object.defineProperty(dom.document, "visibilityState", { value: "visible", configurable: true });
});

test("an editor left open while another phone took the lamp: saving gets the lamp again", async () => {
  const lampAgain = editorLamp();
  const before = appState.client!;
  assert.equal(await lampAgain(), before, "nothing lost: the same connection");
  lamp.mode = "refuse"; // in use over there
  take();
  await advance(6 * 60_000, 5000);
  assert.equal(appState.client, null);

  // Still in use: a clear reason, and the lamp isn't taken from them.
  const refused = assert.rejects(lampAgain(), /Desk Lamp can't be reached, another phone.*Your changes are still here/);
  await advance(21_000, 500);
  await refused;

  // Free again: the next tap on Save has a connection that works.
  lamp.mode = "answer";
  const back = lampAgain();
  await advance(21_000, 500);
  const c = await back;
  assert.equal(c, appState.client as LedMapperClient | null);
  assert.notEqual(c, before);
  await c.getStatus();
});

test("an editor never saves to another lamp than its own", async () => {
  const lampAgain = editorLamp();
  lan.add("192.168.2.19", { mac: "58:E6:C5:00:00:BB", deviceName: "Hall" });
  appState.connect("wss://192.168.2.19/ws", "Hall", { trustedBefore: true });
  await advance(3000);
  assert.equal(appState.client?.welcome?.deviceName, "Hall");
  await assert.rejects(lampAgain(), /connected to another lamp now.*Connect to Desk Lamp again/);
});
