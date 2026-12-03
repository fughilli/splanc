/**
 * The app-driver's camera seam: a driven capture takes the synthetic scene by
 * default, and the phone's real camera only when the harness asks for it
 * (`openCapture` with `camera: "real"`, for a bench phone aimed at a real fixture).
 * An undriven app never takes the synthetic scene, whatever the flag says.
 */

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  driverCamera,
  driverUsesSyntheticCamera,
  setDriverActive,
  setDriverCamera,
} from "../src/driver/guard";

afterEach(() => {
  setDriverActive(false);
  setDriverCamera("synthetic");
});

test("a driven capture defaults to the synthetic scene", () => {
  setDriverActive(true);
  assert.equal(driverCamera(), "synthetic");
  assert.equal(driverUsesSyntheticCamera(), true);
});

test("real-camera mode makes a driven capture use the camera", () => {
  setDriverActive(true);
  setDriverCamera("real");
  assert.equal(driverUsesSyntheticCamera(), false);
});

test("an undriven app never takes the synthetic scene", () => {
  setDriverActive(false);
  assert.equal(driverUsesSyntheticCamera(), false);
  setDriverCamera("synthetic");
  assert.equal(driverUsesSyntheticCamera(), false);
});
