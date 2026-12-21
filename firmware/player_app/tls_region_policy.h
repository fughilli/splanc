// Where an mbedtls allocation goes (tls_region.cpp), host-tested in tls_region_policy_test.
//
// The TLS region has fixed record slots and a small-block TLSF region; anything else is
// a "big" request. Since desk D-889 the device takes incoming TLS records up to 16 KB
// (@embedded's MBEDTLS_SSL_IN_CONTENT_LEN, patches/embedded-mbedtls-rx16k.patch). The
// dynamic RX buffer is allocated per record at that record's size:
//   - a record up to ~6.5 KB of ciphertext needs <= kSlotSize and keeps using a slot;
//   - a bigger one (up to ~16.7 KB for a 16 KB record) borrows the shared heap while
//     that record is read, then frees it.
// A borrow is allowed only if it leaves kBigReserve of the internal heap free, so a big
// record can't starve the Wi-Fi driver or the render loop. Refused (or a heap with no
// block that big), mbedtls fails the read and the connection closes: what every record
// over 6 KB did before.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace lm_tls {

constexpr size_t kSlotSize = 6912;   // bytes per record slot
constexpr size_t kSlotMin = 4096;    // requests at least this big are record buffers
constexpr size_t kBigReserve = 8 * 1024;

enum class Route : uint8_t {
  kSmall,  // the small-block region (handshake state, bignums, x509, transforms)
  kSlot,   // a record slot (record buffers up to kSlotSize)
  kBig,    // bigger than a slot: an incoming record over ~6.5 KB; the shared heap
};

constexpr Route route(size_t bytes) {
  return bytes > kSlotSize ? Route::kBig : bytes >= kSlotMin ? Route::kSlot : Route::kSmall;
}

// May a big request of `bytes` borrow the shared heap, with `free_heap` internal bytes
// free right now? (The allocation itself can still fail: no block that big.)
constexpr bool big_may_borrow(size_t bytes, size_t free_heap) {
  return free_heap >= kBigReserve && free_heap - kBigReserve >= bytes;
}

}  // namespace lm_tls
