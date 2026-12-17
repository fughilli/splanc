/**
 * D-815, part 2: the first seconds of a rolling-stride capture.
 *
 * On hitl-rig-mac-2 (moto-qr, COIL) a rolling capture's first records came
 * only at ~20 s, and its first 10 LEDs at ~50-90 s, against ~25 s for phased.
 * Two causes:
 *
 *  1. Start rate. The pre-capture probe ran under default auto exposure,
 *     ~68 ms frames, so the code started at 205 ms bits (3 frames/bit). Once
 *     the diffuse AE bias applied, the camera ran ~36 ms frames, but 205 ms is
 *     under planReconfigure's 2x shorten threshold (2 x 110 ms). The code
 *     stayed at ~6 frames/bit until the yield-driven ladder moved, which needs
 *     decodes first.
 *  2. Restart cost. Every configure (each settle brightness step, rate step
 *     and stride change) rebuilds the pipeline. The new decoder re-aligned and
 *     re-collected phase votes (kMinVotes FEC-valid decodes) before it would
 *     emit, and each track then needed its confirmation cycles. At 205 ms
 *     bits that is ~5 cycles, ~10 s.
 *
 * The fix: planStartRate closes the start-rate gap on the settle restart
 * (cv/exposure.ts), and the decoder a configure builds starts locked on the
 * latency the old one measured (StaggerDecoder.seedLatency).
 *
 * This runs the production pipeline in the link simulator from the start of
 * the rolling schedule (startAtEpoch), with the restart sequence the capture
 * page produced on the bench, before and after.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { planReconfigure, planStartRate, recommendConfig } from "../src/cv/exposure";
import type { CvPipeline } from "../src/cv/pipeline";
import { type LinkPolicy, runLinkSim, standardScenarios } from "./linkSim";

const PROBE_FRAME_MS = 68; // moto-qr under default AE (the probe)
const CAPTURE_FRAME_MS = 34.6; // the same camera once the diffuse bias applies
const SETTLE_MS = 8000; // the settle brightness step (DIFFUSE_SETTLE_MS)

const carry = (from: CvPipeline, to: CvPipeline): void => {
  const l = from.decoder.latencyMs;
  if (l !== null && l !== undefined) to.decoder.seedLatency?.(l);
};

function run(restarts: NonNullable<LinkPolicy["restarts"]>, startBit: number, withCarry: boolean, mode: "rolling" | "phased" = "rolling") {
  const sc = { ...standardScenarios(250).find((s) => s.name === "hold-lit")!, durationMs: 60_000, latencyMs: 140, seed: 3, shakeDeg: 0.5 };
  const res = runLinkSim(sc, {
    name: "x",
    symbols: 4,
    bitPeriodMs: startBit,
    exposure: 6,
    sync: "stagger_pilot",
    stride: { mode, spacing: 8, anchorDensity: 3, dwellCycles: 4, startAtEpoch: true },
    restarts: mode === "rolling" ? restarts : [],
    ...(withCarry ? { carry } : {}),
  });
  const seen = res.telemetry.firstSeen;
  return {
    t1: seen[0]?.[1] ?? Infinity,
    t10: seen[9]?.[1] ?? Infinity,
    n60: seen.length,
    wrong: res.telemetry.ids.truth?.wrong ?? 0,
    records: res.records,
  };
}

test("planStartRate: the probe's slow-camera rate is closed at the start, a matched one is left alone", () => {
  const start = recommendConfig({ frameIntervalMs: PROBE_FRAME_MS, meanLuma: 0.3, clipFrac: 0 }).bitPeriodMs;
  assert.equal(start, 205);
  // The rate planner's own rule leaves it: 205 < 2 x 110.
  assert.equal(planReconfigure(start, CAPTURE_FRAME_MS), null);
  assert.equal(planStartRate(start, CAPTURE_FRAME_MS), 105);
  assert.equal(planStartRate(105, CAPTURE_FRAME_MS), null);
  assert.equal(planStartRate(start, PROBE_FRAME_MS), null);
  // Jitter of a few ms never triggers it.
  assert.equal(planStartRate(110, 32), null);
});

test("rolling start: start-rate correction + latency carry reach 10 LEDs much sooner, with no wrong ids", () => {
  const start = recommendConfig({ frameIntervalMs: PROBE_FRAME_MS, meanLuma: 0.3, clipFrac: 0 }).bitPeriodMs;
  const fast = planStartRate(start, CAPTURE_FRAME_MS)!;
  // Bench sequence before (moto-qr trace): settle brightness step, then the
  // ladder's first rate step once the slow code yields, brightness, stride.
  const before = run(
    [{ atMs: SETTLE_MS }, { atMs: 28_000, bitPeriodMs: 90 }, { atMs: 38_000, bitPeriodMs: 90 }, { atMs: 43_000, spacing: 12 }, { atMs: 48_000, bitPeriodMs: 75 }],
    start,
    false,
  );
  // After: the start rate rides the settle step; the ladder then climbs from
  // the matched rate (dwell RATE_MIN_DWELL_MS), each restart carrying the latency.
  const afterSched = [{ atMs: SETTLE_MS, bitPeriodMs: fast }, { atMs: 18_000, bitPeriodMs: 90 }, { atMs: 28_000, bitPeriodMs: 70 }, { atMs: 43_000, spacing: 12 }];
  const rateOnly = run(afterSched, start, false);
  const after = run(afterSched, start, true);
  const phased = run([], start, false, "phased");
  console.log(
    `t10: before ${(before.t10 / 1000).toFixed(1)} s, start rate ${(rateOnly.t10 / 1000).toFixed(1)} s, ` +
      `+ carry ${(after.t10 / 1000).toFixed(1)} s (sim phased ${(phased.t10 / 1000).toFixed(1)} s); ` +
      `LEDs at 60 s ${before.n60} -> ${after.n60}; wrong ${after.wrong}/${after.records}`,
  );
  assert.ok(before.t10 >= 18_000, `before: 10 LEDs at ${before.t10} ms`);
  assert.ok(rateOnly.t10 <= 0.8 * before.t10, `start rate: ${rateOnly.t10} vs ${before.t10} ms`);
  assert.ok(after.t10 <= rateOnly.t10, `carry: ${after.t10} vs ${rateOnly.t10} ms`);
  assert.ok(after.n60 > before.n60, `LEDs at 60 s: ${after.n60} vs ${before.n60}`);
  assert.ok(after.wrong <= Math.max(2, 0.01 * after.records), `wrong ids ${after.wrong}/${after.records}`);
});

test("latency carry: after a mid-capture configure the new decoder emits sooner, and a wrong seed is voted out", () => {
  const sched = [{ atMs: 30_000, bitPeriodMs: 90 }];
  const sc = { ...standardScenarios(250).find((s) => s.name === "hold-lit")!, durationMs: 45_000, latencyMs: 140, seed: 3 };
  const pol = (c?: LinkPolicy["carry"]): LinkPolicy => ({
    name: "x",
    symbols: 4,
    bitPeriodMs: 105,
    exposure: 6,
    sync: "stagger_pilot",
    stride: { mode: "rolling", spacing: 8, anchorDensity: 3, dwellCycles: 4, startAtEpoch: true },
    restarts: sched,
    ...(c ? { carry: c } : {}),
  });
  // Seconds from the configure taking effect (30 s + the sim's 150 ms configure
  // latency) to the first record the new decoder emits.
  const firstAfter = (r: ReturnType<typeof runLinkSim>): number => {
    const t = r.emitAtMs.find((x) => x >= 30_150);
    return t === undefined ? Infinity : Math.round((t - 30_150) / 100) / 10;
  };
  const fresh = runLinkSim(sc, pol());
  const carried = runLinkSim(sc, pol(carry));
  // A seed 2.5 frames off (the camera's latency really changed) costs at most
  // a few seconds and never a wrong id.
  const wrongSeed = runLinkSim(
    sc,
    pol((from, to) => {
      const l = from.decoder.latencyMs;
      if (l !== null && l !== undefined) to.decoder.seedLatency?.(l + 225);
    }),
  );
  console.log(`first records after the 30 s configure: fresh ${firstAfter(fresh)} s, carried ${firstAfter(carried)} s, wrong seed ${firstAfter(wrongSeed)} s`);
  assert.ok(firstAfter(carried) < firstAfter(fresh), `carried ${firstAfter(carried)} vs fresh ${firstAfter(fresh)}`);
  assert.ok(firstAfter(wrongSeed) <= firstAfter(fresh) + 3, `wrong seed ${firstAfter(wrongSeed)} vs fresh ${firstAfter(fresh)}`);
  for (const r of [carried, wrongSeed]) {
    const w = r.telemetry.ids.truth?.wrong ?? 0;
    assert.ok(w <= Math.max(2, 0.01 * r.records), `wrong ids ${w}/${r.records}`);
  }
});
