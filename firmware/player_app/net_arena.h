// The P4's memory reserves for the C6 link and Ethernet (docs/design/ram-budget.md, "Reserves").
//
// The link to the C6 is the only way to reach a P4 lamp, and Ethernet is how its network
// LEDs get their data. Both need internal, DMA-capable RAM, the same RAM the LED buffers come
// from. Their memory is therefore set aside before the LED buffers, and nothing else can take
// it:
//   - the link's own buffers are static (link_transport.cpp);
//   - what the IDF's SDIO host and serial-link drivers allocate comes out of the link's
//     reserve, a static block;
//   - everything Ethernet's driver, its tasks and lwIP allocate comes out of Ethernet's
//     reserve, a block taken at boot before the LED buffers when Ethernet is configured, or
//     when it is first switched on.
// The vendor code keeps calling malloc: the IDF heap's entry points are wrapped (--wrap,
// net_arena.cpp), and a request made by a task routed to a reserve is served from that
// reserve's private heap (net_arena_core.h). A reserve that runs out hands the request to
// the shared heap and counts it (`fallbacks`), so a sizing mistake shows in the status lines
// instead of failing.
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "firmware/player_app/net_arena_core.h"

// Ethernet's reserve: its measured peak (36,960 B of the 44 KB measuring reserve, heap
// overhead included, at 343 + 1277 LEDs over DDP at 82 fps, 810+810 and 1024+1024) plus 10 %
// (p4_internal_ram_budget.json "eth_reserve"; the budget test holds it to that).
constexpr size_t kNetArenaEthBytes = 40 * 1024;
// The link's reserve: what the SDIO host and ESSL allocate while the link is open. Measured
// peak 1,876 B, through a C6 update and its four open retries, plus 1 KB ("link_reserve").
constexpr size_t kNetArenaLinkBytes = 3 * 1024;

struct NetArenaStats {
  uint32_t size;       // bytes the private heap manages (0: not set up)
  uint32_t free;       // free now
  uint32_t min_free;   // low-water mark since it was set up
  uint32_t allocs;     // requests it served
  uint32_t fallbacks;  // requests it could not serve (went to the shared heap)
};

// Set up reserve `id` over `bytes` at `mem` (internal, DMA-capable, kLine aligned). Once.
bool net_arena_init(lm_arena::Id id, void *mem, size_t bytes);
// Ethernet's reserve, taken from the shared internal DMA heap if it isn't there yet. False
// when no block that big is free.
bool net_arena_take_eth(void);
bool net_arena_ready(lm_arena::Id id);
void net_arena_stats(lm_arena::Id id, NetArenaStats *out);
// Routes the calling task's allocations to `id` until net_arena_end (nests).
void net_arena_begin(lm_arena::Id id);
void net_arena_end(void);
// Routes allocations of the calling task to `id` for the scope's lifetime; tasks it creates
// meanwhile stay routed for life.
struct NetArenaScope {
  explicit NetArenaScope(lm_arena::Id id) { net_arena_begin(id); }
  ~NetArenaScope() { net_arena_end(); }
  NetArenaScope(const NetArenaScope &) = delete;
  NetArenaScope &operator=(const NetArenaScope &) = delete;
};
