/**
 * How full a lamp's storage is, app side (src/net/storage.ts; firmware feature
 * "storage"): the wire arms through the real proto boundary, and the device card's
 * wording, which warns only when saving new things is about to stop working.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { decodeClient, decodeServer, encodeClient, encodeServer } from "../src/net/proto";
import { deviceHasStorage, storageSummary, STORAGE_WARN_ROOM } from "../src/net/storage";
import { certLost, deviceHasStorageReset, storageLost, storageResetFailed } from "../src/net/storageLost";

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

test("a storage that couldn't be read: the wire, and nothing on lamps that are fine", () => {
  assert.deepEqual(decodeClient(encodeClient({ type: "reset_storage" } as unknown as CMsg)), { type: "reset_storage" });
  const lost = decodeServer(encodeServer({ type: "storage_info", unavailable: true, linkOnly: true } as unknown as SMsg)) as { unavailable?: boolean; linkOnly?: boolean };
  assert.equal(lost.unavailable, true);
  assert.equal(lost.linkOnly, true);
  assert.equal(deviceHasStorageReset({ features: ["storage"] }), false);
  assert.equal(deviceHasStorageReset({ features: ["storage", "storage_reset"] }), true);
  assert.equal(storageLost(null), null);
  assert.equal(storageLost({ usedBytes: 1, totalBytes: 2, reserveBytes: 0 }), null);
  assert.equal(storageSummary({ usedBytes: 0, totalBytes: 0, reserveBytes: 0, unavailable: true }), null);
});

test("the reset question names exactly what that storage holds", () => {
  const c6 = storageLost({ unavailable: true })!;
  assert.match(c6.body, /Nothing was deleted.*kiosk lock.*is off.*Restart it first.*asks you to trust the lamp after every restart/s);
  assert.doesNotMatch(storageLost({ unavailable: true }, true)!.body, /trust/);
  assert.match(c6.confirm, /deletes the lamp's map, effects and settings.*mesh and its certificate.*Wi-Fi and the lamp's name stay/s);
  // An ESP32-P4 lamp keeps certificate and mesh in its Wi-Fi chip's storage.
  assert.doesNotMatch(storageLost({ unavailable: true }, true)!.confirm, /certificate|mesh/);
  const link = storageLost({ unavailable: true, linkOnly: true }, true)!;
  assert.doesNotMatch(link.confirm, /delete/);
  assert.match(link.confirm, /add it to the mesh again.*doesn't touch its map and effects/s);
});

test("a refused reset is explained", () => {
  assert.match(storageResetFailed({ code: "storage_ok" }), /Nothing was deleted/);
  assert.match(storageResetFailed({ code: "kiosk_locked" }), /Unlock the kiosk/);
  assert.match(storageResetFailed(new Error("timeout")), /didn't answer/);
});

test("a new certificate comes with the storage that keeps it", () => {
  assert.equal(certLost({ unavailable: true }, false), true);
  assert.equal(certLost({ unavailable: true }, true), false, "an ESP32-P4 lamp's is in the Wi-Fi chip");
  assert.equal(certLost({ unavailable: true, linkOnly: true }, true), true);
  assert.equal(certLost({ usedBytes: 1, totalBytes: 2 }, false), false);
  assert.equal(certLost(null, false), false);
});
