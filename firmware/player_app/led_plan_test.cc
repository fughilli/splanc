// Host unit tests for the boot-time LED sizing (led_plan.h): no count a user can store, and no
// power cut while it is being stored, leaves less heap than the radios and the app need.
#include "firmware/player_app/led_plan.h"

#include <cassert>
#include <cstdio>
#include <initializer_list>

using lm_led_plan::Limits;
using lm_led_plan::plan;
using lm_led_plan::Plan;

namespace {

// The C6's bytes: 3 a rendered LED, 9 a transmitted one and 160, 19 and a bit a stored one, 16 a
// block.
constexpr uint32_t store_bytes(uint32_t n) { return (n + 31) / 32 * 4 + n * 19 + 16; }
constexpr uint32_t need(uint32_t n, uint32_t dma) { return n * 3 + 16 + dma * 9 + 160 + 16 + store_bytes(n); }

constexpr Limits kMini{2048, 1024, 512, true, lm_led_plan::kMiniStep}, kC6{2048, 1024, 512, false, 1};
// A splanc.mini before the LED buffers (measured 158,484 B free) and what must stay for the rest
// (main.cpp kRuntimeHeapReserve + kHeapFloor).
constexpr uint32_t kHeap = 158484, kReserve = (59 + 24) * 1024, kSpare = kHeap - kReserve;

uint32_t taken(const Plan &p) {
  return need(p.cap, p.dma) - store_bytes(p.cap) + (p.store ? store_bytes(p.store) : 0);
}

const int32_t kCounts[] = {0, 1, 200, 370, 512, 1024};

void check(const Plan &p, int32_t n0, int32_t n1) {
  assert(taken(p) <= kSpare);
  assert(p.cap >= 1 && p.cap <= 2048 && p.dma >= p.cap && p.dma <= 2048);
  assert(p.c0 + p.c1 <= p.cap);
  if (n0 + n1 == 0) {
    assert(p.cap == 512);  // the counting pattern still reaches LED 512
  } else {
    assert(p.store == (p.configured < p.cap ? p.configured : p.cap));
    const uint32_t n = (uint32_t)(n0 + n1);
    assert((p.cap >= n && p.cap < n + 64) || (p.cap < n && p.cap == p.max_heap) || p.c0 + p.c1 < n);
  }
}

void test_the_model_is_the_boards() {
  // The boot log's "[led] capacity" line.
  static_assert(need(512, 512) == 16144);
  static_assert(need(200, 200) == 6436);
}

void test_every_count_leaves_the_reserve() {
  for (int32_t n0 : kCounts)
    for (int32_t n1 : kCounts) check(plan(n0, n1, 0, kSpare, kMini, need), n0, n1);
}

// The counts are stored one key at a time, then the lamp restarts. Power lost at any point: the
// next boot sees the old or the new value of each.
void test_a_power_cut_between_storing_and_restarting() {
  for (int32_t a0 : kCounts)
    for (int32_t a1 : kCounts)
      for (int32_t b0 : kCounts)
        for (int32_t b1 : kCounts) {
          const int32_t cut[][2] = {{a0, a1}, {b0, a1}, {b0, b1}};
          for (auto &c : cut) check(plan(c[0], c[1], 0, kSpare, kMini, need), c[0], c[1]);
        }
}

void test_values_no_app_can_store() {
  for (int32_t n : {-1, INT32_MIN, 1025, INT32_MAX}) {
    const Plan p = plan(n, n, 0, kSpare, kMini, need);
    assert(taken(p) <= kSpare && p.cap <= 2048);
  }
}

// With next to no heap the plan falls back to the unset capacity, as before.
void test_no_spare_heap() {
  const Plan p = plan(1024, 1024, 0, 0, kMini, need);
  assert(p.cap == 512 && p.max_heap == 512);
}

void test_only_an_unset_mini_waits_with_the_store() {
  const Plan mini = plan(0, 0, 0, kSpare, kMini, need), c6 = plan(0, 0, 0, kSpare, kC6, need);
  assert(mini.store == 0 && c6.store == 512);
  assert(taken(c6) - taken(mini) == 9808);  // 9,792 B and the block's 16
  for (int32_t n : kCounts)
    if (n) assert(plan(n, 0, 0, kSpare, kMini, need).store == (uint32_t)n);
}

// Clicking a count up from nothing with a pause after every click: the lamp restarts only when
// a count doesn't fit, or once for the first count that is worth it, and never in a loop.
void test_clicking_a_count_up() {
  Plan boot = plan(0, 0, 0, kSpare, kMini, need);
  bool unset = true;
  int restarts = 0, first = 0;
  for (int32_t n = 1; n <= 512; n++) {
    const bool restart = (uint32_t)n > boot.cap || (unset && lm_led_plan::first_count_restarts((uint32_t)n));
    if (!restart) continue;
    restarts++;
    if (!first) first = n;
    boot = plan(n, 0, 0, kSpare, kMini, need);
    unset = false;
    assert(boot.cap >= (uint32_t)n);  // it fits now: the same count never restarts again
  }
  assert(first == 151);
  assert(restarts == 6);  // 151, 193, 257, 321, 385, 449
  // 1 to 100, on one output or on both: none.
  for (uint32_t n = 1; n <= 100; n++) assert(!lm_led_plan::first_count_restarts(n));
}

// Two outputs clicked up together fit the parallel layout for a whole step, too.
void test_two_outputs_have_room_to_grow() {
  const Plan p = plan(130, 20, 0, kSpare, kMini, need);
  assert(p.cap == 192 && p.dma == 320);
}

// What the numbers in led_plan.h are for: free memory on Wi-Fi with a map of `n` LEDs, against
// what listening for a mesh needs (measured 98,176 B free with 200; 54,260 + 40,960 needed).
void test_the_mesh_has_room() {
  const uint32_t needs = 54260 + 40 * 1024, base = 98176 + need(200, 200);
  const Plan unset = plan(0, 0, 0, kSpare, kMini, need);
  const uint32_t no_map = base - taken(unset);
  assert(no_map >= needs + 2900);
  assert(no_map - store_bytes(lm_led_plan::kFirstCountKeep) >= needs);
  for (int32_t n : {151, 200, 256, 270}) {
    const Plan p = plan(n, 0, 0, kSpare, kMini, need);
    assert(base - taken(p) >= needs);
  }
}

void test_one_strip_uses_one_lane() {
  assert(plan(300, 0, 0, kSpare, kC6, need).dma == 300);
  assert(plan(300, 100, 0, kSpare, kC6, need).dma == 600);
}

}  // namespace

int main() {
  test_the_model_is_the_boards();
  test_every_count_leaves_the_reserve();
  test_a_power_cut_between_storing_and_restarting();
  test_values_no_app_can_store();
  test_no_spare_heap();
  test_only_an_unset_mini_waits_with_the_store();
  test_clicking_a_count_up();
  test_two_outputs_have_room_to_grow();
  test_the_mesh_has_room();
  test_one_strip_uses_one_lane();
  puts("led_plan_test: ok");
  return 0;
}
