// Ethernet and the tracker each check the P4's free internal DMA memory and take it a moment
// later, on tasks of their own. Both checks passing on the same memory leaves nothing for the
// link to the C6, the only way to reach the lamp. So each announces what it is about to take
// before it looks, and leaves room for what the other announced: at most one of two that
// overlap gets it. Nobody waits here. Pure: dma_claim_test.cc runs both orders.
#pragma once

#include <stddef.h>

#include <atomic>

namespace dma_claim {

enum Who { kEth, kTracker };

inline std::atomic<size_t> g_taking[2] = {};
// Ethernet's bring-up task runs (eth_p4.cpp): the tracker lets it go first (tracker_start.h).
inline std::atomic<bool> g_eth_starting{false};

// Announce `amount` (0: done, or failed: on every way out).
inline void set(Who who, size_t amount) { g_taking[who] = amount; }

// True when `need` bytes are free besides what the other announced; `amount` then stays
// announced until set(who, 0). `free_now` is asked last: memory the other took, and stopped
// announcing, between the two reads is counted twice, never not at all.
template <class FreeNow>
bool take(Who who, size_t amount, size_t need, FreeNow free_now) {
  g_taking[who] = amount;
  const size_t other = g_taking[who == kEth ? kTracker : kEth];
  if (free_now() >= need + other) return true;
  g_taking[who] = 0;
  return false;
}

}  // namespace dma_claim
