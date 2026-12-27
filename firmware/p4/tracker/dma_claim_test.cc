// Ethernet and the tracker after the same memory (dma_claim.h).
#include "firmware/p4/tracker/dma_claim.h"

#include "rr_case.h"

namespace {

using namespace dma_claim;
constexpr size_t KB = 1024;
constexpr size_t kEthTakes = 32 * KB, kEthNeeds = 40 * KB;  // eth_p4.cpp
constexpr size_t kTrkTakes = 47 * KB, kTrkNeeds = 56 * KB;  // tracker_service.cpp

struct Lamp {
  size_t free;
  explicit Lamp(size_t f) : free(f) {
    set(kEth, 0);
    set(kTracker, 0);
  }
  size_t take_mem(size_t n) {
    free -= n;
    return n;
  }
};

}  // namespace

// The overlap: one has checked and not yet taken when the other checks. 60 KB is enough for
// either alone; both would leave the link nothing (60 - 47 - 32 < 0).
RR_CASE(the_tracker_checks_between_ethernets_check_and_take) {
  Lamp l(60 * KB);
  RR_CHECK(take(kEth, kEthTakes, kEthNeeds, [&] { return l.free; }));
  RR_CHECK(!take(kTracker, kTrkTakes, kTrkNeeds, [&] { return l.free; }));
  RR_CHECK(g_taking[kTracker] == 0);  // refused: withdrawn
}

RR_CASE(ethernet_checks_between_the_trackers_check_and_take) {
  Lamp l(60 * KB);
  RR_CHECK(take(kTracker, kTrkTakes, kTrkNeeds, [&] { return l.free; }));
  RR_CHECK(!take(kEth, kEthTakes, kEthNeeds, [&] { return l.free; }));
  set(kTracker, 0);
  RR_CHECK(take(kEth, kEthTakes, kEthNeeds, [&] { return l.free; }));
}

// The other's whole check lands inside ours, after our announcement: never both.
RR_CASE(one_check_inside_the_other_never_passes_both) {
  for (size_t f = 30 * KB; f < 120 * KB; f += 512) {
    for (int first = 0; first < 2; first++) {
      Lamp l(f);
      bool inner = false;
      const auto eth = [&](auto fn) { return take(kEth, kEthTakes, kEthNeeds, fn); };
      const auto trk = [&](auto fn) { return take(kTracker, kTrkTakes, kTrkNeeds, fn); };
      const auto plain = [&] { return l.free; };
      const bool outer = first ? eth([&] { inner = trk(plain); return l.free; })
                               : trk([&] { inner = eth(plain); return l.free; });
      if (outer && inner) RR_CHECK(f >= kEthTakes + kTrkTakes + 8 * KB);
    }
  }
}

// The other took its memory and stopped announcing while we looked: counted, not missed.
RR_CASE(memory_taken_during_the_check_is_seen) {
  Lamp l(90 * KB);
  RR_CHECK(take(kEth, kEthTakes, kEthNeeds, [&] { return l.free; }));
  RR_CHECK(!take(kTracker, kTrkTakes, kTrkNeeds, [&] {
    l.take_mem(kEthTakes);
    set(kEth, 0);
    return l.free;
  }));
}

RR_CASE(both_run_where_there_is_room_for_both) {
  Lamp l(100 * KB);
  RR_CHECK(take(kEth, kEthTakes, kEthNeeds, [&] { return l.free; }));
  RR_CHECK(take(kTracker, kTrkTakes, kTrkNeeds, [&] { return l.free; }));
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "dma_claim"); }
