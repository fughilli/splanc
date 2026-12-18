// Host test for the low-brightness temporal dithering (pdm.h): the sigma-delta keeps a
// sub-code level's average exactly, never exceeds 255, the animation rate tapers to 0,
// and the dither period follows the strip's wire time.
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
  std::printf("pdm_test: ok\n");
  return 0;
}
