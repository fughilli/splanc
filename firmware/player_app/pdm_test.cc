// Host test for the low-brightness temporal dithering (pdm.h): the sigma-delta keeps a
// sub-code level's average exactly, never exceeds 255, the animation rate tapers to 0,
// the dither period follows the strip's wire time, and a fraction whose pulses would
// repeat slower than kMinPulseHz is rounded instead of blinking.
#include "firmware/player_app/pdm.h"

#include <cassert>
#include <cmath>
#include <cstdio>

static double average(uint16_t v, uint32_t scale, int frames) {
  uint8_t err = 0;
  uint64_t sum = 0;
  for (int f = 0; f < frames; f++) sum += pdm::step(v, scale, err);
  return (double)sum / frames;
}

int main() {
  // Full scale: exact codes, no carry.
  uint8_t e = 0;
  assert(pdm::step(255 << 8, 65536, e) == 255 && e == 0);
  assert(pdm::step(0, 65536, e) == 0 && e == 0);
  // A level of 0.3 codes (77/256): lit ~30% of frames, the average exact over time.
  assert(std::fabs(average(77, 65536, 2560) - 77.0 / 256.0) < 1e-3);
  // Below one code the plain 8-bit path would be black; dithering keeps it.
  assert(average(40, 65536, 2560) > 0.15);
  // The scale applies before the carry: content 200 codes at 1/400 brightness = 0.5 code.
  assert(std::fabs(average(200 << 8, 65536 / 400, 4096) - 0.5) < 0.01);
  // Never past 255, whatever the carry.
  e = 255;
  assert(pdm::step(65535, 65536, e) == 255);
  // The whole-frame helper matches per-channel steps.
  const uint16_t content[6] = {0, 77, 65535, 128, 1 << 8, 3000};
  uint8_t err[6] = {0}, out[6];
  pdm::quantize(content, err, out, 6, 65536);
  assert(out[0] == 0 && out[2] == 255 && out[4] == 1);

  // The animation rate: full above kHi, still at and below kLo, smooth and monotonic.
  assert(pdm::anim_rate(1.0f) == 1.0f);
  assert(pdm::anim_rate(pdm::kHi) == 1.0f);
  assert(pdm::anim_rate(pdm::kLo) == 0.0f);
  assert(pdm::anim_rate(0.0f) == 0.0f);
  float last = 0.0f;
  for (int i = 0; i <= 100; i++) {
    float r = pdm::anim_rate(pdm::kLo + (pdm::kHi - pdm::kLo) * i / 100.0f);
    assert(r >= last);
    last = r;
  }

  // The dither period: one LED is the 1 ms tick; 256 LEDs is the wire (7.37 ms + latch).
  assert(pdm::frame_period_us(1) == 1000);
  assert(pdm::frame_period_us(256) == (256 * 288 + 9) / 10 + 300);
  // A tiny effect fits a short strip's period; a heavy one doesn't.
  assert(pdm::effect_fits(200, 1));
  assert(!pdm::effect_fits(5000, 1));
  // The pulse-rate guard (kMinPulseHz): a fraction dithers only when its pulses repeat
  // fast enough to read as a steady level.
  const uint32_t frac01 = 26;  // 0.1 code
  // A short strip at its ~1 kHz maximum rate: 0.1 code pulses at ~100 Hz and dithers.
  const uint32_t short_us = pdm::frame_period_us(1);  // 1 ms
  assert(pdm::pulse_hz_x256(frac01, short_us) >= (uint64_t)pdm::kMinPulseHz * 256);
  assert(pdm::dithers(frac01, pdm::min_dither_fraction(short_us)));
  // A 1,024-LED channel at ~33 Hz: 0.1 code would pulse at ~3 Hz, so it is rounded.
  const uint32_t long_us = pdm::frame_period_us(1024);
  assert(long_us > 29000 && long_us < 31000);  // ~33 Hz
  assert(pdm::pulse_hz_x256(frac01, long_us) < (uint64_t)pdm::kMinPulseHz * 256);
  const uint32_t long_min = pdm::min_dither_fraction(long_us);
  assert(!pdm::dithers(frac01, long_min));
  // Even a half-code fraction (pulses at frame_rate / 2 ~ 17 Hz) doesn't dither there.
  assert(!pdm::dithers(128, long_min));
  // The minority side counts: 0.9 code darkens one frame in 10, same rate as 0.1.
  assert(pdm::minority(256 - frac01) == frac01);
  assert(pdm::dithers(256 - frac01, pdm::min_dither_fraction(short_us)));
  assert(!pdm::dithers(256 - frac01, long_min));
  // An exact code never dithers (nothing to pulse).
  assert(!pdm::dithers(0, 0));
  // Rounded channels are steady: the long strip shows the same code every frame and
  // carries nothing; 0.1 code rounds to black, 0.6 code to 1, 3.1 codes to 3.
  {
    uint8_t er = 0;
    for (int f = 0; f < 100; f++) {
      assert(pdm::step(frac01, 65536, er, long_min) == 0 && er == 0);
      assert(pdm::step(154, 65536, er, long_min) == 1 && er == 0);
      assert(pdm::step((3 << 8) + frac01, 65536, er, long_min) == 3 && er == 0);
    }
    assert(pdm::step(65535, 65536, er, long_min) == 255);
  }
  // The same level on the short strip dithers and keeps its average.
  {
    uint8_t er = 0;
    const uint32_t mf = pdm::min_dither_fraction(short_us);
    uint64_t sum = 0;
    for (int f = 0; f < 2560; f++) sum += pdm::step(frac01, 65536, er, mf);
    assert(std::fabs((double)sum / 2560 - frac01 / 256.0) < 1e-3);
  }
  // A whole frame on the long strip: the 0.1-code channel rounds, an exact code stays.
  {
    const uint16_t c[3] = {(uint16_t)frac01, 5 << 8, 65535};
    uint8_t er[3] = {7, 7, 7}, o[3];
    pdm::quantize(c, er, o, 3, 65536, long_min);
    assert(o[0] == 0 && o[1] == 5 && o[2] == 255);
  }

  std::printf("pdm_test: ok\n");
  return 0;
}
