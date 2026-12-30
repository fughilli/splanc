/**
 * M7 client state machine against a fake socket: handshake, clock sync,
 * request/response, and the acceptance-relevant property — no detection-batch
 * loss across a reconnect.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectionRecord, ServerMessage } from "@ledmapper/protocol";
import {
  certApprovalUrl,
  ConnectFailedError,
  DRIVER_SETUP_TIMEOUT_MS,
  GAVE_UP_RETRY_MS,
  HELLO_RETRY_MS,
  LedMapperClient,
  MAX_COUNTING_BLOCKS,
  RequestTimeoutError,
  ServerErrorReply,
  TooManyCountingBlocksError,
  UPLOAD_REPLY_TIMEOUT_MS,
  UploadUnansweredError,
  LIT_KEEPALIVE_MS,
  WS_CLOSE_TAKEN_OVER,
  type SocketLike,
} from "../src/net/client";
import { decodeClient, encodeClient, encodeServer } from "../src/net/proto";

class FakeSocket implements SocketLike {
  readyState = 0; // CONNECTING
  binaryType?: string;
  sent: Uint8Array[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  /** Deliver a server message: encoded through the SAME wire boundary the
   * real server uses (binary protobuf frames). */
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }

  send(data: string | Uint8Array): void {
    if (this.readyState !== 1) throw new Error("not open");
    if (!(data instanceof Uint8Array)) throw new Error("expected binary frame");
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }

  lastSent(): { type: string } & Record<string, unknown> {
    return decodeClient(this.sent[this.sent.length - 1]!) as unknown as {
      type: string;
    } & Record<string, unknown>;
  }

  allSent(): Array<{ type: string } & Record<string, unknown>> {
    return this.sent.map(
      (s) => decodeClient(s) as unknown as { type: string } & Record<string, unknown>,
    );
  }
}

const CODE_PARAMS = {
  ledCount: 64,
  bits: 6,
  encoding: "hue",
  symbols: 2,
  bitPeriodMs: 100,
  syncPattern: "on_off",
  cycleFrames: 8,
};

function makeClient() {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<() => void> = [];
  let now = 1000;
  const client = new LedMapperClient("ws://test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => now,
    schedule: (fn) => {
      scheduled.push(fn);
    },
    idleCheck: false, // the tests count the timers (idleCheck.test.ts covers it)
  });
  return {
    client,
    sockets,
    scheduled,
    setNow: (t: number) => {
      now = t;
    },
  };
}

function det(ledId: number): DetectionRecord {
  return {
    ledId,
    tCaptureMs: 1,
    u: 2,
    v: 3,
    imgW: 100,
    imgH: 100,
    K: [50, 50, 50, 50],
    pose: { p: [0, 0, 0], q: [0, 0, 0, 1] },
    confidence: 1,
  };
}

test("connect sends hello and resolves on welcome", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  assert.equal(s.lastSent().type, "hello");
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const welcome = await p;
  assert.equal(welcome.sessionId, "s-1");
  assert.ok(client.isConnected);
});

test("setCountingPattern refuses more than 32 blocks before sending; a device refusal rejects", async () => {
  const { client, sockets } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const blocks = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ start: i, count: 1, rgb: [0, 1, 0] as [number, number, number] }));
  const sent = s.sent.length;

  // Over the cap: nothing reaches the wire (older firmware would draw 32 of them).
  await assert.rejects(client.setCountingPattern(blocks(MAX_COUNTING_BLOCKS + 1), 0, "GRB"), (e: unknown) => {
    assert.ok(e instanceof TooManyCountingBlocksError);
    assert.equal(e.count, 33);
    return true;
  });
  assert.equal(s.sent.length, sent);

  // At the cap it is sent whole and resolves on counting_state.
  const ok = client.setCountingPattern(blocks(MAX_COUNTING_BLOCKS), 0, "GRB");
  const m = s.lastSent();
  assert.equal(m.type, "set_counting_pattern");
  assert.equal((m.blocks as unknown[]).length, 32);
  s.receive({ type: "counting_state", active: true, epochMs: 5 });
  assert.equal((await ok).type, "counting_state");

  // A device refusal (this firmware's reply to an oversized pattern) surfaces as an error.
  const refused = client.setCountingPattern(blocks(3), 0);
  s.receive({ type: "error", code: "bad_message", message: "too many counting blocks (max 32)" });
  await assert.rejects(refused, (e: unknown) => e instanceof ServerErrorReply && e.code === "bad_message");
});

test("rapid setUniforms are all sent (fire-and-forget, not dropped by single-flight)", () => {
  // Regression (uniform-drop bug): a slider drag fires many setUniforms before the
  // device's playback_state reply arrives. setUniforms must be fire-and-forget —
  // the old request()-based path REJECTED (and never sent) every call while a
  // prior playback_state waiter was pending, so a drag lost all-but-the-first-per-
  // reply-window, frequently including the final value. Fire several back-to-back
  // with NO reply in between and assert every one reaches the wire, last value last.
  const { client, sockets } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const values = [0.1, 0.4, 0.7, 0.9, 0.734];
  for (const v of values) client.setUniforms([{ slot: 3, value: [v] }]);

  const sent = s.allSent().filter((m) => m.type === "set_uniforms");
  assert.equal(sent.length, values.length, "every setUniforms reaches the socket");
  const last = sent[sent.length - 1] as unknown as { values: Array<{ slot: number; value: number[] }> };
  assert.equal(last.values[0]!.slot, 3);
  assert.ok(Math.abs(last.values[0]!.value[0]! - 0.734) < 1e-4, "final value is sent last");
});

test("a re-welcome (set_device_name reply) resolves the request, doesn't re-connect", async () => {
  // After the firmware stopped restarting wss on rename, the socket stays up and
  // the device echoes a fresh `welcome` as the set_device_name REPLY. That must
  // resolve the pending request WITHOUT re-firing onConnected (which drives the
  // pill to "syncing clock…" with no follow-up back to "connected").
  const { client, sockets } = makeClient();
  let connectedCount = 0;
  client.events = { onConnected: () => void connectedCount++ };

  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  assert.equal(connectedCount, 1);
  assert.ok(client.isConnected);

  // Rename over the live socket; the device replies with a fresh welcome.
  const renameP = client.setDeviceName("LilBuddy");
  assert.equal(s.lastSent().type, "set_device_name");
  s.receive({
    type: "welcome",
    sessionId: "s-1",
    codeParams: CODE_PARAMS,
    solverBenchMs: null,
    deviceName: "LilBuddy",
    mac: "8c:fd:49:12:21:ce",
  });
  const w = (await renameP) as unknown as { deviceName?: string };
  assert.equal(w.deviceName, "LilBuddy", "setDeviceName resolves with the reply welcome");
  assert.equal(connectedCount, 1, "a re-welcome must not re-fire onConnected");
  assert.ok(client.isConnected, "still connected after the rename");
});

test("a socket that never opens times out, reports attempts, and retries", async () => {
  const { client, sockets, scheduled } = makeClient();
  const attempts: number[] = [];
  client.events = { onConnecting: (attempt) => attempts.push(attempt) };

  const p = client.connect();
  p.catch(() => undefined); // the first attempt rejects when it's force-closed
  const s0 = sockets[0]!;
  assert.equal(s0.readyState, 0, "still CONNECTING (never opened)");

  // The open-timeout is the first scheduled callback; firing it force-closes
  // the stuck socket instead of waiting out the browser's TCP timeout.
  assert.equal(scheduled.length, 1);
  scheduled[0]!();
  assert.equal(s0.readyState, 3, "timeout closed the stuck socket");

  // onclose scheduled a backoff reconnect; fire it -> a fresh socket connects.
  scheduled[scheduled.length - 1]!();
  const s1 = sockets[1]!;
  s1.open();
  s1.receive({ type: "welcome", sessionId: "s-2", codeParams: CODE_PARAMS, solverBenchMs: null });
  await Promise.resolve();

  assert.ok(client.isConnected);
  assert.deepEqual(attempts, [1, 2], "one onConnecting per attempt");
});

test("a cert-trust wss that never welcomes stops retrying (no cert-page starvation)", async () => {
  // Cross-origin wss => certApprovalUrl is non-null => needsTrust. Stub the page
  // origin so the client sees a different host than the target.
  const saved = (globalThis as unknown as { location?: unknown }).location;
  (globalThis as unknown as { location: unknown }).location = { host: "app.test" };
  try {
    const sockets: FakeSocket[] = [];
    const scheduled: Array<() => void> = [];
    let trustNeeded = 0;
    const client = new LedMapperClient("wss://device.test/ws", {
      socketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1000,
      schedule: (fn) => {
        scheduled.push(fn);
      },
    });
    client.events = { onCertTrustNeeded: () => void trustNeeded++ };

    const p = client.connect();
    p.catch(() => undefined);
    // Only the open-timeout is queued so far.
    assert.equal(scheduled.length, 1);
    // The browser rejects the untrusted cert inside the handshake: the socket
    // closes (well before the open-timeout). Because the target needs cert trust
    // and never welcomed, it must NOT schedule a reconnect — it surfaces
    // onCertTrustNeeded and waits for the user.
    sockets[0]!.close();
    assert.equal(trustNeeded, 1, "surfaced cert-trust-needed");
    assert.equal(scheduled.length, 1, "no backoff reconnect scheduled");
    assert.equal(sockets.length, 1, "did not open a second socket");
  } finally {
    (globalThis as unknown as { location?: unknown }).location = saved;
  }
});

test("an attempt nothing answers is never taken for an untrusted cert: it reports a timeout and retries (#444)", async () => {
  // A browser rejects an untrusted cert inside the handshake, so a socket our
  // open-timeout had to cut is a device that is off this network, rebooting, on a
  // new address, or holding its one session silently. That used to dead-end at
  // "trust needed" and send the user to a cert page that could not load either.
  await withLocation(async () => {
    const { client, sockets, scheduled, events } = trustClient(4);
    const kinds: string[] = [];
    client.events.onAttemptFailed = (kind) => kinds.push(kind);
    const p = client.connect();
    const failure = p.catch((e: unknown) => e);
    scheduled[0]!.fn(); // open-timeout fires on the unanswered socket
    const e = await failure;
    assert.ok(e instanceof ConnectFailedError && e.kind === "timeout", "connect() rejects with the reason");
    assert.deepEqual(kinds, ["timeout"]);
    assert.equal(events.trustNeeded, 0, "no cert-trust give-up for a timeout");
    for (let i = 0; i < 6; i++) {
      scheduled[scheduled.length - 1]!.fn(); // backoff -> next attempt
      scheduled[scheduled.length - 1]!.fn(); // its open-timeout
    }
    assert.equal(events.trustNeeded, 0);
    assert.equal(sockets.length, 7, "kept retrying over the backoff");
    scheduled[scheduled.length - 1]!.fn();
    const s = sockets[sockets.length - 1]!;
    s.open();
    s.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
    assert.ok(client.isConnected, "picked the device up once it answered");
  });
});

test("a client for a host trusted before keeps retrying slowly after surfacing trust (#444)", async () => {
  await withLocation(async () => {
    const sockets: FakeSocket[] = [];
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    let trustNeeded = 0;
    const client = new LedMapperClient("wss://device.test/ws", {
      socketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1000,
      schedule: (fn, ms) => void scheduled.push({ fn, ms }),
      trustedBefore: true,
      warmRetryLimit: 2,
    });
    client.events = { onCertTrustNeeded: () => void trustNeeded++ };
    client.connect().catch(() => undefined);
    sockets[0]!.close(); // refused: another client holds the device's one session
    assert.equal(trustNeeded, 0, "a once-trusted host is not sent to the trust page after one refusal");
    scheduled[scheduled.length - 1]!.fn();
    sockets[1]!.close();
    assert.equal(trustNeeded, 1);
    assert.equal(scheduled[scheduled.length - 1]!.ms, GAVE_UP_RETRY_MS, "a slow retry is pending");
    assert.ok(client.hasGivenUp);
  });
});

test("a session the device hands to another client (close 4001) is not reconnected (#444)", async () => {
  const { client, sockets, scheduled } = makeClient();
  const taken: string[] = [];
  client.events = { onTakenOver: (r) => taken.push(r) };
  const p = client.connect();
  sockets[0]!.open();
  sockets[0]!.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const before = scheduled.length;
  sockets[0]!.readyState = 3;
  sockets[0]!.onclose?.({ code: WS_CLOSE_TAKEN_OVER, reason: "taken over by another client" });
  assert.deepEqual(taken, ["taken over by another client"]);
  assert.ok(client.takenOver);
  assert.equal(scheduled.length, before, "no backoff reconnect");
  // A fresh connect() takes it back.
  const p2 = client.connect();
  sockets[1]!.open();
  sockets[1]!.receive({ type: "welcome", sessionId: "s2", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p2;
  assert.ok(client.isConnected);
  assert.equal(client.takenOver, false);
});

/** A connected client with a real-order fake scheduler: tick(ms) runs what came due. */
async function litClient() {
  let now = 1000;
  let hidden = false;
  const due: Array<{ at: number; fn: () => void }> = [];
  const sock = new FakeSocket();
  const client = new LedMapperClient("ws://test/ws", {
    socketFactory: () => sock,
    now: () => now,
    schedule: (fn, ms) => void due.push({ at: now + ms, fn }),
    pageHidden: () => hidden,
    replyWatchdog: false,
  });
  const p = client.connect();
  sock.open();
  sock.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const statuses = (): number => sock.allSent().filter((m) => m.type === "get_status").length;
  const tick = async (ms: number): Promise<void> => {
    for (const end = now + ms; ; ) {
      due.sort((a, b) => a.at - b.at);
      if (due.length === 0 || due[0]!.at > end) {
        now = end;
        return;
      }
      const d = due.shift()!;
      now = Math.max(now, d.at);
      const before = statuses();
      d.fn();
      // The lamp answers (requests of one kind go out one at a time).
      if (statuses() > before) sock.receive({ type: "status", identified: 0, total: 0, lowParallax: 0 });
      await new Promise<void>((r) => setImmediate(r));
    }
  };
  return { client, sock, tick, statuses, hide: (h: boolean) => void (hidden = h) };
}

test("a running capture sends a small request once a minute, for as long as it runs", async () => {
  const { client, sock, tick, statuses, hide } = await litClient();
  await tick(5 * 60_000);
  assert.equal(statuses(), 0, "nothing lit, nothing sent");
  const m = client.startMapping(64);
  sock.receive({ type: "mapping_started", codeParams: CODE_PARAMS, patternClockEpoch: 0 });
  await m;
  assert.equal(client.litPattern, "mapping");
  await tick(LIT_KEEPALIVE_MS * 45);
  assert.equal(statuses(), 45, "past the lamp's 30 min limit without a tap");
  hide(true);
  await tick(LIT_KEEPALIVE_MS * 3);
  assert.equal(statuses(), 45, "not from a hidden page");
  hide(false);
  client.stopMappingNoSolve().catch(() => undefined);
  assert.equal(client.litPattern, null);
  await tick(LIT_KEEPALIVE_MS * 3);
  assert.equal(statuses(), 45, "and not after the stop");
});

test("an LED test keeps the lamp only while somebody is at it", async () => {
  const { client, sock, tick, statuses } = await litClient();
  const light = async (blocks: number): Promise<void> => {
    const p = client.setCountingPattern(blocks > 0 ? [{ start: 0, count: blocks, rgb: [1, 0, 0] }] : [], 0);
    sock.receive({ type: "counting_state", epochMs: 0 });
    await p;
  };
  await light(8);
  assert.equal(client.litPattern, "test");
  await tick(60 * 60_000);
  const left = statuses();
  assert.ok(left >= 4 && left <= 5, `an abandoned test falls silent after 5 min (${left})`);
  await light(8); // the next tap
  await tick(LIT_KEEPALIVE_MS * 2);
  assert.equal(statuses(), left + 2);
  await light(0);
  assert.equal(client.litPattern, null);
  await tick(LIT_KEEPALIVE_MS * 3);
  assert.equal(statuses(), left + 2);
});

test("a warm wss whose reconnects keep failing surfaces cert-trust (rotated cert)", async () => {
  // Reproduces the rename bug: renaming a device regenerates its self-signed
  // cert (FUG-83) and reboots it, so a client that HAD welcomed drops and then
  // can never re-handshake. It must not retry forever ("connecting (N)…") — after
  // warmRetryLimit failed reconnects it surfaces the trust affordance so the user
  // can re-accept the new cert.
  const saved = (globalThis as unknown as { location?: unknown }).location;
  (globalThis as unknown as { location: unknown }).location = { host: "app.test" };
  try {
    const sockets: FakeSocket[] = [];
    const scheduled: Array<() => void> = [];
    let trustNeeded = 0;
    const client = new LedMapperClient("wss://device.test/ws", {
      socketFactory: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      now: () => 1000,
      schedule: (fn) => {
        scheduled.push(fn);
      },
      warmRetryLimit: 3,
    });
    client.events = { onCertTrustNeeded: () => void trustNeeded++ };

    // Warm connect: open + welcome (everWelcomed = true).
    const p = client.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
    await p;
    assert.ok(client.isConnected);

    // The rename reboot drops the live socket — a single warm drop just reconnects.
    sockets[0]!.close();
    assert.equal(trustNeeded, 0, "one warm drop must not cry cert-trust yet");

    // Drive reconnects that never welcome (the rotated cert is untrusted). Each
    // round: fire the backoff to open the next socket, which the browser then
    // closes at the handshake. The 3rd such close hits warmRetryLimit.
    const fireLast = (): void => scheduled[scheduled.length - 1]!();
    fireLast(); // backoff -> connect() opens socket[1]
    sockets[1]!.close(); // fail #2
    assert.equal(trustNeeded, 0, "still retrying below the warm limit");
    fireLast(); // backoff -> connect() opens socket[2]
    const socketsBefore = sockets.length;
    sockets[2]!.close(); // fail #3 == warmRetryLimit

    assert.equal(trustNeeded, 1, "surfaced cert-trust after warmRetryLimit fails");
    // A once-welcomed client does not dead-end there (#444): the same failure is what
    // a device busy with another client, or a network drop, looks like. It keeps
    // retrying, but slowly (one attempt per GAVE_UP_RETRY_MS), and says so only once.
    assert.equal(sockets.length, socketsBefore, "no immediate reconnect");
    fireLast(); // the slow retry
    assert.equal(sockets.length, socketsBefore + 1, "one slow retry");
    sockets[sockets.length - 1]!.close();
    assert.equal(trustNeeded, 1, "the trust affordance is not re-announced every round");
    fireLast();
    const s = sockets[sockets.length - 1]!;
    s.open();
    s.receive({ type: "welcome", sessionId: "s-2", codeParams: CODE_PARAMS, solverBenchMs: null });
    assert.ok(client.isConnected, "reconnected by itself once the device answered again");
  } finally {
    (globalThis as unknown as { location?: unknown }).location = saved;
  }
});

test("the open-timeout is a no-op once welcomed", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  // Fire the queued open-timeout: connected, so it must NOT close the socket.
  scheduled[0]!();
  assert.ok(client.isConnected);
  assert.equal(s.readyState, 1);
});

test("syncClock keeps the min-RTT sample", async () => {
  const { client, sockets, setNow } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  setNow(2000);
  const syncP = client.syncClock(2);
  // Round 1: rtt 40, offset 500.
  let ping = s.lastSent();
  setNow(2040);
  s.receive({ type: "time_sync_pong", t0: ping["t0"], t1: 2520, t2: 2520 });
  await Promise.resolve();
  await Promise.resolve();
  // Round 2: rtt 10, offset 100.
  ping = s.lastSent();
  assert.equal(ping.type, "time_sync_ping");
  setNow(2050);
  s.receive({ type: "time_sync_pong", t0: ping["t0"], t1: 2145, t2: 2145 });
  const best = await syncP;
  assert.equal(best.rttMs, 10);
  assert.equal(best.offsetMs, 100);
  assert.equal(client.clock.toServerTime(3000), 3100);
});

/** A ServerMessage frame whose oneof arm is field `field` (length-delimited) carrying a
 * message with one string field: what a newer lamp's push (e.g. effect_saved, field 87)
 * looks like to an app built before that arm existed. */
function unknownArmFrame(field: number, text: string): Uint8Array {
  const varint = (n: number): number[] => {
    const out: number[] = [];
    while (n > 0x7f) {
      out.push((n & 0x7f) | 0x80);
      n >>>= 7;
    }
    out.push(n);
    return out;
  };
  const inner = [0x0a, ...varint(text.length), ...new TextEncoder().encode(text)];
  return new Uint8Array([...varint((field << 3) | 2), ...varint(inner.length), ...inner]);
}

// Apps already out there get pushes from newer firmware they have no arm for (#1933's
// effect_saved). LedMapperClient.parse() turns such a frame into null and onmessage drops it:
// no rejected request, no disconnect, and the reply it was waiting for still lands. The frame
// still counts as a sign of life for the watchdog (noteRx runs before parse).
test("a server message this app has no arm for is dropped, not an error", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const statusP = client.getStatus();
  s.onmessage?.({ data: unknownArmFrame(4000, "fx1") }); // an arm no build will have
  s.onmessage?.({ data: unknownArmFrame(4000, "fx1").buffer }); // ArrayBuffer, as a browser wss delivers
  s.receive({ type: "status", identified: 5, total: 64, lowParallax: 2 });
  assert.equal((await statusP).identified, 5);
  assert.equal(s.readyState, 1, "the session stays open");
});

test("start/stop/status/pattern request-response", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const startP = client.startMapping(64);
  assert.deepEqual(s.lastSent(), { type: "start_mapping", options: { ledCount: 64 } });
  s.receive({ type: "mapping_started", patternClockEpoch: 123.4, codeParams: CODE_PARAMS });
  assert.equal((await startP).patternClockEpoch, 123.4);

  const statusP = client.getStatus();
  s.receive({ type: "status", identified: 5, total: 64, lowParallax: 2 });
  assert.equal((await statusP).identified, 5);

  const patternP = client.getPattern();
  s.receive({ type: "pattern_state", active: true, patternClockEpoch: 123.4, codeParams: CODE_PARAMS });
  assert.equal((await patternP).active, true);

  const stopP = client.stopMapping();
  s.receive({ type: "result_ready", mapId: "m-9" });
  assert.equal((await stopP).mapId, "m-9");
});

test("getColorCorrection round-trips the device's applied gamma", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  // The read-back is a bare request; the device replies with the resolved
  // per-channel gamma + luminance it is applying (what set_color_correction
  // set). The proto fields are float32, so values chosen here are ones that
  // round-trip exactly through single precision (the device is f32-only too).
  const ccP = client.getColorCorrection();
  assert.deepEqual(s.lastSent(), { type: "get_color_correction" });
  s.receive({
    type: "color_correction_state",
    gammaR: 2,
    gammaG: 2.5,
    gammaB: 3,
    lumR: 700,
    lumG: 1200,
    lumB: 350,
  });
  const cc = await ccP;
  assert.equal(cc.type, "color_correction_state");
  assert.deepEqual([cc.gammaR, cc.gammaG, cc.gammaB], [2, 2.5, 3]);
  assert.deepEqual([cc.lumR, cc.lumG, cc.lumB], [700, 1200, 350]);
});

test("getFrameTiming drains the player's rendered-frame log", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const timingP = client.getFrameTiming();
  assert.deepEqual(s.lastSent(), { type: "get_frame_timing" });
  s.receive({
    type: "frame_timing",
    patternClockEpochMs: 1000,
    bitPeriodUs: 100000,
    cycleFrames: 8,
    dropped: 2,
    ticks: [
      { seq: 0, tMonoUs: 1000000 },
      { seq: 1, tMonoUs: 1101000 },
    ],
  });
  const ft = await timingP;
  assert.equal(ft.patternClockEpochMs, 1000);
  assert.equal(ft.dropped, 2);
  assert.equal(ft.ticks.length, 2);
  assert.deepEqual(ft.ticks[1], { seq: 1, tMonoUs: 1101000 });
});

test("a server error rejects the pending request", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const stopP = client.stopMapping();
  s.receive({ type: "error", code: "no_session", message: "no active capture session" });
  await assert.rejects(stopP, /no_session/);
});

test("detection batches survive a reconnect (M7 acceptance)", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  const s0 = sockets[0]!;
  s0.open();
  s0.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  client.sendDetections([det(1)]);
  assert.equal(s0.lastSent().type, "detections");

  // Socket dies; batches queued while down.
  s0.close();
  assert.ok(!client.isConnected);
  client.sendDetections([det(2)]);
  client.sendDetections([det(3)]);
  assert.equal(client.pendingBatchCount, 2);

  // connect() scheduled a (now-harmless, since welcomed) open-timeout; the
  // socket close scheduled the backoff reconnect. Fire the reconnect (latest).
  assert.equal(scheduled.length, 2);
  scheduled[scheduled.length - 1]!();
  const s1 = sockets[1]!;
  s1.open();
  s1.receive({ type: "welcome", sessionId: "s-2", codeParams: CODE_PARAMS, solverBenchMs: null });
  await Promise.resolve();

  const batches = s1
    .allSent()
    .filter((m) => m.type === "detections")
    .map((m) => (m["batch"] as DetectionRecord[]).map((d) => d.ledId));
  assert.deepEqual(batches, [[2], [3]]);
  assert.equal(client.pendingBatchCount, 0);
});

test("startMapping passes the negotiated config; configure renegotiates", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  // The client is the configuration authority (§7.1): the measured scene's
  // alphabet + rate ride along in start_mapping options.
  const startP = client.startMapping(64, { symbols: 4, bitPeriodMs: 200 });
  assert.deepEqual(s.lastSent(), {
    type: "start_mapping",
    options: { ledCount: 64, symbols: 4, bitPeriodMs: 200 },
  });
  s.receive({ type: "mapping_started", patternClockEpoch: 1.0, codeParams: CODE_PARAMS });
  await startP;

  // Mid-capture renegotiation: configure -> pattern_state with the new
  // epoch + params to rebuild the pipeline against.
  const cfgP = client.configure({ bitPeriodMs: 300 });
  assert.deepEqual(s.lastSent(), { type: "configure", options: { bitPeriodMs: 300 } });
  const newParams = { ...CODE_PARAMS, bitPeriodMs: 300 };
  s.receive({ type: "pattern_state", active: true, patternClockEpoch: 999.9, codeParams: newParams });
  const ps = await cfgP;
  assert.equal(ps.patternClockEpoch, 999.9);
  assert.equal(ps.codeParams.bitPeriodMs, 300);
});

test("exposure reports are fire-and-forget and dropped while disconnected", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const report = {
    tCaptureMs: 1.0,
    frameIntervalMs: 33.3,
    meanLuma: 0.05,
    p95Luma: 0.2,
    clipFrac: 0.001,
    blobCount: 30,
    detectorThreshold: 0.6,
    iso: null,
    exposureTimeMs: null,
    ambientIntensity: null,
  };
  client.sendExposureReport(report);
  assert.equal(s.lastSent().type, "exposure_report");
  // Nulls are proto-unset on the wire: decoded reports omit them.
  const { iso: _i, exposureTimeMs: _e, ambientIntensity: _a, ...present } = report;
  assert.deepEqual(s.lastSent()["report"], present);

  // Disconnected: reports are stale snapshots, not evidence — no queueing.
  const sentBefore = s.sent.length;
  s.close();
  client.sendExposureReport(report);
  assert.equal(s.sent.length, sentBefore);
});

test("getSolveStatus polls the final solve's progress", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const statusP = client.getSolveStatus();
  assert.deepEqual(s.lastSent(), { type: "get_solve_status" });
  s.receive({
    type: "solve_status",
    running: true,
    progress: 0.55,
    rmsPx: 3.2,
    leds: [{ id: 1, xyz: [0.1, 0.2, 0.3] }],
    trajectory: [[0, 0, 0], [0.1, 0, 0]],
  });
  const st = await statusP;
  assert.equal(st.running, true);
  assert.equal(st.progress, 0.55);
  assert.equal(st.leds![0]!.id, 1);
  assert.equal(st.trajectory!.length, 2);
});

test("welcome exposes the host solver benchmark score", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: 187.5 });
  await p;
  assert.equal(client.hostSolverBenchMs, 187.5);
});

test("stopMappingNoSolve stops without a host solve (solver placement)", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const stopP = client.stopMappingNoSolve();
  assert.deepEqual(s.lastSent(), { type: "stop_mapping", solveOnHost: false });
  s.receive({ type: "mapping_stopped", detections: 420, imuSamples: 360 });
  const stopped = await stopP;
  assert.equal(stopped.detections, 420);
  assert.equal(stopped.imuSamples, 360);
});

test("an unacknowledged stop is bounded, recycles the wedged link, and is re-delivered on reconnect", async () => {
  // Regression ("stop & finish" stuck until the device disconnects): a player
  // whose receive path has stalled keeps the socket OPEN but never answers. The
  // stop must not wait on that forever — it rejects after a bounded wait, the
  // wedged link is recycled, and the stop is re-sent once the device welcomes us
  // again so its mapping pattern actually stops.
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const before = scheduled.length;

  const stopP = client.stopMappingNoSolve();
  assert.deepEqual(s.lastSent(), { type: "stop_mapping", solveOnHost: false });
  assert.equal(scheduled.length, before + 1, "the stop arms a bounded wait");
  scheduled[before]!(); // the device never answered within the bound
  await assert.rejects(stopP, /timed out/);
  assert.equal(s.readyState, 3, "the silent link is recycled");
  assert.ok(client.stopPending, "the stop is still owed to the device");

  // The reconnect (scheduled by onclose) re-sends the stop after the welcome.
  scheduled[scheduled.length - 1]!();
  const s2 = sockets[1]!;
  s2.open();
  s2.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  assert.deepEqual(s2.lastSent(), { type: "stop_mapping", solveOnHost: false });
  s2.receive({ type: "mapping_stopped", detections: 0, imuSamples: 0 });
  await new Promise((r) => setImmediate(r));
  assert.ok(!client.stopPending, "delivered: nothing owed any more");
});

test("a re-delivered stop the device no longer needs (no_session) settles; a new capture cancels it", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const stopP = client.stopMappingNoSolve();
  scheduled[scheduled.length - 1]!();
  await assert.rejects(stopP, /timed out/);
  scheduled[scheduled.length - 1]!();
  const s2 = sockets[1]!;
  s2.open();
  s2.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  assert.equal(s2.lastSent().type, "stop_mapping");
  s2.receive({ type: "error", code: "no_session", message: "no active capture session" });
  await new Promise((r) => setImmediate(r));
  assert.ok(!client.stopPending, "the device has no capture to stop");

  // A pending stop is dropped by a new capture (it must not kill the new one).
  const stop2 = client.stopMappingNoSolve();
  scheduled[scheduled.length - 1]!();
  await assert.rejects(stop2, /timed out/);
  assert.ok(client.stopPending);
  scheduled[scheduled.length - 1]!();
  const s3 = sockets[2]!;
  s3.open();
  // startMapping before the welcome lands is not possible; emulate the user
  // starting a fresh capture right after reconnect instead.
  void client.startMapping(64).catch(() => undefined);
  assert.ok(!client.stopPending, "a new capture supersedes the owed stop");
});

test("submitMap uploads a phone-solved map and resolves on result_ready", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const map = {
    mapId: "phone-map-1",
    createdAt: "2026-07-09T00:00:00Z",
    units: "meters" as const,
    frame: "gravity_leveled" as const,
    ledCount: 2,
    leds: [
      { id: 0, xyz: [0.1, 0.2, 0.3] as [number, number, number], confidence: 0.9, nViews: 12, rmsReprojPx: 0.6, parallaxDeg: 21 },
    ],
    unmapped: [1],
    trajectory: [[0, 0, 0], [0.05, 0.01, -0.02]] as [number, number, number][],
    stats: { rmsReprojPxGlobal: 0.7, medianParallaxDeg: 19 },
  };
  const submitP = client.submitMap(map);
  const sent = s.lastSent() as { type: string; map: { mapId: string } };
  assert.equal(sent.type, "submit_map");
  assert.equal(sent.map.mapId, "phone-map-1");
  s.receive({ type: "result_ready", mapId: "phone-map-1" });
  const ack = await submitP;
  assert.equal(ack.mapId, "phone-map-1");
});

test("submitMap over wss shards a large map into UploadChunk windows the device can reassemble", async () => {
  // wss is the transport where a big TLS record OOMs the C6; the client shards
  // there (and only there). Drain all microtasks between windows so the awaited
  // per-window chunk_ack -> next-send chain settles.
  const tick = () => new Promise((r) => setImmediate(r));
  const sockets: FakeSocket[] = [];
  const client = new LedMapperClient("wss://device.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: () => {},
    coldRetryLimit: 1_000_000, // never give up on cert-trust during the test
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  // Big enough that the encoded submit_map exceeds CHUNK_BYTES (4096) -> many
  // windows.
  const leds = Array.from({ length: 200 }, (_, i) => ({
    id: i,
    xyz: [i * 0.001, i * 0.002, -i * 0.001] as [number, number, number],
    confidence: 0.9,
    nViews: 12,
    rmsReprojPx: 0.5,
    parallaxDeg: 10,
  }));
  const map = {
    mapId: "big-map",
    createdAt: "2026-07-09T00:00:00Z",
    units: "meters" as const,
    frame: "gravity_leveled" as const,
    ledCount: 200,
    leds,
    unmapped: [] as number[],
    trajectory: [] as [number, number, number][],
    stats: { rmsReprojPxGlobal: 0.7, medianParallaxDeg: 19 },
  };

  const submitP = client.submitMap(map);
  // The client sends one window, awaits its chunk_ack, then sends the next.
  for (let guard = 0; ; guard++) {
    assert.ok(guard < 100, "runaway window loop");
    await tick();
    const last = s.lastSent() as { type: string; last?: boolean; uploadId: number; seq: number };
    assert.equal(last.type, "upload_chunk");
    if (last.last === true) break;
    s.receive({ type: "chunk_ack", uploadId: last.uploadId, seq: last.seq });
  }
  s.receive({ type: "result_ready", mapId: "big-map" });
  assert.equal((await submitP).mapId, "big-map");

  // Every data frame was a window; seq is dense, kind is MAP, only the last is
  // flagged, and the reassembled payloads are byte-identical to the one-shot
  // submit_map frame the device would otherwise have received.
  const windows = s.allSent().filter((m) => m.type === "upload_chunk") as unknown as Array<{
    seq: number;
    last: boolean;
    kind: string;
    payload: string; // decodeClient leaves bytes fields as base64 (not fxb/manifest)
  }>;
  assert.ok(windows.length >= 2, "large map sharded into multiple windows");
  windows.forEach((w, i) => {
    assert.equal(w.seq, i);
    assert.equal(w.kind, "MAP");
    assert.equal(w.last, i === windows.length - 1);
  });
  const parts = windows.map((w) => Uint8Array.from(atob(w.payload), (c) => c.charCodeAt(0)));
  const acc = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of parts) {
    acc.set(b, o);
    o += b.length;
  }
  assert.deepEqual(acc, encodeClient({ type: "submit_map", map } as unknown as Parameters<typeof encodeClient>[0]));
});

test("submitEffect shards a large .fxb into EFFECT windows sized by uploadChunkBytes", async () => {
  // A compiled effect can exceed one window, and over BLE the whole-frame send
  // would blow the device's small per-frame cap — so submit_effect shards like
  // submit_map, at the (BLE-small) window size the client was configured with.
  const tick = () => new Promise((r) => setImmediate(r));
  const sockets: FakeSocket[] = [];
  const client = new LedMapperClient("wss://device.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: () => {},
    coldRetryLimit: 1_000_000,
    uploadChunkBytes: 256, // force multiple windows from a modest fxb
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const fxb = Uint8Array.from({ length: 1000 }, (_, i) => (i * 31) & 0xff);
  const submitP = client.submitEffect("fx-big", fxb, true);
  for (let guard = 0; ; guard++) {
    assert.ok(guard < 100, "runaway window loop");
    await tick();
    const last = s.lastSent() as { type: string; last?: boolean; uploadId: number; seq: number };
    assert.equal(last.type, "upload_chunk");
    if (last.last === true) break;
    s.receive({ type: "chunk_ack", uploadId: last.uploadId, seq: last.seq });
  }
  s.receive({ type: "result_ready", mapId: "fx-big" });
  assert.equal((await submitP).mapId, "fx-big");

  const windows = s.allSent().filter((m) => m.type === "upload_chunk") as unknown as Array<{
    seq: number;
    last: boolean;
    kind: string;
    payload: string;
    total?: number;
  }>;
  assert.ok(windows.length >= 4, "large effect sharded into several small windows");
  windows.forEach((w, i) => {
    assert.equal(w.seq, i);
    assert.equal(w.kind, "EFFECT");
    assert.equal(w.last, i === windows.length - 1);
  });
  const parts = windows.map((w) => Uint8Array.from(atob(w.payload), (c) => c.charCodeAt(0)));
  const acc = new Uint8Array(parts.reduce((n, b) => n + b.length, 0));
  let o = 0;
  for (const b of parts) {
    acc.set(b, o);
    o += b.length;
  }
  assert.deepEqual(
    acc,
    encodeClient({
      type: "submit_effect",
      effectId: "fx-big",
      fxb,
      activate: true,
    } as unknown as Parameters<typeof encodeClient>[0]),
  );
  // The first window names the whole frame's length (the player sizes one block to it),
  // the others don't.
  assert.equal(windows[0]!.total, acc.length);
  windows.slice(1).forEach((w) => assert.ok(!w.total, `window ${w.seq} carries no total`));
});

/** A connected client on a logical clock: `run(ms)` runs what is due, `unsent` is what the
 * socket still holds. */
async function uploadClient(uploadChunkBytes: number, uploadWindow?: { bytes: number; depth: number }) {
  const link = { slow: false, unsent: 0 };
  class Link extends FakeSocket {
    readonly uploadWindow = uploadWindow;
    get unsentBytes(): number {
      return link.unsent;
    }
    override send(data: string | Uint8Array): void {
      super.send(data);
      if (link.slow) link.unsent += data.length;
    }
  }
  let s!: Link;
  let now = 1000;
  let timers: Array<{ fn: () => void; at: number }> = [];
  const client = new LedMapperClient("wss://device.test/ws", {
    socketFactory: () => (s = new Link()),
    now: () => now,
    schedule: (fn, ms) => void timers.push({ fn, at: now + ms }),
    uploadChunkBytes,
  });
  const p = client.connect();
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const run = async (ms: number): Promise<void> => {
    for (const end = now + ms; now < end; ) {
      now += 500;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      for (const t of due) t.fn();
      await settleTasks();
    }
  };
  const count = (type: string): number => s.allSent().filter((m) => m.type === type).length;
  const pong = (): void => {
    const ping = s.allSent().filter((m) => m.type === "time_sync_ping").at(-1)!;
    s.receive({ type: "time_sync_pong", t0: ping["t0"], t1: 1, t2: 1 });
  };
  return { client, s, link, run, count, pong };
}
const settleTasks = () => new Promise((r) => setImmediate(r));
/** Its error once it fails; undefined while it is pending or after it succeeded. */
function failure(p: Promise<unknown>): { readonly error: unknown } {
  let error: unknown;
  p.catch((e: unknown) => (error = e));
  return {
    get error() {
      return error;
    },
  };
}
const FXB = new Uint8Array(900);

test("an effect the lamp never answers fails with what to do, and the link stays", async () => {
  const { client, s, run } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await run(UPLOAD_REPLY_TIMEOUT_MS - 1000);
  assert.ok(!f.error);
  await run(2000);
  const e = f.error;
  assert.ok(e instanceof UploadUnansweredError && e instanceof RequestTimeoutError);
  assert.equal(e.mesh, false);
  assert.match(e.message, /didn't answer.*Try again.*restart the lamp.*simpler effect/);
  assert.equal(s.lastSent().type, "time_sync_ping", "is the lamp gone, or only silent?");
  assert.ok(client.isConnected);
  client.close();
});

test("an upload that still moves is never given up on, however long it takes", async () => {
  const { client, s, link, run } = await uploadClient(8192);
  link.slow = true;
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await settleTasks();
  assert.ok(link.unsent > 900);
  // 5 bytes a second: the last one leaves after three minutes.
  for (; link.unsent > 0; link.unsent = Math.max(0, link.unsent - 5)) await run(1000);
  assert.ok(!f.error);
  assert.equal(s.readyState, 1, "nor is its link recycled");
  // The clock runs from the last byte.
  await run(UPLOAD_REPLY_TIMEOUT_MS - 2000);
  assert.ok(!f.error);
  await run(4000);
  assert.ok(f.error instanceof UploadUnansweredError);
  client.close();
});

test("sliders moved during an unanswered upload don't put its end off", async () => {
  const { client, link, run } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  for (let t = 0; t <= UPLOAD_REPLY_TIMEOUT_MS; t += 1000) {
    client.setUniforms([{ slot: 0, value: [t] }]);
    link.unsent = t % 2000 === 0 ? 0 : 40;
    await run(1000);
  }
  assert.ok(f.error instanceof Error);
  client.close();
});

test("pipelined windows on a weak link: slow is fine, standing still is not", async () => {
  const { client, s, link, run, count } = await uploadClient(256, { bytes: 256, depth: 4 });
  link.slow = true;
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await settleTasks();
  assert.ok(count("upload_chunk") >= 3);
  // 20 bytes a second, each window acked once it is through; the last one never is.
  const chunks = s.allSent().filter((m) => m.type === "upload_chunk");
  const each = link.unsent / chunks.length;
  let acked = 0;
  for (; link.unsent > 0; link.unsent = Math.max(0, link.unsent - 20)) {
    await run(1000);
    if (acked < chunks.length - 1 && link.unsent < each * (chunks.length - 1 - acked)) {
      s.receive({ type: "chunk_ack", uploadId: chunks[acked]!["uploadId"], seq: acked++ });
    }
  }
  assert.equal(acked, chunks.length - 1);
  assert.ok(!f.error);
  assert.equal(s.readyState, 1, "the reply watchdog waits too");
  await run(UPLOAD_REPLY_TIMEOUT_MS + 2000);
  assert.ok(f.error instanceof UploadUnansweredError);
  client.close();
});

test("a sharded effect fails when a window gets no answer", async () => {
  const { client, s, run } = await uploadClient(256);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await settleTasks();
  assert.equal(s.lastSent().type, "upload_chunk");
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  assert.ok(f.error instanceof UploadUnansweredError);
  client.close();
});

test("a whole-mesh effect that gets no answer says it may not have reached the fixtures", async () => {
  const { client, s, run } = await uploadClient(8192);
  client.setMeshAll(true);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await settleTasks();
  assert.equal(s.lastSent().type, "mesh_send");
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  const e = f.error;
  assert.ok(e instanceof UploadUnansweredError && e.mesh);
  assert.match(e.message, /may not have reached your fixtures/);
  let late: unknown;
  void e.late.then((r) => (late = r.mapId));
  s.receive({ type: "result_ready", mapId: "fx-a" });
  await settleTasks();
  assert.equal(late, "fx-a");
  client.close();
});

test("an answer after the deadline takes the failure back, and no other request gets it", async () => {
  const { client, s, run } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  let late: unknown;
  void (f.error as UploadUnansweredError).late.then((r) => (late = r.mapId));
  let map: unknown;
  void client.submitMap({ leds: [] } as unknown as Parameters<typeof client.submitMap>[0]).then((r) => (map = r.mapId), () => undefined);
  await settleTasks();
  s.receive({ type: "result_ready", mapId: "fx-a" });
  await settleTasks();
  assert.equal(late, "fx-a");
  assert.equal(map, undefined);
  s.receive({ type: "result_ready", mapId: "map-1" });
  await settleTasks();
  assert.equal(map, "map-1");
  client.close();
});

test("a second try waits until the lamp is done with the first, then sends", async () => {
  const { client, s, run, count, pong } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  assert.ok(f.error);
  // Another program under the same id: the first one's answer must not pass for this one's.
  const edited = client.submitEffect("fx-a", new Uint8Array(901), true);
  let done = false;
  void edited.then(() => (done = true));
  await run(1000);
  assert.equal(count("submit_effect"), 1, "still loading the first, for all we know");
  s.receive({ type: "result_ready", mapId: "fx-a" });
  pong();
  await settleTasks();
  assert.equal(done, false);
  assert.equal(count("submit_effect"), 2);
  s.receive({ type: "result_ready", mapId: "fx-a" });
  assert.equal((await edited).mapId, "fx-a");
  client.close();
});

test("a second try of the same effect takes the first one's late answer and sends nothing", async () => {
  const { client, s, run, count, pong } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  assert.ok(f.error);
  const again = client.submitEffect("fx-a", FXB, true);
  await settleTasks();
  s.receive({ type: "result_ready", mapId: "fx-a" });
  pong();
  assert.equal((await again).mapId, "fx-a");
  assert.equal(count("submit_effect"), 1);
  client.close();
});

test("a second try after an upload the lamp dropped is sent as usual", async () => {
  const { client, s, run, count, pong } = await uploadClient(8192);
  const f = failure(client.submitEffect("fx-a", FXB, true));
  await run(UPLOAD_REPLY_TIMEOUT_MS + 1000);
  assert.ok(f.error);
  const again = client.submitEffect("fx-a", FXB, true);
  await settleTasks();
  pong();
  await settleTasks();
  assert.equal(count("submit_effect"), 2);
  s.receive({ type: "result_ready", mapId: "fx-a" });
  await again;
  client.close();
});

test("a map upload keeps waiting for its answer", async () => {
  const { client, run } = await uploadClient(8192);
  const f = failure(client.submitMap({ leds: [] } as unknown as Parameters<typeof client.submitMap>[0]));
  await run(3 * UPLOAD_REPLY_TIMEOUT_MS);
  assert.ok(!f.error);
  client.close();
});

test("certApprovalUrl points cross-origin wss targets at the player origin", () => {
  const page = { host: "ledmapper.pages.dev" };
  // Hosted-app flow: the player's origin is the certificate-approval stop.
  assert.equal(
    certApprovalUrl("wss://esp32.local/ws", page),
    "https://esp32.local/",
  );
  assert.equal(
    certApprovalUrl("wss://192.168.1.20:8443/ws", page),
    "https://192.168.1.20:8443/",
  );
  // Same-origin: loading the page already took the approval.
  assert.equal(certApprovalUrl("wss://ledmapper.pages.dev/ws", page), null);
  // Non-wss targets have no certificate to approve; garbage is not a URL.
  assert.equal(certApprovalUrl("ws://esp32.local/ws", page), null);
  assert.equal(certApprovalUrl("not a url", page), null);
});

test("getHardwareConfig rejects with RequestTimeoutError when the firmware never answers", async () => {
  // Re-investigation of the "firmware doesn't report hardware config" note: a
  // matching c6/c3 build ALWAYS replies to get_hardware_config, so no reply means
  // firmware too old for the protocol (or a wedged link). Without a deadline the
  // request hangs forever and the empty-state note sticks silently; the timeout
  // turns that into a distinguishable rejection.
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const p = client.getHardwareConfig();
  p.catch(() => undefined); // avoid an unhandled rejection before we fire the timer
  assert.ok(scheduled.length >= 1, "the request scheduled a timeout");
  // The request timeout is the most-recently scheduled callback.
  scheduled[scheduled.length - 1]!();
  await assert.rejects(p, (e: unknown) => e instanceof RequestTimeoutError);
});

test("a reply before the deadline resolves; the later timeout fires harmlessly", async () => {
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const p = client.getHardwareConfig();
  s.receive({
    type: "hardware_config_state",
    channels: [{ channel: 0, gpio: 20, ledType: "ws281x", colorOrder: "GRB" }],
  });
  const st = (await p) as unknown as { channels: unknown[] };
  assert.equal(st.channels.length, 1);
  // Firing the now-stale timeout must be a no-op (first settle wins): no throw,
  // no second rejection.
  scheduled[scheduled.length - 1]!();
});

test("sensor_state RPCs queue instead of rejecting: a set_sensor_mount during a get_sensors poll is sent", async () => {
  // Regression (Calibrate IMU "accepted but not calibrated"): the screen polled
  // get_sensors at 5 Hz, and request() is single-flight per reply type, so a
  // set_sensor_mount issued while a poll was in flight rejected with "request
  // already pending for sensor_state" BEFORE it was sent — the save was lost.
  const { client, sockets } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const poll = client.getSensors();
  const write = client.setSensorMount([1, 0, 0, 0], { residualDeg: 0.5, poses: 3, yawResolved: true, atMs: 5000 });
  await Promise.resolve();
  assert.deepEqual(
    s.allSent().filter((m) => m.type !== "hello").map((m) => m.type),
    ["get_sensors"],
    "one at a time",
  );
  s.receive({ type: "sensor_state", status: "SENSOR_STATUS_RUNNING" });
  await poll;
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(s.lastSent().type, "set_sensor_mount", "the write goes out after the poll's reply");
  s.receive({ type: "sensor_state", status: "SENSOR_STATUS_RUNNING", calibrationSeq: 1 });
  const st = await write;
  assert.equal(st.calibrationSeq, 1);
});

test("a lost sensor_state reply times out instead of wedging every later sensor request", async () => {
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const n0 = scheduled.length;
  const lost = client.getSensors();
  lost.catch(() => undefined);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(s.lastSent().type, "get_sensors");
  assert.ok(scheduled.length > n0, "the sensor request scheduled a deadline");
  // The reply never comes: fire the request deadline (the latest callback).
  scheduled[scheduled.length - 1]!();
  await assert.rejects(lost, (e: unknown) => e instanceof RequestTimeoutError);
  const next = client.getSensors();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(s.allSent().filter((m) => m.type === "get_sensors").length, 2, "the next poll is sent");
  s.receive({ type: "sensor_state", status: "SENSOR_STATUS_RUNNING" });
  assert.equal((await next).status, "SENSOR_STATUS_RUNNING");
});

test("a timed-out effect poll releases the uniform reply slot for the editor", async () => {
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const socket = sockets[0]!;
  socket.open();
  socket.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const poll = client.getEffectUniforms(undefined, 0, 1500);
  const timeout = assert.rejects(poll, RequestTimeoutError);
  scheduled.at(-1)!();
  await timeout;

  const editor = client.getEffectUniforms("fx-editor");
  assert.equal(socket.lastSent().type, "get_effect_uniforms");
  socket.receive({ type: "effect_uniforms", effectId: "fx-editor", manifest: new Uint8Array(), current: [] });
  assert.equal((await editor).effectId, "fx-editor");
});

// -- reconnecting while a caller waits for the device (OTA handoff / install) ----------

/** A warm cert-trust client (cross-origin wss) with recorded backoff delays. */
function trustClient(warmRetryLimit = 4) {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const events = { trustNeeded: 0 };
  const client = new LedMapperClient("wss://device.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: (fn, ms) => {
      scheduled.push({ fn, ms });
    },
    warmRetryLimit,
  });
  client.events = { onCertTrustNeeded: () => void events.trustNeeded++ };
  return { client, sockets, scheduled, events };
}

const LOADER_WELCOME = {
  type: "welcome",
  sessionId: "loader",
  codeParams: CODE_PARAMS,
  solverBenchMs: null,
  ota: { mode: "MODE_LOADER" },
};

async function withLocation(fn: () => Promise<void>): Promise<void> {
  const saved = (globalThis as unknown as { location?: unknown }).location;
  (globalThis as unknown as { location: unknown }).location = { host: "app.test" };
  try {
    await fn();
  } finally {
    (globalThis as unknown as { location?: unknown }).location = saved;
  }
}

test("while a caller waits for the device, a warm cert-trust client never gives up", async () => {
  // The web OTA bug: the app -> loader handoff (reboot + Wi-Fi join + TLS load) took
  // longer than the warm budget (4 failed reconnects), the client fell into the
  // cert-trust give-up, and nothing reconnected again — "Restarting into the
  // updater…" forever. While waitForWelcome is pending it must keep retrying, at a
  // short capped backoff, and pick the device up when it's back.
  await withLocation(async () => {
    const { client, sockets, scheduled, events } = trustClient(4);
    const p = client.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: "welcome", sessionId: "app", codeParams: CODE_PARAMS, solverBenchMs: null });
    await p;
    const back = client.waitForWelcome((w) => (w as unknown as { ota?: { mode?: string } }).ota?.mode === "MODE_LOADER", 180_000);
    client.expectRestart(); // the device answered REBOOTING: drop the soon-half-open socket
    // 12 failed reconnects (3x the warm budget): each = backoff, then open-timeout.
    for (let i = 0; i < 12; i++) {
      const backoff = scheduled[scheduled.length - 1]!;
      assert.ok(backoff.ms <= 2000, `awaited backoff is capped (${backoff.ms} ms)`);
      backoff.fn(); // -> connect(): a new socket + its open-timeout
      scheduled[scheduled.length - 1]!.fn(); // open-timeout closes it unwelcomed
    }
    assert.equal(events.trustNeeded, 0, "no cert-trust give-up while awaited");
    scheduled[scheduled.length - 1]!.fn(); // one more backoff -> the loader is up
    const s = sockets[sockets.length - 1]!;
    s.open();
    s.receive(LOADER_WELCOME);
    const w = await back;
    assert.equal((w as unknown as { ota: { mode: string } }).ota.mode, "MODE_LOADER");
    assert.ok(client.isConnected);
  });
});

test("once nobody waits, the cert-trust give-up applies again", async () => {
  await withLocation(async () => {
    const { client, sockets, scheduled, events } = trustClient(3);
    const p = client.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: "welcome", sessionId: "app", codeParams: CODE_PARAMS, solverBenchMs: null });
    await p;
    sockets[0]!.close(); // fail #1 (no waiter)
    for (let i = 0; i < 2; i++) {
      scheduled[scheduled.length - 1]!.fn();
      sockets[sockets.length - 1]!.close();
    }
    assert.equal(events.trustNeeded, 1, "the rotated-cert give-up still works");
  });
});

test("waitForWelcome restarts a client that had already given up", async () => {
  await withLocation(async () => {
    const { client, sockets, scheduled, events } = trustClient(2);
    const p = client.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: "welcome", sessionId: "app", codeParams: CODE_PARAMS, solverBenchMs: null });
    await p;
    sockets[0]!.close();
    scheduled[scheduled.length - 1]!.fn();
    sockets[sockets.length - 1]!.close(); // fail #2 -> give up
    assert.equal(events.trustNeeded, 1);
    const n = sockets.length;
    const back = client.waitForWelcome(() => true, 60_000);
    const kick = scheduled.find((x, i) => i >= scheduled.length - 2 && x.ms === 0);
    assert.ok(kick, "an immediate reconnect is scheduled");
    kick.fn();
    assert.equal(sockets.length, n + 1);
    sockets[n]!.open();
    sockets[n]!.receive(LOADER_WELCOME);
    await back;
  });
});

test("expectRestart drops a socket that looks open so the reconnect starts now", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  sockets[0]!.open();
  sockets[0]!.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const before = scheduled.length;
  client.expectRestart();
  assert.equal(sockets[0]!.readyState, 3, "closed");
  assert.equal(client.isConnected, false);
  assert.equal(scheduled.length, before + 1, "a backoff reconnect is scheduled");
});

test("after a storage reset the app drops the link itself: the lamp's restart closes nothing", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  sockets[0]!.open();
  sockets[0]!.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const reset = client.resetStorage();
  sockets[0]!.receive({ type: "storage_info", unavailable: true });
  await reset;
  assert.equal(client.isConnected, true, "the reply arrived; the lamp is clearing its storage");
  scheduled[scheduled.length - 1]!();
  assert.equal(client.isConnected, false);
  scheduled[scheduled.length - 1]!(); // the backoff
  assert.equal(sockets.length, 2, "it dials again");
});

test("an explicit connect() cancels a pending backoff reconnect (no duplicate socket)", async () => {
  const { client, sockets, scheduled } = makeClient();
  const p = client.connect();
  sockets[0]!.open();
  sockets[0]!.receive({ type: "welcome", sessionId: "s", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  sockets[0]!.close(); // schedules a backoff reconnect
  const backoff = scheduled[scheduled.length - 1]!;
  void client.connect().catch(() => undefined); // the user reconnects by hand
  const n = sockets.length;
  backoff(); // the stale backoff fires
  assert.equal(sockets.length, n, "no second socket");
});

test("a waitForWelcome that times out rejects with RequestTimeoutError", async () => {
  const { client, scheduled } = makeClient();
  const p = client.waitForWelcome(() => true, 5000);
  scheduled[scheduled.length - 1]!();
  await assert.rejects(p, (e: unknown) => e instanceof RequestTimeoutError);
});

test("an error with only ota_chunks pending fails the oldest chunk (a P4 front end's busy)", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const a = client.otaChunk(0, new Uint8Array([1]));
  const b = client.otaChunk(1, new Uint8Array([2]));
  s.receive({ type: "error", code: "busy", message: "the player is busy; try again" });
  await assert.rejects(a, (e: unknown) => e instanceof ServerErrorReply && e.code === "busy");
  s.receive({ type: "ota_status", state: "STATE_RECEIVING", offset: 2 });
  assert.equal((await b).offset, 2);
});

test("pipelined otaChunk calls are answered first-in first-out", async () => {
  const { client, sockets } = makeClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  // Three chunks out before any reply (the old single-flight request() refused the 2nd).
  const a = client.otaChunk(0, new Uint8Array([1]));
  const b = client.otaChunk(1, new Uint8Array([2]));
  const c = client.otaChunk(2, new Uint8Array([3]));
  assert.deepEqual(
    s.allSent().filter((m) => m.type === "ota_chunk").map((m) => m["offset"] ?? 0),
    [0, 1, 2],
  );
  for (const off of [1, 2, 3]) s.receive({ type: "ota_status", state: "STATE_RECEIVING", offset: off });
  assert.deepEqual(
    (await Promise.all([a, b, c])).map((r) => r.offset),
    [1, 2, 3],
  );
});

test("a flow-controlled transport's uploads keep several windows in flight, acked in order", async () => {
  // SocketLike.uploadWindow (BLE writes without response): `depth` windows of `bytes` go
  // out before the first ack; each ack lets one more go; the last waits for every ack.
  const tick = () => new Promise((r) => setImmediate(r));
  class WindowedSocket extends FakeSocket {
    uploadWindow = { bytes: 300, depth: 3 };
  }
  const sockets: WindowedSocket[] = [];
  const client = new LedMapperClient("ble://dev", {
    socketFactory: () => {
      const s = new WindowedSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: () => {},
    coldRetryLimit: 1_000_000,
    uploadChunkBytes: 1024, // the legacy size: ignored on a windowed transport
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;

  const fxb = Uint8Array.from({ length: 1400 }, (_, i) => (i * 7) & 0xff);
  const submitP = client.submitEffect("fx-pipe", fxb, true);
  const chunks = () =>
    s.allSent().filter((m) => m.type === "upload_chunk") as unknown as Array<{
      uploadId: number;
      seq: number;
      last: boolean;
      payload: string;
    }>;
  await tick();
  assert.equal(chunks().length, 3, "three windows before any ack");
  for (const w of chunks()) assert.ok(atob(w.payload).length <= 300);
  const id = chunks()[0]!.uploadId;
  s.receive({ type: "chunk_ack", uploadId: id, seq: 0 });
  await tick();
  assert.equal(chunks().length, 4, "one ack, one more window");
  // Ack the rest as they come; the last window waits until every earlier one is acked.
  for (let guard = 0; ; guard++) {
    assert.ok(guard < 50, "runaway");
    const all = chunks();
    const lastSent = all[all.length - 1]!;
    if (lastSent.last) break;
    const acked = new Set<number>([0]);
    for (let seq = 1; seq <= lastSent.seq; seq++) {
      if (acked.has(seq)) continue;
      s.receive({ type: "chunk_ack", uploadId: id, seq });
      acked.add(seq);
      await tick();
    }
  }
  s.receive({ type: "result_ready", mapId: "fx-pipe" });
  assert.equal((await submitP).mapId, "fx-pipe");
  const all = chunks();
  all.forEach((w, i) => assert.equal(w.seq, i));
});

test("a pipelined upload fails on an out-of-order ack and on a device error", async () => {
  const tick = () => new Promise((r) => setImmediate(r));
  class WindowedSocket extends FakeSocket {
    uploadWindow = { bytes: 200, depth: 4 };
  }
  const sockets: WindowedSocket[] = [];
  const client = new LedMapperClient("ble://dev", {
    socketFactory: () => {
      const s = new WindowedSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: () => {},
    coldRetryLimit: 1_000_000,
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  const fxb = new Uint8Array(1500);
  const a = client.submitEffect("fx-a", fxb, true);
  await tick();
  const first = s.allSent().find((m) => m.type === "upload_chunk") as unknown as { uploadId: number };
  s.receive({ type: "chunk_ack", uploadId: first.uploadId, seq: 1 }); // seq 0 expected
  await assert.rejects(a, /chunk_ack mismatch/);
  const b = client.submitEffect("fx-b", fxb, true);
  await tick();
  s.receive({ type: "error", code: "upload_failed", message: "no room" });
  await assert.rejects(b, /upload_failed/);
});

test("a P4 lamp whose player failed to start: said once, and asked again until it is up", async () => {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const failed: string[] = [];
  const c = new LedMapperClient("wss://lamp/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: (fn, ms) => void scheduled.push({ fn, ms }),
  });
  c.events = { onPlayerFailed: (m) => void failed.push(m) };
  void c.connect().catch(() => {});
  const s = sockets[0]!;
  s.open();
  const down = { type: "error", code: "player_failed", message: "the player (P4) did not start" } as ServerMessage;
  s.receive(down);
  scheduled.find((x) => x.ms === HELLO_RETRY_MS)!.fn();
  s.receive(down);
  assert.deepEqual(failed, ["the player (P4) did not start"]);
  assert.equal(s.allSent().filter((m) => m.type === "hello").length, 2, "hello again on the same session");
  assert.equal(sockets.length, 1);
});

test("a lamp too busy for hello is asked again on the same connection", async () => {
  const sockets: FakeSocket[] = [];
  const scheduled: Array<{ fn: () => void; ms: number }> = [];
  const c = new LedMapperClient("ble:lamp", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: (fn, ms) => void scheduled.push({ fn, ms }),
  });
  const up = c.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "error", code: "busy", message: "busy, try again" } as ServerMessage);
  scheduled.find((x) => x.ms === HELLO_RETRY_MS)!.fn();
  assert.equal(s.allSent().filter((m) => m.type === "hello").length, 2);
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await up;
  assert.equal(sockets.length, 1, "no new connection");
});

test("a mesh_admin sent while a get_mesh waits for its answer is queued and sent, not refused", async () => {
  // Regression (mesh_app_e2e eject, train 1225-409): the Mesh section polls get_mesh every
  // 3 s, and a `mesh` reply carries no request id, so the client allowed one such request
  // at a time and REFUSED (never sent) a second: a Remove confirmed while the poll waited
  // for its answer failed with "request already pending for mesh" and the fixture stayed
  // in the mesh. Now they take turns.
  const { client, sockets } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const sentOf = (type: string) => s.allSent().filter((m) => m.type === type);

  const flush = () => new Promise((r) => setImmediate(r));
  const poll = client.getMesh();
  await flush();
  assert.equal(sentOf("get_mesh").length, 1);
  const eject = client.meshAdmin({ eject: { node: 0xf54c, keyHash: new Uint8Array(8).fill(7) } });
  const after = client.getMesh();
  await flush();
  // Queued, not refused: nothing more on the wire until the poll is answered.
  assert.equal(sentOf("mesh_admin").length, 0);

  s.receive({ type: "mesh", state: { on: true, member: true, node: 1 } });
  assert.equal((await poll).node, 1);
  await new Promise((r) => setImmediate(r));
  const admin = sentOf("mesh_admin");
  assert.equal(admin.length, 1, "the eject reaches the fixture once the poll is answered");
  assert.equal(((admin[0] as unknown as { eject: { node: number } }).eject).node, 0xf54c);
  assert.equal(sentOf("get_mesh").length, 1, "the next poll waits for the eject's answer");

  // Each answer goes to the request it belongs to, in order.
  s.receive({ type: "mesh", admin: { value: 5 } });
  assert.equal((await eject).value, 5);
  await new Promise((r) => setImmediate(r));
  assert.equal(sentOf("get_mesh").length, 2);
  s.receive({ type: "mesh", state: { on: true, member: true, node: 2 } });
  assert.equal((await after).node, 2);
});

test("a queued mesh request still goes out after the one before it times out", async () => {
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });

  const poll = client.getMesh(5000);
  const eject = client.meshAdmin({ eject: { node: 3, keyHash: new Uint8Array(8) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(s.allSent().filter((m) => m.type === "mesh_admin").length, 0);
  // The poll's answer never comes: its timeout fires (logical time, no wall clock).
  for (const fn of scheduled.splice(0)) fn();
  await assert.rejects(poll);
  await new Promise((r) => setImmediate(r));
  assert.equal(s.allSent().filter((m) => m.type === "mesh_admin").length, 1);
  s.receive({ type: "mesh", admin: { value: 6 } });
  assert.equal((await eject).value, 6);
});

test("a sensor setup tapped while a driver_state poll waits goes out after it, never refused", async () => {
  // Regression (Sensors page): it polls get_driver_state every 0.8 s, and a driver_state
  // reply carries no request id, so a submit_driver sent while a poll waited for its answer
  // failed with "request already pending for driver_state" and never reached the lamp.
  const { client, sockets } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const sentOf = (type: string) => s.allSent().filter((m) => m.type === type);
  const flush = () => new Promise((r) => setImmediate(r));

  const poll = client.getDriverState();
  await flush();
  assert.equal(client.driverBusy, true);
  const setup = client.submitDriver(new Uint8Array([1, 2, 3]), 10);
  await flush();
  assert.equal(sentOf("submit_driver").length, 0, "waits for the poll's answer");

  s.receive({ type: "driver_state", running: false });
  assert.equal((await poll).running, false);
  await flush();
  assert.equal(sentOf("submit_driver").length, 1, "the setup reaches the lamp");
  s.receive({ type: "driver_state", running: true });
  assert.equal((await setup).running, true);
  await flush();
  assert.equal(client.driverBusy, false);
});

test("a sensor setup the lamp never answers fails after DRIVER_SETUP_TIMEOUT_MS", async () => {
  // Regression: submit_driver waited with no deadline, so "Setting up…" stayed until the
  // connection dropped when the lamp stayed silent.
  const { client, sockets, scheduled } = makeClient();
  void client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  scheduled.length = 0;
  const setup = client.submitDriver(new Uint8Array([1]), 10);
  await new Promise((r) => setImmediate(r));
  assert.ok(scheduled.length > 0, "the setup has a deadline");
  for (const fn of scheduled.splice(0)) fn();
  await assert.rejects(
    setup,
    (e: unknown) => e instanceof RequestTimeoutError && e.timeoutMs === DRIVER_SETUP_TIMEOUT_MS,
  );
  // The lane is free again: the next request goes out at once.
  void client.getDriverState().catch(() => {});
  await new Promise((r) => setImmediate(r));
  assert.equal(s.allSent().filter((m) => m.type === "get_driver_state").length, 1);
});
