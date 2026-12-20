// When to end the BLE link Improv provisioning left behind (host-tested: ble_retire_test.cc).
//
// After a successful provision the app reads the redirect and disconnects. A central that
// vanishes instead (the app killed, the tab closed, the phone walked away) leaves the
// controller holding the link, and its ~8 KB of host buffers, until the supervision
// timeout (up to 20 s) - right when a map upload over Wi-Fi wants that headroom on a
// high-LED lamp. The wss-client edge (netstack_transport.cpp serve_slot) only retires the
// link when a wss client shows up, which a vanished app never does.
//
// So: once the redirect is out (Wi-Fi is up by then: it carries the board's address) and
// the central has heard it, give it kGraceMs to disconnect on its own or to start using
// the player service (a kiosk visitor, the app's offline link: a live session, kept). If
// it does neither, the lamp ends the link itself. An undelivered redirect waits up to
// kDeliverCapMs (the central may be slow to ack, never a reason to hold the link forever).
#pragma once

#include <cstdint>

namespace ble_retire {

constexpr uint32_t kGraceMs = 5000;
constexpr uint32_t kDeliverCapMs = 15000;

class Retire {
 public:
  // The provisioning redirect was queued (improv_ble_send_redirect). The firmware re-sends
  // it until the central acks (netstack_transport.cpp redirect_send_due): a re-send while
  // armed keeps the first one's clock, or a silent central would never be retired.
  void on_provisioned(uint32_t now_ms) {
    if (armed_) return;
    armed_ = true;
    t0_ = now_ms;
    delivered_ms_ = 0;
    delivered_ = false;
  }

  // Each loop pass. True (once per provisioning) = disconnect the link now.
  bool poll(uint32_t now_ms, bool connected, bool player_used, bool redirect_pending) {
    if (!armed_) return false;
    if (!connected || player_used) {  // gone by itself, or a live player session: keep
      armed_ = false;
      return false;
    }
    if (!delivered_ && !redirect_pending) {
      delivered_ = true;
      delivered_ms_ = now_ms;
    }
    const bool grace_over = delivered_ && now_ms - delivered_ms_ >= kGraceMs;
    const bool cap_over = now_ms - t0_ >= kDeliverCapMs;
    if (!grace_over && !cap_over) return false;
    armed_ = false;
    return true;
  }

  bool armed() const { return armed_; }

 private:
  bool armed_ = false;
  bool delivered_ = false;
  uint32_t t0_ = 0;
  uint32_t delivered_ms_ = 0;
};

}  // namespace ble_retire
