// The latch (reset) low after every frame, in ticks of the clock that times it.
#pragma once

#include <cstdint>

// WS2812B-V5, WS2813 and WS2815 need 280 us; firmware/fps LATCH_US budgets 300.
constexpr uint32_t kWs2812LatchUs = 300;

// Rounded up, and multiplied before it is divided: 2.5 MHz is not a whole number of ticks per us.
constexpr uint32_t ws2812_latch_ticks(uint32_t hz) {
  return static_cast<uint32_t>((uint64_t{hz} * kWs2812LatchUs + 999999) / 1000000);
}
