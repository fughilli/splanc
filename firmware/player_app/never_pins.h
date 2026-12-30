// GPIOs no setting may ever hand to an LED strip, Ethernet, a sensor or a driver: the wires
// to the radio, USB and the flash. A lamp that drives one of them can lose its only way in,
// at every start, and nothing but a cable gets it back. set_hardware_config and
// set_ethernet_config refuse them, whatever the board list says; one stored by an earlier
// firmware is not applied (usable()), and stays stored.
//
// The P4's are exactly the PIN_SAFETY_AVOID pins of board_caps_p4.textproto, and
// firmware/netout/src/config.rs NEVER_GPIOS (tests/test_never_pins.py holds the three together).
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace lm_pins {

constexpr int32_t kNeverP4[] = {
    6,                       // the C6's IO2 (its boot straps)
    14, 15, 16, 17, 18, 19,  // SDIO to the C6: Wi-Fi and Bluetooth
    24, 25,                  // USB-Serial-JTAG
    37, 38,                  // UART0: the console, and the way to install over USB
    54,                      // the C6's reset
};
constexpr int32_t kNeverC6[] = {
    12, 13,                      // USB-Serial-JTAG
    24, 25, 26, 27, 28, 29, 30,  // the in-package flash
};

// splanc.mini: high on GPIO 15 switches the strips' supply from 5 V to 12 V, which destroys a 5 V
// strip, and nothing on the board stops it. Only its own driver (mini_board.cpp) moves it.
constexpr int kMiniSupplyGpio = 15;
// Its port switches' reset: every "ports off" of that driver ends on this wire.
constexpr int kMiniPortResetGpio = 5;
constexpr bool mini_power(int pin) { return pin == kMiniSupplyGpio || pin == kMiniPortResetGpio; }
constexpr int32_t kNeverMini[] = {
    5,                           // the port switches' reset
    15,                          // the strips' supply: 5 V or 12 V
    12, 13,                      // USB-Serial-JTAG
    24, 25, 26, 27, 28, 29, 30,  // the in-package flash
};

#if defined(CONFIG_IDF_TARGET_ESP32P4)
constexpr const int32_t (&kNever)[sizeof kNeverP4 / sizeof *kNeverP4] = kNeverP4;
#elif defined(LM_BOARD_SPLANC_MINI)
constexpr const int32_t (&kNever)[sizeof kNeverMini / sizeof *kNeverMini] = kNeverMini;
#else
constexpr const int32_t (&kNever)[sizeof kNeverC6 / sizeof *kNeverC6] = kNeverC6;
#endif

template <size_t N>
constexpr bool in(const int32_t (&pins)[N], int pin) {
  for (size_t i = 0; i < N; i++)
    if (pins[i] == pin) return true;
  return false;
}

// A pin stored by an earlier firmware: what to use at boot. Only the P4's radio pins are
// overridden: they cut the lamp off. A strip an owner has on a C6's USB pins keeps working
// (Wi-Fi and Bluetooth don't need them); such a pin can just not be chosen any more.
constexpr int usable(int pin, int fallback) {
#if defined(CONFIG_IDF_TARGET_ESP32P4)
  return in(kNeverP4, pin) ? fallback : pin;
#elif defined(LM_BOARD_SPLANC_MINI)
  return mini_power(pin) ? fallback : pin;
#else
  (void)fallback;
  return pin;
#endif
}

}  // namespace lm_pins
