/**
 * A player that restarts while a caller waits for it (an OTA handoff into its updater,
 * or the reboot after an install): the reboot + Wi-Fi join + TLS often outlasts the
 * hub's reconnect grace and its heartbeat. The hub used to call that a lost session and
 * close the client under the waiting update, which then timed out (handoff_timeout /
 * reboot_timeout) with the player already back. While a welcome is awaited the hub must
 * leave the client reconnecting until the waiter's own deadline.
 */

import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

import type { HubConfig } from "../src/config";
import { loadFxHost } from "../src/fxhost";
import { Hub } from "../src/hub";
import { Liveness } from "../src/liveness";
import { FakePlayer, yFixture } from "./fakePlayer";

const WASM_ROOT = resolve(process.env["AGENT_WASM_ROOT"] ?? "wasm");
const SCRATCH = mkdtempSync(join(tmpdir(), "splanc-otarestart-test-"));
process.env["SPLANC_CACHE_DIR"] = join(SCRATCH, "cache");
process.env["SPLANC_CONFIG_DIR"] = join(SCRATCH, "config");
const HOST_ROOT = join(SCRATCH, "host-bundle");
cpSync(WASM_ROOT, HOST_ROOT, { recursive: true, dereference: true });
writeFileSync(
  join(HOST_ROOT, "bundle.json"),
  JSON.stringify({ schema: "splanc-agent-bundle/1", version: "1.6.0", firmware: { min: "1.6.0", max: "1.6.0" } }),
);

const LAMP = "8C:FD:49:10:3A:86";
const GRACE_MS = 300;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hubOn(lan: string[]): Hub {
  const cfg: HubConfig = { players: {}, groups: {}, poses: {} };
  return new Hub({
    root: HOST_ROOT,
    mdns: false,
    config: cfg,
    persist: () => undefined,
    registryDeps: { sweepHosts: () => [...lan] },
    liveness: { idleMs: 150, busyMs: 150, pingTimeoutMs: 150, misses: 2 },
    reconnectGraceMs: GRACE_MS,
    huntBackoffMs: [100, 200],
    connectTimeoutMs: 2000,
    idleReleaseMs: 0,
  });
}

before(async () => {
  await loadFxHost(HOST_ROOT);
});

describe("a player restarting while a caller waits for it", () => {
  const cleanup: FakePlayer[] = [];
  after(async () => {
    for (const p of cleanup) await p.stop().catch(() => undefined);
  });

  test("a restart longer than the reconnect grace and the heartbeat keeps the session, and the waiter gets the welcome", async () => {
    const lamp = new FakePlayer({ name: "PixieLamp", mac: LAMP });
    lamp.bundle = yFixture();
    await lamp.start();
    lamp.serveManifest();
    cleanup.push(lamp);
    const hub = hubOn([lamp.host]);
    try {
      const [rec] = await hub.select("PixieLamp");
      assert.ok(rec, "the player is found");
      const s = await hub.session(rec!);
      assert.ok(s.client.isConnected);

      // The update: wait for the device to come back, then it restarts. While it reboots
      // nothing accepts (a netstack player refuses until its server is up again), for
      // several times the grace and the heartbeat's window.
      const back = s.client.waitForWelcome(() => true, 10_000);
      assert.equal(s.client.awaitingWelcome, true);
      lamp.busy();
      lamp.dropSessions();
      s.client.expectRestart();
      await sleep(GRACE_MS * 5);
      assert.equal(s.released, null, "the hub let the waited-for session go");
      await lamp.free();

      const w = await back;
      assert.equal(w.mac.toUpperCase(), LAMP);
      assert.equal(s.client.isConnected, true);
      assert.equal(s.client.awaitingWelcome, false);
      // The same session serves the next call.
      const again = await hub.session(rec!);
      assert.equal(again, s);
    } finally {
      hub.close();
    }
  });
});

describe("Liveness.suspendWhile", () => {
  test("no pings and no death while suspended; normal again after", async () => {
    let pings = 0;
    let dead: string | null = null;
    let suspended = true;
    const live = new Liveness(
      () => {
        pings++;
        return Promise.reject(new Error("no answer"));
      },
      (why) => {
        dead = why;
      },
      { idleMs: 40, busyMs: 40, pingTimeoutMs: 20, misses: 2 },
    );
    live.suspendWhile = () => suspended;
    await sleep(300);
    assert.equal(pings, 0);
    assert.equal(dead, null);
    suspended = false;
    await sleep(400);
    assert.ok(pings >= 2, `pinged ${pings} times`);
    assert.ok(dead, "declared dead once no longer suspended");
    live.stop();
  });
});
