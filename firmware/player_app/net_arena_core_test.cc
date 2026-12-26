// net_arena_core.h: which requests a reserve serves, its block rounding, and the routing table
// (scopes, tasks routed for life, a full table).
#include "firmware/player_app/net_arena_core.h"

#include <cassert>
#include <cstdio>

using namespace lm_arena;

static void served_requests() {
  // The EMAC's buffers and descriptors, task stacks, lwIP's malloc: served.
  assert(served_caps(kCapDma | kCapInternal));
  assert(served_caps(kCapInternal | kCap8Bit));
  assert(served_caps(kCapDefault));
  assert(served_caps(0));
  // PSRAM, executable or anything else the reserve isn't: the shared heap, as before.
  assert(!served_caps(kCapSpiram | kCap8Bit));
  assert(!served_caps(kCapExec | kCapInternal));
  assert(!served_caps(1u << 15));  // MALLOC_CAP_RTCRAM
  // malloc() keeps sending big blocks to PSRAM.
  assert(served_default(kAlwaysInternal) && !served_default(kAlwaysInternal + 1));
}

static void rounding() {
  assert(round_up(1) == kLine && round_up(kLine) == kLine && round_up(kLine + 1) == 2 * kLine);
  assert(align_for(0) == kLine && align_for(4) == kLine && align_for(256) == 256);
}

static void scopes_and_life() {
  Table t;
  int loop_task, eth_up, emac_rx, other;
  assert(t.lookup(&loop_task) == -1);
  // The loop task borrows Ethernet's reserve to make the bring-up task...
  assert(t.add(&loop_task, kEth, true));
  assert(t.lookup(&loop_task) == kEth);
  // ...which is routed for life, and so is the receive task it makes.
  assert(t.add(&eth_up, kEth, false) && t.add(&emac_rx, kEth, false));
  t.end(&loop_task);
  assert(t.lookup(&loop_task) == -1 && "the scope ended");
  assert(t.lookup(&eth_up) == kEth && t.lookup(&emac_rx) == kEth);
  // Nested scopes on one task: routed until the outermost ends.
  assert(t.add(&other, kLink, true) && t.add(&other, kLink, true));
  t.end(&other);
  assert(t.lookup(&other) == kLink);
  t.end(&other);
  assert(t.lookup(&other) == -1);
  // A task routed for life that opens and closes a scope stays routed.
  assert(t.add(&eth_up, kEth, true));
  t.end(&eth_up);
  assert(t.lookup(&eth_up) == kEth);
  // An end without a scope changes nothing.
  t.end(&emac_rx);
  assert(t.lookup(&emac_rx) == kEth);
  assert(t.lookup(nullptr) == -1 && !t.add(nullptr, kEth, false));
}

static void full_table() {
  Table t;
  int tasks[kRoutes + 1];
  for (int i = 0; i < kRoutes; i++) assert(t.add(&tasks[i], kEth, false));
  assert(!t.add(&tasks[kRoutes], kEth, false) && t.full == 1);
  assert(t.lookup(&tasks[kRoutes]) == -1 && "not routed: its allocations go to the shared heap");
}

int main() {
  served_requests();
  rounding();
  scopes_and_life();
  full_table();
  std::printf("net_arena_core_test: ok\n");
  return 0;
}
