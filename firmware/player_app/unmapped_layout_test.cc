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
  std::printf("unmapped_layout_test: ok\n");
  return 0;
}
