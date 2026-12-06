/**
 * Rendering budgets for WebM tiles and the Effects library's in-memory loops.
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

import { installFakeDom, asFake, fire, type FakeDomHandle, type FakeElement } from "./fakeDom";

const dom: FakeDomHandle = installFakeDom();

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

import { EffectPreviewTiles } from "../src/ui/screens/effectPreviewTiles";
import { EffectThumbnailLoops } from "../src/ui/screens/effectThumbnailLoops";
import { EffectFixturePreview } from "../src/ui/screens/effectFixturePreview";
import { LiveEffectPreview } from "../src/fx/livePreview";
import { previewCache } from "../src/store/previewCache";

const SRC = (n: number): string => `// effect ${n}\nvec3 shade(Led l) { return vec3(l.uv, 0.5); }`;

// -- previewCache seam: lookups the test can hold open -----------------------------

const realGet = previewCache.get.bind(previewCache);
let lookups: { id: string; source: string; resolve: (b: Blob | null) => void }[] = [];
let holdLookups = false;
let cachedClips = new Map<string, Blob>();

const realRevoke = URL.revokeObjectURL;
let revoked: string[] = [];

let controllers: Array<{ dispose(): void }> = [];
function tilesController(): EffectPreviewTiles {
  const t = new EffectPreviewTiles();
  controllers.push(t);
  return t;
}

function loopController(animate: boolean): EffectThumbnailLoops {
  const controller = new EffectThumbnailLoops(animate);
  controllers.push(controller);
  return controller;
}

beforeEach(() => {
  vm.created = vm.freed = 0;
  vm.instances = [];
  compiled.length = 0;
  shadeLevel = (ticks) => ticks;
  lookups = [];
  holdLookups = false;
  cachedClips = new Map();
  previewCache.get = (id: string, source: string) =>
    new Promise<Blob | null>((resolve) => {
      lookups.push({ id, source, resolve });
      if (!holdLookups) resolve(cachedClips.get(id) ?? null);
    });
  revoked = [];
  URL.revokeObjectURL = (u: string) => {
    revoked.push(u);
    realRevoke(u);
  };
});
afterEach(() => {
  for (const t of controllers) t.dispose();
  controllers = [];
  previewCache.get = realGet;
  URL.revokeObjectURL = realRevoke;
  document.body.replaceChildren();
  dom.flushAnimationFrames();
});

/** Let the async render chain (lookup → compile → VM → encode → live) settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r));
}

/** An effects list: n thumbnail cells registered with the tiles controller. */
function list(tiles: EffectPreviewTiles | EffectThumbnailLoops, n: number, src: (i: number) => string = SRC): FakeElement[] {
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

test("effect preview tiles render lazily: nothing renders until a tile scrolls into view [rr:PR-33]", async () => {
  const tiles = tilesController();
  const thumbs = list(tiles, 8);
  await settle();
  assert.equal(lookups.length, 0, "no cache lookup before anything is visible");
  assert.equal(compiled.length, 0, "no compile");
  assert.equal(vm.created, 0, "no VM");
  // Tiles start rendering slightly before they scroll in.
  assert.deepEqual(dom.observers[0]!.options, { rootMargin: "150px" });

  dom.intersect(thumbs[5]!, true);
  await settle();
  assert.deepEqual(lookups.map((l) => l.id), ["fx-5"]);
  assert.equal(shows(thumbs[5]!), "canvas", "the visible tile animates");
  assert.deepEqual(thumbs.filter((t) => shows(t) !== "placeholder").length, 1, "only the visible tile rendered");
  // Scrolling it back into view later doesn't render it again.
  dom.intersect(thumbs[5]!, false);
  dom.intersect(thumbs[5]!, true);
  await settle();
  assert.equal(lookups.length, 1);
  tiles.dispose();
});

test("at most three previews render at once; the rest queue and a broken effect frees its slot [rr:PR-33]", async () => {
  holdLookups = true;
  const tiles = tilesController();
  const thumbs = list(tiles, 7, (i) => (i === 1 ? "BROKEN" : SRC(i)));
  for (const t of thumbs) dom.intersect(t, true); // the whole list scrolls into view
  await settle();
  assert.deepEqual(lookups.map((l) => l.id), ["fx-0", "fx-1", "fx-2"], "three in flight, four queued");

  let maxInFlight = 0;
  while (lookups.some((l) => l.resolve !== noop)) {
    const open = lookups.filter((l) => l.resolve !== noop);
    maxInFlight = Math.max(maxInFlight, open.length);
    const next = open[0]!;
    next.resolve(null);
    next.resolve = noop;
    await settle();
  }
  assert.equal(maxInFlight, 3);
  assert.equal(lookups.length, 7, "every visible tile eventually rendered");
  assert.equal(shows(thumbs[1]!), "placeholder", "the broken effect keeps its placeholder");
  assert.deepEqual(
    thumbs.map(shows),
    ["canvas", "placeholder", "canvas", "canvas", "canvas", "canvas", "canvas"],
  );
  // Only the 6 working effects hold a live VM (each render's encode VM was freed).
  assert.equal(vm.created - vm.freed, 6);
  tiles.dispose();
});
const noop = (): void => undefined;

test("live preview tiles animate only while on screen [rr:PR-33]", async () => {
  const tiles = tilesController();
  const [a] = list(tiles, 1);
  const idle = dom.pendingAnimationFrames;
  dom.intersect(a!, true);
  await settle();
  assert.equal(shows(a!), "canvas");
  const tile = vm.instances.at(-1)!; // the live tile's VM
  assert.equal(dom.pendingAnimationFrames, idle + 1, "animating");
  dom.flushAnimationFrames(1000);
  dom.flushAnimationFrames(1100);
  const ticking = tile.ticks;
  assert.ok(ticking > 0);

  // Scrolled out of view: the VM stops ticking entirely.
  dom.intersect(a!, false);
  assert.equal(dom.pendingAnimationFrames, idle);
  dom.flushAnimationFrames(1200);
  assert.equal(tile.ticks, ticking);

  // Back in view: it resumes.
  dom.intersect(a!, true);
  assert.equal(dom.pendingAnimationFrames, idle + 1);
  dom.flushAnimationFrames(1300);
  dom.flushAnimationFrames(1400);
  assert.ok(tile.ticks > ticking);
  tiles.dispose();
});

test("still thumbnails paint their effect and release the VM without scheduling animation", async () => {
  const tiles = loopController(false);
  const [thumb] = list(tiles, 1);
  dom.intersect(thumb!, true);
  await settle();
  dom.flushAnimationFrames(1000);

  const canvas = thumb!.firstElementChild!;
  assert.equal(canvas.localName, "canvas");
  assert.ok(canvas.getContext("2d")!.calls.includes("putImageData"));
  assert.equal(lookups.length, 0, "no clip lookup or encode");
  assert.equal(vm.created, 1);
  assert.equal(vm.freed, 1);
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

test("library loops find a recurring cycle beyond two seconds and reuse its pixels after a list rebuild", async () => {
  shadeLevel = (ticks) => 30 + Math.floor(((ticks - 1) % 240) / 5);
  const tiles = loopController(true);
  const [thumb] = list(tiles, 1);
  await settle();
  assert.equal(vm.created, 0);
  dom.intersect(thumb!, true);
  await settle();
  let time = 1000;
  dom.flushAnimationFrames(time);
  const canvas = thumb!.firstElementChild!;
  assert.equal(canvas.width, 24);
  assert.equal(canvas.height, 24);
  assert.equal(vm.freed, 0, "the first frame is drawn before recording finishes");
  const painted: number[] = [];
  canvas.getContext("2d")!.putImageData = (image: ImageData) => { painted.push(image.data[0]!); };

  for (let i = 1; i < 24; i++) dom.flushAnimationFrames((time += 90));
  assert.equal(vm.freed, 0, "keep recording while the effect is still moving away from its start");
  for (let i = 24; i <= 50; i++) dom.flushAnimationFrames((time += 90));
  assert.equal(vm.freed, 1);
  assert.deepEqual(painted.slice(46), [77, 30, 31, 32]);
  dom.flushAnimationFrames((time += 90));
  assert.equal(painted.at(-1), 33, "playback picks up after the end of the matched cycle");
  assert.equal(vm.instances[0]!.ticks, 251, "replay does not tick the VM");
  assert.equal(vm.instances[0]!.shades, 51, "shade only the frames displayed in the thumbnail");
  assert.equal(lookups.length, 0, "no encoded clips");

  dom.intersect(thumb!, false);
  assert.equal(dom.pendingAnimationFrames, 0);
  tiles.reset();
  const [replacement] = list(tiles, 1);
  dom.intersect(replacement!, true);
  await settle();
  assert.equal(shows(replacement!), "canvas");
  assert.equal(compiled.length, 1, "a rebuilt row reuses the cached pixels");
  assert.equal(dom.pendingAnimationFrames, 1);

  tiles.reset();
  const [edited] = list(tiles, 1, () => SRC(42));
  dom.intersect(edited!, true);
  await settle();
  assert.deepEqual(compiled, [SRC(0), SRC(42)], "editing the source invalidates its loop");
});

test("effect loops shade every tick when shade can update persistent pixels", async () => {
  const tiles = loopController(true);
  const thumbs = list(tiles, 2, (i) => `${i ? "texture vec3 trail(4, 4);" : "buffer vec3 trail;"}\n${SRC(i)}`);
  for (const thumb of thumbs) dom.intersect(thumb, true);
  await settle();
  dom.flushAnimationFrames(1000);
  dom.flushAnimationFrames(1090);
  assert.equal(vm.instances.length, 2);
  for (const preview of vm.instances) {
    assert.equal(preview.ticks, 6);
    assert.equal(preview.shades, 6);
  }
});

test("a non-repeating effect fades into consecutive opening frames before its first wrap", async () => {
  shadeLevel = (ticks) => 20 + Math.floor((ticks - 1) / 5);
  const tiles = loopController(true);
  const [thumb] = list(tiles, 1);
  dom.intersect(thumb!, true);
  await settle();
  let time = 1000;
  dom.flushAnimationFrames(time);
  const painted: number[] = [];
  thumb!.firstElementChild!.getContext("2d")!.putImageData = (image: ImageData) => {
    painted.push(image.data[0]!);
  };
  for (let i = 1; i < 144; i++) dom.flushAnimationFrames((time += 90));
  assert.equal(vm.freed, 1);
  const fade = painted.slice(-9);
  assert.equal(fade[0], 155, "the fade begins with the tail's own image");
  assert.ok(fade[4]! > 24 && fade[4]! < 159, "the middle mixes both ends");
  assert.equal(fade[8], 28, "the visible recording ends on an opening frame");
  dom.flushAnimationFrames((time += 90));
  assert.equal(painted.at(-1), 29, "the loop continues to the next opening frame");
});

test("a visually static shader releases its VM and keeps one image", async () => {
  shadeLevel = () => 84;
  const tiles = loopController(true);
  const [thumb] = list(tiles, 1);
  dom.intersect(thumb!, true);
  await settle();
  for (let frame = 0; frame < 37; frame++) dom.flushAnimationFrames(1000 + frame * 90);
  assert.equal(shows(thumb!), "canvas");
  assert.equal(vm.freed, 1);
  assert.equal(dom.pendingAnimationFrames, 0);
});

test("a shader that starts moving after a delay keeps recording", async () => {
  shadeLevel = (ticks) => 50 + Math.max(0, Math.floor((ticks - 241) / 5));
  const tiles = loopController(true);
  const [thumb] = list(tiles, 1, () => "vec3 shade(Led led) { return vec3(max(0.2, time - 4.0)); }");
  dom.intersect(thumb!, true);
  await settle();
  let time = 1000;
  dom.flushAnimationFrames(time);
  const painted: number[] = [];
  thumb!.firstElementChild!.getContext("2d")!.putImageData = (image: ImageData) => {
    painted.push(image.data[0]!);
  };
  for (let i = 1; i <= 55; i++) dom.flushAnimationFrames((time += 90));
  assert.equal(vm.freed, 0);
  assert.ok(painted.at(-1)! > painted[0]!);
});

test("a full grid starts animating before earlier recordings finish, within the per-frame budget", async () => {
  const tiles = loopController(true);
  const thumbs = list(tiles, 14);
  for (const thumb of thumbs) dom.intersect(thumb, true);
  await settle();
  assert.equal(vm.created - vm.freed, 12);
  assert.equal(thumbs.filter((thumb) => shows(thumb) === "canvas").length, 2, "queued cards get a poster");
  assert.equal(dom.pendingAnimationFrames, 1, "all thumbnails share a frame clock");
  const drawn = vm.instances.filter((vm) => vm.ticks > 0).length;
  dom.flushAnimationFrames(1000);
  const samples = vm.instances.filter((vm) => vm.ticks > 0).length - drawn;
  assert.ok(samples >= 1 && samples <= 3, "each display frame samples at most three recordings");
  for (let frame = 1; frame < 30; frame++) dom.flushAnimationFrames(1000 + frame * (1000 / 60));
  assert.equal(vm.instances.filter((vm) => vm.ticks > 1).length, 12);
  assert.equal(vm.created - vm.freed, 12, "every recorder advances during the first half second");
  const freed = vm.freed;
  const created = vm.created;
  dom.intersect(thumbs[0]!, false);
  await settle();
  assert.equal(vm.freed, freed + 1, "an unfinished recording frees the VM when scrolled away");
  assert.equal(vm.created, created + 1, "the next visible tile takes the free slot");
  tiles.reset();
  assert.equal(vm.created, vm.freed);
  assert.equal(dom.pendingAnimationFrames, 0);
});

test("a cached clip is replayed without compiling or running the VM [rr:PR-33]", async () => {
  cachedClips.set("fx-0", new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: "video/webm" }));
  const tiles = tilesController();
  const [a] = list(tiles, 1);
  dom.intersect(a!, true);
  await settle();
  assert.deepEqual(lookups.map((l) => [l.id, l.source]), [["fx-0", SRC(0)]]);
  const video = a!.firstElementChild!;
  assert.equal(video.localName, "video");
  assert.match(String(video.src), /^blob:/);
  assert.equal(video["loop"], true);
  assert.equal(video["muted"], true);
  assert.equal(compiled.length, 0, "no compile");
  assert.equal(vm.created, 0, "no VM");
  // Off screen, the clip pauses too.
  dom.intersect(a!, false);
  assert.equal(video["pauses"], 1);
  tiles.dispose();
});

test("rebuilding the list frees every preview VM and clip URL and drops queued renders [rr:PR-33]", async () => {
  holdLookups = true;
  cachedClips.set("fx-0", new Blob([new Uint8Array([1])], { type: "video/webm" }));
  const tiles = tilesController();
  const thumbs = list(tiles, 6);
  for (const t of thumbs) dom.intersect(t, true);
  await settle();
  // Finish the first three (one cached clip, two live), leave three queued.
  for (const l of lookups.slice(0, 3)) l.resolve(cachedClips.get(l.id) ?? null);
  await settle();
  // …which starts the next three; hold those open.
  assert.equal(lookups.length, 6);
  const clipUrl = String(thumbs[0]!.firstElementChild!.src);
  const liveVms = vm.created - vm.freed;
  assert.equal(liveVms, 2);

  tiles.reset();
  assert.equal(vm.created - vm.freed, 0, "every live VM freed");
  assert.deepEqual(revoked, [clipUrl], "every clip URL revoked");
  assert.equal(dom.observers[0]!.disconnected, true, "no longer observing the old rows");
  assert.equal(dom.pendingAnimationFrames, 0, "nothing animating");
  // Renders that were in flight for the old list don't land (no clip, no VM).
  const [late, ...rest] = lookups.slice(3);
  late!.resolve(new Blob([new Uint8Array([2])], { type: "video/webm" }));
  for (const l of rest) l.resolve(null);
  await settle();
  assert.equal(vm.created - vm.freed, 0);
  assert.deepEqual(thumbs.slice(3).map(shows), ["placeholder", "placeholder", "placeholder"]);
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
