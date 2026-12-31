// The app's own trial start (C6 and C3 players with an update loader).
//
// A start from the loader is "pending verify": until the app marks itself valid, ANY reset
// makes the bootloader abort it. The loader (no Bluetooth) then retries it once on a power-on
// and otherwise stays ("rolled_back"); an image that failed its health check it never retries.
// Two quick power cuts, a cut and a crash, two planned restarts or a router gone in the first
// two minutes after an update left a lamp in the loader for good, and without reachable Wi-Fi
// that is a lamp nobody can reach.
//
// So the app marks itself valid at once and keeps the trial itself, in one NVS entry ("trial"):
// the first 8 bytes of its ELF SHA-256 (different for every build), low bit 1 = this image
// proved itself, 0 = on trial.
//  - A pending start clears the loader's "retry" note first, then writes the note, then marks
//    valid. A proven image that was not just installed, or a lamp without stored Wi-Fi (the
//    loader would be a dead end), is not on trial.
//  - On trial, crashes and hangs (RTC watchdog) go by safe start as for any valid image
//    (safe_start_core.h): 3 failed starts, 3 safe ones, then the loader if Wi-Fi is stored.
//    A power cut or a planned restart just continues the trial.
//  - Healthy: up 20 s with the user's settings, rendering, and reachable (Bluetooth, or a
//    lease with TLS ready). The network is not required.
//  - At 120 s: reachable -> kept, "unconfirmed" for the clients; not reachable at all -> the
//    loader, "rolled_back" for the clients. The loader returns to the app after 5 minutes.
//    An "unconfirmed" image that is healthy at a later start becomes "ok".
// Pure logic, host-tested (trial_test.cc); ota_app.cpp is the glue.
#pragma once

#include <stdint.h>
#include <string.h>

namespace lm_trial {

constexpr uint32_t kHealthyAfterMs = 20 * 1000;   // = firmware/ota boot.rs HEALTHY_AFTER_MS
constexpr uint32_t kDeadlineMs = 120 * 1000;      // = HEALTH_DEADLINE_MS
constexpr uint32_t kWatchdogMs = 150 * 1000;      // = WATCHDOG_MS (RTC WDT, a hang)

// This image's note value: the ELF hash's first 8 bytes (little-endian), low bit = proven.
inline uint64_t note_of(const uint8_t *elf_sha256, bool proven) {
  uint64_t h = 0;
  memcpy(&h, elf_sha256, sizeof h);
  return (h & ~uint64_t{1}) | (proven ? 1u : 0u);
}

struct Boot {
  bool pending;      // otadata: this start is pending verify (a start from the loader)
  bool wifi_stored;  // the credentials the loader would join with
  bool note_read;    // the "trial" entry was there
  uint64_t note;     // its value (when note_read)
  uint8_t retry;     // the loader's "retry" note
  bool installed;    // the loader's "pending" note (set at every install, until confirmed)
  uint64_t self;     // note_of(this image, false)
};

struct Plan {
  bool clear_retry;  // write retry = 0 (first)
  bool write_note;   // write `note` (second; only when it differs)
  uint64_t note;
  bool confirm;      // write last="ok", pending=0 (an install confirmed at once, no trial)
  bool mark_valid;   // esp_ota_mark_app_valid_cancel_rollback (last)
  bool on_trial;     // run the trial (health, RTC watchdog)
};

inline Plan at_boot(const Boot &b) {
  Plan p{};
  const uint64_t proven = b.self | 1u, trial = b.self & ~uint64_t{1};
  const bool is_proven = b.note_read && b.note == proven;
  const bool is_trial = b.note_read && b.note == trial;
  if (b.pending) {
    p.clear_retry = b.retry != 0;
    p.mark_valid = true;
    if (!b.wifi_stored) {
      p.note = proven;  // the loader would be a dead end: no trial at all
      p.confirm = b.installed;
    } else if (is_proven && !b.installed) {
      p.note = proven;  // a loader visit of an image that proved itself: no trial
      // (A fresh install is tried again even if this image proved itself once, e.g.
      // v9 -> 1.19.5 -> v9: the clients wait for its "ok".)
    } else {
      p.note = trial;
      p.on_trial = true;
    }
    p.write_note = !(b.note_read && b.note == p.note);
    return p;
  }
  if (!is_trial) return p;  // a valid image, proven, or not from a loader start
  if (!b.wifi_stored) {  // Wi-Fi forgotten while on trial: the loader would be a dead end
    p.note = proven;
    p.write_note = true;
    return p;
  }
  p.on_trial = true;
  return p;
}

enum class Verdict : uint8_t {
  kWait,
  kProven,       // healthy: write the proven note
  kProvenUnmet,  // the deadline, something unmet, but reachable: kept, "unconfirmed" (logged)
  kToLoader,     // the deadline, reachable in no way, Wi-Fi stored: the loader, "rolled_back"
};

struct Health {
  uint32_t uptime_ms;
  bool render_alive;
  bool reachable;    // Bluetooth up, or a lease with TLS ready
  bool safe_start;   // running without the user's settings: works, but proves nothing
  bool wifi_stored;
};

inline Verdict poll(const Health &h) {
  if (h.uptime_ms >= kHealthyAfterMs && h.render_alive && h.reachable && !h.safe_start)
    return Verdict::kProven;
  if (h.uptime_ms < kDeadlineMs) return Verdict::kWait;
  if (h.reachable || !h.wifi_stored) return Verdict::kProvenUnmet;
  return Verdict::kToLoader;
}

// Which image the loader installed last: the start of its digest.
template <class Prefs>
uint32_t installed_id(Prefs &p) {
  uint8_t sha[32] = {0};
  p.getBytes("app_sha", sha, sizeof sha);
  return (uint32_t)sha[0] | (uint32_t)sha[1] << 8 | (uint32_t)sha[2] << 16 | (uint32_t)sha[3] << 24;
}
// Clears the installed image's version, with a note of it for restore_version. A store that
// can't take the note doesn't stop it: the way back to an older release matters more.
template <class Prefs>
bool clear_version(Prefs &p) {
  const uint32_t v = p.getUInt("app_ver", 0);
  if (v == 0) return true;
  p.putULong64("app_was", (uint64_t)installed_id(p) << 32 | v);
  return p.putUInt("app_ver", 0) == sizeof(uint32_t);
}

// A hand-over to the loader because this image keeps crashing or can't be reached: what goes
// into the settings store. `on_trial`: this image has not passed its trial start.
//  - Then the clients read "rolled_back", as after the bootloader's own rollback, and the
//    image's version is no floor: the loader refuses a package older than a valid app's
//    `app_ver`, this image stays valid, and the web app never asks for a downgrade, so the
//    way back to the previous release would be shut exactly when the new one crashes.
//    (0 = unknown, as after a USB flash; restore_version writes it again at the next start.)
//  - An image that passed keeps everything, its version too.
//  - The security floor ("sfloor") is separate and never written here.
// Prefs: Preferences, or the test's.
template <class Prefs>
void note_hand_over(Prefs &p, bool on_trial) {
  if (!on_trial) return;
  p.putString("last", "rolled_back");
  p.putUInt("pending", 0);
  clear_version(p);
}

// Somebody offers a package older than this image: may the image's version refuse it? Only
// once it has proved itself. One that starts and answers but isn't healthy ("unconfirmed", or
// still on trial) must not shut the way back to the release before it.
inline bool version_is_floor(bool on_trial, const char *last) {
  return !on_trial && strcmp(last, "unconfirmed") != 0;
}
// ... and then for the loader, which has the same rule: true if it took. Called right before
// the lamp restarts into the loader, not when the package is offered, and only for an older
// package: any other leaves the version as it is.
template <class Prefs>
bool note_older_offer(Prefs &p) {
  return clear_version(p);
}

// Every start of the app past safe start's decision: a version cleared by one of the two above
// comes back, so an update that was offered and never finished heals here, and no image proves
// itself without a version (the loader would then take any older package over it). Only for the
// image it was cleared for; after an install the note is just removed. If this start fails its
// trial too, note_hand_over clears the version again.
template <class Prefs>
bool restore_version(Prefs &p) {
  const uint64_t was = p.getULong64("app_was", 0);
  if (was == 0) return false;
  const bool mine = p.getUInt("app_ver", 0) == 0 && (uint32_t)(was >> 32) == installed_id(p);
  if (mine && p.putUInt("app_ver", (uint32_t)was) != sizeof(uint32_t)) return false;  // next start
  p.remove("app_was");
  return mine;
}

// An "unconfirmed" image can still pass, at a later start: healthy within the same time as a
// trial (with the user's settings), it becomes "ok". This is no trial: missing it costs
// nothing, and the next start tries again.
enum class Later : uint8_t { kWait, kPassed, kNotThisStart };

inline Later poll_later(const Health &h) {
  switch (poll(h)) {
    case Verdict::kWait: return Later::kWait;
    case Verdict::kProven: return Later::kPassed;
    default: return Later::kNotThisStart;
  }
}

// What was unmet at the deadline, for the log.
inline const char *unmet(const Health &h) {
  if (!h.render_alive) return "render";
  if (!h.reachable) return "reachable";
  if (h.safe_start) return "safe start";
  return "-";
}

// ota_reboot to the app on a running lamp (no restart into the loader to call off): a plain
// restart, a clean start like a power cut's, so a loader write gets the starts it needs
// without the user switching the lamp off and on. Only with confirmed firmware, no loader
// write running, not in a safe start (its starts aren't good ones), and this start already
// counted good (up 20 s+, ota_ldr_write.h poll): one restart can't follow another faster than
// that. nullptr: restart; else why not (ota_status error, state idle).
inline const char *plain_restart_refusal(bool proven, bool counted, bool writing, bool safe) {
  if (writing) return "loader_writing";
  if (safe) return "safe_start";
  if (!proven) return "not_proven";
  if (!counted) return "not_settled";
  return nullptr;
}

}  // namespace lm_trial
