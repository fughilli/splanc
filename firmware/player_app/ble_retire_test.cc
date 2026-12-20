// Host test for ble_retire.h: the post-provision BLE link is ended after the grace period
// unless the central left by itself or is using the player service.
#include "firmware/player_app/ble_retire.h"

#include <cassert>
#include <cstdio>

using ble_retire::kDeliverCapMs;
using ble_retire::kGraceMs;
using ble_retire::Retire;

int main() {
  {  // Never provisioned: never disconnects.
    Retire r;
    assert(!r.poll(100000, true, false, false));
  }
  {  // A vanished central: the link ends kGraceMs after the redirect was delivered, once.
    Retire r;
    r.on_provisioned(1000);
    assert(!r.poll(1000, true, false, true));    // redirect still going out
    assert(!r.poll(1400, true, false, false));   // delivered at 1400
    assert(!r.poll(1400 + kGraceMs - 1, true, false, false));
    assert(r.poll(1400 + kGraceMs, true, false, false));
    assert(!r.poll(1400 + kGraceMs + 1, true, false, false));  // only once
    assert(!r.armed());
  }
  {  // The central disconnected by itself: nothing to do, ever (a later central is kept).
    Retire r;
    r.on_provisioned(0);
    assert(!r.poll(10, true, false, false));
    assert(!r.poll(2000, false, false, false));
    assert(!r.poll(60000, true, false, false));
  }
  {  // A live player session (kiosk visitor, offline app link) is kept.
    Retire r;
    r.on_provisioned(0);
    assert(!r.poll(10, true, false, false));
    assert(!r.poll(3000, true, true, false));
    assert(!r.poll(60000, true, false, false));
  }
  {  // A redirect never acked: the cap still frees the link.
    Retire r;
    r.on_provisioned(500);
    assert(!r.poll(500 + kDeliverCapMs - 1, true, false, true));
    assert(r.poll(500 + kDeliverCapMs, true, false, true));
  }
  {  // Re-sends of the redirect (until the central acks) keep the first clock.
    Retire r;
    r.on_provisioned(0);
    assert(!r.poll(1000, true, false, true));
    r.on_provisioned(2000);
    assert(!r.poll(2000, true, false, false));  // delivered at 2000
    r.on_provisioned(3000);
    assert(!r.poll(2000 + kGraceMs - 1, true, false, false));
    assert(r.poll(2000 + kGraceMs, true, false, false));
  }
  {  // A later provisioning (the first ended) starts a new clock.
    Retire r;
    r.on_provisioned(0);
    assert(!r.poll(100, false, false, false));  // the central left: disarmed
    r.on_provisioned(40000);
    assert(!r.poll(40000, true, false, false));
    assert(!r.poll(40000 + kGraceMs - 1, true, false, false));
    assert(r.poll(40000 + kGraceMs, true, false, false));
  }
  {  // millis() wrap.
    Retire r;
    const uint32_t t = 0xFFFFFF00u;
    r.on_provisioned(t);
    assert(!r.poll(t, true, false, false));
    assert(r.poll(t + kGraceMs, true, false, false));
  }
  std::puts("ble_retire_test: OK");
  return 0;
}
