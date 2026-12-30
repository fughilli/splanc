/** Changes some lamps of the mesh missed while saved looks are being removed (net/meshResend.ts):
 * sent again to those lamps, the newest value only, never one that would act twice. */

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { ClientMessage, ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, type SocketLike } from "../src/net/client";
import { looksCleanUp, RESEND_AFTER_MS, ResendWindow } from "../src/net/meshResend";
import { MESH_LEAD_MS, type MeshResultInfo } from "../src/net/mesh";
import { decodeClient, encodeServer } from "../src/net/proto";

type Msg = { type: string } & Record<string, unknown>;
interface Sent {
  op: number;
  nodes: number[];
  skipGateway: boolean;
  leadMs: number;
  inner: Msg;
}

class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Uint8Array[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    this.sent.push(data as Uint8Array);
  }
  close(): void {
    this.readyState = 3;
    this.onclose?.();
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };
const A = 0x11;
const B = 0x22;

class Mesh {
  now = 1000;
  sockets: FakeSocket[] = [];
  timers: { at: number; fn: () => void }[] = [];
  reports: MeshResultInfo[] = [];
  errors: string[] = [];
  client = new LedMapperClient("wss://lamp.test/ws", {
    socketFactory: () => {
      const s = new FakeSocket();
      this.sockets.push(s);
      return s;
    },
    now: () => this.now,
    schedule: (fn, ms) => void this.timers.push({ at: this.now + ms, fn }),
    replyWatchdog: false,
    idleCheck: false,
  });
  get s(): FakeSocket {
    return this.sockets[this.sockets.length - 1]!;
  }
  async open(): Promise<this> {
    const p = this.client.connect();
    this.welcome();
    await p;
    this.client.setMeshAll(true);
    this.client.onMeshResult((r) => this.reports.push(r));
    this.client.events.onServerError = (c, m) => this.errors.push(`${c}: ${m}`);
    return this;
  }
  welcome(): void {
    this.s.readyState = 1;
    this.s.onopen?.();
    this.s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  }
  /** What went to the mesh, in order. */
  all(): Sent[] {
    return this.s.sent
      .map((b) => decodeClient(b) as unknown as Msg)
      .filter((m) => m.type === "mesh_send")
      .map((m) => {
        const t = (m["targets"] ?? {}) as { nodes?: number[]; skipGateway?: boolean };
        const inner = decodeClient(new Uint8Array(Buffer.from(m["inner"] as string, "base64"))) as unknown as Msg;
        return { op: m["opId"] as number, nodes: t.nodes ?? [], skipGateway: t.skipGateway ?? false, leadMs: (m["leadMs"] as number) ?? 0, inner };
      });
  }
  last(): Sent {
    return this.all().at(-1)!;
  }
  wait(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const next = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers.splice(this.timers.indexOf(next), 1);
      this.now = Math.max(this.now, next.at);
      next.fn();
    }
    this.now = end;
  }
  /** The gateway's report on `op`: who answered, who didn't. */
  result(op: number, ok: number[], silent: number[], status = "MESH_MEMBER_MISSING"): void {
    this.s.receive({
      type: "mesh",
      result: { opId: op, members: [...ok.map((node) => ({ node, status: "MESH_MEMBER_OK" })), ...silent.map((node) => ({ node, status }))], complete: silent.length === 0 },
    });
  }
  receipt(op: number): void {
    this.s.receive({ type: "mesh", result: { opId: op } });
  }
  silentAfter2s(op: number, ok: number[], silent: number[]): void {
    this.wait(2000);
    this.result(op, ok, silent);
  }
  letGo(slot: number, v: number): void {
    assert.ok(this.client.setUniforms([{ slot, value: [v] }], true));
  }
  brightness(v: number): void {
    void this.client.setBrightness(v).catch(() => undefined);
    // The connected lamp's own reply, at once.
    this.s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  }
}

const slots = (m: Msg): [number, number][] =>
  (m["values"] as { slot?: number; value: number[] }[]).map((v) => [v.slot ?? 0, Math.round(v.value[0]! * 100) / 100]);
const statuses = (r: MeshResultInfo | undefined): [number, boolean][] =>
  (r?.members ?? []).map((m) => [m.node, !m.status || m.status === "MESH_MEMBER_OK"]);

let over: (() => void) | null = null;
function removing(): void {
  over = looksCleanUp.begin();
}
afterEach(() => {
  over?.();
  over = null;
  (looksCleanUp as unknown as { until: number }).until = -Infinity;
});

test("a let-go value a lamp missed goes again, to that lamp alone, as if just made", async () => {
  removing();
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  assert.deepEqual([first.nodes, first.skipGateway], [[], false]);
  m.silentAfter2s(first.op, [A], [B]);
  const again = m.last();
  assert.equal(m.all().length, 2);
  assert.notEqual(again.op, first.op);
  assert.deepEqual([again.nodes, again.skipGateway, again.leadMs], [[B], true, MESH_LEAD_MS]);
  assert.deepEqual([slots(again.inner), again.inner["commit"]], [[[1, 0.5]], true]);
  assert.deepEqual(m.reports, [], "nobody is told it was missed yet");
  m.receipt(again.op);
  assert.deepEqual(m.reports, []);
  m.result(again.op, [B], []);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, true]]]);
  assert.equal((m.reports as MeshResultInfo[])[0]?.complete, true);
  assert.equal(m.all().length, 2);
});

test("three times at most, 2 s apart; then the report says who missed it", async () => {
  removing();
  const m = await new Mesh().open();
  const t0 = m.now;
  const at: number[] = [];
  m.brightness(0.4);
  for (let i = 0; i < 4; i++) {
    assert.equal(m.all().length, i + 1);
    at.push(m.now - t0);
    assert.deepEqual(m.reports, []);
    m.silentAfter2s(m.last().op, i === 0 ? [A] : [], [B]);
  }
  assert.deepEqual(at, [0, 2000, 4000, 6000]);
  assert.equal(m.all().length, 4);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
  assert.equal(m.reports[0]!.complete, false);
});

test("a newer value of the same slider replaces the waiting one; the other sliders still go", async () => {
  removing();
  const m = await new Mesh().open();
  m.client.setUniforms([{ slot: 1, value: [0.1] }, { slot: 2, value: [0.2] }], true);
  const first = m.last();
  m.letGo(1, 0.9);
  const newer = m.last();
  m.silentAfter2s(first.op, [A], [B]);
  assert.deepEqual(slots(m.last().inner), [[2, 0.2]]);
  assert.deepEqual(m.last().nodes, [B]);
  m.result(newer.op, [A], [B]);
  assert.deepEqual(slots(m.last().inner), [[1, 0.9]]);
});

test("a value replaced on the way is dropped, and nobody is told it was missed", async () => {
  removing();
  const m = await new Mesh().open();
  m.brightness(0.4);
  const first = m.last();
  m.silentAfter2s(first.op, [A], [B]);
  const again = m.last();
  assert.equal(again.inner["brightness"], 0.4);
  m.brightness(0.8);
  const n = m.all().length;
  m.silentAfter2s(again.op, [], [B]);
  assert.equal(m.all().length, n);
  assert.deepEqual(m.reports.map(statuses), [[[A, true]]]);
});

test("a slider being moved again counts as newer; moves themselves are never sent again", async () => {
  removing();
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  m.client.setUniforms([{ slot: 1, value: [0.6] }], false);
  const move = m.last();
  const n = m.all().length;
  m.silentAfter2s(first.op, [A], [B]);
  m.result(move.op, [A], [B]);
  assert.equal(m.all().length, n);
});

test("a newer value that went to another lamp doesn't replace the one this lamp missed", async () => {
  removing();
  const m = await new Mesh().open();
  m.brightness(0.4);
  const first = m.last();
  m.client.setMeshTargets([A]);
  m.brightness(0.8);
  m.silentAfter2s(first.op, [], [A, B]);
  assert.deepEqual([m.last().nodes, m.last().inner["brightness"]], [[B], 0.4]);
});

test("a slider of an effect that was replaced since stays out", async () => {
  removing();
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  void m.client.setEffect("rain").catch(() => undefined);
  const n = m.all().length;
  m.silentAfter2s(first.op, [A], [B]);
  assert.equal(m.all().length, n);
});

test("what would act twice, or adds or deletes something, is never sent again", async () => {
  removing();
  const inners: Msg[] = [
    { type: "loop_control", action: "LOOP_ACTION_SKIP" },
    { type: "loop_control", action: "LOOP_ACTION_PLAY", loopId: 1 },
    { type: "delete_loop", id: 1 },
    { type: "set_loop", loop: { id: 1, name: "Evening" } },
    { type: "blend_keypoints", weights: [{ name: "Warm", weight: 1 }], deck: 0, seconds: 0, colorMode: 0 },
    { type: "submit_effect", effectId: "e", fxb: new Uint8Array(20), activate: true },
  ];
  for (const inner of inners) {
    const m = await new Mesh().open();
    (m.client as unknown as { send(x: ClientMessage): boolean }).send(inner as unknown as ClientMessage);
    assert.equal(m.all().length, 1, `${inner.type} went to the mesh`);
    m.silentAfter2s(m.last().op, [A], [B]);
    assert.equal(m.all().length, 1, inner.type);
    assert.equal(m.reports.length, 1, "reported as before");
  }
});

test("a command of its own (a schedule, a scene) isn't sent again either", async () => {
  removing();
  const m = await new Mesh().open();
  const p = m.client.meshSend({ type: "cue_scene", sceneId: "s1" } as unknown as ClientMessage);
  m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal((await p).members!.length, 2);
  assert.equal(m.all().length, 1);
});

test("a lamp that refused it isn't asked again", async () => {
  removing();
  const m = await new Mesh().open();
  m.brightness(0.4);
  m.wait(2000);
  m.result(m.last().op, [A], [B], "MESH_MEMBER_REFUSED");
  assert.equal(m.all().length, 1);
  assert.equal(m.reports.length, 1);
});

test("it stops when the lamp has left", async () => {
  removing();
  const m = await new Mesh().open();
  // Counted as gone: the gateway reports at once instead of waiting.
  m.brightness(0.4);
  m.wait(20);
  m.result(m.last().op, [A], [B]);
  assert.equal(m.all().length, 1);
  assert.equal(m.reports.length, 1);
  // Gone between two tries.
  m.brightness(0.5);
  m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 3);
  m.wait(20);
  m.result(m.last().op, [], [B]);
  assert.equal(m.all().length, 3);
  assert.equal(m.reports.length, 2);
});

test("a report that came early for lack of room at the gateway is no lamp that left", async () => {
  removing();
  const m = await new Mesh().open();
  for (let slot = 1; slot <= 5; slot++) m.letGo(slot, 0.5);
  const first = m.all()[0]!;
  m.wait(20);
  m.result(first.op, [A], [B]);
  assert.deepEqual([m.last().nodes, slots(m.last().inner)], [[B], [[1, 0.5]]]);
});

test("it stops when the connection changes or whole-mesh control goes off", async () => {
  for (const stop of ["reconnect", "off"]) {
    removing();
    const m = await new Mesh().open();
    m.brightness(0.4);
    const first = m.last();
    if (stop === "off") {
      m.client.setMeshAll(false);
      m.silentAfter2s(first.op, [A], [B]);
      assert.equal(m.all().length, 1);
    } else {
      m.silentAfter2s(first.op, [A], [B]);
      const again = m.last();
      m.s.close();
      m.wait(5000);
      assert.equal(m.sockets.length, 2);
      m.welcome();
      m.result(again.op, [], [B]);
      m.wait(20_000);
      assert.equal(m.all().length, 0, "nothing on the new connection");
    }
    over!();
  }
});

test("a busy gateway: that try is used up, the next comes 2 s later, and no error shows", async () => {
  removing();
  const m = await new Mesh().open();
  m.brightness(0.4);
  m.silentAfter2s(m.last().op, [A], [B]);
  m.s.receive({ type: "mesh", result: { opId: m.last().op, error: "MESH_SEND_BUSY" } });
  assert.equal(m.all().length, 2);
  m.wait(2000);
  assert.equal(m.all().length, 3);
  m.result(m.last().op, [B], []);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, true]]]);
  assert.deepEqual(m.errors, []);
});

test("no report on a repeat: the first one is shown after all", async () => {
  removing();
  const m = await new Mesh().open();
  m.brightness(0.4);
  m.silentAfter2s(m.last().op, [A], [B]);
  m.wait(5000);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
});

test("a scheduled change goes again for now, not for its old time", async () => {
  removing();
  const m = await new Mesh().open();
  void m.client.setEffect("rain", 0, 123_456).catch(() => undefined);
  assert.equal(m.last().inner["applyAtMs"], 123_456);
  m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 2);
  assert.equal(m.last().inner["applyAtMs"], undefined);
  assert.equal(m.last().leadMs, MESH_LEAD_MS);
});

test("without a removal nothing is sent again", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 1);
  assert.equal(m.reports.length, 1);
});

test("on during a removal and 10 s after the last one", () => {
  let now = 0;
  const w = new ResendWindow(() => now);
  assert.equal(w.active, false);
  const one = w.begin();
  const two = w.begin();
  now = 60_000;
  one();
  one();
  now += RESEND_AFTER_MS + 1;
  assert.equal(w.active, true, "the other is still going");
  two();
  now += RESEND_AFTER_MS - 1;
  assert.equal(w.active, true);
  now += 1;
  assert.equal(w.active, false);
});
