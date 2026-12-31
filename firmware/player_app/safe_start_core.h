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

constexpr uint32_t kMagic = 0x33534C53;  // "SLS3"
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
// A bare start (P4, #2435) tries a normal start again after this pause without anybody's
// help: 10, 20, 40 minutes, then every 2 hours. Once the pause is over, one hold, however often
// clients come and go: connected clients keep the trial off for at most kBareHoldMs, an update
// that is moving on (a new, higher offset at most kBareQuietMs ago) for at most kBareUpdateHoldMs,
// both counted from the hold's start. After that the trial comes even during an update.
// The full P4 package (2.66 MB) takes about 2-4 minutes over Bluetooth at the 11-25 kB/s that
// phones reach (#1156); the board run of #2435 measures it.
constexpr uint32_t kBarePauseMs[] = {10 * 60 * 1000, 20 * 60 * 1000, 40 * 60 * 1000, 120 * 60 * 1000};
constexpr uint8_t kBareTries = sizeof kBarePauseMs / sizeof kBarePauseMs[0];
constexpr uint32_t kBareHoldMs = 30 * 60 * 1000;
constexpr uint32_t kBareUpdateHoldMs = 60 * 60 * 1000;
constexpr uint32_t kBareQuietMs = 60 * 1000;

// Why the chip was reset. A brownout is the power going away: the settings aren't to blame.
enum class Reset : uint8_t { kPower, kCrash, kPlanned };
enum class Start : uint8_t {
  kNormal,
  kSafe,
  kLoader,  // a safe start failed too: hand over to the update loader (has_loader only)
  // A safe start crashed too, on a board without a loader (the P4): no storage, no effect, no
  // LED output; only the link and the update path, until an update, a power cut, or a trial.
  kBare,
};
enum class Cause : uint8_t { kNone = 0, kNoWayOut = 1, kCrash = 2 };  // SafeStart.Reason
enum class Act : uint8_t {
  kNone,
  kRemember,  // the safe start works: later starts are safe too, until a setting changes
  kRestart,   // this start failed: restart
  kTrial,     // a bare start's pause is over: restart for a normal start (Kept says so)
};

// In .rtc_noinit: random after a power cut, hence the check.
struct Kept {
  uint32_t magic;
  uint8_t fails;     // failed starts in a row
  uint8_t cause;     // Cause of the last one
  uint8_t given_up;  // a safe start failed too: the settings aren't the cause
  uint8_t flags;     // Flag
  uint8_t bare;      // not 0: in the bare stage of this streak (P4), kBareByCrashes; cleared by a stable start
  uint8_t tries;     // trial starts out of the bare stage that crashed (the pause grows)
  uint8_t pad[2];
  uint32_t check;
};
static_assert(sizeof(Kept) == 16, "RTC no-init is scarce");
enum Flag : uint8_t {
  kOurs = 1 << 0,     // the restart was ours (Act::kRestart) and is counted already
  kWasSafe = 1 << 1,  // the last start was a safe one
  kHandedOver = 1 << 6,  // this crash streak ended in the loader; the app's next start drops it
  kGood = 1 << 7,        // this start has been up, reachable and rendering for kStableMs
  kBtUsable = 1 << 2,  // since the last loader decision, a start had Bluetooth up for kBtUsableMs
  kTrialNext = 1 << 3,  // the bare start's pause ran out: the next start is a normal trial
  kNoWayStreak = 1 << 4,  // a start of this streak had no way out, none since did: no bare start
  kWasTrial = 1 << 5,   // the last start was a trial out of the bare stage
};

static_assert((kOurs ^ kWasSafe ^ kBtUsable ^ kTrialNext ^ kNoWayStreak ^ kWasTrial ^ kHandedOver ^ kGood) == 0xFF,
              "each flag has its own bit");

inline uint32_t check_of(const Kept &k) {
  uint32_t h = 0x811C9DC5u;  // FNV-1a
  for (uint32_t b : {k.magic & 0xFFFFu, k.magic >> 16, (uint32_t)k.fails, (uint32_t)k.cause,
                     (uint32_t)k.given_up, (uint32_t)k.flags, (uint32_t)k.bare, (uint32_t)k.tries})
    h = (h ^ b) * 0x01000193u;
  return h;
}
inline void seal(Kept &k) { k.check = check_of(k); }
inline bool intact(const Kept &k) { return k.magic == kMagic && k.check == check_of(k); }
inline void clear(Kept &k) {
  k = Kept{kMagic, 0, 0, 0, 0, 0, 0, {0, 0}, 0};
  seal(k);
}
// The bare stage (the P4), and it was a crash loop that led there. Its own count starts at 0
// again, so without this the lamp would look healthy just when it can do nothing but update.
// `cause` doesn't tell: a trial out of the bare stage that nobody could reach changes it.
constexpr uint8_t kBareByCrashes = 1;  // Kept.bare; so far the only way into it
inline bool crash_bare(const Kept &k) { return k.bare == kBareByCrashes; }

// The app can't start: kFails failed starts in a row. (Reaching them sets `fails` back and leaves
// the mark of a safe start, of giving up or of the hand-over.) A good start ends it, and so do a
// power cut and a planned restart until the lamp has given up; a lamp that can't start is back
// here three crashes later. Such an app must not refuse the version before it (trial.h settled).
// One crash is not enough.
inline bool failing(const Kept &k) {
  return k.fails >= kFails || k.given_up || (k.flags & (kWasSafe | kHandedOver)) || crash_bare(k);
}

class SafeStart {
 public:
  // Once per start, before anything takes memory or pins. `remembered`: an earlier safe start
  // worked and no setting changed since. `watch`: this board should have a way out; false on a
  // P4 whose C6 never answered (a factory C6, none at all), which only has its crashes counted.
  //
  // The update loader (has_loader: a loader layout, and it can be reached: ota_app.h) is the
  // last step. It goes back to the app after 5 minutes without an update. `loader_tried`: this
  // crash streak has visited it already (an NVS note; the glue clears it on a stable start and
  // on a power cut, the user's "switch it off and on"). Back from a visit and still crashing:
  //  - if Bluetooth was usable in the starts since the last decision (kBtUsable), the lamp stays
  //    in the app, reachable over Bluetooth between crashes, rather than spend 5 more minutes
  //    in the loader for each visit;
  //  - if it wasn't, the loader again, without end: the only way in, and it answers as soon as
  //    the stored network is back.
  //
  // `bare_ok` (#2435): a board without a loader (the P4) whose running image is confirmed. A
  // streak of crashes only (no start without a way out among them: a dead C6 can't bring an
  // update) that a safe start didn't end leads to a bare start, and the lamp stays in that
  // stage until a power cut, a confirmed new image, or a trial normal start that lasts
  // kStableMs. A crash of the trial goes straight back to it.
  Start begin(Kept &k, Reset reset, bool remembered, bool watch, bool has_loader,
              bool loader_tried = false, bool bare_ok = false) {
    if (k.magic != kMagic || k.check != check_of(k) || reset == Reset::kPower) clear(k);
    if (k.bare && !bare_ok) {
      // A new image waits for its health check (or a loader board): it decides, not this.
      clear(k);
    }
    if (k.bare) return bare_begin(k, reset, watch);
    if (k.flags & kOurs) {
      // counted by poll()
    } else if (reset == Reset::kCrash) {
      if (k.fails < 255) k.fails++;
      k.cause = (uint8_t)Cause::kCrash;
    } else {
      k.fails = 0;
      k.flags &= (uint8_t)~kNoWayStreak;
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
        } else if (!has_loader && bare_ok && !(k.flags & kNoWayStreak) &&
                   k.cause == (uint8_t)Cause::kCrash) {
          k.bare = kBareByCrashes;
          k.tries = 0;
          k.given_up = 0;
          failed_ = 2 * kFails;
          k.flags &= (uint8_t)kNoWayStreak;
          seal(k);
          start_ = Start::kBare;
          watch_ = false;
          return start_;
        } else {
          // Not a bare start this time: the next decision looks at the starts after this one
          // only, so an old start without a way out doesn't block it for good (it would, with
          // every later start crashing before the front end is up).
          k.flags &= (uint8_t)~kNoWayStreak;
        }
      } else {
        start_ = Start::kSafe;
      }
    } else if (was_safe && k.fails > 0 && !k.given_up) {
      start_ = Start::kSafe;  // a crash in a safe start: it gets kFails of them too
    }
    k.flags = (uint8_t)((k.flags & (kBtUsable | kNoWayStreak)) | (start_ == Start::kSafe     ? kWasSafe
                                                                  : start_ == Start::kLoader ? kHandedOver
                                                                                             : 0));
    seal(k);
    watch_ = watch && !k.given_up;
    return start_;
  }

  // From the loop, `now_ms` any steady clock. `way_out`: the lamp can be reached as far as it
  // can tell by itself. `rendering`: frames advance.
  // `bt_up`: Bluetooth is up (advertising or connected).
  //
  // In a bare start (#2435) `busy`: a client is connected; `active`: an update reached a new,
  // higher offset since the last poll (the glue counts these; a begin, an abort or a chunk sent
  // again is no progress).
  Act poll(Kept &k, uint32_t now_ms, bool way_out, bool rendering, bool bt_up = false,
           bool busy = false, bool active = false) {
    const uint32_t gap = started_ ? now_ms - last_ms_ : 0;
    const uint32_t step = gap < kMaxStepMs ? gap : kMaxStepMs;
    if (!started_) pause_from_ = now_ms;
    started_ = true;
    last_ms_ = now_ms;
    if (start_ == Start::kBare) return bare_poll(k, now_ms, busy, active);
    if (way_out) {
      // A way out in a later start of the streak: the front end is there after all (it was
      // late, not gone), so a crash from here may still lead to the bare start. Without this, a
      // late C6 in the first start of a crash loop kept the lamp crashing until a power cut.
      if (!had_way_ && (k.flags & kNoWayStreak)) {
        k.flags &= (uint8_t)~kNoWayStreak;
        seal(k);
      }
      had_way_ = true;
    }
    bt_ms_ = bt_up ? bt_ms_ + step : 0;
    if (bt_ms_ >= kBtUsableMs && !(k.flags & kBtUsable)) {
      k.flags |= kBtUsable;
      seal(k);
    }
    good_ms_ = way_out && rendering ? good_ms_ + step : 0;
    if (good_ms_ >= kStableMs && !stable_) {
      stable_ = true;
      k.fails = 0;
      k.given_up = 0;
      k.bare = 0;  // a trial out of the bare stage lasted: the streak is over
      k.tries = 0;
      k.flags = (uint8_t)((k.flags & ~kNoWayStreak) | kGood);
      seal(k);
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
    k.flags = (uint8_t)(kOurs | kNoWayStreak | (k.flags & (kBtUsable | kWasTrial)));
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
  bool bare() const { return start_ == Start::kBare; }
  // A normal start out of the bare stage: a crash before kStableMs goes straight back to it.
  bool trial() const { return trial_; }
  // What led to this safe start, for the app. After a power cut only that it was remembered is
  // known: the glue keeps the cause next to the remembered flag.
  Cause cause() const { return cause_; }
  uint8_t failed() const { return failed_; }

 private:
  // In the bare stage (k.bare): a bare start, or the normal trial its pause asked for.
  Start bare_begin(Kept &k, Reset reset, bool watch) {
    failed_ = (uint8_t)(2 * kFails + (k.tries < 200 ? k.tries : 200));
    cause_ = Cause::kCrash;
    const bool was_trial = k.flags & kWasTrial;
    bool trial = false;
    if (k.flags & kTrialNext) {
      trial = true;  // the bare start's pause ran out
    } else if (was_trial && reset == Reset::kPlanned && !(k.flags & kOurs)) {
      // A planned restart of a trial (a setting that needs one, an update's own restart): not
      // a failure of it, so a trial again, uncounted.
      trial = true;
    } else {
      // Back from a trial that didn't last (a crash, or no way out): the next pause is longer.
      if (was_trial) {
        if (k.tries < 255) k.tries++;
        k.fails = 0;  // (a trial without a way out counted one)
      }
      if (!was_trial) {  // the bare start itself: its crashes in a row
        if (reset != Reset::kCrash) {
          k.fails = 0;
        } else if (k.fails < 255) {
          k.fails++;
        }
      }
      if (k.fails >= kFails) {
        // The bare start crashes too: it can't be what holds the lamp, so try the normal one.
        // `tries` grows only if that trial fails (below, on the next start), once per round.
        k.fails = 0;
        trial = true;
      }
    }
    k.flags = (uint8_t)(k.flags & ~(kTrialNext | kOurs | kWasSafe | kWasTrial));
    if (trial) {
      k.fails = 0;
      k.flags |= kWasTrial;
      trial_ = true;
      start_ = Start::kNormal;
      watch_ = watch;
    } else {
      start_ = Start::kBare;
      watch_ = false;
    }
    seal(k);
    return start_;
  }
  // `active`: an update reached a new, higher offset since the last poll.
  Act bare_poll(Kept &k, uint32_t now_ms, bool busy, bool active) {
    if (active) {
      moved_ = true;
      moved_at_ = now_ms;
    }
    const uint32_t pause = kBarePauseMs[k.tries < kBareTries ? k.tries : kBareTries - 1];
    if (now_ms - pause_from_ < pause) return Act::kNone;
    const bool updating = moved_ && now_ms - moved_at_ < kBareQuietMs;
    if (busy || updating) {
      if (!held_) {
        held_ = true;
        hold_from_ = now_ms;  // one allowance, whoever comes and goes
      }
      const uint32_t held = now_ms - hold_from_;
      if (updating && held < kBareUpdateHoldMs) return Act::kNone;
      if (busy && held < kBareHoldMs) return Act::kNone;
    }
    k.flags |= kTrialNext;
    seal(k);
    return Act::kTrial;
  }

  Start start_ = Start::kNormal;
  Cause cause_ = Cause::kNone;
  uint8_t failed_ = 0;
  bool watch_ = false, started_ = false, told_ = false, had_way_ = false, stable_ = false;
  bool trial_ = false, held_ = false, moved_ = false;
  uint32_t last_ms_ = 0, without_ms_ = 0, good_ms_ = 0, bt_ms_ = 0;
  uint32_t pause_from_ = 0, hold_from_ = 0, moved_at_ = 0;
};

// The version floor of an update in a bare start: the installed image's version as NVS records
// it, else (a USB-flashed image has none) the version the image was built as, "X.Y.Z[-...]"
// (major * 1000000 + minor * 1000 + patch, firmware/ota/src/manifest.rs). 0: no floor (a dev
// build), as for any start; the key's own floor still holds.
inline uint32_t bare_floor(uint32_t nvs_version, const char *built) {
  if (nvs_version) return nvs_version;
  uint32_t part[3] = {0, 0, 0};
  const char *c = built && *built == 'v' ? built + 1 : built;
  for (int i = 0; i < 3; i++) {
    int digits = 0;
    while (c && *c >= '0' && *c <= '9') {
      if (++digits > 4) return 0;
      part[i] = part[i] * 10 + (uint32_t)(*c++ - '0');
    }
    if (!digits) return 0;
    if (i < 2 && *c++ != '.') return 0;
  }
  if (*c && *c != '-' && *c != '+') return 0;
  if (part[1] > 999 || part[2] > 999 || part[0] > 4293) return 0;
  return part[0] * 1000000u + part[1] * 1000u + part[2];
}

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

// What the version of an update to the P4 is held against (ota_p4.cpp on_begin): 0 takes every
// correctly signed one, and the limit of the C6's flash layout (1.19.4) holds beside it anyway.
// `settled`: the running image is confirmed and its starts don't fail (not failing(), above). A
// bare start that a crash loop led to is never settled: the lamp must be able to go back. Any
// other bare start takes the same version or newer, asked for an older one or not.
struct UpdateFloor {
  uint32_t version;
  bool older_if_asked;  // OtaBegin.allow_downgrade counts
};
inline UpdateFloor update_floor(bool settled, bool bare, uint32_t nvs_version, const char *built, bool asked) {
  if (!settled) return {0, asked};
  return bare ? UpdateFloor{bare_floor(nvs_version, built), false} : UpdateFloor{nvs_version, asked};
}

}  // namespace lm_safestart
