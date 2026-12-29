#pragma once
// Rejoin guards for the heapless netstack's STA join with a STABLE (factory) MAC
// (sta_mac.h). Pure (no radio / clock access), host-tested in join_guard_test.cc.
//
// The failure: a board that resets without a goodbye (crash, watchdog, power cut, a
// flash) comes back with the same MAC while the AP still holds the old association for
// it. Measured on the rig APs (brcmfmac FullMAC on the Pi 5s, a USB dongle AP on
// rig-4/5; both NetworkManager/wpa_supplicant AP mode, pmf=0, and our RSN IE asks for no
// PMF, so this is not 802.11w SA Query): for 30-80 s, until the AP's inactivity timer
// reaps the stale station, it answered none of the new boot's Authentication frames and
// ignored its disassoc + deauth. Field impact: a lamp off the control link for >30 s
// after every such reset (ctrldrop FINDINGS "Fast rejoin").
//
// What is in play, and what each guard does:
//
//  - Sequence numbers (SeqStart). Every mgmt/data frame's Sequence Control is stamped
//    by the radio FFI (wifi_sta_ffi.rs stamp_tx_seq) from ONE counter, which used to
//    start at 0 every boot: an AP that keeps the last sequence number it saw from a
//    station (802.11 duplicate detection, §10.3.2.14; some AP firmware drops anything not
//    "newer") sees the new boot's frames as old ones from that station. (#336 seeded and
//    jumped a C++ counter for this, but the FFI re-stamped every frame, so none of it
//    reached the air.) Now a boot starts where the previous one stopped when it can know
//    that (a soft reset: crash, watchdog, firmware restart, carried in RTC memory), else
//    at a random point, and the resend below jumps the counter half the space, which
//    puts the next frames "newer" than any number the AP holds.
//  - Goodbye (AuthWatch resend): disassoc + deauth for the old association before the
//    first auth of a boot, re-sent with a jump every kResendMs while auth is unanswered,
//    but not while the AP is building an association it answered for (then our
//    "goodbye" tears it down: the AP's reason-6 deauths on rig-2). Once a join completes
//    the AP holds a full station for us, so after a link drop that sent no goodbye (new
//    credentials over the wired PROV, a lost link) unanswered auth means that station is
//    stale again: the resend is armed again on link-up (AuthWatch::on_joined). Without
//    it a board re-provisioned to the network it had just left never rejoined (mesh_smoke
//    rejoin: the AP ignored every auth for > 3 min).
//  - MAC ladder (MacStep): if auth is still unanswered kFallbackMs after the first try
//    (an AP the scan saw on the air), the boot moves to its ALTERNATE MAC: the factory MAC
//    with the locally-administered bit set. Stable per device, so the AP's DHCP gives it
//    its own lease back every time (one more address, not a new one per reset). If that
//    is stale too (the previous boot ended on it), a per-boot random MAC. The next boot
//    starts from the factory MAC again (whose stale station the AP has reaped by then;
//    our ACKs no longer keep it alive once we answer to another address).
//  - Association (AssocWatch): the Association Request was sent once and the join went
//    back to auth after 1 s without a response; on rig-2 the AP answered later, and each
//    restart (with its disassoc + deauth) reset what it had built, 66 s of churn. Now the
//    request is re-sent every kAssocResendMs, up to kAssocTries (3 s, mac80211's three
//    tries at AP-firmware pace), and only then does the join restart from auth.
#include <cstdint>
#include <cstring>

namespace lm_join {

constexpr uint16_t kSeqMask = 0x0fff;  // 12-bit 802.11 sequence number
// Frames a boot may send after its last saved number (the loop saves once per pass,
// ~20 ms; a TLS burst is a few dozen frames).
constexpr uint16_t kCarryMargin = 256;
// The first jump moves half the space, so the next frame is "newer" than ANY number an AP
// holds within a half-space window of the last; later ones a quarter, for an AP whose
// window is narrower (four positions cover every quadrant).
constexpr uint16_t kJumpFirst = 2048;
constexpr uint16_t kJumpNext = 1024;

// RTC record of the next sequence number (survives a soft reset, not a power cut): the
// number in the low 12 bits, a check in the high half so garbage after power-on reads
// invalid.
constexpr uint32_t kCarryTag = 0x5ec0;
inline uint32_t carry_pack(uint16_t seq) {
  seq &= kSeqMask;
  return ((uint32_t)(kCarryTag ^ seq) << 16) | seq;
}
inline bool carry_unpack(uint32_t rec, uint16_t *seq) {
  const uint16_t s = (uint16_t)(rec & 0xffff);
  if (s > kSeqMask || (rec >> 16) != (uint32_t)(kCarryTag ^ s)) return false;
  *seq = s;
  return true;
}

// Where this boot's sequence numbers start: past the previous boot's (a valid carry
// record), else a random point.
inline uint16_t boot_seq(bool carried, uint16_t carry, uint16_t random) {
  return carried ? (uint16_t)((carry + kCarryMargin) & kSeqMask) : (uint16_t)(random & kSeqMask);
}

// The counter after jump number `n` (0-based) from `seq`.
inline uint16_t jumped(uint16_t seq, uint32_t n) {
  return (uint16_t)((seq + (n == 0 ? kJumpFirst : kJumpNext)) & kSeqMask);
}

// --- MAC ladder ----------------------------------------------------------------------
enum class MacStep : uint8_t { kFactory = 0, kAlternate = 1, kRandom = 2 };

inline MacStep next_step(MacStep s) {
  return s == MacStep::kFactory ? MacStep::kAlternate : MacStep::kRandom;
}
inline const char *step_name(MacStep s) {
  return s == MacStep::kFactory ? "factory" : s == MacStep::kAlternate ? "alternate" : "random";
}

// The device's alternate station MAC: the factory MAC, locally administered (bit 1 of the
// first octet), unicast. Never equal to the factory MAC, stable across boots.
inline void alternate_mac(const uint8_t factory[6], uint8_t out[6]) {
  memcpy(out, factory, 6);
  out[0] = (uint8_t)((factory[0] | 0x02) & 0xfe);
  if (memcmp(out, factory, 6) == 0) out[5] ^= 0x80;  // a factory MAC that already was LAA
}

// --- Unanswered authentication ---------------------------------------------------------
constexpr uint32_t kResendMs = 500;     // re-send disassoc + deauth (+ seq jump) this often
constexpr uint32_t kFallbackMs = 3000;  // then move down the MAC ladder
// How long an earlier answer holds the goodbye back once the AP has gone quiet. Longer than
// an association takes with all its tries (kAssocTries), so it never cuts into one the AP is
// building. Without an end, a lamp whose AP had answered once and then went quiet never said
// goodbye again and stayed off (#2215: > 60 s of unanswered auth).
constexpr uint32_t kAnsweredHoldMs = 10000;

inline bool at_or_after(uint32_t a, uint32_t b) { return (int32_t)(a - b) >= 0; }

class AuthWatch {
 public:
  // An Authentication request went out (first of a burst starts the clock).
  void on_auth_sent(uint32_t now, bool acked = false) {
    if (!waiting_) {
      waiting_ = true;
      since_ = now;
      last_resend_ = now;
    }
    tries_++;
    if (acked) acked_++;
  }
  // Any Authentication response (accepted or refused) from the AP: it hears this MAC.
  void on_auth_response() {
    waiting_ = false;
    answered_ = true;
    known_ = true;
    tries_ = acked_ = 0;
  }
  // The join completed (4-way done): the AP now holds a full station for this MAC. If
  // the link later drops without a goodbye, unanswered auth means that station is stale,
  // so the goodbye resend is armed again (the MAC stays known: no ladder fall-back).
  void on_joined() {
    waiting_ = false;
    answered_ = false;
    tries_ = acked_ = 0;
  }
  // Re-send the disassoc + deauth now? Not while the AP is building the association it
  // answered this join attempt for: up to kAnsweredHoldMs of silence.
  bool resend_due(uint32_t now) {
    if (!waiting_ || !at_or_after(now, last_resend_ + kResendMs)) return false;
    if (answered_ && !at_or_after(now, since_ + kAnsweredHoldMs)) return false;
    last_resend_ = now;
    return true;
  }
  // Move down the MAC ladder now? Only for a MAC the AP has never answered (an AP that
  // answered once and then went quiet is not holding a stale station we can't clear).
  bool fall_back(uint32_t now) const {
    return waiting_ && !known_ && at_or_after(now, since_ + kFallbackMs);
  }
  // A new join attempt (new AP, new credentials): a fresh clock, same MAC.
  void reset() {
    waiting_ = false;
    tries_ = acked_ = 0;
  }
  // A new MAC, or a new AP (other credentials, another BSSID): nothing about the old
  // pairing carries over.
  void new_mac() {
    reset();
    answered_ = false;
    known_ = false;
  }
  void new_ap() { new_mac(); }
  bool waiting() const { return waiting_; }
  bool answered() const { return answered_; }
  bool known() const { return known_; }
  uint32_t tries() const { return tries_; }
  uint32_t acked() const { return acked_; }
  uint32_t waited_ms(uint32_t now) const { return waiting_ ? now - since_ : 0; }

 private:
  bool waiting_ = false;
  bool answered_ = false;  // the AP answered this join attempt (it is building our association)
  bool known_ = false;     // the AP has ever answered this MAC (no MAC-ladder fall-back)
  uint32_t since_ = 0;
  uint32_t last_resend_ = 0;
  uint32_t tries_ = 0;
  uint32_t acked_ = 0;
};

// --- Association -------------------------------------------------------------------------
constexpr uint32_t kAssocResendMs = 1000;
constexpr uint32_t kAssocTries = 3;

class AssocWatch {
 public:
  enum class Action : uint8_t { kWait, kResend, kRestart };
  // The first Association Request of this attempt went out.
  void start(uint32_t now) {
    last_ = now;
    tries_ = 1;
  }
  Action poll(uint32_t now) {
    if (!at_or_after(now, last_ + kAssocResendMs)) return Action::kWait;
    if (tries_ >= kAssocTries) return Action::kRestart;
    tries_++;
    last_ = now;
    return Action::kResend;
  }
  uint32_t tries() const { return tries_; }

 private:
  uint32_t last_ = 0;
  uint32_t tries_ = 0;
};

}  // namespace lm_join
