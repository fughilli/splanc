// The P4's memory reserves for the C6 link and Ethernet (net_arena.h): the parts that don't
// touch the IDF, so the host can test them (net_arena_core_test.cc).
//
// A reserve is a private heap over memory set aside before the LED buffers. Allocations made
// by a task routed to it come out of it instead of the shared internal heap; a task created
// by a routed task is routed too (that is how the EMAC's receive task and lwIP's tcpip task
// end up in Ethernet's reserve). Nothing else can take that memory.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace lm_arena {

enum Id : uint8_t { kLink = 0, kEth = 1, kCount = 2 };

// Every reserved block starts on, and is a whole number of, L1 cache lines: a DMA engine's
// cache write-back or invalidate of one block then never touches its neighbour
// (CONFIG_CACHE_L1_CACHE_LINE_SIZE on the P4).
constexpr size_t kLine = 64;
inline size_t round_up(size_t n) { return (n + kLine - 1) & ~(kLine - 1); }
inline size_t align_for(size_t want) { return want > kLine ? want : kLine; }

// Capability bits, as esp_heap_caps.h defines them.
constexpr uint32_t kCapExec = 1u << 0;
constexpr uint32_t kCap32Bit = 1u << 1;
constexpr uint32_t kCap8Bit = 1u << 2;
constexpr uint32_t kCapDma = 1u << 3;
constexpr uint32_t kCapSpiram = 1u << 10;
constexpr uint32_t kCapInternal = 1u << 11;
constexpr uint32_t kCapDefault = 1u << 12;
// The reserves are internal, DMA-capable, byte-addressable RAM: a request a routed task makes
// with only these bits can be served there. PSRAM, executable, RTC, TCM... requests go to the
// shared heap as before.
constexpr uint32_t kCapServed = kCap32Bit | kCap8Bit | kCapDma | kCapInternal | kCapDefault;

// malloc() without caps: the SDK sends blocks above CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL to
// PSRAM, and keeps doing so for a routed task.
constexpr size_t kAlwaysInternal = 4096;

inline bool served_caps(uint32_t caps) { return (caps & ~kCapServed) == 0; }
inline bool served_default(size_t size) { return size <= kAlwaysInternal; }

// The routing table: which tasks allocate from which reserve. A task is routed for life when
// a routed task created it, or for a while when it borrows a reserve (NetArenaScope). A
// deleted task leaves it (forget, from vTaskDelete): tasks are keyed by their control
// block's address, and the next task to get that address can be anyone's. (Its control
// block isn't always the reserve's: one the reserve couldn't serve came from the shared
// heap, and a task made there inherited Ethernet's reserve for life; and Ethernet's
// bring-up task, new on every change, filled the table.)
constexpr int kRoutes = 12;
struct Route {
  const void *task = nullptr;
  uint8_t id = 0;
  uint8_t scoped = 0;  // open NetArenaScopes on this task
  bool life = false;   // created by a routed task
};
struct Table {
  Route r[kRoutes];
  uint32_t full = 0;  // routes refused for want of a slot

  int find(const void *task) const {
    if (!task) return -1;
    for (int i = 0; i < kRoutes; i++)
      if (r[i].task == task) return i;
    return -1;
  }
  // The reserve `task` allocates from, or -1.
  int lookup(const void *task) const {
    const int i = find(task);
    return i < 0 ? -1 : r[i].id;
  }
  // Route `task` to reserve `id`: for life, or for one more scope.
  bool add(const void *task, uint8_t id, bool scoped) {
    if (!task) return false;
    int i = find(task);
    for (int j = 0; j < kRoutes && i < 0; j++)
      if (!r[j].task) {
        i = j;
        r[i] = Route{};
        r[i].task = task;
      }
    if (i < 0) {
      full++;
      return false;
    }
    r[i].id = id;
    if (scoped) r[i].scoped++;
    else r[i].life = true;
    return true;
  }
  // `task` is deleted: it leaves the table, however it was routed.
  void forget(const void *task) {
    const int i = find(task);
    if (i >= 0) r[i] = Route{};
  }
  // A scope ends: a task routed only by scopes leaves the table with its last one.
  void end(const void *task) {
    const int i = find(task);
    if (i < 0 || r[i].scoped == 0) return;
    if (--r[i].scoped == 0 && !r[i].life) r[i] = Route{};
  }
};

}  // namespace lm_arena
