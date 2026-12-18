// systimer_guard.h — keep the C6's systimer counters monotonic (pure logic, host-tested).
//
// The C6 systimer has two 52-bit counters on the same 16 MHz clock: unit 0 is esp_timer
// (and so millis()/micros()), unit 1 is the FreeRTOS tick. They start together and never
// drift apart, so (unit1 - unit0) is a constant. On some boards a counter occasionally
// loses its high-order bits in one step (seen as `millis() stepped -88081 ms`: exactly
// 84 x 2^24 ticks, the counter reduced modulo 2^26). The other counter is unharmed at that
// instant, so it says what the damaged one should read.
//
// check() runs at 1 kHz (the FreeRTOS tick hook) on a fresh reading of both counters and
// says which one, if either, must be reloaded and with what value. The caller does the
// LOAD (clock_guard.h). A step is thus repaired within one tick, before anything that reads
// the clock (esp_timer alarms, millis(), mesh time, the render clock) can act on it.
#pragma once

#include <stdint.h>

namespace sg {

constexpr int64_t kTicksPerMs = 16000;  // 16 MHz
// Disagreement below this is read jitter (a higher-priority interrupt between the two
// reads), never damage: the smallest step seen is 2^18 ticks (16 ms). Acting on jitter
// would itself step the clock, so 100 us of slack.
constexpr int64_t kTolTicks = 1600;
// A forward gap beyond this between two 1 kHz checks is not a gap, it is damage (the
// tick hook does not run while interrupts are off, but never for this long).
constexpr int64_t kMaxGapTicks = 2000 * kTicksPerMs;

enum class Fix : uint8_t { kNone = 0, kUnit0 = 1, kUnit1 = 2, kBoth = 3 };

struct Verdict {
  Fix fix = Fix::kNone;
  uint64_t u0 = 0, u1 = 0;  // the values the counters must read now (when fixed)
  int64_t step = 0;         // the damaged counter's jump (ticks; negative = backwards)
};

struct Guard {
  bool have = false;
  uint64_t last0 = 0, last1 = 0;
  int64_t off = 0;  // unit1 - unit0
  // Counters for the [mono] status line.
  uint32_t checks = 0;
  uint32_t fixed0 = 0, fixed1 = 0, fixed_both = 0;
  int64_t worst_step = 0;  // the largest |step| repaired (ticks, signed)

  // Take (u0, u1) as the truth from now on: after a repair (the values read back) and at
  // the first check.
  void rebase(uint64_t u0, uint64_t u1) {
    have = true;
    last0 = u0;
    last1 = u1;
    off = (int64_t)(u1 - u0);
  }
};

inline bool plausible(int64_t d) { return d >= 0 && d <= kMaxGapTicks; }

// One check. `expect` = ticks since the last check by an independent clock (the CPU cycle
// counter); only used when both counters jumped together.
inline Verdict check(Guard &g, uint64_t u0, uint64_t u1, int64_t expect) {
  Verdict v;
  g.checks++;
  if (!g.have) {
    g.rebase(u0, u1);
    return v;
  }
  const int64_t d0 = (int64_t)(u0 - g.last0);
  const int64_t d1 = (int64_t)(u1 - g.last1);
  const int64_t drift = (int64_t)(u1 - u0) - g.off;
  const bool ok0 = plausible(d0), ok1 = plausible(d1);
  if (drift >= -kTolTicks && drift <= kTolTicks && ok0 && ok1) {
    g.last0 = u0;
    g.last1 = u1;
    return v;  // in step and both forward: healthy
  }
  bool bad0, bad1;
  if (drift >= -kTolTicks && drift <= kTolTicks) {
    bad0 = bad1 = true;  // moved together, but implausibly: both damaged the same way
  } else if (ok0 != ok1) {
    bad0 = !ok0;
    bad1 = !ok1;
  } else {
    // Both moved forward (or both back) by different amounts: the one further from the
    // independent estimate is the damaged one.
    int64_t e0 = d0 - expect, e1 = d1 - expect;
    if (e0 < 0) e0 = -e0;
    if (e1 < 0) e1 = -e1;
    bad0 = e0 > e1;
    bad1 = !bad0;
  }
  if (bad0 && bad1) {
    v.fix = Fix::kBoth;
    v.u0 = g.last0 + (uint64_t)(expect > 0 ? expect : 0);
    v.u1 = v.u0 + (uint64_t)g.off;
    v.step = d0 - (int64_t)(v.u0 - g.last0);
    g.fixed_both++;
  } else if (bad0) {
    v.fix = Fix::kUnit0;
    v.u1 = u1;
    v.u0 = u1 - (uint64_t)g.off;
    v.step = (int64_t)(u0 - v.u0);
    g.fixed0++;
  } else {
    v.fix = Fix::kUnit1;
    v.u0 = u0;
    v.u1 = u0 + (uint64_t)g.off;
    v.step = (int64_t)(u1 - v.u1);
    g.fixed1++;
  }
  int64_t a = v.step < 0 ? -v.step : v.step;
  int64_t w = g.worst_step < 0 ? -g.worst_step : g.worst_step;
  if (a > w) g.worst_step = v.step;
  g.last0 = v.u0;
  g.last1 = v.u1;
  return v;
}

}  // namespace sg
