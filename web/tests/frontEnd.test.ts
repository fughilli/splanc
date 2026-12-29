/** An ESP32-P4 lamp's C6 front end in the Welcome (net/frontEnd.ts): its image, and whether
 * the lamp couldn't update it ("fe_stale"), so the app says so instead of failing quietly. */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FRONT_END_STALE_NOTICE,
  FRONT_END_UPDATE_NOTICE,
  FRONT_END_USB_NOTICE,
  frontEndLabel,
  frontEndNotice,
  frontEndOf,
} from "../src/net/frontEnd";
import { deviceCanGateway } from "../src/net/mesh";

test("a current front end: its image, not stale", () => {
  const fe = frontEndOf({ features: ["ota", "ota_inapp", "mesh", "mesh_gw", "fe:8f1ef52f"] });
  assert.deepEqual(fe, { image: "8f1ef52f", stale: false, updateDue: false, usbOnly: false });
  assert.equal(frontEndLabel(fe!), "8f1ef52f");
});

test("an out-of-date front end is flagged", () => {
  const fe = frontEndOf({ features: ["ota", "ota_inapp", "mesh", "fe:e360d973", "fe_stale"] });
  assert.deepEqual(fe, { image: "e360d973", stale: true, updateDue: false, usbOnly: false });
  assert.equal(frontEndLabel(fe!), "e360d973 (out of date)");
  assert.match(FRONT_END_STALE_NOTICE, /try again by itself with the next firmware update/);
  assert.doesNotMatch(FRONT_END_STALE_NOTICE, /USB/);
});

test("a front end the lamp is about to update is not called out of date", () => {
  const fe = frontEndOf({ features: ["ota", "ota_inapp", "mesh", "fe:e360d973", "fe_update"] });
  assert.deepEqual(fe, { image: "e360d973", stale: false, updateDue: true, usbOnly: false });
  assert.equal(frontEndLabel(fe!), "e360d973 (update pending)");
  assert.match(FRONT_END_UPDATE_NOTICE, /once no phone is connected/);
});

test("the notice matches what the lamp can do about it", () => {
  const notice = (...f: string[]) => frontEndNotice(frontEndOf({ features: ["fe:e360d973", ...f] }));
  assert.equal(notice(), null);
  assert.equal(notice("fe_stale"), FRONT_END_STALE_NOTICE);
  assert.equal(notice("fe_update"), FRONT_END_UPDATE_NOTICE);
  assert.equal(notice("fe_stale", "fe_usb"), FRONT_END_USB_NOTICE);
  assert.doesNotMatch(FRONT_END_USB_NOTICE, /by itself/);
  assert.equal(frontEndNotice(null), null);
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
