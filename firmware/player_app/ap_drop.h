// A deauthentication or disassociation from our AP, before the station acts on it (#1793).
//
// The C6's MAC hands up every frame, also one whose FCS failed: a frame damaged on the air
// reaches the transport unflagged (the RX vector's rx_state / rxend_state stay 0 on a bad
// FCS). Encrypted data and the mesh envelope reject such a frame by their MIC; a deauth or
// disassoc carries none (no PMF), so a damaged frame of ours whose first byte lands on
// 0xc0 / 0xa0 (a QoS Null 0xc8 is one bit from a deauth, QoS data 0x88 two from a disassoc;
// their QoS control sits where the reason does) used to drop the link: re-join, lease and
// every wss session gone (CI 51180468887: "WiFi DISASSOC (reason=0)", the AP still holding
// the association).
//
// The FCS can't be checked: the reap keeps the MPDU and not its 4 FCS bytes (#1793's census,
// rig-2: the RX vector's sig_len, FCS included, ran past the reaped frame on every one of
// ~42,000 frames). So a reserved reason code (0, or past the defined ones) is not acted on:
// the observed false disconnect was reason 0, and a damaged beacon's "reason" is its TSF's
// low bits. Every defined reason acts at once, unicast or group-addressed, as before.
//
// Not done: confirming a defined-reason one with the AP (a null-data frame, or waiting for a
// second deauth). The AP ACKs any frame addressed to it, associated or not, and an AP that
// dropped us need not send another deauth: the lamp would believe itself associated with no
// way back, as the transport has no dead-link watchdog. A damaged QoS frame whose QoS control
// reads as a defined reason (TID 1-7) therefore still drops the link (#1793 follow-up: the
// watchdog first, then such a re-check is safe).
#pragma once

#include <cstdint>

namespace lm_join {

enum class ApDrop : uint8_t {
  kAct,        // drop the link and re-join
  kBadReason,  // a reserved reason code: a damaged frame, not from the AP
};

// Reason codes 1..66 are defined (IEEE 802.11-2020 Table 9-49); 0 is reserved.
inline bool ap_drop_reason_defined(uint16_t r) { return r >= 1 && r <= 66; }

// `f`/`n`: the frame as handed up (FC first). Its A1 / A2 / A3 have already matched us (or a
// group address) and our AP.
inline ApDrop ap_drop_check(const uint8_t *f, uint32_t n) {
  const uint16_t reason = n >= 26 ? uint16_t(f[24] | f[25] << 8) : 0;
  return ap_drop_reason_defined(reason) ? ApDrop::kAct : ApDrop::kBadReason;
}

}  // namespace lm_join
