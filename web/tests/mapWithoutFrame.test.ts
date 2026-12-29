/**
 * A lamp hands back its stored map as it was sent. Firmware up to 1.19.5 always filled in
 * `units` and `frame`; a map from a sender that left them out now comes without them.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fixtureModel } from "../src/geom/groupCode";
import { decodeMappingBundle, encodeMappingBundle } from "../src/net/proto";

const leds = [0, 1, 2].map((id) => ({ id, xyz: [id / 2, 0, 0.5] as [number, number, number] }));
const read = (fields: object) =>
  decodeMappingBundle(encodeMappingBundle({ map: { mapId: "m", ledCount: 3, leds, unmapped: [], ...fields } } as never)).map!;

test("a map without units and frame reads as firmware up to 1.19.5 reported it", () => {
  const old = read({ units: "meters", frame: "gravity_leveled" });
  const now = read({});
  assert.deepEqual(now, old);
  assert.deepEqual(fixtureModel("a", "a", now).up, [0, 1, 0]);
});

test("a map its sender says is not levelled stays that way", () => {
  const map = read({ units: "meters", frame: "webxr_session_ref" });
  assert.equal(map.frame, "webxr_session_ref");
  assert.equal(fixtureModel("a", "a", map).up, null);
});
