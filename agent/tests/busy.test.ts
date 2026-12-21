/**
 * Dec 5 show postmortem, step 0 (fixes 1, 4 and 5).
 *
 * - Refused = busy: a player that refuses the connection (ECONNREFUSED) is busy with
 *   another client, not lost. The hub retries the same address for a few seconds,
 *   then reports it busy. It never sweeps the LAN, hunts for it or marks it
 *   unreachable, whether the refusal comes from a fresh connect, a reopen of a
 *   released session, or a session whose reconnects are refused.
 * - Sweeps don't evict: the LAN sweep never probes a known player's address (its SYN
 *   alone hands an idle C6 session to "the newcomer") and never moves a known player
 *   that still answers where it is; a known player that refuses a discovery probe is
 *   alive and busy.
 * - Per-player deadlines: one slow player is reported missed and doesn't hold up the
 *   others; set_uniforms waits for the player's answer and reports a missing one.
 */

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import type { HubConfig } from "../src/config";
import { loadFxHost } from "../src/fxhost";
import { Hub, PlayerBusyError } from "../src/hub";
import { Registry, SWEEP_PROBE_MS, probePort } from "../src/registry";
import { createServer } from "../src/server";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-busy-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
const HOST_ROOT = join(SCRATCH, "host-bundle");
cpSync(WASM_ROOT, HOST_ROOT, { recursive: true, dereference: true });
writeFileSync(
  join(HOST_ROOT, "bundle.json"),
  JSON.stringify({ schema: "splanc-agent-bundle/1", version: "1.6.0", firmware: { min: "1.6.0", max: "1.6.0" } }),
);

const EFFECT = `
uniform float rain : 0.0 .. 1.0 = 0.2;
vec3 shade(Led led) { return vec3(rain, led.pos.y * 0.5, fract(time)); }
`;
const COIL = "8C:FD:49:10:3A:86";
const KISH = "F0:F5:BD:2C:E7:F2";

type Text = { type: string; text?: string };
const emptyConfig = (): HubConfig => ({ players: {}, groups: {}, poses: {} });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const cleanup: (() => unknown)[] = [];
before(async () => {
  await loadFxHost(HOST_ROOT);
});
after(async () => {
  for (const f of cleanup.reverse()) await Promise.resolve(f()).catch(() => undefined);
});

async function fake(name: string, mac: string, identity: 1 | 2 = 1): Promise<FakePlayer> {
  const p = new FakePlayer({ name, mac, identity });
  p.bundle = yFixture();
  await p.start();
  p.serveManifest();
  cleanup.push(() => p.stop());
  return p;
}

async function mcp(hub: Hub): Promise<Client> {
  const server = createServer(hub);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const c = new Client({ name: "busy-test", version: "0" });
  await c.connect(b);
  return c;
}

async function call(c: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: Text[] };
  const text = r.content.find((x) => x.type === "text")?.text ?? "";
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { isError: r.isError === true, text, json };
}

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** A hub whose "LAN" is `lan`, counting every sweep (its host list is read once per sweep). */
function hubOn(lan: string[], cfg: HubConfig, extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}): { hub: Hub; sweeps: () => number } {
  let sweeps = 0;
  const hub = new Hub({
    root: HOST_ROOT,
    mdns: false,
    config: cfg,
    persist: () => undefined,
    registryDeps: {
      sweepHosts: () => {
        sweeps++;
        return [...lan];
      },
    },
    liveness: { idleMs: 5000, busyMs: 5000, pingTimeoutMs: 1000, misses: 2 },
    reconnectGraceMs: 400,
    huntBackoffMs: [100, 200],
    connectTimeoutMs: 2000,
    busyRetryMs: [100, 200, 300],
    ...extra,
  });
  cleanup.push(() => hub.close());
  return { hub, sweeps: () => sweeps };
}

describe("refused = busy (fix 1)", () => {
  test("a released session whose reopen is refused retries the same address and gets in once it is free", async () => {
    const lamp = await fake("Coil", COIL);
    const { hub, sweeps } = hubOn([lamp.host], emptyConfig(), { idleReleaseMs: 300 });
    hub.addHost(lamp.host);
    const c = await mcp(hub);
    assert.equal((await call(c, "set_brightness", { level: 0.5, players: "Coil" })).isError, false);
    await until(() => lamp.openSessions === 0, "the idle session released");
    const swept = sweeps();
    lamp.busy(); // another client is using it
    setTimeout(() => void lamp.free(), 250); // ...and lets it go
    const r = await call(c, "set_brightness", { level: 0.2, players: "Coil" });
    assert.equal(r.json.results[0].ok, true, r.text);
    assert.equal(lamp.brightness, 0.2);
    assert.equal(sweeps(), swept, "no LAN sweep for a busy player");
  });

  test("busy throughout: reported busy, never unreachable, no sweep and no background search", async () => {
    const lamp = await fake("Coil", COIL);
    const { hub, sweeps } = hubOn([lamp.host], emptyConfig(), { idleReleaseMs: 300 });
    hub.addHost(lamp.host);
    const c = await mcp(hub);
    assert.equal((await call(c, "set_brightness", { level: 0.5, players: "Coil" })).isError, false);
    await until(() => lamp.openSessions === 0, "the idle session released");
    const swept = sweeps();
    lamp.busy();
    const r = await call(c, "set_brightness", { level: 0.2, players: "Coil" });
    const res = r.json.results[0];
    assert.equal(res.ok, false, r.text);
    assert.equal(res.busy, true, r.text);
    assert.match(res.error, /Coil is busy with another client/);
    assert.doesNotMatch(res.error, /sweep|not found|unreachable/i);
    assert.notEqual(hub.registry.get(COIL)?.checked, "unreachable");
    await sleep(600); // past the search back-off (100, 200 ms)
    assert.equal(sweeps(), swept, "no LAN sweep, no hunt");
    // Free again: the next call just works, at the same address.
    await lamp.free();
    assert.equal((await call(c, "set_brightness", { level: 0.3, players: "Coil" })).json.results[0].ok, true);
    assert.equal(lamp.brightness, 0.3);
  });

  test("a first connect that is refused is busy too: no sweep, the record stays where it is", async () => {
    const lamp = await fake("Coil", COIL);
    const cfg = emptyConfig();
    cfg.players[COIL] = { host: lamp.host, name: "Coil", lastSeen: new Date().toISOString() };
    const { hub, sweeps } = hubOn([lamp.host], cfg);
    lamp.busy();
    const r = await hub.each("Coil", (s) => s.setBrightness(0.4));
    assert.equal(r[0]!.ok, false);
    assert.equal(r[0]!.busy, true, r[0]!.error);
    assert.equal(hub.registry.get(COIL)?.host, lamp.host);
    assert.notEqual(hub.registry.get(COIL)?.checked, "unreachable");
    assert.equal(sweeps(), 0, "no sweep");
  });

  test("a session whose reconnects are refused is released as busy, not lost and searched for", async () => {
    const lamp = await fake("Coil", COIL);
    // The grace outlasts the client's first reconnect (1 s back-off), as in the field (10 s).
    const { hub, sweeps } = hubOn([lamp.host], emptyConfig(), { idleReleaseMs: 0, reconnectGraceMs: 2500 });
    hub.addHost(lamp.host);
    const c = await mcp(hub);
    assert.equal((await call(c, "set_brightness", { level: 0.5, players: "Coil" })).isError, false);
    const s = hub.openSession(COIL)!;
    const swept = sweeps();
    // Cut off without a 4001 (the takeover close frame was lost), and the newcomer holds it.
    lamp.busy();
    for (const ws of (lamp as unknown as { wss: { clients: Set<{ terminate(): void }> } }).wss.clients) ws.terminate();
    await until(() => s.released !== null, "released", 5000);
    assert.equal(s.released, "taken_over");
    assert.notEqual(hub.registry.get(COIL)?.checked, "unreachable");
    await sleep(500);
    assert.equal(sweeps(), swept, "no search");
    await lamp.free();
    assert.equal((await call(c, "set_brightness", { level: 0.25, players: "Coil" })).json.results[0].ok, true);
    assert.equal(lamp.brightness, 0.25);
  });

  test("the busy error says what it is", () => {
    const e = new PlayerBusyError("Spudnik", "10.0.0.7", 5250);
    assert.match(e.message, /^Spudnik is busy with another client: it refused the connection at 10\.0\.0\.7/);
    assert.match(e.message, /Retried for 5\.3 s/);
  });
});

describe("sweeps don't evict (fix 5)", () => {
  test("probePort tells a refusal from silence", async () => {
    const lamp = await fake("Coil", COIL);
    const [h, port] = [lamp.host.split(":")[0]!, Number(lamp.host.split(":")[1])];
    assert.equal(await probePort(h, port, 1000), true);
    lamp.busy();
    assert.equal(await probePort(h, port, 1000), "refused");
    await lamp.free();
  });

  test("a busy player keeps 127.0.0.1:port bound, so no one else is given the port", { skip: !existsSync("/proc/net/tcp") }, async () => {
    // Bound only on another address (#960), a parallel test's listen(0) on 127.0.0.1 can
    // be given the port and free() fails with EADDRINUSE. The kernel's TCP table must
    // show a non-listening socket at 127.0.0.1:port while busy.
    const lamp = await fake("Coil", COIL);
    const port = Number(lamp.host.split(":")[1]);
    const local = `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;
    const states = (): string[] =>
      readFileSync("/proc/net/tcp", "utf8").split("\n").slice(1)
        .map((l) => l.trim().split(/\s+/))
        .filter((f) => f[1] === local)
        .map((f) => f[3]!);
    const LISTEN = "0A";
    assert.ok(states().includes(LISTEN), "listening before busy");
    lamp.busy();
    await until(() => states().some((st) => st !== LISTEN), "127.0.0.1:port held while busy");
    assert.ok(!states().includes(LISTEN), "nothing listens while busy");
    assert.equal(await probePort("127.0.0.1", port, 1000), "refused");
    await lamp.free();
    assert.ok(states().includes(LISTEN), "listening again after free");
  });

  test("the sweep never probes a known player's address, answering or not", async () => {
    const probed: [string, number][] = [];
    const cfg = emptyConfig();
    cfg.players[COIL] = { host: "10.0.0.5", name: "Coil" };
    cfg.players[KISH] = { host: "10.0.0.6", name: "Kish" };
    const reg = new Registry([], cfg, () => undefined, {
      sweepHosts: () => ["10.0.0.5", "10.0.0.6", "10.0.0.7"],
      probePort: async (host, _port, ms) => {
        probed.push([host, ms]);
        return host === "10.0.0.5" ? "refused" : false;
      },
      browse: async () => [],
    });
    await reg.refresh({ sweep: "on" });
    const swept = probed.filter(([, ms]) => ms === SWEEP_PROBE_MS).map(([h]) => h);
    assert.deepEqual(swept, ["10.0.0.7"], "only the unknown host is swept");
    // Coil refused its own (targeted) check: there, and busy.
    assert.equal(reg.get(COIL)?.checked, "tcp");
    assert.ok((reg.get(COIL)?.busyAt ?? 0) > 0);
    // Kish didn't answer at all: unreachable (and still at its address).
    assert.equal(reg.get(KISH)?.checked, "unreachable");
    assert.equal(reg.get(KISH)?.host, "10.0.0.6");
  });

  test("a sweep doesn't move a known player that answers where it is", async () => {
    const cfg = emptyConfig();
    cfg.players[COIL] = { host: "10.0.0.5", name: "Coil" };
    const manifest = { device: { id: COIL, name: "Coil" } };
    const reg = new Registry([], cfg, () => undefined, {
      sweepHosts: () => ["10.0.0.9"],
      probePort: async () => true,
      resolve: async (host) => ({ reachable: true, manifest, wsUrl: `wss://${host}/ws`, tls: {} }) as never,
      browse: async () => [],
    });
    await reg.refresh({ sweep: "on" });
    assert.equal(reg.get(COIL)?.host, "10.0.0.5", "kept at the address it answers at");
  });

  test("the search for a lost player checks its own last address once (busy there = found)", async () => {
    const probed: [string, number][] = [];
    const cfg = emptyConfig();
    cfg.players[COIL] = { host: "10.0.0.5", name: "Coil" };
    const reg = new Registry([], cfg, () => undefined, {
      sweepHosts: () => ["10.0.0.5", "10.0.0.7"],
      probePort: async (host, _port, ms) => {
        probed.push([host, ms]);
        return host === "10.0.0.5" ? "refused" : false;
      },
      browse: async () => [],
    });
    await reg.refresh({ lazy: true });
    reg.markUnreachable(COIL, "its session closed");
    const found = await reg.locate([COIL], { mdns: false });
    assert.deepEqual(found, [COIL]);
    assert.equal(probed.filter(([h]) => h === "10.0.0.5").length, 1, "one check at its own address");
    assert.ok(!probed.some(([h, ms]) => h === "10.0.0.5" && ms === SWEEP_PROBE_MS), "never swept");
  });
});

describe("per-player deadlines and confirmed set_uniforms (fix 4)", () => {
  test("one slow player is reported missed and doesn't hold up the others", async () => {
    const a = await fake("Coil", COIL);
    const b = await fake("Kish", KISH, 2);
    const { hub } = hubOn([], emptyConfig());
    hub.addHost(a.host);
    hub.addHost(b.host);
    await hub.each("all", (s) => s.device());
    b.slow.set("set_brightness", 3000);
    const t0 = performance.now();
    const r = await hub.each("all", (s) => s.setBrightness(0.6), { deadlineMs: 500 });
    const took = performance.now() - t0;
    assert.ok(took < 1500, `returned after ${took} ms`);
    const byName = Object.fromEntries(r.map((x) => [x.player.name, x]));
    assert.equal(byName["Coil"]!.ok, true);
    assert.equal(a.brightness, 0.6);
    assert.equal(byName["Kish"]!.ok, false);
    assert.equal(byName["Kish"]!.missed, true);
    assert.match(byName["Kish"]!.error!, /didn't finish within its 0\.5 s deadline/);
  });

  test("set_uniforms is confirmed by the player; a missing answer is reported per player", async () => {
    const a = await fake("Coil", COIL);
    const b = await fake("Kish", KISH, 2);
    const { hub } = hubOn([], emptyConfig());
    hub.addHost(a.host);
    hub.addHost(b.host);
    const c = await mcp(hub);
    assert.equal((await call(c, "deploy_effect", { effect_id: "rain", source: EFFECT, players: "all" })).isError, false);
    for (const p of ["Coil", "Kish"]) {
      const s = hub.openSession(p === "Coil" ? COIL : KISH)!;
      s.confirmTimeoutMs = 300;
    }
    b.handlers.set("set_uniforms", () => null); // applies nothing, answers nothing
    const before = b.received.length;
    const r = await call(c, "set_uniforms", { values: { rain: 0.7 }, lead_ms: 0, players: "all" });
    const byName = Object.fromEntries((r.json.results as any[]).map((x) => [x.player.name, x]));
    assert.equal(byName["Coil"].ok, true, r.text);
    assert.equal(byName["Coil"].result.confirmed, true);
    assert.equal(byName["Kish"].ok, false, r.text);
    assert.match(byName["Kish"].error, /didn't acknowledge the values \(2 tries/);
    assert.equal(b.received.slice(before).filter((m) => m.type === "set_uniforms").length, 2, "one resend");
  });
});
