// The P4's memory reserves for the C6 link and Ethernet (net_arena.h). Linked with
// --wrap over the IDF heap's entry points and xTaskCreatePinnedToCore (BUILD.bazel
// :net_arena). On the P4, newlib's malloc / realloc / free / _malloc_r / _free_r are tail
// jumps into heap_caps_malloc_default / heap_caps_realloc_default / heap_caps_free, and
// calloc calls heap_caps_malloc_default, so these shims see every allocation a vendor
// object makes (FreeRTOS's task stacks and control blocks come through heap_caps_malloc).
// Of the calls that take a block, the SDK's archives reference heap_caps_free,
// heap_caps_realloc and heap_caps_get_allocated_size (the SDMMC driver): all three know a
// reserve's blocks.
//
// The shims are IRAM (the heap is called with the flash cache off) and never allocate, log
// or block on anything but the reserve's spinlock. A task's route is looked up only outside
// interrupts; a free of a reserve's block is recognised by its address, from any context.
#include "firmware/player_app/net_arena.h"

#include <esp_attr.h>
#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <multi_heap.h>
#include <string.h>

static_assert(lm_arena::kLine == CONFIG_CACHE_L1_CACHE_LINE_SIZE, "reserve blocks follow the L1 cache line");
static_assert(lm_arena::kAlwaysInternal == CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL, "malloc's PSRAM threshold");

extern "C" {
void *__real_heap_caps_malloc_default(size_t size);
void *__real_heap_caps_realloc_default(void *ptr, size_t size);
void *__real_heap_caps_malloc(size_t size, uint32_t caps);
void *__real_heap_caps_calloc(size_t n, size_t size, uint32_t caps);
void *__real_heap_caps_realloc(void *ptr, size_t size, uint32_t caps);
void *__real_heap_caps_aligned_alloc(size_t alignment, size_t size, uint32_t caps);
void *__real_heap_caps_aligned_calloc(size_t alignment, size_t n, size_t size, uint32_t caps);
void __real_heap_caps_free(void *ptr);
size_t __real_heap_caps_get_allocated_size(void *ptr);
BaseType_t __real_xTaskCreatePinnedToCore(TaskFunction_t fn, const char *const name, const uint32_t depth,
                                          void *const arg, UBaseType_t prio, TaskHandle_t *const out,
                                          const BaseType_t core);
void __real_vTaskDelete(TaskHandle_t task);
}

namespace {

struct Arena {
  multi_heap_handle_t heap = nullptr;
  uintptr_t lo = 0, hi = 0;  // [lo, hi): the block it manages
  uint32_t size = 0, allocs = 0, fallbacks = 0;
  uint32_t fb_largest = 0;  // the largest request it couldn't serve, and whose: sizes the reserve
  char fb_task[12] = {};
  uint32_t fb_bytes = 0;
  uint16_t fb_first[8] = {};
};

DRAM_ATTR Arena s_arena[lm_arena::kCount];
DRAM_ATTR lm_arena::Table s_routes;
DRAM_ATTR portMUX_TYPE s_mux = portMUX_INITIALIZER_UNLOCKED;

// The link's reserve: static, so it is counted with the image's static RAM (the budget test).
alignas(lm_arena::kLine) uint8_t s_link_mem[kNetArenaLinkBytes];

inline IRAM_ATTR Arena *owner(const void *p) {
  const uintptr_t a = (uintptr_t)p;
  for (Arena &r : s_arena)
    if (r.heap && a >= r.lo && a < r.hi) return &r;
  return nullptr;
}

// The reserve the running task allocates from, or nullptr.
inline IRAM_ATTR Arena *routed() {
  if (xPortInIsrContext() || xTaskGetSchedulerState() == taskSCHEDULER_NOT_STARTED) return nullptr;
  const void *task = xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL_SAFE(&s_mux);
  const int id = s_routes.lookup(task);
  portEXIT_CRITICAL_SAFE(&s_mux);
  if (id < 0 || !s_arena[id].heap) return nullptr;
  return &s_arena[id];
}

// A block from `r`, or nullptr (counted: the caller then asks the shared heap).
IRAM_ATTR void *take(Arena &r, size_t size, size_t align) {
  if (size == 0) size = 1;
  portENTER_CRITICAL_SAFE(&s_mux);
  void *p = multi_heap_aligned_alloc(r.heap, lm_arena::round_up(size), lm_arena::align_for(align));
  if (p) {
    r.allocs++;
  } else {
    if (r.fallbacks < 8) r.fb_first[r.fallbacks] = size > 65535 ? 65535 : (uint16_t)size;
    r.fallbacks++;
    r.fb_bytes += size;
    if (size > r.fb_largest) {
      r.fb_largest = size;
      const char *n = pcTaskGetName(nullptr);
      size_t i = 0;
      for (; n && n[i] && i + 1 < sizeof r.fb_task; i++) r.fb_task[i] = n[i];
      r.fb_task[i] = 0;
    }
  }
  portEXIT_CRITICAL_SAFE(&s_mux);
  return p;
}

IRAM_ATTR void give(Arena &r, void *p) {
  portENTER_CRITICAL_SAFE(&s_mux);
  multi_heap_free(r.heap, p);
  portEXIT_CRITICAL_SAFE(&s_mux);
}

IRAM_ATTR size_t block_size(Arena &r, void *p) {
  portENTER_CRITICAL_SAFE(&s_mux);
  const size_t n = multi_heap_get_allocated_size(r.heap, p);
  portEXIT_CRITICAL_SAFE(&s_mux);
  return n;
}

// realloc of a reserve's block: a fresh aligned block (in the reserve if the caller is routed
// there, else the shared heap), the contents, then the old one back.
IRAM_ATTR void *move(Arena &from, void *p, size_t size, uint32_t caps, bool has_caps) {
  if (size == 0) {
    give(from, p);
    return nullptr;
  }
  Arena *to = routed();
  void *q = to ? take(*to, size, 0) : nullptr;
  if (!q) q = has_caps ? __real_heap_caps_malloc(size, caps) : __real_heap_caps_malloc_default(size);
  if (!q) return nullptr;  // the old block stays, as realloc promises
  const size_t old = block_size(from, p);
  memcpy(q, p, old < size ? old : size);
  give(from, p);
  return q;
}

}  // namespace

bool net_arena_init(lm_arena::Id id, void *mem, size_t bytes) {
  Arena &r = s_arena[id];
  if (r.heap || !mem) return r.heap != nullptr;
  multi_heap_handle_t h = multi_heap_register(mem, bytes);
  if (!h) return false;
  portENTER_CRITICAL_SAFE(&s_mux);
  r.lo = (uintptr_t)mem;
  r.hi = r.lo + bytes;
  r.size = (uint32_t)multi_heap_free_size(h);
  r.heap = h;
  portEXIT_CRITICAL_SAFE(&s_mux);
  return true;
}

bool net_arena_eth_fits(size_t leave) {
  constexpr uint32_t kCaps = MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL;
  constexpr size_t kBlock = kNetArenaEthBytes + lm_arena::kLine;
  return heap_caps_get_largest_free_block(kCaps) >= kBlock && heap_caps_get_free_size(kCaps) >= kBlock + leave;
}

bool net_arena_take_eth(size_t leave) {
  if (s_arena[lm_arena::kEth].heap) return true;
  if (leave && !net_arena_eth_fits(leave)) return false;
  void *mem = __real_heap_caps_aligned_alloc(lm_arena::kLine, kNetArenaEthBytes, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
  if (!mem) return false;
  if (net_arena_init(lm_arena::kEth, mem, kNetArenaEthBytes)) return true;
  __real_heap_caps_free(mem);
  return false;
}

int net_arena_route_of(const void *task) {
  portENTER_CRITICAL_SAFE(&s_mux);
  const int id = s_routes.lookup(task);
  portEXIT_CRITICAL_SAFE(&s_mux);
  return id;
}

uint32_t net_arena_routes_full(void) { return s_routes.full; }

int net_arena_routes_used(void) {
  int n = 0;
  portENTER_CRITICAL_SAFE(&s_mux);
  for (const auto &r : s_routes.r) n += r.task != nullptr;
  portEXIT_CRITICAL_SAFE(&s_mux);
  return n;
}

bool net_arena_ready(lm_arena::Id id) { return s_arena[id].heap != nullptr; }

void net_arena_stats(lm_arena::Id id, NetArenaStats *out) {
  Arena &r = s_arena[id];
  *out = NetArenaStats{};
  if (!r.heap) return;
  portENTER_CRITICAL_SAFE(&s_mux);
  out->size = r.size;
  out->free = (uint32_t)multi_heap_free_size(r.heap);
  out->min_free = (uint32_t)multi_heap_minimum_free_size(r.heap);
  out->allocs = r.allocs;
  out->fallbacks = r.fallbacks;
  out->fb_largest = r.fb_largest;
  memcpy(out->fb_task, r.fb_task, sizeof out->fb_task);
  out->fb_bytes = r.fb_bytes;
  memcpy(out->fb_first, r.fb_first, sizeof out->fb_first);
  portEXIT_CRITICAL_SAFE(&s_mux);
}

void net_arena_begin(lm_arena::Id id) {
  if (id == lm_arena::kLink) net_arena_init(lm_arena::kLink, s_link_mem, sizeof s_link_mem);
  const void *task = xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL_SAFE(&s_mux);
  s_routes.add(task, id, true);
  portEXIT_CRITICAL_SAFE(&s_mux);
}

void net_arena_end(void) {
  const void *task = xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL_SAFE(&s_mux);
  s_routes.end(task);
  portEXIT_CRITICAL_SAFE(&s_mux);
}

extern "C" {

IRAM_ATTR void *__wrap_heap_caps_malloc_default(size_t size) {
  Arena *r = lm_arena::served_default(size) ? routed() : nullptr;
  void *p = r ? take(*r, size, 0) : nullptr;
  return p ? p : __real_heap_caps_malloc_default(size);
}

IRAM_ATTR void *__wrap_heap_caps_malloc(size_t size, uint32_t caps) {
  Arena *r = lm_arena::served_caps(caps) ? routed() : nullptr;
  void *p = r ? take(*r, size, 0) : nullptr;
  return p ? p : __real_heap_caps_malloc(size, caps);
}

IRAM_ATTR void *__wrap_heap_caps_calloc(size_t n, size_t size, uint32_t caps) {
  Arena *r = lm_arena::served_caps(caps) && (size == 0 || n <= SIZE_MAX / size) ? routed() : nullptr;
  void *p = r ? take(*r, n * size, 0) : nullptr;
  if (!p) return __real_heap_caps_calloc(n, size, caps);
  memset(p, 0, n * size);
  return p;
}

IRAM_ATTR void *__wrap_heap_caps_aligned_alloc(size_t alignment, size_t size, uint32_t caps) {
  Arena *r = lm_arena::served_caps(caps) ? routed() : nullptr;
  void *p = r ? take(*r, size, alignment) : nullptr;
  return p ? p : __real_heap_caps_aligned_alloc(alignment, size, caps);
}

IRAM_ATTR void *__wrap_heap_caps_aligned_calloc(size_t alignment, size_t n, size_t size, uint32_t caps) {
  Arena *r = lm_arena::served_caps(caps) && (size == 0 || n <= SIZE_MAX / size) ? routed() : nullptr;
  void *p = r ? take(*r, n * size, alignment) : nullptr;
  if (!p) return __real_heap_caps_aligned_calloc(alignment, n, size, caps);
  memset(p, 0, n * size);
  return p;
}

IRAM_ATTR void *__wrap_heap_caps_realloc_default(void *ptr, size_t size) {
  if (Arena *from = owner(ptr)) return move(*from, ptr, size, 0, false);
  if (!ptr) return __wrap_heap_caps_malloc_default(size);
  return __real_heap_caps_realloc_default(ptr, size);
}

IRAM_ATTR void *__wrap_heap_caps_realloc(void *ptr, size_t size, uint32_t caps) {
  if (Arena *from = owner(ptr)) return move(*from, ptr, size, caps, true);
  if (!ptr) return __wrap_heap_caps_malloc(size, caps);
  return __real_heap_caps_realloc(ptr, size, caps);
}

IRAM_ATTR void __wrap_heap_caps_free(void *ptr) {
  if (Arena *r = owner(ptr)) give(*r, ptr);
  else __real_heap_caps_free(ptr);
}

// The SDMMC driver asks how big its aligned buffer came out (sdmmc_allocate_aligned_buf).
IRAM_ATTR size_t __wrap_heap_caps_get_allocated_size(void *ptr) {
  if (Arena *r = owner(ptr)) return block_size(*r, ptr);
  return __real_heap_caps_get_allocated_size(ptr);
}

// A task created by a routed task allocates from the same reserve for life (the EMAC's
// receive task). Its stack and control block already came from there. It starts in
// routed_start, which waits for the route: a new task can run before xTaskCreatePinnedToCore
// returns (above its creator's priority, or on the other core), and its first allocations
// went to the shared heap (Ethernet's bring-up task, at boot, once it no longer blocked on
// lwIP's start first).
struct Start {
  TaskFunction_t fn;
  void *arg;
};

void routed_start(void *p) {
  const Start s = *static_cast<Start *>(p);
  heap_caps_free(p);
  ulTaskNotifyTake(pdTRUE, portMAX_DELAY);  // its route is in the table
  s.fn(s.arg);
}

BaseType_t __wrap_xTaskCreatePinnedToCore(TaskFunction_t fn, const char *const name, const uint32_t depth,
                                          void *const arg, UBaseType_t prio, TaskHandle_t *const out,
                                          const BaseType_t core) {
  const Arena *r = routed();
  Start *start = r ? static_cast<Start *>(heap_caps_malloc(sizeof(Start), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT))
                   : nullptr;
  TaskHandle_t made = nullptr;
  BaseType_t ok;
  if (start) {
    *start = Start{fn, arg};
    ok = __real_xTaskCreatePinnedToCore(routed_start, name, depth, start, prio, &made, core);
    if (ok == pdPASS) {
      portENTER_CRITICAL_SAFE(&s_mux);
      s_routes.add(made, (uint8_t)(r - s_arena), false);
      portEXIT_CRITICAL_SAFE(&s_mux);
      xTaskNotifyGive(made);
    } else {
      heap_caps_free(start);
    }
  } else {
    ok = __real_xTaskCreatePinnedToCore(fn, name, depth, arg, prio, &made, core);
  }
  if (out) *out = made;
  return ok;
}

// A deleted task leaves the routing table (net_arena_core.h Table::forget): the next task to
// get its control block's address is not necessarily the reserve's.
void __wrap_vTaskDelete(TaskHandle_t task) {
  const void *t = task ? task : xTaskGetCurrentTaskHandle();
  portENTER_CRITICAL_SAFE(&s_mux);
  s_routes.forget(t);
  portEXIT_CRITICAL_SAFE(&s_mux);
  __real_vTaskDelete(task);
}

}  // extern "C"
