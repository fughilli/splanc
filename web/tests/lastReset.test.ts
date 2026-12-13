/** "This lamp restarted N min ago because …" (net/lastReset.ts): welcome.uptime_s +
 * welcome.last_reset decoded and the device sheet's rows. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeServer, encodeServer } from "../src/net/proto";
import { bootInfo, uptimeRows } from "../src/net/lastReset";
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

test("the sheet rows say the uptime and why", () => {
  assert.deepEqual(uptimeRows(bootInfo({ uptimeS: 7200, lastReset: 5 }, NOW)!), [
    ["Running for", "2 h"],
    ["Last restart", "power dip"],
  ]);
  assert.deepEqual(uptimeRows(bootInfo({ uptimeS: 7200 }, NOW)!), [["Running for", "2 h"]]);
});
