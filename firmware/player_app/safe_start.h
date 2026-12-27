// Safe start on the device (safe_start_core.h has the rules): the count in RTC memory, the
// remembered flag in NVS, the restart, and what the app is told (Welcome.safe_start).
//
// In a safe start the player leaves what the user saved alone, and unused: small LED buffers
// on the default pins, and no Ethernet, modules (the tracker), driver, effect or schedule.
// Saving any of those settings ends it: the lamp restarts and tries them.
#pragma once

#include <stdint.h>

// First thing in setup() that decides anything: before the LED buffers. `watch`: this board
// has a way out it can lose (safe_start_core.h begin).
void safe_start_boot(bool watch);
bool safe_start_active(void);
// The loop, every pass.
void safe_start_poll(bool way_out, bool rendering);
// A setting that a safe start leaves unused was saved. Any task.
void safe_start_settings_changed(void);
