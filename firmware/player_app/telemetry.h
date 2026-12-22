// Render health, always on (#1424 M1): one place for the counters the `[ft]` and `[late]`
// lines print and the mesh telemetry record (M2) reports, latched once per ~1 s window so a
// reader sees a whole window, never a half-filled one.
//
// Writers: the render task (frame intervals, the latch) and loopTask (loop gaps). Each field
// has ONE writer task; the loop-gap window max is handed over with an atomic exchange, so a
// gap is never lost between the loop task's write and the render task's latch. No locks, no
// allocation; about 100 B of .bss in all. Pure: host-tested (telemetry_test.cc).
#ifndef FIRMWARE_PLAYER_APP_TELEMETRY_H_
#define FIRMWARE_PLAYER_APP_TELEMETRY_H_

#include <stdint.h>

namespace lm_tm {

// A loopTask gap this long is a stall (counted); this long a long one (the incident ring's
// kLoopStallMs records it too).
constexpr uint32_t kStallMs = 100;
constexpr uint32_t kStallLongMs = 500;

// Intervals count:min/mean/max over a window (µs).
struct Cadence {
  uint32_t n = 0, min_us = 0, max_us = 0;
  uint64_t sum_us = 0;
  // An interval read across a device-clock step back is not an interval: skipped.
  void add(int64_t span_us) {
    if (span_us < 0) return;
    const uint32_t us = span_us > 0xffffffffLL ? 0xffffffffu : (uint32_t)span_us;
    if (n == 0 || us < min_us) min_us = us;
    if (us > max_us) max_us = us;
    sum_us += us;
    n++;
  }
  void clear() { n = min_us = max_us = 0, sum_us = 0; }
  uint32_t mean() const { return n ? (uint32_t)(sum_us / n) : 0; }
};

// One closed window.
struct Window {
  uint32_t frames = 0;  // render-start intervals measured
  uint32_t iv_min_us = 0, iv_mean_us = 0, iv_max_us = 0;
  uint32_t late = 0;          // intervals over 1.5 periods of the rung (dropped frames)
  uint32_t late_max_us = 0;   // the worst of them
  int64_t late_at_us = 0;     // when the worst one started (esp_timer)
  uint32_t loop_max_ms = 0;   // the longest loopTask gap
  uint32_t rung_fps = 0;      // the autoscaler's rung at the latch
  uint32_t achieved_fps = 0;  // what it measured over its last window (0: none yet)
  bool lagging = false;
  int64_t closed_us = 0;  // when it was latched (0: never)
};

// Since boot.
struct Totals {
  uint32_t windows = 0;
  uint32_t late = 0;
  uint32_t stalls = 0;       // loopTask gaps over kStallMs
  uint32_t stalls_long = 0;  // over kStallLongMs
  uint32_t stall_max_ms = 0;
  uint32_t reloads = 0;      // effect (re)loads: the autoscaler's resets (rung back to 30)
};

class Telemetry {
 public:
  // Render task: one render-start interval, against the live rung's period (0: unknown).
  // `at_us` is the interval's start (for the worst late frame's age).
  void frame(int64_t interval_us, uint32_t period_us, int64_t at_us) {
    if (interval_us < 0) return;  // a clock step: not an interval, not a late frame
    cur_.add(interval_us);
    const uint64_t iv = (uint64_t)interval_us;
    if (period_us != 0 && iv > (uint64_t)period_us + period_us / 2) {
      late_++;
      tot_.late++;
      if (iv > late_max_us_) late_max_us_ = iv > 0xffffffffu ? 0xffffffffu : (uint32_t)iv, late_at_us_ = at_us;
    }
  }

  // loopTask: the gap since its previous pass began (ms).
  void loop_gap(uint32_t ms) {
    uint32_t seen = __atomic_load_n(&loop_max_ms_, __ATOMIC_RELAXED);
    while (ms > seen && !__atomic_compare_exchange_n(&loop_max_ms_, &seen, ms, true, __ATOMIC_RELAXED,
                                                     __ATOMIC_RELAXED)) {
    }
    if (ms >= kStallMs) __atomic_fetch_add(&stalls_, 1u, __ATOMIC_RELAXED);
    if (ms >= kStallLongMs) __atomic_fetch_add(&stalls_long_, 1u, __ATOMIC_RELAXED);
    if (ms > __atomic_load_n(&stall_max_ms_, __ATOMIC_RELAXED)) __atomic_store_n(&stall_max_ms_, ms, __ATOMIC_RELAXED);
  }

  // Render task, about once a second: close the window (the autoscaler's view rides along).
  void latch(int64_t now_us, uint32_t rung_fps, uint32_t achieved_fps, bool lagging, uint32_t reloads) {
    Window w;
    w.frames = cur_.n;
    w.iv_min_us = cur_.min_us;
    w.iv_mean_us = cur_.mean();
    w.iv_max_us = cur_.max_us;
    w.late = late_;
    w.late_max_us = late_max_us_;
    w.late_at_us = late_at_us_;
    w.loop_max_ms = __atomic_exchange_n(&loop_max_ms_, 0u, __ATOMIC_RELAXED);
    w.rung_fps = rung_fps;
    w.achieved_fps = achieved_fps;
    w.lagging = lagging;
    w.closed_us = now_us;
    last_ = w;
    tot_.windows++;
    tot_.reloads = reloads;
    cur_.clear();
    late_ = 0;
    late_max_us_ = 0;
    late_at_us_ = 0;
  }

  const Window &last() const { return last_; }
  // A copy (the loop task's counters read atomically).
  Totals totals() const {
    Totals t = tot_;
    t.stalls = __atomic_load_n(&stalls_, __ATOMIC_RELAXED);
    t.stalls_long = __atomic_load_n(&stalls_long_, __ATOMIC_RELAXED);
    t.stall_max_ms = __atomic_load_n(&stall_max_ms_, __ATOMIC_RELAXED);
    return t;
  }

 private:
  Cadence cur_;
  uint32_t late_ = 0, late_max_us_ = 0;
  int64_t late_at_us_ = 0;
  uint32_t loop_max_ms_ = 0, stalls_ = 0, stalls_long_ = 0, stall_max_ms_ = 0;
  Window last_;
  Totals tot_;
};

}  // namespace lm_tm

#endif  // FIRMWARE_PLAYER_APP_TELEMETRY_H_
