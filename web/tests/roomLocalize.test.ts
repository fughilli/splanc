/**
 * Room localization's fixture list and its route to them (src/ui/screens/roomLocalize.ts,
 * #2697): the saved fixtures and the bridge's, each once; through the bridge only when every
 * picked one is on it, otherwise one connection after the other. The lamps and the bridge are
 * scripted, everything between them and the screen is the app's own code.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { saveCreds } from "../src/net/bridgeHub";
import { deviceProber } from "../src/net/deviceProber";
import { decodeClient, encodeMappingBundle, encodeServer, type MappingBundle } from "../src/net/proto";
import type { LivePlayer } from "../src/net/liveProtocol";
import { deviceStore } from "../src/store/deviceStore";
import type { Router, Screen } from "../src/ui/app/router";
import { appState } from "../src/ui/app/state";
import { RoomLocalizeScreen } from "../src/ui/screens/roomLocalize";
import { advance, all, button, clearOverlays, CODE_PARAMS, FakeLan, type FakePlayer, settle } from "./deviceFakes";
import { asFake, type FakeDomHandle, type FakeElement, fire, installFakeDom, textOf } from "./fakeDom";

const MAC = (n: number): string => `58:E6:C5:00:00:0${n}`;
const HOST = (n: number): string => `192.168.1.2${n}`;
const URL_ = (n: number): string => `wss://${HOST(n)}/ws`;

/** The paired bridge behind the relay. */
class FakeBridge {
  answers = true;
  frames = true;
  players: LivePlayer[] = [];
  queries: { op: string; action: string; to?: unknown }[] = [];
  /** Lamps reached through it, by id. */
  lamps = new Map<string, FakePlayer>();
}

let dom: FakeDomHandle;
let lan: FakeLan;
let bridge: FakeBridge;
let restore: () => void;
let screen: Screen | null = null;

class BridgeWs {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: ((ev: { code?: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  private readonly to = new Map<number, string>();
  constructor() {
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      if (!bridge.answers) {
        this.readyState = 3;
        this.onerror?.();
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = 1;
      this.onopen?.();
    });
  }
  private tell(m: unknown): void {
    queueMicrotask(() => this.readyState === 1 && this.onmessage?.({ data: JSON.stringify(m) }));
  }
  send(d: string): void {
    if (d === "ping") return;
    const m = JSON.parse(d) as Record<string, unknown>;
    if (m["t"] === "hello") {
      this.tell({ t: "welcome", v: 1, bridge: { id: "b", version: "1.20.0" }, via: "relay", lan: null, players: bridge.players, rooms: {}, tick_ms: 33, ...(bridge.frames ? { frames: 1 } : {}) });
    } else if (m["t"] === "open") this.to.set(m["ch"] as number, String(m["to"]));
    else if (m["t"] === "f") {
      for (const f of m["f"] as { c: number; d: string }[]) {
        const lamp = bridge.lamps.get(this.to.get(f.c) ?? "");
        const msg = decodeClient(Uint8Array.from(atob(f.d), (c) => c.charCodeAt(0))) as unknown as Parameters<FakePlayer["handle"]>[0];
        lamp?.handle(msg, (r) => this.tell({ t: "f", f: [{ c: f.c, d: btoa(String.fromCharCode(...encodeServer(r))) }] }));
      }
    } else if (m["t"] === "q") {
      bridge.queries.push({ op: String(m["op"]), action: String(m["action"]), to: m["to"] });
      const ids = (m["to"] as string[] | undefined) ?? (m["members"] as { to: string }[] | undefined)?.map((x) => x.to) ?? [];
      this.tell({
        t: "r",
        id: m["id"],
        ok: true,
        data: { hub_epoch_ms: 0, hub_now_ms: 0 },
        results: ids.map((id) => {
          const p = bridge.players.find((x) => x.id === id)!;
          return { player: { id, name: p.name }, ok: true, result: { name: p.name, features: FEATURES, led_count: 3, map: MAP.map, code_params: CODE_PARAMS } };
        }),
      });
    }
  }
  close(): void {
    this.readyState = 3;
  }
}

const FEATURES = ["stored_map", "group_capture", "fixture_pose"];
const MAP = {
  map: {
    mapId: "m1",
    createdAt: "2027-01-01T00:00:00Z",
    units: "meters",
    frame: "gravity_leveled",
    ledCount: 3,
    leds: [0, 1, 2].map((i) => ({ id: i, xyz: [i * 0.1, 0, 0], confidence: 1, nViews: 5, rmsReprojPx: 0.3, parallaxDeg: 20 })),
    unmapped: [],
    stats: { rmsReprojPxGlobal: 0.3, medianParallaxDeg: 20 },
  },
  topology: { mapId: "m1", branchPoints: [], segments: [], associations: [] },
} as unknown as MappingBundle;

/** A mapped lamp, number `n`, that serves one connection at a time. */
function lamp(n: number, name: string): FakePlayer {
  const p = lan.add(HOST(n), { mac: MAC(n), deviceName: name });
  p.features = FEATURES;
  p.storedMap = encodeMappingBundle(MAP);
  const handle = p.handle.bind(p);
  p.handle = (msg, reply) => {
    handle(msg, reply);
    if (msg.type === "stop_mapping") reply({ type: "mapping_stopped" } as never);
  };
  return p;
}

/** Saved in this app, its certificate trusted. */
function saved(n: number, name: string): void {
  const d = deviceStore.upsert(URL_(n), name);
  deviceStore.applyWelcome(d.id, { mac: MAC(n), deviceName: name } as never);
  const list = JSON.parse(localStorage.getItem("ledmapper.devices")!) as { id: string; wssOkAt?: string; lastSeen: string }[];
  // Fixed times: nothing hangs on the clock.
  for (const x of list) if (x.id === d.id) x.wssOkAt = x.lastSeen = `2027-01-01T00:00:0${9 - n}.000Z`;
  localStorage.setItem("ledmapper.devices", JSON.stringify(list));
}

const atBridge = (n: number, name: string, over: Partial<LivePlayer> = {}): LivePlayer => ({
  id: MAC(n), name, host: HOST(n), connected: true, reach: "connected", features: [], lock: null, effect: null, ...over,
});

const pair = (): void => saveCreds({ relay: "https://relay.test", token: `t${Math.random()}`, clientId: "client-0001", name: "Phone" });

async function open(): Promise<FakeElement> {
  screen = RoomLocalizeScreen({ navigate: () => undefined } as unknown as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  await settle(8);
  return asFake(screen.el);
}

const rows = (): string[] => all(".room-pick-row").map((r) => textOf(r));
const row = (name: string): FakeElement => {
  const r = all(".room-pick-row").find((x) => textOf(x).includes(name));
  assert.ok(r, `${name} is listed: ${JSON.stringify(rows())}`);
  return r;
};
const box = (name: string): FakeElement => row(name).querySelector("input") as unknown as FakeElement;
function pick(name: string, on: boolean): void {
  const b = box(name) as unknown as { checked: boolean };
  if (b.checked === on) return;
  b.checked = on;
  fire(box(name), "change");
}
const text = (): string => textOf(asFake(screen!.el));

beforeEach(() => {
  dom = installFakeDom();
  localStorage.clear();
  lan = new FakeLan();
  bridge = new FakeBridge();
  const undo = lan.install();
  const Lan = globalThis.WebSocket;
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    writable: true,
    value: function (url: string) {
      return String(url).includes("relay.test") ? new BridgeWs() : new Lan(url);
    },
  });
  restore = undo;
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
});

afterEach(async () => {
  screen?.onUnmount?.();
  screen = null;
  await advance(30_000, 1000);
  saveCreds(null);
  appState.disconnect();
  clearOverlays();
  mock.timers.reset();
  restore();
  dom.uninstall();
});

test("a saved bridge that answers and two fixtures that aren't on it: both are offered and captured directly", async () => {
  const a = lamp(1, "Rock");
  const b = lamp(2, "Tree");
  saved(1, "Rock");
  saved(2, "Tree");
  bridge.players = [atBridge(3, "Hall")];
  pair();
  await open();
  assert.equal(rows().length, 3);
  assert.match(textOf(row("Rock")), /Direct/);
  assert.match(textOf(row("Hall")), /bridge/);
  pick("Hall", false);
  button("Read maps & continue", screen!.el).click();
  await advance(500);
  assert.match(text(), /Rock.*3 LEDs mapped/s);
  assert.match(text(), /Tree.*3 LEDs mapped/s);
  assert.deepEqual(bridge.queries, [], "nothing goes to the bridge");

  button("Start capture", screen!.el).click();
  await advance(500);
  const starts = [a, b].map((p) => p.received.find((m) => m.type === "start_mapping")?.["options"] as Record<string, number> | undefined);
  assert.deepEqual(starts.map((s) => [s?.["ledCount"], s?.["codeSpace"]]), [[3, 6], [3, 6]]);
  assert.deepEqual(starts.map((s) => s?.["codeOffset"]), [0, 3], "each flashes its own part of one shared code");
  assert.equal(lan.peakLive, 1, "one connection at a time");
  assert.equal(lan.liveTo(HOST(1)) + lan.liveTo(HOST(2)), 0, "and none while the phone films");
  // No camera in this test: the capture ends, and both get the stop.
  await advance(4000);
  assert.deepEqual([a.count("stop_mapping"), b.count("stop_mapping")], [1, 1]);
});

test("every picked fixture is on the bridge: one query to the bridge, no connection from the phone", async () => {
  lamp(1, "Rock");
  lamp(2, "Tree");
  saved(1, "Rock");
  bridge.players = [atBridge(1, "Rock"), atBridge(2, "Tree")];
  pair();
  await open();
  assert.equal(rows().length, 2, "a fixture known to both is there once");
  button("Read maps & continue", screen!.el).click();
  await advance(300);
  assert.deepEqual(bridge.queries.map((q) => [q.action, q.to]), [["prepare", [MAC(1), MAC(2)]]]);
  assert.match(text(), /Tree.*3 LEDs mapped/s);
  assert.equal(lan.sockets.length, 0);
});

test("mixed: one on the bridge, one not: each in turn, the bridge's through the bridge while it is in use there", async () => {
  const a = lamp(1, "Rock");
  const b = lamp(2, "Tree");
  saved(2, "Tree");
  bridge.players = [atBridge(1, "Rock")];
  bridge.lamps.set(MAC(1), a);
  pair();
  await open();
  assert.match(textOf(row("Rock")), /bridge/);
  assert.match(textOf(row("Tree")), /Direct/);
  button("Read maps & continue", screen!.el).click();
  await advance(500);
  assert.match(text(), /Rock.*3 LEDs mapped/s);
  assert.match(text(), /Tree.*3 LEDs mapped/s);
  button("Start capture", screen!.el).click();
  await advance(500);
  assert.deepEqual([a.count("start_mapping"), b.count("start_mapping")], [1, 1]);
  assert.deepEqual(bridge.queries, []);
  assert.equal(lan.socketsTo(HOST(1)).length, 0, "the bridge's session isn't taken away");
});

test("a bridge that doesn't answer: the saved fixtures, and the screen says why the others are missing", async () => {
  lamp(1, "Rock");
  lamp(2, "Tree");
  saved(1, "Rock");
  saved(2, "Tree");
  bridge.answers = false;
  pair();
  await open();
  await advance(200);
  assert.equal(rows().length, 2);
  assert.match(text(), /bridge doesn't answer/);
  button("Read maps & continue", screen!.el).click();
  await advance(500);
  assert.match(text(), /Tree.*3 LEDs mapped/s);
});

test("the list is there while the bridge is still being reached, and what the user unticked stays so", async () => {
  lamp(1, "Rock");
  saved(1, "Rock");
  saved(2, "Tree");
  bridge.players = [atBridge(3, "Hall")];
  pair();
  screen = RoomLocalizeScreen({ navigate: () => undefined } as unknown as Router);
  document.body.append(screen.el);
  screen.onMount?.();
  assert.equal(rows().length, 2);
  pick("Tree", false);
  await settle(8);
  assert.equal(rows().length, 3);
  assert.equal((box("Tree") as unknown as { checked: boolean }).checked, false);
  // The background check sees Tree, which makes it the one seen last: no row moves.
  const before = rows();
  const list = JSON.parse(localStorage.getItem("ledmapper.devices")!) as { label: string; lastSeen: string }[];
  for (const x of list) if (x.label === "Tree") x.lastSeen = "2027-02-01T00:00:00.000Z";
  localStorage.setItem("ledmapper.devices", JSON.stringify(list));
  deviceProber.noteUnreachable("another");
  pick("Hall", false);
  assert.deepEqual(rows(), before);
});

test("a fixture that can't be reached is named before the capture starts", async () => {
  lamp(1, "Rock");
  lamp(2, "Tree").mode = "silent";
  saved(1, "Rock");
  saved(2, "Tree");
  deviceStore.upsert("ble:abc", "Stone");
  await open();
  assert.match(textOf(row("Stone")), /Bluetooth/);
  assert.equal((box("Stone") as unknown as { disabled: boolean }).disabled, true, "no connection to it from here");
  button("Read maps & continue", screen!.el).click();
  await advance(30_000, 500);
  assert.match(text(), /Tree.*Can't reach it: it doesn't answer/s);
  assert.equal(all(".k-btn").some((b) => textOf(b).includes("Start capture")), false);
});

test("a lamp that is busy for a moment is tried again", async () => {
  lamp(1, "Rock");
  lamp(2, "Tree").refuseNext = 2;
  saved(1, "Rock");
  saved(2, "Tree");
  await open();
  button("Read maps & continue", screen!.el).click();
  await advance(8000, 200);
  assert.match(text(), /Tree.*3 LEDs mapped/s);
});

test("a fixture that didn't get the stop is named: it flashes on until its own limit", async () => {
  lamp(1, "Rock");
  const b = lamp(2, "Tree");
  saved(1, "Rock");
  saved(2, "Tree");
  await open();
  button("Read maps & continue", screen!.el).click();
  await advance(500);
  const handle = b.handle;
  b.handle = (m, r) => {
    handle(m, r);
    if (m.type === "start_mapping") b.mode = "refuse";
  };
  button("Start capture", screen!.el).click();
  await advance(40_000, 500);
  assert.match(text(), /Tree didn't get the stop/);
  assert.doesNotMatch(text(), /Rock didn't get the stop/);
});
