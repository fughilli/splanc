// led_ceiling.h: nothing over the ceiling, nothing under it changed, and the hue stays.
#include "firmware/player_app/led_ceiling.h"

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <initializer_list>

int main() {
  for (int ceiling : {0, 1, 25, 64, 178, 255}) {
    for (int r = 0; r < 256; r += 3) {
      for (int g = 0; g < 256; g += 5) {
        for (int b = 0; b < 256; b += 5) {
          const uint8_t in[3] = {(uint8_t)r, (uint8_t)g, (uint8_t)b};
          const LedPx p = led_under(in, (uint32_t)ceiling);
          int m = 0;
          for (int v : in) m = v > m ? v : m;
          for (int i = 0; i < 3; i++) {
            assert(p.c[i] <= ceiling && p.c[i] <= in[i]);
            if (m <= ceiling) assert(p.c[i] == in[i]);
            else assert(abs(p.c[i] * m - in[i] * ceiling) < m);  // the same share of the brightest
          }
        }
      }
    }
  }
  std::puts("led_ceiling_test: ok");
  return 0;
}
