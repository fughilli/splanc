// Host unit tests for the board identity (board_id.h): the XIAO ESP32-C6's RF switch
// pins, and that the default board is left exactly as it was.
#include "firmware/player_app/board_id.h"

#include <cassert>
#include <cstring>

#include "rr_case.h"

using lm_board::Board;

static bool parse(const char *s, Board *out) { return lm_board::parse(s, strlen(s), out); }

static void test_parse_names() {
  Board b = Board::kDefault;
  assert(parse("xiao-c6", &b) && b == Board::kXiaoC6);
  b = Board::kDefault;
  assert(parse("  XIAO_C6\r\n", &b) && b == Board::kXiaoC6);
  b = Board::kDefault;
  assert(parse("xiao", &b) && b == Board::kXiaoC6);
  assert(parse("default", &b) && b == Board::kDefault);
  b = Board::kXiaoC6;
  assert(parse("none", &b) && b == Board::kDefault);
  // An unknown or empty name changes nothing (a typo must not drop a XIAO's RF switch).
  b = Board::kXiaoC6;
  assert(!parse("xiao-c3", &b) && b == Board::kXiaoC6);
  assert(!parse("", &b) && b == Board::kXiaoC6);
  assert(!parse("xiao-c6x", &b) && b == Board::kXiaoC6);
  assert(strcmp(lm_board::name(Board::kXiaoC6), "xiao-c6") == 0);
  assert(strcmp(lm_board::name(Board::kDefault), "default") == 0);
  // name() round-trips through parse().
  for (Board k : {Board::kDefault, Board::kXiaoC6}) {
    Board r = k == Board::kDefault ? Board::kXiaoC6 : Board::kDefault;
    assert(parse(lm_board::name(k), &r) && r == k);
  }
}

static void test_xiao_drives_rf_switch_then_ceramic_antenna() {
  lm_board::PinLevel p[4];
  size_t n = lm_board::boot_pins(Board::kXiaoC6, p, 4);
  assert(n == 2);
  // GPIO3 LOW powers the switch (Seeed variant.cpp: digitalWrite(WIFI_ENABLE, LOW)).
  assert(p[0].gpio == 3 && p[0].level == 0);
  // GPIO14 LOW = on-board ceramic antenna (HIGH would pick the empty u.FL).
  assert(p[1].gpio == 14 && p[1].level == 0);
}

static void test_default_board_drives_nothing_and_reserves_nothing() {
  // GPIO3 and GPIO14 are RECOMMENDED LED pins on the SuperMini: untouched there.
  lm_board::PinLevel p[4];
  assert(lm_board::boot_pins(Board::kDefault, p, 4) == 0);
  for (int g = 0; g < 31; g++) assert(!lm_board::gpio_reserved(Board::kDefault, g));
  assert(lm_board::led_gpio(Board::kDefault, 14, 14) == 14);
  assert(lm_board::led_gpio(Board::kDefault, 3, 20) == 3);
}

static void test_xiao_reserves_its_pins_and_moves_led_channel_1() {
  assert(lm_board::gpio_reserved(Board::kXiaoC6, 3));
  assert(lm_board::gpio_reserved(Board::kXiaoC6, 14));
  assert(!lm_board::gpio_reserved(Board::kXiaoC6, 20));
  assert(!lm_board::gpio_reserved(Board::kXiaoC6, 2));
  // Channel 1's compiled-in GPIO14 moves to the board default (pad D1).
  assert(lm_board::led_gpio(Board::kXiaoC6, 14, 14) == lm_board::kXiaoLedChannel1Gpio);
  assert(!lm_board::gpio_reserved(Board::kXiaoC6, lm_board::kXiaoLedChannel1Gpio));
  // A stored reserved pin falls back to the channel's compiled-in default.
  assert(lm_board::led_gpio(Board::kXiaoC6, 3, 20) == 20);
  // A free stored pin is kept.
  assert(lm_board::led_gpio(Board::kXiaoC6, 21, 14) == 21);
  assert(lm_board::led_gpio(Board::kXiaoC6, 20, 20) == 20);
}

static void test_boot_pins_respects_capacity() {
  lm_board::PinLevel p[1];
  assert(lm_board::boot_pins(Board::kXiaoC6, p, 1) == 0);
}

int main(int argc, char **argv) {
  return rr::RunCases(
      argc, argv, "board_id",
      {
          {"parse_names", test_parse_names},
          {"xiao_drives_rf_switch_then_ceramic_antenna",
           test_xiao_drives_rf_switch_then_ceramic_antenna},
          {"default_board_drives_nothing_and_reserves_nothing",
           test_default_board_drives_nothing_and_reserves_nothing},
          {"xiao_reserves_its_pins_and_moves_led_channel_1",
           test_xiao_reserves_its_pins_and_moves_led_channel_1},
          {"boot_pins_respects_capacity", test_boot_pins_respects_capacity},
      });
}
