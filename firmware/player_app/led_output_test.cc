// Nothing brighter than the ceiling reaches the strips, whoever drew it. The LED driver itself
// (ws2812_parlio.cpp) runs here against a made-up peripheral, and the test reads the light data
// back from what that peripheral was given to send: every effect, level, pattern, blink and
// boot frame passes there (tests/test_led_output.py: nothing else in the player sends light
// data). DEMO ONLY, like the ceiling.
#include <sys/wait.h>
#include <unistd.h>

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "firmware/player_app/fake_parlio/fake_parlio.h"
#include "firmware/player_app/mini_board.h"
#include "firmware/player_app/ws2812.h"

std::vector<Wire> g_wire;
int g_data0_gpio = -1;
uint8_t *g_guard = nullptr;
static uint32_t g_ceiling = 255;
namespace mini_board {
uint32_t out_ceiling() { return g_ceiling; }
}  // namespace mini_board

static constexpr int kGpio0 = 0, kGpio1 = 1;

// The bytes on each GPIO, from the samples: three per bit, high, the bit, low.
static std::vector<uint8_t> on_gpio(int gpio) {
  std::vector<uint8_t> out;
  for (const Wire &w : g_wire) {
    const size_t lane = w.width == 2 ? (size_t)gpio : 0;
    if (w.width == 1 && w.gpio != gpio) continue;
    const size_t samples = w.bytes.size() * 8 / w.width;
    auto at = [&](size_t s) {
      const size_t bit = s * w.width + lane;
      return (w.bytes[bit / 8] >> (bit % 8)) & 1;
    };
    size_t s = 0;
    for (; s + 24 <= samples && at(s); s += 24) {
      uint8_t v = 0;
      for (size_t b = 0; b < 8; b++) {
        assert(at(s + 3 * b) && !at(s + 3 * b + 2));
        v = (uint8_t)(v << 1 | at(s + 3 * b + 1));
      }
      out.push_back(v);
    }
    const size_t end = s;
    for (; s < samples; s++) assert(!at(s));  // nothing after the last LED
    // The pause that makes the strips show the frame: 280 us for a WS2815, and we promise 300.
    assert((uint64_t)(samples - end) * 1000000 >= (uint64_t)w.hz * 300);
  }
  return out;
}

static void check(const std::vector<uint8_t> &in, uint32_t from, uint32_t n, int gpio, const uint8_t *ord) {
  const std::vector<uint8_t> out = on_gpio(gpio);
  assert(out.size() == n * 3);
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t *px = &in[(from + i) * 3];
    uint32_t m = 0;
    for (int k = 0; k < 3; k++) m = px[k] > m ? px[k] : m;
    for (int k = 0; k < 3; k++) {
      const uint8_t got = out[i * 3 + k], drawn = px[ord[k]];
      assert(got <= g_ceiling);
      assert(got == (m <= g_ceiling ? drawn : drawn * g_ceiling / m));
    }
  }
}

// The driver with a buffer for `max` LEDs.
static void run(uint32_t max) {
  assert(ws2812_init(kGpio0, kGpio1, max));
  const uint8_t grb[3] = {1, 0, 2}, rgb[3] = {0, 1, 2};
  srand(1);
  std::vector<uint8_t> in(max * 3);
  for (uint32_t ceiling : {63u, 0u, 178u, 255u}) {
    g_ceiling = ceiling;
    for (int fill = 0; fill < 3; fill++) {
      for (uint8_t &v : in) v = fill == 0 ? 255 : fill == 1 ? 20 : (uint8_t)rand();
      // One channel, the other, both side by side (even and uneven), both one after the other.
      const uint32_t counts[][2] = {{100, 0}, {0, 100}, {100, 100}, {40, 97}, {1, 100}, {150, 50}, {30, 170}, {149, 51}, {197, 3}, {102, 98}};
      for (const auto &c : counts) {
        for (const uint8_t *ord : {(const uint8_t *)nullptr, rgb}) {
          const uint8_t *want = ord ? ord : grb;
          // As the render task sends, and as the boot does.
          for (bool at_once : {false, true}) {
            g_wire.clear();
            if (at_once) {
              ws2812_show(in.data(), c[0], c[1], ord);
            } else {
              ws2812_stage(in.data(), c[0], c[1], ord);
              ws2812_send();
            }
            assert(!g_wire.empty());
            for (size_t i = 0; i < kGuard; i++) assert(g_guard[i] == 0xA5);  // stays in its buffer
            if (c[0]) check(in, 0, c[0], kGpio0, want);
            if (c[1]) check(in, c[0], c[1], kGpio1, want);
          }
        }
      }
    }
  }
  // Every way to fill the buffer with two channels: nothing past its end.
  for (uint32_t n = 1; n < max; n++) {
    ws2812_stage(in.data(), n, max - n);
    for (size_t i = 0; i < kGuard; i++) assert(g_guard[i] == 0xA5);
  }
}

int main() {
  // The driver takes its buffer once, so each size gets a process of its own. Four in a row:
  // where the rounding overflows depends on the size and on the pause.
  for (uint32_t max = 200; max < 204; max++) {
    const pid_t child = fork();
    if (child == 0) {
      run(max);
      _exit(0);
    }
    int status = 1;
    assert(child > 0 && waitpid(child, &status, 0) == child && status == 0);
  }
  std::puts("led_output_test: ok");
  return 0;
}
