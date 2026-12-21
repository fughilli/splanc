// Host test for where an mbedtls allocation goes (tls_region_policy.h): record slots, the
// small region, or a heap borrow for an incoming record too big for a slot (desk D-889).
#include "firmware/player_app/tls_region_policy.h"

#include <cassert>
#include <cstdio>

using namespace lm_tls;

namespace {

// The record buffer for a full 6 KB record, as measured on the C6 (ram_audit, the
// status line's big= field): the largest request before records over 6 KB were taken.
constexpr size_t kRecord6kBuffer = 6818;
// A full 16 KB record's buffer: 16 KB + header/IV/MAC/padding, ~16.7 KB.
constexpr size_t kRecord16kBuffer = 16 * 1024 + 700;

void handshake_state_goes_to_the_small_region() {
  assert(route(1) == Route::kSmall);
  assert(route(kSlotMin - 1) == Route::kSmall);
}

void records_up_to_6k_keep_using_a_slot() {
  assert(route(kSlotMin) == Route::kSlot);
  assert(route(kRecord6kBuffer) == Route::kSlot);
  assert(route(kSlotSize) == Route::kSlot);
}

void a_bigger_record_borrows_the_heap() {
  assert(route(kSlotSize + 1) == Route::kBig);
  assert(route(kRecord16kBuffer) == Route::kBig);
}

void a_borrow_must_leave_the_reserve() {
  // The 1024+1024-LED lamp's low point (D-889): ~29 KB free. A 16 KB record fits and
  // leaves ~12 KB.
  assert(big_may_borrow(kRecord16kBuffer, 29 * 1024));
  // Exactly the reserve left over: allowed; one byte less: refused.
  assert(big_may_borrow(kRecord16kBuffer, kRecord16kBuffer + kBigReserve));
  assert(!big_may_borrow(kRecord16kBuffer, kRecord16kBuffer + kBigReserve - 1));
  // Under the reserve (no underflow in the subtraction): refused, whatever the size.
  assert(!big_may_borrow(kSlotSize + 1, kBigReserve - 1));
  assert(!big_may_borrow(kSlotSize + 1, 0));
}

}  // namespace

int main() {
  handshake_state_goes_to_the_small_region();
  records_up_to_6k_keep_using_a_slot();
  a_bigger_record_borrows_the_heap();
  a_borrow_must_leave_the_reserve();
  std::puts("tls_region_policy_test: ok");
  return 0;
}
