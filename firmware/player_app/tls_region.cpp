#include "tls_region.h"

#include "tls_region_policy.h"
#include "incident.h"  // an mbedtls allocation the heap refused: an incident record

#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <mbedtls/platform.h>  // mbedtls_platform_set_calloc_free (MBEDTLS_PLATFORM_MEMORY)
#include <multi_heap.h>
#include <string.h>

namespace {

// Sizes from the HITL worst case (ram_audit, rig-2 2026-10-19; the status line's
// tls=/slots=/big=/fb= fields): the record buffers for records up to 6 KB
// (MBEDTLS_SSL_OUT_CONTENT_LEN, and the incoming records clients send today) + header/
// MAC/IV overhead are 6,818 B at most, both live at once; everything else peaked at
// 7,644 B. Re-measure before shrinking; a miss falls back to the heap (fb=), never fails.
// Incoming records over ~6.5 KB (up to 16 KB) borrow the heap (tls_region_policy.h, rx16=
// on the status line).
//
// 9 KB since the RAM refactor (docs/design/ram-refactor.md C3): across 53 HITL CI runs on
// the RAM dashboard (ram-runtime.json tls_peak, every test incl. loaded_tls under load), the
// small region peaked at 7,928 B, typically ~7,010 B. 9,216 B leaves 1,288 B (16 %) over
// that worst case, and the dashboard tracks the peak per main commit.
//
// With several wss sessions (LM_WSS_SESSIONS, the P4's C6 front end) the dynamic buffers
// keep an idle session's records freed, and the loop serves one session at a time, so the
// slots cover one partly received record per session plus one being written: N + 1.
// Each further session's handshake state takes ~4 KB more of the small region: measured
// on the front end with two sessions and churn, 2 of 3 slots and 10,948 of 14,336 B at
// peak, no fallbacks (docs/design/p4-c6-split.md §4.3.1).
//
// A single-session player has ONE slot. Its second slot only ever held the
// connection-reset RX buffer, a full-size record buffer until #1108 made it ~45 B in the
// small region. Since then, across a full HITL merge-train run (57 tests, 2,700+ status
// lines, train 1220-119), no player has had two record buffers live at once
// (slots_peak=1). Two at once still works: the second falls back to the heap (fb=).
// The 6,912 B is boot heap, which sizes the LED buffers (boot_heap_budget_test).
#ifndef LM_WSS_SESSIONS
#define LM_WSS_SESSIONS 1
#endif
using lm_tls::kSlotMin;
using lm_tls::kSlotSize;
constexpr int kSlots = LM_WSS_SESSIONS == 1 ? 1 : LM_WSS_SESSIONS + 1;
constexpr size_t kSmallSize = (9 + 4 * (LM_WSS_SESSIONS - 1)) * 1024;

alignas(16) uint8_t g_slot_mem[kSlots][kSlotSize];
bool g_slot_used[kSlots];
alignas(16) uint8_t g_small_mem[kSmallSize];
multi_heap_handle_t g_small = nullptr;
TlsRegionStats g_stats = {kSmallSize, 0, kSlotSize, kSlots, 0, 0, 0, 0, 0, 0, 0, 0};
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;

bool in(const void *p, const void *base, size_t len) {
  auto a = reinterpret_cast<uintptr_t>(p), b = reinterpret_cast<uintptr_t>(base);
  return a >= b && a < b + len;
}

void *tls_calloc(size_t n, size_t size) {
  if (size != 0 && n > SIZE_MAX / size) return nullptr;
  const size_t bytes = n * size;
  if (bytes > g_stats.largest_request) g_stats.largest_request = bytes;
  void *p = nullptr;
  const lm_tls::Route route = lm_tls::route(bytes);
  if (route == lm_tls::Route::kBig) {
    // A big incoming record (tls_region_policy.h): the heap, while it is read, if that
    // leaves the reserve. Refused, mbedtls fails the read and the connection closes.
    if (lm_tls::big_may_borrow(bytes, heap_caps_get_free_size(MALLOC_CAP_INTERNAL)))
      p = heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (p == nullptr) {
      g_stats.big_refused++;
      return nullptr;
    }
    g_stats.big_borrows++;
    g_stats.fallback_live += (uint32_t)heap_caps_get_allocated_size(p);
    const uint32_t left = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    if (g_stats.big_low == 0 || left < g_stats.big_low) g_stats.big_low = left;
    memset(p, 0, bytes);
    return p;
  }
  if (route == lm_tls::Route::kSlot) {
    portENTER_CRITICAL(&g_mux);
    int used = 0;
    for (int i = 0; i < kSlots; i++) {
      if (!g_slot_used[i] && p == nullptr) {
        g_slot_used[i] = true;
        p = g_slot_mem[i];
      }
      used += g_slot_used[i];
    }
    g_stats.slots_used = (uint8_t)used;
    if (used > g_stats.slots_peak) g_stats.slots_peak = (uint8_t)used;
    portEXIT_CRITICAL(&g_mux);
  } else if (g_small != nullptr) {
    p = multi_heap_malloc(g_small, bytes);  // the multi_heap has its own lock
    if (p != nullptr) {
      const uint32_t peak = kSmallSize - (uint32_t)multi_heap_minimum_free_size(g_small);
      if (peak > g_stats.small_peak) g_stats.small_peak = peak;
    }
  }
  if (p == nullptr) {
    p = heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (p == nullptr) {
      if (lm_incident_alloc_fail) lm_incident_alloc_fail((uint32_t)bytes);  // the control path's TLS
      return nullptr;
    }
    g_stats.fallbacks++;
    g_stats.fallback_live += (uint32_t)heap_caps_get_allocated_size(p);
  }
  memset(p, 0, bytes);
  return p;
}

void tls_free(void *p) {
  if (p == nullptr) return;
  for (int i = 0; i < kSlots; i++) {
    if (p == g_slot_mem[i]) {
      portENTER_CRITICAL(&g_mux);
      g_slot_used[i] = false;
      if (g_stats.slots_used > 0) g_stats.slots_used--;
      portEXIT_CRITICAL(&g_mux);
      return;
    }
  }
  if (in(p, g_small_mem, sizeof g_small_mem)) {
    multi_heap_free(g_small, p);
    return;
  }
  // A fallback block (or one allocated before tls_region_install).
  const uint32_t sz = (uint32_t)heap_caps_get_allocated_size(p);
  g_stats.fallback_live = g_stats.fallback_live > sz ? g_stats.fallback_live - sz : 0;
  heap_caps_free(p);
}

}  // namespace

void tls_region_install() {
  if (g_small == nullptr) g_small = multi_heap_register(g_small_mem, sizeof g_small_mem);
  mbedtls_platform_set_calloc_free(tls_calloc, tls_free);
}

const TlsRegionStats &tls_region_stats() { return g_stats; }
