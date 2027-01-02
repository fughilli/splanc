/**
 * After a restart a lamp reports the default color correction, whatever it uses (#2706): what the
 * color correction page shows then, and when it warns (color/activeProfile.ts).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { curvesToShow } from "../src/color/activeProfile";
import { DEFAULT_PROFILE, PRESETS, cloneProfile } from "../src/color/correction";

const other = PRESETS.find((p) => p.id === "gamma22")!.profile;
// The lamp sends 32-bit floats.
const reportedDefault = cloneProfile(DEFAULT_PROFILE);
reportedDefault.gamma = [Math.fround(2.8), Math.fround(2.8), Math.fround(2.8)];

test("curves of its own are shown as they are", () => {
  assert.deepEqual(curvesToShow(other, DEFAULT_PROFILE), { profile: other, unsure: null });
});

test("the defaults, and this app set others: those, with a warning", () => {
  const r = curvesToShow(reportedDefault, other);
  assert.deepEqual(r.profile, other);
  assert.match(r.unsure!, /last set in this app.*may use others/);
});

test("the defaults, and this app knows no others: the defaults, with a warning", () => {
  const r = curvesToShow(reportedDefault, DEFAULT_PROFILE);
  assert.deepEqual(r.profile, reportedDefault);
  assert.match(r.unsure!, /may not be the lamp's own curves/);
});
