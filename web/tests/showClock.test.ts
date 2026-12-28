/**
 * Show Mode's previews run in step with each other and with the connected lamp: one clock,
 * catching up instead of dropping time, and `shared state` copied as a mesh does it.
 */

import { stubModule } from "./moduleStubs";

import assert from "node:assert/strict";
import { test } from "node:test";

import { installFakeDom } from "./fakeDom";

installFakeDom();
Object.defineProperty(globalThis, "ImageData", {
  configurable: true,
  value: class {
    constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
  },
});

/** Integrates two phases: slot 0 is `shared state`, slot 1 plain. */
class FakeVm {
  static all: FakeVm[] = [];
  words: Float32Array = new Float32Array(4);
  arenaBytes: Uint8Array = new Uint8Array(0);
  rate = 1;
  time = 0;
  updates = 0;
  freed = false;
  constructor() { FakeVm.all.push(this); }
  set_uniform(_slot: number, v: Float32Array): void { this.rate = v[0]!; }
  set_topology(): void {}
  set_graph(): void {}
  set_texture(): void {}
  ticks = 0;
  last = -1;
  /** How often the program found the clock somewhere else, where a phase_sync() re-seeds. */
  jumps = 0;
  seek(ticks: number): void { this.ticks = ticks; }
  update(time: number, dt: number): void {
    this.updates++;
    const before = this.ticks;
    this.ticks = (before + Math.round(dt * 65536)) % 2 ** 32;
    if (before !== this.last) this.jumps++;
    this.last = this.ticks;
    this.time = time;
    this.words[0]! += dt * this.rate;
    this.words[1]! += dt;
  }
  shade_all(p: Float32Array): Uint8Array { return new Uint8Array(p.length); }
  state(): Uint32Array { return new Uint32Array(this.words.buffer.slice(0)); }
  set_state(w: Uint32Array): void { this.words = new Float32Array(new Uint32Array(w).buffer); }
  arena(): Uint8Array { return this.arenaBytes; }
  set_arena(b: Uint8Array): void { this.arenaBytes = b; }
  buffer(): Uint8Array { return new Uint8Array(0); }
  free(): void { this.freed = true; }
}
// A header with the shared-state flag, and its footer: slot 0, width 1.
const FXB = new Uint8Array(24);
FXB[5] = 0x40;
FXB.set([0, 1, 1], 21);
stubModule(/\/fx_compiler_wasm_pkg\.js$/, {
  __esModule: true,
  default: async () => undefined,
  fx_compile: () => ({ ok: true, bytecode: FXB, manifest: "[]", diagnostics: "[]" }),
});
stubModule(/\/fx_vm_wasm_pkg\.js$/, { __esModule: true, default: async () => undefined, FxPreview: FakeVm });

import { LiveTiles, wallNow } from "../src/fx/liveTiles";
import { sharedSlots, withShared } from "../src/fx/sharedState";
import { LampShowClock, pickOrigin } from "../src/ui/screens/lampShowClock";
import { roomPlace } from "../src/ui/screens/showFixtures";
import type { FxDebugLink } from "../src/fx/fxDebug";

const FRAME = 1000 / 60;

function harness() {
  let draw: ((now: number) => void) | undefined;
  const live = new LiveTiles(() => {}, (frame) => { draw = frame; });
  const start = performance.now();
  let now = start;
  const run = (frames: number): void => {
    for (let i = 0; i < frames; i++) {
      now += FRAME;
      const f = draw;
      draw = undefined;
      f?.(now);
    }
  };
  const add = async (id: number, deck = 0, since = wallNow(start)): Promise<FakeVm> => {
    const canvas = { width: 0, height: 0, getContext: () => ({ canvas, putImageData: () => {} }) };
    await live.add({
      id, assetRoot: "https://app.test/", source: "vec3 shade(Led l) { return vec3(l.uv, 0.5); }", animate: true,
      layout: undefined, uniforms: undefined, canvas: canvas as unknown as OffscreenCanvas, size: 24, show: { deck, since },
    });
    return FakeVm.all.at(-1)!;
  };
  return { live, run, add, skip: (ms: number) => { now += ms; }, at: () => wallNow(now) };
}

const apart = (a: FakeVm, b: FakeVm, slot = 0): number => Math.abs(a.words[slot]! - b.words[slot]!);
/** Tiles may take turns drawing, a frame apart. */
const IN_STEP = 1.5 / 60;

test("tiles that start at different moments show the same phase", async () => {
  const h = harness();
  const a = await h.add(1);
  h.run(37); // the second fixture's map took this long to load
  const b = await h.add(2);
  h.run(60);
  const c = await h.add(3);
  h.run(30);
  assert.ok(apart(a, b) < IN_STEP && apart(a, c) < IN_STEP, `${a.words[0]} ${b.words[0]} ${c.words[0]}`);
  // Cued together, so they agree on plain state as well.
  assert.ok(apart(a, c, 1) < IN_STEP);
  assert.ok(Math.abs(a.time - c.time) < IN_STEP);
});

test("a late tile takes over a phase that a knob has moved", async () => {
  const h = harness();
  const a = await h.add(1);
  h.run(60);
  h.live.setValues(1, [{ slot: 0, value: [3] }]);
  h.run(60);
  h.live.setValues(2, [{ slot: 0, value: [3] }]);
  const b = await h.add(2);
  h.run(10);
  assert.ok(apart(a, b) < 3 * IN_STEP, `${a.words[0]} ${b.words[0]}`);
});

test("a stall or a hidden tab loses no time", async () => {
  const h = harness();
  const a = await h.add(1);
  h.run(10);
  const before = a.words[0]!;
  h.skip(1000);
  h.run(1);
  assert.ok(Math.abs(a.words[0]! - before - 1) < 2 * IN_STEP);
  const at = a.words[0]!;
  const updates = a.updates;
  h.live.setPaused(true);
  h.skip(20 * 60_000);
  h.live.setPaused(false);
  h.run(1);
  assert.ok(Math.abs(a.words[0]! - at - 1200) < 0.5, `${a.words[0]! - at}`);
  assert.ok(a.updates - updates < 800, "a long gap is caught up in few steps");
});

test("a paused deck carries on from where it was", async () => {
  const h = harness();
  const a = await h.add(1);
  h.run(30);
  h.live.setFrozen(1, true);
  const held = a.words[0]!;
  h.run(120);
  assert.equal(a.words[0], held);
  h.live.setFrozen(1, false);
  h.run(2);
  assert.ok(a.words[0]! - held < 4 / 60 + IN_STEP, `${a.words[0]! - held}`);
});

test("the lamp's shared phase replaces the previews' on its deck only", async () => {
  const h = harness();
  const a = await h.add(1);
  const b = await h.add(2);
  const other = await h.add(3, 1);
  h.run(30);
  const plain = a.words[1]!;
  // The lamp has run for 100 s and read 42.0 a tenth of a second ago.
  const words = new Uint32Array(new Float32Array([42, 7, 0, 0]).buffer);
  h.live.sync({ origin: h.at() - 100_000, lamp: { deck: 0, time: 99.9, words } });
  const jumps = a.jumps;
  h.run(1);
  assert.equal(a.jumps, jumps, "the clock runs on, so a phase_sync() keeps the lamp's phase");
  for (const vm of [a, b]) {
    assert.ok(Math.abs(vm.words[0]! - 42.1) < 2 * IN_STEP, `${vm.words[0]}`);
    assert.ok(Math.abs(vm.time - 100) < 2 * IN_STEP, `${vm.time}`);
    assert.ok(vm.words[1]! - plain < 2 * IN_STEP, "its own state is left alone");
  }
  assert.ok(other.words[0]! < 1);
  assert.ok(Math.abs(other.time - 100) < 2 * IN_STEP, "both decks are on the lamp's clock");
});

test("shared slots come from the program's footer", () => {
  assert.deepEqual(sharedSlots(FXB), [[0, 1]]);
  assert.deepEqual(sharedSlots(new Uint8Array(24)), []);
  assert.deepEqual([...withShared(new Uint32Array([1, 2, 3]), new Uint32Array([7, 8, 9]), [[1, 1]])], [1, 8, 3]);
});

test("the clock follows the quickest answer, and a new time base", () => {
  const samples = [{ origin: 1000, rtt: 10 }, { origin: 1030, rtt: 80 }];
  assert.equal(pickOrigin(samples), 1000);
  samples.push({ origin: 90_000, rtt: 60 });
  assert.equal(pickOrigin(samples), 90_000);
  assert.equal(samples.length, 1);
});

test("reading the lamp: decks that play what the page shows; a paused lamp is left alone", async () => {
  let now = 50_000;
  let asked = 0;
  let paused = false;
  const link = {
    fxDebugControl: async () => {
      asked++;
      now += 20;
      return { type: "fx_debug", state: {
        paused, holdRemainingMs: 60_000, time: 5, dt: 0.02, frame: 100,
        decks: [{ deck: 0, effectId: "a", renders: true }, { deck: 1, effectId: "other", renders: true }],
      } };
    },
    getFxSnapshot: async () => ({ type: "fx_debug", chunk: { deck: 0, frame: 102, paused: false, data: btoa("\x01\0\0\0\x02\0\0\0") } }),
    debugFxLed: async () => { throw new Error("not used"); },
  } as unknown as FxDebugLink;
  const clock = new LampShowClock(link, () => now);
  const read = await clock.read(["a", "b"]);
  assert.equal(read[0]!.origin, 50_010 - 5010);
  assert.equal(read.length, 2);
  assert.equal(read[1]!.lamp!.deck, 0);
  assert.ok(Math.abs(read[1]!.lamp!.time - 5.04) < 1e-6);
  assert.deepEqual([...read[1]!.lamp!.words], [1, 2]);
  paused = true;
  assert.deepEqual(await clock.read(["a", "b"]), []);
  const calls = asked;
  assert.deepEqual(await clock.read(["a", "b"]), []);
  assert.equal(asked, calls, "asking again would renew the hold");
});

test("a fixture's place in the room, as the lamp reports it", () => {
  assert.equal(roomPlace(undefined), undefined);
  const self = { room: "bar", translation: [0, 0, 0], rotation: [], scale: 0, roomMin: [-1, 0, -1], roomMax: [1, 2, 1] };
  assert.deepEqual(roomPlace(self), { pose: [0, 0, 0, 0, 0, 0, 1, 0], bounds: [-1, 0, -1, 1, 2, 1] });
  assert.deepEqual(roomPlace({ room: "bar", translation: [1, 2, 3] }, self),
    { pose: [1, 2, 3, 0, 0, 0, 1, 0], bounds: [-1, 0, -1, 1, 2, 1] }, "a member in the same room shares its box");
  assert.deepEqual(roomPlace({ room: "hall", translation: [1, 2, 3] }, self), { pose: [1, 2, 3, 0, 0, 0, 1, 0] });
});
