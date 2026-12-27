// Host tests for where a phone's Bluetooth buffers come from (phone_buffer.h).
#include "firmware/player_app/phone_buffer.h"

#include <cassert>

#include "firmware/player_app/mesh_phone_net.h"
#include "rr_case.h"

namespace {
constexpr size_t kBuffers[] = {3844, 2052, 1536};  // as a link asks for them

void heap(size_t dma, size_t low_power) {
  fake_heap::dma_free = dma, fake_heap::low_power_free = low_power;
  fake_heap::reports = 0;
}
}  // namespace

// Room in both: none of them takes from the memory the Bluetooth controller needs.
static void test_low_power_first() {
  heap(8000, 10228);
  for (const size_t n : kBuffers) assert(lm_phone_buffer::alloc(n) && fake_heap::from == fake_heap::kLowPower);
  assert(fake_heap::dma_free == 8000 && fake_heap::reports == 0);
}

// Low-power RAM is full: malloc's memory serves, and nobody hears of a refusal (the mesh would
// go off for a phone that lacks nothing).
static void test_low_power_full() {
  heap(8000, 1000);
  for (const size_t n : kBuffers) assert(lm_phone_buffer::alloc(n) && fake_heap::from == fake_heap::kDma);
  assert(fake_heap::reports == 0);
}

// Neither has room: one report each, which counts as the phone's, connected or just before.
static void test_both_full() {
  heap(1000, 1000);
  int n_reports = 0;
  for (const size_t n : kBuffers) {
    assert(!lm_phone_buffer::alloc(n) && fake_heap::reports == ++n_reports && fake_heap::reported_bytes == n);
    const uint32_t caps = fake_heap::reported_caps;
    assert(caps == (MALLOC_CAP_DEFAULT | MALLOC_CAP_INTERNAL));  // malloc's own
    for (const bool phone : {false, true})
      assert(lm_mesh_phone_net::counts(n, caps & MALLOC_CAP_DMA, caps & MALLOC_CAP_INTERNAL, phone));
  }
}

#define CASE(name) {#name, test_##name}
int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "phone_buffer",
                      {
                          CASE(low_power_first),
                          CASE(low_power_full),
                          CASE(both_full),
                      });
}
