/**
 * The last move of a control survives a lamp's short reconnect (#2567; bridge/heldMoves.ts).
 * The live mux over an in-memory lamp and a clock only the test moves: no sockets, no real time.
 * Every move ends in exactly one way (LiveMuxOptions.onMoveEnd), and the tests wait for that.
 */

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { decodeClient, encodeClient } from "../../web/src/net/proto";
import { HeldMoves, HOLD_MS, MAX_HELD, MAX_HELD_CHARS } from "../src/bridge/heldMoves";
import { LiveMux } from "../src/bridge/live";
import type { Hub } from "../src/hub";
import type { DeviceSession } from "../src/session";

const MANIFEST = JSON.stringify([
  { name: "speed", slot: 0, type: "float", width: 1, default: [0], ui: { kind: "slider", min: 0, max: 1, step: 0 } },
  { name: "size", slot: 1, type: "float", width: 1, default: [0], ui: { kind: "slider", min: 0, max: 1, step: 0 } },
]);

class Clock {
  t = 1000;
  private timers: { at: number; fn: () => void }[] = [];
  now = () => this.t;
  schedule = (fn: () => void, ms: number) => void this.timers.push({ at: this.t + ms, fn });
  /** Move the time, running what is due on the way, and let everything settle. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers.splice(this.timers.indexOf(next), 1);
      this.t = Math.max(this.t, next.at);
      next.fn();
      await settle();
    }
    this.t = end;
    await settle();
  }
}
/** Everything here is promises only: a few turns of the loop run all of it. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** One lamp and the bridge's session with it. */
class Lamp {
  effect = "glow";
  speed = 0;
  size = 0;
  brightness = 1;
  /** What arrived, in order. */
  got: string[] = [];
  /** The lamp's own refusal of every change (a locked kiosk). */
  locked = false;
  /** Cut the connection while the next change is on its way. */
  cutNext = false;
  private ups: (() => void)[] = [];
  private wires: ((t: string, d: Uint8Array) => void)[] = [];
  private key: object | null = null;
  readonly s = {
    released: null as "idle" | "taken_over" | null,
    renderFps: 0,
    effectGen: 0,
    fpsState: null,
    features: () => ["effects", "decks", "crossfade"],
    fwVersion: "1.20.0",
    controlsUnavailable: "",
    liveLock: null as { by: string; key: object } | null,
    client: {
      isConnected: true,
      welcome: {} as object | null,
      getEffectUniforms: async () => ({ effectId: this.effect, manifest: new TextEncoder().encode(MANIFEST), current: [] }),
    },
    run: async <T>(fn: () => Promise<T>) => {
      if (!this.s.client.isConnected) throw new Error("socket closed");
      return fn();
    },
    asLive: <T>(key: object, fn: () => T): T => {
      this.key = key;
      return fn();
    },
    sendLiveUniforms: async (values: { slot: number; value: number[] }[], _commit: boolean, deck: number) =>
      this.write({ type: "set_uniforms", values, deck }),
    // The real one resolves too when the connection goes under it (the live channel lets go).
    liveCrossfade: async (position: number, mode: number) => (this.write({ type: "set_crossfade", position, mode }), true),
    setBrightness: async (brightness: number) => {
      this.write({ type: "set_brightness", brightness });
      if (!this.s.client.isConnected) throw new Error("socket closed");
    },
    syncScheduleHold: () => undefined,
    onFps: () => () => undefined,
    onUp: (fn: () => void) => void this.ups.push(fn),
    onWire: (fn: (t: string, d: Uint8Array) => void) => void this.wires.push(fn),
  };

  /** A message on the bridge's session: the live mux's, or anyone else's. */
  write(m: { type: string } & Record<string, unknown>): void {
    const l = this.s.liveLock;
    if (l && this.key !== l.key) throw new Error("locked");
    const d = encodeClient(m as never);
    for (const fn of this.wires) fn(m.type, d);
    if (this.cutNext) {
      this.cutNext = false;
      this.down();
      return;
    }
    if (this.locked) return void this.got.push(`refused ${m.type}`);
    const x = decodeClient(d) as unknown as Record<string, unknown>;
    if (m.type === "set_brightness") this.got.push(`bri ${(this.brightness = round(x["brightness"]))}`);
    if (m.type === "set_crossfade") this.got.push(`xf ${round(x["position"])}`);
    if (m.type === "set_uniforms") {
      for (const v of x["values"] as { slot?: number; value: number[] }[]) {
        const n = v.slot ? "size" : "speed";
        this[n] = round(v.value[0]);
        this.got.push(`${n} ${this[n]}`);
      }
    }
  }
  down(): void {
    this.s.client.isConnected = false;
    this.s.client.welcome = null;
  }
  up(): void {
    this.s.client.isConnected = true;
    this.s.client.welcome = {};
    for (const fn of this.ups) fn();
  }
}
const round = (v: unknown): number => Math.round(Number(v ?? 0) * 1000) / 1000;

let clock: Clock;
let lamp: Lamp;
let mux: LiveMux;
let ends: string[];
/** What each app was told, `t: "err"` only. */
let errs: Record<string, { code: string; message: string }[]>;
let say: (app: string, m: Record<string, unknown>) => Promise<void>;

beforeEach(async () => {
  clock = new Clock();
  lamp = new Lamp();
  ends = [];
  errs = { a: [], b: [] };
  const rec = { id: "L1", name: "Hall", host: "h", lastSeen: 0 };
  const hub = {
    config: { groups: {} },
    registry: { list: () => [rec], get: () => rec },
    select: async () => [rec],
    each: async (_sel: unknown, fn: (s: unknown, p: typeof rec) => Promise<unknown>) => [{ player: rec, ok: true, value: await fn(lamp.s, rec) }],
    session: async () => lamp.s,
    openSession: () => lamp.s as unknown as DeviceSession,
    isConnected: () => lamp.s.client.isConnected,
    players: async () => [rec],
    markUsed: () => undefined,
    roomOf: () => null,
  };
  mux = new LiveMux({
    hub: hub as unknown as Hub,
    bridgeId: () => "b",
    pollMs: 1 << 30,
    now: clock.now,
    schedule: clock.schedule,
    onMoveEnd: (_p, c, v, how) => ends.push(`${c.kind === "u" ? c.name : c.kind} ${typeof v === "object" ? JSON.stringify(v) : v} ${how}`),
  });
  for (const id of ["a", "b"]) {
    mux.attach({
      id, via: "lan", label: id, grant: id, clientId: id, close: () => undefined,
      send: (t) => {
        const m = JSON.parse(t) as { t: string; code: string; message: string };
        if (m.t === "err") errs[id]!.push(m);
      },
    });
  }
  say = async (app, m) => {
    await mux.message(app, JSON.stringify(m));
    await clock.advance(20);
  };
  for (const id of ["a", "b"]) await say(id, { t: "hello", v: 1, client_id: id, name: id });
  // The app has the lamp's controls on screen.
  await say("a", { t: "c", to: ["L1"], u: { speed: 0.1 } });
  assert.deepEqual(lamp.got.splice(0), ["speed 0.1"]);
  ends.length = 0;
});

const c = (x: Record<string, unknown>) => ({ t: "c", to: ["L1"], ...x });
const done = async (): Promise<void> => {
  await clock.advance(2 * HOLD_MS);
  assert.equal(new Set(ends).size, ends.length, "each move ends once");
  mux.close();
};

test("back within the limit: the last move of each control arrives once", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 } }));
  await say("a", c({ u: { speed: 0.6, size: 0.2 } }));
  await say("a", c({ bri: 0.5, xf: { pos: 0.7 } }));
  assert.deepEqual(errs["a"], [], "not lost, so nothing to report yet");
  await clock.advance(HOLD_MS - 200);
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(lamp.got.sort(), ["bri 0.5", "size 0.2", "speed 0.6", "xf 0.7"]);
  // Another reconnect sends nothing again.
  lamp.down();
  lamp.up();
  await done();
  assert.equal(lamp.got.length, 4);
  assert.deepEqual(ends, ["speed 0.4 newer", "speed 0.6 sent", "size 0.2 sent", 'xf {"pos":0.7,"mode":0} sent', "bri 0.5 sent"]);
  assert.deepEqual(errs["a"], []);
});

test("the connection goes while a move is on its way: it is sent once more, not twice", async () => {
  lamp.cutNext = true;
  await say("a", c({ u: { speed: 0.4 } }));
  assert.deepEqual(lamp.got, []);
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(lamp.got, ["speed 0.4"]);
  lamp.cutNext = true;
  await say("a", c({ bri: 0.5 }));
  lamp.cutNext = true;
  lamp.up();
  await clock.advance(50);
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, ["speed 0.4"]);
  assert.deepEqual(ends, ["speed 0.4 sent", "bri 0.5 offline"]);
  assert.match(errs["a"]![0]!.message, /isn't connected/);
});

test("back after the limit: nothing is sent, and the app hears that the lamp isn't connected", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 } }));
  await clock.advance(HOLD_MS - 21);
  assert.equal(errs["a"]!.length, 0);
  await clock.advance(1);
  assert.deepEqual(errs["a"]!.map((e) => [e.code, e.message]), [["offline", "Hall isn't connected to the bridge right now"]]);
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, []);
  assert.deepEqual(ends, ["speed 0.4 offline"]);
});

test("a newer value from another app, an agent or a keypoint wins", async () => {
  // Another app, while the lamp is away.
  lamp.down();
  await say("a", c({ bri: 0.4 }));
  await say("b", c({ bri: 0.8 }));
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(lamp.got.splice(0), ["bri 0.8"]);
  // An agent, on the bridge's session: it is first when the lamp is back.
  lamp.down();
  await say("a", c({ bri: 0.5, u: { speed: 0.5, size: 0.4 } }));
  lamp.up();
  lamp.write({ type: "set_brightness", brightness: 0.9 });
  lamp.write({ type: "set_uniforms", values: [{ slot: 0, value: [0.9] }] });
  await clock.advance(50);
  assert.deepEqual(lamp.got.splice(0), ["bri 0.9", "speed 0.9", "size 0.4"], "only what the agent didn't set");
  lamp.down();
  await say("a", c({ u: { speed: 0.7 } }));
  lamp.up();
  lamp.write({ type: "blend_keypoints", weights: [], deck: 0 });
  await done();
  assert.deepEqual(lamp.got, []);
  assert.deepEqual(ends, ["bri 0.4 newer", "bri 0.8 sent", "bri 0.5 newer", "speed 0.5 newer", "size 0.4 sent", "speed 0.7 newer"]);
});

test("the effect was changed: a move of the old one's controls is dropped, brightness isn't", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 }, bri: 0.3 }));
  lamp.effect = "waves"; // on the lamp itself
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(lamp.got.splice(0), ["bri 0.3"]);
  lamp.down();
  await say("a", c({ u: { speed: 0.5 }, xf: { pos: 0.5 } }));
  lamp.s.effectGen++; // through the bridge, the same effect started afresh
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, []);
  assert.deepEqual(ends, ["speed 0.4 effect", "bri 0.3 sent", "speed 0.5 effect", 'xf {"pos":0.5,"mode":0} effect']);
});

test("the Show Mode lock changed hands: the move is dropped, also once the lock is free again", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 } }));
  await say("b", { t: "q", id: 1, op: "lock", to: ["L1"], on: true });
  await say("b", { t: "q", id: 2, op: "lock", to: ["L1"], on: false });
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(ends, ["speed 0.4 locked"]);
  assert.equal(errs["a"]!.at(-1)!.code, "locked");
  // The holder's own moves are kept.
  await say("b", { t: "q", id: 3, op: "lock", to: ["L1"], on: true });
  lamp.down();
  await say("b", c({ u: { speed: 0.6 } }));
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, ["speed 0.6"]);
});

test("the lamp was locked in between: it judges the move as it arrives, and isn't asked twice", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 } }));
  lamp.locked = true;
  lamp.up();
  await clock.advance(50);
  assert.deepEqual(lamp.got.splice(0), ["refused set_uniforms"]);
  assert.equal(lamp.speed, 0.1);
  lamp.locked = false;
  lamp.down();
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, []);
});

test("another client took the lamp over: the move isn't used to take it back", async () => {
  lamp.down();
  await say("a", c({ u: { speed: 0.4 } }));
  lamp.s.released = "taken_over";
  await clock.advance(HOLD_MS);
  assert.deepEqual(ends, ["speed 0.4 offline"]);
  lamp.s.released = null;
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, []);
});

test("a revoked app's moves go with it; a morph is never kept", async () => {
  lamp.down();
  await say("b", c({ bri: 0.4 }));
  await say("a", c({ kb: { w: { look: 1 } } }));
  assert.equal(errs["a"]![0]!.code, "offline");
  mux.detach("b"); // its phone went away first
  mux.revoke(["b"]);
  lamp.up();
  await done();
  assert.deepEqual(lamp.got, []);
});

test("the memory is bounded: a fixed number of controls, each of a limited size", () => {
  const h = new HeldMoves<null, null>();
  const m = (name: string, value: unknown = 1) => ({ control: { kind: "u" as const, deck: 0, name }, value, at: 0, by: null, commit: false });
  for (let i = 0; i < MAX_HELD; i++) assert.deepEqual(h.keep(m(`c${i}`), null), []);
  assert.deepEqual(h.keep(m("c5", 2), null), [], "the same control takes no more room");
  assert.deepEqual(h.keep(m("new"), null).map((x) => x.control), [{ kind: "u", deck: 0, name: "c0" }]);
  assert.equal(h.size, MAX_HELD);
  assert.equal(h.keep(m("big", "x".repeat(MAX_HELD_CHARS)), null).length, 1);
  assert.equal(h.size, MAX_HELD);
});
