/**
 * Stride negotiation for diffuse (strided) capture: hill-climb the LED stride `S`
 * on what mapping actually wants, distinct LEDs decoded per second.
 *
 * The stride trades two things the capture can't see directly: a small `S` lights
 * more LEDs per frame (each is revisited sooner) but their diffused spots blend
 * into each other; a large `S` keeps spots apart but each LED's turn comes round
 * less often. Where the balance sits depends on the fixture's diffuser, the
 * camera's distance and the light, so it's measured, not assumed: on the
 * hitl-rig-mac-2 COIL (250 LEDs behind a braided sleeve) stride 4 found 28-39
 * LEDs in 90 s and stride 8-12 found 59-71, while bit rate and alphabet barely
 * mattered.
 *
 * The score is the number of DISTINCT LED ids decoded in a window, per second.
 * Re-decodes count, so the score doesn't fall as the map fills up (unlike "new
 * ids per second"), and it rewards exactly what a stride changes: how many LEDs
 * the camera can read per unit time. A window spans at least
 * STRIDE_WINDOW_PERIODS rolling periods (every LED lit at least once), and
 * starts STRIDE_SETTLE_MS after a reconfigure (the decoder restarts).
 *
 * Climb: measure the current stride; try the next rung up; keep going up while
 * each step beats the incumbent by STRIDE_GAIN, else try down from the
 * incumbent; settle on the best. Settled, it keeps scoring the incumbent and
 * re-explores if the score drops below STRIDE_RECHECK_DROP of what it was (the
 * phone moved, the light changed). Pure: the capture loop feeds it decodes and
 * asks it once per servo tick.
 */

export const STRIDE_LADDER: readonly number[] = [4, 6, 8, 12, 16];
/** Where capture starts when the device has no saved stride and the planner is on:
 * the bench's best measured region (8-12), one rung from either side. */
export const STRIDE_PLAN_START = 8;
/** A window lasts at least this long, and at least STRIDE_WINDOW_PERIODS rolling
 * periods (every LED lit once per period; ~2.8 s x stride at the usual 0.7 s cycle,
 * so one period keeps a full climb to ~2 minutes). */
export const STRIDE_WINDOW_MIN_MS = 10_000;
export const STRIDE_WINDOW_PERIODS = 1;
/** Decodes this soon after a reconfigure don't count (the decoder restarts). */
export const STRIDE_SETTLE_MS = 2_000;
/** A move is kept only when it scores this much better than the incumbent. */
export const STRIDE_GAIN = 1.1;
/** Settled: re-explore when the incumbent scores below this fraction of its best. */
export const STRIDE_RECHECK_DROP = 0.6;
/** Settled, a window that adds fewer than this many never-seen ids means the
 * current stride has decoded most of what it can: move on round the ladder
 * (coverage). Each stride groups the LEDs differently, so ids one stride can't
 * separate, another can: on the hitl-rig-mac-2 COIL (iPhone 15, 240 s) rotation
 * found 110 and 136 LEDs against 103 and 99 without (one window at stride 16 added
 * 34). At 2 a stride trickling 1-4 new ids a window held the rotation for minutes. */
export const STRIDE_STALL_NEW = 5;

/** The rung nearest `s` (ties go to the larger stride). */
export function nearestRung(s: number, ladder: readonly number[] = STRIDE_LADDER): number {
  let best = ladder[0]!;
  for (const r of ladder) if (Math.abs(r - s) <= Math.abs(best - s)) best = r;
  return best;
}

export interface StrideWindow {
  stride: number;
  idsPerSec: number;
  /** Ids decoded for the first time in this window. */
  fresh: number;
}

export class StridePlanner {
  private stride: number;
  private incumbent: number;
  private readonly scores = new Map<number, number>();
  private readonly tried = new Set<number>();
  private dir: 1 | -1 = 1;
  private settled = false;
  private windowStart: number | null = null;
  private readonly seen = new Set<number>();
  private readonly everSeen = new Set<number>();
  private rotating = false;
  private deadUntil = 0;
  private deadMs = 0;
  /** Every completed window, oldest first (telemetry). */
  readonly history: StrideWindow[] = [];

  constructor(
    start: number,
    private readonly ladder: readonly number[] = STRIDE_LADDER,
    /** Settled: rotate strides once the current one stops finding new ids. */
    private readonly rotate = true,
  ) {
    this.stride = nearestRung(start, ladder);
    this.incumbent = this.stride;
  }

  /** The stride the planner believes is running. */
  get current(): number {
    return this.stride;
  }

  get isSettled(): boolean {
    return this.settled;
  }

  /** Settled and stepping round the ladder for coverage. */
  get isRotating(): boolean {
    return this.rotating;
  }

  /** The code was reconfigured (by this planner or anything else): restart the
   * window. `stride` is what now runs (it may differ from what was asked). */
  noteReconfigured(tMs: number, stride: number): void {
    this.stride = stride;
    this.windowStart = tMs + STRIDE_SETTLE_MS;
    this.deadMs = 0;
    this.seen.clear();
  }

  /** The decoder restarted with the SAME stride (an LED-brightness change, say):
   * keep the window, but don't count the settle time after it. */
  noteRestart(tMs: number): void {
    if (this.windowStart === null) return;
    const from = Math.max(tMs, this.deadUntil, this.windowStart);
    const until = tMs + STRIDE_SETTLE_MS;
    if (until > from) this.deadMs += until - from;
    this.deadUntil = Math.max(this.deadUntil, until);
  }

  /** LED ids decoded at `tMs`. */
  noteDecoded(ids: Iterable<number>, tMs: number): void {
    if (this.windowStart === null || tMs < this.windowStart || tMs < this.deadUntil) return;
    for (const id of ids) this.seen.add(id);
  }

  /**
   * One tick: when the current window is complete, score it and return the
   * stride to switch to, or null to keep the current one. `windowMs` is the
   * window length the caller wants (see STRIDE_WINDOW_*).
   */
  plan(tMs: number, windowMs: number): number | null {
    if (this.windowStart === null) {
      this.windowStart = tMs + STRIDE_SETTLE_MS;
      return null;
    }
    const span = tMs - this.windowStart - this.deadMs;
    if (span < Math.max(STRIDE_WINDOW_MIN_MS, windowMs)) return null;
    const score = this.seen.size / (span / 1000);
    let fresh = 0;
    for (const id of this.seen) {
      if (!this.everSeen.has(id)) {
        this.everSeen.add(id);
        fresh++;
      }
    }
    this.history.push({ stride: this.stride, idsPerSec: score, fresh });
    this.windowStart = tMs;
    this.deadMs = 0;
    this.seen.clear();
    if (this.settled && this.rotate && fresh < STRIDE_STALL_NEW) {
      // Nothing new at this stride: try the next one round the ladder.
      this.rotating = true;
      return this.rotateFrom(this.stride);
    }
    // Still finding new ids while rotating: stay on this stride.
    if (this.rotating) return null;
    return this.decide(score);
  }

  /** The next stride round the ladder after `s`, preferring one no window has
   * measured yet: the climb only explores towards better throughput, and the
   * coverage a stride adds is largest the first time it runs (hitl-rig-mac-2
   * iPhone 16e: the climb went 8 -> 12 -> 16; rotating 12 -> 16 -> 4 spent ~2
   * minutes on strides that had stopped adding ids before stride 4, never
   * measured, added 30). */
  private rotateFrom(s: number): number | null {
    const n = this.ladder.length;
    const i = this.ladder.indexOf(s);
    const measured = new Set(this.history.map((w) => w.stride));
    for (let k = 1; k < n; k++) {
      const r = this.ladder[(i + k + n) % n]!;
      if (!measured.has(r)) return r;
    }
    const next = this.ladder[(i + 1 + n) % n]!;
    return next === s ? null : next;
  }

  private decide(score: number): number | null {
    const s = this.stride;
    if (!this.ladder.includes(s)) {
      // Something else set an off-ladder stride: score it as the incumbent.
      this.incumbent = s;
      this.scores.set(s, score);
      return this.next();
    }
    this.tried.add(s);
    if (this.settled) {
      const best = this.scores.get(s) ?? score;
      if (s === this.incumbent && score < STRIDE_RECHECK_DROP * best) {
        // The scene changed: forget the old scores and climb again from here.
        this.scores.clear();
        this.tried.clear();
        this.tried.add(s);
        this.scores.set(s, score);
        this.settled = false;
        this.dir = 1;
        return this.next();
      }
      if (s === this.incumbent) this.scores.set(s, Math.max(best, score));
      return s === this.incumbent ? null : this.incumbent;
    }
    const inc = this.scores.get(this.incumbent);
    if (s === this.incumbent || inc === undefined) {
      this.incumbent = s;
      this.scores.set(s, score);
    } else if (score > STRIDE_GAIN * inc) {
      this.incumbent = s;
      this.scores.set(s, score);
    } else {
      this.scores.set(s, score);
      if (this.dir === 1) this.dir = -1; // up didn't pay: try down from the incumbent
    }
    return this.next();
  }

  /** The next stride to measure, or the incumbent once nothing is left to try. */
  private next(): number | null {
    for (;;) {
      const i = this.ladder.indexOf(this.incumbent);
      const cand = i < 0 ? undefined : this.ladder[i + this.dir];
      if (cand !== undefined && !this.tried.has(cand)) return cand === this.stride ? null : cand;
      if (this.dir === 1) {
        this.dir = -1;
        continue;
      }
      this.settled = true;
      return this.incumbent === this.stride ? null : this.incumbent;
    }
  }
}
