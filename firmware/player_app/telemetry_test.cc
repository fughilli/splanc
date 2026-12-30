// telemetry.h (#1424 M1): the render-health windows the [ft]/[late] lines and the mesh
// telemetry record report. Logical time throughout: the test hands in every interval.
#include "firmware/player_app/telemetry.h"

#include "rr_case.h"

using lm_tm::Telemetry;

namespace {

constexpr uint32_t kPeriod = 12500;  // 80 fps

// `n` frames at `iv_us` apart starting at `t0`; returns the next start.
int64_t frames(Telemetry &t, int n, int64_t iv_us, int64_t t0, uint32_t period = kPeriod) {
  for (int i = 0; i < n; i++) t.frame(iv_us, period, t0 + i * iv_us);
  return t0 + n * iv_us;
}

}  // namespace

// A window holds what happened between two latches and nothing else: the min/mean/max of
// its intervals, its late frames (over 1.5 periods) and the worst one's start.
RR_CASE(a_window_is_latched_whole, "PR-49") {
  Telemetry t;
  int64_t at = frames(t, 70, 12500, 0);
  t.frame(40000, kPeriod, at);  // one dropped frame (3.2 periods)
  frames(t, 9, 12000, at + 40000);
  t.latch(1000000, 80, 79, false, 3);
  const auto &w = t.last();
  RR_CHECK(w.frames == 80);
  RR_CHECK(w.iv_min_us == 12000 && w.iv_max_us == 40000);
  RR_CHECK(w.iv_mean_us == (70u * 12500 + 40000 + 9 * 12000) / 80);
  RR_CHECK(w.late == 1 && w.late_max_us == 40000 && w.late_at_us == at);
  RR_CHECK(w.rung_fps == 80 && w.achieved_fps == 79 && !w.lagging);
  RR_CHECK(w.closed_us == 1000000);
  RR_CHECK(t.totals().reloads == 3 && t.totals().windows == 1 && t.totals().late == 1);
  // The next window starts empty; the closed one stays readable until the next latch.
  frames(t, 10, 12500, 2000000);
  RR_CHECK(t.last().frames == 80);
  t.latch(2000000, 80, 80, false, 3);
  RR_CHECK(t.last().frames == 10 && t.last().late == 0 && t.last().late_max_us == 0);
  RR_CHECK(t.totals().late == 1 && t.totals().windows == 2);
}

// Exactly 1.5 periods is not late; one microsecond more is. A clock step back (a negative
// interval) is neither an interval nor a late frame. No rung (period 0): nothing is late.
RR_CASE(late_means_over_one_and_a_half_periods, "PR-49") {
  Telemetry t;
  t.frame(18750, kPeriod, 0);
  t.frame(18751, kPeriod, 1);
  t.frame(-1048576, kPeriod, 2);
  t.frame(500000, 0, 3);
  t.latch(1, 80, 80, false, 0);
  RR_CHECK(t.last().late == 1 && t.last().late_max_us == 18751);
  RR_CHECK(t.last().frames == 3);
}

// Loop gaps: the window keeps the longest, the totals count every gap of 100 ms and of
// 500 ms or more (the issue's "count over 100 ms and over 500 ms") and the longest ever.
RR_CASE(loop_stalls_are_counted_and_the_window_max_handed_over, "PR-49") {
  Telemetry t;
  t.loop_gap(3);
  t.loop_gap(99);
  t.loop_gap(100);
  t.loop_gap(730);
  t.loop_gap(12);
  t.latch(1, 30, 0, false, 1);
  RR_CHECK(t.last().loop_max_ms == 730);
  auto tot = t.totals();
  RR_CHECK(tot.stalls == 2 && tot.stalls_long == 1 && tot.stall_max_ms == 730);
  t.loop_gap(40);
  t.latch(2, 30, 0, false, 1);
  RR_CHECK(t.last().loop_max_ms == 40);  // the window max was handed over and cleared
  RR_CHECK(t.totals().stall_max_ms == 730);
}

// A reload resets the autoscaler to 30 fps: the window reports the rung next to what it
// measured and the reload count, so "30 fps" reads as "just reloaded", not as "slow".
RR_CASE(the_rung_rides_next_to_the_measured_rate_and_reloads, "PR-49") {
  Telemetry t;
  frames(t, 30, 33333, 0, 33333);
  t.latch(1000000, 30, 0, false, 7);
  RR_CHECK(t.last().rung_fps == 30 && t.last().achieved_fps == 0 && t.totals().reloads == 7);
  frames(t, 60, 16666, 1000000, 16666);
  t.latch(2000000, 60, 60, true, 7);
  RR_CHECK(t.last().achieved_fps == 60 && t.last().lagging);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "telemetry"); }
