/**
 * Coming back to the foreground, the app checks that the lamp's link still carries anything
 * (client.checkAlive): a phone that slept or roamed can hold a socket that looks open but
 * reaches nothing, and every slider then does nothing while the lamp shows as connected.
 * Only silence recycles the socket; any answer, or a request in flight, keeps it.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

mock.timers.enable({ apis: ["setTimeout"] });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import { ALIVE_CHECK_TIMEOUT_MS, LedMapperClient, type SocketLike } from "../src/net/client";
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

async function connected(): Promise<{ client: LedMapperClient; s: FakeSocket; sockets: FakeSocket[] }> {
  const sockets: FakeSocket[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    schedule: () => {},
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  return { client, s, sockets };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
}

test("a silent link (the phone slept, the socket reaches nothing) is recycled", async () => {
  const { client, s } = await connected();
  const alive = client.checkAlive();
  assert.equal(s.last().type, "time_sync_ping");
  mock.timers.tick(ALIVE_CHECK_TIMEOUT_MS + 1);
  assert.equal(await alive, false);
  assert.equal(s.closed, true, "the dead socket is dropped so the reconnect starts now");
});

test("a pong keeps the link", async () => {
  const { client, s } = await connected();
  const alive = client.checkAlive();
  const ping = s.last();
  s.receive({ type: "time_sync_pong", t0: ping["t0"], t1: 1, t2: 1 });
  await flush();
  assert.equal(await alive, true);
  assert.equal(s.closed, false);
});

test("any other answer keeps the link (a P4 front end whose P4 is busy)", async () => {
  const { client, s } = await connected();
  const alive = client.checkAlive();
  s.receive({ type: "error", code: "player_unavailable", message: "the player (P4) is not up yet" });
  mock.timers.tick(ALIVE_CHECK_TIMEOUT_MS + 1);
  assert.equal(await alive, true);
  assert.equal(s.closed, false);
});

test("a request in flight governs itself: no ping, no recycle", async () => {
  const { client, s } = await connected();
  void client.getOtaStatus().catch(() => undefined);
  const n = s.sent.length;
  assert.equal(await client.checkAlive(), true);
  assert.equal(s.sent.length, n, "no ping sent");
  assert.equal(s.closed, false);
});
