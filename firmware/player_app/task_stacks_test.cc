// Host tests for the measured vendor task stacks (task_stacks.h, ram-refactor.md C1).
#include "firmware/player_app/task_stacks.h"

#include <cassert>

#include "rr_case.h"

using namespace lm_task_stacks;

// Every override keeps 1.5x its measured peak + 1 KB and never grows a stack.
static void test_margin_rule() {
  for (const Override &o : kOverrides) assert(margin_ok(o));
  static_assert(margin_ok({"x", 4096, 2048, 680, false}), "1.5 x 680 + 1024 = 2044");
  static_assert(!margin_ok({"x", 4096, 2048, 690, false}), "1.5 x 690 + 1024 = 2059");
  static_assert(!margin_ok({"x", 1024, 2048, 0, false}), "never larger than asked");
}

static void test_stack_for() {
  assert(stack_for("esp_timer", 8704) == 2048);
  assert(stack_for("wifi", 6656) == 4096);
  assert(stack_for("ble_ll_task", 5120) == 2560);
  // A library asking for less than the table keeps its own size.
  assert(stack_for("esp_timer", 1024) == 1024);
  // Not in the table, or no name: unchanged (our own tasks are sized by stack_bound_test).
  assert(stack_for("loopTask", 12288) == 12288);
  assert(stack_for("esp_timer2", 8704) == 8704);
  assert(stack_for("esp_time", 8704) == 8704);
  assert(stack_for(nullptr, 4096) == 4096);
}

static void test_boot_heap_freed() {
  // esp_timer 8,704 -> 2,048, created before setup().
  static_assert(boot_heap_freed() == 6656, "boot heap freed");
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "task_stacks",
                      {
                          {"margin_rule", test_margin_rule},
                          {"stack_for", test_stack_for},
                          {"boot_heap_freed", test_boot_heap_freed},
                      });
}
