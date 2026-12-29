#pragma once
// Persisted WiFi credentials for the heapless netstack build: the pure decisions, with no
// NVS, radio or clock access, so the host test (wifi_creds_test.cc) covers exactly what
// the firmware runs (netstack_transport.cpp drives it; main.cpp owns the NVS store).
//
// Before this, the netstack kept the provisioned SSID/passphrase in RAM only: every
// reboot — a power cut, a reset, a firmware update over USB — came back up unprovisioned,
// advertising for Improv, and the user had to put the board back on the network. Now:
//
//   - boot: valid stored credentials are committed exactly like a wired PROV (scan latch,
//     PMK derivation, join) — no provisioner needed;
//   - persist: credentials are written once they have PROVEN themselves (a DHCP lease on
//     that network), never on receipt, so a typo'd passphrase can't strand the board on a
//     network it can't join. The write waits for the provisioning central to leave (or a
//     grace window) so a flash write never lands inside the BLE redirect exchange;
//   - BLE Improv: EVERY wifi-settings write is a fresh join — the current association or
//     join is torn down, a scan runs right away (backoff reset) and the join restarts —
//     even for the network the board is already on or still joining from its stored
//     creds. (A stored join can sit in a 60 s rescan backoff, or on a cached BSSID/channel
//     a phone hotspot has since moved off, and the Improv central times out waiting.) The
//     one exception: identical creds re-sent within kImprovCoalesceMs of the fresh join
//     they would restart ride that join (a central that missed the result re-sends
//     several times; restarting on each would keep it from ever reaching the lease);
//   - an Improv fresh join whose SSID no sweep can see (a 5 GHz-only or switched-off
//     hotspot) is reported to the central as UNABLE_TO_CONNECT — after retry sweeps
//     over ~30 s (under the app's 45 s timeout), never on a few quick misses, and never
//     while the AP answers the auth the join keeps sending to the latched BSSID —
//     instead of leaving the app waiting; the creds stay committed and the background
//     rescan continues (wifi_scan.h ImprovScanReport);
//   - wired PROV (the HITL console path) of the network the board is already on (or
//     joining) is a no-op, not a teardown;
//   - a stored network that wasn't in the boot scan (the AP still booting after a power
//     cut) is found by a background rescan in place, on a capped backoff, while the
//     player keeps rendering (wifi_scan.h) — never by restarting the board.
//
// Credentials are NOT cleared on a failed join (unlike the vendor build's join timeout):
// an AP that is down for a while must not cost the user their configuration. BLE Improv
// stays up, so a board with stale credentials is always re-provisionable, and a new
// provision overwrites them once it leases.
//
// Storage: NVS namespace "ledmapper", keys "ssid"/"pass" — the vendor build's keys, so
// the two builds read each other's credentials. Two keys are two flash writes, and a power
// cut between them would leave the new network's name with the old one's password: neither
// network joins. So a record goes first ("wifi_new", store_pair below) that lets the next
// boot recognise exactly that state and finish the write. A full chip erase (hitl-flash --erase-fs,
// esptool erase_flash) clears them; a normal update (the four images written at their
// offsets, no erase: the web flasher, hitl-flash) keeps them.
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <memory>
#include <new>

namespace lm_wifi {

constexpr size_t kMaxSsid = 32;  // 802.11 SSID octets
constexpr size_t kMaxPass = 64;  // 8..63 passphrase chars, or 64 hex digits (a raw PSK)
// Hold a lease this long with the provisioning central still connected before
// persisting anyway (it normally takes the redirect and leaves within a few seconds).
constexpr uint32_t kPersistGraceMs = 15000;

// Bounded strlen (no read past `cap`); returns cap + 1 when no NUL within cap + 1 bytes.
inline size_t bounded_len(const char *s, size_t cap) {
  size_t n = 0;
  while (n <= cap && s[n] != '\0') n++;
  return n;
}

// Whether a stored/received pair is something the supplicant can use: a 1..32-octet
// SSID and an empty (open) or 8..64-char passphrase. Anything else (an erased or foreign
// NVS value) is treated as "no stored credentials".
inline bool valid(const char *ssid, const char *pass) {
  if (ssid == nullptr || pass == nullptr) return false;
  size_t sl = bounded_len(ssid, kMaxSsid);
  size_t pl = bounded_len(pass, kMaxPass);
  if (sl == 0 || sl > kMaxSsid || pl > kMaxPass) return false;
  return pl == 0 || pl >= 8;
}

inline bool same(const char *ssid_a, const char *pass_a, const char *ssid_b, const char *pass_b) {
  return strcmp(ssid_a, ssid_b) == 0 && strcmp(pass_a, pass_b) == 0;
}

// What a newly received WIRED PROV should do to the link. (BLE Improv does not use
// this: it always starts a fresh join — see ImprovJoin below.)
enum class Provision {
  kJoin,        // new/different network (or nothing committed yet): restart the join
  kKeepJoined,  // the network we're already on: keep the link, just re-answer
  kKeepJoining  // the network we're already joining (e.g. from stored creds): let it finish
};

inline Provision on_provision(bool creds_committed, bool joined, const char *cur_ssid,
                              const char *cur_pass, const char *new_ssid, const char *new_pass) {
  if (!creds_committed || !same(cur_ssid, cur_pass, new_ssid, new_pass)) return Provision::kJoin;
  return joined ? Provision::kKeepJoined : Provision::kKeepJoining;
}

// Wrap-safe "a is at or after b" on a millis() clock.
inline bool at_or_after(uint32_t a, uint32_t b) { return (int32_t)(a - b) >= 0; }

// A duplicate Improv wifi-settings (same SSID + passphrase) this soon after the fresh
// join it would restart rides that join instead: the join is the one the user just
// asked for (scan + auth + 4-way + DHCP is a few seconds), and a central that missed the
// result can re-send faster than a join completes. Past this window a re-send restarts.
constexpr uint32_t kImprovCoalesceMs = 10000;

// What a BLE Improv wifi-settings write should do (the user's rule: an Improv join
// trigger is always fresh — scan and join right then).
enum class ImprovProvision {
  kFreshJoin,     // tear down, scan now, join (any creds, any link state)
  kRideFreshJoin  // a duplicate of the fresh join started < kImprovCoalesceMs ago
};

// The Improv redirect (PROVISIONED + the device URL) after the join's lease: it goes out at
// once, then again every kRedirectResendMs for kRedirectWindowMs while the central stays,
// so a marginal link gets more than one chance at it. A copy is re-sent only once the
// previous one is LL-acked (`unacked` false): the controller already retransmits a queued
// copy, so a second one behind it can't arrive sooner, and every unacked copy pins ~380 B
// of DMA-capable heap until the link drops. A central that left without a disconnect the
// board heard keeps the link up on the join's 20 s supervision timeout; re-sending blind
// into it queued ~27 copies (~10 KB) and took the DMA heap to 0 under a wss session (TLS
// could not allocate its AES DMA descriptors: a stalled video stream, records failing
// their MAC). `first_ms` is when the lease's first copy was due, `last_ms` when the last
// went out (0: none yet).
constexpr uint32_t kRedirectWindowMs = 12000;
constexpr uint32_t kRedirectResendMs = 400;
inline bool redirect_send_due(uint32_t first_ms, uint32_t last_ms, uint32_t now_ms,
                              bool unacked) {
  if (now_ms - first_ms >= kRedirectWindowMs) return false;
  if (last_ms == 0) return true;
  return now_ms - last_ms >= kRedirectResendMs && !unacked;
}

// Tracks the last Improv-triggered fresh join so a re-send storm can't restart it forever.
class ImprovJoin {
 public:
  // Credentials `ssid`/`pass` arrived over Improv at `now_ms`; the committed credentials
  // are `cur_ssid`/`cur_pass` (valid only if `creds_committed`). A kFreshJoin result
  // records `now_ms` as the start of the new fresh join.
  ImprovProvision on_receive(bool creds_committed, const char *cur_ssid, const char *cur_pass,
                             const char *ssid, const char *pass, uint32_t now_ms) {
    if (started_ && creds_committed && same(cur_ssid, cur_pass, ssid, pass) &&
        !at_or_after(now_ms, at_ms_ + kImprovCoalesceMs))
      return ImprovProvision::kRideFreshJoin;
    started_ = true;
    at_ms_ = now_ms;
    return ImprovProvision::kFreshJoin;
  }
  // Another provision path (wired PROV) replaced the credentials, or the fresh join was
  // reported failed to the central (SSID not found, wifi_scan.h ImprovScanReport): the
  // next Improv write, whatever it carries, is fresh.
  void forget() { started_ = false; }
  // When the last fresh join started (valid once one has).
  uint32_t started_ms() const { return at_ms_; }

 private:
  bool started_ = false;
  uint32_t at_ms_ = 0;
};

// Tracks whether the active credentials still need writing, and when that is allowed.
// Credentials are written only after they have PROVEN themselves: a DHCP ACK received
// after they were committed (not a lease left over from the previous network).
class Persist {
 public:
  // Boot: the active credentials came from the store (nothing to write).
  void on_restored() { dirty_ = false; proven_ = false; }
  // A provision (BLE Improv / wired PROV) committed new credentials for a (re)join.
  void on_committed() { dirty_ = true; proven_ = false; }
  // A DHCP ACK arrived on the current link at `now_ms`.
  void on_lease(uint32_t now_ms) {
    if (dirty_ && !proven_) {
      proven_ = true;
      proven_ms_ = now_ms;
      retry_ms_ = now_ms;
    }
  }
  // Whether to write now: proven, past any retry hold, and the provisioning central has
  // left (or the grace window since the lease has run out).
  bool due(bool central_connected, uint32_t now_ms) const {
    if (!dirty_ || !proven_ || !at_or_after(now_ms, retry_ms_)) return false;
    return !central_connected || at_or_after(now_ms, proven_ms_ + kPersistGraceMs);
  }
  // The write finished: ok clears the obligation; a failure retries after a grace window
  // (never a tight loop of flash writes).
  void on_written(bool ok, uint32_t now_ms) {
    if (ok) {
      dirty_ = false;
    } else {
      retry_ms_ = now_ms + kPersistGraceMs;
    }
  }
  bool dirty() const { return dirty_; }

 private:
  bool dirty_ = false;
  bool proven_ = false;
  uint32_t proven_ms_ = 0;
  uint32_t retry_ms_ = 0;
};

// While a pair is being stored: 8 hex digits, pair_hash(new SSID, OLD passphrase), then the
// new passphrase. The hash names the one state that needs repair.
constexpr const char *kPairKey = "wifi_new";

inline uint32_t pair_hash(const char *ssid, const char *pass) {
  uint32_t h = 2166136261u;  // FNV-1a, with a separator no string holds
  for (; *ssid; ssid++) h = (h ^ (uint8_t)*ssid) * 16777619u;
  h = (h ^ 0) * 16777619u;
  for (; *pass; pass++) h = (h ^ (uint8_t)*pass) * 16777619u;
  return h;
}

// On the heap: the main task's stack has no room for it.
struct PairWork {
  char ssid[kMaxSsid + 1] = {};
  char pass[kMaxPass + 1] = {};
  char rec[8 + kMaxPass + 1] = {};
  static char digit(uint32_t h, int i) { return "0123456789abcdef"[h >> (28 - 4 * i) & 15]; }
  void name(uint32_t h) {
    for (int i = 0; i < 8; i++) rec[i] = digit(h, i);
  }
  bool named(uint32_t h) const {
    for (int i = 0; i < 8; i++)
      if (rec[i] != digit(h, i)) return false;
    return true;
  }
};

// Store a proven pair. A power cut at any point leaves the old pair or the new one, once
// finish_pair has run at the next boot. `P` is Arduino's Preferences (each call one atomic
// NVS write), or the test's.
template <class P>
bool store_pair(P &p, const char *ssid, const char *pass) {
  if (!valid(ssid, pass)) return false;
  bool recorded = false;
  if (std::unique_ptr<PairWork> w{new (std::nothrow) PairWork}) {
    if (p.isKey("pass")) p.getString("pass", w->pass, sizeof w->pass);
    w->name(pair_hash(ssid, w->pass));
    strcpy(w->rec + 8, pass);
    recorded = p.putString(kPairKey, w->rec) == strlen(w->rec);
  }
  // (No room for the record: store the pair all the same, as before there was one.)
  // On a failure the record stays, and the caller tries again.
  if (p.putString("ssid", ssid) != strlen(ssid) || p.putString("pass", pass) != strlen(pass)) return false;
  if (recorded || p.isKey(kPairKey)) p.remove(kPairKey);
  return true;
}

// At boot, before "ssid"/"pass" are read: if the power went between the two writes, write the
// second. In any other state the stored pair stands: firmware that doesn't know the record
// may have stored another network since, or the network may have been forgotten.
template <class P>
void finish_pair(P &p) {
  if (!p.isKey(kPairKey)) return;
  std::unique_ptr<PairWork> w{new (std::nothrow) PairWork};
  if (!w) return;
  p.getString(kPairKey, w->rec, sizeof w->rec);
  if (p.isKey("ssid")) p.getString("ssid", w->ssid, sizeof w->ssid);
  if (p.isKey("pass")) p.getString("pass", w->pass, sizeof w->pass);
  const char *pass = w->rec + 8;
  const bool torn = strlen(w->rec) >= 8 && valid(w->ssid, pass) && w->named(pair_hash(w->ssid, w->pass));
  if (!torn || p.putString("pass", pass) == strlen(pass)) p.remove(kPairKey);
}

}  // namespace lm_wifi
