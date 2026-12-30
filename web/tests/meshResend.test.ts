/** Changes some lamps of the mesh missed (net/meshResend.ts): sent again to those lamps, the
 * newest value only, never one that would act twice, and never over someone else's choice. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMessage, ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, type SocketLike } from "../src/net/client";
import { MESH_LEAD_MS, type MeshResultInfo } from "../src/net/mesh";
import { decodeClient, encodeServer } from "../src/net/proto";
import { settle } from "./deviceFakes";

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
  onSend: ((m: Msg) => void) | null = null;
  onopen: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  receive(msg: unknown): void {
    this.onmessage?.({ data: encodeServer(msg as ServerMessage) });
  }
  send(data: string | Uint8Array): void {
    this.sent.push(data as Uint8Array);
    this.onSend?.(decodeClient(data as Uint8Array) as unknown as Msg);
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
  /** What the connected lamp has; it answers when asked. */
  has: { effect: string; sliders: Map<number, number>; brightness: number; crossfade: number } = { effect: "rain", sliders: new Map(), brightness: 1, crossfade: 0 };
  /** The lamp doesn't answer questions. */
  mute = false;
  asked = 0;
  /** More controls than its firmware can send: error{too_large}. */
  tooMany = false;
  features: string[] = [];
  questions: string[] = [];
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
    this.s.onSend = (m) => this.lamp(m);
    this.s.onopen?.();
    this.s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: this.features });
  }
  /** The connected lamp: takes what goes to the mesh too, and says what it has. */
  lamp(m: Msg): void {
    const h = this.has;
    const answer = (x: unknown): void => queueMicrotask(() => this.s.receive(x));
    if (m.type === "mesh_send") {
      if ((m["targets"] as { skipGateway?: boolean } | undefined)?.skipGateway) return;
      this.lamp(decodeClient(new Uint8Array(Buffer.from(m["inner"] as string, "base64"))) as unknown as Msg);
    } else if (m.type === "set_uniforms") for (const [slot, v] of slots(m)) h.sliders.set(slot, v);
    else if (m.type === "set_brightness") h.brightness = m["brightness"] as number;
    else if (m.type === "set_crossfade") h.crossfade = m["position"] as number;
    else if (m.type === "set_effect") this.play(m["effectId"] as string);
    else if (this.mute) this.asked++;
    else if (m.type === "list_effects") {
      this.questions.push(m.type);
      answer({ type: "effect_list", effects: h.effect === "" ? [{ effectId: "rain", active: false, deck: 0 }] : [{ effectId: h.effect, active: true, deck: 0 }] });
    } else if (m.type === "get_effect_uniforms") {
      this.asked++;
      this.questions.push(m.type);
      if (this.tooMany) return answer({ type: "error", code: "too_large", message: "too many controls" });
      if (h.effect === "") answer({ type: "error", code: "no_effect", message: "nothing runs" });
      else answer({ type: "effect_uniforms", effectId: h.effect, manifest: "", current: [...h.sliders].map(([slot, v]) => ({ slot, value: [v] })), deck: 0 });
    } else if (m.type === "fx_debug_control") {
      this.asked++;
      answer({ type: "fx_debug", state: { brightness: Math.round(h.brightness * 255), crossfade: h.crossfade, decks: [{ deck: 0 }, { deck: 1 }] } });
    }
  }
  /** An effect starts on it, with sliders of its own. */
  play(effect: string, sliders: [number, number][] = [[1, 0.33], [2, 0.34]]): void {
    this.has.effect = effect;
    this.has.sliders = new Map(sliders);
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
  async silentAfter2s(op: number, ok: number[], silent: number[]): Promise<void> {
    this.wait(2000);
    this.result(op, ok, silent);
    await settle();
  }
  letGo(slot: number, v: number): void {
    assert.ok(this.client.setUniforms([{ slot, value: [v] }], true));
  }
  brightness(v: number): void {
    void this.client.setBrightness(v).catch(() => undefined);
    // The connected lamp's own reply, at once.
    this.s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features: this.features });
  }
}

const slots = (m: Msg): [number, number][] =>
  (m["values"] as { slot?: number; value: number[] }[]).map((v) => [v.slot ?? 0, Math.round(v.value[0]! * 100) / 100]);
const statuses = (r: MeshResultInfo | undefined): [number, boolean][] =>
  (r?.members ?? []).map((m) => [m.node, !m.status || m.status === "MESH_MEMBER_OK"]);

test("a let-go value a lamp missed goes again, to that lamp alone, as if just made", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  assert.deepEqual([first.nodes, first.skipGateway], [[], false]);
  await m.silentAfter2s(first.op, [A], [B]);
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
  const m = await new Mesh().open();
  const t0 = m.now;
  const at: number[] = [];
  m.brightness(0.4);
  for (let i = 0; i < 4; i++) {
    assert.equal(m.all().length, i + 1);
    at.push(m.now - t0);
    assert.deepEqual(m.reports, []);
    await m.silentAfter2s(m.last().op, i === 0 ? [A] : [], [B]);
  }
  assert.deepEqual(at, [0, 2000, 4000, 6000]);
  assert.equal(m.all().length, 4);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
  assert.equal(m.reports[0]!.complete, false);
});

test("a newer value of the same slider replaces the waiting one; the other sliders still go", async () => {
  const m = await new Mesh().open();
  m.client.setUniforms([{ slot: 1, value: [0.1] }, { slot: 2, value: [0.2] }], true);
  const first = m.last();
  m.letGo(1, 0.9);
  const newer = m.last();
  await m.silentAfter2s(first.op, [A], [B]);
  assert.deepEqual(slots(m.last().inner), [[2, 0.2]]);
  assert.deepEqual(m.last().nodes, [B]);
  m.result(newer.op, [A], [B]);
  await settle();
  assert.deepEqual(slots(m.last().inner), [[1, 0.9]]);
});

test("a value replaced on the way is dropped, and nobody is told it was missed", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  const first = m.last();
  await m.silentAfter2s(first.op, [A], [B]);
  const again = m.last();
  assert.equal(again.inner["brightness"], 0.4);
  m.brightness(0.8);
  const n = m.all().length;
  await m.silentAfter2s(again.op, [], [B]);
  assert.equal(m.all().length, n);
  assert.deepEqual(m.reports.map(statuses), [[[A, true]]]);
});

test("a slider being moved again counts as newer; moves themselves are never sent again", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  m.client.setUniforms([{ slot: 1, value: [0.6] }], false);
  const move = m.last();
  const n = m.all().length;
  await m.silentAfter2s(first.op, [A], [B]);
  m.result(move.op, [A], [B]);
  assert.equal(m.all().length, n);
});

test("a newer value that went to another lamp doesn't replace the one this lamp missed", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  const first = m.last();
  m.client.setMeshTargets([A]);
  m.brightness(0.8);
  await m.silentAfter2s(first.op, [], [A, B]);
  assert.deepEqual([m.last().nodes, m.last().inner["brightness"]], [[B], 0.4]);
});

test("a slider of an effect that was replaced since stays out", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  const first = m.last();
  void m.client.setEffect("rain").catch(() => undefined);
  const n = m.all().length;
  await m.silentAfter2s(first.op, [A], [B]);
  assert.equal(m.all().length, n);
});

test("what would act twice, or adds or deletes something, is never sent again", async () => {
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
    await m.silentAfter2s(m.last().op, [A], [B]);
    assert.equal(m.all().length, 1, inner.type);
    assert.equal(m.reports.length, 1, "reported as before");
  }
});

test("a command of its own (a schedule, a scene) isn't sent again either", async () => {
  const m = await new Mesh().open();
  const p = m.client.meshSend({ type: "cue_scene", sceneId: "s1" } as unknown as ClientMessage);
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal((await p).members!.length, 2);
  assert.equal(m.all().length, 1);
});

test("a lamp that refused it isn't asked again", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  m.wait(2000);
  m.result(m.last().op, [A], [B], "MESH_MEMBER_REFUSED");
  assert.equal(m.all().length, 1);
  assert.equal(m.reports.length, 1);
});

test("it stops when the lamp has left", async () => {
  const m = await new Mesh().open();
  // Counted as gone: the gateway reports at once instead of waiting.
  m.brightness(0.4);
  m.wait(20);
  m.result(m.last().op, [A], [B]);
  assert.equal(m.all().length, 1);
  assert.equal(m.reports.length, 1);
  // Gone between two tries.
  m.brightness(0.5);
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 3);
  m.wait(20);
  m.result(m.last().op, [], [B]);
  assert.equal(m.all().length, 3);
  assert.equal(m.reports.length, 2);
});

test("a report that came early for lack of room at the gateway is no lamp that left", async () => {
  const m = await new Mesh().open();
  for (let slot = 1; slot <= 5; slot++) m.letGo(slot, 0.5);
  const first = m.all()[0]!;
  m.wait(20);
  m.result(first.op, [A], [B]);
  assert.equal(m.all().length, 5, "not before 2 s are over");
  m.wait(2000);
  await settle();
  assert.deepEqual([m.last().nodes, slots(m.last().inner)], [[B], [[1, 0.5]]]);
});

test("it stops when the connection changes or whole-mesh control goes off", async () => {
  for (const stop of ["reconnect", "off"]) {
      const m = await new Mesh().open();
    m.brightness(0.4);
    const first = m.last();
    if (stop === "off") {
      m.client.setMeshAll(false);
      await m.silentAfter2s(first.op, [A], [B]);
      assert.equal(m.all().length, 1);
    } else {
      await m.silentAfter2s(first.op, [A], [B]);
      const again = m.last();
      m.s.close();
      m.wait(5000);
      assert.equal(m.sockets.length, 2);
      m.welcome();
      m.result(again.op, [], [B]);
      m.wait(20_000);
      assert.equal(m.all().length, 0, "nothing on the new connection");
    }
  }
});

test("a busy gateway: that try is used up, the next comes 2 s later, and no error shows", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  await m.silentAfter2s(m.last().op, [A], [B]);
  m.s.receive({ type: "mesh", result: { opId: m.last().op, error: "MESH_SEND_BUSY" } });
  assert.equal(m.all().length, 2);
  m.wait(2000);
  await settle();
  assert.equal(m.all().length, 3);
  m.result(m.last().op, [B], []);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, true]]]);
  assert.deepEqual(m.errors, []);
});

test("no report on a repeat: the first one is shown after all", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  await m.silentAfter2s(m.last().op, [A], [B]);
  await settle();
  m.wait(5000);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
});

test("a scheduled change goes again for now, not for its old time", async () => {
  const m = await new Mesh().open();
  void m.client.setEffect("rain", 0, 123_456).catch(() => undefined);
  assert.equal(m.last().inner["applyAtMs"], 123_456);
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 2);
  assert.equal(m.last().inner["applyAtMs"], undefined);
  assert.equal(m.last().leadMs, MESH_LEAD_MS);
});

// -- someone else's changes ------------------------------------------------------------------

/** The brightness goes out, B misses it twice; `meanwhile` happens between try 1 and 2. */
async function between(change: (m: Mesh) => void, meanwhile: (m: Mesh) => void): Promise<{ m: Mesh; before: number }> {
  const m = await new Mesh().open();
  change(m);
  await settle();
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 2, "the first repeat went out");
  m.wait(500);
  meanwhile(m);
  await m.silentAfter2s(m.last().op, [], [B]);
  return { m, before: 2 };
}

test("another phone changes the same control between two tries: theirs stays", async () => {
  const cases: [string, (m: Mesh) => void, (m: Mesh) => void][] = [
    ["slider", (m) => m.letGo(1, 0.5), (m) => void m.has.sliders.set(1, 0.7)],
    ["brightness", (m) => m.brightness(0.4), (m) => void (m.has.brightness = 0.6)],
    ["crossfade", (m) => void m.client.setCrossfade(0.4).catch(() => undefined), (m) => void (m.has.crossfade = 0.6)],
    ["effect", (m) => void m.client.setEffect("rain").catch(() => undefined), (m) => m.play("fire")],
  ];
  for (const [what, change, meanwhile] of cases) {
    const { m, before } = await between(change, meanwhile);
    assert.equal(m.all().length, before, what);
    m.wait(20_000);
    await settle();
    assert.equal(m.all().length, before, `${what}, later`);
    assert.deepEqual(m.reports.map(statuses), [[[A, true]]], `${what}: not called missed`);
  }
});

test("another phone changes another control: the repeat still goes", async () => {
  const { m, before } = await between((x) => x.letGo(1, 0.5), (x) => void x.has.sliders.set(2, 0.7));
  assert.equal(m.all().length, before + 1);
  assert.deepEqual(slots(m.last().inner), [[1, 0.5]]);
});

test("of several sliders only the one someone else moved stays out", async () => {
  const m = await new Mesh().open();
  m.client.setUniforms([{ slot: 1, value: [0.1] }, { slot: 2, value: [0.2] }], true);
  m.has.sliders.set(2, 0.9);
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.deepEqual(slots(m.last().inner), [[1, 0.1]]);
});

test("a scene starts in between: nothing from before it goes out", async () => {
  // Seen when the lamp is asked: the scene set other values.
  const seen = await between((m) => m.letGo(1, 0.5), (m) => m.play("sunset"));
  assert.equal(seen.m.all().length, seen.before);
  // Told by the lamp, though the slider happens to have the same value.
  const told = await between(
    (m) => {
      m.s.receive({ type: "scene_state", ids: ["s1"], current: "" });
      m.letGo(1, 0.5);
    },
    (m) => m.s.receive({ type: "scene_state", ids: ["s1"], current: "s1" }),
  );
  assert.equal(told.m.all().length, told.before);
});

test("a loop goes on, or a kiosk goes back to its show, in between: the same", async () => {
  for (const push of [
    { type: "loop_state", event: "LOOP_EVENT_ENTRY" },
    { type: "loop_state", event: "LOOP_EVENT_STARTED" },
    { type: "kiosk_status", enabled: true, event: "KIOSK_EVENT_REVERTED" },
  ]) {
    const { m, before } = await between((x) => x.brightness(0.4), (x) => x.s.receive(push));
    assert.equal(m.all().length, before, push.event);
  }
  const { m, before } = await between((x) => x.brightness(0.4), (x) => x.s.receive({ type: "loop_state", loops: [] }));
  assert.equal(m.all().length, before + 1, "a plain answer about the loops changes nothing");
});

test("another effect in between: an old slider never lands on it, even with the same value there", async () => {
  // The app knew the effect (a slider needs its list of sliders).
  const { m, before } = await between(
    (x) => {
      void x.client.getEffectUniforms();
      x.letGo(1, 0.5);
    },
    (x) => x.play("fire", [[1, 0.5]]),
  );
  assert.equal(m.all().length, before);
  // Also across a reconnect, which reads nothing anew.
  const r = await new Mesh().open();
  void r.client.getEffectUniforms();
  await settle();
  r.s.close();
  r.wait(5000);
  r.welcome();
  r.letGo(1, 0.5);
  r.play("fire", [[1, 0.5]]);
  await r.silentAfter2s(r.last().op, [A], [B]);
  assert.equal(r.all().length, 1);
  // Switched off by someone.
  const off = await between((x) => x.letGo(1, 0.5), (x) => x.play("", []));
  assert.equal(off.m.all().length, off.before);
});

test("a question asked before the change, answered after it, is no change by someone else", async () => {
  const m = await new Mesh().open();
  m.mute = true;
  m.has.sliders.set(1, 0.1);
  void m.client.getEffectUniforms().catch(() => undefined);
  m.letGo(1, 0.5);
  m.wait(1900);
  m.mute = false;
  m.s.receive({ type: "effect_uniforms", effectId: "rain", manifest: "", current: [{ slot: 1, value: [0.1] }], deck: 0 });
  await m.silentAfter2s(m.last().op, [A], [B]);
  assert.equal(m.all().length, 2);
});

test("the lamp doesn't say what it has: no repeat, and the change counts as missed", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  m.mute = true;
  await m.silentAfter2s(m.last().op, [A], [B]);
  for (let i = 0; i < 6; i++) {
    m.wait(1000);
    await settle();
  }
  assert.equal(m.asked, 2, "asked twice");
  assert.equal(m.all().length, 1);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
});

test("about 6 s after the change it is over, also when tries were held up", async () => {
  const m = await new Mesh().open();
  m.brightness(0.4);
  await m.silentAfter2s(m.last().op, [A], [B]);
  m.wait(4600);
  m.result(m.last().op, [], [B]);
  await settle();
  assert.equal(m.all().length, 2);
  assert.deepEqual(m.reports.map(statuses), [[[A, true], [B, false]]]);
});

test("with every lamp answering nothing is asked and nothing sent again", async () => {
  const m = await new Mesh().open();
  m.letGo(1, 0.5);
  m.wait(20);
  m.result(m.last().op, [A, B], []);
  m.wait(20_000);
  await settle();
  assert.deepEqual([m.all().length, m.asked, m.reports.length], [1, 0, 1]);
});

test("an effect with more controls than the lamp can send: asked by the small list, and a slider isn't repeated unseen", async () => {
  const start = async (change: (m: Mesh) => void, meanwhile: (m: Mesh) => void): Promise<Mesh> => {
    const m = new Mesh();
    m.features = ["list_effects"];
    m.tooMany = true;
    await m.open();
    change(m);
    meanwhile(m);
    await m.silentAfter2s(m.last().op, [A], [B]);
    m.wait(400);
    await settle();
    return m;
  };
  const effect = (m: Mesh): void => void m.client.setEffect("storm").catch(() => undefined);
  const same = await start(effect, () => undefined);
  assert.equal(same.all().length, 2);
  assert.deepEqual(same.questions, ["list_effects"], "never the question it can't answer");
  assert.equal((await start(effect, (m) => m.play("fire"))).all().length, 1, "someone chose another one");
  assert.equal((await start(effect, (m) => m.play("", []))).all().length, 1, "someone switched it off");
  const slider = await start((m) => m.letGo(1, 0.5), () => undefined);
  assert.equal(slider.all().length, 1);
  assert.deepEqual(slider.reports.map(statuses), [[[A, true], [B, false]]]);
});
