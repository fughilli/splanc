// Safe start: a lamp whose saved settings keep it from being reached starts with small,
// known-good ones instead, so it can be corrected without wires. Pure logic, host-tested
// (safe_start_core_test.cc); safe_start.cpp has the glue. docs/design/safe-start.md.
//
// A start has failed when it crashed within kStableMs, or when it had no way out for kNoWayMs:
// on a P4 lamp the link to its C6, on the others Bluetooth or the network stack. A router, an
// address or a client never counts. Failed starts are counted in RTC memory (kept over a
// restart, gone after a power cut), and people unplug a lamp that doesn't answer: so a start
// without a way out restarts itself, and kFails of them in a row lead to a safe start without
// anybody's help.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include <initializer_list>

namespace lm_safestart {

constexpr uint32_t kMagic = 0x32534C53;  // "SLS2"
constexpr uint8_t kFails = 3;            // failed starts in a row before the next step
constexpr uint32_t kStableMs = 60 * 1000;  // up, reachable and rendering this long: a good start
// Bluetooth up this long in one start: a phone could have got in. On rig-4 a request from
// cold (scan, connect, GATT setup, the reply) took 13.9-17.7 s end to end, ssh to the rig
// included (1.19.5 and #2180, 2026-12-29); the lamp answered within 3-4.4 s of the connection.
constexpr uint32_t kBtUsableMs = 20 * 1000;
// Time without a way out before a start has failed. Counted only while the loop runs: writing
// a C6's image blocks it. Longer than the P4 link's own recovery (a reset, then its flasher).
constexpr uint32_t kNoWayMs = 90 * 1000;
constexpr uint32_t kMaxStepMs = 2000;  // a longer gap between two polls was a blocked loop

// Why the chip was reset. A brownout is the power going away: the settings aren't to blame.
enum class Reset : uint8_t { kPower, kCrash, kPlanned };
enum class Start : uint8_t {
  kNormal,
  kSafe,
  kLoader,  // a safe start failed too: hand over to the update loader (has_loader only)
};
enum class Cause : uint8_t { kNone = 0, kNoWayOut = 1, kCrash = 2 };  // SafeStart.Reason
enum class Act : uint8_t {
  kNone,
  kRemember,  // the safe start works: later starts are safe too, until a setting changes
  kRestart,   // this start failed: restart
};

// In .rtc_noinit: random after a power cut, hence the check.
struct Kept {
  uint32_t magic;
  uint8_t fails;     // failed starts in a row
  uint8_t cause;     // Cause of the last one
  uint8_t given_up;  // a safe start failed too: the settings aren't the cause
  uint8_t flags;     // Flag
  uint32_t check;
};
static_assert(sizeof(Kept) == 12, "RTC no-init is scarce");
enum Flag : uint8_t {
  kOurs = 1 << 0,     // the restart was ours (Act::kRestart) and is counted already
  kWasSafe = 1 << 1,  // the last start was a safe one
  kBtUsable = 1 << 2,  // since the last loader decision, a start had Bluetooth up for kBtUsableMs
};

inline uint32_t check_of(const Kept &k) {
  uint32_t h = 0x811C9DC5u;  // FNV-1a
  for (uint32_t b : {k.magic & 0xFFFFu, k.magic >> 16, (uint32_t)k.fails, (uint32_t)k.cause,
                     (uint32_t)k.given_up, (uint32_t)k.flags})
    h = (h ^ b) * 0x01000193u;
  return h;
}
inline void seal(Kept &k) { k.check = check_of(k); }
inline void clear(Kept &k) {
  k = Kept{kMagic, 0, 0, 0, 0, 0};
  seal(k);
}

class SafeStart {
 public:
  // Once per start, before anything takes memory or pins. `remembered`: an earlier safe start
  // worked and no setting changed since. `watch`: this board should have a way out; false on a
  // P4 whose C6 never answered (a factory C6, none at all), which only has its crashes counted.
  //
  // The update loader (has_loader: a loader layout and stored Wi-Fi) is the last step. It has no
  // Bluetooth and goes back to the app after 5 minutes without an update. `loader_tried`: this
  // crash streak has visited it already (an NVS note; the glue clears it on a stable start and
  // on a power cut, the user's "switch it off and on"). Back from a visit and still crashing:
  //  - if Bluetooth was usable in the starts since the last decision (kBtUsable), the lamp stays
  //    in the app, reachable over Bluetooth between crashes, rather than spend 5 more minutes
  //    off Bluetooth for each visit;
  //  - if it wasn't, the loader again, without end: the only way in, and it answers as soon as
  //    the stored network is back.
  Start begin(Kept &k, Reset reset, bool remembered, bool watch, bool has_loader,
              bool loader_tried = false) {
    if (k.magic != kMagic || k.check != check_of(k) || reset == Reset::kPower) clear(k);
    if (k.flags & kOurs) {
      // counted by poll()
    } else if (reset == Reset::kCrash) {
      if (k.fails < 255) k.fails++;
      k.cause = (uint8_t)Cause::kCrash;
    } else {
      k.fails = 0;
    }
    const bool was_safe = k.flags & kWasSafe;
    failed_ = k.fails;
    cause_ = remembered && k.fails == 0 ? Cause::kNone : (Cause)k.cause;
    start_ = remembered && !k.given_up ? Start::kSafe : Start::kNormal;
    if (k.fails >= kFails) {
      k.fails = 0;
      if (was_safe || k.given_up) {
        k.given_up = 1;
        start_ = Start::kNormal;
        const bool bt = k.flags & kBtUsable;
        k.flags &= (uint8_t)~kBtUsable;  // the next decision looks at the starts after this one
        if (has_loader && (!loader_tried || !bt)) {  // it brings the lamp back with a clean count
          clear(k);
          start_ = Start::kLoader;
        }
      } else {
        start_ = Start::kSafe;
      }
    } else if (was_safe && k.fails > 0 && !k.given_up) {
      start_ = Start::kSafe;  // a crash in a safe start: it gets kFails of them too
    }
    k.flags = (uint8_t)((k.flags & kBtUsable) | (start_ == Start::kSafe ? kWasSafe : 0));
    seal(k);
    watch_ = watch && !k.given_up;
    return start_;
  }

  // From the loop, `now_ms` any steady clock. `way_out`: the lamp can be reached as far as it
  // can tell by itself. `rendering`: frames advance.
  // `bt_up`: Bluetooth is up (advertising or connected).
  Act poll(Kept &k, uint32_t now_ms, bool way_out, bool rendering, bool bt_up = false) {
    const uint32_t gap = started_ ? now_ms - last_ms_ : 0;
    const uint32_t step = gap < kMaxStepMs ? gap : kMaxStepMs;
    started_ = true;
    last_ms_ = now_ms;
    if (way_out) had_way_ = true;
    bt_ms_ = bt_up ? bt_ms_ + step : 0;
    if (bt_ms_ >= kBtUsableMs && !(k.flags & kBtUsable)) {
      k.flags |= kBtUsable;
      seal(k);
    }
    good_ms_ = way_out && rendering ? good_ms_ + step : 0;
    if (good_ms_ >= kStableMs && !stable_) {
      stable_ = true;
      if (k.fails || k.given_up) {
        k.fails = 0;
        k.given_up = 0;
        seal(k);
      }
    }
    // A way out is all a safe start had to prove when that was missing; a crash needs time.
    if (start_ == Start::kSafe && !told_ && (stable_ || (way_out && cause_ == Cause::kNoWayOut))) {
      told_ = true;
      return Act::kRemember;
    }
    // Only a start that never had one: a running show is not restarted.
    if (had_way_ || !watch_) return Act::kNone;
    without_ms_ += step;
    if (without_ms_ < kNoWayMs) return Act::kNone;
    without_ms_ = 0;
    k.cause = (uint8_t)Cause::kNoWayOut;
    k.flags = (uint8_t)(kOurs | (k.flags & kBtUsable));
    if (start_ == Start::kSafe) {
      k.given_up = 1;  // back to the user's settings: they light the lamp
      k.fails = 0;
    } else if (k.fails < 255) {
      k.fails++;
    }
    seal(k);
    watch_ = false;  // once per start
    return Act::kRestart;
  }

  Start start() const { return start_; }
  // Up, reachable and rendering for kStableMs this start.
  bool stable() const { return stable_; }
  bool safe() const { return start_ == Start::kSafe; }
  // What led to this safe start, for the app. After a power cut only that it was remembered is
  // known: the glue keeps the cause next to the remembered flag.
  Cause cause() const { return cause_; }
  uint8_t failed() const { return failed_; }

 private:
  Start start_ = Start::kNormal;
  Cause cause_ = Cause::kNone;
  uint8_t failed_ = 0;
  bool watch_ = false, started_ = false, told_ = false, had_way_ = false, stable_ = false;
  uint32_t last_ms_ = 0, without_ms_ = 0, good_ms_ = 0, bt_ms_ = 0;
};

// The files whose contents a safe start leaves off (/lfs/<name>).
inline bool holds_setting(const char *path) {
  const char *n = strrchr(path, '/');
  n = n ? n + 1 : path;
  for (const char *p : {"map.pb", "topo.pb", "groups.pb", "gm", "fx.pb", "fx_sel.pb", "driver.pb",
                        "loop", "sched.pb", "scenes.pb", "kiosk_fx.pb", "kiosk_un.pb", "mesh.bin",
                        "pw_on.pb", "pw_off.pb"})
    if (strncmp(n, p, strlen(p)) == 0) return true;
  return false;
}

}  // namespace lm_safestart
