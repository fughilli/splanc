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

// A refusal for memory is asked again for as long as the lamp runs: a few times quickly, then
// slowly, and the user hears of it once the quick ones are used up.
RR_CASE(memory_refusal_is_asked_again_for_good) {
  trk::Retry r;
  RR_CHECK(r.due(0));
  int64_t now = 5000;
  for (int i = 1; i <= 100; i++) {
    RR_CHECK(r.due(now));
    RR_CHECK(r.tell() == (i > trk::kQuick));
    r.again(now);
    const int64_t wait = i < trk::kQuick ? trk::kRetryUs : trk::kSlowUs;
    RR_CHECK(!r.due(now + wait - 1));
    now += wait;
  }
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "tracker_start"); }
