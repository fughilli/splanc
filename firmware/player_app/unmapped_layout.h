// The default layout for LEDs that have no map yet: a strip wired up in Hardware Setup
// (an LED count, no camera mapping) is shaded as a straight line along x, LED i at
// x = i / (n - 1) in [0, 1] (a lone LED at 0), y = z = 0. So effects run on a fresh strip
// at once; mapping replaces it with real positions. Used by main.cpp's shade loop only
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

static inline void unmapped_line_pos(uint32_t i, uint32_t n, float xyz[3]) {
  xyz[0] = n > 1 ? (float)i / (float)(n - 1) : 0.0f;
  xyz[1] = 0.0f;
  xyz[2] = 0.0f;
}

#endif  // FIRMWARE_PLAYER_APP_UNMAPPED_LAYOUT_H_
