#pragma once
// Improv: report a Wi-Fi password the AP rejects, fast, instead of hanging the app.
// Pure (no radio / clock access), host-tested in psk_reject_test.cc; netstack_transport.cpp
// feeds it the 4-way handshake events of a BLE Improv fresh join.
//
// The failure: a user mistypes the passphrase. The AP answers auth + assoc, sends 4-way M1
// (its ANonce); our M2 carries a MIC keyed off the wrong PMK, the AP's MIC check fails and
// it silently drops M2 — it never sends M3. The authenticator retransmits M1 on its
// EAPOL-Key timeout (hostapd: 100 ms, then 1 s each, 4 M1s in all) and then deauths us
// (reason 15, 4-way handshake timeout; some APs reason 2 or 23 at once). The join re-drove
// auth and tried again, forever, and the Improv central sat on "waiting for the device to
// join" until its own 45 s timeout (web/src/net/improv.ts): the app never learned why.
//
// The signals, per 4-way SESSION (one association's handshake):
//  - the AP re-sends M1 after we answered it: our M2 didn't satisfy it. One re-sent M1 is
//    no verdict (hostapd's first retransmit fires 100 ms after M1, often crossing our M2),
//    so a session counts as REJECTED once kRejectM1Answers M1s were answered with no M3
//    (each answer goes out 3x, so that is 9 M2 copies the AP received or ignored), or when
//    it ends (AP deauth/disassoc, or our 4 s FOURWAY watchdog) after >= 2 answered M1s;
//  - an AP that deauths within kQuickRejectMs of our M2 (no retransmits at all) rejected
//    it outright.
// Only DISTINCT M1s count: the authenticator bumps the EAPOL Key Replay Counter on every
// retransmit (802.11i; hostapd inc_byte_array), while an M1 whose 802.11 ACK was lost is
// re-sent by the AP's MAC as the very same frame, same replay counter, within a few ms.
// On a lossy link (rig-4: the AP hears the board at -13 dBm) three such MAC retries of ONE
// M1 arrived inside ~35 ms and were counted as three refused M2s: the right password was
// reported rejected ~100 ms before the 4-way completed. A copy of the M1 we just answered
// is still answered (our M2 may be what got lost), but it is no evidence.
// A lost M3 looks different: the AP got M2 and retransmits M3, not M1 — so a session that
// answered ONE M1 and then timed out (every M3 copy lost on a busy channel) is not counted.
// A rejected session is abandoned at once (the caller re-drives auth) instead of waiting
// out the AP's remaining M1 retries + deauth, and the report needs kRejectSessions
// rejected sessions IN A ROW: one bad session is not enough to tell the user their
// password is wrong. With hostapd timings the report lands ~1.1 s into the second
// session — ~3 s after the first M1, ~5 s after SendWifi (forced sweep + PMK first).
//
// An M3 (the AP accepted M2: the passphrase is right) disarms the watch for this join.
// The credentials stay committed and the join keeps retrying (as on the not-found path,
// wifi_scan.h ImprovScanReport): the error goes out over Improv (UNABLE_TO_CONNECT plus a
// "password rejected" detail byte, improv_codec.h), the app returns to its Wi-Fi fields,
// and the corrected SendWifi is a fresh join like any other (the owner's rule: Improv creds
// always scan + join right then). A later lease (the watch misjudged) clears the error.
#include <cstdint>
#include <cstring>

namespace lm_join {

// M1s answered in one session, no M3, before that session counts as rejected.
constexpr uint32_t kRejectM1Answers = 3;
// An AP deauth/disassoc this soon after our last M2 (no M3) is an outright rejection.
constexpr uint32_t kQuickRejectMs = 1500;
// Rejected sessions in a row before the password is reported rejected.
constexpr uint32_t kRejectSessions = 2;

class PskRejectWatch {
 public:
  enum class Action {
    kNone,
    kAbandon,         // this session is rejected: re-drive the join from auth now
    kReportRejected,  // report the password rejected over Improv (and re-drive the join)
  };

  // An Improv fresh join started at `now`.
  void on_fresh_join(uint32_t now) {
    armed_ = true;
    reported_ = false;
    rejected_ = 0;
    start_ms_ = now;
    reset_session();
  }
  // Another path (wired PROV) replaced the credentials: nothing to report for Improv.
  void cancel() {
    armed_ = false;
    reported_ = false;
    reset_session();
  }
  // We answered a 4-way M1 carrying EAPOL Key Replay Counter `replay` with an M2 at `now`.
  // A repeat of the replay counter already answered this session is a MAC-level duplicate
  // of the same M1 (a lost 802.11 ACK), not the AP re-sending it: not counted.
  __attribute__((noinline)) Action on_m1_answered(uint32_t now, uint64_t replay) {
    if (!armed_) return Action::kNone;
    if (answered_ > 0 && replay == last_replay_) return Action::kNone;
    last_replay_ = replay;
    answered_++;
    last_m2_ms_ = now;
    if (answered_ >= kRejectM1Answers) return reject();
    return Action::kNone;
  }
  // M3 arrived (the AP accepted our M2): the passphrase is right — nothing to report.
  void on_m3() {
    armed_ = false;
    reset_session();
  }
  // The session ended without M3. `by_ap`: the AP deauthed/disassociated us (else our own
  // FOURWAY watchdog re-drove the join).
  __attribute__((noinline)) Action on_session_end(bool by_ap, uint32_t now) {
    if (!armed_) return Action::kNone;
    bool quick = by_ap && answered_ >= 1 && (uint32_t)(now - last_m2_ms_) < kQuickRejectMs;
    if (answered_ >= 2 || quick) return reject();
    // Nothing (or one answered M1) to judge: not evidence of a wrong password. A session
    // that never reached M2 (the PMK was still deriving) leaves the count as it was; one
    // whose single M2 got through but whose M3s were lost breaks the run.
    if (answered_ >= 1) rejected_ = 0;
    reset_session();
    return Action::kNone;
  }
  // The AP refused the password outright (WPA3's authentication says so itself).
  Action on_refused() { return armed_ ? reject() : Action::kNone; }
  // The AP's beacon demands what this stack hasn't got: no try can succeed, so say so at
  // once. True: report it (once per fresh join).
  bool on_unsupported() {
    if (!armed_) return false;
    armed_ = false;
    return reported_ = true;
  }
  // The board went back to its previous network after the report: that lease is not the
  // reported network joining, so it must not clear the error (take_clear_on_lease).
  void on_fell_back() { reported_ = false; }
  // The link leased: true once after a report (clear the Improv error).
  bool take_clear_on_lease() {
    if (!reported_) return false;
    reported_ = false;
    return true;
  }
  bool armed() const { return armed_; }
  bool reported() const { return reported_; }
  uint32_t rejected_sessions() const { return rejected_; }
  // When the fresh join started (valid while armed or once reported).
  uint32_t started_ms() const { return start_ms_; }

 private:
  Action reject() {
    rejected_++;
    reset_session();
    if (rejected_ < kRejectSessions) return Action::kAbandon;
    armed_ = false;
    reported_ = true;
    return Action::kReportRejected;
  }
  void reset_session() {
    answered_ = 0;
    last_m2_ms_ = 0;
    last_replay_ = 0;
  }

  bool armed_ = false;
  bool reported_ = false;
  uint32_t rejected_ = 0;
  uint32_t answered_ = 0;
  uint32_t last_m2_ms_ = 0;
  uint64_t last_replay_ = 0;
  uint32_t start_ms_ = 0;
};

// Owner decision (desk D-74, "fall back after reporting"): once a rejected password is
// reported, a board that had a working network goes back to it instead of retrying the
// rejected credentials forever. LastGoodNetwork remembers the credentials that last
// leased (or that the board restored from NVS at boot: they leased before being stored),
// and says whether a rejected set has somewhere to fall back to. A fresh board has nothing
// remembered and keeps today's behaviour (stays provisionable, keeps retrying, reported).
// The rejected credentials are never persisted (NVS is only written on a lease); in RAM
// they are replaced by the fallback at once, and a corrected SendWifi is a fresh join as
// always (owner rule: Improv creds are always an immediate scan + join).
class LastGoodNetwork {
 public:
  // These credentials leased (or were restored from the store at boot).
  void remember(const char *ssid, const char *pass) {
    copy(ssid_, sizeof ssid_, ssid);
    copy(pass_, sizeof pass_, pass);
  }
  bool has() const { return ssid_[0] != 0; }
  // A fallback target for these rejected credentials: something remembered, and not the
  // very credentials that were just refused (an AP whose password changed under a stored
  // network has nothing better to go back to).
  bool fallback_for(const char *ssid, const char *pass) const {
    return has() && (strcmp(ssid_, ssid) != 0 || strcmp(pass_, pass) != 0);
  }
  const char *ssid() const { return ssid_; }
  const char *pass() const { return pass_; }

 private:
  static void copy(char *dst, size_t cap, const char *src) {
    size_t n = src ? strnlen(src, cap - 1) : 0;
    memcpy(dst, src, n);
    dst[n] = 0;
  }
  char ssid_[33] = {};
  char pass_[65] = {};
};

}  // namespace lm_join
