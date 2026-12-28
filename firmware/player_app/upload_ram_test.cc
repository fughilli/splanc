// Host tests for the RAM upload reassembly (upload_ram.h): sized to what arrived, and a
// window that can't be held is answered at once.
#include "firmware/player_app/upload_ram.h"

#include <cassert>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "rr_case.h"

using lm_upload_ram::Hooks;
using lm_upload_ram::Out;
using lm_upload_ram::State;
using lm_upload_ram::window;

// A heap whose largest block is `g_largest` bytes; counts what is live.
static size_t g_largest = 1u << 20;
static long g_live = 0, g_peak_ask = 0;
static void *t_realloc(void *p, size_t n) {
  if ((long)n > g_peak_ask) g_peak_ask = (long)n;
  if (n > g_largest) return nullptr;
  if (p == nullptr) g_live++;
  return realloc(p, n);
}
static void t_free(void *p) {
  g_live--;
  free(p);
}
static const Hooks H{t_realloc, t_free};
static const size_t kMax = 4608;

static std::vector<uint8_t> bytes(size_t n, uint8_t seed) {
  std::vector<uint8_t> v(n);
  for (size_t i = 0; i < n; i++) v[i] = (uint8_t)(seed + i);
  return v;
}

// A 1,967 B effect in 1 KB windows needs 1,967 B in one piece, never the 4,608 B cap: it goes
// through with a 4,020 B largest block (the 580+580 refusal).
static void test_sized_to_the_upload() {
  g_largest = 4020;
  g_peak_ask = 0;
  State s;
  auto f = bytes(1967, 7);
  assert(window(s, H, 7, 0, false, 2, f.data(), 1024, kMax) == Out::kAck);
  assert(window(s, H, 7, 1, true, 2, f.data() + 1024, 943, kMax) == Out::kDone);
  assert(s.total == 1967);
  assert(g_peak_ask == 1967);
  uint8_t *b = lm_upload_ram::take(s);
  assert(memcmp(b, f.data(), 1967) == 0);
  t_free(b);
  assert(g_live == 0);
  g_largest = 1u << 20;
}

// No heap for the first window: answered (no_memory), not dropped; the client's further
// windows in flight get no reply; the next upload starts clean.
static void test_no_memory_is_answered() {
  g_largest = 512;
  State s;
  auto f = bytes(3000, 1);
  assert(window(s, H, 9, 0, false, 2, f.data(), 1024, kMax) == Out::kNoMemory);
  assert(window(s, H, 9, 1, false, 2, f.data() + 1024, 1024, kMax) == Out::kIgnore);
  assert(window(s, H, 9, 2, true, 2, f.data() + 2048, 952, kMax) == Out::kIgnore);
  assert(g_live == 0);
  g_largest = 1u << 20;
  assert(window(s, H, 10, 0, true, 2, f.data(), 600, kMax) == Out::kDone);
  t_free(lm_upload_ram::take(s));
  assert(g_live == 0);
}

// Room for the first window, none to grow: answered at the window that doesn't fit, its
// buffer freed.
static void test_no_memory_mid_upload() {
  g_largest = 1500;
  State s;
  auto f = bytes(3000, 2);
  assert(window(s, H, 3, 0, false, 2, f.data(), 1024, kMax) == Out::kAck);
  assert(window(s, H, 3, 1, false, 2, f.data() + 1024, 1024, kMax) == Out::kNoMemory);
  assert(window(s, H, 3, 2, true, 2, f.data() + 2048, 952, kMax) == Out::kIgnore);
  assert(g_live == 0);
  g_largest = 1u << 20;
}

// Over the cap: effect_too_large, as before; out of order: dropped (a protocol error).
static void test_too_large_and_out_of_order() {
  State s;
  auto f = bytes(6000, 3);
  assert(window(s, H, 4, 0, false, 2, f.data(), 4096, kMax) == Out::kAck);
  assert(window(s, H, 4, 1, false, 2, f.data() + 4096, 1024, kMax) == Out::kTooLarge);
  assert(window(s, H, 4, 2, true, 2, f.data(), 10, kMax) == Out::kIgnore);
  assert(g_live == 0);
  assert(window(s, H, 5, 0, false, 3, f.data(), 100, kMax) == Out::kAck);
  assert(window(s, H, 5, 2, true, 3, f.data(), 100, kMax) == Out::kDrop);
  assert(g_live == 0);
  assert(window(s, H, 6, 1, true, 3, f.data(), 100, kMax) == Out::kDrop);  // nothing open
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "upload_ram",
                      {
      {"sized_to_the_upload", test_sized_to_the_upload},
      {"no_memory_is_answered", test_no_memory_is_answered},
      {"no_memory_mid_upload", test_no_memory_mid_upload},
      {"too_large_and_out_of_order", test_too_large_and_out_of_order},
  });
}
