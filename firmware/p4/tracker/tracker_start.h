// When and how the tracker service starts (tracker_module.cpp, tracker_service.cpp): pure,
// so the host tests (tracker_start_test.cc) cover it without FreeRTOS.
//
// firmware-v1.19.0 created the 1024-report queue (80 KB) in internal RAM at boot, on
// every P4 player, and never checked it. On a lamp with 1620 LEDs internal RAM was short,
// the create returned NULL, and the tracker task's first uxQueueMessagesWaiting asserted:
// a panic during the OTA trial boot, so the bootloader rolled the update back. Now the
// service starts only on a lamp that has a tracker set up, only once the running image
// is confirmed, with its queues in PSRAM, and a failed allocation turns the tracker off
// (logged) instead of crashing.
#pragma once

#include <stddef.h>
#include <stdint.h>

namespace trk {

// Start the service now? Not before the running image is confirmed (an OTA trial boot
// proves itself without it), and only on a lamp with a tracker set up: a saved mount, a
// tracker seen on the USB port before (NVS), or the host's lighthouse service talking to
// it (/lh/* OSC).
inline bool want_start(bool started, bool failed, bool boot_confirmed, bool configured) {
  return !started && !failed && boot_confirmed && configured;
}

// Refused for memory: ask again with the same check, for as long as the lamp runs. The first
// kQuick looks kRetryUs apart (Ethernet's bring-up says it is done a moment before its stack
// is freed), then every kSlowUs: memory comes free when the user lowers a LED count or turns
// Ethernet off. After the quick ones the lamp tells the user, once.
constexpr int kQuick = 6;
constexpr int64_t kRetryUs = 2 * 1000 * 1000, kSlowUs = 30 * 1000 * 1000;
struct Retry {
  int refused = 0;
  int64_t at_us = 0;
  bool due(int64_t now_us) const { return refused == 0 || now_us >= at_us; }
  void again(int64_t now_us) {
    if (refused < kQuick) refused++;
    at_us = now_us + (refused < kQuick ? kRetryUs : kSlowUs);
  }
  bool tell() const { return refused >= kQuick; }
};

struct QueueSpec {
  const char *name;
  unsigned depth;
  unsigned item_size;
};

// Creates every queue in `spec` (make(depth, item_size) -> handle or nullptr) into `out`.
// All or nothing: on a failure the ones made are released (release(handle)), `out` is
// all nullptr, and the failed queue's name is returned. nullptr when all were made.
template <class Make, class Release>
const char *make_queues(const QueueSpec *spec, size_t n, void **out, Make make, Release release) {
  for (size_t i = 0; i < n; i++) out[i] = nullptr;
  for (size_t i = 0; i < n; i++) {
    out[i] = make(spec[i].depth, spec[i].item_size);
    if (out[i] == nullptr) {
      for (size_t j = 0; j < i; j++) {
        release(out[j]);
        out[j] = nullptr;
      }
      return spec[i].name;
    }
  }
  return nullptr;
}

}  // namespace trk
