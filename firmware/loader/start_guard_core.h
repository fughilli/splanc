// The loader's own failed starts (docs/design/ota.md "A loader that can't start").
//
// Nothing else catches a loader that crashes or hangs while it starts: the bootloader boots
// it again and again, and the app behind it never gets a turn. So the loader counts its own
// starts in RTC memory, before anything else runs, and takes the count back once it works.
//  - Up to kTries starts in a row: as usual.
//  - After that, an intact app goes first. The choice is in otadata, so it outlives a power
//    cut; a cut before it only starts the count again.
//  - Without an app the lamp must stay reachable some way: the next starts leave out Wi-Fi,
//    then Bluetooth, then try both again, kTries each.
// A power-on starts the count again, also when RTC memory outlived a short cut: somebody
// switching the lamp off and on quickly is not a loader that fails, and the other way round
// a crash or a watchdog is never a power-on. A brownout does count: a radio that pulls the
// supply down in every start is a failed start.
// Pure logic, host-tested (start_guard_test.cc).
#pragma once

#include <stdint.h>

namespace lm_loader {

struct Kept {
  uint32_t magic, starts, check;
};

constexpr uint32_t kMagic = 0x4C445331;  // "LDS1"
constexpr uint32_t kTries = 3;
constexpr uint32_t kMaxStarts = 1000000;
constexpr uint32_t kGoodAfterMs = 30 * 1000;  // served this long: this start worked

inline uint32_t check_of(const Kept &k) { return ~(k.magic ^ (k.starts * 0x9E3779B1u)); }

inline void set_starts(Kept &k, uint32_t n) {
  k.magic = kMagic;
  k.starts = n;
  k.check = check_of(k);
}

// First thing in every start. Returns which start in a row this is (1 = the first).
inline uint32_t count_start(Kept &k, bool powered_on) {
  const bool ok = !powered_on && k.magic == kMagic && k.check == check_of(k) && k.starts <= kMaxStarts;
  const uint32_t n = ok ? (k.starts < kMaxStarts ? k.starts + 1 : k.starts) : 1;
  set_starts(k, n);
  return n;
}

// This start worked (served, or handed over to the app on purpose).
inline void start_worked(Kept &k) { set_starts(k, 0); }

enum class Start : uint8_t {
  kAll,       // Wi-Fi and Bluetooth
  kAppFirst,  // select the app and restart
  kNoWifi,    // Bluetooth only
  kNoBle,     // Wi-Fi only
};

inline Start decide(uint32_t starts, bool app_intact) {
  if (starts <= kTries) return Start::kAll;
  if (app_intact) return Start::kAppFirst;
  switch ((starts - 1) / kTries % 3) {
    case 1: return Start::kNoWifi;
    case 2: return Start::kNoBle;
    default: return Start::kAll;
  }
}

}  // namespace lm_loader
