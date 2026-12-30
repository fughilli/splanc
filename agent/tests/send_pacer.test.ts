/**
 * SendPacer (src/sendPacer.ts): while a player's TCP window is full, Node queues
 * writes behind the socket and later hands them to OpenSSL as ONE write, which
 * becomes TLS records of up to 16 KB; a C6 player closes the connection on a
 * record over 6144 bytes. The pacer must keep every such coalesced write within
 * 4 KB, keep message order, and still send a lone oversized message.
 */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { MAX_PENDING_BYTES, type Outgoing, SendPacer, byteLength } from "../src/sendPacer";

/** A socket whose kernel buffer is full until `drain()`: everything written meanwhile
 * sits in its backlog and leaves as one coalesced write (one TLS write). */
class StalledSocket {
  backlog: Outgoing[] = [];
  writes: number[] = []; // bytes per coalesced write
  sent: string[] = [];
  private done: (() => void)[] = [];

  get buffered(): number {
    return this.backlog.reduce((a, d) => a + byteLength(d), 0);
  }

  write(d: Outgoing, cb: () => void): void {
    this.backlog.push(d);
    this.done.push(cb);
  }

  drain(): void {
    if (this.backlog.length === 0) return;
    this.writes.push(this.buffered);
    for (const d of this.backlog) this.sent.push(typeof d === "string" ? d : Buffer.from(d).toString());
    this.backlog = [];
    const cbs = this.done;
    this.done = [];
    for (const cb of cbs) cb();
  }
}

function wire(sock: StalledSocket, pacer: SendPacer) {
  const pump = (): void =>
    pacer.pump(
      () => sock.buffered,
      (d) => sock.write(d, pump),
    );
  return {
    send(d: Outgoing) {
      pacer.push(d);
      pump();
    },
  };
}

describe("SendPacer", () => {
  test("a backlog of 1.2 KB frames never leaves as a write over 4 KB", () => {
    const sock = new StalledSocket();
    const pacer = new SendPacer();
    const ws = wire(sock, pacer);
    for (let i = 0; i < 100; i++) ws.send(`${String(i).padStart(4, "0")}${"x".repeat(1190)}`);
    assert.ok(pacer.queuedBytes > 100_000, "the rest waits in the pacer, not the socket");
    while (sock.backlog.length > 0) sock.drain();
    assert.equal(sock.sent.length, 100);
    assert.deepEqual(
      sock.sent.map((s) => Number(s.slice(0, 4))),
      [...Array(100).keys()],
      "order kept",
    );
    assert.ok(Math.max(...sock.writes) <= MAX_PENDING_BYTES, `writes: ${sock.writes}`);
    assert.equal(pacer.queuedBytes, 0);
  });

  test("without it the same backlog is one huge write (what closed the player)", () => {
    const sock = new StalledSocket();
    for (let i = 0; i < 100; i++) sock.write("x".repeat(1194), () => {});
    sock.drain();
    assert.ok((sock.writes[0] ?? 0) > 16384);
  });

  test("small messages share a write up to the limit", () => {
    const sock = new StalledSocket();
    const ws = wire(sock, new SendPacer());
    for (let i = 0; i < 40; i++) ws.send(new Uint8Array(100));
    sock.drain();
    assert.equal(sock.writes[0], 4000);
  });

  test("a lone oversized message still goes out, by itself", () => {
    const sock = new StalledSocket();
    const ws = wire(sock, new SendPacer());
    ws.send("a".repeat(100));
    ws.send("b".repeat(5000));
    ws.send("c".repeat(100));
    while (sock.backlog.length > 0) sock.drain();
    assert.deepEqual(sock.writes, [100, 5000, 100]);
  });

  test("clear drops what is held", () => {
    const sock = new StalledSocket();
    const pacer = new SendPacer();
    const ws = wire(sock, pacer);
    ws.send("x".repeat(3000));
    ws.send("y".repeat(3000));
    assert.equal(pacer.queuedBytes, 3000);
    pacer.clear();
    assert.equal(pacer.queuedBytes, 0);
  });
});
