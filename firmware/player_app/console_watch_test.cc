// Host unit tests for the console TX watchdog (console_watch.h, desk D-754).
#include "firmware/player_app/console_watch.h"

#include <cassert>
#include <cstdint>

#include "rr_case.h"

using lm_console::Act;
using lm_console::kStallMs;
using lm_console::TxWatch;

namespace {

// Drive `w` every `step` ms from `t` for `ms` ms with the given inputs; returns the number
// of kicks it asked for and advances `t`.
int run(TxWatch &w, uint32_t &t, uint32_t ms, uint32_t step, bool pending, bool progressed, bool polled) {
  int kicks = 0;
  for (uint32_t end = t + ms; t < end; t += step) {
    const Act a = w.observe(t, pending, progressed, polled);
    if (a == Act::kKick) kicks++;
  }
  return kicks;
}

// A healthy console: bytes go out every pass, nothing to do.
void test_healthy_console_is_never_kicked() {
  TxWatch w;
  uint32_t t = 0;
  assert(run(w, t, 60000, 2, true, true, true) == 0);
  assert(run(w, t, 60000, 5, false, false, true) == 0);  // idle: nothing pending
  assert(w.kicks() == 0 && !w.stalled());
}

// The D-754 state: the host keeps polling, the FIFO takes nothing. Kicked once a second.
void test_stuck_fifo_with_host_polling_is_kicked_once_per_window() {
  TxWatch w;
  uint32_t t = 1000;
  assert(run(w, t, kStallMs - 2, 2, true, false, true) == 0);  // not yet a second
  assert(run(w, t, 4, 2, true, false, true) == 1);              // the first kick
  assert(run(w, t, kStallMs - 4, 2, true, false, true) == 0);   // rate-limited
  assert(run(w, t, 4 * kStallMs, 2, true, false, true) == 4);   // then once a second
  assert(w.stalled() && w.kicks() == 5);
}

// No IN tokens: the host has the port closed or stopped reading. Kicking can't help.
void test_no_kick_when_the_host_is_not_polling() {
  TxWatch w;
  uint32_t t = 0;
  assert(run(w, t, 30000, 2, true, false, false) == 0);
  assert(w.stalled() && w.kicks() == 0);
  // The host comes back but takes data at once: progress, still no kick.
  assert(run(w, t, 100, 2, true, true, true) == 0);
  assert(!w.stalled() && w.recoveries() == 0);
}

// A host that polls only now and then (a slow reader) still counts, as long as it polled
// at least once in the window.
void test_sparse_polls_in_the_window_count() {
  TxWatch w;
  uint32_t t = 0;
  w.observe(t, true, false, false);  // opens the stall
  int kicks = 0;
  for (t = 2; t <= kStallMs + 2; t += 2) {
    const bool polled = (t == 500);
    if (w.observe(t, true, false, polled) == Act::kKick) kicks++;
  }
  assert(kicks == 1);
}

// Polls seen on the pass that opens a stall belong to the time before it.
void test_poll_on_the_opening_pass_does_not_count() {
  TxWatch w;
  uint32_t t = 0;
  assert(w.observe(t, true, false, true) == Act::kNone);
  assert(run(w, t, 3 * kStallMs, 2, true, false, false) == 0);
}

// The first progress after a kick is reported once, with how long it was stuck.
void test_recovery_is_reported_once_with_its_duration() {
  TxWatch w;
  uint32_t t = 10000;
  run(w, t, kStallMs + 10, 2, true, false, true);  // one kick (stall opened at 10000)
  assert(w.kicks() == 1);
  assert(w.observe(t, true, true, true) == Act::kRecovered);
  assert(w.recoveries() == 1 && w.last_kicks() == 1);
  assert(w.last_stuck_ms() == t - 10000);
  assert(w.observe(t + 2, true, true, true) == Act::kNone);  // once
  // A short hiccup that cleared by itself (no kick) is not a recovery.
  t += 4;
  run(w, t, 200, 2, true, false, true);
  assert(w.observe(t, true, true, true) == Act::kNone);
  assert(w.recoveries() == 1);
}

// The millisecond clock wraps (49.7 days): windows still measure correctly.
void test_millis_wrap() {
  TxWatch w;
  uint32_t t = 0xFFFFFFFFu - 500;
  w.observe(t, true, false, true);
  int kicks = 0;
  for (int i = 0; i < 600; i++) {
    t += 2;
    if (w.observe(t, true, false, true) == Act::kKick) kicks++;
  }
  assert(kicks == 1);
}

}  // namespace

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "console_watch",
                      {
                          {"healthy_console_is_never_kicked", test_healthy_console_is_never_kicked},
                          {"stuck_fifo_with_host_polling_is_kicked_once_per_window",
                           test_stuck_fifo_with_host_polling_is_kicked_once_per_window},
                          {"no_kick_when_the_host_is_not_polling", test_no_kick_when_the_host_is_not_polling},
                          {"sparse_polls_in_the_window_count", test_sparse_polls_in_the_window_count},
                          {"poll_on_the_opening_pass_does_not_count", test_poll_on_the_opening_pass_does_not_count},
                          {"recovery_is_reported_once_with_its_duration",
                           test_recovery_is_reported_once_with_its_duration},
                          {"millis_wrap", test_millis_wrap},
                      });
}
