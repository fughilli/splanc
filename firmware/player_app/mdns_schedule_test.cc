// Host tests for the mDNS announcement schedule (mdns_schedule.h, #2213).
#include "mdns_schedule.h"

#include <cstdio>

namespace {

int g_fail = 0;
#define CHECK(c)                                                                 \
  do {                                                                           \
    if (!(c)) {                                                                  \
      std::fprintf(stderr, "%s:%d: CHECK(%s) failed\n", __FILE__, __LINE__, #c); \
      g_fail++;                                                                  \
    }                                                                            \
  } while (0)

using lm_mdns::Schedule;

const uint8_t kA[4] = {10, 0, 0, 7};
const uint8_t kB[4] = {10, 0, 0, 9};

// Run the loop from `from` to `to` ms in 10 ms passes, idle throughout; count announcements.
int announce(Schedule &s, bool leased, const uint8_t *ip, uint32_t from, uint32_t to) {
  int n = 0;
  for (uint32_t t = from; t < to; t += 10) {
    s.on_lease(leased, ip, false);
    if (leased && s.due(t)) {
      s.sent(t);
      n++;
    }
  }
  return n;
}

void test_first_lease_burst_then_refresh() {
  Schedule s;
  CHECK(announce(s, false, kA, 0, 5000) == 0);       // no lease: nothing
  CHECK(announce(s, true, kA, 5000, 9000) == 3);     // the burst, 1 s apart
  CHECK(announce(s, true, kA, 9000, 60000) == 0);    // then quiet...
  CHECK(announce(s, true, kA, 60000, 110000) == 1);  // ...and one a minute
}

// #2213: a re-join that gets the SAME address (deauth, router restart, #2138's dead-link drop)
// restarts the burst. Before, nothing was announced until the old 60 s refresh came round.
void test_rejoin_same_address_restarts_burst() {
  Schedule s;
  announce(s, true, kA, 0, 10000);  // joined, burst done; last announcement at ~3 s
  CHECK(announce(s, false, kA, 10000, 15000) == 0);  // the link drops
  CHECK(s.on_lease(true, kA, false) == Schedule::kRejoined);
  CHECK(announce(s, true, kA, 15000, 19000) == 3);  // burst again, at once
}

void test_new_address_restarts_burst() {
  Schedule s;
  announce(s, true, kA, 0, 10000);
  CHECK(s.on_lease(true, kB, false) == Schedule::kNewAddress);
  CHECK(announce(s, true, kB, 10000, 14000) == 3);
  CHECK(s.ip()[3] == 9);
}

void test_renewal_adds_one() {
  Schedule s;
  announce(s, true, kA, 0, 10000);
  CHECK(s.on_lease(true, kA, true) == Schedule::kNone);
  CHECK(announce(s, true, kA, 10000, 14000) == 1);
  // A renewal mid-burst doesn't cut it short.
  Schedule m;
  announce(m, true, kA, 0, 1500);
  m.on_lease(true, kA, true);
  CHECK(announce(m, true, kA, 1500, 5000) == 2);
}

void test_rename_restarts_burst() {
  Schedule s;
  announce(s, true, kA, 0, 10000);
  s.restart();
  CHECK(announce(s, true, kA, 10000, 14000) == 3);
}

}  // namespace

int main() {
  test_first_lease_burst_then_refresh();
  test_rejoin_same_address_restarts_burst();
  test_new_address_restarts_burst();
  test_renewal_adds_one();
  test_rename_restarts_burst();
  if (g_fail) std::fprintf(stderr, "%d check(s) failed\n", g_fail);
  return g_fail ? 1 : 0;
}
