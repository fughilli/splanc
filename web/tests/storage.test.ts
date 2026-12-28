/**
 * How full a lamp's storage is, app side (src/net/storage.ts; firmware feature
 * "storage"): the wire arms through the real proto boundary, and the device card's
 * wording, which warns only when saving new things is about to stop working.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeClient, decodeServer, encodeClient, encodeServer } from "../src/net/proto";
import { deviceHasStorage, storageSummary, STORAGE_WARN_ROOM } from "../src/net/storage";

type CMsg = Parameters<typeof encodeClient>[0];
type SMsg = Parameters<typeof encodeServer>[0];

const MB = 1024 * 1024;

test("storage arms round-trip", () => {
  assert.deepEqual(decodeClient(encodeClient({ type: "get_storage" } as unknown as CMsg)), { type: "get_storage" });
  const info = { type: "storage_info", usedBytes: 300_000, totalBytes: 1_441_792, reserveBytes: 250_000, unavailable: false, linkOnly: false } as const;
  assert.deepEqual(decodeServer(encodeServer(info as unknown as SMsg)), info);
});

test("only lamps that report storage get the line", () => {
  assert.equal(deviceHasStorage({ features: ["effect_store", "storage"] }), true);
  assert.equal(deviceHasStorage({ features: ["effect_store"] }), false);
  assert.equal(deviceHasStorage(null), false);
});

test("an unmeasured filesystem shows nothing", () => {
  assert.equal(storageSummary({ usedBytes: 0, totalBytes: 0, reserveBytes: 0 }), null);
  assert.equal(storageSummary(undefined), null);
});

test("the percentage is of the space saved things can use, and there is no note while there is room", () => {
  // 1 MB usable after a 0.375 MB reserve; 0.41 MB used.
  const s = storageSummary({ usedBytes: 0.41 * MB, totalBytes: 1.375 * MB, reserveBytes: 0.375 * MB });
  assert.equal(s?.text, "41% full");
  assert.equal(s?.note, null);
  // A brand-new lamp with a few small files is not "0% full".
  assert.equal(storageSummary({ usedBytes: 2048, totalBytes: 1.375 * MB, reserveBytes: 0.375 * MB })?.text, "Almost empty");
  // A proto3 reply with every default omitted except the total.
  assert.equal(storageSummary({ totalBytes: MB })?.text, "0% full");
});

test("almost full warns, in plain words, only with little room left", () => {
  const usable = MB;
  const s = storageSummary({ usedBytes: usable - (STORAGE_WARN_ROOM - 1), totalBytes: usable + 1000, reserveBytes: 1000 });
  assert.equal(s?.text, "98% full");
  assert.equal(s?.note?.title, "Storage almost full");
  assert.match(s?.note?.body ?? "", /Delete ones you no longer use/);
  // "99%" (not "100%") while any room remains.
  assert.equal(storageSummary({ usedBytes: usable - 100, totalBytes: usable, reserveBytes: 0 })?.text, "99% full");
  // Just above the threshold: no note.
  assert.equal(storageSummary({ usedBytes: usable - STORAGE_WARN_ROOM, totalBytes: usable, reserveBytes: 0 })?.note, null);
});

test("full means a save would be refused, and says what to do", () => {
  // Used has crept into the reserve (the map grew): still just "full", never above 100%.
  const s = storageSummary({ usedBytes: 1.2 * MB, totalBytes: 1.375 * MB, reserveBytes: 0.375 * MB });
  assert.equal(s?.text, "100% full");
  assert.equal(s?.fraction, 1);
  assert.equal(s?.note?.title, "Storage full");
  assert.match(s?.note?.body ?? "", /can't save new effects or keypoints until you delete/);
  // No sizes, bytes or filesystem words reach the user.
  for (const t of [s?.text, s?.note?.title, s?.note?.body]) assert.doesNotMatch(t ?? "", /\b(KB|MB|bytes?|littlefs|flash)\b/i);
});
