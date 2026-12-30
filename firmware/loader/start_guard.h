// The loader's own failed starts: the glue (start_guard_core.h has the rules).
#pragma once
#include <stdint.h>

#include "firmware/loader/start_guard_core.h"

// How this start goes: set before setup() runs.
lm_loader::Start loader_start();
uint32_t loader_start_number();  // in a row, 1 = the first
// It works (served a while, or hands over on purpose): the row ends.
void loader_start_worked();
// The app's RTC no-init block, kept over a loader visit.
uint8_t *loader_app_rtc(unsigned *len);
// The RTC watchdog: resets a loader that hangs. Fed from loop(), and between long steps.
void loader_watchdog_feed();
