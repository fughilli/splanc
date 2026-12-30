// When the loader gives the lamp back to its app (docs/design/ota.md): after kIdleMs with
// nothing going on, and kAfterRefusalMs after a refused offer. Whatever clients do, at most
// kCapMs after its start, unless an image really comes in: every kStepBytes more of it than
// before give it kIdleMs again. A connection that is only held open counts for nothing.
// No Arduino: host-tested by idle_return_test.cc. Times are millis(); they may wrap.
#pragma once

#include <cstdint>

namespace lm_loader {

struct IdleReturn {
  static constexpr uint32_t kIdleMs = 5 * 60 * 1000;  // boot.rs RETURN_AFTER_MS
  static constexpr uint32_t kCapMs = 15 * 60 * 1000;
  static constexpr uint32_t kAfterRefusalMs = 30 * 1000;
  static constexpr uint32_t kStepBytes = 4096;
  static constexpr uint8_t kPackages = 4;

  void begin(uint32_t now, uint32_t idle_ms) {
    *this = IdleReturn();
    at_ = now + idle_ms;
    cap_ = now + kCapMs;
    on_ = true;
  }

  // A client said hello or set up Wi-Fi. After a refused offer it puts nothing off: clients
  // connect again by themselves, and the lamp would sit here dark meanwhile.
  void client(uint32_t now) {
    if (!refused_) extend(now + kIdleMs, true);
  }

  // An offer was accepted. Starting the same package over is no progress; another one is
  // counted from its start, for the first few.
  void offer(uint32_t now, uint32_t version) {
    refused_ = false;
    if (version != version_ && packages_ < kPackages) {
      version_ = version;
      packages_++;
      best_ = 0;
    }
    extend(now + kIdleMs, true);
  }

  // The image is written up to `offset`.
  void progress(uint32_t now, uint32_t offset) {
    if (offset < best_ + kStepBytes) return;
    best_ = offset;
    extend(now + kIdleMs, false);
  }

  // An offer was refused and the app is untouched: back to it soon. Never later than before.
  void refused(uint32_t now) {
    const uint32_t t = now + kAfterRefusalMs;
    if ((int32_t)(t - at_) < 0) at_ = t;
    refused_ = true;
  }

  // True once, when the time has come.
  bool due(uint32_t now) {
    if (!on_ || (int32_t)(now - at_) < 0) return false;
    on_ = false;
    return true;
  }

 private:
  void extend(uint32_t t, bool cap) {
    if (cap && (int32_t)(t - cap_) > 0) t = cap_;
    if ((int32_t)(t - at_) > 0) at_ = t;
  }

  uint32_t at_ = 0, cap_ = 0;
  uint32_t version_ = 0, best_ = 0;
  uint8_t packages_ = 0;
  bool on_ = false, refused_ = false;
};

}  // namespace lm_loader
