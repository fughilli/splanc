#pragma once
// Which app versions the loader refuses (docs/design/ota.md, "The version floor").
//
// The floor itself is compiled in. Whether it applies goes by what the lamp has recorded
// about the installed app; in doubt the lamp takes every correctly
// signed version: a loader that refused them all would leave
// the lamp without an app.
#include <cstddef>
#include <cstdint>
#include <cstring>

#include "firmware/player_app/safe_start_core.h"
#include "firmware/player_app/trial.h"

namespace lm_loader {

// Safe start's count of failed starts (safe_start.cpp g_kept) inside the app's kept block of
// RTC memory, or nullptr: no app has run since the power came back, or it is damaged.
inline const lm_safestart::Kept *find_kept(const void *base, size_t len) {
  const uint8_t *p = static_cast<const uint8_t *>(base);
  for (size_t off = 0; off + sizeof(lm_safestart::Kept) <= len; off += 4) {
    const auto *k = reinterpret_cast<const lm_safestart::Kept *>(p + off);
    if (lm_safestart::intact(*k)) return k;
  }
  return nullptr;
}

// Any sign that the installed app fails to start. `safe`: the "splanc_safe" store, or nullptr
// when it isn't there (a healthy lamp has none). A note that is there but can't be read counts.
template <class Prefs>
bool app_failing(const lm_safestart::Kept *kept, Prefs *safe) {
  if (kept == nullptr || lm_safestart::failing(*kept)) return true;
  if (safe == nullptr) return false;
  const auto noted = [safe](const char *k) { return safe->isKey(k) && safe->getUChar(k, 1) != 0; };
  // safe_start.cpp kLoaderKey, kKey. The loader visit is noted until a good start; a store that
  // no longer takes the removal must not leave a healthy lamp without its floor for good.
  return (!(kept->flags & lm_safestart::kGood) && noted("ldr")) || noted("cause");
}

// The installed app's version if that version may refuse an older package, else 0. It may only
// if it is known, not on trial, its last update ended "ok", and it isn't failing to start.
template <class Prefs>
uint32_t settled_version(Prefs &p, bool failing) {
  char last[24] = "";
  p.getString("last", last, sizeof last);
  last[sizeof last - 1] = 0;
  const bool on_trial = p.getUInt("pending", 1) != 0;  // not readable: on trial
  return lm_trial::settled(on_trial, last, failing) ? p.getUInt("app_ver", 0) : 0;
}

// `floor`: OTA_OWN_FLOOR(true). It applies only to an app that is itself at or above it: a
// lamp that went back to an older app takes that one again.
inline uint32_t applied_floor(uint32_t settled, uint32_t floor) {
  return settled >= floor ? floor : 0;
}

// A transfer of exactly this package was begun before: it passed then, and what has happened
// since (its own erase of the app, a dropped link, a restart) must not refuse it now.
// `job`: the stored resume record, which starts with the manifest.
inline bool begun_before(const uint8_t *job, size_t job_len, const uint8_t *mf, size_t mf_len) {
  return mf_len > 0 && job_len >= mf_len && memcmp(job, mf, mf_len) == 0;
}

// What's in the slot, so the app can tell whether it is still this image (a USB flash since
// makes its version unknown): version, size, and the signed digest. "pending" comes first: a
// power cut in between must not leave the new version beside the old app's "ok".
template <class Prefs>
void note_installed(Prefs &p, uint32_t version, uint32_t size, const uint8_t sha[32]) {
  p.putUInt("pending", version);  // cleared by the app once it proves healthy
  p.putUInt("app_ver", version);
  p.putUInt("app_size", size);
  p.putBytes("app_sha", sha, 32);
  p.putUChar("retry", 0);
}

}  // namespace lm_loader
