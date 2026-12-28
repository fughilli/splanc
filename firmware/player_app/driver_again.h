// A driver refused for want of memory gets a second try once the pending flash writes are
// done (C6). An app sets a lamp up as map, effect, driver on one connection: the driver
// arrives while the effect's frame still waits in RAM for its write (fs_write_queue.h), and
// at high LED counts that frame and the writer task's stack are what the driver's VM lacks.
//
// Only the waiting and the order of the tries; host-tested (driver_again_test.cc). It waits
// for the writer task rather than writing itself: the write costs the lights what it always
// does. main.cpp driver_again() supplies the calls.
#pragma once

#include <stdint.h>

#include "firmware/player_app/fs_write_queue.h"

namespace lm_driver_again {

constexpr uint32_t kStepMs = 10;
constexpr uint32_t kWritesMs = 3000;  // the pending writes (seen on a C6: 0.2 to 2.6 s)
constexpr uint32_t kRoomMs = 300;     // then the ended writer task's stack (the idle task frees it)
constexpr uint32_t kRoom = 6144;      // the driver VM's block, the largest one a load asks for

// Wait until nothing is pending and there is room, at most kWritesMs + kRoomMs. The ms waited.
template <typename Written, typename Room, typename Sleep>
uint32_t settle(Written written, Room room, Sleep sleep) {
  uint32_t ms = 0, since = 0;
  for (;;) {
    if (written()) {
      if (room() || since >= kRoomMs) return ms;
      since += kStepMs;
    } else if (ms >= kWritesMs) {
      return ms;
    }
    sleep(kStepMs);
    ms += kStepMs;
  }
}

enum class Out { kLoaded, kOldBack, kNone };

// The second try, after settle(). Refused again: the stored driver back (the first try
// released the running one); the answer stays the refusal.
template <typename Load, typename Old>
Out second_try(Load load, Old old_back) {
  if (load()) return Out::kLoaded;
  return old_back() ? Out::kOldBack : Out::kNone;
}

}  // namespace lm_driver_again

// dispatch_plain_ only notes the refusal (driver_again_wanted); dispatch_plain makes the second
// try once dispatch_plain_'s frame is off the stack: the try reaches lm_player_replay, and
// under dispatch_plain_ that path was loopTask's deepest (stack_bound_test).
#if defined(LM_NETSTACK) && defined(CONFIG_IDF_TARGET_ESP32C6)
#define LM_DRIVER_AGAIN_ON 1
static bool driver_again_wanted(const uint8_t *msg, size_t len, int32_t n);
static int32_t driver_again(const uint8_t *msg, size_t len, int32_t n);
#else
#define LM_DRIVER_AGAIN_ON 0
#endif
