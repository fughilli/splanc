// Low-brightness temporal dithering (pulse-density modulation) for the LED output.
//
// An 8-bit WS2812 channel has a quantization floor: a fade toward black steps through
// the last few codes visibly, and a dim colour loses its hue once a channel rounds to 0
// or 1. The player keeps each LED's colour-corrected content at 16 bits (the gamma LUT
// in 16 bits, brightness x power level in Q16) and turns it into 8-bit codes with a
// first-order sigma-delta per channel: the remainder below one code carries to the
// next frame, so a level of 0.3 codes lights 3 frames in 10. At the strip's maximum
// frame rate (a short strip: ~1 kHz) that duty cycle reads as a steady sub-LSB level.
// A long strip re-dithers slower (~33 Hz at 1,024 LEDs), where a small fraction would
// blink instead; a channel whose pulses would come slower than kMinPulseHz is rounded.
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

// The slowest dither pulse rate allowed (Hz). A first-order sigma-delta at a sub-code
// fraction f lights (or, near the next code, darkens) one frame in 1/f: its pulses repeat
// at frame_rate x f. Below ~100 Hz that reads as a blink rather than a steady level (a
// 1,024-LED channel re-dithers at ~33 Hz, so f = 0.1 code would blink at ~3 Hz).
constexpr uint32_t kMinPulseHz = 100;

// The minority fraction (1/256 codes) of a level's sub-code part: the distance to the
// nearer whole code, i.e. how often the minority output (the extra code, or its absence)
// comes up. 0 = an exact code, no pulses at all.
static inline uint32_t minority(uint32_t frac) {
  frac &= 0xFF;
  return frac < 256 - frac ? frac : 256 - frac;
}

// The worst-case pulse rate (Hz, x256 to stay integral) of a sub-code fraction `frac`
// (1/256 codes) dithered at one frame per `frame_us`: frame_rate x minority(frac).
static inline uint64_t pulse_hz_x256(uint32_t frac, uint32_t frame_us) {
  if (frame_us == 0) frame_us = 1;
  return (uint64_t)minority(frac) * 1000000u / frame_us;
}

// The smallest minority fraction (1/256 codes) that still pulses at >= `min_pulse_hz` at
// one frame per `frame_us`; a channel whose fraction is below it is rounded, not
// dithered. 0 when every fraction may dither; above 128 (frames slower than
// 2 x min_pulse_hz) nothing dithers.
static inline uint32_t min_dither_fraction(uint32_t frame_us,
                                           uint32_t min_pulse_hz = kMinPulseHz) {
  const uint64_t need = (uint64_t)min_pulse_hz * 256u * frame_us;
  return (uint32_t)((need + 999999u) / 1000000u);
}

// Whether a channel at sub-code fraction `frac` dithers given `min_frac`
// (min_dither_fraction): its pulses are fast enough to read as a steady level.
static inline bool dithers(uint32_t frac, uint32_t min_frac) {
  const uint32_t m = minority(frac);
  return m != 0 && m >= min_frac;
}

// One channel: 16-bit content `v` (0..65535) scaled by `scale_q16` (0..65536), plus the
// carried remainder `err`, to an 8-bit code. The remainder below one code (the low 8
// bits of the 8.8 sum) carries to the next frame. A level whose fraction would pulse
// slower than the min_frac limit (min_dither_fraction) is rounded to the nearest code
// instead and its carry dropped: steady, never a visible low-frequency blink.
static inline uint8_t step(uint16_t v, uint32_t scale_q16, uint8_t &err, uint32_t min_frac = 0) {
  const uint32_t x = (uint32_t)(((uint64_t)v * scale_q16) >> 16);  // 0..65535 (8.8 fixed)
  if (min_frac != 0 && !dithers(x, min_frac)) {
    err = 0;
    const uint32_t r = (x + 128u) >> 8;
    return (uint8_t)(r > 255 ? 255 : r);
  }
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
// the 8-bit output. `min_frac` (min_dither_fraction of the frame period) rounds the
// channels whose dither would pulse too slowly.
static inline void quantize(const uint16_t *content, uint8_t *err, uint8_t *out, size_t n,
                            uint32_t scale_q16, uint32_t min_frac = 0) {
  for (size_t i = 0; i < n; i++) out[i] = step(content[i], scale_q16, err[i], min_frac);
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
