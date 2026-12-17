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
import {
  BitRatePlanner,
  bitPeriodFor,
  FRAMES_PER_BIT_LADDER,
  planReconfigure,
  planStartRate,
  recommendConfig,
  ROLLING_START_RUNG,
} from "../src/cv/exposure";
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

test("rolling start: measured start rate, one rung up, ladder held a rolling period, latency carry", () => {
  const start = recommendConfig({ frameIntervalMs: PROBE_FRAME_MS, meanLuma: 0.3, clipFrac: 0 }).bitPeriodMs;
  // Bench sequence before (moto-qr trace): settle brightness step, then the
  // ladder's first rate step once the slow code yields, brightness, stride.
  const before = run(
    [{ atMs: SETTLE_MS }, { atMs: 28_000, bitPeriodMs: 90 }, { atMs: 38_000, bitPeriodMs: 90 }, { atMs: 43_000, spacing: 12 }, { atMs: 48_000, bitPeriodMs: 75 }],
    start,
    false,
  );
  // Intermediate: the start rate rides the settle step and the ladder then
  // climbs every RATE_MIN_DWELL_MS (what the first fix did on the bench).
  const fast = planStartRate(start, CAPTURE_FRAME_MS)!;
  const ladderSched = [{ atMs: SETTLE_MS, bitPeriodMs: fast }, { atMs: 18_000, bitPeriodMs: 90 }, { atMs: 28_000, bitPeriodMs: 70 }, { atMs: 43_000, spacing: 12 }];
  const ladder = run(ladderSched, start, true);
  // After: the rate is measured at the diffuse bias and a rolling capture
  // starts one rung up, so only the settle step restarts early; the climb to the
  // top rung waits a rolling period (S x D x C frames) after it.
  const startAfter = bitPeriodFor(CAPTURE_FRAME_MS, FRAMES_PER_BIT_LADDER[ROLLING_START_RUNG]);
  assert.equal(startAfter, 90);
  const period = 8 * 4 * 10 * startAfter;
  const after = run([{ atMs: SETTLE_MS }, { atMs: SETTLE_MS + period + 2000, bitPeriodMs: 70 }, { atMs: 55_000, spacing: 12 }], startAfter, true);
  const phased = run([], start, true, "phased");
  const s = (x: number): string => (x / 1000).toFixed(1);
  console.log(
    `t10: before ${s(before.t10)} s, quick ladder ${s(ladder.t10)} s, after ${s(after.t10)} s (sim phased ${s(phased.t10)} s); ` +
      `LEDs at 60 s ${before.n60} / ${ladder.n60} / ${after.n60}; wrong ${after.wrong}/${after.records}`,
  );
  assert.ok(before.t10 >= 18_000, `before: 10 LEDs at ${before.t10} ms`);
  assert.ok(after.t10 <= 0.6 * before.t10, `after: ${after.t10} vs ${before.t10} ms`);
  assert.ok(after.t10 <= ladder.t10, `after ${after.t10} vs quick ladder ${ladder.t10} ms`);
  assert.ok(after.n60 > before.n60, `LEDs at 60 s: ${after.n60} vs ${before.n60}`);
  assert.ok(after.wrong <= Math.max(2, 0.01 * after.records), `wrong ids ${after.wrong}/${after.records}`);
});

test("BitRatePlanner: a rolling capture starts one rung up and holds its climb for the given dwell", () => {
  const p = new BitRatePlanner(FRAMES_PER_BIT_LADDER, ROLLING_START_RUNG);
  assert.equal(p.framesPerBit, 2.5);
  const good = { attempts: 100, frac: 0.9 };
  p.noteReconfigured(0);
  assert.equal(p.plan(good, 10_000, 28_800), 2.5);
  assert.equal(p.plan(good, 29_000, 28_800), 2);
  // A poor yield still steps down at once.
  assert.equal(p.plan({ attempts: 30, frac: 0.1 }, 29_500, 28_800), 2.5);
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
