// Effects with more controls than the lamp's firmware can send (#2368): the client stops
// asking, keeps the connection, and asks again once another effect runs.
import { test } from "node:test";
import assert from "node:assert/strict";

import { LedMapperClient, ServerErrorReply, type SocketLike } from "../src/net/client";
import { decodeClient, encodeServer } from "../src/net/proto";

type Mode = "close" | "silent" | "too_large" | "ok" | "weak" | "late";

/** A lamp whose reply to get_effect_uniforms depends on the effect that runs. */
class Lamp {
  sockets: FakeSocket[] = [];
  asked = 0;
  t = 0;
  timers: { at: number; fn: () => void }[] = [];
  running = { effectId: "many", fxbBytes: 900 };
  modes: Record<string, Mode> = { many: "close", few: "ok" };
  features = ["list_effects"];
  version = "1.19.5";

  client(url: string): LedMapperClient {
    return new LedMapperClient(url, {
      socketFactory: () => {
        const s = new FakeSocket(this);
        this.sockets.push(s);
        queueMicrotask(() => s.onopen?.({} as never));
        return s as unknown as SocketLike;
      },
      now: () => this.t,
      schedule: (fn, ms) => this.timers.push({ at: this.t + ms, fn }),
      certTrustPossible: false,
      replyWatchdog: false,
      idleCheck: false,
    });
  }

  /** Let the clock run in small steps, with everything in between settled. */
  async run(ms: number): Promise<void> {
    const end = this.t + ms;
    while (this.t < end) {
      this.t += 100;
      const due = this.timers.filter((x) => x.at <= this.t);
      this.timers = this.timers.filter((x) => x.at > this.t);
      for (const d of due) d.fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
  }
}

class FakeSocket {
  readyState = 1;
  binaryType = "arraybuffer";
  bufferedAmount = 0;
  onopen: ((e: never) => void) | null = null;
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
  onclose: ((e?: unknown) => void) | null = null;
  onerror: ((e?: unknown) => void) | null = null;
  held: Record<string, unknown> | null = null;
  constructor(private readonly lamp: Lamp) {}
  reply(m: Record<string, unknown>): void {
    queueMicrotask(() => {
      const b = encodeServer(m as never);
      this.onmessage?.({ data: b.slice().buffer as ArrayBuffer });
    });
  }
  send(b: Uint8Array): void {
    const l = this.lamp;
    const m = decodeClient(b) as unknown as { type: string };
    if (m.type === "hello") this.reply({ type: "welcome", sessionId: "s", mac: "AA:BB:CC:00:11:22", features: l.features, fwVersion: l.version });
    if (m.type === "list_effects") {
      if (this.held) this.reply(this.held); // answered in order, only late
      this.held = null;
      this.reply({ type: "effect_list", effects: [{ ...l.running, active: true, deck: 0 }] });
    }
    if (m.type !== "get_effect_uniforms") return;
    l.asked++;
    const uniforms = { type: "effect_uniforms", effectId: l.running.effectId, manifest: new TextEncoder().encode("[]"), current: [] };
    const mode = l.modes[l.running.effectId];
    if (mode === "ok") this.reply(uniforms);
    if (mode === "too_large") this.reply({ type: "error", code: "too_large", message: "too many controls" });
    if (mode === "close") this.close();
    if (mode === "weak") l.timers.push({ at: l.t + 5000, fn: () => this.close() });
    if (mode === "late") this.held = uniforms;
  }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => this.onclose?.({ code: 1006 }));
  }
}

async function start(l: Lamp, url: string): Promise<LedMapperClient> {
  const c = l.client(url);
  const p = c.connect();
  await l.run(200);
  await p;
  return c;
}

/** Ask, and give the lamp time to answer or the client time to connect again. */
async function ask(l: Lamp, c: LedMapperClient, ms = 3000): Promise<{ effectId?: string; unavailable?: unknown; error?: Error }> {
  let out: { effectId?: string; unavailable?: unknown; error?: Error } | null = null;
  c.getEffectUniforms().then(
    (r) => (out = r),
    (e: Error) => (out = { error: e }),
  );
  await l.run(ms);
  assert.ok(out, "settled");
  return out;
}

test("Wi-Fi: after two closes in a row it stops asking and keeps the connection", async () => {
  const l = new Lamp();
  const c = await start(l, "wss://a/ws");
  assert.match((await ask(l, c)).error!.message, /socket closed/);
  assert.ok((await ask(l, c)).error);
  assert.equal(l.asked, 2);
  for (let i = 0; i < 5; i++) {
    const r = await ask(l, c);
    assert.equal(r.effectId, "many", "the page still learns which effect runs");
    assert.deepEqual(r.unavailable, { fxbBytes: 900 });
  }
  assert.equal(l.asked, 2);
  assert.equal(l.sockets.length, 3, "no further reconnect");
  assert.ok(c.isConnected);
  // A second client for the same lamp knows it too.
  const c2 = await start(l, "wss://a/ws");
  assert.ok((await ask(l, c2)).unavailable);
  assert.equal(l.asked, 2);
  c.close();
  c2.close();
});

test("another effect, an edited one, or new firmware: it asks again", async () => {
  for (const change of [
    (l: Lamp) => (l.running = { effectId: "few", fxbBytes: 100 }),
    (l: Lamp) => ((l.running = { effectId: "many", fxbBytes: 500 }), (l.modes["many"] = "ok")),
  ]) {
    const l = new Lamp();
    const url = `wss://b${Math.abs(change.toString().length)}/ws`;
    const c = await start(l, url);
    await ask(l, c);
    await ask(l, c);
    assert.ok((await ask(l, c)).unavailable);
    change(l);
    const r = await ask(l, c);
    assert.equal(r.unavailable, undefined);
    assert.equal(r.effectId, l.running.effectId);
    c.close();
  }
  const l = new Lamp();
  const c = await start(l, "wss://fw/ws");
  await ask(l, c);
  await ask(l, c);
  c.close();
  l.version = "1.20.0";
  l.modes["many"] = "ok";
  const c2 = await start(l, "wss://fw/ws");
  assert.equal((await ask(l, c2)).unavailable, undefined);
  c2.close();
});

test("one close, or a connection lost seconds later, isn't held against the effect", async () => {
  const l = new Lamp();
  const c = await start(l, "wss://c/ws");
  await ask(l, c);
  l.modes["many"] = "ok";
  assert.equal((await ask(l, c)).unavailable, undefined);
  l.modes["many"] = "close"; // counted afresh
  assert.ok((await ask(l, c)).error);
  c.close();

  const w = new Lamp();
  w.modes["many"] = "weak";
  const c2 = await start(w, "wss://d/ws");
  for (let i = 0; i < 3; i++) assert.ok((await ask(w, c2, 9000)).error);
  assert.equal(w.asked, 3, "still asks");
  c2.close();
});

test("error too_large: said at once, and not asked again", async () => {
  const l = new Lamp();
  l.modes["many"] = "too_large";
  const c = await start(l, "wss://e/ws");
  assert.equal((await ask(l, c)).effectId, "many");
  assert.ok((await ask(l, c)).unavailable);
  assert.equal(l.asked, 1);
  assert.equal(l.sockets.length, 1);
  c.close();
});

test("Bluetooth: no answer ends the wait, a late one is still used", async () => {
  const l = new Lamp();
  l.modes["many"] = "silent";
  const c = await start(l, "ble:one");
  const r = await ask(l, c, 9000);
  assert.ok(r.unavailable);
  assert.equal(r.effectId, "many");
  await ask(l, c);
  assert.equal(l.asked, 1);
  c.close();

  const s = new Lamp();
  s.modes["many"] = "late";
  const c2 = await start(s, "ble:two");
  assert.equal((await ask(s, c2, 9000)).unavailable, undefined);
  c2.close();
});

test("a lamp without list_effects: asked again after the app starts another effect", async () => {
  const l = new Lamp();
  l.features = [];
  const c = await start(l, "wss://f/ws");
  await ask(l, c);
  await ask(l, c);
  assert.ok((await ask(l, c)).unavailable);
  assert.equal(l.asked, 2);
  l.running = { effectId: "few", fxbBytes: 100 };
  void c.setEffect("few").catch(() => undefined);
  await l.run(200);
  assert.equal((await ask(l, c)).effectId, "few");
  c.close();
});

test("other errors stay errors", async () => {
  const l = new Lamp();
  const c = await start(l, "wss://g/ws");
  const p = assert.rejects(c.getEffectUniforms("x"), Error);
  await l.run(200);
  await p;
  assert.ok(new ServerErrorReply("no_effect", "") instanceof Error);
  c.close();
});
