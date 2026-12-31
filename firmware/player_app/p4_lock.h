// The lock state of a P4 lamp, as its C6 front end keeps it: the P4 decides it (kiosk mode is its
// player state) and says it in every HEARTBEAT; this chip answers some messages by itself and
// goes by the same state. Pure logic, host-tested (p4_lock_test.cc, link_sim_test.cc).
//
// The last state is kept in this chip's flash, so a start knows it before the P4 has answered. The
// P4's word always replaces it. If the P4 says nothing for kSilentMs, the lamp's network settings
// open again: they must not stay shut for good behind a P4 that no longer runs. Everything else
// stays as it was, and a P4 that comes back is believed at once.
#pragma once

#include <stdint.h>

namespace lm_p4lock {

// No status for this long: the P4 isn't running. A P4 start takes under 20 s and one that first
// writes this chip's image under 90 s (a slow or repeated one: a few minutes at most).
constexpr uint32_t kSilentMs = 5 * 60 * 1000;
// "Locked" is written at once. "Not locked" (and a write that failed) waits this long after the
// write before it, so the lock never waits behind it and a lamp switched to and fro writes at most
// two small entries in this time.
constexpr uint32_t kSaveGapMs = 10 * 1000;

class P4Lock {
 public:
  // This chip's start: the state it kept.
  void begin(bool kept, uint32_t now_ms) {
    locked_ = kept_ = kept;
    heard_ms_ = now_ms;
    silent_ = false;
  }
  // A status from the P4.
  void status(bool locked, uint32_t now_ms) {
    locked_ = locked;
    heard_ms_ = now_ms;
    silent_ = false;
    unread_ = false;
  }
  // A status from a P4 that runs without its settings (LK_ST_LOCK_UNREAD): it doesn't know. Locked
  // until it does, and what this chip kept stays; only the network settings open, as behind a
  // silent P4, so that a repair can reach the lamp.
  void status_unread(uint32_t now_ms) {
    heard_ms_ = now_ms;
    silent_ = false;
    unread_ = true;
  }
  // Every loop pass; true when to_save() is due.
  bool poll(uint32_t now_ms) {
    if (now_ms - heard_ms_ >= kSilentMs) silent_ = true;
    if (locked_ == kept_) return false;
    if (failed_ || !locked_) return !tried_ || now_ms - tried_ms_ >= kSaveGapMs;
    return true;
  }
  // It was written, or could not be (tried again after kSaveGapMs).
  void saved(bool ok, uint32_t now_ms) {
    if (ok) kept_ = locked_;
    failed_ = !ok;
    tried_ = true;
    tried_ms_ = now_ms;
  }
  bool locked() const { return locked_ || unread_; }
  bool to_save() const { return locked_; }
  // The network settings: open again while the P4 is silent or doesn't know.
  bool network_locked() const { return locked_ && !silent_ && !unread_; }

 private:
  uint32_t heard_ms_ = 0;
  uint32_t tried_ms_ = 0;
  bool locked_ = false;
  bool kept_ = false;
  bool silent_ = false;
  bool unread_ = false;
  bool tried_ = false;
  bool failed_ = false;
};

// The ClientMessage arms this chip carries out itself and a locked lamp keeps for its owner
// (kiosk_ffi.rs classify() refuses the same ones on a lamp without a P4).
constexpr int32_t kArmSetWifiPolicy = 90;
constexpr int32_t kArmGetMesh = 100;
constexpr int32_t kArmMeshAdmin = 101;
constexpr int32_t kArmGetDeviceLog = 161;
constexpr int32_t kArmResetStorage = 177;

// Whether to refuse `arm` before anything is done with it. `owner`: this session is unlocked.
constexpr bool refuses(const P4Lock &l, int32_t arm, bool owner) {
  if (owner) return false;
  switch (arm) {
    case kArmSetWifiPolicy:
      return l.network_locked();
    case kArmGetMesh:
    case kArmMeshAdmin:
    case kArmGetDeviceLog:
    case kArmResetStorage:
      return l.locked();
    default:
      return false;  // read only, or the P4 decides it
  }
}

// What the mesh layer on this chip asks about a mesh_send (mesh_gw.rs lm_kiosk_visitor_group): -1 =
// the owner's or no kiosk, -2 = a visitor's, refused (this chip has no visitor's play for the
// group).
constexpr int32_t kVisitorRefused = -2;
inline int32_t visitor_group(const P4Lock &l, bool owner) { return l.locked() && !owner ? kVisitorRefused : -1; }

// A message both chips carry out (a rename): this chip only after the P4 did. `n`: the length of
// the P4's reply (<= 0: none), `error`: it is an error reply.
constexpr bool p4_accepted(int n, bool error) { return n > 0 && !error; }

}  // namespace lm_p4lock
