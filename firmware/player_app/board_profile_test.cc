// Host unit tests for the board profile (board_profile.h): the XIAO ESP32-C6's
// RF switch pins, its auto-detect and the pin reservations.
#include "firmware/player_app/board_profile.h"

#include <cassert>
#include <cstring>

#include "rr_case.h"

using namespace board_profile;

static void test_detect_needs_both_board_pulls_on_every_sample() {
  const int hi[3] = {1, 1, 1}, lo[3] = {0, 0, 0}, mixed[3] = {1, 0, 1};
  // XIAO: GPIO3's 10k pull-up beats the internal pull-down, GPIO14's 5.1k
  // pull-down beats the internal pull-up.
  assert(detect_xiao(hi, lo, 3));
  // Bare pins follow the internal pulls: a SuperMini / DevKitC.
  assert(!detect_xiao(lo, hi, 3));
  // Only one of the two (something wired to one pin): not a XIAO.
  assert(!detect_xiao(hi, hi, 3));
  assert(!detect_xiao(lo, lo, 3));
  // A sample that disagrees (noise, a touch module mid-press): not a XIAO.
  assert(!detect_xiao(mixed, lo, 3));
  assert(!detect_xiao(hi, lo, 0));
}

static void test_choice_wins_over_probe() {
  assert(resolve(kAuto, true) == kXiaoC6);
  assert(resolve(kAuto, false) == kGeneric);
  assert(resolve(kGeneric, true) == kGeneric);
  assert(resolve(kXiaoC6, false) == kXiaoC6);
  assert(from_nvs(-1) == kAuto && from_nvs(0) == kGeneric && from_nvs(1) == kXiaoC6);
  assert(from_nvs(7) == kAuto);
}

static void test_antenna_defaults_onboard_and_only_on_xiao() {
  assert(antenna(kXiaoC6, -1) == kAntOnboard);
  assert(antenna(kXiaoC6, 1) == kAntOnboard);
  assert(antenna(kXiaoC6, 2) == kAntExternal);
  assert(antenna(kXiaoC6, 9) == kAntOnboard);
  assert(antenna(kGeneric, 2) == kAntNone);
  // GPIO14: LOW = ceramic (RF1), HIGH = U.FL (RF2).
  assert(antenna_level(kAntOnboard) == 0 && antenna_level(kAntExternal) == 1);
}

static void test_xiao_reserves_rf_switch_pins_only() {
  int32_t p[4];
  assert(reserved_gpios(kXiaoC6, p, 4) == 2 && p[0] == 3 && p[1] == 14);
  assert(reserved_gpios(kGeneric, p, 4) == 0);
  assert(reserved_gpios(kXiaoC6, p, 1) == 0);
  assert(reserves(kXiaoC6, 3) && reserves(kXiaoC6, 14));
  assert(!reserves(kXiaoC6, 2) && !reserves(kXiaoC6, 20) && !reserves(kXiaoC6, 21));
  assert(!reserves(kGeneric, 3) && !reserves(kGeneric, 14));
}

static void test_led_pins_move_off_reserved_ones() {
  // Generic: nothing changes, GPIO14 stays channel 1's default.
  assert(led_gpio(kGeneric, 0, 20, 20) == 20);
  assert(led_gpio(kGeneric, 1, 14, 14) == 14);
  assert(led_gpio(kGeneric, 1, 3, 14) == 3);
  // XIAO: channel 1's default (and a persisted 14) moves to GPIO21; a free
  // persisted pin stays.
  assert(led_gpio(kXiaoC6, 1, 14, 14) == kXiaoLedCh1Gpio);
  assert(led_gpio(kXiaoC6, 1, 22, 14) == 22);
  assert(led_gpio(kXiaoC6, 0, 20, 20) == 20);
  // A persisted reserved pin on channel 0 falls back to channel 0's default.
  assert(led_gpio(kXiaoC6, 0, 3, 20) == 20);
  assert(led_gpio(kXiaoC6, 0, 14, 20) == 20);
}

static void test_console_parse() {
  auto p = [](const char *s) { return parse(s, strlen(s)); };
  assert(p("").cmd == kCmdStatus);
  assert(p(" status ").cmd == kCmdStatus);
  assert(p("XIAO").cmd == kCmdSetBoard && p("xiao").arg == kXiaoC6);
  assert(p("generic").arg == kGeneric && p("Auto").arg == kAuto);
  assert(p("ANTENNA EXTERNAL").cmd == kCmdSetAntenna && p("antenna external").arg == kAntExternal);
  assert(p("antenna onboard\r\n").arg == kAntOnboard);
  assert(p("RFSW OFF").cmd == kCmdRfPower && p("rfsw off").arg == 0 && p("rfsw on").arg == 1);
  assert(p("antenna").cmd == kCmdBad);
  assert(p("antenna sideways").cmd == kCmdBad);
  assert(p("xiao now").cmd == kCmdBad);
  assert(p("antenna external extra").cmd == kCmdBad);
  assert(p("supermini").cmd == kCmdBad);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "board_profile",
                      {
                          {"detect_needs_both_board_pulls_on_every_sample",
                           test_detect_needs_both_board_pulls_on_every_sample},
                          {"choice_wins_over_probe", test_choice_wins_over_probe},
                          {"antenna_defaults_onboard_and_only_on_xiao",
                           test_antenna_defaults_onboard_and_only_on_xiao},
                          {"xiao_reserves_rf_switch_pins_only", test_xiao_reserves_rf_switch_pins_only},
                          {"led_pins_move_off_reserved_ones", test_led_pins_move_off_reserved_ones},
                          {"console_parse", test_console_parse},
                      });
}
