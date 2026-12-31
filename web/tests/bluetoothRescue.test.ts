/** Finishing an interrupted update over Bluetooth (ui/screens/bluetoothRescue.ts), against a
 * simulated lamp in its updater behind a stand-in Web Bluetooth. */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_800_000_000_000 });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import type { FirmwareEntry } from "../src/flash/manifest";
import { rescueEntries, rescueErrorText, takesNewWifi } from "../src/net/bleRescue";
import { MANIFEST_LEN, OtaError } from "../src/net/otaUpdate";
import { deviceStore } from "../src/store/deviceStore";
import { appState } from "../src/ui/app/state";
import { openAddDevice } from "../src/ui/screens/addDevice";
import { finishOverBluetooth, rescueSource } from "../src/ui/screens/bluetoothRescue";
import {
  FakePlayer,
  FakePlayerGatt,
  advance,
  button,
  buttonTitled,
  clearOverlays,
  installBluetooth,
  settle,
  type BluetoothStub,
  type PlayerIdentity,
} from "./deviceFakes";

const MAC = "AA:BB:CC:00:11:22";
const URL_ = "wss://192.0.2.7/ws";
const IMAGE = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 7) & 0xff);

function pkg(version: number): Uint8Array {
  const out = new Uint8Array(MANIFEST_LEN + IMAGE.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, version, true);
  dv.setUint32(4, IMAGE.length, true);
  out.set(IMAGE, MANIFEST_LEN);
  return out;
}

/** A lamp in its updater; after ota_finish or ota_reboot it runs its firmware. */
class LoaderPlayer extends FakePlayer {
  loader = true;
  got: number[] = [];
  /** Called with the offset before each chunk is taken; false: the link is gone. */
  onChunk: (offset: number) => boolean = () => true;
  maxFrame = 0;

  constructor(
    id: PlayerIdentity,
    public reason: string,
    public refuse = "",
  ) {
    super(id);
  }

  override welcome(): ServerMessage {
    const w = super.welcome() as unknown as Record<string, unknown>;
    w["features"] = ["ota"];
    if (this.loader) w["ota"] = { mode: "MODE_LOADER", loaderReason: this.reason };
    return w as unknown as ServerMessage;
  }

  private status(state: string, error = ""): ServerMessage {
    return {
      type: "ota_status",
      mode: this.loader ? "MODE_LOADER" : "MODE_APP",
      state,
      error,
      offset: this.got.length,
      maxChunk: 1024,
      appVersion: this.loader ? 0 : 1_020_000,
      lastResult: this.loader ? "" : "ok",
    } as unknown as ServerMessage;
  }

  override handle(msg: { type: string } & Record<string, unknown>, reply: (m: ServerMessage) => void): void {
    switch (msg.type) {
      case "ota_begin":
        this.received.push(msg);
        return reply(this.refuse ? this.status("STATE_FAILED", this.refuse) : this.status("STATE_RECEIVING"));
      case "ota_chunk": {
        this.received.push(msg);
        const at = Number(msg["offset"] ?? 0);
        if (!this.onChunk(at)) return;
        const data = msg["data"] as Uint8Array | string;
        const bytes = typeof data === "string" ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data;
        this.maxFrame = Math.max(this.maxFrame, bytes.length);
        assert.equal(at, this.got.length, "chunks arrive in order");
        this.got.push(...bytes);
        return reply(this.status("STATE_RECEIVING"));
      }
      case "ota_finish":
        this.received.push(msg);
        reply(this.status("STATE_INSTALLED"));
        this.loader = false;
        return;
      case "ota_reboot":
        this.received.push(msg);
        reply(this.status("STATE_REBOOTING"));
        this.loader = false;
        return;
      case "get_ota_status":
        this.received.push(msg);
        return reply(this.status("STATE_IDLE"));
      default:
        super.handle(msg, reply);
    }
  }
}

let bt: BluetoothStub | null = null;
const load = rescueSource.load;
let asked: string[] = [];

beforeEach(() => {
  dom.document.hidden = true;
  localStorage.clear();
  asked = [];
  rescueSource.load = async (wanted) => {
    asked.push(wanted);
    return { version: "1.20.0", pkg: pkg(1_020_000) };
  };
  deviceStore.upsert(URL_, "Hallway");
  deviceStore.applyWelcome(lampId(), { mac: MAC, deviceName: "Hallway" });
  deviceStore.setUnfinishedUpdate(lampId(), { version: "1.20.0", ssid: "OldNet", at: 1 });
});

afterEach(async () => {
  clearOverlays();
  appState.disconnect();
  await settle();
  bt?.restore();
  bt = null;
  rescueSource.load = load;
  localStorage.clear();
});

const lampId = (): string => deviceStore.list()[0]!.id;
const page = (): string => document.body.textContent ?? "";

function lamp(reason: string, opts: { mac?: string; name?: string; refuse?: string } = {}): { gatt: FakePlayerGatt; player: LoaderPlayer } {
  const id = { mac: opts.mac ?? MAC, deviceName: opts.name ?? "Hallway", fwVersion: "1.20.0" };
  const gatt = new FakePlayerGatt(id, { id: "bt-1" });
  const player = new LoaderPlayer(id, reason, opts.refuse);
  (gatt as unknown as { player: FakePlayer }).player = player;
  return { gatt, player };
}

async function open(gatt: FakePlayerGatt): Promise<void> {
  bt = installBluetooth(() => gatt);
  finishOverBluetooth(lampId());
  assert.equal(bt.requests.length, 1, "the list is asked for within the tap");
  await advance(1000);
}

test("an interrupted update finishes over Bluetooth", async () => {
  const { gatt, player } = lamp("incomplete");
  await open(gatt);
  assert.match(page(), /stopped halfway/);
  button("Finish the update").click();
  await advance(20_000);
  assert.match(page(), /Updated to 1\.20\.0/);
  assert.deepEqual(Uint8Array.from(player.got), IMAGE);
  assert.ok(player.maxFrame <= 1024);
  assert.deepEqual(asked, ["1.20.0"], "the version that was under way");
  assert.equal(deviceStore.get(lampId())?.unfinishedUpdate, undefined, "nothing left to finish");
  assert.equal(appState.client, null, "the app itself stayed out of it");
});

test("after a dropped connection it goes on where it stopped, and says so", async () => {
  const { gatt, player } = lamp("incomplete");
  let cut = false;
  player.onChunk = (at) => {
    if (cut || at < 8000) return true;
    cut = true;
    gatt.failConnects = 2;
    queueMicrotask(() => gatt.dropLink());
    return false;
  };
  await open(gatt);
  button("Finish the update").click();
  let sawLost = false;
  let sawResumed = false;
  for (let i = 0; i < 600 && !/Updated to/.test(page()); i++) {
    await advance(50);
    sawLost ||= /connects again by itself/.test(page());
    sawResumed ||= /went on where it had stopped/.test(page());
  }
  assert.ok(cut);
  assert.ok(sawLost, "says that the connection is gone");
  assert.ok(sawResumed || /although the connection dropped/.test(page()));
  assert.deepEqual(Uint8Array.from(player.got), IMAGE);
  assert.equal(player.count("ota_begin"), 2, "asked where to go on");
});

test("another lamp picked by mistake is left alone", async () => {
  const { gatt, player } = lamp("incomplete", { mac: "AA:BB:CC:00:11:33", name: "Kitchen" });
  await open(gatt);
  assert.match(page(), /That's another lamp/);
  assert.match(page(), /Kitchen/);
  assert.equal(player.count("ota_begin"), 0);
  assert.ok(deviceStore.get(lampId())?.unfinishedUpdate, "Hallway still has its update to finish");
});

test("a lamp with whole firmware can start it, and isn't offered new Wi-Fi", async () => {
  const { gatt, player } = lamp("update");
  await open(gatt);
  assert.doesNotMatch(page(), /another Wi-Fi/);
  button("Start without updating").click();
  await advance(45_000);
  assert.equal(player.count("ota_reboot"), 1);
  assert.equal(player.count("ota_begin"), 0);
  assert.match(page(), /Hallway is running/);
  assert.equal(deviceStore.get(lampId())?.unfinishedUpdate, undefined);
});

test("a lamp that already runs has nothing to finish", async () => {
  const { gatt, player } = lamp("");
  player.loader = false;
  await open(gatt);
  assert.match(page(), /Hallway is running/);
  assert.equal(deviceStore.get(lampId())?.unfinishedUpdate, undefined);
});

test("a refused package says what to do, and the way back stays", async () => {
  const { gatt } = lamp("incomplete", { refuse: "downgrade" });
  await open(gatt);
  button("Finish the update").click();
  await advance(2000);
  assert.match(page(), /doesn't go back to an older one/);
  assert.ok(deviceStore.get(lampId())?.unfinishedUpdate);
  button("Try again").click();
  await advance(100);
  button("Finish the update");
});

test("closing the page stops the transfer and frees the lamp", async () => {
  const { gatt, player } = lamp("incomplete");
  await open(gatt);
  let chunks = 0;
  player.onChunk = () => {
    if (++chunks === 5) buttonTitled("Close").click();
    return true;
  };
  button("Finish the update").click();
  await advance(60_000);
  assert.ok(player.got.length < IMAGE.length, "stopped on the way");
  assert.ok(chunks <= 6);
  assert.ok(gatt.disconnects >= 1, "the lamp is free for others");
  assert.equal(gatt.connects, 1, "and stays free");
  assert.ok(deviceStore.get(lampId())?.unfinishedUpdate, "still to be finished");
});

test("which firmware is sent", () => {
  const e = (id: string, version: string): FirmwareEntry => ({ id, version, label: id, chip: "esp32c6" }) as FirmwareEntry;
  const all = [e("c", "1.21.0"), e("b", "1.20.0"), e("a", "1.19.5")];
  const ids = (wanted: string, stored: string[]): string[] => rescueEntries(all, wanted, new Set(stored)).map((x) => x.id);
  assert.deepEqual(ids("1.20.0", []), ["b", "c"]);
  assert.deepEqual(ids("", []), ["c"]);
  assert.deepEqual(ids("1.18.0", []), ["c"], "no longer offered: the newest");
  assert.deepEqual(ids("1.20.0", ["a", "c"]), ["b", "c"], "nothing older than what was under way");
  assert.deepEqual(ids("", ["a"]), ["c", "a"]);
});

test("texts for the person at the lamp never send them to its Wi-Fi", () => {
  for (const code of ["resume_timeout", "reboot_timeout", "timeout", "rolled_back", "back_in_updater", "no_app"]) {
    assert.doesNotMatch(rescueErrorText(new OtaError(code)), /Wi-Fi/, code);
  }
  assert.ok(!takesNewWifi("update") && !takesNewWifi("requested"));
  assert.ok(takesNewWifi("incomplete") && takesNewWifi("crash_loop"));
});

test("the Wi-Fi dialog offers no blinking while the lamp is in its updater: it can't there", () => {
  const blinks = (): boolean =>
    dom.document.body.querySelectorAll("button").some((b: { textContent: string | null }) => (b.textContent ?? "").includes("Blink"));
  openAddDevice("ble", undefined, { known: true, move: true, inUpdater: true });
  assert.ok(!blinks());
  clearOverlays();
  openAddDevice("ble", undefined, { known: true, move: true });
  assert.ok(blinks());
  clearOverlays();
});
