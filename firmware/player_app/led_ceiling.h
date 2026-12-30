// One LED under a ceiling: scaled as a whole when its brightest colour is over it, so the hue
// stays (the mapping code is read from the hue). Host-tested in led_ceiling_test.cc.
#pragma once

#include <stdint.h>

struct LedPx {
  uint8_t c[3];
};

inline __attribute__((always_inline)) LedPx led_under(const uint8_t *p, uint32_t ceiling) {
  uint32_t m = p[0] > p[1] ? p[0] : p[1];
  if (p[2] > m) m = p[2];
  if (m <= ceiling) return {{p[0], p[1], p[2]}};
  return {{(uint8_t)(p[0] * ceiling / m), (uint8_t)(p[1] * ceiling / m), (uint8_t)(p[2] * ceiling / m)}};
}
