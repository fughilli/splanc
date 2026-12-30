/** The iOS app's Web MIDI stand-in (src/midi/nativeMidi.ts), over a fake bridge. */

import assert from "node:assert/strict";
import { test } from "node:test";

import { MidiMessageSplitter, openNativeMidi, type MidiBridgePlugin } from "../src/midi/nativeMidi";

const split = (...packets: number[][]): number[][] => {
  const s = new MidiMessageSplitter();
  return packets.flatMap((p) => s.push(p)).map((m) => [...m]);
};

test("splitter: several messages in one packet, and running status", () => {
  assert.deepEqual(split([0xb0, 1, 2, 0x90, 60, 100]), [[0xb0, 1, 2], [0x90, 60, 100]]);
  assert.deepEqual(split([0xb0, 1, 2, 1, 3]), [[0xb0, 1, 2], [0xb0, 1, 3]]);
  assert.deepEqual(split([0xc2, 5, 0xe0, 0, 64]), [[0xc2, 5], [0xe0, 0, 64]]);
});

test("splitter: SysEx across packets, with realtime bytes inside", () => {
  assert.deepEqual(split([0xf0, 0, 1], [0xf8, 0x79], [2, 0xf7, 0xb0, 7, 9]), [
    [0xf0, 0, 1, 0x79, 2, 0xf7],
    [0xb0, 7, 9],
  ]);
});

test("splitter: a new status abandons an unfinished SysEx; stray data is dropped", () => {
  assert.deepEqual(split([5, 6, 0xf0, 1, 2, 0xb0, 7, 9, 0xf7]), [[0xb0, 7, 9]]);
});

function fakeBridge() {
  const on: Record<string, (e: never) => void> = {};
  const sent: { id: string; data: number[] }[] = [];
  const bridge = {
    start: async () => ({ inputs: [{ id: "1", name: "Twister" }], outputs: [{ id: "2", name: "Twister" }] }),
    send: async (m: { id: string; data: number[] }) => void sent.push(m),
    addListener: async (event: string, fn: (e: never) => void) => void (on[event] = fn),
  } as unknown as MidiBridgePlugin;
  return { bridge, sent, emit: (event: string, e: unknown) => on[event]!(e as never) };
}

test("access: routes packets to their input and backdates them by their age", async () => {
  const f = fakeBridge();
  const access = await openNativeMidi(f.bridge);
  const got: { data: number[]; t: number }[] = [];
  access.inputs.get("1")!.onmidimessage = (e) => got.push({ data: [...e.data!], t: e.timeStamp });
  f.emit("packets", { packets: [
    { id: "1", data: [0xb0, 1, 2], age: 20 },
    { id: "9", data: [0xb0, 1, 2], age: 0 },
    { id: "1", data: [0xb0, 1, 3], age: 5 },
  ] });
  assert.deepEqual(got.map((g) => g.data), [[0xb0, 1, 2], [0xb0, 1, 3]]);
  assert.ok(Math.abs(got[1]!.t - got[0]!.t - 15) < 1e-6);
});

test("access: hot-plug keeps existing ports and reports the change", async () => {
  const f = fakeBridge();
  const access = await openNativeMidi(f.bridge);
  const first = access.inputs.get("1");
  let changes = 0;
  access.onstatechange = () => void changes++;
  f.emit("ports", { inputs: [{ id: "1", name: "Twister" }, { id: "3", name: "Nano" }], outputs: [] });
  assert.equal(access.inputs.get("1"), first);
  assert.equal(access.inputs.get("3")!.name, "Nano");
  assert.equal(access.outputs.size, 0);
  f.emit("ports", { inputs: [], outputs: [] });
  assert.equal(access.inputs.size, 0);
  assert.equal(changes, 2);
});

test("access: send passes plain bytes to the right output", async () => {
  const f = fakeBridge();
  const access = await openNativeMidi(f.bridge);
  access.outputs.get("2")!.send([0xf0, 1, 0xf7]);
  assert.deepEqual(f.sent, [{ id: "2", data: [0xf0, 1, 0xf7] }]);
});
