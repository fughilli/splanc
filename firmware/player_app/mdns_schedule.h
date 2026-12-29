// When the lamp announces its mDNS records (netstack_transport.cpp): a burst of three, 1 s
// apart (RFC 6762 §8.3), whenever it (re)joins the network, then one every 60 s (an
// IGMP-snooping AP ages out a silent member in ~260 s); one more after a lease renewal.
// Header-only and pure so the rules are host-tested (mdns_schedule_test.cc).
#pragma once

#include <stdint.h>
#include <string.h>

namespace lm_mdns {

class Schedule {
 public:
  enum Restart : uint8_t { kNone, kNewAddress, kRejoined };

  // Once per netstack loop pass, before due(): the lease state and the leased address.
  // A burst restarts on a new address and also on every new lease with the same address
  // (a re-join after a deauth, a router restart or an expired lease: the AP and the
  // browsers forgot us, and the old 60 s refresh could be a minute away).
  Restart on_lease(bool leased, const uint8_t ip[4], bool renewed) {
    if (!leased) {
      leased_ = false;
      return kNone;
    }
    Restart r = kNone;
    if (memcmp(ip_, ip, 4) != 0) {
      r = ip_[0] != 0 ? kNewAddress : kNone;  // (the first lease is no news)
      memcpy(ip_, ip, 4);
      restart();
    } else if (!leased_) {
      r = kRejoined;
      restart();
    } else if (renewed && sent_ >= 3) {
      sent_ = 2;  // one more announcement on the next idle tick
      last_ms_ = 0;
    }
    leased_ = true;
    return r;
  }

  // A rename: the burst again under the new name (after the goodbye).
  void restart() {
    sent_ = 0;
    last_ms_ = 0;
  }

  // An announcement is due (the caller also needs idle and no group-TX quiet window).
  bool due(uint32_t now_ms) const { return now_ms - last_ms_ > (sent_ < 3 ? 1000u : 60000u); }
  // One was sent; true for the first of a burst (the log line).
  bool sent(uint32_t now_ms) {
    last_ms_ = now_ms;
    return sent_++ == 0;
  }
  const uint8_t *ip() const { return ip_; }

 private:
  uint8_t ip_[4] = {0, 0, 0, 0};
  uint32_t last_ms_ = 0, sent_ = 0;
  bool leased_ = false;
};

}  // namespace lm_mdns
