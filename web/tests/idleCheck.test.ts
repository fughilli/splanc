/**
 * An open app nobody touches (client.ts IDLE_CHECK_SILENCE_MS): a lamp that restarts or loses
 * power closes nothing, so the app must ask now and then, show the loss within about 10 s and
 * reconnect by itself. Logical time only.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

mock.timers.enable({ apis: ["setTimeout"] });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import { IDLE_CHECK_PING_MS, IDLE_CHECK_SILENCE_MS, LedMapperClient, type SocketLike } from "../src/net/client";
import type { SocketCloseInfo } from "../src/net/closeReason";
import { decodeClient, encodeServer } from "../src/net/proto";

type Sent = { type: string } & Record<string, unknown>;

class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType?: string;
  sent: Uint8Array[] = [];
  closed = false;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    if (!(data instanceof Uint8Array)) throw new Error("expected binary frame");
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }
  last(): Sent {
    return decodeClient(this.sent[this.sent.length - 1]!) as unknown as Sent;
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };


/** A connected client on logical time. `lamp.answers` = the lamp answers pings. */
async function setup(url = "wss://lamp.test/ws", idleCheck?: () => boolean) {
  let now = 0;
  const lamp = { answers: true, hidden: false };
  const sockets: FakeSocket[] = [];
  const lost: number[] = [];
  const closes: SocketCloseInfo[] = [];
  const client = new LedMapperClient(url, {
    socketFactory: () => {
      const s = new FakeSocket();
      const send = s.send.bind(s);
      s.send = (d) => {
        send(d);
        const m = s.last();
        if (lamp.answers && m.type === "time_sync_ping") setTimeout(() => s.receive({ type: "time_sync_pong", t0: m["t0"], t1: 1, t2: 1 }), 50);
      };
      sockets.push(s);
      return s;
    },
    now: () => now,
    pageHidden: () => lamp.hidden,
    ...(idleCheck ? { idleCheck } : {}),
  });
  client.events.onDisconnected = () => lost.push(now);
  client.events.onSocketClosed = (c) => closes.push(c);
  const p = client.connect();
  const welcome = (s: FakeSocket): void => {
    s.open();
    s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  };
  welcome(sockets[0]!);
  await p;
  const run = async (ms: number): Promise<void> => {
    for (const end = now + ms; now < end; ) {
      now += 100;
      mock.timers.tick(100);
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    }
  };
  const pings = (): number => sockets[0]!.sent.filter((d) => decodeClient(d).type === "time_sync_ping").length;
  return { client, sockets, lost, closes, lamp, run, pings, welcome, now: () => now };
}

test("an idle app notices a lamp that went away within 10 s, and reconnects", async () => {
  const t = await setup();
  await t.run(60_000);
  assert.deepEqual(t.lost, []);
  t.lamp.answers = false;
  const gone = t.now();
  await t.run(10_000);
  assert.equal(t.lost.length, 1);
  assert.ok(t.lost[0]! - gone <= 10_000);
  assert.equal(t.closes[0]!.cause, "idle_check");
  assert.equal(t.sockets.length, 2, "it dials again by itself");
  t.lamp.answers = true;
  t.welcome(t.sockets[1]!);
  assert.equal(t.client.isConnected, true);
  await t.run(60_000);
  assert.equal(t.lost.length, 1, "and the new link is watched too, without false alarms");
  t.client.close();
});

test("through the bridge an idle app is silent, so the bridge can let the lamp go; direct again, it asks", async () => {
  let bridge = true;
  const t = await setup(undefined, () => !bridge);
  await t.run(60_000);
  assert.equal(t.pings(), 0);
  bridge = false;
  t.sockets[0]!.close();
  await t.run(3000);
  t.welcome(t.sockets[1]!);
  await t.run(10_000);
  assert.ok(t.sockets[1]!.sent.some((d) => decodeClient(d).type === "time_sync_ping"));
  assert.equal(t.lost.length, 1);
  t.client.close();
});

test("a lamp that answers late keeps its link", async () => {
  const t = await setup();
  t.lamp.answers = false;
  await t.run(IDLE_CHECK_SILENCE_MS + IDLE_CHECK_PING_MS - 500);
  const ping = t.sockets[0]!.last();
  assert.equal(ping.type, "time_sync_ping");
  t.sockets[0]!.receive({ type: "time_sync_pong", t0: ping["t0"], t1: 1, t2: 1 });
  t.lamp.answers = true;
  await t.run(20_000);
  assert.deepEqual(t.lost, []);
  t.client.close();
});

test("no pings while the lamp talks, while the page is hidden, or on Bluetooth", async () => {
  const t = await setup();
  for (let i = 0; i < 20; i++) {
    await t.run(1000);
    t.sockets[0]!.receive({ type: "error", code: "x", message: "" });
  }
  assert.equal(t.pings(), 0);
  t.lamp.hidden = true;
  t.lamp.answers = false;
  await t.run(60_000);
  assert.equal(t.pings(), 0);
  assert.deepEqual(t.lost, []);
  t.client.close();
  const b = await setup("ble://lamp");
  await b.run(60_000);
  assert.equal(b.pings(), 0);
  b.client.close();
});

test("a request in flight has its own deadline", async () => {
  const t = await setup();
  t.lamp.answers = false;
  void t.client.getOtaStatus().catch(() => undefined);
  await t.run(1000);
  assert.equal(t.pings(), 0);
  t.client.close();
  await t.run(20_000);
  assert.equal(t.sockets.length, 1, "a closed client stays closed");
});
