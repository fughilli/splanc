/**
 * Discovering remembered players on the LAN (FUG-66 / #114 / #125): the device
 * list shows which known devices answer on this network right now — probed over
 * the same wss the app uses, by reading each device's `welcome` — and offers the
 * matching next step in its sheet: Connect (open the LAN connection) for a device that
 * answers; for one that does not, what to do about it (D-219: a network move
 * needs its Wi-Fi set up again over Bluetooth, never a reflash). A
 * device that comes online later is picked up by the background prober, and a
 * device the app just disconnected from is re-probed at once.
 *
 * Drives the real prober + device sheet against simulated players reachable
 * through a stand-in WebSocket (tests/deviceFakes.ts), under the fake DOM and
 * node:test's mocked timers.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom, type FakeElement } from "./fakeDom";

const dom = installFakeDom();
// One mocked-timer session for the whole file (see deviceIdentity.test.ts).
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import { deviceProber } from "../src/net/deviceProber";
import { discovery, type FoundFixture } from "../src/net/discovery";
import { IMPROV_SERVICE } from "../src/net/improv";
import { deviceStore } from "../src/store/deviceStore";
import { appState } from "../src/ui/app/state";
import { meshGroups, openConnectionSheet, openDeviceSheet } from "../src/ui/screens/deviceSheet";
import type { MeshRecord } from "../src/store/meshStore";
import {
  FakeLan,
  advance,
  all,
  button,
  buttonTitled,
  clearOverlays,
  installBluetooth,
  settle,
  toasts,
} from "./deviceFakes";

let lan: FakeLan;
let restoreWs: () => void = () => undefined;

beforeEach(() => {
  dom.document.hidden = true; // background prober parked unless a test wakes it
  localStorage.clear();
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  clearOverlays();
  appState.disconnect();
  await settle();
  appState.disconnect();
  await settle();
  dom.document.hidden = true;
  restoreWs();
  localStorage.clear();
  discovery.reset();
});

/** A fixture as the native mDNS browse reports it. */
function heard(name: string, host: string, mac: string): FoundFixture {
  return { key: mac, id: mac, name, host, url: `wss://${host}/ws`, source: "mdns", seenAt: Date.now() };
}

/** Remember a device the way a past connection left it. */
function known(host: string, mac: string, name: string): string {
  const rec = deviceStore.upsert(`wss://${host}/ws`);
  deviceStore.applyWelcome(rec.id, { mac, deviceName: name });
  return rec.id;
}

/** The device-list row showing `name`. */
function row(name: string): FakeElement {
  const r = all(".device-row").find((el) => el.querySelector(".device-name")?.textContent === name);
  assert.ok(r, `a row for ${name}`);
  return r;
}

function rowState(name: string): { dot: string | undefined; meta: string } {
  const r = row(name);
  return {
    dot: r.querySelector(".device-dot")!.dataset["state"],
    meta: r.querySelector(".device-url")!.textContent,
  };
}

function openSummary(name: string): FakeElement {
  row(name).click();
  const summary = all(".device-summary").at(-1);
  assert.ok(summary, "the saved device opens its sheet");
  return summary;
}

test("the device list marks which known devices answer on this network [rr:PR-13]", async () => {
  known("10.0.0.41", "58:E6:C5:00:00:41", "Kitchen");
  known("10.0.0.42", "58:E6:C5:00:00:42", "Porch");
  lan.add("10.0.0.41", { mac: "58:E6:C5:00:00:41", deviceName: "Kitchen" }); // Porch is off the LAN

  openDeviceSheet();
  const polled = deviceProber.probeAllNow(); // a one-shot poll of every device
  await advance(10_500);
  await polled;

  assert.deepEqual(rowState("Kitchen"), { dot: "reachable", meta: "on this network" });
  assert.equal(row("Kitchen").querySelector(".device-url")!.getAttribute("title"), "10.0.0.41", "the address is a tooltip");
  assert.deepEqual(rowState("Porch"), { dot: "offline", meta: "Can't reach it" });
  button("Connect", openSummary("Kitchen")); // a reachable device offers a LAN connect…
  // …an unreachable one moves to the collapsed Inactive section, which says once what to
  // do and offers Wi-Fi set-up over Bluetooth (no note per row).
  const inactive = all(".device-inactive")[0]!;
  assert.ok(row("Porch").closest(".device-inactive") === inactive, "Porch is under Inactive");
  assert.equal(row("Kitchen").closest(".device-inactive"), null, "Kitchen is not");
  assert.ok(inactive.querySelector(".device-collapse-body")!.classList.contains("folder-hidden"), "Inactive starts collapsed");
  assert.equal(all(".device-stale-text").length, 1, "one note for the section");
  assert.match(inactive.querySelector(".device-stale-text")!.textContent, /No need to flash it again/);
  buttonTitled("Set up a fixture's Wi-Fi again over Bluetooth", inactive);
  assert.equal(row("Porch").querySelector(".device-stale"), null, "no note on the row itself");
  assert.equal(lan.liveTo("10.0.0.41") + lan.liveTo("10.0.0.42"), 0, "probe sockets are closed again");
});

test("a lamp whose update was interrupted stays in view, with the way back [rr:PR-13]", async () => {
  const id = known("10.0.0.146", "58:E6:C5:00:01:46", "Hallway"); // off the LAN
  deviceStore.setUnfinishedUpdate(id, { version: "9.9.9", ssid: "Old network", at: Date.now() });
  openDeviceSheet();
  const polled = deviceProber.probeAllNow();
  await advance(10_500);
  await polled;

  assert.equal(row("Hallway").closest(".device-inactive"), null, "not folded away under Inactive");
  assert.deepEqual(rowState("Hallway"), { dot: "offline", meta: "Update not finished" });
  button("How to bring it back", openSummary("Hallway"));
});

test("the way back is there while the app still tries the lamp's old address [rr:PR-13]", async () => {
  const id = known("10.0.0.149", "AA:BB:CC:00:01:49", "Landing"); // off the LAN
  known("10.0.0.150", "AA:BB:CC:00:01:50", "Cellar"); // off the LAN too, but no update
  deviceStore.setUnfinishedUpdate(id, { version: "9.9.9", ssid: "Old network", at: Date.now() });
  appState.connect("wss://10.0.0.149/ws", "Landing"); // as after reopening the app
  await settle();
  assert.notEqual(appState.status.state, "connected");
  openDeviceSheet();
  const landing = openSummary("Landing");
  button("How to bring it back", landing);
  button("Cancel connection", landing); // it keeps trying
  assert.match(landing.textContent, /update to 9\.9\.9 didn't finish/);

  // It answers from its updater: the page moves on by itself.
  const player = lan.add("10.0.0.149", { mac: "AA:BB:CC:00:01:49", deviceName: "Landing" });
  const welcome = player.welcome.bind(player);
  player.welcome = () => ({ ...welcome(), ota: { mode: "MODE_LOADER" } }) as unknown as ReturnType<typeof welcome>;
  await advance(60_000);
  button("Finish the update", landing);
  assert.doesNotMatch(landing.textContent, /How to bring it back/);

  // Without an unfinished update nothing changes.
  appState.connect("wss://10.0.0.150/ws", "Cellar");
  await settle();
  const cellar = openSummary("Cellar");
  button("Cancel connection", cellar);
  assert.doesNotMatch(cellar.textContent, /How to bring it back/);
});

test("a lamp that said it would update its Wi-Fi chip isn't called unreachable while it's away [rr:PR-13]", async () => {
  known("10.0.0.147", "AA:BB:CC:00:01:47", "Stairs");
  known("10.0.0.148", "AA:BB:CC:00:01:48", "Shelf");
  const stairs = lan.add("10.0.0.147", { mac: "AA:BB:CC:00:01:47", deviceName: "Stairs" });
  const shelf = lan.add("10.0.0.148", { mac: "AA:BB:CC:00:01:48", deviceName: "Shelf" }); // older firmware: no flag
  stairs.features = ["ota", "fe:e360d973", "fe_update"];
  openDeviceSheet();
  const poll = async (): Promise<void> => {
    const polled = deviceProber.probeAllNow();
    await advance(10_500);
    await polled;
  };
  await poll();
  assert.equal(rowState("Stairs").meta, "on this network", "the flag alone changes nothing");

  stairs.mode = shelf.mode = "silent";
  await poll();
  assert.deepEqual(rowState("Stairs"), { dot: "connecting", meta: "Updating its Wi-Fi chip, back in a minute or two" });
  assert.equal(row("Stairs").closest(".device-inactive"), null, "stays in view");
  assert.deepEqual(rowState("Shelf"), { dot: "offline", meta: "Can't reach it" });

  stairs.mode = "answer";
  stairs.features = ["ota", "fe:8f1ef52f"];
  await poll();
  assert.equal(rowState("Stairs").meta, "on this network");
  stairs.mode = "silent";
  await poll();
  assert.equal(rowState("Stairs").meta, "Can't reach it", "updated: away for another reason");
});

test("a connected lamp waiting in its updater offers to finish the update [rr:PR-13]", async () => {
  const player = lan.add("10.0.0.148", { mac: "58:E6:C5:00:01:48", deviceName: "Stairs" });
  const welcome = player.welcome.bind(player);
  player.welcome = () => ({ ...welcome(), ota: { mode: "MODE_LOADER" } }) as unknown as ReturnType<typeof welcome>;
  appState.connect("wss://10.0.0.148/ws");
  await settle();
  openDeviceSheet();

  const summary = openSummary("Stairs");
  button("Finish the update", summary);
  assert.doesNotMatch(summary.textContent, /Choose an effect/);
});

test("Connect on a discovered device opens the LAN connection to its address [rr:PR-13]", async () => {
  const id = known("10.0.0.45", "58:E6:C5:00:00:45", "Studio");
  lan.add("10.0.0.45", { mac: "58:E6:C5:00:00:45", deviceName: "Studio" });
  openDeviceSheet();
  await deviceProber.probeAllNow();

  const summary = openSummary("Studio");
  const connect = button("Connect", summary);
  assert.ok(connect.classList.contains("k-btn--quiet"));
  connect.click();
  await settle();

  assert.equal(appState.status.state, "connected");
  assert.equal(appState.client?.url, "wss://10.0.0.45/ws");
  assert.equal(deviceStore.activeId(), id);
  button("Disconnect", summary); // the same sheet now offers to disconnect
});

test("the connected fixture's sheet opens device details and offers a shortcut to Effects (D-219)", async () => {
  lan.add("10.0.0.47", { mac: "58:E6:C5:00:00:47", deviceName: "Den" });
  appState.connect("wss://10.0.0.47/ws");
  await settle();
  location.hash = "";
  openDeviceSheet();

  const summary = openSummary("Den");
  const details = button("Open device details", summary.closest(".k-sheet")!.querySelector(".k-sheet-footer"));
  assert.ok(!details.classList.contains("k-btn--quiet"));
  details.click();
  const detail = all(".device-detail").at(-1)!;
  button("Hardware", detail);
  buttonTitled("Close", detail.closest(".k-sheet")).click();
  await advance(400);
  const next = button("Choose an effect", summary);
  assert.ok(next.classList.contains("k-btn--quiet"));
  assert.ok(button("Disconnect", summary).classList.contains("k-btn--quiet"));
  next.click();
  assert.equal(location.hash, "#/effects");
  await advance(400); // the sheet's close transition
  assert.equal(all(".k-sheet").length, 0, "the sheet closed");
});

test("refreshing the device list restores focus to the same saved fixture", () => {
  const id = known("10.0.0.47", "58:E6:C5:00:00:47", "Den");
  openDeviceSheet();
  const original = row("Den");
  original.focus();

  deviceStore.rename(id, "Reading room");

  const refreshed = row("Reading room");
  assert.notEqual(refreshed, original);
  assert.equal(dom.document.activeElement, refreshed);
});

test("before a known device was looked for, its row says so instead of Can't reach it (D-219)", () => {
  known("10.0.0.48", "58:E6:C5:00:00:48", "Loft");
  openDeviceSheet(); // the look starts now; nothing has answered or timed out yet
  assert.deepEqual(rowState("Loft"), { dot: "offline", meta: "Looking for it…" });
  assert.equal(row("Loft").querySelector(".device-stale"), null);
});

test("Set up Wi-Fi again on an unreachable device opens the Bluetooth set-up sheet (D-219) [rr:PR-13]", async () => {
  known("10.0.0.49", "58:E6:C5:00:00:49", "Cellar"); // moved to another Wi-Fi
  openDeviceSheet();
  await advance(10_500);
  await settle();

  buttonTitled("Set up a fixture's Wi-Fi again over Bluetooth", all(".device-inactive")[0]!).click();
  await settle();
  assert.ok(
    all(".k-sheet-head h2").some((h) => h.textContent === "Set up a new fixture"),
    "straight into Bluetooth → Wi-Fi set-up, where the new network is chosen",
  );
});

test("a known device that comes online later is discovered in the background [rr:PR-13]", async () => {
  dom.document.hidden = false;
  known("10.0.0.43", "58:E6:C5:00:00:43", "Shed");

  openDeviceSheet(); // asks the background prober for a prompt look
  await advance(11_000, 500);
  assert.equal(rowState("Shed").dot, "offline", "not on the LAN yet");

  lan.add("10.0.0.43", { mac: "58:E6:C5:00:00:43", deviceName: "Shed" }); // powered on
  await advance(130_000, 500);

  assert.deepEqual(rowState("Shed"), { dot: "reachable", meta: "on this network" });
});

test("a device the app disconnects from is re-probed at once and shown still on the network [rr:PR-13]", async () => {
  lan.add("10.0.0.44", { mac: "58:E6:C5:00:00:44", deviceName: "Hall" });
  appState.connect("wss://10.0.0.44/ws");
  await settle();
  const id = deviceStore.activeId()!;
  openDeviceSheet();

  const detail = openSummary("Hall");
  button("Disconnect", detail).click();
  await settle();

  assert.equal(deviceProber.isReachable(id), true);
  assert.deepEqual(rowState("Hall"), { dot: "reachable", meta: "on this network" });
  button("Connect", detail);
  assert.equal(lan.liveTo("10.0.0.44"), 0, "the probe closed its socket");
});

test("Find over Bluetooth on a Bluetooth-only device opens the Improv chooser [rr:PR-13]", async () => {
  deviceStore.upsert("ble:attic-1", "Attic"); // only ever reached over Bluetooth
  const bt = installBluetooth(() => {
    throw new DOMException("User cancelled the requestDevice() chooser.", "NotFoundError");
  });
  try {
    openDeviceSheet();
    button("Find over Bluetooth", openSummary("Attic")).click();
    await settle();

    assert.deepEqual(bt.requests, [{ filters: [{ services: [IMPROV_SERVICE] }] }]);
    assert.deepEqual(toasts(), [], "dismissing the chooser is not reported as an error");
  } finally {
    bt.restore();
  }
});

test("fixtures heard on the network appear by themselves, and Connect opens them (D-72) [rr:PR-13]", async () => {
  lan.add("10.0.0.60", { mac: "58:E6:C5:00:00:60", deviceName: "Porch Arch" });
  openDeviceSheet();
  assert.equal(all(".device-row").length, 0, "nothing known, nothing heard yet");

  discovery.report(heard("Porch Arch", "10.0.0.60", "58:E6:C5:00:00:60")); // an mDNS advert arrives
  assert.deepEqual(rowState("Porch Arch"), { dot: "reachable", meta: "on this network · 10.0.0.60" });
  assert.ok(all(".device-add-label").some((l) => l.textContent === "On this network"), "under its own heading");

  buttonTitled("Connect to Porch Arch").click();
  await settle();
  assert.equal(appState.status.state, "connected");
  assert.equal(appState.client?.url, "wss://10.0.0.60/ws");
  assert.equal(deviceStore.list().length, 1, "now a known device");
  assert.equal(all(".device-row").length, 1, "listed once: the heard fixture folded into the known one");
  button("Disconnect", openSummary("Porch Arch"));
});

test("a known device heard at a new address is shown there and connects there (D-72) [rr:PR-13]", async () => {
  known("10.0.0.41", "58:E6:C5:00:00:41", "Kitchen");
  lan.add("10.0.0.99", { mac: "58:E6:C5:00:00:41", deviceName: "Kitchen" }); // DHCP moved it
  openDeviceSheet();
  discovery.report(heard("Kitchen", "10.0.0.99", "58:E6:C5:00:00:41"));

  assert.deepEqual(rowState("Kitchen"), { dot: "reachable", meta: "on this network" });
  assert.equal(all(".device-row").length, 1, "matched by MAC, not listed as new");
  const detail = openSummary("Kitchen");
  button("Connect", detail).click();
  await settle();
  assert.equal(appState.client?.url, "wss://10.0.0.99/ws");
  button("Disconnect", detail);
});

test("the Connection sheet shows live status and labelled setup shortcuts (D-72)", async () => {
  lan.add("10.0.0.41", { mac: "58:E6:C5:00:00:41", deviceName: "Kitchen" });
  known("10.0.0.41", "58:E6:C5:00:00:41", "Kitchen");
  openConnectionSheet();
  assert.equal(all(".k-sheet-head h2")[0]!.textContent, "Connection");
  assert.equal(all(".k-sheet-subtitle")[0]!.textContent, "Offline");
  assert.equal(all(".device-row").length, 0);
  const actions = all(".connect-actions .k-btn").map((b) => b.textContent.trim());
  assert.deepEqual(actions, ["Connect a fixture", "Flash a new device"]);
  appState.connect("wss://10.0.0.41/ws");
  await settle();
  assert.equal(all(".k-sheet-head h2")[0]!.textContent, "Kitchen");
  assert.match(all(".k-sheet-subtitle")[0]!.textContent, /^Connected/);
  button("Open device details").click();
  const detail = all(".device-detail")[0]!;
  assert.equal(detail.closest(".k-sheet")!.querySelector("h2")!.textContent, "Kitchen");
  buttonTitled("Close", detail.closest(".k-sheet")).click();
  await advance(400);
  buttonTitled("Connect a fixture").click();
  await advance(400);
  assert.deepEqual(all(".k-sheet-head h2").map((h) => h.textContent), ["Connect a fixture"]);
});

test("mesh members are grouped under their gateway: the connected one, else one on the network", () => {
  const a = known("10.0.0.71", "58:E6:C5:00:00:71", "Silvia");
  const b = known("10.0.0.72", "58:E6:C5:00:00:72", "Pixie");
  const c = known("10.0.0.73", "58:E6:C5:00:00:73", "Calvin");
  const lone = known("10.0.0.74", "58:E6:C5:00:00:74", "Shed");
  const mesh = (meshId: number, createdAt: string, ids: string[]): MeshRecord =>
    ({
      meshId,
      name: `m${meshId}`,
      createdAt,
      role: "admin",
      delegates: [],
      adminPublic: new Uint8Array(65),
      keyEpoch: 1,
      revVersion: 0,
      members: ids.map((deviceId, i) => ({ deviceId, label: "", node: i + 1, keyHash: "" })),
      revoked: [],
    }) as MeshRecord;
  const devs = deviceStore.list();
  const newer = mesh(2, "2026-11-23T13:56:00Z", [a, b]);
  const older = mesh(1, "2026-11-23T11:00:00Z", [a, c]); // Silvia left it: the newest mesh wins
  const solo = mesh(3, "2026-11-01T00:00:00Z", [lone]);

  const g = meshGroups(devs, [older, newer, solo], b, () => false);
  assert.equal(g.length, 1, "a device is in one group; a one-device mesh is no group");
  assert.equal(g[0]!.mesh.meshId, 2);
  assert.equal(g[0]!.gateway.id, b, "the connected member is the gateway");
  assert.deepEqual(g[0]!.members.map((d) => d.id), [a]);

  const h = meshGroups(devs, [newer], null, (id) => id === b);
  assert.equal(h[0]!.gateway.id, b, "else a member heard on the network");
});
