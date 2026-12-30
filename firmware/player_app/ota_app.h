// The app's half of over-the-air updates (docs/design/ota.md): it never writes an
// image itself. It answers the OTA arms (status; ota_begin checks the manifest and
// hands over to the loader, which takes the image), proves a fresh install healthy
// before marking it valid, and hands itself to the loader when it crash-loops.
#ifndef FIRMWARE_PLAYER_APP_OTA_APP_H_
#define FIRMWARE_PLAYER_APP_OTA_APP_H_

#include <stddef.h>
#include <stdint.h>

// First thing in setup() (after the log starts): the crash-loop guard and, for a
// fresh install still pending verify, the RTC-watchdog health deadline.
void ota_app_boot();

// In setup(), once safe start has let this start go on: writes this image's version again if a
// hand-over to the loader cleared it (trial.h restore_version).
void ota_app_restore_version();

// From loop(): evaluate health while pending verify (mark valid / roll back), clear
// the crash counter once the boot is stable, and run a scheduled handoff restart.
// `render_alive`: the render task advanced in the last couple of seconds.
// `reachable`: Bluetooth is up, or a real lease with TLS ready (the app's own trial, trial.h).
void ota_app_poll(bool render_alive, bool tls_ready, bool leased, bool reachable = false);

// This boot is a freshly installed update still awaiting confirmation (pending verify, or on
// the app's own trial).
bool ota_app_pending();
// Counts each step of an update being received (the P4: an ota_begin taken, a chunk written):
// a change since the last look means an update moved on. 0 for ever on the C6 (its loader
// receives updates).
uint32_t ota_app_progress();

// This image passed its trial start: no trial is running and the last result is "ok" (not
// "unconfirmed", which was kept with something missing). "ok" is written at once for a lamp
// without stored Wi-Fi. False on a legacy layout and before ota_app_boot. Not on the P4.
bool ota_app_proven();

// For safe start (safe_start.h): there is a loader to fall back to, and the hand-over to it
// (does not return). Not on the P4 (ota_p4.cpp), which has none.
bool ota_app_has_loader();
void ota_app_to_loader();
// The loader can be reached once there: over Bluetooth if it has it (loader_marker.h; older
// ones don't), else only over the stored Wi-Fi. With neither, a hand-over would leave the lamp
// reachable by wire only, so safe start keeps it in the app (has_loader false) however often
// it crashes.
bool ota_app_loader_reachable();

// A user's "forget Wi-Fi" must wait this long (ms, 0: not at all): only while the factory
// partition really doesn't verify, a loader write under way (#1989), so the lamp keeps a
// way in. The app says why and for how long; finishing the write over Bluetooth is allowed.
uint32_t ota_app_forget_wifi_wait_ms();

// An OTA arm? Then the reply (ServerMessage) is in `out` and its length returned
// (>0); 0 = not an OTA arm (dispatch it normally); <0 = malformed.
int ota_app_dispatch(const uint8_t *msg, size_t len, uint8_t *out, size_t cap);

// The message being answered came over Bluetooth (the binary's dispatch says; main.cpp,
// relay_main.cpp): the update status then reports a max_chunk that fits a Bluetooth frame.
bool lm_dispatch_over_ble();

// A front end's get_ota_status reply while its P4 doesn't answer (relay_main.cpp): idle,
// error "player_unavailable", no last_result, app version or slot. A client polling for
// the P4's update verdict keeps waiting on it (web/src/net/otaUpdate.ts fromInAppUpdater).
int ota_app_stand_in_status(uint8_t *out, size_t cap);

// Fault-injection builds for the HITL OTA gate (LM_OTA_FAULT, main.cpp): 1 = crash at
// boot, 2 = never become healthy (no render task). 0 in every shipped image.
#ifndef LM_OTA_FAULT
#define LM_OTA_FAULT 0
#endif

#endif  // FIRMWARE_PLAYER_APP_OTA_APP_H_
