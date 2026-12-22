// The default layout for LEDs that have no map yet: a strip wired up in Hardware Setup
// (an LED count, no camera mapping) is shaded as a straight line along x, LED i at
// x = i / (n - 1) in [0, 1] (a lone LED at 0), y = z = 0. So effects run on a fresh strip
// at once; mapping replaces it with real positions. Used by main.cpp's shade loops (per-LED
// and the P4's batched one) only
// when NO map is stored: with a map, LEDs it has no entry for (obstructed while mapping,
// not localized) stay dark, so they never disturb an effect with a made-up position.
#ifndef FIRMWARE_PLAYER_APP_UNMAPPED_LAYOUT_H_
#define FIRMWARE_PLAYER_APP_UNMAPPED_LAYOUT_H_

#include <stdint.h>

// LEDs shaded this frame: the map's when there is one, else the configured count (both
// capped at the LED buffer); 0 when neither (nothing to shade).
static inline uint32_t unmapped_shade_count(uint32_t map_len, uint32_t configured, uint32_t cap) {
  uint32_t n = map_len > 0 ? map_len : configured;
  return n > cap ? cap : n;
}

// A board whose LEDs are a fixed raster grid (LM_UNMAPPED_GRID_W columns: the LED badge's
// 10x10 matrix, LED y*W + x from the top-left, every row left to right) lays them out on
// that grid instead of a line: x = column / (W - 1), y = 1 - row / (rows - 1) (+Y up, so
// the top row is y = 1), both in [0, 1], z = 0.
#ifndef LM_UNMAPPED_GRID_W
#define LM_UNMAPPED_GRID_W 0
#endif

static inline void unmapped_line_pos(uint32_t i, uint32_t n, float xyz[3]) {
#if LM_UNMAPPED_GRID_W > 1
  const uint32_t w = LM_UNMAPPED_GRID_W;
  if (n > w) {
    const uint32_t rows = (n + w - 1) / w;
    xyz[0] = (float)(i % w) / (float)(w - 1);
    xyz[1] = 1.0f - (float)(i / w) / (float)(rows - 1);
    xyz[2] = 0.0f;
    return;
  }
#endif
  xyz[0] = n > 1 ? (float)i / (float)(n - 1) : 0.0f;
  xyz[1] = 0.0f;
  xyz[2] = 0.0f;
}

// One batch of consecutive LEDs for a batched shade (the P4 shades 16 per call): from LED
// `i0`, up to `max_m` LEDs (and not past `n`), each placed at its map position
// (`map_led(i, xyz)` true) or, when NO map is stored (`unmapped`), on the straight line.
// Stops at the first LED with no position (a mapped fixture's unmapped LED: it stays
// dark). Fills xyz[3 * k] for each and returns how many; 0 = LED i0 has no position.
template <typename MapLed>
static inline uint32_t unmapped_gather_batch(uint32_t i0, uint32_t n, uint32_t max_m, bool unmapped,
                                             MapLed map_led, float *xyz) {
  uint32_t m = 0;
  while (m < max_m && i0 + m < n) {
    if (!map_led(i0 + m, &xyz[3 * m])) {
      if (!unmapped) break;
      unmapped_line_pos(i0 + m, n, &xyz[3 * m]);
    }
    m++;
  }
  return m;
}

#endif  // FIRMWARE_PLAYER_APP_UNMAPPED_LAYOUT_H_
