/** What the app says when a lamp left its tracker off (net/trackerOff.ts). */

import assert from "node:assert/strict";
import { test } from "node:test";
import { trackerOffNote } from "../src/net/trackerOff";

test("only a lamp that says so", () => {
  assert.equal(trackerOffNote(null), null);
  assert.equal(trackerOffNote({}), null);
  assert.equal(trackerOffNote({ features: ["mesh", "fe:8f1ef502"] }), null);
});

test("what is off and what to do, without figures", () => {
  const note = trackerOffNote({ features: ["mesh", "fe:8f1ef502", "tracker_off"] });
  assert.match(note!.body, /Turn off Ethernet or use fewer LEDs, then restart the lamp\.$/);
  assert.doesNotMatch(note!.title + note!.body, /\d|memory|RAM/);
  assert.equal(note!.action.hash, "#/settings/hardware");
});
