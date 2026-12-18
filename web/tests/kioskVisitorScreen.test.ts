/**
 * The visitor screen end to end (ui/screens/kioskVisitor.ts; loop/kiosk spec §3.6) on the
 * REAL client/appState against a simulated kiosk v2 board over the fake GATT link:
 *  - the pass leaves the address bar at once (kept for this tab only);
 *  - "Tap to connect" opens the chooser for the QR's fixture synchronously (gesture);
 *  - hello{pass, gen}, the status, the stored effects and the showing deck's controls;
 *  - now playing shows the loop part; tiles are the kiosk effects (mask);
 *  - a tile loads on the hidden deck and glides there in 1.5 s, the controls follow;
 *  - "Back to the show" is loop_control{resume};
 *  - a rotated pass reads "out of date", no pass reads "scan the QR";
 *  - "Exit" leaves no record of the lamp in the phone's device list.
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import type { ServerMessage } from "@ledmapper/protocol";
import { installFakeDom, asFake } from "./fakeDom";

const dom = installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
after(() => mock.timers.reset());

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}
const replaced: string[] = [];
const g = globalThis as unknown as Record<string, unknown>;
g["sessionStorage"] = memoryStorage();
g["history"] = {
  state: null,
  replaceState(_s: unknown, _t: string, url: string) {
    replaced.push(url);
    location.hash = url.slice(url.indexOf("#"));
  },
};
Object.assign(location, { pathname: "/app/", search: "" });

import { decodeClient } from "../src/net/proto";
import { GUEST_PASS_BYTES, buildKioskLink, b64urlEncode } from "../src/net/kioskLink";
import { appState } from "../src/ui/app/state";
import { deviceStore } from "../src/store/deviceStore";
import { resetConnectAttempt } from "../src/net/kioskSession";
import { KioskVisitorScreen } from "../src/ui/screens/kioskVisitor";
import type { Router, Screen } from "../src/ui/app/router";
import { FakeLan, FakePlayerGatt, advance, button, clearOverlays, installBluetooth, settle, toasts, type BluetoothStub } from "./deviceFakes";

const PASS = Uint8Array.from({ length: GUEST_PASS_BYTES }, (_, i) => (i * 13 + 3) & 0xff);
const MANIFEST = new TextEncoder().encode(
  JSON.stringify([{ name: "speed", slot: 0, width: 1, ui: { kind: "slider", min: 0, max: 2, step: 0 }, default: [0.5] }]),
);

let lan: FakeLan;
let restoreWs: () => void = () => undefined;
let bt: BluetoothStub | null = null;
let screen: Screen | null = null;
const navigated: string[] = [];
const router = { navigate: (p: string) => navigated.push(p) } as unknown as Router;

beforeEach(() => {
  dom.document.hidden = true; // park the background liveness prober
  localStorage.clear();
  sessionStorage.clear();
  replaced.length = 0;
  navigated.length = 0;
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  screen?.onUnmount?.();
  screen?.el.remove();
  screen = null;
  clearOverlays();
  appState.disconnect();
  resetConnectAttempt();
  await settle();
  bt?.restore();
  bt = null;
  restoreWs();
  localStorage.clear();
});

interface Board {
  dev: FakePlayerGatt;
  state: Record<string, unknown>;
  gen: number;
  /** The inner ops of every mesh_send the lamp got, in order. */
  meshInner: string[];
}

/** A kiosk v2 lamp: guest pass gen 4 required, kiosk effects Aurora + Embers, a loop. */
/** `mesh`: the lamp is a mesh gateway whose kiosk shares visitor plays with its group
 * (D-720): "relay" applies a visitor mesh_send here and answers OK, "refuse" answers
 * NO_MESH and applies nothing (a lamp left alone in its mesh). */
function kioskBoard(opts: { passRequired?: boolean; mesh?: "relay" | "refuse" } = {}): Board {
  const dev = new FakePlayerGatt({ mac: "58:E6:C5:A1:B2:C3", deviceName: "Lobby Lamp" }, { id: "bt-lobby" });
  dev.player.features = ["effects", "decks", "crossfade", "kiosk", "kiosk_pass", "effect_store", "loop"];
  if (opts.mesh) dev.player.features.push("mesh");
  const b: Board = {
    dev,
    gen: 4,
    meshInner: [],
    state: {
      visitorMesh: opts.mesh !== undefined,
      enabled: true,
      idleTimeoutS: 120,
      idleRemainingS: 0,
      attractActive: true,
      guestPassRequired: opts.passRequired ?? true,
      guestPassGen: 4,
      kioskEffectMask: 0b101,
      visitorAi: true,
      loop: { loopId: 2, entryIndex: 2, nEntries: 5, effectId: "aurora", showingDeck: 0, endsInMs: 161_000 },
    },
  };
  let visitor = false;
  const deckFx = ["aurora", "aurora"];
  const status = (): ServerMessage => ({ type: "kiosk_status", ...b.state, visitorOk: visitor }) as unknown as ServerMessage;
  const err = (code: string): ServerMessage => ({ type: "error", code, message: code }) as ServerMessage;
  const loopState = (): ServerMessage =>
    ({ type: "loop_state", loops: [{ id: 2, name: "Evening", nEntries: 5, cycleS: 600 }], now: b.state["loop"] }) as unknown as ServerMessage;
  const base = dev.player.handle.bind(dev.player);
  dev.player.handle = (msg, reply) => {
    const play = (fn: () => void): void => {
      if (b.state["guestPassRequired"] && !visitor) reply(err("kiosk_pass_required"));
      else fn();
    };
    switch (msg.type) {
      case "mesh_send": {
        dev.player.received.push(msg);
        // proto3 JSON: the inner bytes decode as base64.
        const raw = msg["inner"];
        const bytes = typeof raw === "string" ? Uint8Array.from(atob(raw), (ch) => ch.charCodeAt(0)) : (raw as Uint8Array);
        const inner = decodeClient(bytes) as unknown as typeof msg;
        b.meshInner.push(inner.type);
        const opId = msg["opId"];
        if (opts.mesh === "refuse") {
          return reply({ type: "mesh", result: { opId, error: "MESH_SEND_NO_MESH" } } as unknown as ServerMessage);
        }
        // The gateway applies the play here too (its reply is the app's answer), then
        // reports the members' answers.
        dev.player.handle(inner, reply);
        return reply({ type: "mesh", result: { opId, error: 0 } } as unknown as ServerMessage);
      }
      case "kiosk_visitor_hello": {
        dev.player.received.push(msg);
        const p = String(msg["pass"] ?? "").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        if (p !== b64urlEncode(PASS) || (msg["gen"] !== b.gen && msg["gen"] !== 0)) return reply(err("kiosk_bad_pass"));
        visitor = true;
        return reply(status());
      }
      case "get_kiosk_status":
        dev.player.received.push(msg);
        return reply(status());
      case "list_stored_effects":
        dev.player.received.push(msg);
        return reply({
          type: "stored_effect_list",
          effects: [
            { effectId: "aurora", name: "Aurora" },
            { effectId: "secret", name: "Secret" },
            { effectId: "embers", name: "Embers" },
          ],
          capacity: 16,
        } as unknown as ServerMessage);
      case "get_effect_uniforms": {
        dev.player.received.push(msg);
        const deck = Number(msg["deck"] ?? 0);
        return reply({ type: "effect_uniforms", effectId: deckFx[deck], manifest: MANIFEST, current: [{ slot: 0, value: [0.5] }], deck } as unknown as ServerMessage);
      }
      case "get_loops":
        dev.player.received.push(msg);
        return reply(loopState());
      case "load_stored_effect":
        dev.player.received.push(msg);
        return play(() => {
          if (msg["effectId"] === "secret") return reply(err("kiosk_not_allowed"));
          deckFx[Number(msg["deck"] ?? 0)] = String(msg["effectId"]);
          reply({ type: "result_ready", mapId: "" } as ServerMessage);
        });
      case "set_crossfade":
      case "set_brightness":
        dev.player.received.push(msg);
        return play(() => reply(dev.player.welcome()));
      case "loop_control":
        dev.player.received.push(msg);
        return play(() => reply(loopState()));
      default:
        base(msg, reply);
    }
  };
  return b;
}

function open(hashQuery: string): Screen {
  location.hash = `#/kiosk?${hashQuery}`;
  const s = KioskVisitorScreen(router, new URLSearchParams(hashQuery));
  document.body.appendChild(s.el);
  s.onMount?.();
  screen = s;
  return s;
}

const linkQuery = (gen = 4): string => {
  const url = buildKioskLink({ fixture: "Lobby Lamp", mac3: "a1b2c3", pass: PASS, gen, label: "Lobby lights" });
  return url.slice(url.indexOf("?") + 1);
};
const text = (s: Screen): string => asFake(s.el).textContent;
const sent = (b: Board, type: string): Record<string, unknown>[] => b.dev.player.received.filter((m) => m.type === type);

test("a visitor connects with the QR's pass, sees the loop part, picks an effect and goes back to the show", async () => {
  const b = kioskBoard();
  bt = installBluetooth(() => b.dev);
  const s = open(linkQuery());

  // The pass left the address bar at once, and stays in this tab only.
  assert.equal(replaced.length, 1);
  assert.doesNotMatch(replaced[0]!, /[?&]p=/);
  assert.match(replaced[0]!, /#\/kiosk\?v=1&f=Lobby%20Lamp/);
  assert.ok(sessionStorage.getItem("splanc.kiosk.target"));

  button("Tap to connect", s.el).click();
  assert.equal(bt.requests.length, 1, "the chooser opens in the tap (user gesture)");
  assert.deepEqual((bt.requests[0] as { filters: unknown }).filters, [{ name: "Lobby Lamp" }]);
  await advance(3000);

  const hello = sent(b, "kiosk_visitor_hello");
  assert.equal(hello.length, 1);
  assert.equal(hello[0]!["gen"], 4);
  assert.equal(sent(b, "list_stored_effects").length, 1);
  assert.equal(sent(b, "get_effect_uniforms")[0]!["deck"] ?? 0, 0, "the showing deck's controls");
  assert.match(text(s), /Now playing/);
  assert.match(text(s), /Aurora/);
  assert.match(text(s), /Part 3 of 5 of Evening · next in 2:\d\d/);
  const tiles = asFake(s.el).querySelectorAll(".kv-tile").map((t) => t.textContent);
  assert.deepEqual(tiles, ["Aurora", "Embers"], "the kiosk effects only (mask 0b101)");

  // A tile: the hidden deck, then a 1.5 s glide to it, then that deck's controls.
  button("Embers", s.el).click();
  await advance(1000);
  const load = sent(b, "load_stored_effect");
  assert.equal(load.length, 1);
  assert.equal(load[0]!["effectId"], "embers");
  assert.equal(load[0]!["deck"], 1);
  assert.equal(load[0]!["activate"], true);
  const xf = sent(b, "set_crossfade");
  assert.equal(xf.length, 1);
  assert.equal(xf[0]!["position"], 1);
  assert.equal(xf[0]!["durationMs"], 1500);
  assert.equal(sent(b, "get_effect_uniforms").at(-1)!["deck"], 1);
  assert.match(text(s), /Embers/);
  assert.match(text(s), /You're in control · returns to the show 2:00 after you leave/);

  // Back to the show = loop_control{resume}.
  button("Back to the show", s.el).click();
  await advance(500);
  const lc = sent(b, "loop_control");
  assert.equal(lc.length, 1);
  assert.equal(lc[0]!["action"], "LOOP_ACTION_RESUME");

  // Exit: no owner rights, and the lamp is not in this phone's list.
  assert.ok(deviceStore.list().some((d) => d.wssUrl === "ble:bt-lobby"), "connected while visiting");
  button("Exit to the full app", s.el).click();
  await settle();
  assert.deepEqual(navigated, ["/maps"]);
  assert.equal(deviceStore.list().some((d) => d.wssUrl === "ble:bt-lobby"), false, "forgotten on exit");
  assert.equal(sent(b, "kiosk_unlock").length, 0);
});

test("an old QR (rotated pass) reads 'out of date'", async () => {
  const b = kioskBoard();
  b.gen = 5; // the owner made a new code
  bt = installBluetooth(() => b.dev);
  const s = open(linkQuery(4));
  button("Tap to connect", s.el).click();
  await advance(3000);
  assert.match(text(s), /This QR code is out of date; scan the one at the installation/);
  assert.equal(asFake(s.el).querySelectorAll(".kv-tile").length, 0);
});

test("an old Halloween QR without a pass shows the lamp and says to scan the QR", async () => {
  const b = kioskBoard();
  bt = installBluetooth(() => b.dev);
  const s = open("f=Lobby%20Lamp");
  button("Tap to connect", s.el).click();
  await advance(3000);
  assert.equal(sent(b, "kiosk_visitor_hello").length, 0, "no pass to present");
  assert.match(text(s), /Scan the QR code at the installation to play/);
  assert.match(text(s), /Aurora/, "the fixture still shows what's playing");
});

test("a lamp that doesn't need the pass plays without one", async () => {
  const b = kioskBoard({ passRequired: false });
  bt = installBluetooth(() => b.dev);
  const s = open("f=Lobby%20Lamp");
  button("Tap to connect", s.el).click();
  await advance(3000);
  button("Embers", s.el).click();
  await advance(1000);
  assert.equal(sent(b, "load_stored_effect").length, 1);
  assert.doesNotMatch(text(s), /Scan the QR code/);
});

test("a damaged link says to scan the QR again and offers no connect", async () => {
  const s = open("v=1&f=Lobby&p=short&g=1");
  assert.match(text(s), /Scan the QR code again/);
  assert.throws(() => button("Tap to connect", s.el));
});

test("a mesh kiosk: the visitor's plays go to the group as mesh_send (D-720)", async () => {
  const b = kioskBoard({ mesh: "relay" });
  bt = installBluetooth(() => b.dev);
  const s = open(linkQuery());
  button("Tap to connect", s.el).click();
  await advance(3000);
  assert.equal(sent(b, "kiosk_visitor_hello").length, 1, "the hello goes to this lamp");
  assert.deepEqual(b.meshInner, [], "nothing relayed before a play");

  button("Embers", s.el).click();
  await advance(1000);
  assert.deepEqual(b.meshInner, ["load_stored_effect", "set_crossfade"], "the tile and its fade go to the group");
  assert.equal(sent(b, "load_stored_effect")[0]!["deck"], 1);
  assert.equal(sent(b, "set_crossfade")[0]!["durationMs"], 1500);
  assert.match(text(s), /Embers/);
  assert.equal(sent(b, "get_effect_uniforms").at(-1)!["deck"], 1, "reads stay on this lamp");

  button("Back to the show", s.el).click();
  await advance(500);
  assert.equal(b.meshInner.at(-1), "loop_control");
  assert.equal(sent(b, "loop_control")[0]!["action"], "LOOP_ACTION_RESUME");
});

test("a mesh kiosk that refuses (alone in its mesh): the play goes to this lamp alone", async () => {
  const b = kioskBoard({ mesh: "refuse" });
  bt = installBluetooth(() => b.dev);
  const s = open(linkQuery());
  button("Tap to connect", s.el).click();
  await advance(3000);
  button("Embers", s.el).click();
  await advance(1500);
  assert.equal(b.meshInner[0], "load_stored_effect", "tried the group first");
  const load = sent(b, "load_stored_effect");
  assert.equal(load.length, 1, "then sent here directly");
  assert.equal(load[0]!["effectId"], "embers");
  assert.equal(sent(b, "set_crossfade").length, 1, "the fade too, here");
  assert.match(text(s), /Embers/);
  assert.deepEqual(toasts().filter((t) => /Couldn't/.test(t)), []);
});

test("a kiosk without visitor_mesh keeps its visitor's plays to this lamp", async () => {
  const b = kioskBoard();
  b.dev.player.features!.push("mesh");
  bt = installBluetooth(() => b.dev);
  const s = open(linkQuery());
  button("Tap to connect", s.el).click();
  await advance(3000);
  button("Embers", s.el).click();
  await advance(1000);
  assert.equal(sent(b, "mesh_send").length, 0);
  assert.equal(sent(b, "load_stored_effect").length, 1);
});
