import { test } from "node:test";
import assert from "node:assert/strict";

import { legacyDiffuseKnobsApply } from "../src/cv/adaptiveSupport";

test("gain and threshold show only when they do something", () => {
  assert.equal(legacyDiffuseKnobsApply(1, true), false, "the adaptive detector ignores both");
  assert.equal(legacyDiffuseKnobsApply(1, false), true, "the old prefilter uses both");
  assert.equal(legacyDiffuseKnobsApply(0, true), true, "a gain of 0 turns the detector off: keep the way back");
});
