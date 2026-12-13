import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nearestRung,
  StridePlanner,
  STRIDE_RECHECK_DROP,
  STRIDE_SETTLE_MS,
  STRIDE_STALL_NEW,
  STRIDE_WINDOW_MIN_MS,
} from "../src/cv/stridePlanner";

/** Drive a planner against a scene whose decode rate depends on the stride:
 * each window, `rate(stride)` distinct ids/s are decoded. Returns the strides
 * it ran, in order, and the planner. */
function climb(start: number, rate: (s: number) => number, windows: number): { ran: number[]; p: StridePlanner } {
  // Rotation off: these windows re-decode the same ids, so a rotating planner
  // would (rightly) move on once settled. Rotation has its own tests below.
  const p = new StridePlanner(start, undefined, false);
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
  assert.equal(nearestRung(10), 12);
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
  const rate: Record<number, number> = { 4: 0.4, 6: 0.6, 8: 0.8, 12: 1.0, 16: 0.7 };
  const { ran, p } = climb(4, (s) => rate[s]!, 12);
  assert.deepEqual(ran.slice(0, 5), [4, 6, 8, 12, 16]);
  assert.equal(ran[5], 12, "back to the best after 16 didn't pay");
  assert.equal(p.isSettled, true);
  assert.equal(p.current, 12);
});

test("a step that gains less than STRIDE_GAIN is not taken", () => {
  // 8 -> 12 is only +5%: stay at 8; then 6 is worse: settle on 8.
  const rate: Record<number, number> = { 4: 0.3, 6: 0.5, 8: 1.0, 12: 1.05, 16: 0.6 };
  const { ran, p } = climb(8, (s) => rate[s]!, 8);
  assert.deepEqual(ran.slice(0, 4), [8, 12, 6, 8]);
  assert.equal(p.isSettled, true);
  assert.equal(p.current, 8);
});

test("climbs down when the diffuser is sharp (small strides win)", () => {
  const rate: Record<number, number> = { 4: 1.4, 6: 1.2, 8: 1.0, 12: 0.7, 16: 0.5 };
  const { ran, p } = climb(8, (s) => rate[s]!, 8);
  assert.deepEqual(ran.slice(0, 4), [8, 12, 6, 4]);
  assert.equal(p.current, 4);
  assert.equal(p.isSettled, true);
});

test("settled, a large drop in the incumbent's score re-explores", () => {
  let scene: Record<number, number> = { 4: 0.4, 6: 0.6, 8: 1.0, 12: 0.7, 16: 0.5 };
  const p = new StridePlanner(8, undefined, false);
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
  scene = { 4: 0.1, 6: 0.2, 8: (STRIDE_RECHECK_DROP - 0.2) * 1.0, 12: 0.9, 16: 1.0 };
  const want = step();
  assert.equal(p.isSettled, false);
  assert.equal(want, 12, "re-explores upward from the incumbent");
});

/** One window at the planner's current stride, decoding `ids`; returns plan(). */
function window(p: StridePlanner, t: { now: number }, ids: number[]): number | null {
  p.noteDecoded(ids, t.now + STRIDE_SETTLE_MS + 1);
  t.now += STRIDE_SETTLE_MS + STRIDE_WINDOW_MIN_MS;
  const want = p.plan(t.now, 0);
  if (want !== null) p.noteReconfigured(t.now, want);
  else t.now -= STRIDE_SETTLE_MS;
  return want;
}

const range = (a: number, n: number): number[] => Array.from({ length: n }, (_, i) => a + i);

test("settled, a stride that stops finding new ids hands over to the next one (coverage)", () => {
  const p = new StridePlanner(8);
  const t = { now: 0 };
  p.noteReconfigured(0, 8);
  // Climb: 8 best (30 ids), 12 and 6 worse (they also find a few ids 8 can't).
  assert.equal(window(p, t, range(0, 30)), 12);
  assert.equal(window(p, t, [...range(0, 20), 100, 101, 102]), 6);
  assert.equal(window(p, t, [...range(0, 20), 200, 201, 202]), 8);
  assert.equal(p.isSettled, true);
  // Back on 8: still new ids this window? (no: the same 30) -> rotate on, to
  // the first rung no window has measured yet (the climb skipped 16).
  assert.equal(window(p, t, range(0, 30)), 16);
  assert.equal(p.isRotating, true);
  // 16 finds new ids (300..309): stay.
  assert.equal(window(p, t, [...range(0, 20), ...range(300, 10)]), null);
  // Then nothing new: the other never-measured rung, round the ladder's end.
  assert.equal(window(p, t, range(0, 20)), 4);
  // Every rung measured: plain round-robin.
  assert.equal(window(p, t, range(0, 10)), 6);
  assert.equal(p.history[p.history.length - 1]!.fresh, 0);
});

test("a window with STRIDE_STALL_NEW or more new ids is not a stall", () => {
  const p = new StridePlanner(8);
  const t = { now: 0 };
  p.noteReconfigured(0, 8);
  window(p, t, range(0, 30)); // -> 12
  window(p, t, range(0, 10)); // 12 worse -> 6
  window(p, t, range(0, 10)); // 6 worse -> settle on 8
  assert.equal(p.isSettled, true);
  assert.equal(window(p, t, [...range(0, 30), ...range(500, STRIDE_STALL_NEW)]), null, "still growing: stay");
  assert.equal(p.isRotating, false);
});

test("rotation off: settled stays settled", () => {
  const p = new StridePlanner(8, undefined, false);
  const t = { now: 0 };
  p.noteReconfigured(0, 8);
  window(p, t, range(0, 30));
  window(p, t, range(0, 10));
  window(p, t, range(0, 10));
  assert.equal(window(p, t, range(0, 30)), null);
  assert.equal(p.isRotating, false);
  assert.equal(p.current, 8);
});

test("a same-stride decoder restart (LED brightness) pauses the window instead of restarting it", () => {
  const p = new StridePlanner(8, undefined, false);
  p.noteReconfigured(0, 8);
  const t0 = STRIDE_SETTLE_MS;
  // Brightness restarts every 4 s: noteReconfigured would never let a 10 s window finish.
  let t = t0;
  let want: number | null = null;
  for (let i = 0; i < 6 && p.history.length === 0; i++) {
    p.noteDecoded([i * 2, i * 2 + 1], t + 100);
    p.noteRestart(t + 1000);
    p.noteDecoded([99], t + 1500); // inside the restart's settle: not counted
    t += 4000;
    want = p.plan(t, 0);
  }
  assert.equal(p.history.length, 1, "a window completed despite the restarts");
  // Only the pairs counted: id 99 always landed inside a restart's settle.
  assert.equal(p.history[0]!.fresh % 2, 0);
  assert.equal(want, 12, "and the climb goes on from it");
});
