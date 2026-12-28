/** Board telemetry (ui/screens/boardTelemetryModel.ts): the rolling series, its
 * window statistics, and the power panels' labels. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoardPowerStateMessage } from "../src/net/proto";
import {
  Series,
  compassLabel,
  fmtA,
  headingDeg,
  poseSegments,
  sampleAt,
  accelSegments,
  worldAccel,
  G,
  rotate,
  tiltDeg,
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

// -- Pose ---------------------------------------------------------------------

const yawQ = (deg: number): number[] => {
  const h = (deg * Math.PI) / 360;
  return [Math.cos(h), 0, 0, Math.sin(h)];
};

test("rotate: a quarter turn about z takes x to y", () => {
  const v = rotate(yawQ(90), [1, 0, 0]);
  assert.ok(Math.abs(v[0]) < 1e-9 && Math.abs(v[1] - 1) < 1e-9 && Math.abs(v[2]) < 1e-9, String(v));
});

test("heading: clockwise from north, 0..360", () => {
  assert.equal(headingDeg([1, 0, 0, 0]), 0);
  // Yaw +90 (counter-clockwise, toward world +y = west) is a 270° compass heading.
  assert.ok(Math.abs(headingDeg(yawQ(90)) - 270) < 1e-6);
  assert.ok(Math.abs(headingDeg(yawQ(-30)) - 30) < 1e-6);
  assert.equal(headingDeg([]), 0);
});

test("tilt: level is 0, on its edge is 90", () => {
  assert.ok(tiltDeg([1, 0, 0, 0]) < 1e-6);
  const h = Math.PI / 4;
  assert.ok(Math.abs(tiltDeg([Math.cos(h), Math.sin(h), 0, 0]) - 90) < 1e-6);
});

test("pose segments: 12 box edges and 3 axes, inside the canvas", () => {
  const segs = poseSegments(yawQ(20), 200);
  assert.equal(segs.length, 15);
  assert.equal(segs.filter((s) => s.kind === "top").length, 4);
  for (const s of segs) for (const p of [s.a, s.b]) assert.ok(Math.abs(p[0]) < 100 && Math.abs(p[1]) < 100, String(p));
  // The z axis points up on screen (negative y) for a level board.
  const z = segs.find((s) => s.kind === "z")!;
  assert.ok(z.b[1] < z.a[1]);
});

test("compass label follows the magnetometer state", () => {
  const q = yawQ(-45);
  assert.match(compassLabel({ quat: q }).text, /no magnetometer/);
  const cal = compassLabel({ quat: q, magState: 1, magExcitation: 0.075 });
  assert.equal(cal.text, "calibrating: turn the board about two axes (50%)");
  assert.equal(compassLabel({ quat: q, magState: 2 }).text, "45° from magnetic north");
  assert.match(compassLabel({ quat: q, magState: 3 }).text, /rejected/);
});

test("acceleration arrows: up at rest, a motion arrow only when moving, inside the canvas", () => {
  const q = [1, 0, 0, 0];
  // At rest, level: the accelerometer reads +1 g up; no motion part.
  const rest = accelSegments(q, [0, 0, G], 200);
  assert.ok(rest.every((s) => s.kind === "accel"));
  const shaft = rest[0]!;
  assert.ok(shaft.b[1] < shaft.a[1], "points up on screen");
  assert.ok(Math.abs(worldAccel(q, [0, 0, G]).lin[2]) < 1e-9);
  // Pushed along +x at 2 m/s²: a motion arrow appears.
  const moving = accelSegments(q, [2, 0, G], 200);
  assert.ok(moving.some((s) => s.kind === "lin"));
  // A violent shake is clamped inside the canvas.
  for (const s of accelSegments(q, [80, 60, 50], 200)) for (const p of [s.a, s.b]) assert.ok(Math.hypot(p[0], p[1]) <= 0.47 * 200, String(p));
  // Rotated 90° about x (board on its edge): body +y reads gravity, the world arrow still points up.
  const h = Math.PI / 4;
  const w = worldAccel([Math.cos(h), Math.sin(h), 0, 0], [0, G, 0]).a;
  assert.ok(Math.abs(w[2] - G) < 1e-6 && Math.abs(w[1]) < 1e-6, String(w));
  assert.deepEqual(accelSegments(q, [], 200), []);
});

test("sampleAt: the nearest sample in time, none beyond the gap", () => {
  const s = [10, 20, 30, 40].map((t) => ({ t, v: t / 10 }));
  assert.equal(sampleAt(s, 24)?.v, 2);
  assert.equal(sampleAt(s, 26)?.v, 3);
  assert.equal(sampleAt(s, 0)?.v, 1);
  assert.equal(sampleAt(s, 99)?.v, 4);
  assert.equal(sampleAt(s, 99, 5), null);
  assert.equal(sampleAt([], 1), null);
});
