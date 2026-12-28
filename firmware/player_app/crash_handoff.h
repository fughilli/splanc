// The crash-loop handoff's guard (ota_app.cpp). A C6 that keeps crashing soon after a start
// used to go to its OTA loader at the 3rd crash in a row. The loader has no Bluetooth
// (firmware/loader/improv_ble_none.cpp) and stays until an update arrives, so a lamp that
// can't join a network sat there dark and unreachable until a power cut.
//
// Now:
// - No Wi-Fi stored: never hand over. The app starts again after every crash; Bluetooth
//   answers between crashes and nothing stored is touched.
// - Wi-Fi stored: hand over only at the kHandoffAt-th crash in a row (each within 60 s of
//   its start; a start that lasts 60 s clears the count, firmware/ota boot.rs). A passing
//   trigger (a series of uploads) doesn't get that far; a crash at every start does, and the
//   loader can then take a fixed image over Wi-Fi.
// - The legacy layout (nothing to hand over to) and a fresh install still on trial (its own
//   rollback covers it): unchanged.
// The count is the existing RTC crash counter: a power cut clears it, as before.
//
// App side only, so it works with every loader already on lamps. Pure and host-tested
// (crash_handoff_test.cc): no IDF.
#pragma once

#include <stdint.h>

namespace lm_crash_handoff {

// The crash counter's own limit (boot.rs CRASH_LOOP_LIMIT): from here on it is a loop.
constexpr uint32_t kLoopAt = 3;
// Crashes in a row before a lamp with stored Wi-Fi goes to the loader.
constexpr uint32_t kHandoffAt = 9;

enum Decision : uint8_t {
  kNone = 0,      // no loop yet, or nothing this layout / install can act on: carry on
  kHandoff = 1,   // to the loader (recovery, reason crash_loop)
  kStayInApp = 2  // a loop, but not (yet) to the loader: start the app again
};

// `count`: crash resets in a row, this one included. `ota_layout`: a loader + app slot.
// `pending`: a fresh install on trial. `has_creds`: Wi-Fi credentials stored (the ones the
// loader would join with).
inline Decision decide(uint32_t count, bool ota_layout, bool pending, bool has_creds) {
  if (count < kLoopAt || !ota_layout || pending) return kNone;
  if (has_creds && count >= kHandoffAt) return kHandoff;
  return kStayInApp;
}

}  // namespace lm_crash_handoff
