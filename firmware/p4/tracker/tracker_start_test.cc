// The tracker's start policy and all-or-nothing queue creation (tracker_start.h).
#include "firmware/p4/tracker/tracker_start.h"

#include <cstdlib>
#include <string>
#include <vector>

#include "rr_case.h"

namespace {

const trk::QueueSpec kSpec[] = {{"reports", 1024, 80}, {"adopt", 8, 32}, {"jobs", 8, 8}, {"results", 8, 8}};
constexpr size_t kN = sizeof kSpec / sizeof kSpec[0];

struct Heap {
  int fail_at = -1;  // the n-th create (0-based) returns nullptr
  int made = 0, live = 0;
  std::vector<unsigned> sizes;
  void *make(unsigned depth, unsigned size) {
    sizes.push_back(depth * size);
    if (made++ == fail_at) return nullptr;
    live++;
    return malloc(depth * size);
  }
  void release(void *p) {
    live--;
    free(p);
  }
};

}  // namespace

// v1.19.0: xQueueCreate(1024, 80) returned NULL on a 1620-LED lamp and the service ran on
// anyway; the first uxQueueMessagesWaiting(NULL) asserted. The reports queue failing must
// leave nothing behind and say which one failed.
RR_CASE(the_reports_queue_failing_leaves_no_queue_and_names_it) {
  Heap h;
  h.fail_at = 0;
  void *q[kN];
  const char *failed = trk::make_queues(kSpec, kN, q, [&](unsigned d, unsigned s) { return h.make(d, s); },
                                        [&](void *p) { h.release(p); });
  RR_CHECK(failed != nullptr);
  RR_CHECK(std::string(failed) == "reports");
  for (void *p : q) RR_CHECK(p == nullptr);
  RR_CHECK(h.live == 0);
  RR_CHECK(h.made == 1);  // stopped at the first failure
}

RR_CASE(a_later_queue_failing_releases_the_ones_made) {
  for (int at = 1; at < (int)kN; at++) {
    Heap h;
    h.fail_at = at;
    void *q[kN];
    const char *failed = trk::make_queues(kSpec, kN, q, [&](unsigned d, unsigned s) { return h.make(d, s); },
                                          [&](void *p) { h.release(p); });
    RR_CHECK(failed != nullptr);
    RR_CHECK(std::string(failed) == kSpec[at].name);
    RR_CHECK(h.live == 0);
    for (void *p : q) RR_CHECK(p == nullptr);
  }
}

RR_CASE(all_made_when_there_is_memory) {
  Heap h;
  void *q[kN];
  RR_CHECK(trk::make_queues(kSpec, kN, q, [&](unsigned d, unsigned s) { return h.make(d, s); },
                            [&](void *p) { h.release(p); }) == nullptr);
  for (void *p : q) RR_CHECK(p != nullptr);
  RR_CHECK(h.live == (int)kN);
  for (void *p : q) h.release(p);
}

// Never during an OTA trial boot, never on a lamp without a tracker, never twice, and not
// again after it failed (no retry storm on a short heap).
RR_CASE(starts_only_confirmed_configured_once) {
  RR_CHECK(trk::want_start(false, false, true, true));
  RR_CHECK(!trk::want_start(false, false, false, true));  // the trial boot
  RR_CHECK(!trk::want_start(false, false, true, false));  // no tracker set up (the radiolarians)
  RR_CHECK(!trk::want_start(true, false, true, true));    // running
  RR_CHECK(!trk::want_start(false, true, true, true));    // failed: stays off until reboot
}

// Ethernet first, but a bring-up that never ends (a PHY that hangs) only delays the tracker.
RR_CASE(waits_for_ethernet_but_not_forever) {
  RR_CHECK(!trk::want_start(false, false, true, true, true, 0));
  RR_CHECK(!trk::want_start(false, false, true, true, true, trk::kEthWaitUs - 1));
  RR_CHECK(trk::want_start(false, false, true, true, true, trk::kEthWaitUs));
  RR_CHECK(trk::want_start(false, false, true, true, false, 0));  // ended, or no Ethernet
  RR_CHECK(!trk::want_start(false, false, false, true, false, trk::kEthWaitUs));
}

// A refusal for memory is asked again, at a fixed interval and a fixed number of times.
RR_CASE(memory_refusal_is_asked_again_a_few_times) {
  trk::Retry r;
  RR_CHECK(r.due(0));
  int64_t now = 5000;
  int looks = 0;
  for (bool on = true; on; now += 1000) {
    if (!r.due(now)) continue;
    looks++;
    on = r.again(now);
    RR_CHECK(!r.due(now + trk::kRetryUs - 1));
    RR_CHECK(r.due(now + trk::kRetryUs));
  }
  RR_CHECK(looks == trk::kTries);
  RR_CHECK(now < 5000 + trk::kTries * (trk::kRetryUs + 1000));
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "tracker_start"); }
