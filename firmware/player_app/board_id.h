#pragma once
// Which physical board this C6 player runs on, for the boards whose wiring the firmware
// must know about before the radio starts. Set explicitly (console "BOARD <name>",
// persisted in NVS as "board"), never guessed: the XIAO's GPIO3/GPIO14 are free LED pins
// on the default SuperMini, so no pin probe or efuse field tells the two apart safely (both
// carry the same in-package-flash ESP32-C6 and the same native USB-Serial-JTAG descriptors).
//
// Seeed XIAO ESP32-C6: an RF switch sits between the chip and its two antennas.
//  - GPIO3 powers the switch, active LOW ("WIFI_ENABLE"): Seeed's arduino-esp32 variant
//    (variants/XIAO_ESP32C6/variant.cpp) drives it LOW at boot, and the Seeed wiki
//    (xiao_esp32c6_getting_started) says "you must first set GPIO3 to a low level, as this
//    activates the RF switch control". Left alone, the radio reaches the antenna only
//    through the unpowered switch: the HITL rig's two XIAOs were heard ~30 dB weaker than
//    the other C6 boards.
//  - GPIO14 selects the antenna ("WIFI_ANT_CONFIG"): LOW = the on-board ceramic antenna
//    (the default), HIGH = the u.FL connector. Same two sources.
// Neither pin is broken out on the XIAO's pads, so the board reserves both (no LED, sensor
// or driver may claim them) and moves LED channel 1's default off GPIO14.
// Pure (no GPIO/NVS access) so the host test covers the decisions.
#include <cstddef>
#include <cstring>

namespace lm_board {

enum class Board : unsigned char {
  kDefault = 0,  // the ESP32-C6 SuperMini wiring (board_caps.textproto): nothing to drive
  kXiaoC6 = 1,   // Seeed XIAO ESP32-C6 (board_caps_xiao.textproto)
};

constexpr int kXiaoRfSwitchPowerGpio = 3;  // LOW = RF switch powered
constexpr int kXiaoAntennaSelectGpio = 14;  // LOW = ceramic antenna, HIGH = u.FL
// LED channel 1's default on the XIAO: pad D1. Not D2/GPIO2 (the HITL lamp_power test's
// touch pin), not the sensor core's defaults (6/7, INT 21).
constexpr int kXiaoLedChannel1Gpio = 1;

// The persisted / console spelling of each board.
inline const char *name(Board b) { return b == Board::kXiaoC6 ? "xiao-c6" : "default"; }

// Parse a board name (case-insensitive; surrounding blanks and a trailing CR/LF ignored).
// Returns false for an unknown name and leaves *out alone.
inline bool parse(const char *s, size_t len, Board *out) {
  while (len > 0 && (*s == ' ' || *s == '\t')) {
    s++;
    len--;
  }
  while (len > 0 && (s[len - 1] == ' ' || s[len - 1] == '\t' || s[len - 1] == '\r' ||
                     s[len - 1] == '\n')) {
    len--;
  }
  auto is = [&](const char *w) {
    size_t n = strlen(w);
    if (n != len) return false;
    for (size_t i = 0; i < n; i++) {
      char c = s[i];
      if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
      if (c == '_') c = '-';
      if (c != w[i]) return false;
    }
    return true;
  };
  if (is("xiao-c6") || is("xiao")) {
    *out = Board::kXiaoC6;
    return true;
  }
  if (is("default") || is("none") || is("supermini")) {
    *out = Board::kDefault;
    return true;
  }
  return false;
}

// Whether the board itself owns `gpio`, so no LED channel, sensor bus or driver may use it.
inline bool gpio_reserved(Board b, int gpio) {
  return b == Board::kXiaoC6 && (gpio == kXiaoRfSwitchPowerGpio || gpio == kXiaoAntennaSelectGpio);
}

// The LED data pin to use: `want` (the stored or compiled-in pin) unless the board reserves
// it, then the compiled-in default `fallback` unless that is reserved too, then the board's
// own channel-1 default (on the XIAO, compiled-in channel 1 is GPIO14).
inline int led_gpio(Board b, int want, int fallback) {
  if (!gpio_reserved(b, want)) return want;
  if (!gpio_reserved(b, fallback)) return fallback;
  return kXiaoLedChannel1Gpio;
}

// One GPIO level the board needs driven before the radio starts.
struct PinLevel {
  int gpio;
  int level;
};

// The pins to drive (in order) for board `b`; returns how many were written to `out`.
inline size_t boot_pins(Board b, PinLevel *out, size_t cap) {
  if (b != Board::kXiaoC6 || cap < 2) return 0;
  out[0] = {kXiaoRfSwitchPowerGpio, 0};  // power the RF switch first
  out[1] = {kXiaoAntennaSelectGpio, 0};  // then pick the ceramic antenna (no u.FL fitted)
  return 2;
}

// A live board change (console "BOARD", applied without a restart): the pins board `from`
// drove that board `to` doesn't, minus the LED data pins `to` will use (`led0`/`led1`, which
// the LED driver claims instead). The firmware returns these to their reset state. Returns
// how many were written to `out`.
inline size_t release_pins(Board from, Board to, int led0, int led1, int *out, size_t cap) {
  PinLevel was[4], now[4];
  const size_t nw = boot_pins(from, was, 4);
  const size_t nn = boot_pins(to, now, 4);
  size_t n = 0;
  for (size_t i = 0; i < nw && n < cap; i++) {
    const int g = was[i].gpio;
    bool keep = g == led0 || g == led1;
    for (size_t j = 0; j < nn && !keep; j++) keep = now[j].gpio == g;
    if (!keep) out[n++] = g;
  }
  return n;
}

}  // namespace lm_board
