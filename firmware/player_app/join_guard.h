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

// --- The key exchange's first message ------------------------------------------------------
// The AP answered our Association Request, but starts the key exchange only once it has seen
// our ACK of that answer. If it hasn't, it repeats the answer (retry flag) and then gives
// the association up, while we wait: 4 s until the join restarts (#2185, on two kinds of
// AP). So a repeated answer that no key message follows is asked about at once, and silence
// after kKeySilentMs: the Association Request again, without a goodbye, which an AP that did
// see the ACK takes as a new start of the same exchange. The restart after 4 s stays.
constexpr uint32_t kKeyRepeatMs = 200;    // after the last repeated answer
constexpr uint32_t kKeySilentMs = 1500;   // an AP repeats a lost first key message within 1 s
constexpr uint32_t kKeyRestartMs = 4000;  // since the association, however often we asked
constexpr uint32_t kKeyAsks = 2;
constexpr uint32_t kKeyLost = 3;  // requests the AP didn't confirm: sent again, not counted in kKeyAsks

class KeyWatch {
 public:
  enum class Action : uint8_t { kWait, kAssociate, kRestart };
  // The first association answer of this attempt.
  void start(uint32_t now) {
    since_ = last_ = now;
    asks_ = lost_ = 0;
    repeated_ = key_ = false;
  }
  // Another association answer while we wait for the key exchange: a repeat of one we have
  // (`retry`), or the answer to our second request.
  void on_answer(uint32_t now, bool retry) {
    last_ = now;
    repeated_ = retry;
  }
  // The AP didn't confirm the request that kAssociate asked for: it likely never got it, so it
  // goes out again after kKeyRepeatMs and doesn't use up one of the kKeyAsks.
  void on_lost() {
    if (lost_ >= kKeyLost || asks_ == 0) return;
    lost_++;
    asks_--;
    repeated_ = true;
  }
  // A key message: the AP counts us in; from here only the restart applies.
  void on_key() { key_ = true; }
  Action poll(uint32_t now) {
    if (at_or_after(now, since_ + kKeyRestartMs + 1)) return Action::kRestart;
    if (key_ || asks_ >= kKeyAsks) return Action::kWait;
    // Too late to help, and sending could hold the restart back.
    if (at_or_after(now, since_ + kKeyRestartMs - kKeyRepeatMs)) return Action::kWait;
    if (!at_or_after(now, last_ + (repeated_ ? kKeyRepeatMs : kKeySilentMs))) return Action::kWait;
    asks_++;
    last_ = now;
    was_repeat_ = repeated_;
    repeated_ = false;
    return Action::kAssociate;
  }
  bool was_repeat() const { return was_repeat_; }  // why the last kAssociate was given

 private:
  uint32_t since_ = 0;
  uint32_t last_ = 0;
  uint32_t asks_ = 0;
  uint32_t lost_ = 0;
  bool repeated_ = false;
  bool was_repeat_ = false;
  bool key_ = false;
};

// --- An AP that vanishes without a word --------------------------------------------------
// A router that is unplugged, or whose name comes back under another radio address (a new
// router, another mesh node), sends no deauth: the link looked up for as long as the board
// ran. An AP beacons about ten times a second, so none of its frames for kApQuietMs means it
// is out of reach or our receiver missed them. The board then asks: a null frame, whose ACK
// is proof enough that the AP is there (a busy channel or a render burst can hide beacons,
// and dropping a good link is worse than noticing a dead one a few seconds later). Only
// kApAsks unanswered ones in a row end the link.
constexpr uint32_t kApQuietMs = 6000;
constexpr uint32_t kApAskEveryMs = 1000;
constexpr uint32_t kApAsks = 5;
constexpr uint32_t kApBlindMs = 1000;  // a pass this late heard nothing because it didn't listen

class ApWatch {
 public:
  enum class Action : uint8_t { kWait, kAsk, kLost };
  // Every loop pass. `up`: the link is up and the radio is on the AP's channel; `heard`: a
  // frame of the AP arrived since the last pass.
  Action poll(uint32_t now, bool up, bool heard) {
    const bool blind = !on_ || now - polled_ > kApBlindMs;
    on_ = up;
    polled_ = now;
    if (!up || heard || blind) {
      quiet_since_ = now;
      asks_ = 0;
      return Action::kWait;
    }
    if (!at_or_after(now, quiet_since_ + kApQuietMs + asks_ * kApAskEveryMs)) return Action::kWait;
    if (asks_ >= kApAsks) {
      on_ = false;
      return Action::kLost;
    }
    asks_++;
    return Action::kAsk;
  }
  // The AP ACKed the question.
  void on_answer() {
    quiet_since_ = polled_;
    asks_ = 0;
  }
  uint32_t quiet_ms(uint32_t now) const { return now - quiet_since_; }

 private:
  bool on_ = false;
  uint32_t polled_ = 0;
  uint32_t quiet_since_ = 0;
  uint32_t asks_ = 0;
};

// The search for an AP that vanished scans ever less often, up to once a minute, and between
// scans the radio waits on the AP's old channel. A frame from its address there means it is
// back: worth a scan at once. Heard but not found again and again (a router with a new name),
// each such scan waits twice as long, up to the search's own minute.
constexpr uint32_t kReturnGapMs = 5000;
constexpr uint32_t kReturnGapMaxMs = 60000;
// One that comes back on another channel isn't heard there. With the default schedule's
// longest gap (60 s) plus the scan and the join, the board was back only after 63 s; this gap
// keeps it under a minute.
constexpr uint32_t kLostGapMs = 50000;

class ReturnWatch {
 public:
  void on_lost(uint32_t now) {
    on_ = true;
    next_ = now;
    gap_ = kReturnGapMs;
  }
  // `searching`: still looking for the network, and not scanning right now; `joined`: found it.
  // True: scan now.
  bool poll(uint32_t now, bool searching, bool joined, bool heard) {
    if (joined) on_ = false;
    if (!on_ || !searching || !heard || !at_or_after(now, next_)) return false;
    next_ = now + gap_;
    gap_ = gap_ * 2 < kReturnGapMaxMs ? gap_ * 2 : kReturnGapMaxMs;
    return true;
  }
  // The search's gap before the next scan, from the one the policy asks for. A policy set to
  // wait longer than the default keeps its gap.
  uint32_t scan_gap(uint32_t policy_ms) const {
    return on_ && policy_ms == kReturnGapMaxMs ? kLostGapMs : policy_ms;
  }

 private:
  bool on_ = false;
  uint32_t next_ = 0;
  uint32_t gap_ = kReturnGapMs;
};

// --- An AP that came back without us -----------------------------------------------------
// A router that restarts within kApQuietMs, or under the same address, beacons again before
// ApWatch asks, and its radio ACKs any frame sent to it: neither says that it still knows
// this station. Most routers answer our next frame with a deauth; some say nothing. Two
// watches cover those.

// The AP's clock (the timestamp in its beacons) starts over when it restarts. In units of
// 65.536 ms (timestamp >> 16).
constexpr uint32_t kTsfBack = 8;       // 0.5 s: more than any jitter
constexpr uint32_t kTsfConfirm = 160;  // the beacon that confirms follows within 10 s of AP time

class TsfWatch {
 public:
  void reset() { have_ = back_ = false; }
  // A beacon of the AP we are joined to. True once per restart: two different beacons behind
  // the last good one, the second after the first (a single one can be damaged). Another
  // address is another clock: it starts over.
  bool on_beacon(const uint8_t *bssid, uint32_t t) {
    if (memcmp(ap_, bssid, 6) != 0) reset();
    memcpy(ap_, bssid, 6);
    if (!have_ || t + kTsfBack >= last_) {
      have_ = true;
      back_ = false;
      last_ = t;
      return false;
    }
    if (back_ && t > first_ && t - first_ <= kTsfConfirm) {
      back_ = false;
      last_ = t;
      return true;
    }
    if (!back_ || t != first_) first_ = t;
    back_ = true;
    return false;
  }

 private:
  uint8_t ap_[6] = {};
  bool have_ = false, back_ = false;
  uint32_t last_ = 0, first_ = 0;
};

// Proof that the AP still knows us: a frame decrypted with this session's keys (the group key
// is new after a restart, so group frames count too). Quiet for kProofQuietMs, or the AP restarted: ask the router for its address (a unicast ARP),
// which only an AP with our keys can pass on. A router that never answered on this link proves
// nothing by its silence, so the link stays then; only the AP's restart ends it. If joining
// again changes nothing, silence ends the next links only after growing pauses.
constexpr uint32_t kProofQuietMs = 20000;
constexpr uint32_t kProofFirstMs = 3000;   // a new link: learn whether the router answers
constexpr uint32_t kProofRetryMs = 60000;  // it didn't: try again this much later
constexpr uint32_t kProofAskEveryMs = 1000;
constexpr uint32_t kProofAsks = 8;
constexpr uint32_t kProofRestartAsks = 3;
constexpr uint32_t kProofGapMs = 300000;  // between two links ended by silence, doubling ...
constexpr uint32_t kProofGapMaxMs = 3600000;
// Someone sent the credentials of the network we are on again, perhaps because the board is
// out of reach: keep the link only on proof. Here silence always ends it.
constexpr uint32_t kCheckAsks = 5;
constexpr uint32_t kCheckMaxMs = 15000;  // however long the radio is on other channels

class LinkProof {
 public:
  enum class Action : uint8_t { kWait, kAsk, kLost };
  // Every loop pass. `link`: associated and leased; `listening`: the radio is on the AP's
  // channel; `can_ask`: the router's address is known.
  Action poll(uint32_t now, bool link, bool listening, bool can_ask) {
    const bool blind = now - polled_ > kApBlindMs;
    polled_ = now;
    if (!link) {
      on_ = checking_ = false;
      return Action::kWait;
    }
    if (!on_) {
      on_ = true;
      answered_ = restarted_ = false;
      wait_ms_ = kProofFirstMs;
      proven_at(now);
      return Action::kWait;
    }
    if (checking_) {
      if (now - check_from_ >= kCheckMaxMs) return lost();
      if (!listening || (asks_ > 0 && now - asked_ < kProofAskEveryMs)) return Action::kWait;
      if (asks_ >= kCheckAsks) return lost();
      asks_++;
      asked_ = now;
      return can_ask ? Action::kAsk : Action::kWait;
    }
    if (!listening || blind) {  // answers may have been missed: count the questions afresh
      asks_ = 0;
      return Action::kWait;
    }
    if (restarted_ && !(answered_ && can_ask)) return lost();
    if (!can_ask || (!restarted_ && now - since_ < wait_ms_)) return Action::kWait;
    if (asks_ > 0 && now - asked_ < kProofAskEveryMs) return Action::kWait;
    if (asks_ >= (restarted_ ? kProofRestartAsks : kProofAsks)) {
      if (restarted_) return lost();
      const uint32_t ago = now - silent_at_;
      if (answered_ && (gap_ms_ == 0 || ago >= gap_ms_)) {
        // ... and back to the start after a link that held for longer than the pauses
        gap_ms_ = gap_ms_ == 0 || ago >= 4 * gap_ms_ ? kProofGapMs : gap_ms_ * 2;
        if (gap_ms_ > kProofGapMaxMs) gap_ms_ = kProofGapMaxMs;
        silent_at_ = now;
        return lost();
      }
      wait_ms_ = kProofRetryMs;
      proven_at(now);
      return Action::kWait;
    }
    asks_++;
    asked_ = now;
    return Action::kAsk;
  }
  // A frame decrypted with this session's keys.
  void on_proof(uint32_t now) {
    restarted_ = checking_ = false;
    proven_at(now);
  }
  // Prove the link now, or end it (kCheckAsks). checking(): neither has happened yet.
  void check(uint32_t now) {
    checking_ = true;
    check_from_ = now;
    asks_ = 0;
  }
  bool checking() const { return checking_; }
  // The router answered our question.
  void on_router_answer() {
    answered_ = true;
    wait_ms_ = kProofQuietMs;
  }
  void on_ap_restart() { restarted_ = true; }
  uint32_t quiet_ms(uint32_t now) const { return now - since_; }

 private:
  void proven_at(uint32_t now) {
    since_ = now;
    asks_ = 0;
  }
  Action lost() {
    on_ = checking_ = false;
    return Action::kLost;
  }
  bool on_ = false, answered_ = false, restarted_ = false, checking_ = false;
  uint32_t check_from_ = 0;
  uint32_t polled_ = 0, since_ = 0, asked_ = 0, asks_ = 0, wait_ms_ = kProofFirstMs;
  uint32_t silent_at_ = 0, gap_ms_ = 0;  // these outlive the link
};

}  // namespace lm_join
