import { test } from "node:test";
import assert from "node:assert/strict";

import { ANTENNA_CHOICES, antennaOf, antennaSwitchWarning } from "../src/net/antenna";

test("antennaOf: only a board with a switch reports an antenna", () => {
  assert.equal(antennaOf({ rfAntenna: "RF_ANTENNA_ONBOARD" }), "RF_ANTENNA_ONBOARD");
  assert.equal(antennaOf({ rfAntenna: "RF_ANTENNA_EXTERNAL" }), "RF_ANTENNA_EXTERNAL");
  assert.equal(antennaOf({ rfAntenna: 2 }), "RF_ANTENNA_EXTERNAL");
  // No switch (proto3 omits the zero value) or older firmware: nothing to show.
  assert.equal(antennaOf({ rfAntenna: "RF_ANTENNA_UNSPECIFIED" }), null);
  assert.equal(antennaOf({}), null);
  assert.equal(antennaOf(null), null);
});

test("the antenna choices and their warnings", () => {
  assert.deepEqual(
    ANTENNA_CHOICES.map((a) => a.id),
    ["RF_ANTENNA_ONBOARD", "RF_ANTENNA_EXTERNAL"],
  );
  // Switching to the U.FL warns that nothing attached drops the lamp, and that it recovers.
  assert.match(antennaSwitchWarning("RF_ANTENNA_EXTERNAL"), /U\.FL/);
  assert.match(antennaSwitchWarning("RF_ANTENNA_EXTERNAL"), /30 seconds/);
  assert.match(antennaSwitchWarning("RF_ANTENNA_ONBOARD"), /on-board/);
});
