/**
 * The in-use reply watchdog (soak finding F2): a lamp that reset, or lost Wi-Fi, sends no FIN
 * or RST, so its socket stays "open" and the app showed it "connected" for up to 115 s while
 * every slider move went nowhere. While the app is sending frames that expect an answer and
 * nothing at all comes back, the client confirms with one ping and recycles the socket
 * (client.ts REPLY_WATCHDOG_SILENCE_MS). A slow but alive lamp must never be dropped.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import {
  LONG_WORK_GRACE_MS,
  LedMapperClient,
  REPLY_WATCHDOG_PING_MS,
  REPLY_WATCHDOG_SILENCE_MS,
  type SocketCloseInfo,
  type SocketLike,
} from "../src/net/client";
import { closeSummary } from "../src/net/closeReason";
import { decodeClient, encodeServer } from "../src/net/proto";

type Sent = { type: string } & Record<string, unknown>;

/** A lamp socket. `answer` decides what the lamp says back to each frame (nothing: []). */
class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType?: string;
  sent: Sent[] = [];
  closed = false;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  answer: (m: Sent) => unknown[] = () => [];
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    if (!(data instanceof Uint8Array)) throw new Error("expected binary frame");
    const m = decodeClient(data) as unknown as Sent;
    this.sent.push(m);
    if (this.closed) return;
    const replies = this.answer(m);
    // Answer asynchronously, as a network would.
    if (replies.length) setTimeout(() => replies.forEach((r) => !this.closed && this.receive(r)), 20);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  count(type: string): number {
    return this.sent.filter((m) => m.type === type).length;
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };
const FPS_PUSH = {
  type: "fps_state",
  targetFps: 0,
  currentFps: 40,
  minFps: 25,
  maxFps: 80,
  auto: true,
  lagging: false,
  achievedFps: 40,
  aborted: false,
  noAbort: false,
};
const pong = (m: Sent): unknown => ({ type: "time_sync_pong", t0: m["t0"], t1: 1, t2: 1 });

async function connected(opts: { hidden?: () => boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const closes: SocketCloseInfo[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => Date.now(),
    schedule: (fn, ms) => void setTimeout(fn, ms),
    ...(opts.hidden ? { pageHidden: opts.hidden } : {}),
  });
  client.events.onSocketClosed = (i) => closes.push(i);
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: ["control_ack"] });
  await p;
  return { client, s, sockets, closes };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

/** Drag a slider for `ms` (a move every 50 ms), letting promises run between ticks. */
async function drag(client: LedMapperClient, ms: number, s?: FakeSocket, stopWhen?: () => boolean): Promise<number> {
  const t0 = Date.now();
  for (let t = 0; t < ms; t += 50) {
    client.live.setUniform(0, [Math.random()]);
    mock.timers.tick(50);
    await flush();
    if (stopWhen?.() || s?.closed) break;
  }
  return Date.now() - t0;
}

test("a socket that takes frames but never answers is recycled within the bound, with the reason", async () => {
  const { client, s, sockets, closes } = await connected();
  const took = await drag(client, 20_000, s);
  assert.equal(s.closed, true, "the dead socket is dropped (before: open for the whole drag)");
  // 3 s of silence after the first unanswered move, then a 1.5 s ping, plus timer slack.
  assert.ok(took <= REPLY_WATCHDOG_SILENCE_MS + REPLY_WATCHDOG_PING_MS + 500, `recycled after ${took} ms`);
  assert.equal(s.count("time_sync_ping"), 1, "one confirming ping");
  assert.equal(closes.length, 1);
  const c = closes[0]!;
  assert.equal(c.cause, "reply_watchdog");
  assert.equal(c.closedBy, "app");
  assert.equal(c.timeout, "reply_watchdog");
  assert.match(c.timeoutDetail ?? "", /^no reply to \d+ frames in \d+\.\d s, ping unanswered in 1\.5 s$/);
  assert.match(closeSummary(c), /reply watchdog: no reply to \d+ frames/);
  assert.notEqual(c.retryInMs, null, "the normal fast reconnect follows");
  mock.timers.tick(c.retryInMs!);
  await flush();
  assert.equal(sockets.length, 2, "a new socket is dialed");
});

/** A lamp busy 8 s loading an effect (P4: up to 10 s): no control_acks meanwhile, pings
 * answered or not; afterwards it answers normally. The user keeps dragging throughout. */
async function slowEffectLoad(answersPingsWhileBusy: boolean): Promise<void> {
  const { client, s, closes } = await connected();
  let doneAt = Infinity;
  let busy = false;
  s.answer = (m) => {
    if (m.type === "submit_effect") {
      busy = true;
      doneAt = Date.now() + 8000;
      return [];
    }
    if (m.type === "time_sync_ping") return busy && !answersPingsWhileBusy ? [] : [pong(m)];
    if (m.type === "set_uniforms" && !busy) return [{ type: "control_ack", seq: m["seq"] }];
    return [];
  };
  let resolved = false;
  void client.submitEffect("e1", new Uint8Array(64)).then(() => (resolved = true));
  await drag(client, 12_000, s, () => {
    if (Date.now() >= doneAt) {
      busy = false;
      doneAt = Infinity;
      s.receive({ type: "result_ready", mapId: "e1" });
    }
    return false;
  });
  await flush();
  assert.equal(resolved, true, "the effect load completed");
  assert.equal(s.closed, false, "a slow but alive lamp is kept");
  assert.equal(closes.length, 0);
}

test("a slow lamp that answers pings but takes 8 s for a submit_effect is not recycled", async () => {
  await slowEffectLoad(true);
});

test("long work suspends the watchdog: a lamp silent for an 8 s effect load (pings too) is kept", async () => {
  await slowEffectLoad(false);
});

test("a dead socket under long work is still recycled once its allowance passes", async () => {
  const { client, s, closes } = await connected();
  void client.submitEffect("e1", new Uint8Array(64)).catch(() => undefined);
  const took = await drag(client, LONG_WORK_GRACE_MS + 10_000, s);
  assert.equal(s.closed, true);
  assert.ok(took >= LONG_WORK_GRACE_MS, `kept while the effect could still be loading (${took} ms)`);
  assert.ok(took <= LONG_WORK_GRACE_MS + REPLY_WATCHDOG_PING_MS + 500, `recycled after ${took} ms`);
  assert.equal(closes[0]!.cause, "reply_watchdog");
  assert.deepEqual(closes[0]!.inFlight, ["result_ready"]);
});

test("a lamp that drops control_acks but still sends something is not recycled", async () => {
  // (a) A push now and then (fps_state): the watchdog never even suspects it.
  {
    const { client, s, closes } = await connected();
    const tick = setInterval(() => s.receive(FPS_PUSH), 2000);
    await drag(client, 15_000, s);
    clearInterval(tick);
    assert.equal(s.closed, false);
    assert.equal(s.count("time_sync_ping"), 0, "no ping needed: something keeps arriving");
    assert.equal(closes.length, 0);
  }
  // (b) Nothing but the ping's pong: suspected, confirmed alive, kept.
  {
    const { client, s, closes } = await connected();
    s.answer = (m) => (m.type === "time_sync_ping" ? [pong(m)] : []);
    await drag(client, 15_000, s);
    assert.equal(s.closed, false);
    assert.ok(s.count("time_sync_ping") >= 1, "the watchdog asked");
    assert.equal(closes.length, 0);
  }
  // (c) A P4 front end whose P4 is down answers player_unavailable: inbound, so alive.
  {
    const { client, s, closes } = await connected();
    s.answer = (m) =>
      m.type === "time_sync_ping" ? [{ type: "error", code: "player_unavailable", message: "the player (P4) is not up yet" }] : [];
    await drag(client, 15_000, s);
    assert.equal(s.closed, false);
    assert.equal(closes.length, 0);
  }
});

test("a hidden page never triggers it (the foreground check covers the resume)", async () => {
  const { client, s, closes } = await connected({ hidden: () => true });
  await drag(client, 15_000, s);
  assert.equal(s.closed, false);
  assert.equal(s.count("time_sync_ping"), 0);
  assert.equal(closes.length, 0);
});
