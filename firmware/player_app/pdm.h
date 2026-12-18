// Low-brightness temporal dithering (pulse-density modulation) for the LED output.
//
// An 8-bit WS2812 channel has a quantization floor: a fade toward black steps through
// the last few codes visibly, and a dim colour loses its hue once a channel rounds to 0
// or 1. The player keeps each LED's colour-corrected content at 16 bits (the gamma LUT
// in 16 bits, brightness x power level in Q16) and turns it into 8-bit codes with a
// first-order sigma-delta per channel: the remainder below one code carries to the
// next frame, so a level of 0.3 codes lights 3 frames in 10. At the strip's maximum
// frame rate (a short strip: ~1 kHz) that duty cycle reads as a steady sub-LSB level.
//
// Dithering at a high rate needs CPU the effect may be using. So as the brightness
// falls the animation slows (anim_rate: 1 above kHi, smoothstep down to 0 at kLo), and
// below kLo the image is still: the player stops update()/shade() and only re-dithers
// and retransmits the last 16-bit frame, tapering it to black. An effect cheap enough
// to fit the dither period keeps animating at full speed (the player decides; see
// main.cpp render_once). Pure functions, host-tested (pdm_test.cc).
#ifndef FIRMWARE_PLAYER_APP_PDM_H_
#define FIRMWARE_PLAYER_APP_PDM_H_

#include <stddef.h>
#include <stdint.h>

namespace pdm {

// The brightness (brightness x power level, 0..1) below which the image is held still
// and only dithered, and above which the animation runs at full rate.
constexpr float kLo = 0.04f;
constexpr float kHi = 0.20f;

// One channel: 16-bit content `v` (0..65535) scaled by `scale_q16` (0..65536), plus the
// carried remainder `err`, to an 8-bit code. The remainder below one code (the low 8
// bits of the 8.8 sum) carries to the next frame.
static inline uint8_t step(uint16_t v, uint32_t scale_q16, uint8_t &err) {
  const uint32_t x = (uint32_t)(((uint64_t)v * scale_q16) >> 16);  // 0..65535 (8.8 fixed)
  uint32_t s = x + err;
  uint32_t out = s >> 8;
  if (out > 255) {
    out = 255;
    s = (255u << 8) | (s & 0xFF);
  }
  err = (uint8_t)(s & 0xFF);
  return (uint8_t)out;
}

// A frame: `n` channel values (3 per LED) of 16-bit content, their carried remainders,
// the 8-bit output.
static inline void quantize(const uint16_t *content, uint8_t *err, uint8_t *out, size_t n,
                            uint32_t scale_q16) {
  for (size_t i = 0; i < n; i++) out[i] = step(content[i], scale_q16, err[i]);
}

// The brightness (0..1) of a Q16 scale.
static inline float brightness(uint32_t scale_q16) { return (float)scale_q16 / 65536.0f; }

// The animation rate (0..1) at brightness `b`: 1 at or above `hi`, 0 at or below `lo`,
// smoothstep between, so a fade slows the effect smoothly until it is still.
static inline float anim_rate(float b, float lo = kLo, float hi = kHi) {
  if (b >= hi) return 1.0f;
  if (b <= lo) return 0.0f;
  const float x = (b - lo) / (hi - lo);
  return x * x * (3.0f - 2.0f * x);
}

// The shortest output frame period (us) the strip allows: the longest channel's wire
// time (28.8 us per WS2812 LED) plus the latch, never below `floor_us` (the scheduler
// tick: a frame per tick at most).
static inline uint32_t frame_period_us(uint32_t longest_channel_leds, uint32_t latch_us = 300,
                                       uint32_t floor_us = 1000) {
  const uint32_t wire = (longest_channel_leds * 288u + 9u) / 10u + latch_us;
  return wire > floor_us ? wire : floor_us;
}

// Whether an effect frame of `effect_us` (update + shade) fits the dither period at the
// strip's maximum rate: then it keeps animating at full speed while dithering.
static inline bool effect_fits(uint32_t effect_us, uint32_t longest_channel_leds,
                               uint32_t latch_us = 300, uint32_t floor_us = 1000) {
  const uint32_t wire = (longest_channel_leds * 288u + 9u) / 10u + latch_us;
  return effect_us + wire <= frame_period_us(longest_channel_leds, latch_us, floor_us);
}

}  // namespace pdm

#endif  // FIRMWARE_PLAYER_APP_PDM_H_
