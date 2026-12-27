// Host stand-in for the IDF heap on the C6 (phone_buffer_test): two pools, tried in the order
// the caps ask for, and one report per request that nothing could serve (heap_caps.c).
#pragma once

#include <cstdarg>
#include <cstddef>
#include <cstdint>

#define MALLOC_CAP_DMA (1 << 3)
#define MALLOC_CAP_INTERNAL (1 << 11)
#define MALLOC_CAP_DEFAULT (1 << 12)
#define MALLOC_CAP_RTCRAM (1 << 15)

namespace fake_heap {
enum Pool { kNone, kDma, kLowPower };
inline size_t dma_free, low_power_free;  // largest blocks
inline Pool from;                        // who served the last request
inline int reports;                      // calls of the failed-allocation callback ...
inline size_t reported_bytes;            // ... and what the last one said
inline uint32_t reported_caps;
inline uint8_t block[1];

inline bool take(size_t bytes, uint32_t caps) {
  if (!(caps & MALLOC_CAP_RTCRAM) && bytes <= dma_free) return dma_free -= bytes, from = kDma, true;
  if (!(caps & MALLOC_CAP_DMA) && bytes <= low_power_free) return low_power_free -= bytes, from = kLowPower, true;
  return false;
}
}  // namespace fake_heap

inline void *heap_caps_malloc_prefer(size_t bytes, size_t num, ...) {
  va_list ap;
  va_start(ap, num);
  uint32_t caps = 0;
  bool got = false;
  while (num-- && !got) got = fake_heap::take(bytes, caps = va_arg(ap, int));
  va_end(ap);
  if (got) return fake_heap::block;
  fake_heap::from = fake_heap::kNone;
  fake_heap::reports++, fake_heap::reported_bytes = bytes, fake_heap::reported_caps = caps;
  return nullptr;
}
