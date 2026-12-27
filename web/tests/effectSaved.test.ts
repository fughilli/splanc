/**
 * effect_saved (firmware feature): a deck-A load's reply means "loaded"; the lamp pushes
 * effect_saved once the effect is on its flash. Until then the app keeps a quiet "saving…"
 * hint (client.saving) that goes away by itself, never an error. Older firmware (no feature)
 * looks as before: never "saving…".
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakeDom";

installFakeDom();

import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, SAVING_SHOW_MS, type SocketLike } from "../src/net/client";
import { decodeClient, encodeServer } from "../src/net/proto";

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

async function lamp(features: string[]) {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const sockets: FakeSocket[] = [];
  const strays: string[] = [];
  const client = new LedMapperClient("wss://lamp.test/ws", {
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
  client.events = { onServerError: (code: string) => strays.push(code) };
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features });
  await p;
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
  const seen: ({ effectId: string } | null)[] = [];
  client.onSaving((x) => seen.push(x));
  /** A deck-A load answered by the lamp; `pushFirst`: its effect_saved came before the reply. */
  const load = async (id: string, pushFirst = false): Promise<void> => {
    const r = client.loadStoredEffect(id);
    assert.equal(s.last().type, "load_stored_effect");
    advance(5);
    if (pushFirst) s.receive({ type: "effect_saved", effectId: id });
    s.receive({ type: "result_ready", mapId: id });
    await r;
  };
  return { client, s, strays, advance, seen, load };
}

test("saving until the lamp says the effect is on its flash", async () => {
  const { client, s, strays, seen, load } = await lamp(["effect_saved"]);
  await load("glow");
  assert.deepEqual(client.saving, { effectId: "glow" });
  s.receive({ type: "effect_saved", effectId: "glow" });
  assert.equal(client.saving, null);
  assert.deepEqual(seen, [{ effectId: "glow" }, null]);
  assert.deepEqual(strays, [], "a push, not a stray");
});

test("a push that came before the reply: never saving", async () => {
  const { client, seen, load } = await lamp(["effect_saved"]);
  await load("glow", true);
  assert.equal(client.saving, null);
  assert.deepEqual(seen, []);
});

test("another effect's push doesn't end it; the hint goes away by itself", async () => {
  const { client, s, advance, seen, load } = await lamp(["effect_saved"]);
  await load("glow");
  s.receive({ type: "effect_saved", effectId: "older" });
  assert.deepEqual(client.saving, { effectId: "glow" });
  advance(SAVING_SHOW_MS - 1);
  assert.deepEqual(client.saving, { effectId: "glow" });
  advance(1);
  assert.equal(client.saving, null, "quietly gone, no error");
  assert.deepEqual(seen, [{ effectId: "glow" }, null]);
});

test("a newer load's hint isn't ended by the older one's timeout", async () => {
  const { client, advance, load } = await lamp(["effect_saved"]);
  await load("one");
  advance(SAVING_SHOW_MS - 100);
  await load("two");
  advance(200);
  assert.deepEqual(client.saving, { effectId: "two" });
});

test("older firmware (no effect_saved feature) looks as before: never saving", async () => {
  const { client, seen, load } = await lamp([]);
  await load("glow");
  assert.equal(client.saving, null);
  assert.deepEqual(seen, []);
});
