// Host tests for the RAM upload reassembly (upload_ram.h): the frame's own size, taken once
// from its first window, and a window that can't be held is answered at once.
#include "firmware/player_app/upload_ram.h"

#include <cassert>
#include <cstdlib>
#include <cstring>
#include <map>
#include <vector>

#include "rr_case.h"

using lm_upload_ram::Hooks;
using lm_upload_ram::Out;
using lm_upload_ram::State;
using lm_upload_ram::window;

// A heap whose largest block is `g_largest` bytes and which never extends a block in place
// (the worst case: realloc = a new block, copy, free the old), counting the bytes live at once.
static size_t g_largest = 1u << 20;
static long g_live = 0, g_peak = 0, g_allocs = 0;
static std::map<void *, size_t> g_size;
static void *t_realloc(void *p, size_t n) {
  if (n > g_largest) return nullptr;
  void *q = malloc(n);
  g_allocs++;
  g_live += (long)n;
  if (g_live > g_peak) g_peak = g_live;
  if (p != nullptr) {
    memcpy(q, p, g_size[p] < n ? g_size[p] : n);
    g_live -= (long)g_size[p];
    g_size.erase(p);
    free(p);
  }
  g_size[q] = n;
  return q;
}
static void t_free(void *p) {
  g_live -= (long)g_size[p];
  g_size.erase(p);
  free(p);
}
static const Hooks H{t_realloc, t_free, nullptr, nullptr};  // no stage: the heap path
// The stage (main.cpp: the FX aux region), free or taken.
static uint8_t g_stage[8192];
static bool g_stage_taken = false;
static uint8_t *t_stage(size_t n) {
  if (g_stage_taken || n > sizeof g_stage) return nullptr;
  g_stage_taken = true;
  return g_stage;
}
static void t_unstage() { g_stage_taken = false; }
static const Hooks HS{t_realloc, t_free, t_stage, t_unstage};
static const size_t kMax = 4608;  // main.cpp kRxCap on the C6: LM_FX_MAX_BYTES + 512

static void reset_heap(size_t largest) {
  g_largest = largest;
  g_peak = g_live;
  g_allocs = 0;
}

// An encoded frame of `total` bytes, as a client sends it: ClientMessage { submit_effect (21)
// = <len> bytes }: key 0xAA 0x01, the length varint, then the field.
static std::vector<uint8_t> frame(size_t total) {
  std::vector<uint8_t> v = {0xAA, 0x01};
  size_t body = total - 2 - (total - 2 > 129 ? 2 : 1);
  size_t x = body;
  while (x >= 0x80) {
    v.push_back((uint8_t)(x | 0x80));
    x >>= 7;
  }
  v.push_back((uint8_t)x);
  while (v.size() < total) v.push_back((uint8_t)v.size());
  assert(v.size() == total && lm_upload_ram::frame_len(v.data(), v.size()) == total);
  return v;
}

// Sends `f` in `win`-byte windows; the last result.
static Out send_h(State &s, const Hooks &h, uint32_t id, const std::vector<uint8_t> &f, size_t win) {
  Out o = Out::kAck;
  for (size_t off = 0, seq = 0; off < f.size(); off += win, seq++) {
    const size_t n = f.size() - off < win ? f.size() - off : win;
    o = window(s, h, id, (uint32_t)seq, off + n == f.size(), 2, f.data() + off, n, kMax);
    if (o != Out::kAck) return o;
  }
  return o;
}
static Out send(State &s, uint32_t id, const std::vector<uint8_t> &f, size_t win) { return send_h(s, H, id, f, win); }

// The 580+580 case: a 1,967 B effect with a 4,020 B largest block goes through, taking
// exactly 1,967 B once (one allocation: the peak is the frame, not the 4,608 B cap).
static void test_sized_to_the_upload() {
  reset_heap(4020);
  State s;
  auto f = frame(1967);
  assert(send(s, 7, f, 1024) == Out::kDone);
  assert(s.total == 1967);
  assert(g_allocs == 1);
  assert(g_peak - 0 == 1967);
  assert(memcmp(s.buf, f.data(), 1967) == 0);
  lm_upload_ram::release(s, H);
  assert(g_live == 0);
}

// The largest permitted effect (the whole 4,608 B cap) in 1 KB windows needs 4,608 B in one
// piece, once: never old + new at the same time.
static void test_largest_effect_peak_is_its_size() {
  reset_heap(4608);
  State s;
  auto f = frame(kMax);
  assert(send(s, 8, f, 1024) == Out::kDone);
  assert(g_allocs == 1 && g_peak == (long)kMax);
  lm_upload_ram::release(s, H);
  // Over Bluetooth's smaller windows the same.
  reset_heap(4608);
  assert(send(s, 9, f, 180) == Out::kDone);
  assert(g_allocs == 1 && g_peak == (long)kMax);
  lm_upload_ram::release(s, H);
  assert(g_live == 0);
}

// What growing window by window would cost: a first window too short for the key and length
// (2 bytes) falls back to growing, and on a heap that can't extend in place the peak is the
// old and the new buffer together. (Kept as the fallback only.)
static void test_growing_fallback_costs_old_plus_new() {
  reset_heap(1u << 20);
  State s;
  auto f = frame(3000);
  assert(window(s, H, 11, 0, false, 2, f.data(), 2, kMax) == Out::kAck);
  assert(window(s, H, 11, 1, false, 2, f.data() + 2, 1500, kMax) == Out::kAck);
  assert(window(s, H, 11, 2, true, 2, f.data() + 1502, 1498, kMax) == Out::kDone);
  assert(g_allocs == 3);
  assert(g_peak == 1502 + 3000);  // old + new during the last copy
  lm_upload_ram::release(s, H);
  assert(g_live == 0);
}

// The largest effect with a 4,020 B largest block: refused at the first window, answered
// (no_memory), nothing held; its windows in flight get no reply; the next upload starts clean.
static void test_no_memory_is_answered() {
  reset_heap(4020);
  State s;
  auto f = frame(kMax);
  assert(window(s, H, 12, 0, false, 2, f.data(), 1024, kMax) == Out::kNoMemory);
  // Every later window of it is answered the same (a client that sends on must not wait).
  assert(window(s, H, 12, 1, false, 2, f.data() + 1024, 1024, kMax) == Out::kRefused);
  assert(s.refused == Out::kNoMemory);
  assert(window(s, H, 12, 4, true, 2, f.data() + 4096, 512, kMax) == Out::kRefused);
  assert(g_live == 0);
  reset_heap(1u << 20);
  assert(send(s, 13, frame(600), 1024) == Out::kDone);
  lm_upload_ram::release(s, H);
  assert(g_live == 0);
}

// A frame whose first bytes say it is over the cap: effect_too_large at once; one that grows
// past what it declared is grown (never written past its buffer); out of order is a drop.
static void test_too_large_and_out_of_order() {
  reset_heap(1u << 20);
  State s;
  auto big = frame(6000);
  assert(window(s, H, 4, 0, false, 2, big.data(), 1024, kMax) == Out::kTooLarge);
  assert(window(s, H, 4, 1, false, 2, big.data() + 1024, 1024, kMax) == Out::kRefused);
  assert(s.refused == Out::kTooLarge);
  assert(g_live == 0);
  auto small = frame(500);
  std::vector<uint8_t> longer(small);
  longer.resize(900, 0x55);  // declares 500, sends 900
  assert(send(s, 5, longer, 400) == Out::kDone);
  assert(s.total == 900);
  lm_upload_ram::release(s, H);
  assert(window(s, H, 6, 0, false, 3, small.data(), 100, kMax) == Out::kAck);
  assert(window(s, H, 6, 2, true, 3, small.data(), 100, kMax) == Out::kDrop);
  assert(g_live == 0);
  assert(window(s, H, 7, 1, true, 3, small.data(), 100, kMax) == Out::kDrop);  // nothing open
}

// With the stage free, the largest effect needs no heap at all, even with no heap block of
// any size; with the stage taken (deck B / video), the heap path as before. The stage is
// given back after the frame (release), and on a refusal or an abandoned upload.
static void test_stage_first() {
  reset_heap(0);  // no heap block at all
  State s;
  auto f = frame(kMax);
  assert(send_h(s, HS, 30, f, 180) == Out::kDone);
  assert(s.staged && g_stage_taken && g_allocs == 0);
  assert(s.total == kMax && memcmp(s.buf, f.data(), kMax) == 0);
  lm_upload_ram::release(s, HS);
  assert(!g_stage_taken && g_live == 0);
  // Taken: the heap, refused at window 0 when it has no block.
  g_stage_taken = true;
  assert(window(s, HS, 31, 0, false, 2, f.data(), 1024, kMax) == Out::kNoMemory);
  assert(window(s, HS, 31, 1, false, 2, f.data() + 1024, 1024, kMax) == Out::kRefused);
  reset_heap(1u << 20);
  assert(send_h(s, HS, 32, f, 1024) == Out::kDone);
  assert(!s.staged && g_allocs == 1);
  lm_upload_ram::release(s, HS);
  g_stage_taken = false;
  // An upload abandoned half way gives the stage back (main.cpp's idle gc releases it).
  assert(window(s, HS, 33, 0, false, 2, f.data(), 1024, kMax) == Out::kAck);
  assert(g_stage_taken);
  lm_upload_ram::release(s, HS);
  assert(!g_stage_taken && g_live == 0);
  // A new upload over an unfinished one: the old one's stage is given back first.
  assert(window(s, HS, 34, 0, false, 2, f.data(), 1024, kMax) == Out::kAck);
  assert(window(s, HS, 35, 0, false, 2, f.data(), 1024, kMax) == Out::kAck);
  assert(g_stage_taken && s.staged);
  lm_upload_ram::release(s, HS);
  assert(!g_stage_taken);
}

// #2405: the transport gate sees the whole effect the last window completes, before it is taken;
// taking it afterwards gives the same frame.
static void test_peek_last() {
  std::vector<uint8_t> f(1500);
  f[0] = 0x0a;  // field 1, length-delimited
  f[1] = 0xd9;  // length 1497 (varint 0xd9 0x0b)
  f[2] = 0x0b;
  for (size_t i = 3; i < f.size(); i++) f[i] = (uint8_t)(i * 7);
  State s;
  size_t n = 0;
  // A single-window upload: the window itself.
  assert(lm_upload_ram::peek_last(s, 0, 2, f.data(), f.size(), &n) == f.data() && n == f.size());
  assert(window(s, H, 40, 0, false, 2, f.data(), 1000, 4608) == Out::kAck);
  // Not the next window, another kind: nothing.
  assert(lm_upload_ram::peek_last(s, 2, 2, f.data() + 1000, 500, &n) == nullptr);
  assert(lm_upload_ram::peek_last(s, 1, 3, f.data() + 1000, 500, &n) == nullptr);
  const uint8_t *w = lm_upload_ram::peek_last(s, 1, 2, f.data() + 1000, 500, &n);
  assert(w != nullptr && n == f.size() && memcmp(w, f.data(), n) == 0);
  // Peeked twice (held, offered again): the same; then taken: the same frame.
  assert(lm_upload_ram::peek_last(s, 1, 2, f.data() + 1000, 500, &n) == w && n == f.size());
  assert(window(s, H, 40, 1, true, 2, f.data() + 1000, 500, 4608) == Out::kDone);
  assert(s.total == f.size() && memcmp(s.buf, f.data(), f.size()) == 0);
  // No room for it (a window past the frame's size): nothing.
  State t;
  assert(window(t, H, 41, 0, false, 2, f.data(), 1000, 4608) == Out::kAck);
  std::vector<uint8_t> big(600, 1);
  assert(lm_upload_ram::peek_last(t, 1, 2, big.data(), big.size(), &n) == nullptr);
  lm_upload_ram::release(s, H);
  lm_upload_ram::release(t, H);
  assert(g_live == 0);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "upload_ram",
                      {
                          {"sized_to_the_upload", test_sized_to_the_upload},
                          {"largest_effect_peak_is_its_size", test_largest_effect_peak_is_its_size},
                          {"growing_fallback_costs_old_plus_new", test_growing_fallback_costs_old_plus_new},
                          {"no_memory_is_answered", test_no_memory_is_answered},
                          {"too_large_and_out_of_order", test_too_large_and_out_of_order},
                          {"stage_first", test_stage_first},
                          {"peek_last", test_peek_last},
                      });
}
