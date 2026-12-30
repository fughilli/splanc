// c6dfu_strap.h: the strap decision is one read on a normal boot, and needs the line held
// low for the whole hold time to count.
#include "firmware/c6dfu/c6dfu_strap.h"

#include <cassert>
#include <vector>

#include "rr_case.h"

namespace {

std::vector<int> g_levels;  // what each read returns, in order (the last repeats)
size_t g_reads = 0;
uint32_t g_waited = 0;

int level() {
  const size_t i = g_reads < g_levels.size() ? g_reads : g_levels.size() - 1;
  g_reads++;
  return g_levels[i];
}
void wait(uint32_t us) { g_waited += us; }

int run(std::vector<int> levels) {
  g_levels = std::move(levels);
  g_reads = 0;
  g_waited = 0;
  return c6dfu_strap_held(level, wait, C6DFU_STRAP_HOLD_US, C6DFU_STRAP_STEP_US);
}

}  // namespace

RR_CASE(high_is_one_read_and_no_wait) {
  RR_CHECK(run({1}) == 0);
  RR_CHECK(g_reads == 1u);
  RR_CHECK(g_waited == 0u);
}

RR_CASE(held_low_for_the_whole_hold_counts) {
  RR_CHECK(run({0}) == 1);
  RR_CHECK(g_waited >= (uint32_t)C6DFU_STRAP_HOLD_US);
  RR_CHECK(g_reads == 1u + C6DFU_STRAP_HOLD_US / C6DFU_STRAP_STEP_US);
}

RR_CASE(a_glitch_does_not_count) {
  // Low for 2 ms (a data transfer cut by the reset), then idle high.
  std::vector<int> v(5, 0);
  v.push_back(1);
  RR_CHECK(run(v) == 0);
  RR_CHECK(g_waited < (uint32_t)C6DFU_STRAP_HOLD_US);
}

RR_CASE(released_on_the_last_step_does_not_count) {
  std::vector<int> v(C6DFU_STRAP_HOLD_US / C6DFU_STRAP_STEP_US, 0);
  v.push_back(1);
  RR_CHECK(run(v) == 0);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "c6dfu_strap"); }
