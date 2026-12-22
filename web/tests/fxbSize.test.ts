/**
 * The effect size check (net/fxbSize.ts): a device's effect buffer from its welcome
 * ("fx_max=<bytes>", else 4 KiB on a C6, unknown on an older "fx_wide" device), and
 * the client refusing a bigger effect before sending any of it, or failing at once
 * when the device refuses one mid-upload (error{effect_too_large} for a window).
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ServerMessage } from "@ledmapper/protocol";
import { LedMapperClient, ServerErrorReply, type SocketLike } from "../src/net/client";
import { C6_FX_MAX_BYTES, fxbSizeProblem, maxEffectBytesFor, meshMemberSizeProblem } from "../src/net/fxbSize";
import { decodeClient, encodeServer } from "../src/net/proto";
import { CODE_PARAMS } from "./deviceFakes";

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

test("maxEffectBytesFor: fx_max wins, a C6 without it holds 4 KiB, an older wide device can't say", () => {
  assert.equal(maxEffectBytesFor(["effects", "fx_max=16384", "fx_wide"]), 16384);
  assert.equal(maxEffectBytesFor(["effects", "fx_max=4096"]), 4096);
  assert.equal(maxEffectBytesFor(["effects", "fx_link"]), C6_FX_MAX_BYTES);
  assert.equal(maxEffectBytesFor([]), 4096);
  assert.equal(maxEffectBytesFor(["fx_wide"]), null);
  // A malformed value is ignored, not trusted.
  assert.equal(maxEffectBytesFor(["fx_max=lots", "fx_wide"]), null);
  assert.equal(maxEffectBytesFor(["fx_max=0"]), 4096);
});

test("fxbSizeProblem: at the limit is fine, one byte over says so", () => {
  assert.equal(fxbSizeProblem(new Uint8Array(4096), ["fx_max=4096"]), null);
  assert.match(fxbSizeProblem(new Uint8Array(4097), ["fx_max=4096"]) ?? "", /4097 bytes.*4096 bytes/);
  assert.equal(fxbSizeProblem(new Uint8Array(100_000), ["fx_wide"]), null);
});

async function connected(features: string[]): Promise<{ client: LedMapperClient; s: FakeSocket }> {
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
  });
  const p = client.connect();
  const s = sockets[0]!;
  s.open();
  s.receive({ type: "welcome", sessionId: "s-1", codeParams: CODE_PARAMS, solverBenchMs: null, features });
  await p;
  return { client, s };
}

const uploads = (s: FakeSocket) => s.allSent().filter((m) => m.type === "upload_chunk" || m.type === "submit_effect");

test("submitEffect refuses an effect past the device's buffer before sending any of it", async () => {
  const { client, s } = await connected(["effects", "fx_max=4096"]);
  const before = uploads(s).length;
  await assert.rejects(client.submitEffect("fx-huge", new Uint8Array(10_583), true), (e: unknown) => {
    assert.ok(e instanceof ServerErrorReply);
    assert.equal(e.code, "effect_too_large");
    return true;
  });
  assert.equal(uploads(s).length, before, "nothing went out");
});

test("a C6 that doesn't say its limit gets 4 KiB; a wide one that doesn't say is left to answer", async () => {
  const c6 = await connected(["effects"]);
  await assert.rejects(c6.client.submitEffect("fx", new Uint8Array(4097), true), /effect_too_large|4097 bytes/);
  assert.equal(uploads(c6.s).length, 0);
  const wide = await connected(["effects", "fx_wide"]);
  const p = wide.client.submitEffect("fx", new Uint8Array(6000), true);
  await new Promise((r) => setImmediate(r));
  assert.ok(uploads(wide.s).length > 0, "sent: the device decides");
  wide.s.receive({ type: "error", code: "effect_too_large", message: "" });
  await assert.rejects(p, /effect_too_large/);
});

test("a window the device refuses mid-upload (effect_too_large) fails the upload at once", async () => {
  // A P4 (16 KiB) asked for 10 KiB: the client sends; if the device's reassembly can't
  // take it, its answer to that window ends the wait (no hang at "Uploading...").
  const { client, s } = await connected(["effects", "fx_max=16384"]);
  const p = client.submitEffect("fx-big", new Uint8Array(10_000), true);
  await new Promise((r) => setImmediate(r));
  const first = s.lastSent() as { type: string; seq: number; last: boolean };
  assert.equal(first.type, "upload_chunk");
  assert.equal(first.seq, 0);
  assert.equal(first.last, false);
  s.receive({ type: "error", code: "effect_too_large", message: "fxb exceeds this player's effect buffer" });
  await assert.rejects(p, (e: unknown) => e instanceof ServerErrorReply && e.code === "effect_too_large");
});

test("a whole-mesh share is refused too: the gateway must hold the whole effect to share it", async () => {
  const { client, s } = await connected(["effects", "mesh", "fx_max=4096"]);
  await assert.rejects(client.meshShareEffect("fx-share", new Uint8Array(5000)), /effect_too_large|5000 bytes/);
  assert.equal(
    s.allSent().filter((m) => m.type === "upload_chunk" || m.type === "mesh_send").length,
    0,
    "nothing went out",
  );
});

test("meshMemberSizeProblem: the smallest member that says, among those the share goes to", () => {
  const members = [{ node: 0x1130, fxMax: 16384 }, { node: 0x7950, fxMax: 4096 }, { node: 0x2222 }];
  assert.equal(meshMemberSizeProblem(new Uint8Array(4096), members), null);
  assert.match(meshMemberSizeProblem(new Uint8Array(5000), members) ?? "", /5000 bytes.*4096 bytes lamp 7950/);
  // Only the targeted members count; a group (or members that don't say) can't be told.
  assert.equal(meshMemberSizeProblem(new Uint8Array(5000), members, { nodes: [0x1130] }), null);
  assert.equal(meshMemberSizeProblem(new Uint8Array(5000), members, { nodes: [0x2222] }), null);
  assert.equal(meshMemberSizeProblem(new Uint8Array(5000), members, { group: 3 }), null);
  assert.equal(meshMemberSizeProblem(new Uint8Array(5000), []), null);
});

test("a whole-mesh share bigger than a member's fx_max is refused before any of it is sent", async () => {
  // A P4 gateway (16 KiB) with a C6 member (4 KiB) in its member list.
  const { client, s } = await connected(["effects", "mesh", "fx_max=16384"]);
  const got = client.getMesh();
  s.receive({
    type: "mesh",
    state: { on: true, member: true, members: [{ node: 0x7950, fxMax: 4096 }, { node: 0x1130, fxMax: 16384 }] },
  });
  const state = await got;
  assert.equal(state.members?.[0]?.fxMax, 4096, "fx_max crosses the wire");
  const before = s.allSent().length;
  await assert.rejects(client.meshShareEffect("fx-share", new Uint8Array(6000)), (e: unknown) => {
    assert.ok(e instanceof ServerErrorReply);
    assert.equal(e.code, "effect_too_large");
    assert.match(e.message, /lamp 7950/);
    return true;
  });
  assert.equal(s.allSent().length, before, "nothing went out");
  // Sent only to the 16 KiB member, it goes.
  const p = client.meshShareEffect("fx-share", new Uint8Array(6000), { nodes: [0x1130] });
  await new Promise((r) => setImmediate(r));
  assert.ok(s.allSent().length > before, "sent to the member that holds it");
  void p.catch(() => undefined);
});
