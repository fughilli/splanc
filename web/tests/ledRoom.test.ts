/** A lamp that started with fewer LEDs than configured says so (net/ledRoom.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { ledRoomNotice } from "../src/net/ledRoom";

test("a lamp whose memory holds fewer LEDs than configured", () => {
  const text = ledRoomNotice(2048, 1650);
  assert.match(text ?? "", /memory for 1650 of its 2048 LEDs/);
  assert.match(text ?? "", /last 398 stay dark/);
});

test("nothing to say when they fit, or the firmware reports no capacity", () => {
  assert.equal(ledRoomNotice(512, 512), null);
  assert.equal(ledRoomNotice(300, 512), null);
  assert.equal(ledRoomNotice(2048, 0), null);
  assert.equal(ledRoomNotice(2048, undefined), null);
});
