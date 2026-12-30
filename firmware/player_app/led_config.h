// LED strip wiring for the player app — a led_mapper-LOCAL design choice,
// deliberately not in the vendored @embedded module (whose libs/pins default
// of GPIO8 = the DevKitC-1 onboard LED is right for its own demos; upstream
// shouldn't carry our board wiring).
//
// LED_DATA_PIN drives WS2812 clockless output via the C6 RMT peripheral —
// any output-capable GPIO is hardware-accelerated (the GPIO matrix routes
// RMT anywhere), so this is purely a wiring choice. GPIO20 is a clean
// general-purpose C6 pin: not a strapping pin (4/5/8/9/15), not USB-JTAG
// (12/13), not SPI-flash.
#pragma once

// Default code-book LED count — the fallback until start_mapping / set_led_count
// override it, and the value advertised in `welcome` that the phone uses to
// prefill its LED-count field. Derived from the LED-cap SSOT (main.cpp kMaxLeds
// is the same LM_MAX_LEDS) so the firmware advertises its full capacity.
// LM_MAX_LEDS is injected by the build (//firmware/player_app:led_caps.bzl).
#ifndef LM_MAX_LEDS
#error "LM_MAX_LEDS must be defined by the build — see //firmware/player_app:led_caps.bzl"
#endif
#define NUM_LEDS LM_MAX_LEDS
#if defined(LM_BOARD_SPLANC_MINI)
// splanc.mini (hardware/splanc.mini): LED port data on IO0 (CN1) and IO1 (CN2),
// through the 5 V level shifter. GPIO20 there is the T5848 mic I2S data INPUT
// (driven by an SN74LVC1T45), so the SuperMini default below must not be used.
#define LED_DATA_PIN 0
#define LED_DATA_PIN_2 1
#else
#define LED_DATA_PIN 20
#endif
// Second WS2812 channel (RMT ch1). A long strip splits across the two GPIOs and
// clocks out in PARALLEL — channel 0 drives the first set_led_count(0) LEDs,
// channel 1 the next set_led_count(1). Off unless channel 1 is configured
// (set_led_count(1, n)), so single-channel wiring is unaffected. GPIO14: clean on
// the C6 SuperMini (NOT strapping 4/5/8/9/15, NOT USB-JTAG 12/13, and NOT the
// SuperMini's internal SPI flash — GPIO18/19 carry that, so they're off-limits).
#if defined(LM_BOARD_SPLANC_MINI)
// LED_DATA_PIN_2 set with LED_DATA_PIN above.
#elif defined(LM_LINK)
// The P4 player (Waveshare ESP32-P4-WIFI6): GPIO14 is SDIO D0 to the on-board C6 there.
// GPIO21 has no on-board duty (board_caps_p4.textproto).
#define LED_DATA_PIN_2 21
#elif defined(LM_CHIP_ESP32C3)
// The ESP32-C3: GPIO12-17 are its SPI flash pins (wired to the in-package flash on the
// C3FH4/FN4), and GPIO14 is the flash's chip select (SPICS0). Driving it from RMT at
// boot cuts the CPU off from flash: the next cache miss fetches garbage, faults, and
// the device boot-loops on the interrupt watchdog. GPIO10 has no strapping, flash or
// USB duty on the C3.
#define LED_DATA_PIN_2 10
#else
#define LED_DATA_PIN_2 14
#endif
