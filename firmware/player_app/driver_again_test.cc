// Host test for driver_again.h, against the real write queue: a load that fits only once the
// pending effect frame has reached the flash.
#include "firmware/player_app/driver_again.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>

using lm_driver_again::Out;

namespace {

struct Lamp {
  fs_wq::Queue<8> q;
  uint32_t free_b = 5000, now = 0, write_at = 0, stack_at = 0;
  bool stack = true;  // the writer task's 3 KB
  int written = 0, loads = 0;

  void pend(uint32_t len) {
    static uint8_t data[4096];
    fs_wq::Op *op = fs_wq::make(malloc, "/lfs/fx.pb", data, len, nullptr, 0, false), *gone = nullptr;
    assert(op != nullptr && q.put(op, &gone) && gone == nullptr);
  }
  void sleep(uint32_t ms) {
    now += ms;
    if (now >= write_at && !q.idle()) {
      auto none = [] {};
      fs_wq::step(q, none, none, [&](const fs_wq::Op &) { written++; },
                  [&](fs_wq::Op *op) {
                    free_b += op->len;
                    free(op);
                  });
    }
    if (q.idle() && stack && now >= stack_at) {
      stack = false;
      free_b += 3072;
    }
  }
  uint32_t settle() {
    return lm_driver_again::settle([&] { return q.idle(); }, [&] { return free_b >= lm_driver_again::kRoom; },
                                   [&](uint32_t ms) { sleep(ms); });
  }
  bool load() {
    loads++;
    return free_b >= 5992;
  }
};

}  // namespace

int main() {
  {  // The effect's frame is pending: waited for, on the flash, and the driver loads.
    Lamp l;
    l.pend(2000);
    l.write_at = 700;
    l.stack_at = 720;
    assert(!l.load());
    const uint32_t ms = l.settle();
    assert(l.written == 1 && ms >= 700 && ms <= 730);
    assert(lm_driver_again::second_try([&] { return l.load(); }, [] { return assert(false), false; }) == Out::kLoaded);
    assert(l.loads == 2);
  }
  {  // The frame alone is not enough: the writer task's stack is waited for too.
    Lamp l;
    l.pend(500);
    l.write_at = 100;
    l.stack_at = 250;
    assert(l.settle() == 250 && l.load());
  }
  {  // Nothing pending and no room: a short wait, one more try, the old driver, the refusal.
    Lamp l;
    l.free_b = 1000;
    l.stack = false;
    assert(l.settle() == lm_driver_again::kRoomMs);
    assert(lm_driver_again::second_try([&] { return l.load(); }, [] { return true; }) == Out::kOldBack);
    assert(l.loads == 1);
    assert(lm_driver_again::second_try([&] { return l.load(); }, [] { return false; }) == Out::kNone);
  }
  {  // Room already (another task gave memory back): no wait.
    Lamp l;
    l.free_b = 9000;
    assert(l.settle() == 0);
  }
  {  // A writer that never ends: the wait does.
    Lamp l;
    l.pend(2000);
    l.write_at = UINT32_MAX;
    assert(l.settle() == lm_driver_again::kWritesMs && l.written == 0);
    free(l.q.drop("/lfs/fx.pb"));
  }
  printf("driver_again_test OK\n");
  return 0;
}
