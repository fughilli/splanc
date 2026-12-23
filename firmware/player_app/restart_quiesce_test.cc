// Host test for restart_quiesce.h: the steps run in order, each is waited on until it reports
// stopped or its own budget runs out, a stuck step never holds up the ones after it (the
// restart always happens), and the total wait is bounded by the sum of the budgets.
#include "firmware/player_app/restart_quiesce.h"

#include <cassert>
#include <cstdio>
#include <string>
#include <vector>

using namespace lm_restart_quiesce;

namespace {

uint32_t g_now = 0;
std::vector<std::string> g_log;
uint32_t g_render_parks_at = 0, g_led_idle_at = 0, g_ddp_parks_at = 0;
bool g_render_asked = false, g_ddp_asked = false;

uint32_t now() { return g_now; }
void sleep(uint32_t ms) { g_now += ms; }

void ask_render() { g_log.push_back("ask render"); g_render_asked = true; }
bool render_parked() { return g_render_asked && g_now >= g_render_parks_at; }
bool led_idle() { return g_now >= g_led_idle_at; }
void ask_ddp() { g_log.push_back("ask ddp"); g_ddp_asked = true; }
bool ddp_parked() { return g_ddp_asked && g_now >= g_ddp_parks_at; }
void stop_eth() { g_log.push_back("stop eth"); g_now += 3; }

const Step kSteps[] = {
    {"render", ask_render, render_parked, 300},
    {"led", nullptr, led_idle, 100},
    {"ddp", ask_ddp, ddp_parked, 100},
    {"eth", stop_eth, nullptr, 0},
};

void reset(uint32_t render_at, uint32_t led_at, uint32_t ddp_at) {
  g_now = 1000;
  g_log.clear();
  g_render_asked = g_ddp_asked = false;
  g_render_parks_at = 1000 + render_at;
  g_led_idle_at = 1000 + led_at;
  g_ddp_parks_at = 1000 + ddp_at;
}

void test_all_stop_in_order() {
  reset(20, 25, 30);
  Result r = run(kSteps, 4, now, sleep);
  assert(r.timed_out == 0);
  assert((g_log == std::vector<std::string>{"ask render", "ask ddp", "stop eth"}));
  assert(r.step_ms[0] == 20);  // waited until the render task parked
  assert(r.step_ms[1] == 0 || r.step_ms[1] <= 6);  // the LED push was already done (or nearly)
  assert(r.step_ms[3] == 3);
  assert(r.total_ms < 50);
}

void test_already_quiet_is_quick() {
  reset(0, 0, 0);
  Result r = run(kSteps, 4, now, sleep);
  assert(r.timed_out == 0);
  assert(r.total_ms == 3);  // only the Ethernet stop itself
}

void test_a_stuck_step_times_out_and_the_rest_still_run() {
  reset(10'000, 0, 10'000);  // the render task and the DDP sender never park
  Result r = run(kSteps, 4, now, sleep);
  assert(r.timed_out == ((1u << 0) | (1u << 2)));
  assert(r.step_ms[0] >= 300 && r.step_ms[0] < 300 + 4);
  assert(r.step_ms[2] >= 100 && r.step_ms[2] < 100 + 4);
  assert(g_log.back() == "stop eth");  // Ethernet still stopped after the two timeouts
  assert(r.total_ms <= 300 + 100 + 100 + 3 + 3 * 2);
}

void test_led_waits_for_the_last_push() {
  reset(0, 40, 0);
  Result r = run(kSteps, 4, now, sleep);
  assert(r.timed_out == 0);
  assert(r.step_ms[1] >= 40 && r.step_ms[1] <= 42);
}

}  // namespace

int main() {
  test_all_stop_in_order();
  test_already_quiet_is_quick();
  test_a_stuck_step_times_out_and_the_rest_still_run();
  test_led_waits_for_the_last_push();
  printf("restart_quiesce_test: OK\n");
  return 0;
}
