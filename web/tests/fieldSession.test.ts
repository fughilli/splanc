import assert from "node:assert/strict";
import { test } from "node:test";
import { FieldSession, type CaptureClient } from "../src/net/fieldSession";
import type { TelemetryHandlers } from "../src/net/client";
import type { FieldSessionMeta } from "../src/store/fieldCaptureStore";

class FakeFixture implements CaptureClient {
  isConnected = true;
  pcm = true;
  subs: Record<string, unknown>[] = [];
  h: TelemetryHandlers[] = [];
  async subscribeTelemetry(r: Record<string, unknown>) {
    this.subs.push(r);
    return { type: "telemetry_subscription" as const, sensorHz: 0, audioHz: 0, powerHz: 0, pcm: this.pcm && !!r.pcm, beatHz: (r.beatHz as number) ?? 0 };
  }
  onTelemetry(h: TelemetryHandlers) {
    this.h.push(h);
    return () => (this.h = this.h.filter((x) => x !== h));
  }
  sendPcm(first: number, n: number) {
    for (const h of this.h) h.pcm?.({ first, rateHz: 16000, samples: new Int16Array(n), mulaw: new Uint8Array(n).fill(7), tMeshUs: 5 });
  }
}

class MemStore {
  metas: FieldSessionMeta[] = [];
  chunks: { board: string; audio: number; events: string }[] = [];
  async put(m: FieldSessionMeta) {
    this.metas.push(JSON.parse(JSON.stringify(m)));
  }
  async append(_s: string, board: string, audio: Uint8Array, events: string) {
    this.chunks.push({ board, audio: audio.length, events });
  }
}

test("records every fixture, marks them all, unsubscribes and saves on stop", async () => {
  const fx: Record<string, FakeFixture> = { a: new FakeFixture(), b: new FakeFixture() };
  fx.b!.pcm = false; // no microphone
  let released = 0;
  const store = new MemStore();
  let t = 0;
  const s = new FieldSession(
    [{ key: "a", name: "Splanc 01" }, { key: "b", name: "Splanc 02" }],
    "club",
    async (tg) => ({ client: fx[tg.key]!, release: () => released++ }),
    store,
    () => t,
  );
  await s.start();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(fx.a!.subs[0], { pcm: true, beatHz: 5 });
  assert.equal(s.status[0]!.state, "recording");
  assert.equal(s.status[1]!.state, "no audio");
  t = 100;
  fx.a!.sendPcm(0, 800);
  fx.a!.h[0]!.beat?.({ type: "beat_debug", node: 1, outBpm: 124 });
  s.mark("drop");
  t = 200;
  const meta = await s.stop();
  assert.ok(meta.endedAt);
  assert.equal(released, 2);
  // The stop unsubscribed (all rates 0).
  assert.deepEqual(fx.a!.subs.at(-1), {});
  const a = store.chunks.filter((c) => c.board === "a");
  assert.equal(a.reduce((x, c) => x + c.audio, 0), 800);
  const ev = a.map((c) => c.events).join("");
  for (const k of ["connected", "subscribed", "\"k\":\"beat\"", "drop", "stopped"]) assert.ok(ev.includes(k), k);
  // b has no audio but still the marker.
  assert.ok(store.chunks.filter((c) => c.board === "b").map((c) => c.events).join("").includes("drop"));
  const last = store.metas.at(-1)!;
  assert.equal(last.boards[0]!.samples, 800);
  assert.deepEqual(last.marks, [{ rx: 100, label: "drop" }]);
});

test("an unreachable fixture doesn't stop the others", async () => {
  const fx = new FakeFixture();
  const store = new MemStore();
  const s = new FieldSession(
    [{ key: "a", name: "A" }, { key: "x", name: "X" }],
    "",
    async (tg) => {
      if (tg.key === "x") throw new Error("Couldn't reach it");
      return { client: fx, release: () => undefined };
    },
    store,
  );
  await s.start();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.status[0]!.state, "recording");
  assert.equal(s.status[1]!.state, "unreachable");
  await s.stop();
});
