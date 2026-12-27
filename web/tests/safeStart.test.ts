/** What the app says about a lamp that started with safe settings (net/safeStart.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { create, fromBinary, toBinary, toJson } from "@bufbuild/protobuf";
import { WelcomeSchema } from "../src/gen/ledmapper_pb";
import { safeStartNote, type SafeStartFields } from "../src/net/safeStart";

test("a normal start, or older firmware: nothing", () => {
  assert.equal(safeStartNote(null), null);
  assert.equal(safeStartNote({}), null);
  const plain = toJson(WelcomeSchema, create(WelcomeSchema, {})) as SafeStartFields;
  assert.equal(safeStartNote(plain), null);
});

test("why and what is off, as the lamp's bytes decode", () => {
  const bytes = toBinary(
    WelcomeSchema,
    create(WelcomeSchema, { safeStart: { reason: 2, off: ["leds", "effect"], failedStarts: 3 } }),
  );
  const note = safeStartNote(toJson(WelcomeSchema, fromBinary(WelcomeSchema, bytes)) as SafeStartFields);
  assert.match(note!.body, /kept crashing/);
  assert.match(note!.body, /\. For now only the first LEDs light up, and your saved effect is off\. Nothing/);
  assert.match(note!.body, /Nothing was deleted/);
  assert.equal(note!.action.hash, "#/settings/hardware");
});

test("no way out, three things off", () => {
  const note = safeStartNote({ safeStart: { reason: "NO_FRONT_END", off: ["leds", "led_pins", "tracker"] } });
  assert.match(note!.body, /couldn't be reached/);
  assert.match(note!.body, /For now only the first LEDs light up, on the standard pins, and the tracker is off\./);
});

test("only the effect or the driver off: not the hardware page", () => {
  const note = safeStartNote({ safeStart: { reason: "CRASH_LOOP", off: ["effect", "driver"] } });
  assert.equal(note!.action.hash, "#/effects");
});

test("newer firmware: unknown words and reasons still make sense", () => {
  const note = safeStartNote({ safeStart: { reason: 9, off: ["warp_core"] } });
  assert.match(note!.body, /couldn't start with its saved settings/);
  assert.doesNotMatch(note!.body, /warp_core|For now/);
});

test("it names only what is off", () => {
  const body = (off: string[]): string => safeStartNote({ safeStart: { reason: 2, off } })!.body;
  assert.match(body(["leds"]), /For now only the first LEDs light up\. /);
  assert.match(body(["led_pins", "effect"]), /For now the LEDs use the standard pins, and your saved effect is off\. /);
  assert.match(body(["effect"]), /For now your saved effect is off\. /);
  assert.match(body(["network_outputs"]), /For now the network outputs are off\. /);
  assert.match(body(["ethernet", "driver", "effect"]), /For now Ethernet, the sensor driver and your saved effect are off\. /);
  assert.doesNotMatch(body([]), /For now/);
});
