/** Board telemetry (ui/screens/boardTelemetryModel.ts): the rolling series, its
 * window statistics, and the power panels' labels. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardPowerStateMessage } from "../src/net/proto";
import {
  Series,
  fmtA,
  fmtV,
  inputLabel,
  limiterPct,
  norm,
  powerSampleValues,
  railSetpointLabel,
  railStateLabel,
  watts,
  windowStats,
} from "../src/ui/screens/boardTelemetryModel";

function state(over: Partial<BoardPowerStateMessage> = {}): BoardPowerStateMessage {
  return {
    type: "board_power_state",
    supported: true,
    ledSupplyMv: 12000,
    ledSupplyDrivenMv: 12000,
    railState: "ready",
    railFault: "",
    railMv: 11780,
    railMa: 500,
    ports: [
      { enabledByUser: true, state: "on", en: true, mv: 11786, ma: 400, trips: 0 },
      { enabledByUser: false, state: "off", en: false, mv: 11772, ma: 0, trips: 0 },
    ],
    pd: true,
    contractMv: 20000,
    contractMa: 3250,
    budgetMa: 4605,
    budgetPortMa: 1600,
    limitQ8: 256,
    qwiicPower: true,
    qwiicMv: 3300,
    qwiicMa: 10,
    tempMdeg: 29843,
    failsafe: false,
    refused: "",
    i2cErrors: 0,
    ...over,
  };
}

test("Series keeps only its window and ignores non-finite values", () => {
  const s = new Series(1000);
  s.push(0, 1);
  s.push(500, 2);
  s.push(1200, 3); // drops t=0 (older than 1200 - 1000)
  s.push(1300, Number.NaN);
  assert.deepEqual(s.samples.map((p) => p.t), [500, 1200]);
  assert.equal(s.last, 3);
  s.clear();
  assert.equal(s.last, null);
});

test("windowStats: min/max and a time-weighted mean", () => {
  assert.equal(windowStats([]), null);
  assert.deepEqual(windowStats([{ t: 0, v: 5 }]), { min: 5, max: 5, avg: 5, n: 1 });
  // 1 for 900 ms, then 10 for 100 ms: weighted mean 1.9, not the plain mean 4.
  const st = windowStats([
    { t: 0, v: 1 },
    { t: 900, v: 10 },
    { t: 1000, v: 7 },
  ])!;
  assert.equal(st.min, 1);
  assert.equal(st.max, 10);
  assert.ok(Math.abs(st.avg - 1.9) < 1e-9);
});

test("power and unit formatting", () => {
  assert.ok(Math.abs(watts(12000, 500) - 6) < 1e-9);
  assert.equal(watts(12000, -5), 0);
  assert.equal(fmtV(11780), "11.78 V");
  assert.equal(fmtA(412.4), "412 mA");
  assert.equal(fmtA(1600), "1.60 A");
  assert.equal(limiterPct(256), 100);
  assert.equal(limiterPct(26), 10);
  assert.equal(norm([3, 4, 0]), 5);
});

test("input label: PD contract vs USB default", () => {
  assert.match(inputLabel(state()), /USB PD 20\.00 V · 3\.25 A \(65\.0 W\)/);
  assert.match(inputLabel(state({ pd: false, contractMv: 5000, contractMa: 900 })), /USB default, no PD/);
});

test("rail setpoint: fail-safe, switching, matched", () => {
  assert.equal(railSetpointLabel(state()), "12 V");
  assert.equal(railSetpointLabel(state({ ledSupplyDrivenMv: 5000 })), "12 V set, 5 V driven");
  assert.match(railSetpointLabel(state({ failsafe: true, ledSupplyMv: 5000, ledSupplyDrivenMv: 5000 })), /fail-safe/);
  assert.equal(railStateLabel(state({ railState: "fault", railFault: "no_settle" })), "fault (no settle)");
});

test("power sample values: rail, ports, and total including Qwiic", () => {
  const v = powerSampleValues(state());
  assert.ok(Math.abs(v.railV - 11.78) < 1e-9);
  assert.equal(v.port0Ma, 400);
  assert.equal(v.port1Ma, 0);
  assert.ok(Math.abs(v.railW - 5.89) < 1e-9);
  assert.ok(Math.abs(v.totalW - (5.89 + 0.033)) < 1e-9);
});
