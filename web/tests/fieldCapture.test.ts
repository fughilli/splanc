import assert from "node:assert/strict";
import { test } from "node:test";
import { BoardTrack, mulawWavHeader, safeName, tarParts } from "../src/net/fieldCapture";
import type { PcmPush } from "../src/net/client";

function push(first: number, n: number, v = 0x10, tMeshUs: number | null = 1_000_000): PcmPush {
  return { first, rateHz: 16000, samples: new Int16Array(n), mulaw: new Uint8Array(n).fill(v), tMeshUs };
}

const lines = (s: string): Record<string, unknown>[] => s.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));

test("audio: contiguous pushes append; a gap is filled with silence and logged; overlap skipped", () => {
  const t = new BoardTrack("k", "Splanc 01");
  t.onPcm(push(0, 100, 1), 0);
  t.onPcm(push(100, 50, 2), 10);
  t.onPcm(push(200, 10, 3), 20); // 50 lost
  t.onPcm(push(205, 10, 4), 30); // 5 overlap
  const { audio, events } = t.drain();
  assert.equal(audio.length, 100 + 50 + 50 + 10 + 5);
  assert.equal(audio[0], 1);
  assert.equal(audio[150], 0xff);
  assert.equal(audio[200], 3);
  assert.equal(audio[214], 4);
  assert.equal(t.stats.gaps, 1);
  assert.equal(t.stats.lostSamples, 50);
  const ev = lines(events);
  assert.deepEqual(ev.find((e) => e.k === "gap"), { rx: 20, k: "gap", at: 150, lost: 50, filled: 50 });
  // One pcm alignment line per second of phone time.
  assert.equal(ev.filter((e) => e.k === "pcm").length, 1);
  assert.equal(ev.find((e) => e.k === "pcm")!.t_mesh_us, 1_000_000);
  // Drained: nothing left.
  assert.deepEqual(t.drain(), { audio: new Uint8Array(0), events: "" });
});

test("a restarted stream (index back to 0) keeps appending and is logged", () => {
  const t = new BoardTrack("k", "a");
  t.onPcm(push(0, 4000), 0);
  t.onPcm(push(0, 100), 5000);
  assert.equal(t.stats.restarts, 1);
  assert.equal(t.stats.samples, 4100);
  assert.ok(lines(t.drain().events).some((e) => e.k === "restart"));
});

test("beat views, links and marks become event lines", () => {
  const t = new BoardTrack("k", "a");
  t.onBeat({ type: "beat_debug", node: 3, outBpm: 120, peers: [{ node: 4, phaseDiff: 0.01 }] }, 100);
  t.link(150, "lost");
  t.mark(200, "drop");
  const ev = lines(t.drain().events);
  assert.deepEqual(ev[0], { rx: 100, k: "beat", node: 3, outBpm: 120, peers: [{ node: 4, phaseDiff: 0.01 }] });
  assert.deepEqual(ev[1], { rx: 150, k: "link", state: "lost" });
  assert.deepEqual(ev[2], { rx: 200, k: "mark", label: "drop", at: 0 });
  assert.equal(t.stats.lastBeat?.outBpm, 120);
});

test("mu-law WAV header", () => {
  const h = mulawWavHeader(1000, 16000);
  const dv = new DataView(h.buffer);
  assert.equal(String.fromCharCode(...h.subarray(0, 4)), "RIFF");
  assert.equal(dv.getUint16(20, true), 7);
  assert.equal(dv.getUint32(24, true), 16000);
  assert.equal(String.fromCharCode(...h.subarray(50, 54)), "data");
  assert.equal(dv.getUint32(54, true), 1000);
  assert.equal(h.length, 58);
});

test("tar: ustar headers, 512-byte padding, end blocks", async () => {
  const parts = tarParts([{ name: "a.txt", parts: [new TextEncoder().encode("hello")], size: 5 }], 0);
  const b = new Uint8Array(await new Blob(parts).arrayBuffer());
  assert.equal(b.length, 512 + 512 + 1024);
  assert.equal(new TextDecoder().decode(b.subarray(0, 5)), "a.txt");
  assert.equal(new TextDecoder().decode(b.subarray(257, 262)), "ustar");
  assert.equal(new TextDecoder().decode(b.subarray(124, 135)), "00000000005");
  // The checksum: the header's bytes summed with the checksum field as spaces.
  const h = b.slice(0, 512);
  const stored = parseInt(new TextDecoder().decode(h.subarray(148, 154)), 8);
  h.fill(32, 148, 156);
  assert.equal(stored, h.reduce((a, x) => a + x, 0));
  assert.equal(new TextDecoder().decode(b.subarray(512, 517)), "hello");
});

test("safe names", () => {
  assert.equal(safeName("Splanc 01"), "Splanc_01");
  assert.equal(safeName("#debug/../x"), "debug_.._x");
  assert.equal(safeName("***"), "fixture");
});
