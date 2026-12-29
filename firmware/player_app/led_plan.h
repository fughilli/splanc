// How many LEDs this boot's buffers are sized for (main.cpp led_store_begin), from the
// persisted channel counts and the free heap. Pure, so the host tests every count
// (led_plan_test).
#ifndef FIRMWARE_PLAYER_APP_LED_PLAN_H_
#define FIRMWARE_PLAYER_APP_LED_PLAN_H_

#include <cstdint>

namespace lm_led_plan {

struct Limits {
  uint32_t max_leds;     // LM_MAX_LEDS
  uint32_t per_channel;  // LM_MAX_LEDS_PER_CHANNEL
  uint32_t unset;        // the capacity with no count persisted
  bool store_on_demand;  // the per-LED store holds the persisted count (none: it waits for a map)
  uint32_t step;         // reserve in steps of this many LEDs where there is room (1: exactly)
};

struct Plan {
  uint32_t configured;  // the counts as persisted, each within its channel's cap
  uint32_t c0, c1;      // the strips' share of `cap`, channel 0 first
  uint32_t cap;         // LEDs the render buffer holds (>= configured, unless the heap is short)
  uint32_t dma;         // LEDs the transmit buffer holds (>= cap)
  uint32_t max_heap;    // the largest total this heap could size (board.max_leds)
  uint32_t store;       // LEDs the per-LED store (positions, topology) holds; 0: none until a map comes
};

// The transmit buffer (LEDs) for `cap` LEDs with `c0` and `c1` of them on the two strips: both
// leave in one parallel frame, as long as the longer one.
constexpr uint32_t dma_leds(uint32_t cap, uint32_t c0, uint32_t c1, uint32_t max_leds) {
  const uint32_t two = 2 * (c0 > c1 ? c0 : c1);
  const uint32_t dma = two > cap ? two : cap;
  return dma > max_leds ? max_leds : dma;
}

// The splanc.mini's step. The first count is often found by clicking a number up, and each count
// past the reservation restarts the lamp, so it holds some more. 64 LEDs are at most 768 B; the
// next power of two would cost a lamp of about 260 LEDs the room it needs to listen for a mesh
// (#2110). (The per-LED store isn't rounded: a map that needs more makes a larger one.)
constexpr uint32_t kMiniStep = 64;

constexpr uint32_t round_up(uint32_t n, uint32_t step) { return (n + step - 1) / step * step; }

// The first count on a lamp that had none (its buffers hold `unset` LEDs, so any count up to
// that works at once): the counts for which restarting into the smaller size is worth it. Up to
// `keep` LEDs the mesh has room beside a map of them anyway (3,016 B spare on Wi-Fi / 19 B); from
// `past` on a restart would free less than 1.5 KB. The next start sizes them all in any case.
constexpr uint32_t kFirstCountKeep = 150, kFirstCountPast = 385;
constexpr bool first_count_restarts(uint32_t total) { return total > kFirstCountKeep && total < kFirstCountPast; }

// `n0`, `n1`: the strips' persisted counts (<= 0: not set); `cnet`: the network channels' LEDs;
// `spare`: the heap the buffers may take; `need(leds, dma)`: what that many LEDs take.
template <typename Need>
constexpr Plan plan(int32_t n0, int32_t n1, uint32_t cnet, uint32_t spare, const Limits &lim, Need need) {
  Plan p{};
  p.c0 = n0 > 0 ? ((uint32_t)n0 < lim.per_channel ? (uint32_t)n0 : lim.per_channel) : 0;
  p.c1 = n1 > 0 ? ((uint32_t)n1 < lim.per_channel ? (uint32_t)n1 : lim.per_channel) : 0;
  // board.max_leds: the largest total (both channels balanced) the heap can size.
  uint32_t lo = 0, hi = lim.max_leds;
  while (lo < hi) {
    const uint32_t mid = (lo + hi + 1) / 2;
    if (need(mid, mid) <= spare) lo = mid; else hi = mid - 1;
  }
  p.max_heap = lo < lim.unset ? lim.unset : lo;
  p.configured = p.c0 + p.c1 + cnet;
  p.cap = p.configured > 0 ? p.configured : lim.unset;
  if (p.cap > p.max_heap) p.cap = p.max_heap;  // a persisted config the heap outgrew
  for (;;) {
    if (p.c0 > p.cap) p.c0 = p.cap;
    if (p.c1 > p.cap - p.c0) p.c1 = p.cap - p.c0;
    // Unbalanced channels need a longer transmit buffer than max_heap assumes.
    if (p.cap <= lim.unset || need(p.cap, dma_leds(p.cap, p.c0, p.c1, lim.max_leds)) <= spare) break;
    p.cap = p.cap > lim.unset + 16 ? p.cap - 16 : lim.unset;
  }
  // One channel (or none): one lane, just the LEDs. Two: parallel, twice the longer.
  p.dma = p.c0 > 0 && p.c1 > 0 ? dma_leds(p.cap, p.c0, p.c1, lim.max_leds) : p.cap;
  if (p.dma > lim.max_leds) p.dma = lim.max_leds;
  if (lim.step > 1 && p.configured > 0 && p.cap == p.configured) {
    uint32_t cap = round_up(p.cap, lim.step);
    if (cap > p.max_heap) cap = p.max_heap;
    const uint32_t longest = round_up(p.c0 > p.c1 ? p.c0 : p.c1, lim.step / 2);
    const uint32_t dma = p.c0 > 0 && p.c1 > 0 ? dma_leds(cap, longest, longest, lim.max_leds) : cap;
    if (cap >= p.cap && dma >= p.dma && need(cap, dma) <= spare) {
      p.cap = cap;
      p.dma = dma;
    }
  }
  p.store = lim.store_on_demand && p.configured < p.cap ? p.configured : p.cap;
  return p;
}

}  // namespace lm_led_plan

#endif  // FIRMWARE_PLAYER_APP_LED_PLAN_H_
