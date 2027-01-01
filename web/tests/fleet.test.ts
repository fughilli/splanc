/**
 * Fleet resolution tests (FUG-11): mapping a persisted fleet selection + stored
 * profiles into the device targets the multi-device estimator consumes. Pure
 * core only (fleetTargetsFrom / fallbackTarget) — no IndexedDB/localStorage.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedEstimate, connectedLamp, fleetTargetsFrom, fallbackTarget } from "../src/effects/fleet";
import { noModelEstimateToolResult } from "../src/effects/editor/autoPush";
import { describeFleet } from "../src/effects/multiDevice";
import {
  DEFAULT_COSTS,
  DEFAULT_FIXED,
  defaultCostTable,
  type StoredCostTable,
} from "../src/store/costTableStore";

function rec(over: Partial<StoredCostTable>): StoredCostTable {
  return {
    id: "esp32c6@160000000#1",
    soc: "esp32c6",
    cpuHz: 160_000_000,
    tableVersion: 1,
    firmwareBuild: "test",
    timestamp: "2026-01-01T00:00:00Z",
    residualError: 0.1,
    budgetMs: 1000 / 30,
    fallbackCost: 8,
    costs: { ...DEFAULT_COSTS },
    fixedOverhead: { ...DEFAULT_FIXED },
    observations: [],
    deviceLabel: "",
    origin: "calibrated",
    ...over,
  };
}

test("maps entries to targets, preferring deviceKey + label + calibrated flag", () => {
  const records = [
    rec({ id: "A", deviceKey: "aa:bb", deviceLabel: "Stage-left", origin: "calibrated" }),
    rec({ id: "B", deviceLabel: "", soc: "esp32s3", origin: "host" }),
  ];
  const targets = fleetTargetsFrom(
    [
      { tableId: "A", ledCount: 64 },
      { tableId: "B", ledCount: 300 },
    ],
    records,
  );
  assert.equal(targets.length, 2);
  assert.equal(targets[0]!.key, "aa:bb");
  assert.equal(targets[0]!.label, "Stage-left");
  assert.equal(targets[0]!.calibrated, true);
  assert.equal(targets[0]!.ledCount, 64);
  // no deviceKey → key falls back to the record id; no label → the soc.
  assert.equal(targets[1]!.key, "B");
  assert.equal(targets[1]!.label, "esp32s3");
  assert.equal(targets[1]!.calibrated, false);
});

test("skips entries whose profile no longer exists (self-healing)", () => {
  const targets = fleetTargetsFrom(
    [
      { tableId: "A", ledCount: 64 },
      { tableId: "gone", ledCount: 64 },
    ],
    [rec({ id: "A" })],
  );
  assert.equal(targets.length, 1);
  assert.equal(targets[0]!.key, "A"); // no deviceKey on this record → falls back to id
  assert.equal(targets[0]!.ledCount, 64);
});

test("floors LED counts to >=1", () => {
  const targets = fleetTargetsFrom([{ tableId: "A", ledCount: 0 }], [rec({ id: "A" })]);
  assert.equal(targets[0]!.ledCount, 1);
});

test("fallbackTarget wraps a resolved table at the given LED count", () => {
  const t = fallbackTarget(defaultCostTable("esp32c6", 160_000_000), 128, false);
  assert.equal(t.ledCount, 128);
  assert.equal(t.calibrated, false);
  assert.equal(t.table.soc, "esp32c6");
  assert.match(t.key, /esp32c6/);
});

// #515: without a fleet the estimate is for the connected lamp, never for another board.
const lampOf = (over: Record<string, unknown>) =>
  connectedLamp({ isConnected: true, welcome: { mac: "AA:BB", ...over } as never });
const c6Cal = rec({ timestamp: "2026-08-06T10:00:00Z", firmwareBuild: "1.13.0" });

test("a connected P4 is never estimated as a C6, calibrated or not", () => {
  const p4 = lampOf({ features: ["ota_inapp"] });
  assert.equal(p4?.soc, "esp32p4");
  const r = connectedEstimate(p4, [c6Cal], 1260);
  assert.deepEqual(r.targets, []);
  assert.equal(r.noModelFor, "ESP32-P4");
  const text = noModelEstimateToolResult(r.noModelFor!, true);
  assert.match(text, /no cost model/);
  assert.match(text, /measure_on_device/);
  assert.doesNotMatch(text, /\d+(\.\d+)? ?(ms|%)/);
});

test("a P4 calibrated on its own board is estimated at its clock and LED count", () => {
  const p4Cal = rec({ id: "esp32p4@360000000#1", soc: "esp32p4", cpuHz: 360_000_000 });
  const r = connectedEstimate(lampOf({ features: ["ota_inapp"] }), [c6Cal, p4Cal], 1260);
  assert.equal(r.noModelFor, undefined);
  assert.equal(r.targets[0]!.table.soc, "esp32p4");
  assert.equal(r.targets[0]!.table.cpuHz, 360_000_000);
  assert.equal(r.targets[0]!.ledCount, 1260);
});

test("a connected C6 prefers its own calibration, then the board's, then the shipped model", () => {
  const own = rec({ id: "own", deviceKey: "aa:bb", residualError: 0.01 });
  const other = rec({ id: "other", deviceKey: "cc:dd" });
  // A P4 calibrated by an older app was stored as a C6 at the P4's clock.
  const wrongBoard = rec({ id: "esp32c6@360000000#1", cpuHz: 360_000_000, timestamp: "2026-12-01T00:00:00Z" });
  const c6 = lampOf({});
  assert.equal(connectedEstimate(c6, [wrongBoard, c6Cal, other, own], 60).targets[0]!.measured?.at, own.timestamp);
  assert.equal(connectedEstimate(c6, [wrongBoard, c6Cal, other], 60).targets[0]!.measured?.at, c6Cal.timestamp);
  const shipped = connectedEstimate(c6, [wrongBoard, other], 60);
  assert.equal(shipped.targets[0]!.calibrated, false);
  assert.equal(shipped.targets[0]!.table.cpuHz, 160_000_000);
  assert.equal(shipped.noDevice, undefined);
});

test("without a lamp the report says so, and it shows the calibration's date and firmware", () => {
  assert.equal(connectedLamp(null), null);
  assert.equal(connectedLamp({ isConnected: false, welcome: { mac: "AA:BB" } as never }), null);
  const r = connectedEstimate(null, [c6Cal], 60);
  assert.equal(r.noDevice, true);
  const target = r.targets[0]!;
  const budget = { fraction: 0.5, color: "green" } as never;
  const estimate = { totalMs: 5, hotOpcodes: [] } as never;
  const d = { target, estimate, budget };
  const text = describeFleet({ devices: [d], binding: d, allFit: true }, undefined, r.noDevice);
  assert.match(text, /^No device connected: estimating for esp32c6\./);
  assert.match(text, /calibrated 2026-08-06, firmware 1\.13\.0/);
  assert.doesNotMatch(describeFleet({ devices: [d], binding: d, allFit: true }), /No device connected/);
});
