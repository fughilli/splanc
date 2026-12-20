// Host test for the unmapped-strip default layout (unmapped_layout.h).
#include "firmware/player_app/unmapped_layout.h"

#include <cassert>
#include <cmath>
#include <cstdio>

int main() {
  // A stored map wins (its LED count, even when Hardware Setup configured more: LEDs
  // the map has no entry for, e.g. obstructed while mapping, stay dark); the
  // configured count only when nothing is mapped; capped at the buffer.
  assert(unmapped_shade_count(40, 60, 512) == 40);
  assert(unmapped_shade_count(300, 1, 512) == 300);
  assert(unmapped_shade_count(0, 1, 512) == 1);
  assert(unmapped_shade_count(0, 0, 512) == 0);
  assert(unmapped_shade_count(0, 900, 512) == 512);
  assert(unmapped_shade_count(700, 0, 512) == 512);
  float p[3];
  unmapped_line_pos(0, 1, p);  // a lone LED sits at the origin
  assert(p[0] == 0.0f && p[1] == 0.0f && p[2] == 0.0f);
  unmapped_line_pos(0, 5, p);
  assert(p[0] == 0.0f);
  unmapped_line_pos(4, 5, p);  // the last LED at x = 1
  assert(p[0] == 1.0f);
  unmapped_line_pos(2, 5, p);
  assert(std::fabs(p[0] - 0.5f) < 1e-6f && p[1] == 0.0f && p[2] == 0.0f);
  // The batched shade (P4, 16 LEDs per call): with no map at all, every LED gets a line
  // position, so a fresh strip lights; 40 LEDs batch as 16 + 16 + 8.
  {
    auto none = [](uint32_t, float *) { return false; };
    float b[16 * 3];
    assert(unmapped_gather_batch(0, 40, 16, true, none, b) == 16);
    assert(b[0] == 0.0f && std::fabs(b[3 * 15] - 15.0f / 39.0f) < 1e-6f);
    assert(unmapped_gather_batch(16, 40, 16, true, none, b) == 16);
    assert(unmapped_gather_batch(32, 40, 16, true, none, b) == 8);
    assert(std::fabs(b[3 * 7] - 1.0f) < 1e-6f);  // LED 39, the end of the line
    // With a map stored, an LED it has no entry for ends the batch (and stays dark).
    assert(unmapped_gather_batch(0, 40, 16, false, none, b) == 0);
    auto gap = [](uint32_t i, float *xyz) {  // LED 5 missing from the map
      if (i == 5) return false;
      xyz[0] = 2.0f, xyz[1] = 3.0f, xyz[2] = 4.0f;
      return true;
    };
    assert(unmapped_gather_batch(0, 40, 16, false, gap, b) == 5);
    assert(b[3 * 4] == 2.0f && b[3 * 4 + 2] == 4.0f);
    assert(unmapped_gather_batch(5, 40, 16, false, gap, b) == 0);
    assert(unmapped_gather_batch(6, 40, 16, false, gap, b) == 16);
  }
  std::printf("unmapped_layout_test: ok\n");
  return 0;
}
