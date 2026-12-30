/**
 * After a restart the app reconnects to the lamp the user chose, and only to it
 * (control soak finding F5).
 *
 * In the soak the user chose lamp A with Connect, Chrome was force-stopped 26 s later,
 * and the app came back connected to lamp B: the selection lived only in localStorage,
 * which Chrome commits lazily (at least 5 s after a write, longer once a page writes a
 * lot), and a force-stop drops what was not committed. The storage below models that:
 * writes stay pending until `flush()` (Chrome's commit), and `hardKill()` drops them, as
 * the force-stop did. IndexedDB (tests/fakeIdb.ts) keeps what a completed transaction
 * wrote; a hard kill lets the transactions already issued finish first (they complete in
 * milliseconds; the soak's kill came 26 s after the choice).
 *
 * Drives the app connection manager against simulated players (tests/deviceFakes.ts)
 * under the fake DOM and node:test's mocked timers.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";

/** localStorage with Chrome's lazy commit: reads see every write; only flushed writes
 * survive a kill. */
class LazyStorage {
  private readonly disk = new Map<string, string>();
  private readonly pending = new Map<string, string | null>();
  private view(): Map<string, string> {
    const m = new Map(this.disk);
    for (const [k, v] of this.pending) {
      if (v === null) m.delete(k);
      else m.set(k, v);
    }
    return m;
  }
  get length(): number {
    return this.view().size;
  }
  key(i: number): string | null {
    return [...this.view().keys()][i] ?? null;
  }
  getItem(k: string): string | null {
    return this.view().get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.pending.set(k, String(v));
  }
  removeItem(k: string): void {
    this.pending.set(k, null);
  }
  clear(): void {
    for (const k of this.view().keys()) this.pending.set(k, null);
  }
  /** Chrome committed the pending writes. */
  flush(): void {
    for (const [k, v] of this.pending) {
      if (v === null) this.disk.delete(k);
      else this.disk.set(k, v);
    }
    this.pending.clear();
  }
  /** The browser was killed: uncommitted writes are gone. */
  kill(): void {
    this.pending.clear();
  }
  wipe(): void {
    this.pending.clear();
    this.disk.clear();
  }
}

const storage = new LazyStorage();
(globalThis as Record<string, unknown>)["localStorage"] = storage;

import { installFakeDom } from "./fakeDom";
import { installFakeIndexedDb } from "./fakeIdb";

const dom = installFakeDom();
const idb = installFakeIndexedDb();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import { connectionRegistry } from "../src/net/connectionRegistry";
import { deviceIdForUrl, deviceStore } from "../src/store/deviceStore";
import { appState } from "../src/ui/app/state";
import { FakeLan, advance, settle } from "./deviceFakes";

let lan: FakeLan;
let restoreWs: () => void = () => undefined;

const mac = (n: number): string => `58:E6:C5:00:05:${n.toString(16).padStart(2, "0").toUpperCase()}`;
const A = { host: "10.0.5.2", url: "wss://10.0.5.2/ws", mac: mac(0xa), deviceName: "Lamp A" };
const B = { host: "10.0.5.1", url: "wss://10.0.5.1/ws", mac: mac(0xb), deviceName: "Lamp B" };

beforeEach(() => {
  dom.document.hidden = true; // the background prober stays parked
  storage.wipe();
  idb.clear();
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  appState.disconnect();
  await settle();
  appState.disconnect();
  await settle();
  restoreWs();
  storage.wipe();
  idb.clear();
});

/** The user taps Connect on a lamp's row. */
async function choose(url: string): Promise<void> {
  appState.connect(url);
  await advance(3000);
  assert.ok(appState.client?.isConnected, `connected to ${url}`);
}

/** Chrome is force-stopped: the page and its sockets die, no app code runs, and
 * localStorage writes Chrome had not committed are lost. */
async function hardKill(): Promise<void> {
  await settle(); // transactions already issued complete (milliseconds, vs >= 5 s)
  const c = appState.client;
  if (c) {
    connectionRegistry.unregister(c);
    appState.client = null;
    c.close();
  }
  (appState as unknown as { clearReconnectWatch(): void }).clearReconnectWatch();
  storage.kill();
  await settle();
}

/** Chrome starts again on the app. */
async function restart(): Promise<void> {
  await appState.restoreActive();
  await advance(3000);
}

test("a lamp chosen right before Chrome is killed is the one the app reconnects to [F5]", async () => {
  lan.add(B.host, { mac: B.mac, deviceName: B.deviceName });
  lan.add(A.host, { mac: A.mac, deviceName: A.deviceName });
  await choose(B.url); // the soak's setup: lamp B was the active lamp before
  storage.flush(); // ...committed long ago
  await choose(A.url); // the user picks lamp A
  await hardKill(); // no localStorage commit ran since

  const toB = lan.socketsTo(B.host).length;
  await restart();

  assert.equal(appState.client?.url, A.url, "reconnects to the chosen lamp A");
  assert.ok(appState.client?.isConnected);
  assert.equal(appState.client?.welcome?.mac, A.mac);
  assert.equal(deviceStore.activeId(), deviceIdForUrl(A.url));
  assert.equal(lan.socketsTo(B.host).length, toB, "nothing dialed lamp B");
});

test("a chosen lamp that doesn't answer at startup stays chosen and is shown not answering; another lamp is never connected [F5]", async () => {
  lan.add(B.host, { mac: B.mac, deviceName: B.deviceName });
  const a = lan.add(A.host, { mac: A.mac, deviceName: A.deviceName });
  await choose(B.url);
  await choose(A.url);
  storage.flush();
  await hardKill();

  a.mode = "silent"; // lamp A is off; lamp B is up and answering
  const toB = lan.socketsTo(B.host).length;
  await appState.restoreActive();
  await advance(30_000);

  assert.equal(deviceStore.activeId(), deviceIdForUrl(A.url), "lamp A stays the chosen lamp");
  assert.equal(appState.client?.url, A.url, "still trying lamp A");
  assert.notEqual(appState.status.state, "connected");
  assert.match(appState.status.error ?? "", /Lamp A isn't answering/);
  assert.equal(lan.socketsTo(B.host).length, toB, "lamp B was never dialed");

  a.mode = "answer"; // lamp A comes back: the app is on it by itself
  await advance(20_000);
  assert.ok(appState.client?.isConnected);
  assert.equal(appState.client?.welcome?.mac, A.mac);
});

test("the selection follows the lamp when its record id changes (a MAC merge) [F5]", async () => {
  const mdns = "wss://lamp-a.local/ws";
  lan.add("lamp-a.local", { mac: A.mac, deviceName: A.deviceName });
  lan.add(A.host, { mac: A.mac, deviceName: A.deviceName });
  lan.add(B.host, { mac: B.mac, deviceName: B.deviceName });
  await choose(B.url);
  await choose(mdns); // lamp A, under its mDNS name
  storage.flush();

  // The app reaches lamp A at its IP too (a probe, a manual add): the welcome there
  // carries the same MAC, and the mDNS record is merged into the IP one.
  deviceStore.upsert(A.url);
  deviceStore.applyWelcome(deviceIdForUrl(A.url), { mac: A.mac, deviceName: A.deviceName });
  assert.equal(deviceStore.get(deviceIdForUrl(mdns)), undefined, "merged");
  assert.equal(deviceStore.activeId(), deviceIdForUrl(A.url), "the selection followed the merge");

  // Killed before the merge was committed: the device list on disk is the old one.
  await hardKill();
  await restart();
  assert.equal(appState.client?.welcome?.mac, A.mac, "lamp A, whatever its record is called now");
  assert.ok(appState.client?.isConnected);

  // The record moves to an id the saved selection doesn't name (F3 moves a lamp found
  // at a new address to its MAC id), and only the bare active id followed it.
  appState.client!.close();
  (appState as unknown as { client: null }).client = null;
  storage.flush();
  const list = JSON.parse(storage.getItem("ledmapper.devices") ?? "[]") as Array<{ id: string; bleMac: string }>;
  const moved = "dev-mac-58E6C500050A";
  for (const d of list) if (d.bleMac === A.mac) d.id = moved;
  storage.setItem("ledmapper.devices", JSON.stringify(list));
  storage.setItem("ledmapper.activeDevice", moved);
  storage.flush();
  await hardKill();
  await restart();
  assert.equal(appState.client?.welcome?.mac, A.mac, "found by its MAC");
  assert.ok(appState.client?.isConnected);
  assert.equal(deviceStore.active()?.bleMac, A.mac, "the selection is lamp A's record");
  assert.equal(deviceStore.list().filter((d) => d.bleMac === A.mac).length, 1, "one record for lamp A");
});

test("on restart, another lamp answering at the chosen lamp's address is not adopted [F5]", async () => {
  lan.add(A.host, { mac: A.mac, deviceName: A.deviceName });
  await choose(A.url);
  storage.flush();
  await hardKill();

  // Lamp A's DHCP lease went to lamp B while the phone was away.
  lan.add(A.host, { mac: B.mac, deviceName: B.deviceName });
  await restart();

  assert.ok(!appState.client?.isConnected, "not connected to lamp B");
  assert.equal(deviceStore.activeId(), deviceIdForUrl(A.url), "lamp A stays chosen");
  assert.equal(deviceStore.get(deviceIdForUrl(A.url))?.bleMac, A.mac, "lamp A's record is not lamp B's now");
  assert.match(appState.status.error ?? "", /Lamp A isn't answering at 10\.0\.5\.2: another lamp \(Lamp B\)/);
});
