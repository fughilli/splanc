/** An ESP32-P4 lamp's C6 front end in the Welcome (net/frontEnd.ts): its image, and whether
 * the lamp couldn't update it ("fe_stale"), so the app says so instead of failing quietly. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { FRONT_END_STALE_NOTICE, frontEndLabel, frontEndOf } from "../src/net/frontEnd";
import { deviceCanGateway } from "../src/net/mesh";

test("a current front end: its image, not stale", () => {
  const fe = frontEndOf({ features: ["ota", "ota_inapp", "mesh", "mesh_gw", "fe:8f1ef52f"] });
  assert.deepEqual(fe, { image: "8f1ef52f", stale: false });
  assert.equal(frontEndLabel(fe!), "8f1ef52f");
});

test("an out-of-date front end is flagged", () => {
  const fe = frontEndOf({ features: ["ota", "ota_inapp", "mesh", "fe:e360d973", "fe_stale"] });
  assert.deepEqual(fe, { image: "e360d973", stale: true });
  assert.equal(frontEndLabel(fe!), "e360d973 (out of date)");
  assert.match(FRONT_END_STALE_NOTICE, /couldn't update it/);
});

test("lamps without a front end (a C6 player, older firmware) report none", () => {
  assert.equal(frontEndOf({ features: ["ota", "mesh"] }), null);
  assert.equal(frontEndOf({}), null);
  assert.equal(frontEndOf(null), null);
  // A malformed tag is ignored.
  assert.equal(frontEndOf({ features: ["fe:xyz"] }), null);
});

test("a stale 1.19-era front end without mesh_gw still can't be the gateway", () => {
  const w = { features: ["ota", "ota_inapp", "mesh", "fe:e360d973", "fe_stale"] };
  assert.equal(deviceCanGateway(w), false);
  assert.equal(frontEndOf(w)?.stale, true);
});
