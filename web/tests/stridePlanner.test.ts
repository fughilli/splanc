import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nearestRung,
  StridePlanner,
  STRIDE_RECHECK_DROP,
  STRIDE_SETTLE_MS,
  STRIDE_WINDOW_MIN_MS,
} from "../src/cv/stridePlanner";

/** Drive a planner against a scene whose decode rate depends on the stride:
 * each window, `rate(stride)` distinct ids/s are decoded. Returns the strides
 * it ran, in order, and the planner. */
function climb(start: number, rate: (s: number) => number, windows: number): { ran: number[]; p: StridePlanner } {
  const p = new StridePlanner(start);
  let t = 0;
  p.noteReconfigured(t, p.current);
  const ran = [p.current];
  for (let w = 0; w < windows; w++) {
    const begin = t + STRIDE_SETTLE_MS;
    const end = begin + STRIDE_WINDOW_MIN_MS;
    const n = Math.round((rate(p.current) * STRIDE_WINDOW_MIN_MS) / 1000);
    p.noteDecoded(Array.from({ length: n }, (_, i) => i), begin + 1);
    t = end;
    const want = p.plan(t, 0);
    if (want !== null) {
      p.noteReconfigured(t, want);
      ran.push(want);
    } else {
      // No change: the next window starts now (plan reset it), no settle gap.
      t -= STRIDE_SETTLE_MS;
    }
  }
  return { ran, p };
}

test("nearestRung snaps to the ladder", () => {
  assert.equal(nearestRung(4), 4);
  assert.equal(nearestRung(7), 8);
  assert.equal(nearestRung(30), 16);
  assert.equal(nearestRung(1), 4);
});

test("no score before a full window", () => {
  const p = new StridePlanner(4);
  p.noteReconfigured(0, 4);
  p.noteDecoded([1, 2, 3], STRIDE_SETTLE_MS + 10);
  assert.equal(p.plan(STRIDE_SETTLE_MS + STRIDE_WINDOW_MIN_MS - 1, 0), null);
  assert.equal(p.history.length, 0);
});

test("decodes during the settle after a reconfigure don't count", () => {
  const p = new StridePlanner(8);
  p.noteReconfigured(0, 8);
  p.noteDecoded([1, 2, 3, 4], STRIDE_SETTLE_MS - 1);
  p.noteDecoded([5], STRIDE_SETTLE_MS + 1);
  p.plan(STRIDE_SETTLE_MS + STRIDE_WINDOW_MIN_MS, 0);
  assert.equal(p.history[0]!.idsPerSec, 1 / (STRIDE_WINDOW_MIN_MS / 1000));
});

test("climbs from stride 4 to the peak and settles there (the bench's COIL shape)", () => {
  // hitl-rig-mac-2 COIL: 4 is poor, 8-12 good, 16 worse.
  const rate: Record<number, number> = { 4: 0.4, 6: 0.6, 8: 0.8, 10: 0.9, 12: 1.0, 16: 0.7 };
  const { ran, p } = climb(4, (s) => rate[s]!, 12);
  assert.deepEqual(ran.slice(0, 6), [4, 6, 8, 10, 12, 16]);
  assert.equal(ran[6], 12, "back to the best after 16 didn't pay");
  assert.equal(p.isSettled, true);
  assert.equal(p.current, 12);
});

test("a step that gains less than STRIDE_GAIN is not taken", () => {
  // 8 -> 10 is only +5%: stay at 8; then 6 is worse: settle on 8.
  const rate: Record<number, number> = { 4: 0.3, 6: 0.5, 8: 1.0, 10: 1.05, 12: 0.9, 16: 0.6 };
  const { ran, p } = climb(8, (s) => rate[s]!, 8);
  assert.deepEqual(ran.slice(0, 4), [8, 10, 6, 8]);
  assert.equal(p.isSettled, true);
  assert.equal(p.current, 8);
});

test("climbs down when the diffuser is sharp (small strides win)", () => {
  const rate: Record<number, number> = { 4: 1.4, 6: 1.2, 8: 1.0, 10: 0.8, 12: 0.7, 16: 0.5 };
  const { ran, p } = climb(8, (s) => rate[s]!, 8);
  assert.deepEqual(ran.slice(0, 4), [8, 10, 6, 4]);
  assert.equal(p.current, 4);
  assert.equal(p.isSettled, true);
});

test("settled, a large drop in the incumbent's score re-explores", () => {
  let scene: Record<number, number> = { 4: 0.4, 6: 0.6, 8: 1.0, 10: 0.7, 12: 0.6, 16: 0.5 };
  const p = new StridePlanner(8);
  let t = 0;
  p.noteReconfigured(t, 8);
  const step = (): number | null => {
    const n = Math.round((scene[p.current]! * STRIDE_WINDOW_MIN_MS) / 1000);
    p.noteDecoded(Array.from({ length: n }, (_, i) => i), t + STRIDE_SETTLE_MS + 1);
    t += STRIDE_SETTLE_MS + STRIDE_WINDOW_MIN_MS;
    const want = p.plan(t, 0);
    if (want !== null) p.noteReconfigured(t, want);
    else t -= STRIDE_SETTLE_MS;
    return want;
  };
  for (let i = 0; i < 6 && !p.isSettled; i++) step();
  assert.equal(p.isSettled, true);
  assert.equal(p.current, 8);
  // The phone moved closer: 8 now blends, and big strides win.
  scene = { 4: 0.1, 6: 0.2, 8: (STRIDE_RECHECK_DROP - 0.2) * 1.0, 10: 0.6, 12: 0.9, 16: 1.0 };
  const want = step();
  assert.equal(p.isSettled, false);
  assert.equal(want, 10, "re-explores upward from the incumbent");
});
