/**
 * A lamp tells the app its current address over its own Wi-Fi connection (#2168): a lamp
 * reached by its `.local` name stays reachable when the phone loses that name.
 *
 * Asked for only on the direct Wi-Fi connection, never through a bridge or Bluetooth. The
 * address is one more place to look, no more: what answers there must be the same lamp.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_766_000_000_000 });
after(() => mock.timers.reset());

import type { SocketLike } from "../src/net/client";
import { decodeServer } from "../src/net/proto";
import { addressUrl, mdnsHostName } from "../src/net/redial";
import { currentSelection } from "../src/store/activeSelection";
import { deviceStore } from "../src/store/deviceStore";
import { REDIAL_COOLDOWN_MS, appState } from "../src/ui/app/state";
import { FakeLan, type FakePlayer, advance, settle } from "./deviceFakes";

const MAC_A = "58:E6:C5:00:00:AA";
const MAC_B = "58:E6:C5:00:00:BB";
const NAME = mdnsHostName(MAC_A);
const OLD = "192.168.2.18";
const NEW = "192.168.2.12";
const PACKED_NEW = 0xc0a8020c;

let lan: FakeLan;
let restoreWs: () => void = () => undefined;

beforeEach(() => {
  dom.document.hidden = true;
  localStorage.clear();
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  appState.disconnect();
  await settle();
  await advance(REDIAL_COOLDOWN_MS, 1000);
  restoreWs();
  localStorage.clear();
});

/** Lamp A was saved at .18, has a new address, and was just reached by its name. */
async function reachedByName(address: number): Promise<FakePlayer> {
  const rec = deviceStore.upsert(`wss://${OLD}/ws`);
  deviceStore.applyWelcome(rec.id, { mac: MAC_A, deviceName: "Desk Lamp" });
  deviceStore.markWssOk(`wss://${OLD}/ws`);
  const lamp = lan.add(NAME, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.address = address;
  appState.redialDevice(rec.id, true);
  await advance(20_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NAME}/ws`);
  return lamp;
}

/** The phone no longer finds the name. */
async function loseName(lamp: FakePlayer, ms = 60_000): Promise<void> {
  lamp.mode = "refuse";
  lan.dropAll(NAME);
  await advance(ms, 100);
}

test("the lamp's new address is kept, and used by itself when the phone loses the name", async () => {
  const lamp = await reachedByName(PACKED_NEW);
  assert.equal(deviceStore.active()?.lastAddr, `wss://${NEW}/ws`);
  assert.equal(currentSelection()?.lastAddr, `wss://${NEW}/ws`, "also in the choice that is saved at once");
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" });
  await loseName(lamp);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.wssUrl, `wss://${NEW}/ws`);
  assert.equal(deviceStore.list().length, 1);
});

test("an address this browser never trusted: its page is the first one offered", async () => {
  const lamp = await reachedByName(PACKED_NEW);
  lan.add(NEW, { mac: MAC_A, deviceName: "Desk Lamp" }).mode = "refuse";
  await loseName(lamp);
  assert.equal(appState.status.certUrl, `https://${NEW}/`);
});

test("a lamp that doesn't tell its address (firmware up to 1.19.5): the last known one stays", async () => {
  await reachedByName(0);
  assert.equal(deviceStore.active()?.lastAddr, `wss://${OLD}/ws`);
});

test("a new address after a reconnect replaces the last one", async () => {
  const lamp = await reachedByName(PACKED_NEW);
  lamp.address = PACKED_NEW + 1;
  lan.dropAll(NAME);
  await advance(20_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.lastAddr, "wss://192.168.2.13/ws");
});

test("another lamp answers at that address: not adopted, and the address is dropped", async () => {
  const lamp = await reachedByName(PACKED_NEW);
  lan.add(NEW, { mac: MAC_B, deviceName: "Hall Strip" });
  await loseName(lamp);
  assert.notEqual(appState.status.state, "connected");
  const rec = deviceStore.list().find((d) => d.bleMac === MAC_A);
  assert.equal(rec?.wssUrl, `wss://${NAME}/ws`);
  assert.equal(rec?.lastAddr, undefined);
  assert.equal(lan.socketsTo(NEW).length, 1, "asked once, then left alone");
});

test("a lamp saved at its address keeps no second one", async () => {
  lan.add(OLD, { mac: MAC_A, deviceName: "Desk Lamp" }).address = PACKED_NEW;
  appState.connect(`wss://${OLD}/ws`);
  await advance(5_000, 100);
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.equal(deviceStore.active()?.lastAddr, undefined);
});

test("asked for on the direct Wi-Fi connection only: not through a bridge, not over Bluetooth", async () => {
  const lamp = lan.add(NAME, { mac: MAC_A, deviceName: "Desk Lamp" });
  lamp.address = PACKED_NEW;
  const asked = (): unknown => lamp.received.filter((m) => m.type === "hello").at(-1)!["wantAddress"];
  const url = `wss://${NAME}/ws`;
  const factory = (): SocketLike => new WebSocket(url) as unknown as SocketLike;

  appState.connect(url);
  await advance(3_000, 100);
  assert.equal(asked(), true);

  const own = appState as unknown as Record<string, unknown>;
  own["lampPath"] = () => ({ factory, idleCheck: undefined, hasDirect: true });
  try {
    appState.connect(url);
    await advance(3_000, 100);
  } finally {
    delete own["lampPath"];
  }
  assert.equal(appState.status.state, "connected", appState.status.text);
  assert.ok(!asked(), "through a bridge");

  appState.connect("ble:lamp-a", undefined, { socketFactory: factory });
  await advance(3_000, 100);
  assert.ok(!asked(), "over Bluetooth");
});

test("only an address of a home network is taken", () => {
  assert.equal(addressUrl(PACKED_NEW), `wss://${NEW}/ws`);
  assert.equal(addressUrl(0x0a000001), "wss://10.0.0.1/ws");
  assert.equal(addressUrl(0xac1f0102), "wss://172.31.1.2/ws");
  for (const no of [undefined, 0, 0x7f000001, 0x08080808, 0xac200001, 0xe00000fb, 0xffffffff]) assert.equal(addressUrl(no), null, String(no));
});

test("the lamp adds it behind the greeting it had: read as one", () => {
  // welcome{mac: "m"} + welcome{address}: firmware/player_app/welcome_address_test.cc.
  const m = decodeServer(new Uint8Array([0x0a, 3, 0x22, 1, 0x6d, 0x0a, 6, 0xa5, 0x01, 0x0c, 0x02, 0xa8, 0xc0])) as unknown as Record<string, unknown>;
  assert.equal(m["type"], "welcome");
  assert.equal(m["mac"], "m");
  assert.equal(m["address"], PACKED_NEW);
});
