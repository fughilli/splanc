/**
 * Lamp frames through the bridge (docs/design/live-vj-relay.md): the app's own lamp client
 * (web/src/net/client.ts) over BridgeSocket -> BridgeLiveClient -> LiveMux -> hub -> fake
 * players. Two apps on one bridge, uploads in windows, the lock, what the bridge refuses,
 * a lamp that restarts, an older bridge, and a change of path in the middle of it.
 */

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, afterEach, before, test } from "node:test";

import { BridgeLiveClient, type LiveSocket } from "../../web/src/net/bridgeLive";
import { BridgeSocket } from "../../web/src/net/bridgeSocket";
import { LedMapperClient, ServerErrorReply } from "../../web/src/net/client";
import { encodeClient } from "../../web/src/net/proto";
import { refusedFrame } from "../src/bridge/frames";
import { LiveMux } from "../src/bridge/live";
import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-live-frames-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
const HOST_ROOT = join(SCRATCH, "host-bundle");
cpSync(WASM_ROOT, HOST_ROOT, { recursive: true, dereference: true });
writeFileSync(
  join(HOST_ROOT, "bundle.json"),
  JSON.stringify({ schema: "splanc-agent-bundle/1", version: "1.6.0", firmware: { min: "1.6.0", max: "1.6.0" } }),
);

const cleanup: (() => Promise<void> | void)[] = [];
/** The apps of the test that is running. */
const apps: { close(): void }[] = [];
let hub: Hub;
let mux: LiveMux;
let a: FakePlayer;
let b: FakePlayer;
let conns = 0;
/** Messages each app sent to the bridge. */
const sent: string[] = [];

const idOf = (p: FakePlayer): string => p.mac.toUpperCase();

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** A socket from the app straight into the mux. `old`: a bridge from before lamp frames. */
function muxSocket(via: "relay" | "lan", old = false): LiveSocket {
  const id = `conn-${++conns}`;
  const s = {
    readyState: 0,
    onopen: null, onclose: null, onerror: null, onmessage: null,
    send(d: string) {
      if (d === "ping") return;
      sent.push(d);
      setImmediate(() => void mux.message(id, d));
    },
    close() {
      if (s.readyState === 3) return;
      s.readyState = 3;
      mux.detach(id);
    },
  } as unknown as { readyState: number } & LiveSocket;
  setImmediate(() => {
    mux.attach({
      id, via, label: "app", grant: "g1",
      send: (text) => {
        let out = text;
        if (old) {
          const m = JSON.parse(text) as Record<string, unknown>;
          delete m["frames"];
          out = JSON.stringify(m);
        }
        setImmediate(() => s.onmessage?.({ data: out }));
      },
      close: (code, reason) => {
        s.readyState = 3;
        s.onclose?.({ ...(code ? { code } : {}), ...(reason ? { reason } : {}) });
      },
    });
    s.readyState = 1;
    s.onopen?.();
  });
  return s;
}

function app(name: string, old = false): BridgeLiveClient {
  const c = new BridgeLiveClient(
    { relay: "http://relay.test", token: "t", clientId: `client-${name}-0001`, name },
    { factory: (url) => muxSocket(url.includes("lan.test") ? "lan" : "relay", old), preferLan: false, backoffMs: [20, 50] },
  );
  apps.push(c);
  return c;
}

function lamp(link: BridgeLiveClient, p: FakePlayer): LedMapperClient {
  const c = new LedMapperClient(`wss://${p.host}/ws`, {
    socketFactory: () => new BridgeSocket(link, idOf(p)),
    certTrustPossible: false,
    backoffMs: [30, 60, 100],
  });
  apps.push(c);
  return c;
}

before(async () => {
  await loadFxHost(HOST_ROOT);
  a = new FakePlayer({ name: "Hall", mac: "8C:FD:49:10:3A:11" });
  b = new FakePlayer({ name: "Shelf", mac: "8C:FD:49:10:3A:12", identity: 2 });
  for (const p of [a, b]) {
    p.bundle = yFixture();
    p.features = ["effects", "decks", "crossfade", "keypoints", "time_base", "uniform_commit", "fx_max=16384"];
    await p.start();
    cleanup.push(() => p.stop().catch(() => undefined));
  }
  hub = new Hub({
    hosts: [a.host, b.host],
    root: HOST_ROOT,
    mdns: false,
    config: { players: {}, groups: {}, poses: {} },
    persist: () => undefined,
  });
  cleanup.push(() => hub.close());
  const r = await hub.each("all", (s) => s.device());
  assert.ok(r.every((x) => x.ok), JSON.stringify(r));
  mux = new LiveMux({ hub, bridgeId: () => "bridge-test", pollMs: 50 });
  cleanup.push(() => mux.close());
});
after(async () => {
  for (const f of cleanup.reverse()) await f();
});

afterEach(() => {
  for (const c of apps.splice(0).reverse()) c.close();
});

test("the app's lamp client works through the bridge as it does directly", async () => {
  const link = app("one");
  await link.connect();
  const c = lamp(link, a);
  const w = await c.connect();
  assert.equal(w.deviceName, "Hall");
  await c.syncClock(3);
  const renamed = await c.setBrightness(0.5);
  assert.equal(renamed.type, "welcome");
  await c.setCrossfade(0.25, 0);
  await until(() => a.crossfade === 0.25, "the crossfade");
  await assert.rejects(c.getKeypoint("nope"), ServerErrorReply);
});

test("a big effect crosses in windows, and keeps its turn while another app works", async () => {
  const [one, two] = [app("one"), app("two")];
  await Promise.all([one.connect(), two.connect()]);
  const [c1, c2] = [lamp(one, a), lamp(two, a)];
  await Promise.all([c1.connect(), c2.connect()]);
  const fxb = new Uint8Array(14_000).map((_, i) => (i * 7) & 255);
  const from = a.direct.length;
  let busy = true;
  const other = (async () => {
    let n = 0;
    while (busy || n < 5) {
      await c2.getStatus();
      n++;
    }
    return n;
  })();
  const r = await c1.submitEffect("big", fxb);
  busy = false;
  assert.equal(r.mapId, "big");
  assert.ok((await other) >= 5, "the other app's requests were answered");
  assert.deepEqual(a.effect?.fxb && Buffer.from(a.effect.fxb).equals(Buffer.from(fxb)), true);
  const types = a.direct.slice(from);
  const first = types.indexOf("upload_chunk");
  const last = types.lastIndexOf("upload_chunk");
  assert.ok(last - first >= 3, "it went in windows");
  assert.ok(types.slice(first, last + 1).every((t) => t === "upload_chunk"), `nothing came in between: ${types.slice(first, last + 1).join(",")}`);
});

test("each app gets its own answers", async () => {
  const [one, two] = [app("one"), app("two")];
  await Promise.all([one.connect(), two.connect()]);
  const [c1, c2] = [lamp(one, a), lamp(two, b)];
  const c3 = lamp(two, a);
  await Promise.all([c1.connect(), c2.connect(), c3.connect()]);
  for (let i = 0; i < 10; i++) {
    const [x, y, z] = await Promise.all([c1.getEffectUniforms(undefined, 0), c2.setCrossfade(i / 10), c3.setCrossfade(i / 20)]);
    assert.equal((x as unknown as { type: string }).type, "effect_uniforms");
    assert.equal(y.type, "welcome");
    assert.equal(z.type, "welcome");
  }
  assert.equal(b.crossfade.toFixed(2), "0.90");
  assert.equal(a.crossfade.toFixed(2), "0.45");
});

test("frames of several lamps travel together", async () => {
  const link = app("one");
  await link.connect();
  const [c1, c2] = [lamp(link, a), lamp(link, b)];
  await Promise.all([c1.connect(), c2.connect()]);
  const from = sent.length;
  const t0 = Date.now();
  while (Date.now() - t0 < 500) {
    c1.live.setCrossfade(Math.random());
    c2.live.setCrossfade(Math.random());
    await new Promise((r) => setTimeout(r, 5));
  }
  const n = sent.length - from;
  assert.ok(n <= 500 / 33 + 4, `${n} messages in half a second: inside the relay's limit`);
  const both = sent.slice(from).some((d) => new Set((JSON.parse(d) as { f?: { c: number }[] }).f?.map((f) => f.c)).size === 2);
  assert.ok(both, "one message carried both lamps' frames");
});

test("the lock holds other apps' changes back; reading still works", async () => {
  const [one, two] = [app("one"), app("two")];
  await Promise.all([one.connect(), two.connect()]);
  const [c1, c2] = [lamp(one, a), lamp(two, a)];
  await Promise.all([c1.connect(), c2.connect()]);
  await one.query("lock", { on: true }, [idOf(a)]);
  await assert.rejects(c2.setBrightness(0.9), /controlled by one/);
  await c2.getStatus();
  await c1.setBrightness(0.4);
  await one.query("lock", { on: false }, [idOf(a)]);
  await c2.setBrightness(0.9);
});

test("no re-map, wiring or firmware update through the bridge, however it is wrapped", async () => {
  const link = app("one");
  await link.connect();
  const c = lamp(link, a);
  await c.connect();
  const from = a.direct.length;
  await assert.rejects(c.setHardwareConfig({ channels: [] } as never), /directly/);
  await assert.rejects(c.stopMappingNoSolve(), /directly/);
  assert.deepEqual(a.direct.slice(from).filter((t) => t !== "time_sync_ping"), []);
  const inner = encodeClient({ type: "stop_mapping" } as never);
  assert.match(refusedFrame({ type: "mesh_send", inner }) ?? "", /directly/);
  assert.match(refusedFrame({ type: "upload_chunk", kind: "MAP" }) ?? "", /directly/);
  assert.match(refusedFrame({ type: "ota_begin" }) ?? "", /directly/);
  assert.equal(refusedFrame({ type: "upload_chunk", kind: "EFFECT" }), null);
});

test("a lamp that restarts: the app says hello again by itself", async () => {
  const link = app("one");
  await link.connect();
  const c = lamp(link, a);
  await c.connect();
  let welcomes = 0;
  c.events.onConnected = () => void welcomes++;
  a.dropSessions();
  await until(() => welcomes > 0 && c.isConnected, "the lamp back");
  await c.getStatus();
});

test("an older bridge: the lamp can't be opened, and the app knows why", async () => {
  const link = app("one", true);
  await link.connect();
  assert.equal(link.passesFrames, false);
  assert.ok(link.players.length >= 2, "its fixtures are listed all the same");
  await assert.rejects(lamp(link, a).connect());
});

test("an app from before lamp frames works with this bridge", async () => {
  const link = app("one");
  await link.connect();
  link.control([idOf(a)], { xf: { pos: 0.6 } });
  await until(() => Math.abs(a.crossfade - 0.6) < 1e-6, "the old control");
  const r = await link.query("effect", { deck: 0 }, [idOf(a)]);
  assert.equal(r.ok, true);
});

test("the way to the bridge changes: the lamp stays connected and no answer is lost", async () => {
  const link = app("one");
  await link.connect();
  const c = lamp(link, a);
  await c.connect();
  let down = 0;
  c.events.onDisconnected = () => void down++;
  link.creds.lan = { url: "wss://lan.test:8443/live", page: "", sha256: "" };
  link.creds.lanToken = "x";
  let stop = false;
  let n = 0;
  const work = (async () => {
    while (!stop) {
      await c.getStatus();
      n++;
      await new Promise((r) => setTimeout(r, 200));
    }
  })();
  assert.equal(await link.upgradeToLan(), true);
  assert.equal(link.via, "lan");
  const at = n;
  await until(() => n > at + 2, "requests over the new path");
  stop = true;
  await work;
  assert.equal(down, 0);
});

for (const known of ["before the bridge started", "while the bridge knew it"]) test(`a lamp that was reset ${known}: listed as such, unused until the user confirms it`, async () => {
  const pin = { players: {} as Record<string, unknown>, groups: {}, poses: {} };
  const mac = "8C:FD:49:10:3A:13";
  const mk = async (identity: 1 | 2, port = 0): Promise<FakePlayer> => {
    const p = new FakePlayer({ name: "Porch", mac, identity });
    p.bundle = yFixture();
    p.features = ["effects", "decks", "crossfade"];
    await p.start(port);
    p.serveManifest();
    return p;
  };
  const hubOf = (p: FakePlayer): Hub =>
    new Hub({ hosts: [p.host], root: HOST_ROOT, mdns: false, config: pin as never, persist: () => undefined, registryDeps: { sweepHosts: () => [] } });
  let p = await mk(1);
  let h = hubOf(p);
  assert.ok((await h.each("all", (s) => s.device())).every((r) => r.ok));
  if (known === "before the bridge started") h.close();
  else h.openSession(mac)!.release("idle");
  const { port } = p;
  await p.stop();
  p = await mk(2, port);
  const main = mux;
  if (known === "before the bridge started") h = hubOf(p);
  mux = new LiveMux({ hub: h, bridgeId: () => "bridge-test", pollMs: 50 });
  try {
    const link = app("reset");
    await link.connect();
    // The first attempt to use it finds the new certificate; the app keeps trying.
    const c = lamp(link, p);
    void c.connect().catch(() => undefined);
    await until(() => link.players.some((x) => x.id === mac && x.new_identity === true), "the reset lamp in the list");
    assert.equal(p.types().length, 0, "nothing was sent to it");
    // Nobody confirms a reset of every lamp at once.
    assert.equal((await link.query("trust", {})).ok, false);
    const r = await link.query("trust", {}, [mac]);
    assert.equal(r.results?.[0]?.ok, true, JSON.stringify(r));
    await until(() => link.players.some((x) => x.id === mac && x.connected && !x.new_identity), "the lamp connected");
    await until(() => c.isConnected, "the app connected through the bridge");
  } finally {
    for (const x of apps.splice(0)) x.close();
    mux.close();
    mux = main;
    h.close();
    await p.stop().catch(() => undefined);
  }
});
