/**
 * A whole-mesh change the gateway refuses as busy (MESH_SEND_BUSY: its queue full for a
 * moment, e.g. while a member is restarting) and that nothing awaits (a committed slider
 * value) is sent again by itself, with its newest value: no toast, no error state. Only when
 * the mesh keeps refusing it for BUSY_GIVE_UP_MS does the lamp's Events list say so.
 * An older value never overwrites a newer one that went out meanwhile.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { installFakeDom } from "./fakeDom";

installFakeDom();

import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, type SocketLike } from "../src/net/client";
import { BUSY_GIVE_UP_MS, BUSY_RETRY_MS } from "../src/net/meshResend";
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
  all(): Sent[] {
    return this.sent.map((d) => decodeClient(d) as unknown as Sent);
  }
  last(): Sent {
    return decodeClient(this.sent[this.sent.length - 1]!) as unknown as Sent;
  }
  refuse(m: Sent): void {
    this.receive({ type: "mesh", result: { opId: m["opId"], error: "MESH_SEND_BUSY" } });
  }
}

const CODE_PARAMS = { ledCount: 64, bits: 6, encoding: "hue", symbols: 2, bitPeriodMs: 100, syncPattern: "on_off", cycleFrames: 8 };

/** A whole-mesh client on a hand-driven clock. */
async function meshClient() {
  let now = 0;
  let timers: { at: number; fn: () => void }[] = [];
  const sockets: FakeSocket[] = [];
  const strays: string[] = [];
  const lost: string[] = [];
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
  client.events = { onServerError: (code: string) => strays.push(code), onMeshChangeLost: (m: string) => lost.push(m) };
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null });
  await p;
  client.setMeshAll(true);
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
  return { client, s, sockets, strays, lost, advance };
}

/** The uniform slots a whole-mesh send carried (the client remembers what it relayed). */
function sentSlots(client: LedMapperClient, m: Sent): number[] {
  const sent = (client as unknown as { meshSent: Map<number, { msg: { values?: { slot?: number }[] } }> }).meshSent;
  return (sent.get(Number(m["opId"]))?.msg.values ?? []).map((v) => v.slot ?? 0);
}

test("a busy refusal is sent again by itself, with no error for the user", async () => {
  const { client, s, strays, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  const first = s.last();
  assert.equal(first.type, "mesh_send");
  const n = s.sent.length;
  s.refuse(first);
  advance(BUSY_RETRY_MS[0]! - 1);
  assert.equal(s.sent.length, n, "not before the first wait");
  advance(1);
  assert.equal(s.sent.length, n + 1, "sent again after the first wait");
  const again = s.last();
  assert.equal(again.type, "mesh_send");
  assert.notEqual(again["opId"], first["opId"], "a new op");
  assert.deepEqual(strays, [], "nothing for the user");
  assert.equal(client.isConnected, true);
});

test("an older refused value never overwrites a newer one sent meanwhile", async () => {
  const { client, s, strays, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.2] }, { slot: 2, value: [0.3] }], true);
  const old = s.last();
  client.setUniforms([{ slot: 1, value: [0.9] }], true); // slot 1 moved on
  const n = s.sent.length;
  s.refuse(old);
  advance(BUSY_RETRY_MS[0]!);
  assert.equal(s.sent.length, n + 1, "slot 2 still needs its value");
  // The re-send carries slot 2 only: slot 1's newest value (0.9) already went out.
  const again = s.last();
  assert.equal(again.type, "mesh_send");
  assert.ok(again["opId"] !== old["opId"]);
  assert.deepEqual(sentSlots(client, again), [2], "only slot 2 is sent again");
  // A change fully covered by a newer one is not sent again at all.
  client.setUniforms([{ slot: 3, value: [0.4] }], true);
  const b1 = s.last();
  client.setUniforms([{ slot: 3, value: [0.6] }], true);
  const m = s.sent.length;
  s.refuse(b1);
  advance(BUSY_RETRY_MS[BUSY_RETRY_MS.length - 1]!);
  assert.equal(s.sent.length, m, "the newer value carries the newest value");
  assert.deepEqual(strays, []);
});

test("the lamp's Events hear of it only when the mesh keeps refusing it (no toast)", async () => {
  const { client, s, strays, lost, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  let m = s.last();
  let tries = 0;
  for (;;) {
    const n = s.sent.length;
    s.refuse(m);
    if (lost.length > 0) break;
    advance(1000);
    assert.equal(s.sent.length, n + 1, "re-sent");
    m = s.last();
    tries++;
    assert.ok(tries < 20, "gives up in the end");
  }
  assert.equal(lost.length, 1, "one Events entry");
  assert.deepEqual(strays, [], "no stray error (no toast)");
  assert.ok(tries >= BUSY_GIVE_UP_MS / 1000 - 1, `gave up after ${tries} re-sends`);
});

test("an old slider value is not sent again after another effect was started", async () => {
  const { client, s, lost, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  const old = s.last();
  client.setEffect("other").catch(() => undefined);
  const n = s.sent.length;
  s.refuse(old);
  advance(BUSY_RETRY_MS[0]!);
  assert.equal(s.sent.length, n, "slot 1 means something else in the new effect");
  assert.deepEqual(lost, []);
});

test("a change is sent again to the lamps it was for, whatever is picked since", async () => {
  const { client, s, advance } = await meshClient();
  client.setMeshTargets([5]);
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  const old = s.last();
  client.setMeshTargets("all");
  s.refuse(old);
  advance(BUSY_RETRY_MS[0]!);
  const again = s.last();
  assert.notEqual(again["opId"], old["opId"], "sent again");
  assert.deepEqual((again["targets"] as { nodes?: number[] }).nodes, [5]);
  assert.deepEqual([...client.meshTargetNodes], [], "the screen's choice stays");
});

test("a newer change for other lamps: the old one is not sent over it, and Events say so", async () => {
  const { client, s, lost, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  const old = s.last();
  client.setMeshTargets([]); // the connected lamp alone
  client.setUniforms([{ slot: 1, value: [0.9] }], true);
  const n = s.sent.length;
  s.refuse(old);
  advance(BUSY_RETRY_MS[0]!);
  assert.equal(s.sent.length, n, "0.5 would undo 0.9 on the connected lamp");
  assert.equal(lost.length, 1);
});

test("nothing old is sent on a new connection", async () => {
  const { client, s, sockets, advance } = await meshClient();
  client.setUniforms([{ slot: 1, value: [0.5] }], true);
  s.refuse(s.last());
  const n = s.sent.length;
  s.close();
  advance(BUSY_GIVE_UP_MS);
  assert.equal(s.sent.length, n);
  for (const x of sockets.slice(1)) assert.ok(x.all().every((m) => m.type !== "mesh_send"));
});

test("a lost change is an abnormal Events entry with its own title", async () => {
  const { changeEvent, isAbnormal } = await import("../src/store/deviceEvents");
  const { eventTitle, eventMeta } = await import("../src/ui/screens/deviceEventsSheet");
  const e = changeEvent("dev-1", "the mesh is busy, try again", 5000);
  assert.equal(isAbnormal(e), true);
  assert.equal(eventTitle(e), "A change didn't reach the other lamps");
  assert.ok(eventMeta(e, 6000).includes("The mesh kept refusing it: the mesh is busy, try again"));
});
