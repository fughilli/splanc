// The one LED the loader shows its state on (docs/design/ota.md "The loader's LED"): dim
// white, so it needs no color order. Slow blinking: no firmware here, waiting for you.
// Steady: receiving it. With an intact app the LEDs stay as they are. Pure, host-tested.
#pragma once

#include <stdint.h>

#include "firmware/player_app/board_id.h"
#include "firmware/player_app/never_pins.h"

namespace lm_loader {

constexpr uint8_t kLedLevel = 12;  // of 255
constexpr uint32_t kLedBlinkMs = 1000;

struct LedInputs {
  bool app_intact;
  uint32_t start;  // which start in a row this is: after a bad one, nothing optional runs
  bool stored;     // the app stored LED pins
  int pin;         // ... the first one
  lm_board::Board board;
};

// The pin to use, or -1: no LED.
inline int led_pin(const LedInputs &i) {
  if (i.app_intact || i.start != 1 || !i.stored) return -1;
  if (i.pin < 0 || i.pin > 23) return -1;  // a C6 has 0..30, the flash is on 24..30
  if (lm_pins::in(lm_pins::kNeverC6, i.pin) || lm_board::gpio_reserved(i.board, i.pin)) return -1;
  return i.pin;
}

inline uint8_t led_level(bool receiving, uint32_t now_ms) {
  return receiving || now_ms / kLedBlinkMs % 2 == 0 ? kLedLevel : 0;
}

}  // namespace lm_loader
