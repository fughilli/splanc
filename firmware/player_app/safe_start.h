// Safe start, the firmware side (docs/design/safe-start.md; the decisions are
// safe_start_core.h). A lamp that failed to start three times in a row, by crashing or by
// having no way to be reached, starts without the saved settings that can cause that. They
// stay saved; the app says what is off and why (Welcome.safe_start).
#ifndef FIRMWARE_PLAYER_APP_SAFE_START_H_
#define FIRMWARE_PLAYER_APP_SAFE_START_H_

#include <stddef.h>
#include <stdint.h>

#include "firmware/player_app/safe_start_core.h"

// LEDs a safe start drives: the first ones of the first output, on its default pin.
constexpr uint32_t kSafeStartLeds = 256;

// setup(), before anything takes memory or pins. watch / has_loader: safe_start_core.h
// begin(). kLoader: the caller hands over to the update loader.
lm_safestart::Start safe_start_boot(bool watch, bool has_loader);

// This start leaves the saved settings off.
bool safe_start_active(void);
// The same for code that also links without this file (mesh_glue.h; weak there).
extern "C" bool lm_safe_start_active(void);

// After lm_player_init: what this start left off goes into every welcome.
void safe_start_publish(void);

// Name one thing this start left off, for the app. One of: leds, led_pins, ethernet,
// network_outputs, tracker, driver, effect, playback, groups, mesh. A string literal.
void safe_start_left_off(const char *what);

// Every loop pass. way_out: the lamp can be reached as far as it can tell by itself (never a
// router, an address or a client). May restart the chip.
void safe_start_poll(bool way_out, bool rendering);

// A setting that a safe start leaves off was saved: the next start is a normal one, and a safe
// start restarts for it in a moment. Any task.
void safe_start_settings_changed(void);
// The same for a file that was written, if it holds such a setting.
void safe_start_file_written(const char *path);

// P4: the link to the C6 finds no memory, even with Ethernet off. A planned restart that counts
// as a failed start: three in a row lead to a safe start.
void safe_start_no_memory(void);

// Dev consoles: what a power cut does to the count.
void safe_start_forget_count(void);

// main.cpp: restart in a moment (the reply goes out first).
void safe_start_request_restart(void);

#endif  // FIRMWARE_PLAYER_APP_SAFE_START_H_
