// The power rhythm: a lamp switched off and on kCount times in a row, on for a few seconds
// each time, recognises that somebody stands at its switch. It answers with a blink and a soft
// pulse of its first light for kOpenMs. Switched off and on ONCE MORE in that time (after it
// stayed on for kArmMs), it does what the rhythm is for: today it turns kiosk mode off when the
// owner password is lost (docs/design/kiosk-mode.md "Recovery"). Pure logic, host-tested
// (power_rhythm_core_test.cc); main.cpp poll_power_rhythm() is the glue.
//
// A start counts when the power had gone and the lamp then ran for kSaveMs: a power-on reset or
// a brownout (a lamp with large capacitors reports a quick replug as one; the short starts of a
// sagging supply don't reach kSaveMs). A crash, a watchdog or a restart never counts.
//
// The count is one byte in the settings store, kept only while it is wanted (a lamp without a
// lock never writes): one small entry per power-on, once the lamp has been on for kSaveMs so a
// start isn't held up. Staying on for kResetMs removes it, which marks the entry erased in place
// and takes no new one. If the store is full or fails, a count is never completed.
#pragma once

#include <stdint.h>

namespace lm_rhythm {

constexpr uint8_t kCount = 6;
constexpr uint32_t kSaveMs = 1000;        // on for this long: this power-on counts
constexpr uint32_t kResetMs = 10 * 1000;  // on for this long: the rhythm is over
constexpr uint32_t kArmMs = 12 * 1000;    // the start that completed it, on for this long: armed
constexpr uint32_t kOpenMs = 120 * 1000;  // from the start that completes the rhythm
constexpr uint32_t kRetryMs = 10 * 1000;  // a count that could not be removed: try again

// The stored byte: 1..kCount-1 power-ons so far, kCount = complete, kArmed = and it stayed on.
constexpr uint8_t kArmed = kCount + 1;

// Why the chip started. The numbers are ESP-IDF's esp_reset_reason_t (main.cpp asserts it).
constexpr int kRstPowerOn = 1;
constexpr int kRstBrownout = 9;
// The power had gone: this start may count.
constexpr bool power_was_gone(int reset_reason) { return reset_reason == kRstPowerOn || reset_reason == kRstBrownout; }

enum class Act : uint8_t {
  kNone,
  kSave,     // store count()
  kOpen,     // store count(); blink, and pulse until kOpenMs
  kClear,    // remove the stored count
  kConfirm,  // remove the stored count and, only if that worked, do it
};

class Rhythm {
 public:
  // Once per start; `stored`: the count kept from the starts before, 0 when there is none.
  void begin(int reset_reason, uint8_t stored) {
    n_ = stored <= kArmed ? stored : 0;
    stale_ = stored != 0;
    counts_ = power_was_gone(reset_reason);
  }
  // Every loop pass, `up_ms` since the start. `wanted`: there is something the rhythm may do.
  Act poll(uint32_t up_ms, bool wanted) {
    if (counts_) {
      if (up_ms < kSaveMs) return Act::kNone;
      counts_ = false;
      if (!wanted) return clear(up_ms, Act::kClear);
      if (n_ == kArmed) return clear(up_ms, Act::kConfirm);
      if (n_ < kCount) n_++;  // more than kCount of them: the last one opens it again
      stale_ = true;
      open_ = n_ == kCount;
      return open_ ? Act::kOpen : Act::kSave;
    }
    if (open_ && n_ == kCount && up_ms >= kArmMs && up_ms < kOpenMs) {
      n_ = kArmed;
      return Act::kSave;
    }
    if (open_ && (up_ms >= kOpenMs || !wanted)) {
      open_ = false;
      return clear(up_ms, Act::kClear);
    }
    if (open_ || !stale_ || up_ms < kResetMs) return Act::kNone;
    if (n_ == 0 && up_ms - tried_ms_ < kRetryMs) return Act::kNone;
    return clear(up_ms, Act::kClear);
  }
  // The stored count is gone (after kClear / kConfirm). Until this is called it is tried again.
  void cleared() { stale_ = false; }
  uint8_t count() const { return n_; }
  // This start counts once it has lasted kSaveMs, and does not confirm anything.
  bool due() const { return counts_ && n_ != kArmed; }
  bool open() const { return open_; }

 private:
  Act clear(uint32_t up_ms, Act a) {
    n_ = 0;
    tried_ms_ = up_ms;
    return stale_ ? a : Act::kNone;
  }
  uint32_t tried_ms_ = 0;
  uint8_t n_ = 0;
  bool counts_ = false;
  bool stale_ = false;  // the store holds a count
  bool open_ = false;
};

// The first light while the rhythm is open: a soft white pulse over the running effect, once
// every two seconds. 0..kGlow.
constexpr uint8_t kGlow = 60;
constexpr uint8_t glow_at(uint32_t ms) {
  const uint32_t p = ms % 2000;
  return (uint8_t)((p < 1000 ? p : 2000 - p) * kGlow / 1000);
}

}  // namespace lm_rhythm
