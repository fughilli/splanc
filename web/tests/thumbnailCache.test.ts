/**
 * Effects library thumbnails: cache identity, persisted LRU policy, the memory
 * cache, and the render queue (fx/thumbnailKey.ts, ui/screens/effectThumbnailLoops.ts).
 *
 *   - the content key changes with the source, uniform values, map and map
 *     revision, and nothing else (uniform key order and -0 don't matter);
 *   - frames from another engine are shown, then re-rendered after the misses
 *     and swapped in place; frames from the running engine are not re-rendered;
 *   - eviction is least-recently-used under an entry cap, a byte cap and an
 *     idle limit;
 *   - renders start top to bottom, at most N at once, none while held, none
 *     for cards that are only near the viewport (those get their cached frame);
 *   - a list rebuild shows remembered frames at once, with no lookup.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { installFakeDom, asFake, type FakeDomHandle, type FakeElement } from "./fakeDom";

const dom: FakeDomHandle = installFakeDom();

import {
  MemoryLru,
  THUMBNAIL_RENDER_VERSION,
  canonicalUniforms,
  digestBytes,
  fxEngineIdFrom,
  selectThumbnailEvictions,
  thumbnailFreshness,
  thumbnailKey,
} from "../src/fx/thumbnailKey";
import {
  EffectThumbnailLoops,
  PREFETCH_MARGIN,
  resetThumbnailEngineProbe,
  setThumbnailEngine,
  thumbnailEngine,
  thumbnailMemory,
} from "../src/ui/screens/effectThumbnailLoops";
import { thumbnailCache, type CachedThumbnail } from "../src/store/previewCache";
import type { ThumbnailReply, ThumbnailRequest } from "../src/fx/thumbnailFrames";

// -- content key ---------------------------------------------------------------------

const SRC = "vec3 shade(Led l) { return vec3(l.uv, 0.5); }";
const MAP = { id: "lib-1", updatedAt: "2026-12-01T00:00:00.000Z" };

test("the content key changes with source, uniforms, map and map revision", () => {
  const base = thumbnailKey({ source: SRC, mapId: "m1", mapRevision: MAP, uniforms: { speed: [1] } });
  assert.equal(base, thumbnailKey({ source: SRC, mapId: "m1", mapRevision: { ...MAP }, uniforms: { speed: [1] } }), "deterministic");
  const variants = [
    thumbnailKey({ source: SRC + " ", mapId: "m1", mapRevision: MAP, uniforms: { speed: [1] } }),
    thumbnailKey({ source: SRC, mapId: "m2", mapRevision: MAP, uniforms: { speed: [1] } }),
    thumbnailKey({ source: SRC, mapId: "m1", mapRevision: { ...MAP, updatedAt: "2026-12-02T00:00:00.000Z" }, uniforms: { speed: [1] } }),
    thumbnailKey({ source: SRC, mapId: "m1", mapRevision: { ...MAP, id: "lib-2" }, uniforms: { speed: [1] } }),
    thumbnailKey({ source: SRC, mapId: "m1", mapRevision: MAP, uniforms: { speed: [1.5] } }),
    thumbnailKey({ source: SRC, mapId: "m1", mapRevision: MAP, uniforms: { speed: [1], tint: [1, 0, 0] } }),
    thumbnailKey({ source: SRC, mapId: "m1", mapRevision: MAP }),
    thumbnailKey({ source: SRC, mapId: "m1", uniforms: { speed: [1] } }),
    thumbnailKey({ source: SRC }),
  ];
  assert.equal(new Set([base, ...variants]).size, variants.length + 1, "every input change is a new key");
  assert.ok(base.startsWith(`v${THUMBNAIL_RENDER_VERSION}:`), "the render pipeline version is part of the key");
});

test("uniform key order and negative zero don't change the key", () => {
  assert.equal(canonicalUniforms({ b: [2], a: [0, 1] }), canonicalUniforms({ a: [-0, 1], b: [2] }));
  assert.equal(
    thumbnailKey({ source: SRC, uniforms: { a: [1], b: [2] } }),
    thumbnailKey({ source: SRC, uniforms: { b: [2], a: [1] } }),
  );
  assert.notEqual(canonicalUniforms({ a: [1, 2] }), canonicalUniforms({ a: [2, 1] }));
});

test("engine ids: digests of the wasm bytes; a frame from another engine is stale", async () => {
  const a = await digestBytes(new Uint8Array([1, 2, 3]).buffer);
  const b = await digestBytes(new Uint8Array([1, 2, 4]).buffer);
  assert.notEqual(a, b);
  assert.equal(a, await digestBytes(new Uint8Array([1, 2, 3]).buffer));
  assert.notEqual(fxEngineIdFrom([a, b]), fxEngineIdFrom([b, a]));
  assert.equal(thumbnailFreshness("e1", "e1"), "fresh");
  assert.equal(thumbnailFreshness("e1", "e2"), "stale");
  assert.equal(thumbnailFreshness(undefined, "e2"), "stale", "an unstamped record is re-rendered once");
  assert.equal(thumbnailFreshness("e1", undefined), "fresh", "an unknown running engine never churns");
});

// -- persisted policy ---------------------------------------------------------------

test("eviction is least recently used under the entry cap, byte cap and idle limit [rr:PR-33]", () => {
  const now = 1_000_000;
  const recs = [
    { id: "old-idle", usedAt: now - 100, bytes: 10 },
    { id: "a", usedAt: now - 5, bytes: 10 },
    { id: "b", usedAt: now - 3, bytes: 10 },
    { id: "c", usedAt: now - 1, bytes: 10 },
  ];
  assert.deepEqual(selectThumbnailEvictions(recs, now, { maxEntries: 10, maxBytes: 1e9, maxIdleMs: 50 }), ["old-idle"]);
  assert.deepEqual(selectThumbnailEvictions(recs, now, { maxEntries: 2, maxBytes: 1e9, maxIdleMs: 1e9 }), ["old-idle", "a"]);
  assert.deepEqual(selectThumbnailEvictions(recs, now, { maxEntries: 10, maxBytes: 15, maxIdleMs: 1e9 }), ["old-idle", "a", "b"]);
  assert.deepEqual(selectThumbnailEvictions(recs, now, { maxEntries: 10, maxBytes: 1e9, maxIdleMs: 1e9 }), []);
});

test("the memory cache keeps the most recently used under entry and byte caps", () => {
  const evicted: string[] = [];
  const lru = new MemoryLru<{ bytes: number; name: string }>(3, 100, (v) => evicted.push(v.name));
  lru.set("a", { bytes: 10, name: "a" });
  lru.set("b", { bytes: 10, name: "b" });
  lru.set("c", { bytes: 10, name: "c" });
  assert.ok(lru.get("a"), "a is now the most recent");
  lru.set("d", { bytes: 10, name: "d" });
  assert.deepEqual(evicted, ["b"]);
  lru.set("e", { bytes: 85, name: "e" });
  assert.deepEqual(evicted, ["b", "c", "a"], "bytes over the cap evict from the LRU end");
  assert.equal(lru.bytes, 95);
  lru.set("e", { bytes: 5, name: "e2" });
  assert.equal(lru.bytes, 15);
  assert.deepEqual(evicted, ["b", "c", "a", "e"], "a replaced value is released");
});

// -- render queue -------------------------------------------------------------------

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
    return this.messages.flatMap((m) => ("render" in m ? [m.render] : []));
  }
  get cancels() {
    return this.messages.flatMap((m) => ("cancel" in m ? [m.cancel] : []));
  }
}

const stored = new Map<string, CachedThumbnail>();
let lookups = 0;
const realGet = thumbnailCache.get;
const realPut = thumbnailCache.put;
let controllers: EffectThumbnailLoops[] = [];
const poster = new Blob(["poster"], { type: "image/png" });
const loop = new Blob(["loop"], { type: "image/png" });

beforeEach(() => {
  stored.clear();
  lookups = 0;
  thumbnailMemory.clear();
  resetThumbnailEngineProbe();
  thumbnailCache.get = async (id, key) => {
    lookups++;
    return stored.get(`${id}|${key}`);
  };
  thumbnailCache.put = async (id, key, p, l, engine) => void stored.set(`${id}|${key}`, { poster: p, loop: l, engine });
});
afterEach(() => {
  for (const c of controllers) c.dispose();
  controllers = [];
  thumbnailCache.get = realGet;
  thumbnailCache.put = realPut;
  document.body.replaceChildren();
});

function controller(opts?: { maxRendering?: number }) {
  const worker = new FakeWorker();
  const tiles = new EffectThumbnailLoops(true, () => worker as unknown as Worker, opts);
  controllers.push(tiles);
  return { tiles, worker };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise<void>((r) => setImmediate(r));
}

function cards(tiles: EffectThumbnailLoops, n: number): FakeElement[] {
  const out: FakeElement[] = [];
  for (let i = 0; i < n; i++) {
    const host = asFake(document.createElement("span"));
    host.rect = { x: 0, y: 100 * (n - i), width: 64, height: 64 }; // DOM order != screen order
    document.body.appendChild(host as unknown as Node);
    tiles.observe(host as unknown as HTMLElement, `fx-${i}`, `${SRC} // ${i}`);
    out.push(host);
  }
  return out;
}

/** Deliver an entry to the prefetch observer only (near, not on screen). */
function near(el: FakeElement, on: boolean): void {
  for (const rec of dom.observers) {
    const margin = (rec.options as { rootMargin?: string } | undefined)?.rootMargin;
    if (rec.kind === "intersection" && margin === PREFETCH_MARGIN && rec.targets.has(el)) {
      rec.cb([{ target: el, isIntersecting: on }], null);
    }
  }
}

function finish(worker: FakeWorker, id: number): void {
  worker.reply({ id, poster });
  worker.reply({ id, loop });
}

test("waiting renders start top to bottom, at most N at once [rr:PR-33]", async () => {
  const { tiles, worker } = controller({ maxRendering: 1 });
  for (const h of cards(tiles, 4)) dom.intersect(h, true);
  await settle();
  assert.equal(worker.renders.length, 1, "one slot");
  const first = worker.renders[0]!;
  finish(worker, first.id);
  await settle();
  // Cards are laid out bottom-up (fx-3 is on top): the next start is the
  // top-most card still waiting.
  const waiting = ["3", "2", "1", "0"].filter((n) => !first.source.endsWith(n));
  assert.ok(worker.renders[1]!.source.endsWith(waiting[0]!), `${worker.renders[1]!.source} is the top-most waiting card`);
  finish(worker, worker.renders[1]!.id);
  await settle();
  assert.ok(worker.renders[2]!.source.endsWith(waiting[1]!));
});

test("cards only near the viewport get their cached frame but never render [rr:PR-33]", async () => {
  const { tiles, worker } = controller();
  const [host] = cards(tiles, 1);
  const key = thumbnailKey({ source: `${SRC} // 0` });
  stored.set(`fx-0|${key}`, { poster, loop, engine: undefined });
  near(host!, true);
  await settle();
  assert.equal(worker.renders.length, 0);
  assert.equal(host!.firstElementChild?.localName, "img", "the cached frame is ready before the scroll");
  const empty = cards(tiles, 2)[1]!;
  near(empty, true);
  await settle();
  assert.equal(worker.renders.length, 0, "a miss waits until the card is on screen");
  dom.intersect(empty, true);
  await settle();
  assert.equal(worker.renders.length, 1);
});

test("a frame from another engine shows at once, re-renders after the misses, swaps in place", async () => {
  setThumbnailEngine("engine-new");
  assert.equal(thumbnailEngine(), "engine-new");
  const { tiles, worker } = controller({ maxRendering: 1 });
  const hosts = cards(tiles, 3);
  // fx-2 (top) is a stale frame, fx-1 a miss; fx-0 holds the only slot first.
  stored.set(`fx-2|${thumbnailKey({ source: `${SRC} // 2` })}`, { poster, loop, engine: "engine-old" });
  dom.intersect(hosts[0]!, true);
  await settle();
  assert.equal(worker.renders.length, 1);
  dom.intersect(hosts[2]!, true);
  dom.intersect(hosts[1]!, true);
  await settle();
  const stale = hosts[2]!;
  const frame = stale.firstElementChild;
  assert.equal(frame?.localName, "img", "the stale frame is up at once");
  finish(worker, worker.renders[0]!.id);
  await settle();
  assert.match(worker.renders[1]!.source, /\/\/ 1$/, "the miss renders before the revalidation, though lower");
  finish(worker, worker.renders[1]!.id);
  await settle();
  const job = worker.renders[2]!;
  assert.match(job.source, /\/\/ 2$/);
  worker.reply({ id: job.id, poster });
  assert.equal(stale.firstElementChild, frame, "a revalidation keeps its frame until the render is in");
  worker.reply({ id: job.id, loop });
  await settle();
  assert.equal(stored.get(`fx-2|${thumbnailKey({ source: `${SRC} // 2` })}`)?.engine, "engine-new");

  // Re-opened later: fresh now, no render.
  tiles.reset();
  for (const h of cards(tiles, 3)) dom.intersect(h, true);
  await settle();
  assert.equal(worker.renders.length, 3, "fresh frames from the running engine are not re-rendered");
});

test("a list rebuild shows remembered frames at once, without a lookup", async () => {
  const { tiles, worker } = controller();
  for (const h of cards(tiles, 2)) dom.intersect(h, true);
  await settle();
  for (const r of worker.renders) finish(worker, r.id);
  await settle();
  const srcs = [...document.body.querySelectorAll("img")].map((i) => (i as unknown as FakeElement).getAttribute("src"));
  tiles.reset();
  lookups = 0;
  const hosts = cards(tiles, 2);
  for (const h of hosts) dom.intersect(h, true);
  assert.ok(hosts.every((h) => h.firstElementChild?.localName === "img"), "frames up in the same task");
  assert.deepEqual(
    hosts.map((h) => h.firstElementChild?.getAttribute("src")),
    srcs.slice(-2),
    "the remembered frames reuse their object URLs",
  );
  await settle();
  assert.equal(lookups, 0, "no IndexedDB round trip");
  assert.equal(worker.renders.length, 2, "nothing re-rendered");
});

test("an edited effect keeps its old frame until the new render, and drops it if the new source fails", async () => {
  const { tiles, worker } = controller();
  const [first] = cards(tiles, 1);
  dom.intersect(first!, true);
  await settle();
  finish(worker, worker.renders[0]!.id);
  tiles.reset();
  const host = asFake(document.createElement("span"));
  document.body.appendChild(host as unknown as Node);
  tiles.observe(host as unknown as HTMLElement, "fx-0", "BROKEN");
  dom.intersect(host, true);
  assert.equal(host.firstElementChild?.localName, "img", "the last frame stays up while the edit renders");
  await settle();
  const job = worker.renders.at(-1)!;
  assert.equal(job.source, "BROKEN");
  worker.reply({ id: job.id, error: true });
  assert.equal(host.firstElementChild, null, "a failed edit does not leave the old version's frame");
});

test("held: no render starts until released; shown frames stay", async () => {
  const { tiles, worker } = controller();
  tiles.hold(true);
  for (const h of cards(tiles, 2)) dom.intersect(h, true);
  await settle();
  assert.equal(worker.renders.length, 0);
  tiles.hold(false);
  assert.equal(worker.renders.length, 2);
});

test("scrolling a card off screen cancels its render; an idle renderer shuts down [rr:PR-33]", async () => {
  const { tiles, worker } = controller();
  const [host] = cards(tiles, 1);
  dom.intersect(host!, true);
  await settle();
  const id = worker.renders[0]!.id;
  dom.intersect(host!, false);
  assert.deepEqual(worker.cancels, [id]);
  tiles.dispose();
  assert.equal(worker.terminated, true);
});

test("the engine a render reports stamps its frames; learning it re-renders only other engines' frames", async () => {
  const { tiles, worker } = controller();
  const hosts = cards(tiles, 2);
  // fx-1 shows a cached frame from an older engine; fx-0 is a miss.
  stored.set(`fx-1|${thumbnailKey({ source: `${SRC} // 1` })}`, { poster, loop, engine: "engine-a" });
  for (const h of hosts) dom.intersect(h, true);
  await settle();
  const before = worker.renders.length;
  const job = worker.renders.find((r) => r.source.endsWith("// 0"))!;
  worker.reply({ id: job.id, poster });
  worker.reply({ id: job.id, loop, engine: "engine-b" });
  await settle();
  assert.equal(thumbnailEngine(), "engine-b");
  assert.equal(stored.get(`fx-0|${thumbnailKey({ source: `${SRC} // 0` })}`)?.engine, "engine-b");
  assert.ok(worker.renders.slice(before).some((r) => r.source.endsWith("// 1")), "the older engine's frame re-renders");
  assert.ok(!worker.renders.slice(before).some((r) => r.source.endsWith("// 0")), "the fresh one does not");
});
