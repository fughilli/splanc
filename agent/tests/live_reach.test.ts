/**
 * The live player list's per-player reachability (src/bridge/live.ts playerReach):
 * the app shows a fixture as reachable only when the bridge actually reached it —
 * a live session, or a recent answer to a check — never because it is remembered.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { REACH_FRESH_MS, playerReach } from "../src/bridge/live";

const NOW = 10_000_000;

test("a live session is connected, whatever the registry says", () => {
  assert.deepEqual(playerReach({ checked: "unreachable", lastSeen: 0 }, true, NOW), { reach: "connected" });
});

test("a player the bridge tried and lost is unreachable, with the reason", () => {
  assert.deepEqual(playerReach({ checked: "unreachable", lastSeen: NOW - 1000, manifestError: "no reply to two heartbeat pings" }, false, NOW), {
    reach: "unreachable",
    reach_error: "no reply to two heartbeat pings",
  });
  assert.deepEqual(playerReach({ checked: "unreachable", lastSeen: 0 }, false, NOW), { reach: "unreachable" });
});

test("a recent answer without a session is seen; a stale one is unknown", () => {
  for (const checked of ["session", "manifest", "tcp", "mdns"] as const) {
    assert.equal(playerReach({ checked, lastSeen: NOW - 1000 }, false, NOW).reach, "seen", checked);
    assert.equal(playerReach({ checked, lastSeen: NOW - REACH_FRESH_MS - 1 }, false, NOW).reach, "unknown", checked);
  }
});

test("remembered only (config cache) is unknown, never reachable", () => {
  assert.equal(playerReach({ checked: "cached", lastSeen: NOW }, false, NOW).reach, "unknown");
  assert.equal(playerReach({ lastSeen: NOW }, false, NOW).reach, "unknown");
  assert.equal(playerReach({ checked: "tcp", lastSeen: 0 }, false, NOW).reach, "unknown");
});
