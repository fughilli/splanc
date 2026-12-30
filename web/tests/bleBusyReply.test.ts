// The C6's fixed Bluetooth answers (firmware/player_app/improv_ble_netstack.cpp kBleBusy,
// kBleTooLarge): pre-encoded so they need no memory, so they must stay byte-exact
// ServerMessage{error} frames the app decodes and words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeServer } from "../src/net/proto";
import { strayErrorNotice } from "../src/ui/app/strayError";

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));

test("the fixed busy reply decodes to error{busy} and reads 'busy, try again'", () => {
  const m = decodeServer(hex("4a170a0462757379120f627573792c2074727920616761696e"));
  assert.equal(m.type, "error");
  assert.equal((m as { code: string }).code, "busy");
  assert.equal(strayErrorNotice("busy", "busy, try again", 10_000, 0).toast, "The lamp is busy, try again.");
});

test("the fixed too_large reply decodes", () => {
  const m = decodeServer(
    hex("4a2c0a09746f6f5f6c61726765121f7265717565737420746f6f206c6172676520666f7220426c7565746f6f7468"),
  );
  assert.equal(m.type, "error");
  assert.equal((m as { code: string }).code, "too_large");
});
