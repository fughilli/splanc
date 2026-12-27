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

namespace trk {

// Start the service now? Not before the running image is confirmed (an OTA trial boot
// proves itself without it), and only on a lamp with a tracker set up: a saved mount, a
// tracker seen on the USB port before (NVS), or the host's lighthouse service talking to
// it (/lh/* OSC).
inline bool want_start(bool started, bool failed, bool boot_confirmed, bool configured) {
  return !started && !failed && boot_confirmed && configured;
}

// The Welcome feature word for a tracker this lamp has set up but had no memory to run (every
// failed start is one: tracker_service.cpp), else null: none set up, not tried yet, running.
inline const char *off_feature(bool started, bool failed) {
  return !started && failed ? "tracker_off" : nullptr;
}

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
