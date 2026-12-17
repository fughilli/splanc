/**
 * Rendering budgets for WebM tiles and worker-rendered Effects library thumbnails.
 * Each uncached preview runs
 * the real firmware VM, so the tiles must never all render at once, animate
 * off-screen, or outlive the list they belong to. The bounds pinned here drive
 * the REAL tile pipeline — previewCache → compile → VM → webm encode → live
 * canvas fallback — on the fake DOM, with the compiler / VM wasm packages faked
 * (moduleStubs.ts) and visibility driven through the fake IntersectionObserver:
 *
 *   - lazy: nothing renders until a tile scrolls into view (150 px early);
 *   - bounded: at most 3 renders in flight; the rest queue, and a failing effect
 *     frees its slot without spinning up a VM;
 *   - live tiles animate only while visible; a list rebuild (`reset`) frees every
 *     VM, revokes every clip URL, drops queued renders, and stops observing;
 *   - a cached clip is replayed without compiling or running the VM;
 *   - a live tile redraws at most 30×/s on any display and caps its catch-up
 *     after a stall (no burst of hundreds of VM frames).
 */

import { stubModule } from "./moduleStubs";

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { inflateSync } from "node:zlib";

import { installFakeDom, asFake, fire, type FakeDomHandle, type FakeElement } from "./fakeDom";

const dom: FakeDomHandle = installFakeDom();

Object.defineProperty(globalThis, "ImageData", {
  configurable: true,
  value: class {
    constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
  },
});

// <video> elements need play()/pause() (browser media API) on the fake DOM.
{
  const doc = document as unknown as Record<string, unknown>;
  const create = document.createElement;
  doc["createElement"] = function (this: Document, tag: string) {
    const el = create.call(document, tag);
    if (tag === "video") {
      const v = asFake(el);
      v["play"] = async () => void (v["plays"] = Number(v["plays"] ?? 0) + 1);
      v["pause"] = () => void (v["pauses"] = Number(v["pauses"] ?? 0) + 1);
    }
    return el;
  };
}

// -- fake wasm packages (fx_compiler + fx_vm) ----------------------------------------

const vm = { created: 0, freed: 0, instances: [] as FakeVm[] };
const compiled: string[] = [];
let shadeLevel = (ticks: number): number => ticks;
stubModule(/\/fx_compiler_wasm_pkg\.js$/, {
  __esModule: true,
  default: async () => undefined,
  fx_compile: (src: string) => {
    compiled.push(src);
    const ok = !src.includes("BROKEN");
    return { ok, bytecode: new Uint8Array([1, 2, 3]), manifest: "[]", diagnostics: ok ? "[]" : '[{"line":0,"col":0,"msg":"x"}]' };
  },
});
class FakeVm {
  ticks = 0;
  shades = 0;
  constructor() {
    vm.created++;
    vm.instances.push(this);
  }
  set_uniform(): void {}
  set_topology(): void {}
  set_graph(): void {}
  set_texture(): void {}
  update(): void {
    this.ticks++;
  }
  shade_all(positions: Float32Array): Uint8Array {
    this.shades++;
    return new Uint8Array(positions.length).fill(shadeLevel(this.ticks));
  }
  free(): void {
    vm.freed++;
  }
}
stubModule(/\/fx_vm_wasm_pkg\.js$/, { __esModule: true, default: async () => undefined, FxPreview: FakeVm });

import { EffectThumbnailLoops, MAX_RENDERING, thumbnailMemory } from "../src/ui/screens/effectThumbnailLoops";
import { EffectFixturePreview } from "../src/ui/screens/effectFixturePreview";
import { LiveEffectPreview } from "../src/fx/livePreview";
import { generateFixture } from "../src/effects/fixtures";
import { thumbnailCache } from "../src/store/previewCache";
import { renderThumbnail, type ThumbnailReply, type ThumbnailRequest } from "../src/fx/thumbnailFrames";

const SRC = (n: number): string => `// effect ${n}\nvec3 shade(Led l) { return vec3(l.uv, 0.5); }`;

const realRevoke = URL.revokeObjectURL;
let revoked: string[] = [];

let controllers: Array<{ dispose(): void }> = [];

class FakeWorker {
  onmessage?: (event: MessageEvent<ThumbnailReply>) => void;
  messages: ThumbnailRequest[] = [];
  terminated = false;

  postMessage(message: ThumbnailRequest): void {
    this.messages.push(message);
  }

  reply(data: ThumbnailReply): void {
    this.onmessage?.({ data } as MessageEvent<ThumbnailReply>);
  }

  terminate(): void {
    this.terminated = true;
  }

  get renders() {
    return this.messages.flatMap((message) => "render" in message ? [message.render] : []);
  }
}

const getThumbnail = thumbnailCache.get;
const putThumbnail = thumbnailCache.put;
const thumbnails = new Map<string, Awaited<ReturnType<typeof getThumbnail>>>();
const poster = new Blob(["poster"], { type: "image/png" });
const loop = new Blob(["loop"], { type: "image/png" });

function loopController(animate: boolean) {
  const worker = new FakeWorker();
  const tiles = new EffectThumbnailLoops(animate, () => worker as unknown as Worker);
  controllers.push(tiles);
  return { tiles, worker };
}

beforeEach(() => {
  thumbnails.clear();
  thumbnailCache.get = async (id, key) => thumbnails.get(JSON.stringify([id, key]));
  thumbnailCache.put = async (id, key, poster, loop, engine) => void thumbnails.set(JSON.stringify([id, key]), { poster, loop, engine });
  thumbnailMemory.clear();
  vm.created = vm.freed = 0;
  vm.instances = [];
  compiled.length = 0;
  shadeLevel = (ticks) => ticks;
  revoked = [];
  URL.revokeObjectURL = (u: string) => {
    revoked.push(u);
    realRevoke(u);
  };
});
afterEach(() => {
  for (const t of controllers) t.dispose();
  controllers = [];
  thumbnailCache.get = getThumbnail;
  thumbnailCache.put = putThumbnail;
  URL.revokeObjectURL = realRevoke;
  document.body.replaceChildren();
  dom.flushAnimationFrames();
});

/** Let the async render chain (lookup → compile → VM → encode → live) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r));
}

/** An effects list: n thumbnail cells registered with the tiles controller. */
function list(tiles: EffectThumbnailLoops, n: number, src: (i: number) => string = SRC): FakeElement[] {
  const thumbs: FakeElement[] = [];
  for (let i = 0; i < n; i++) {
    const thumb = asFake(document.createElement("div"));
    thumb.className = "map-thumb";
    thumb.textContent = "✨";
    document.body.appendChild(thumb as unknown as Node);
    tiles.observe(thumb as unknown as HTMLElement, `fx-${i}`, src(i));
    thumbs.push(thumb);
  }
  return thumbs;
}
const shows = (el: FakeElement): string => el.firstElementChild?.localName ?? "placeholder";

test("reduced motion uses a still and schedules no frame clock", async () => {
  const { tiles, worker } = loopController(false);
  const [thumb] = list(tiles, 1);
  dom.intersect(thumb!, true);
  await settle();
  const job = worker.renders[0]!;
  assert.equal(job.animate, false);
  worker.reply({ id: job.id, poster });
  worker.reply({ id: job.id, loop: null });
  assert.equal(shows(thumb!), "img");
  assert.equal(dom.pendingAnimationFrames, 0);
});

test("the fixture preview keeps one VM and only animates while visible and playing", async () => {
  const preview = new EffectFixturePreview();
  controllers.push(preview);
  document.body.append(preview.el);
  const effect = { id: "fx", name: "Example", source: SRC(0), tags: [], createdAt: "", updatedAt: "" };
  const update = (playing: boolean) => preview.update(effect, null, playing, [], null);
  update(true);
  await settle();
  assert.equal(vm.created, 0, "off-screen fixtures do not compile");

  dom.intersect(asFake(preview.el), true);
  await settle();
  assert.equal(vm.created, 1);
  dom.flushAnimationFrames(1000);
  const instance = vm.instances[0]!;
  assert.ok(instance.ticks > 0);

  update(false);
  assert.equal(dom.pendingAnimationFrames, 0);
  update(true);
  assert.equal(vm.created, 1, "resume uses the paused VM");

  dom.document.hidden = true;
  try {
    fire(document, "visibilitychange");
    const ticks = instance.ticks;
    dom.flushAnimationFrames(2000);
    assert.equal(instance.ticks, ticks);
  } finally {
    dom.document.hidden = false;
    fire(document, "visibilitychange");
  }
  dom.flushAnimationFrames(3000);
  dom.intersect(asFake(preview.el), false);
  assert.equal(dom.pendingAnimationFrames, 0);
});

test("the fixture preview keeps its frame while the real layout's render loads", async () => {
  const preview = new EffectFixturePreview();
  controllers.push(preview);
  document.body.append(preview.el);
  const effect = { id: "fx", name: "Example", source: SRC(0), tags: [], createdAt: "", updatedAt: "" };
  preview.update(effect, null, false, [], null);
  dom.intersect(asFake(preview.el), true);
  await settle();
  const sample = asFake(preview.el).querySelector("canvas")!;
  assert.equal(sample.hidden, false, "the sample render is up");
  const hint = asFake(preview.el).querySelector(".fxhome-stage-hint")!;

  // The fixture's real layout arrives: the sample frame stays until the new one paints.
  const layout = { map: generateFixture("grid", { count: 16, seed: 1, jitterFrac: 0 }) };
  preview.update(effect, layout, false, [], null);
  assert.equal(asFake(preview.el).querySelector("canvas"), sample);
  assert.equal(sample.hidden, false);
  assert.equal(hint.hidden, true, "no Loading preview… in between");
  await settle();
  const fixture = asFake(preview.el).querySelector("canvas")!;
  assert.notEqual(fixture, sample, "the new render swapped in");
  assert.equal(fixture.hidden, false);
  assert.equal(asFake(preview.el).querySelectorAll("canvas").length, 1);
  assert.equal(vm.freed, 1, "the previous render's VM was released");
});

test("the fixture preview paints a still under reduced motion", async () => {
  const mediaMatcher = dom.window.mediaMatcher;
  dom.window.mediaMatcher = (query) => query === "(prefers-reduced-motion: reduce)";
  try {
    const preview = new EffectFixturePreview();
    controllers.push(preview);
    document.body.append(preview.el);
    preview.update({ id: "fx", name: "Example", source: SRC(0), tags: [], createdAt: "", updatedAt: "" }, null, true, [], null);
    dom.intersect(asFake(preview.el), true);
    await settle();
    const canvas = asFake(preview.el).querySelector("canvas")!;
    assert.equal(canvas.hidden, false);
    assert.equal(dom.pendingAnimationFrames, 0);
  } finally {
    dom.window.mediaMatcher = mediaMatcher;
  }
});

test("sample and custom cards both reuse a cached loop until their source changes", async () => {
  const { tiles, worker } = loopController(true);
  const ids = ["builtin-rainbow-sweep", "new-effect"];
  function show(source: string): void {
    tiles.reset();
    for (const id of ids) {
      const host = document.createElement("div");
      document.body.append(host);
      tiles.observe(host, id, source);
      dom.intersect(asFake(host), true);
    }
  }
  show(SRC(0));
  await settle();
  assert.equal(worker.renders.length, 2);
  for (const job of worker.renders) {
    worker.reply({ id: job.id, poster });
    worker.reply({ id: job.id, loop });
  }
  show(SRC(0));
  await settle();
  assert.equal(worker.renders.length, 2, "both rows loaded from cache");
  assert.equal(document.body.querySelectorAll("img").length, 2);
  assert.equal(dom.pendingAnimationFrames, 0);
  show(SRC(42));
  await settle();
  assert.equal(worker.renders.length, 4, "new source replaces the old loop for either ID");
});

test("off-screen and hidden cards cancel recordings; off-screen drops native image playback [rr:PR-33]", async () => {
  const { tiles, worker } = loopController(true);
  const thumbs = list(tiles, MAX_RENDERING + 2);
  await settle();
  assert.equal(worker.renders.length, 0);
  for (const thumb of thumbs) dom.intersect(thumb, true);
  await settle();
  assert.equal(worker.renders.length, MAX_RENDERING, "at most three thumbnails render at once");
  const first = worker.renders[0]!.id;
  worker.reply({ id: first, poster });
  assert.equal(shows(thumbs[0]!), "img");
  dom.intersect(thumbs[0]!, false);
  assert.ok(worker.messages.some(message => "cancel" in message && message.cancel === first));
  assert.equal(worker.renders.length, MAX_RENDERING + 1, "the next card took the free slot");
  worker.reply({ id: first, loop });
  assert.equal(shows(thumbs[0]!), "placeholder", "a late worker message can't restart playback");
  assert.equal(revoked.length, 1);

  // A hidden page stops recording but keeps the frame: the tab comes back
  // showing it, not a blank tile (a hidden page paints nothing anyway).
  const second = worker.renders[1]!.id;
  worker.reply({ id: second, poster });
  const frame = thumbs[1]!.firstElementChild;
  dom.document.hidden = true;
  try {
    fire(document, "visibilitychange");
    assert.equal(thumbs[1]!.firstElementChild, frame);
    assert.ok(worker.messages.some(message => "cancel" in message && message.cancel === second));
  } finally {
    dom.document.hidden = false;
  }
  fire(document, "visibilitychange");
  assert.equal(thumbs[1]!.firstElementChild, frame, "still the same frame on return, before the cache answers");
  await settle();
  assert.equal(shows(thumbs[1]!), "img");
  tiles.dispose();
  assert.equal(worker.terminated, true);
});

test("switching thumbnail animation keeps each tile's frame until the new one is ready", async () => {
  const { tiles, worker } = loopController(true);
  const thumbs = list(tiles, 2);
  for (const thumb of thumbs) dom.intersect(thumb, true);
  await settle();
  for (const job of worker.renders) {
    worker.reply({ id: job.id, poster });
    worker.reply({ id: job.id, loop });
  }
  const frames = thumbs.map((t) => t.firstElementChild);
  assert.ok(frames.every((f) => f?.localName === "img"));
  tiles.setAnimate(false);
  assert.deepEqual(thumbs.map((t) => t.firstElementChild), frames, "no blank tile while the still loads");
  await settle();
  assert.ok(thumbs.every((t) => shows(t) === "img"), "the cached still swapped in place");
  tiles.setAnimate(true);
  assert.ok(thumbs.every((t) => shows(t) === "img"));
  await settle();
  assert.ok(thumbs.every((t) => shows(t) === "img"));
});

async function record(source: string, animate = true) {
  const signal = new AbortController().signal;
  let poster: Blob | undefined;
  const result = await renderThumbnail({
    id: 1, assetRoot: "https://app.test/", source, animate, layout: undefined, uniforms: undefined,
  }, (value) => { poster = value; }, signal);
  assert.ok(poster);
  return { poster, ...result };
}

async function readPreview(blob: Blob): Promise<{ pixels: number[]; frameRate: number }> {
  const png = Buffer.from(await blob.arrayBuffer());
  let frameRate = 0;
  const pixels: number[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) {
    const name = png.toString("ascii", at + 4, at + 8);
    const end = at + 8 + png.readUInt32BE(at);
    if (name === "fcTL") frameRate = png.readUInt16BE(at + 30) / png.readUInt16BE(at + 28);
    if (name === "IDAT") pixels.push(inflateSync(png.subarray(at + 8, end))[1]!);
    if (name === "fdAT") pixels.push(inflateSync(png.subarray(at + 12, end))[1]!);
  }
  return { pixels, frameRate };
}

test("encoded loops keep the original tempo and smoothly wrap recurring or aperiodic shaders", async () => {
  // PNG frames encode ten 60 Hz simulation ticks per thumbnail sample.
  shadeLevel = (ticks) => 30 + Math.floor(((ticks - 1) % 240) / 10);
  const periodic = await record(SRC(0));
  const period = await readPreview(periodic.loop!);
  assert.equal(period.frameRate, 6);
  assert.deepEqual(period.pixels, Array.from({ length: 24 }, (_, i) => 30 + i));
  assert.deepEqual((await readPreview(periodic.still!)).pixels, [31]);
  assert.equal(vm.freed, 1);

  shadeLevel = (ticks) => 20 + Math.floor((ticks - 1) / 10);
  const aperiodic = await record(SRC(0));
  const frames = (await readPreview(aperiodic.loop!)).pixels;
  assert.equal(frames.length, 67);
  assert.equal(frames.at(-1), 24, "the fade reaches the opening sequence");
  assert.equal(frames[0], 25, "the wrap continues the same sequence");
});

test("static and reduced-motion renders release their VM, while delayed effects still animate", async () => {
  shadeLevel = () => 84;
  const still = await record(SRC(0));
  assert.equal(still.loop, null);
  assert.deepEqual((await readPreview(still.poster)).pixels, [84]);
  shadeLevel = (ticks) => 50 + Math.max(0, Math.floor((ticks - 241) / 5));
  const movingEffect = "vec3 shade(Led led) { return vec3(max(0.2, time - 4.0)); }";
  assert.ok((await record(movingEffect)).loop);
  assert.equal((await record(movingEffect, false)).loop, null);
  assert.equal(vm.freed, 3);
});

test("a fast pulse is sampled between frames when the thumbnail rate would freeze it", async () => {
  shadeLevel = (ticks) => Math.floor((ticks - 1) / 5) % 2 ? 105 : 15;
  const { loop } = await record("vec3 shade(Led led) { return vec3(abs(sin(time))); }");
  assert.ok(loop, "midpoint samples catch the phase hidden by the regular frame rate");
  const { pixels } = await readPreview(loop);
  assert.ok(pixels.includes(15) && pixels.includes(105));
});

test("effects can update persistent pixels even between samples", async () => {
  const { loop } = await record("buffer vec3 trail;\n" + SRC(0));
  assert.ok(loop);
  assert.ok(vm.instances[0]!.ticks > 70);
  assert.equal(vm.instances[0]!.ticks, vm.instances[0]!.shades);
});

test("a live preview redraws at most 30 times a second and caps its catch-up after a stall [rr:PR-33]", async () => {
  const canvas = document.createElement("canvas");
  const live = (await LiveEffectPreview.create(canvas, SRC(0)))!;
  assert.ok(live);
  const own = vm.instances.at(-1)!;
  const ctx = asFake(canvas).getContext("2d")!;
  const draws = (): number => ctx.calls.filter((c) => c === "putImageData").length;

  const idle = dom.pendingAnimationFrames;
  live.play();
  let t = 10_000;
  dom.flushAnimationFrames(t); // first frame paints immediately
  // One second on a 250 Hz display: still no more than ~30 redraws.
  for (let i = 0; i < 250; i++) dom.flushAnimationFrames((t += 4));
  assert.ok(draws() <= 31, `${draws()} redraws in 1 s`);
  assert.ok(draws() >= 20, `only ${draws()} redraws in 1 s`);

  // A 5 s stall (backgrounded tab): one redraw advancing at most 4 VM frames,
  // not a 300-frame catch-up burst.
  const ticks = own.ticks;
  const before = draws();
  dom.flushAnimationFrames((t += 5000));
  assert.equal(draws(), before + 1);
  assert.equal(own.ticks - ticks, 4);

  // Paused: the frame loop stops; disposed: the VM is freed.
  live.pause();
  assert.equal(dom.pendingAnimationFrames, idle);
  dom.flushAnimationFrames((t += 100));
  assert.equal(draws(), before + 1);
  const freed = vm.freed;
  live.dispose();
  assert.equal(vm.freed, freed + 1);
});
