// Host tests for the LED setups that may turn the mesh on (mesh_led_limit.h).
#include "firmware/player_app/mesh_led_limit.h"

#include <cassert>

#include "rr_case.h"

// main.cpp's buffers for a setup: at least 512 LEDs, the 1.19.5 transmit buffer twice the
// longer output (2048 at most).
static bool on(uint32_t c0, uint32_t c1) {
  const uint32_t cap = c0 + c1 > 512 ? c0 + c1 : 512;
  uint32_t tx = 2 * (c0 > c1 ? c0 : c1);
  if (tx < cap) tx = cap;
  if (tx > 2048) tx = 2048;
  return lm_mesh_led_limit::fits(cap, tx);
}

static void test_one_output() {
  for (uint32_t n : {0u, 300u, 512u, 548u, 583u, 640u, 880u, 895u, 905u, 915u}) assert(on(n, 0) && on(0, n));
  for (uint32_t n : {916u, 930u, 1000u, 1024u}) assert(!on(n, 0) && !on(0, n));
}

// Every setup measured on 1.19.5 boards (mesh on or off there).
static void test_as_measured_on_1195() {
  assert(on(300, 300) && on(480, 480) && on(570, 480) && on(570, 570) && on(580, 580) && on(662, 300) && on(590, 0));
  assert(!on(590, 590) && !on(480, 662) && !on(662, 662) && !on(300, 1024) && !on(1024, 1024) && !on(1024, 0));
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_led_limit",
                      {
                          {"one_output", test_one_output},
                          {"as_measured_on_1195", test_as_measured_on_1195},
                      });
}
