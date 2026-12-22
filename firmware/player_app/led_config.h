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
#if defined(LM_BOARD_LED_BADGE)
// The LED badge (ESP32-C3): its 10x10 SK6805-EC20 matrix on GPIO8, one chain, raster
// order (LED y*10 + x from the top-left, every row left to right). GPIO20 is UART0 RX
// on the C3 and GPIO14 its SPI flash, so neither C6 default may be driven there.
#define LED_DATA_PIN 8
#define LED_DATA_PIN_2 -1
// The strip length a fresh badge starts with (no set_led_count yet), and the grid the
// unmapped layout lays it out on (unmapped_layout.h).
#define LM_DEFAULT_LED_COUNT 100
#define LM_UNMAPPED_GRID_W 10
// Output power cap (ws2812_rmt.cpp): the matrix runs straight off the 3.3 V rail with no
// current limit, against a 500 mA USB input the radio also draws from. The frame's
// channel-byte sum is held at or below this, scaling the whole frame down: at ~12 mA
// per channel at full scale (worst case for a WS2812-class part) 6375 is ~300 mA.
#define LM_LED_POWER_LIMIT_SUM 6375
#else
#define LED_DATA_PIN 20
#endif
// Second WS2812 channel (RMT ch1). A long strip splits across the two GPIOs and
// clocks out in PARALLEL — channel 0 drives the first set_led_count(0) LEDs,
// channel 1 the next set_led_count(1). Off unless channel 1 is configured
// (set_led_count(1, n)), so single-channel wiring is unaffected. GPIO14: clean on
// the C6 SuperMini (NOT strapping 4/5/8/9/15, NOT USB-JTAG 12/13, and NOT the
// SuperMini's internal SPI flash — GPIO18/19 carry that, so they're off-limits).
#if defined(LM_BOARD_LED_BADGE)
// (LED_DATA_PIN_2 above: the badge has one chain.)
#elif defined(LM_LINK)
// The P4 player (Waveshare ESP32-P4-WIFI6): GPIO14 is SDIO D0 to the on-board C6 there.
// GPIO21 has no on-board duty (board_caps_p4.textproto).
#define LED_DATA_PIN_2 21
#else
#define LED_DATA_PIN_2 14
#endif

#ifndef LM_DEFAULT_LED_COUNT
#define LM_DEFAULT_LED_COUNT 0  // unconfigured until Hardware Setup sets a count
#endif
