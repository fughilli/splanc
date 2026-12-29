// The room littlefs keeps free: one rule for everything a user can save by the piece (stored
// effects, saved looks), so the lamp's own small files (mesh membership and counter,
// certificate, settings) can always be written. Pure: host-tested in look_storage_test.cc.
#pragma once

#include <stddef.h>

namespace lm_fsroom {

constexpr size_t kBlock = 4096;
// What a new look must leave free: 8 blocks. The lamp's own saves each need one or two for
// the temp copy, and a full metadata pair another two to split.
constexpr size_t kLookReserve = 8 * kBlock;

// What writing a file of n bytes can take before the old copy is freed: its blocks (the temp
// copy goes down before the rename) and one for the metadata.
constexpr size_t need(size_t n) { return ((n + kBlock - 1) / kBlock + 1) * kBlock; }

// Whether n more bytes fit and leave `reserve` free. total 0 (never measured): yes, the write
// itself then says whether it did.
constexpr bool fits(size_t total, size_t used, size_t n, size_t reserve) {
  return total == 0 || (total > used && total - used >= need(n) + reserve);
}

}  // namespace lm_fsroom
