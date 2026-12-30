// MESH ON's block sized to a heap size class, so a freed block can always be had back.
//
// The heap (ESP-IDF's TLSF, the ROM build on the C6) keeps free blocks in size classes:
// above 32 KiB, 32 per power of two, so 1 KiB apart at 54 KiB. malloc(n) rounds n up to the
// next class start and takes a block from that class or above, so a free block of n bytes
// that sits inside a class serves only requests up to that class's start: after a BLE pause
// freed the mesh block (fresh_join on #1719, diag build), its own 54,844-byte hole (the
// 54,832-byte block plus heap poisoning's 12) came back with two 76-byte allocations just
// past it, and largest_free_block said 54,260 (54,272 less 12): discovery declined, 572 B
// short, with the very hole it had freed. A block whose heap size is a class start serves
// itself again, whatever lands next to it.
//
// The cost is the bytes up to the next class start (under 1 KiB at these sizes, 452 B for
// the 54,832-byte block). A block that grows past a class start jumps a whole class: 55,297
// heap bytes would take 56,320. mesh_ffi.rs BLOCK_MAX keeps the block under its hole.
#pragma once

#include <cstdint>

namespace lm_mesh_block {

// Second-level classes per power of two: 2^5. The ROM TLSF picks it from the pool size; the
// C6's internal heap measured it (54,844 B free reported as 54,260 + 12: 1 KiB classes at
// 2^15). Requests under 2^(kSlLog2 + 2) bytes are not rounded (TLSF's small blocks).
constexpr uint32_t kSlLog2 = 5;
constexpr uint32_t kSmall = 1u << (kSlLog2 + 2);

constexpr uint32_t fls(uint32_t n) {
  uint32_t b = 0;
  while (n >>= 1) b++;
  return b;
}

// The heap bytes a request of `n` heap bytes searches from: n rounded up to its class start.
constexpr uint32_t class_ceil(uint32_t n) {
  if (n < kSmall) return n;
  const uint32_t step = 1u << (fls(n) - kSlLog2);
  return (n + step - 1) & ~(step - 1);
}

constexpr bool on_class_start(uint32_t n) { return class_ceil(n) == n; }

// Bytes to ask malloc for so the block's heap size is a class start: `need` (what the block
// must hold) up to the class, less what the heap adds per allocation (`overhead`: poisoning's
// head and tail canaries; 4-byte aligned as the heap rounds).
constexpr uint32_t alloc_len(uint32_t need, uint32_t overhead) {
  return class_ceil(((need + 3u) & ~3u) + overhead) - overhead;
}

// What the heap adds to each allocation (multi_heap_poisoning.c: an 8-byte head, a 4-byte tail).
#if defined(CONFIG_HEAP_POISONING_LIGHT) || defined(CONFIG_HEAP_POISONING_COMPREHENSIVE)
constexpr uint32_t kHeapOverhead = 12;
#else
constexpr uint32_t kHeapOverhead = 0;
#endif

// Room past the tick stack for its mutex (StaticSemaphore_t); mesh_ffi.rs LOCK_AND_HEAP
// counts the same 96 B against the block's limit.
constexpr uint32_t kLockAllowance = 96;

static_assert(class_ceil(54844) == 55296, "the 1225 fresh_join hole: 1 KiB classes at 54 KiB");
static_assert(alloc_len(54832, 12) == 55284 && on_class_start(55284 + 12), "the #1719 block");
static_assert(alloc_len(55285, 12) == 56308, "just past a class start: a whole class more");

}  // namespace lm_mesh_block
