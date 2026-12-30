// A planned restart with the DMA users stopped first.
//
// esp_restart() runs on the loop task while the other core may be inside a cache sync for a
// DMA buffer (LED push, DDP send, Ethernet). The P4's outgoing 1.19.3 image once panicked right
// there: a core-1 store fault on the cache-sync address register (CACHE+0xA0) 400 ms after
// "installed ...: restarting into it", with core 0 in the same ROM routine. So, before the
// restart, each DMA user is asked to stop in turn: the render task parks between frames, the
// LED transmit finishes its last push, the DDP sender parks, Ethernet stops. Every step has
// its own bounded wait. A step that runs out of time is logged and skipped, never waited on
// longer: the restart always happens. The core-level stall (esp_ipc_isr) is never used: it
// can freeze a task that holds a lock the shutdown handlers need.
//
// On the C6 the reason is the LED wire (#2459): the restart resets the CPU but not the LED
// output. Cut off inside a frame, it repeats its last samples for the 0.8 s until the next
// start sets it up again, and the strip then shows them. After a whole frame the wire is low
// and stays low.
//
// Header-only, no IDF: the clock and sleep are passed in (restart_quiesce_test.cc).
#ifndef FIRMWARE_PLAYER_APP_RESTART_QUIESCE_H_
#define FIRMWARE_PLAYER_APP_RESTART_QUIESCE_H_

#include <stdint.h>

namespace lm_restart_quiesce {

struct Step {
  const char *name;
  void (*ask)();      // ask it to stop (must not block for long); may be null
  bool (*done)();     // true once it has stopped; null = done as soon as asked
  uint32_t budget_ms; // the longest this step is waited on
};

struct Result {
  uint32_t timed_out = 0;  // bit i: step i ran out of its budget
  uint32_t step_ms[8] = {};
  uint32_t total_ms = 0;
};

// Runs the steps in order. `now_ms()` is a monotonic millisecond clock, `sleep_ms(n)` yields
// for about n ms. At most 8 steps.
template <class Now, class Sleep>
Result run(const Step *steps, int n, Now now_ms, Sleep sleep_ms, uint32_t poll_ms = 2) {
  Result r;
  const uint32_t t_all = now_ms();
  for (int i = 0; i < n && i < 8; i++) {
    const Step &s = steps[i];
    const uint32_t t0 = now_ms();
    if (s.ask) s.ask();
    if (s.done) {
      while (!s.done()) {
        if (now_ms() - t0 >= s.budget_ms) {
          r.timed_out |= 1u << i;
          break;
        }
        sleep_ms(poll_ms);
      }
    }
    r.step_ms[i] = now_ms() - t0;
  }
  r.total_ms = now_ms() - t_all;
  return r;
}

}  // namespace lm_restart_quiesce

#endif  // FIRMWARE_PLAYER_APP_RESTART_QUIESCE_H_
