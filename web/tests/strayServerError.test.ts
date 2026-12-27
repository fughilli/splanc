/**
 * The phone must never lose control of a working lamp over one refused change (field P4
 * mesh, 1.19.3: "the phone drops its connection while I move a slider").
 *
 * A server `error` nobody awaited is the answer to a fire-and-forget message: a slider batch
 * a busy mesh refused (MESH_SEND_BUSY), a set_uniforms racing an effect change, a P4 front
 * end answering player_unavailable for a moment. Two things went wrong with it:
 *  - the app set the connection state to "error" until the next reconnect, and every
 *    screen that needs a "connected" lamp hid its controls, although the socket was fine;
 *  - a refused whole-mesh slider batch rejected whichever request happened to be in flight
 *    (a uniforms read, an OTA status poll, whose failure drops the socket).
 */

import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { installFakeDom } from "./fakeDom";

installFakeDom();
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
after(() => mock.timers.reset());

import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, MeshSendRefused, type SocketLike } from "../src/net/client";
import { decodeClient, encodeServer } from "../src/net/proto";
import { appState } from "../src/ui/app/state";
import { STRAY_ERROR_TOAST_MS, strayErrorNotice } from "../src/ui/app/strayError";
import { FakeLan, clearOverlays, settle, toasts } from "./deviceFakes";

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown };
/** `p` settled, as a value (never rejects), so a test can assert on how it ended. */
function outcome<T>(p: Promise<T>): Promise<Settled<T>> {
  return p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

type Sent = { type: string } & Record<string, unknown>;

class FakeSocket implements SocketLike {
  readyState = 0;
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
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    if (!(data instanceof Uint8Array)) throw new Error("expected binary frame");
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
  last(): Sent {
    return decodeClient(this.sent[this.sent.length - 1]!) as unknown as Sent;
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };

async function meshClient(): Promise<{ client: LedMapperClient; s: FakeSocket; strays: string[] }> {
  const sockets: FakeSocket[] = [];
  const strays: string[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => 1000,
    schedule: () => {},
  });
  client.events = { onServerError: (code: string) => strays.push(code) };
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  client.setMeshAll(true);
  return { client, s, strays };
}

test("a refused whole-mesh slider batch fails no unrelated request in flight", async () => {
  const { client, s, strays } = await meshClient();
  const read = outcome(client.getEffectUniforms());
  assert.equal(s.last().type, "get_effect_uniforms", "a read goes to this fixture directly");
  client.setUniforms([{ slot: 1, value: [0.5] }]);
  const slider = s.last();
  assert.equal(slider.type, "mesh_send", "the slider batch goes to the whole mesh");
  // The gateway's mesh queue is full: it refuses the batch (nothing awaits its reply). The
  // app sends it again in a moment (meshBusyResend.test.ts): nothing to tell the user.
  s.receive({ type: "mesh", result: { opId: slider["opId"], error: "MESH_SEND_BUSY" } });
  await settle();
  assert.deepEqual(strays, [], "a busy refusal is re-sent, not reported");
  // ...and the read still gets its own answer.
  s.receive({ type: "effect_uniforms", effectId: "rain" });
  const r = await read;
  assert.equal(r.ok, true, `the read was failed by the slider's refusal: ${JSON.stringify(r)}`);
});

test("a refused awaited whole-mesh request still fails its own caller", async () => {
  const { client, s, strays } = await meshClient();
  const play = outcome(client.setEffect("rain"));
  const wrapped = s.last();
  assert.equal(wrapped.type, "mesh_send");
  client.setUniforms([{ slot: 1, value: [0.5] }]);
  const slider = s.last();
  // The slider's refusal first: setEffect keeps waiting (the slider batch is re-sent).
  s.receive({ type: "mesh", result: { opId: slider["opId"], error: "MESH_SEND_BUSY" } });
  await settle();
  // Then setEffect's own: it fails, with the mesh's reason.
  s.receive({ type: "mesh", result: { opId: wrapped["opId"], error: "MESH_SEND_BUSY" } });
  const r = await play;
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.error instanceof MeshSendRefused, "setEffect rejects with the mesh refusal");
  assert.deepEqual(strays, [], "the awaited refusal went to its caller, the slider's is re-sent");
});

test("toasts for unawaited errors are rate-limited", () => {
  const a = strayErrorNotice("mesh", "the mesh is busy, try again", 10_000, 0);
  assert.equal(a.toast, "That change didn't go through: the mesh is busy, try again");
  const b = strayErrorNotice("mesh", "busy", 10_000 + STRAY_ERROR_TOAST_MS - 1, a.toastAt);
  assert.equal(b.toast, null);
  assert.equal(b.toastAt, a.toastAt);
  const c = strayErrorNotice("player_unavailable", "the player (P4) is not up yet", 10_000 + STRAY_ERROR_TOAST_MS, a.toastAt);
  assert.equal(c.toast, "The lamp didn't apply that change: the player (P4) is not up yet");
});

let lan: FakeLan;
let restoreWs: () => void = () => undefined;

beforeEach(() => {
  localStorage.clear();
  lan = new FakeLan();
  restoreWs = lan.install();
});

afterEach(async () => {
  clearOverlays();
  appState.disconnect();
  await settle();
  restoreWs();
  localStorage.clear();
});

test("an unawaited server error leaves the lamp connected (controls stay up)", async () => {
  lan.add("lamp-a.local", { mac: "58:E6:C5:00:00:0A", deviceName: "Gateway" });
  appState.connect("wss://lamp-a.local/ws");
  await settle();
  assert.equal(appState.status.state, "connected");
  const sock = lan.socketsTo("lamp-a.local").find((x) => x.readyState === 1)!;
  // The P4 front end answers a fire-and-forget slider move while its P4 is busy.
  sock.onmessage?.({
    data: encodeServer({ type: "error", code: "player_unavailable", message: "the player (P4) is not up yet; retry in a moment" } as unknown as ServerMessage),
  });
  await settle();
  assert.equal(appState.status.state, "connected", "one refused change must not mark the link as failed");
  assert.equal(appState.client?.isConnected, true);
  assert.ok(
    toasts().some((t) => t.includes("didn't apply that change")),
    `the user is told the change didn't apply: ${JSON.stringify(toasts())}`,
  );
});

/** A client on a hand-driven clock: scheduled callbacks run when `advance` passes them. */
function clockedClient(): { client: LedMapperClient; sockets: FakeSocket[]; advance: (ms: number) => void } {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const sockets: FakeSocket[] = [];
  const client = new LedMapperClient("wss://p4-lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    now: () => now,
    schedule: (fn: () => void, ms: number) => {
      timers.push({ at: now + ms, fn });
    },
  });
  const advance = (ms: number): void => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers = timers.slice(1);
      now = t.at;
      t.fn();
    }
    now = end;
  };
  return { client, sockets, advance };
}

test("a P4 lamp whose P4 is starting keeps the session and is asked again (no reconnect)", async () => {
  const { client, sockets, advance } = clockedClient();
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  const hellos = (): number => s.sent.map((b) => decodeClient(b) as unknown as Sent).filter((m) => m.type === "hello").length;
  assert.equal(hellos(), 1);
  // The front end answers every hello for 25 s: its P4 is rebooting after an update.
  for (let t = 0; t < 25; t++) {
    s.receive({ type: "error", code: "player_unavailable", message: "the player (P4) is not up yet; retry in a moment" });
    advance(1000);
  }
  assert.equal(sockets.length, 1, "the live session was not dropped for a new handshake");
  assert.equal(s.readyState, 1);
  assert.ok(hellos() >= 20, `hello asked again about once a second (${hellos()})`);
  // The P4 is up: its welcome completes the connect on the same session.
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  const w = await p;
  assert.equal(w.type, "welcome");
  assert.equal(client.isConnected, true);
});

test("a lamp that never answers still times out the connect attempt", async () => {
  const { client, sockets, advance } = clockedClient();
  const p = client.connect().catch((e: unknown) => e);
  sockets[0]!.open();
  advance(10_001);
  assert.equal(sockets[0]!.readyState, 3, "closed at the connect timeout");
  client.close();
  await p;
});
