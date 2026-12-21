/**
 * Connection drops are recorded with their reason (owner: "connection drops must be logged
 * so we always know why"). Every socket the client loses fires events.onSocketClosed once,
 * with the close code / reason / wasClean, who closed it (the app and on which path, or the
 * lamp / network), the timeout that fired, how long the session was up, what was sent last
 * and still awaited, and what the client does next.
 */

import assert from "node:assert/strict";
import { after, mock, test } from "node:test";

mock.timers.enable({ apis: ["setTimeout"] });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import {
  ALIVE_CHECK_TIMEOUT_MS,
  LedMapperClient,
  WS_CLOSE_TAKEN_OVER,
  type SocketCloseInfo,
  type SocketLike,
} from "../src/net/client";
import { closeSummary } from "../src/net/closeReason";
import { decodeClient, encodeServer } from "../src/net/proto";

class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType?: string;
  bufferedAmount = 0;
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
  /** The app's close(): a browser answers with a clean 1000/1005 close. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code: 1005, reason: "", wasClean: true });
  }
  /** The peer (lamp / network) closes it. */
  peerClose(code: number, reason = "", wasClean = code !== 1006): void {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean });
  }
  last(): { type: string } & Record<string, unknown> {
    return decodeClient(this.sent[this.sent.length - 1]!) as never;
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };

let clock = 0;

function makeClient(): { client: LedMapperClient; sockets: FakeSocket[]; closes: SocketCloseInfo[] } {
  const sockets: FakeSocket[] = [];
  const closes: SocketCloseInfo[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => clock,
    backoffMs: [1000, 2000],
  });
  client.events.onSocketClosed = (i) => closes.push(i);
  return { client, sockets, closes };
}

async function connected(): Promise<ReturnType<typeof makeClient> & { s: FakeSocket }> {
  const c = makeClient();
  const p = c.client.connect();
  const s = c.sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  return { ...c, s };
}

test("the lamp closing a live session is recorded with its code, reason, who closed it and the retry", async () => {
  clock = 1000;
  const { client, s, closes } = await connected();
  clock = 61_000; // a minute of session
  void client.getStatus().catch(() => undefined);
  clock = 61_200;
  s.bufferedAmount = 42;
  s.peerClose(1001, "going away");
  assert.equal(closes.length, 1);
  const c = closes[0]!;
  assert.equal(c.code, 1001);
  assert.equal(c.reason, "going away");
  assert.equal(c.wasClean, true);
  assert.equal(c.closedBy, "peer");
  assert.equal(c.cause, "server_closed");
  assert.equal(c.timeout, null);
  assert.equal(c.phase, "session");
  assert.equal(c.sessionMs, 60_200);
  assert.equal(c.bufferedAmount, 42);
  assert.deepEqual(c.inFlight, ["status"]);
  assert.ok(c.recent.some((r) => r.type === "get_status" && r.agoMs === 200), JSON.stringify(c.recent));
  assert.ok(c.recent.length <= 5);
  assert.equal(c.retryInMs, 1000);
  assert.equal(c.stopped, null);
  assert.match(closeSummary(c), /Code 1001 "going away", clean; closed by the lamp; Up 60 s/);
  client.close();
});

test("a drop with no close frame (1006) is the network, not the app", async () => {
  const { client, s, closes } = await connected();
  s.peerClose(1006);
  assert.equal(closes[0]!.cause, "network");
  assert.equal(closes[0]!.closedBy, "peer");
  assert.equal(closes[0]!.wasClean, false);
  client.close();
  assert.equal(closes.length, 1, "closing a client whose socket is already gone records nothing more");
});

test("a connect timeout is recorded as the app closing it, with the timeout and the next retry", async () => {
  clock = 0;
  const { client, sockets, closes } = makeClient();
  const p = client.connect().catch((e) => e);
  clock = 10_000;
  mock.timers.tick(10_001);
  await p;
  assert.equal(closes.length, 1);
  const c = closes[0]!;
  assert.equal(c.closedBy, "app");
  assert.equal(c.cause, "connect_timeout");
  assert.equal(c.timeout, "connect");
  assert.equal(c.phase, "connecting");
  assert.equal(c.sessionMs, null);
  assert.equal(c.attempt, 1);
  assert.equal(c.retryInMs, 1000);
  assert.equal(sockets[0]!.closed, true);
  client.close();
});

test("an opened socket the lamp never welcomes is a hello timeout", async () => {
  clock = 0;
  const { client, sockets, closes } = makeClient();
  const p = client.connect().catch((e) => e);
  sockets[0]!.open();
  mock.timers.tick(10_001);
  await p;
  assert.equal(closes[0]!.cause, "hello_timeout");
  assert.equal(closes[0]!.timeout, "hello");
  assert.equal(closes[0]!.phase, "handshake");
  assert.ok(closes[0]!.recent.some((r) => r.type === "hello"));
  client.close();
});

test("a silent link at the foreground check is recycled and recorded as a liveness timeout", async () => {
  const { client, closes } = await connected();
  const alive = client.checkAlive();
  mock.timers.tick(ALIVE_CHECK_TIMEOUT_MS + 1);
  assert.equal(await alive, false);
  assert.equal(closes.length, 1);
  assert.equal(closes[0]!.cause, "liveness_check");
  assert.equal(closes[0]!.timeout, "liveness");
  assert.equal(closes[0]!.closedBy, "app");
  assert.equal(closes[0]!.code, null, "abandoned by the app: no close event");
  assert.ok(closes[0]!.retryInMs !== null);
  client.close();
});

test("a stalled stop request recycles the socket: a request timeout naming the reply", async () => {
  const { client, closes } = await connected();
  const p = client.stopMappingNoSolve(500).catch((e) => e);
  mock.timers.tick(501);
  await p;
  assert.equal(closes[0]!.cause, "request_timeout");
  assert.equal(closes[0]!.timeoutDetail, "mapping_stopped");
  client.close();
});

test("the user disconnecting is recorded once, as the app, not retrying", async () => {
  const { client, closes } = await connected();
  client.close("user");
  assert.equal(closes.length, 1);
  assert.equal(closes[0]!.cause, "user");
  assert.equal(closes[0]!.closedBy, "app");
  assert.equal(closes[0]!.retryInMs, null);
  assert.equal(closes[0]!.stopped, "closed");
});

test("a takeover (4001) is recorded with the lamp's reason and no retry", async () => {
  const { s, closes } = await connected();
  s.peerClose(WS_CLOSE_TAKEN_OVER, "taken over by another client");
  assert.equal(closes.length, 1);
  assert.equal(closes[0]!.cause, "taken_over");
  assert.equal(closes[0]!.code, WS_CLOSE_TAKEN_OVER);
  assert.equal(closes[0]!.stopped, "taken_over");
  assert.equal(closes[0]!.retryInMs, null);
});

test("an update's planned restart is the app dropping the socket on purpose", async () => {
  const { client, closes } = await connected();
  client.expectRestart();
  assert.equal(closes[0]!.cause, "expect_restart");
  assert.equal(closes[0]!.closedBy, "app");
  client.close();
});
