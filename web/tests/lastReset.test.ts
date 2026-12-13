/** "This lamp restarted N min ago because …" (net/lastReset.ts): welcome.uptime_s +
 * welcome.last_reset decoded, the once-per-boot notice policy and the sheet row. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeServer, encodeServer } from "../src/net/proto";
import { RestartNotices, bootInfo, uptimeRows } from "../src/net/lastReset";
import type { ServerMessage } from "@ledmapper/protocol";

const NOW = 1_800_000_000_000;

test("the welcome's uptime and reset reason survive the wire", () => {
  const frame = encodeServer({
    type: "welcome",
    mac: "AA:BB:CC:DD:EE:FF",
    uptimeS: 125,
    lastReset: "LAST_RESET_CRASH",
  } as unknown as ServerMessage);
  const w = decodeServer(frame) as unknown as { uptimeS: number; lastReset: string };
  assert.equal(w.uptimeS, 125);
  const b = bootInfo(w, NOW);
  assert.deepEqual(b, { kind: "crash", uptimeS: 125, bootedAtMs: NOW - 125_000 });
});

test("older firmware reports nothing", () => {
  assert.equal(bootInfo({ mac: "x" }, NOW), null);
  assert.equal(bootInfo({ mac: "x", uptimeS: 0, lastReset: "LAST_RESET_UNKNOWN" }, NOW), null);
});

test("a crash is told once per boot, on first connect too", () => {
  const n = new RestartNotices();
  const w = { mac: "M", uptimeS: 120, lastReset: "LAST_RESET_CRASH" };
  const t = n.notice("Tree", w, NOW, null);
  assert.equal(t, "Tree restarted 2 min ago because its firmware crashed.");
  // The same boot seen again 40 s later (uptime moved with it): not again.
  assert.equal(n.notice("Tree", { ...w, uptimeS: 160 }, NOW + 40_000, null), null);
  // The next crash is news.
  assert.match(n.notice("Tree", { ...w, uptimeS: 5 }, NOW + 600_000, null) ?? "", /5 s ago/);
});

test("a normal power-on is told only when it happened under a connection we had", () => {
  const n = new RestartNotices();
  const w = { mac: "M", uptimeS: 30, lastReset: "LAST_RESET_POWER_ON" };
  assert.equal(n.notice("Tree", w, NOW, null), null, "first connect: just plugged in");
  assert.match(n.notice("Tree", w, NOW, NOW - 40_000) ?? "", /restarted 30 s ago because its power was off/);
  const lived = { mac: "N", uptimeS: 3000, lastReset: "LAST_RESET_POWER_ON" };
  assert.equal(n.notice("Porch", lived, NOW, NOW - 10_000), null, "a Wi-Fi blip, not a restart");
});

test("old restarts aren't news; the sheet row says the uptime and why", () => {
  const n = new RestartNotices();
  assert.equal(n.notice("Tree", { mac: "M", uptimeS: 7200, lastReset: 3 }, NOW, null), null);
  assert.deepEqual(uptimeRows(bootInfo({ uptimeS: 7200, lastReset: 5 }, NOW)!), [
    ["Running for", "2 h"],
    ["Last restart", "power dip"],
  ]);
  assert.deepEqual(uptimeRows(bootInfo({ uptimeS: 7200 }, NOW)!), [["Running for", "2 h"]]);
});
