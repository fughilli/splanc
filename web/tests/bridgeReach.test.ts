/**
 * Live via bridge: a fixture the bridge lists is shown reachable only when the bridge
 * reached it lately (net/bridgeReach.ts), never just because it is remembered; an
 * older bridge (no per-player `reach`) gives "unknown" for anything without a live
 * session. A status change is held before it shows, so a flapping fixture doesn't blink.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { REACH_HOLD_MS, ReachDebouncer, bridgeReach, bridgeSaysReachable, fixtureReach } from "../src/net/bridgeReach";

test("a newer bridge's reach maps straight through", () => {
  assert.equal(bridgeReach({ connected: true, reach: "connected" }), "reachable");
  assert.equal(bridgeReach({ connected: false, reach: "seen" }), "reachable");
  assert.equal(bridgeReach({ connected: false, reach: "unreachable" }), "unreachable");
  assert.equal(bridgeReach({ connected: false, reach: "unknown" }), "unknown");
});

test("an older bridge: a live session is reachable, anything else unknown (never reachable)", () => {
  assert.equal(bridgeReach({ connected: true }), "reachable");
  assert.equal(bridgeReach({ connected: false }), "unknown");
  assert.equal(bridgeSaysReachable({ connected: false }), false);
});

test("a failure the app just saw overrides the bridge", () => {
  assert.equal(fixtureReach({ connected: true, reach: "connected" }, true), "unreachable");
  assert.equal(fixtureReach({ connected: false }, true), "unreachable");
  assert.equal(fixtureReach({ connected: true, reach: "connected" }, false), "reachable");
});

test("debounce: the first status shows at once; a change only after it holds", () => {
  const d = new ReachDebouncer(REACH_HOLD_MS);
  assert.equal(d.update("a", "reachable", 0), "reachable");
  assert.equal(d.update("a", "unreachable", 100), "reachable");
  assert.equal(d.nextChangeAt(), 100 + REACH_HOLD_MS);
  assert.equal(d.update("a", "unreachable", 100 + REACH_HOLD_MS - 1), "reachable");
  assert.equal(d.update("a", "unreachable", 100 + REACH_HOLD_MS), "unreachable");
  assert.equal(d.nextChangeAt(), null);
});

test("debounce: a blip back to the shown status cancels the pending change", () => {
  const d = new ReachDebouncer(1000);
  d.update("a", "reachable", 0);
  d.update("a", "unreachable", 10);
  assert.equal(d.update("a", "reachable", 500), "reachable");
  // A new flip restarts the hold.
  assert.equal(d.update("a", "unreachable", 900), "reachable");
  assert.equal(d.update("a", "unreachable", 1800), "reachable");
  assert.equal(d.update("a", "unreachable", 1900), "unreachable");
});

test("debounce: a different pending status restarts the hold; retain forgets the departed", () => {
  const d = new ReachDebouncer(1000);
  d.update("a", "reachable", 0);
  d.update("a", "unknown", 0);
  assert.equal(d.update("a", "unreachable", 900), "reachable");
  assert.equal(d.update("a", "unreachable", 1500), "reachable");
  assert.equal(d.update("a", "unreachable", 1900), "unreachable");
  d.retain([]);
  assert.equal(d.update("a", "reachable", 2000), "reachable", "a new fixture shows at once");
});
