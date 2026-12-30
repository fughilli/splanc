/**
 * D-815: at the start of a rolling-stride diffuse capture, held brightness steps
 * must not keep restarting the decoder.
 *
 * Seen on hitl-rig-mac-2 (moto-qr aimed at the COIL, 250 LEDs, stride 8). The
 * cores clip with the AE bias already at its floor, so the diffuse servo wants
 * LED brightness down on every tick. A rolling stride has no phase boundaries,
 * so those steps went through the "held alone" path. Its guard measured from
 * the last PHASE step, which a rolling capture never takes, so after the first
 * 24.6 s a brightness step (= a decoder restart) went out every
 * HELD_ALONE_TICKS (~10 s). At the 205 ms start rate a rolling decoder needs a
 * little over 10 s to emit its first record, so nothing decoded for ~60 s, and
 * the yield-driven rate planner stayed at 205 ms until ~85 s. Phased captures
 * decoded their first 10 LEDs in ~25 s on the same bench.
 *
 * The test runs the capture loop's restart scheduling tick by tick: the REAL
 * DiffuseServo, the REAL held-brightness gate, a rate planner that leaves the
 * start rate once records arrive, and a decoder model calibrated on the bench
 * runs (first record after ~6 uninterrupted code cycles). It runs the loop
 * twice: once with the old guard (measured from the capture start, which is
 * what "last phase step" meant for rolling) and once with the fix (measured
 * from the last restart, and held steps ride the rate change).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AE_BIAS_MIN,
  AE_BIAS_STEP,
  DiffuseServo,
  heldAloneGapMs,
  heldBrightnessAlone,
  LED_BRIGHTNESS_MIN,
  type SpotSignals,
} from "../src/cv/exposure";

const TICK_MS = 2000;
const CYCLE_FRAMES = 10;
/** Uninterrupted code cycles a rolling decoder needs before its first record
 * (hitl-rig-mac-2 probes: records first appear at decoder cycles 6-7). */
const LEAD_CYCLES = 6;
/** Locked decoding the rate planner needs before it steps the rate up
 * (RATE_MIN_DWELL_MS of yield on one code). */
const RATE_LOCK_MS = 8000;
/** Distinct LEDs a locked rolling decoder adds per second, at the 205 ms start
 * rate and at 90 ms or faster (bench: ~0.4 and ~1 LED/s on moto-qr). */
const IDS_PER_S_SLOW = 0.4;
const IDS_PER_S_FAST = 1;
/** Bench signals: cores clip in one channel on several blobs, SNR is ample. */
const CLIPPED: SpotSignals = { snr: 20, coreClip: 0.3, clipChannel: 2, clippedBlobs: 5, blobs: 24 };

interface Run {
  /** When the capture has 10 distinct LEDs (null: not within the run). */
  t10Ms: number | null;
  restarts: number[];
  finalBrightness: number;
}

function runLoop(fixed: boolean, durationMs = 150_000): Run {
  const servo = new DiffuseServo();
  let brightness = 1;
  let bitMs = 205;
  let lastRestart = 0;
  let ids = 0;
  let t10Ms: number | null = null;
  const restarts: number[] = [];
  const restart = (t: number, opts: { brightness?: number; bitMs?: number }): void => {
    if (opts.brightness !== undefined) brightness = opts.brightness;
    if (opts.bitMs !== undefined) bitMs = opts.bitMs;
    lastRestart = t;
    restarts.push(t);
  };
  // Exposure already at its floor: only brightness can answer the clipping.
  const lever = { value: AE_BIAS_MIN, lo: AE_BIAS_MIN, hi: -1, step: AE_BIAS_STEP };
  for (let t = TICK_MS; t <= durationMs; t += TICK_MS) {
    // Decoder: locked once it has run LEAD_CYCLES cycles on one code.
    const lockedSince = lastRestart + LEAD_CYCLES * CYCLE_FRAMES * bitMs;
    if (t > lockedSince) {
      ids += (Math.min(TICK_MS, t - lockedSince) / 1000) * (bitMs > 100 ? IDS_PER_S_SLOW : IDS_PER_S_FAST);
      if (ids >= 10) t10Ms ??= t;
    }
    const st = servo.tick(t, brightness, lever, CLIPPED);
    if (st.brightness !== undefined) {
      restart(t, { brightness: st.brightness }); // settle stage: applies now
      continue;
    }
    // Rate planner: once the current code has yielded long enough, step up.
    if (t - lockedSince >= RATE_LOCK_MS && bitMs > 70) {
      const ride = fixed ? servo.atPhaseBoundary() : null;
      restart(t, { bitMs: bitMs > 100 ? 90 : 70, ...(ride !== null ? { brightness: ride } : {}) });
      continue;
    }
    // Held brightness, applied alone. Before the fix a rolling capture measured
    // from its start (lastPhaseAt never moved); after, from the last restart.
    // The fix also holds a lone step to one rolling period (stride 8, dwell 4).
    const code = { cycleFrames: CYCLE_FRAMES, bitPeriodMs: bitMs };
    const held = fixed
      ? heldBrightnessAlone(servo, t, lastRestart, code, 8 * 4 * CYCLE_FRAMES * bitMs)
      : heldBrightnessAlone(servo, t, 0, code);
    if (held !== null) restart(t, { brightness: held });
  }
  return { t10Ms, restarts, finalBrightness: brightness };
}

test("rolling start, old guard: brightness restarts every ~10 s hold 10 LEDs off for over a minute", () => {
  const r = runLoop(false);
  assert.ok(r.t10Ms === null || r.t10Ms > 60_000, `10 LEDs at ${r.t10Ms} ms (restarts ${r.restarts.join(",")})`);
  const gaps = r.restarts.slice(1).map((t, i) => t - r.restarts[i]!);
  assert.ok(gaps.some((g) => g <= 10_000), `restart gaps ${gaps.join(",")}`);
});

test("rolling start, fixed: 10 LEDs within ~phased's time, and brightness still comes down", () => {
  const r = runLoop(true);
  console.log(`fixed: 10 LEDs at ${r.t10Ms} ms; restarts ${r.restarts.join(",")}; old: ${runLoop(false).t10Ms} ms`);
  assert.ok(r.t10Ms !== null && r.t10Ms <= 45_000, `10 LEDs at ${r.t10Ms} ms (restarts ${r.restarts.join(",")})`);
  assert.ok(r.finalBrightness <= 0.13 + 1e-9, `brightness ${r.finalBrightness}`);
  assert.ok(r.finalBrightness >= LED_BRIGHTNESS_MIN);
});

test("heldBrightnessAlone measures from the last restart, not the capture start", () => {
  const servo = new DiffuseServo();
  const lever = { value: AE_BIAS_MIN, lo: AE_BIAS_MIN, hi: -1, step: AE_BIAS_STEP };
  // Past the settle stage, with a held proposal wanted for many ticks.
  for (let t = 0; t <= 30_000; t += TICK_MS) servo.tick(t, 0.36, lever, CLIPPED);
  const code = { cycleFrames: CYCLE_FRAMES, bitPeriodMs: 205 };
  const gap = heldAloneGapMs(CYCLE_FRAMES, 205);
  assert.equal(gap, 24_600);
  assert.equal(heldBrightnessAlone(servo, 30_000, 30_000 - gap + 1000, code), null);
  const b = heldBrightnessAlone(servo, 30_000, 30_000 - gap - 1000, code);
  assert.ok(b !== null && b < 0.36);
});

test("heldBrightnessAlone: under a rolling stride a lone step waits a whole rolling period", () => {
  const servo = new DiffuseServo();
  const lever = { value: AE_BIAS_MIN, lo: AE_BIAS_MIN, hi: -1, step: AE_BIAS_STEP };
  for (let t = 0; t <= 60_000; t += TICK_MS) servo.tick(t, 0.36, lever, CLIPPED);
  const code = { cycleFrames: CYCLE_FRAMES, bitPeriodMs: 70 };
  const period = 8 * 4 * CYCLE_FRAMES * 70; // 22.4 s, past the 9 s phased gap
  assert.equal(heldBrightnessAlone(servo, 60_000, 60_000 - 15_000, code, period), null);
  assert.ok(heldBrightnessAlone(servo, 60_000, 60_000 - 23_000, code, period) !== null);
});
