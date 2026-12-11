/**
 * The live mux yields lamps the app isn't using (Dec 5 show postmortem, fix 3).
 *
 * A C6 lamp serves one Wi-Fi client at a time. The bridge used to hold a session to
 * every lamp for as long as any app was attached, so the lamps the app wasn't driving
 * stayed busy for every other controller. Now:
 * - a player the app isn't controlling is released after the hub's idle period, even
 *   with an app attached, and nothing re-dials it;
 * - the next control for it reopens the session on demand and is applied;
 * - a Show Mode lock is an explicit claim: a locked player's session is kept, and kept
 *   BUSY on the lamp with a real request (get_status), since the firmware hands a session
 *   with no client message for 15 s to a newcomer and heartbeat pings don't count.
 */

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";

import { LiveMux, type LiveConn } from "../src/bridge/live";
import type { HubConfig } from "../src/config";
import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-live-yield-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
const HOST_ROOT = join(SCRATCH, "host-bundle");
cpSync(WASM_ROOT, HOST_ROOT, { recursive: true, dereference: true });
writeFileSync(
  join(HOST_ROOT, "bundle.json"),
  JSON.stringify({ schema: "splanc-agent-bundle/1", version: "1.6.0", firmware: { min: "1.6.0", max: "1.6.0" } }),
);

const IDLE_MS = 600;
const cleanup: (() => Promise<void> | void)[] = [];

before(async () => {
  await loadFxHost(HOST_ROOT);
});
after(async () => {
  for (const f of cleanup.reverse()) await f();
});

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function setup(muxOpts: { lockKeepaliveMs?: number } = {}): Promise<{ hub: Hub; mux: LiveMux; a: FakePlayer; b: FakePlayer; sent: Record<string, unknown>[]; send: (m: unknown) => Promise<void> }> {
  const a = new FakePlayer({ name: "Coil", mac: "8C:FD:49:10:3A:01" });
  const b = new FakePlayer({ name: "Kish", mac: "8C:FD:49:10:3A:02", identity: 2 });
  for (const p of [a, b]) {
    p.bundle = yFixture();
    p.pingDelayMs = 40; // a C6 over Wi-Fi: a heartbeat ping is often in flight when the hub releases
    await p.start();
    cleanup.push(() => p.stop().catch(() => undefined));
  }
  const cfg: HubConfig = { players: {}, groups: {}, poses: {} };
  const hub = new Hub({
    hosts: [a.host, b.host],
    root: HOST_ROOT,
    mdns: false,
    config: cfg,
    persist: () => undefined,
    idleReleaseMs: IDLE_MS,
    liveness: { idleMs: 100, busyMs: 100, pingTimeoutMs: 500, misses: 2 },
  });
  cleanup.push(() => hub.close());
  // Both sessions open, as after the app's first player list / deploy.
  const r = await hub.each("all", (s) => s.device());
  assert.ok(r.every((x) => x.ok), JSON.stringify(r));
  const mux = new LiveMux({ hub, bridgeId: () => "bridge-test", pollMs: 50, useWindowMs: IDLE_MS, ...muxOpts });
  cleanup.push(() => mux.close());
  const sent: Record<string, unknown>[] = [];
  const conn: LiveConn = {
    id: "conn-0001",
    via: "lan",
    label: "VJ phone",
    grant: "g1",
    send: (text) => sent.push(JSON.parse(text) as Record<string, unknown>),
    close: () => undefined,
  };
  mux.attach(conn);
  const send = (m: unknown) => mux.message(conn.id, JSON.stringify(m));
  await send({ t: "hello", v: 1, client_id: "test-client-0001", name: "VJ phone" });
  return { hub, mux, a, b, sent, send };
}

const idOf = (p: FakePlayer) => p.mac.toUpperCase();

test("an attached app keeps only the lamp it drives; the idle one is released and not re-dialed", async () => {
  const { hub, a, b, sent, send } = await setup();
  // Drive A for well past the idle period; leave B alone.
  const t0 = Date.now();
  let v = 0.1;
  while (Date.now() - t0 < IDLE_MS * 3) {
    await send({ t: "c", to: [idOf(a)], bri: (v = v >= 0.9 ? 0.1 : v + 0.1) });
    await sleep(60);
  }
  const sa = hub.openSession(idOf(a))!;
  const sb = hub.openSession(idOf(b))!;
  assert.equal(sa.released, null, "the lamp being driven keeps its session");
  // The hub scans for idle sessions every IDLE_MS: released within two scans.
  await until(() => sb.released === "idle", "the lamp the app isn't using released");
  await until(() => b.openSessions === 0, "B's socket closed");
  // Nothing re-dials it while the app stays attached.
  const conns = b.connections.length;
  await sleep(IDLE_MS);
  assert.equal(b.connections.length, conns, "no re-dial of an unused lamp");
  assert.equal(b.openSessions, 0);
  // The player list still shows it as connected (reopened on demand), not lost.
  await send({ t: "q", id: 1, op: "players" });
  const list = sent.filter((m) => m["t"] === "r" && m["id"] === 1).pop() as { data: { players: { id: string; connected: boolean }[] } };
  assert.equal(list.data.players.find((p) => p.id === idOf(b))?.connected, true);
  assert.ok(!sent.some((m) => m["t"] === "err"), JSON.stringify(sent.filter((m) => m["t"] === "err")));
});

test("a control for a released lamp reopens its session on demand and is applied", async () => {
  const { hub, b, sent, send } = await setup();
  await until(() => hub.openSession(idOf(b))!.released === "idle", "B released");
  await send({ t: "c", to: [idOf(b)], bri: 0.37 });
  await until(() => Math.abs(b.brightness - 0.37) < 1e-3, "B got the control");
  assert.equal(hub.openSession(idOf(b))!.released, null);
  assert.equal(b.openSessions, 1);
  assert.ok(!sent.some((m) => m["t"] === "err"), JSON.stringify(sent.filter((m) => m["t"] === "err")));
});

test("a Show Mode lock keeps the locked lamp's session; unlocked ones still yield", async () => {
  const { hub, a, b, sent, send } = await setup();
  await send({ t: "q", id: 7, op: "lock", to: [idOf(a)], on: true });
  const r = sent.find((m) => m["t"] === "r" && m["id"] === 7) as { ok: boolean } | undefined;
  assert.equal(r?.ok, true, JSON.stringify(r));
  await until(() => hub.openSession(idOf(b))!.released === "idle", "not locked: released");
  await sleep(IDLE_MS * 2);
  assert.equal(hub.openSession(idOf(a))!.released, null, "locked: kept");
  assert.equal(a.openSessions, 1);
});

test("a quiet locked lamp is kept busy with real messages (get_status), never only pings", async () => {
  const KEEP_MS = 300; // stands in for 10 s against the firmware's 15 s idle takeover
  const { a, b, sent, send } = await setup({ lockKeepaliveMs: KEEP_MS });
  await send({ t: "q", id: 9, op: "lock", to: [idOf(a)], on: true });
  assert.equal((sent.find((m) => m["t"] === "r" && m["id"] === 9) as { ok?: boolean } | undefined)?.ok, true);
  // The app goes quiet. What the lamp's idle clock sees: every client message except a
  // time_sync_ping (firmware session_takeover.h counts_as_activity).
  const t0 = performance.now();
  const startA = a.received.length;
  const startB = b.received.length;
  const at: number[] = [];
  const orig = a.received.push.bind(a.received);
  a.received.push = (...ms) => {
    for (const m of ms) if (m.type !== "time_sync_ping") at.push(performance.now());
    return orig(...ms);
  };
  await sleep(KEEP_MS * 8);
  const quiet = [t0, ...at, performance.now()];
  const maxGap = Math.max(...quiet.slice(1).map((t, i) => t - quiet[i]!));
  const statuses = a.received.slice(startA).filter((m) => m.type === "get_status").length;
  assert.ok(statuses >= 4, `get_status sent ${statuses} times`);
  assert.ok(maxGap < KEEP_MS * 2, `longest gap without activity: ${Math.round(maxGap)} ms`);
  assert.equal(b.received.slice(startB).filter((m) => m.type === "get_status").length, 0, "an unlocked lamp isn't kept busy");
  // Unlocked: the keep-busy stops.
  await send({ t: "q", id: 10, op: "lock", to: [idOf(a)], on: false });
  await sleep(KEEP_MS);
  const after = a.received.filter((m) => m.type === "get_status").length;
  await sleep(KEEP_MS * 4);
  assert.equal(a.received.filter((m) => m.type === "get_status").length, after, "no keep-busy after the lock ends");
});
