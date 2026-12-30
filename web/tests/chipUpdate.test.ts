// A lamp that is off the network while it updates its Wi-Fi chip (net/chipUpdate.ts): how long
// the device list may say so, and when it must not.

import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { CHIP_UPDATE_MAX_MS, DROP_SETTLE_MS, FLAG_FRESH_MS, chipUpdates } from "../src/net/chipUpdate";

mock.timers.enable({ apis: ["setTimeout", "Date"] });
after(() => mock.timers.reset());

const MAC = "AA:BB:CC:00:02:01";
const due = { mac: MAC, features: ["ota", "fe:e360d973", "fe_update"] };
beforeEach(() => chipUpdates.seen({ mac: MAC, features: [] }));

test("said from the moment it is gone, for five minutes at most [rr:PR-13]", () => {
  chipUpdates.seen(due);
  assert.equal(chipUpdates.updating(MAC), false, "still here");
  chipUpdates.lost(MAC.toLowerCase());
  assert.equal(chipUpdates.updating(MAC), true);
  let told = 0;
  const stop = chipUpdates.subscribe(() => told++);
  mock.timers.tick(CHIP_UPDATE_MAX_MS - 1);
  chipUpdates.lost(MAC); // looked for again: doesn't start the time anew
  assert.equal(chipUpdates.updating(MAC), true);
  mock.timers.tick(1);
  assert.equal(chipUpdates.updating(MAC), false);
  assert.equal(told, 1, "the list is told when the time is up");
  chipUpdates.lost(MAC);
  assert.equal(chipUpdates.updating(MAC), false, "and it doesn't come back");
  stop();
});

test("a lamp without the flag, or last heard long ago, is just away [rr:PR-13]", () => {
  chipUpdates.seen({ mac: MAC, features: ["ota", "fe:e360d973", "fe_stale"] });
  chipUpdates.lost(MAC);
  assert.equal(chipUpdates.updating(MAC), false);
  chipUpdates.seen({ mac: MAC }); // old firmware: no features at all
  chipUpdates.lost(MAC);
  assert.equal(chipUpdates.updating(MAC), false);
  chipUpdates.seen(due);
  mock.timers.tick(FLAG_FRESH_MS + 1);
  chipUpdates.lost(MAC);
  assert.equal(chipUpdates.updating(MAC), false);
});

test("a dropped connection that is back at once never says it [rr:PR-13]", () => {
  chipUpdates.seen(due);
  chipUpdates.lost(MAC, DROP_SETTLE_MS);
  mock.timers.tick(DROP_SETTLE_MS - 1);
  assert.equal(chipUpdates.updating(MAC), false);
  chipUpdates.seen(due); // reconnected, still to come
  mock.timers.tick(DROP_SETTLE_MS);
  assert.equal(chipUpdates.updating(MAC), false);
  chipUpdates.lost(MAC, DROP_SETTLE_MS);
  mock.timers.tick(DROP_SETTLE_MS);
  assert.equal(chipUpdates.updating(MAC), true);
});
