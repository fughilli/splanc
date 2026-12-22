// Host test for the raster-grid default layout (unmapped_layout.h with
// LM_UNMAPPED_GRID_W, the LED badge's 10x10 matrix: LED y*10 + x from the top-left).
#include "firmware/player_app/unmapped_layout.h"

#include <cassert>
#include <cmath>
#include <cstdio>

static bool near(float a, float b) { return std::fabs(a - b) < 1e-6f; }

int main() {
  static_assert(LM_UNMAPPED_GRID_W == 10, "built with the badge's grid width");
  float p[3];
  unmapped_line_pos(0, 100, p);  // top-left
  assert(near(p[0], 0.0f) && near(p[1], 1.0f) && p[2] == 0.0f);
  unmapped_line_pos(9, 100, p);  // top-right
  assert(near(p[0], 1.0f) && near(p[1], 1.0f));
  unmapped_line_pos(90, 100, p);  // bottom-left
  assert(near(p[0], 0.0f) && near(p[1], 0.0f));
  unmapped_line_pos(99, 100, p);  // bottom-right
  assert(near(p[0], 1.0f) && near(p[1], 0.0f));
  unmapped_line_pos(23, 100, p);  // row 2, column 3 (raster, not serpentine)
  assert(near(p[0], 3.0f / 9.0f) && near(p[1], 1.0f - 2.0f / 9.0f));
  // A strip no longer than one row is still a line.
  unmapped_line_pos(4, 5, p);
  assert(near(p[0], 1.0f) && p[1] == 0.0f);
  std::printf("unmapped_layout_grid_test: OK\n");
  return 0;
}
