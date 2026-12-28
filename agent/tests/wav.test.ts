import assert from "node:assert/strict";
import { test } from "node:test";
import { PcmAssembler, encodeWav } from "../src/wav";

test("wav header: 16-bit mono at the rate, data after 44 bytes", () => {
  const w = encodeWav(new Int16Array([1, -2, 3]), 16000);
  const dv = new DataView(w.buffer);
  assert.equal(String.fromCharCode(...w.subarray(0, 4)), "RIFF");
  assert.equal(dv.getUint32(24, true), 16000);
  assert.equal(dv.getUint32(40, true), 6);
  assert.equal(dv.getInt16(46, true), -2);
  assert.equal(w.length, 50);
});

test("assembler: in order, a gap zero-filled and counted, an overlap skipped, capped", () => {
  const a = new PcmAssembler(10);
  a.push(0, new Int16Array([1, 2, 3]));
  a.push(5, new Int16Array([6, 7])); // gap of 2
  a.push(6, new Int16Array([7, 8])); // overlaps one
  a.push(8, new Int16Array([9, 10, 11, 12])); // past the end
  assert.deepEqual([...a.buf], [1, 2, 3, 0, 0, 6, 7, 8, 9, 10]);
  assert.equal(a.gaps, 1);
  assert.equal(a.lost, 2);
  assert.ok(a.done);
});

test("mu-law decode matches G.711 reference points (audio_ffi.rs `mulaw`)", async () => {
  const { mulawDecode } = await import("../../web/src/net/client");
  assert.equal(mulawDecode(0xff), 0);
  assert.equal(Math.abs(mulawDecode(0x7f)), 0); // negative zero
  assert.equal(mulawDecode(0x80), 32124);
  assert.equal(mulawDecode(0x00), -32124);
  // Monotonic over the positive half (0xff down to 0x80).
  for (let u = 0xff; u > 0x80; u--) assert.ok(mulawDecode(u - 1) > mulawDecode(u), String(u));
});
