// Where a phone's Bluetooth link gets its buffers on the C6 (ble_ffi.rs PLAYER_RX_CAP and
// PLAYER_TX_BUF_CAP, player_ble_poll's frame: 7.4 KB in three blocks).
//
// Plain malloc takes DMA memory first and low-power RAM only when that has no room. The
// Bluetooth controller can use DMA memory alone, and near the mesh's LED limit it has about
// 1 KB of it left during a link: a buffer that landed there made it run out (580+580 LEDs, the
// link after an effect change). So the link asks for low-power RAM first (10 KB of heap that
// no DMA can use), then for what malloc takes.
#pragma once

#include <cstddef>

#include "esp_heap_caps.h"

namespace lm_phone_buffer {

// One call: heap_caps_malloc_prefer reports a refusal only when both are refused, with the
// last caps, which are malloc's own. A full low-power RAM alone must not look like a phone
// without memory (mesh_phone_net.h counts()).
inline void *alloc(size_t bytes) {
  return heap_caps_malloc_prefer(bytes, 2, MALLOC_CAP_RTCRAM, MALLOC_CAP_DEFAULT | MALLOC_CAP_INTERNAL);
}

}  // namespace lm_phone_buffer
