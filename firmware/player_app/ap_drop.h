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
// ~42,000 frames). So:
//   - a reserved reason code (0, or past the defined ones) is not acted on: the observed
//     false disconnect was reason 0, and a damaged beacon's "reason" is its TSF's low bits;
//   - a unicast one with a defined reason acts at once, as before;
//   - a group-addressed one (a router restarting deauthenticates everyone) is re-checked with
//     the AP first: a null-data frame to it, up to kApRecheckTries attempts within
//     kApRecheckUs. Any ACK: the AP is there, stay; if it really dropped us it answers our frame
//     with a unicast deauth (class 3 frame from a station not associated, reason 7), which acts
//     by the rule above. No ACK at all (the AP gone or restarting): act. Busy air can't turn
//     this into a false drop of its own: it takes a damaged group deauth with a defined reason
//     AND at least kApRecheckGone attempts, and every one sent, unanswered.
//
// Not done: confirming a unicast one the same way (act only on a second deauth after our
// frame). An AP that sends one deauth and then ignores the station's frames without another
// would leave the lamp believing itself associated with no way back (the transport has no
// dead-link watchdog), so a damaged QoS frame whose QoS control reads as a defined reason
// (TID 1-7) still drops the link (#1793).
#pragma once

#include <cstdint>

namespace lm_join {

enum class ApDrop : uint8_t {
  kAct,        // drop the link and re-join
  kBadReason,  // a reserved reason code: a damaged frame, not from the AP
  kRecheck,    // group-addressed: ask the AP first (ap_drop_after_recheck)
};

// Reason codes 1..66 are defined (IEEE 802.11-2020 Table 9-49); 0 is reserved.
inline bool ap_drop_reason_defined(uint16_t r) { return r >= 1 && r <= 66; }

// `f`/`n`: the frame as handed up (FC first). Its A1 / A2 / A3 have already matched us (or a
// group address) and our AP.
inline ApDrop ap_drop_check(const uint8_t *f, uint32_t n) {
  const uint16_t reason = n >= 26 ? uint16_t(f[24] | f[25] << 8) : 0;
  if (!ap_drop_reason_defined(reason)) return ApDrop::kBadReason;
  return (f[4] & 0x01) ? ApDrop::kRecheck : ApDrop::kAct;
}

// The re-check's bounds: attempts (each waits for its ACK, ~12 ms at 1 Mb/s), and in all.
constexpr uint32_t kApRecheckTries = 6;
constexpr uint32_t kApRecheckUs = 200000;

// Unanswered attempts it takes, with no ACK at all, before the AP counts as gone. Fewer (the
// TX queue would not take the frame in time): not evidence of anything, stay.
constexpr uint32_t kApRecheckGone = 3;

// After kRecheck: act? Only when no attempt was ACKed and at least kApRecheckGone went out
// unanswered (the AP gone or restarting). An ACK: stay; a real drop comes back as a unicast
// deauth.
inline bool ap_drop_after_recheck(bool ap_acked, uint32_t unanswered) {
  return !ap_acked && unanswered >= kApRecheckGone;
}

}  // namespace lm_join
