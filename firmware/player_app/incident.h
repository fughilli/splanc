// The incident ring's C ABI (incident.cpp; layout and rules: incident_ring.h,
// docs/design/device-log.md "Incident ring"). The transports call these through WEAK
// declarations (`if (lm_incident_capture) ...`): the OTA loader links the netstack transport
// but not the ring, and a weak reference never pulls an archive member in.
#ifndef FIRMWARE_PLAYER_APP_INCIDENT_H_
#define FIRMWARE_PLAYER_APP_INCIDENT_H_

#include <stddef.h>
#include <stdint.h>

#include "incident_devlog.h"
#include "incident_ring.h"

extern "C" {
// Once, early in setup(): validate the ring (keep it across a soft reset, clear it after a
// power-on), count the boot and register the shutdown handler.
void lm_incident_boot(void) __attribute__((weak));
// Take one record of `kind` (lm_incident::Kind) now, rate-limited per kind. `tag`: a short
// name (11 chars kept); `arg` / `code`: per kind (incident_ring.h). Any task; no allocation.
bool lm_incident_capture(uint8_t kind, const char *tag, int32_t arg, uint8_t code) __attribute__((weak));
// Stored data was lost: `file` ("map.pb"; "storage" for all of it), `what` (lm_incident::Lost),
// `code` 1 = the storage was full. Not rate-limited; no record while the ring still holds one
// for the same file and `what`, so a file that stays broken takes one, not one per start.
// Touches no storage. Any task.
bool lm_incident_storage_lost(const char *file, int32_t what, uint8_t code) __attribute__((weak));
// The LED supply can't be switched to 12 V (kLedPower's tags). Not rate-limited; no record while
// the ring still holds the same one.
bool lm_incident_led_power(const char *tag, int32_t arg) __attribute__((weak));
// A wss / control session ended with close reason `reason` (the device-log close codes,
// DEVLOG-DESIGN.md): one record when the client didn't ask for it.
void lm_incident_session_close(uint8_t reason, int32_t err) __attribute__((weak));
// An allocation on the control path failed (`bytes`).
void lm_incident_alloc_fail(uint32_t bytes) __attribute__((weak));
// loopTask, each pass: the time since the previous pass began. Tracks the longest gap since
// the last record and takes a kLoopStall record over kLoopStallMs (unless excused).
void lm_incident_loop_gap(uint32_t ms) __attribute__((weak));
// The current loop pass is known to run long (a TLS handshake's ECDHE step): no stall record.
void lm_incident_loop_excuse(void) __attribute__((weak));
// The gateway's cumulative BUSY refusals, sampled now and then: a storm takes a record.
void lm_incident_busy_total(uint32_t total) __attribute__((weak));
uint16_t lm_incident_boot_count(void) __attribute__((weak));
// The newest lifecycle record kept (a panic, watchdog, restart or died boot; #1424 telemetry):
// its kind, how many boots ago, its code and arg (the PC for a panic / watchdog). 0: none.
uint32_t lm_incident_newest_life(uint8_t *kind, uint8_t *boots_ago, uint8_t *code, uint32_t *arg)
    __attribute__((weak));
// A one-line summary of the ring for the console / status log.
int lm_incident_summary(char *buf, size_t cap) __attribute__((weak));
// The console's INCIDENT command (`arg` after "INCIDENT"): LIST prints every record kept,
// TEST takes a record now (kind 15, not rate-limited per call site), PANIC aborts (the panic
// hook's bench check). The USB console only.
void lm_incident_console(const char *arg) __attribute__((weak));

// Snapshot sources, each filling its own fields of the record. `panic`: called from the panic
// handler (read plain variables only: no locks, no selection changes). Defined by the
// transport that owns the state; weak so a binary without one leaves the fields zero.
void lm_incident_fill_net(lm_incident::Record *r, bool panic) __attribute__((weak));   // netstack
void lm_incident_fill_link(lm_incident::Record *r, bool panic) __attribute__((weak));  // front end's P4 link
}

// The device log's INCIDENTS part (get_device_log part 2, incident_devlog.h): one page of
// this chip's ring as a ServerMessage{device_log} in out[0..cap), at most `max_bytes` of
// records. The reply length, or -1. devlog.h's serve_local calls it; weak (the loader has none).
int lm_incident_serve(const lm_devlog::Request &q, uint32_t max_bytes, uint8_t *out, size_t cap)
    __attribute__((weak));

#endif  // FIRMWARE_PLAYER_APP_INCIDENT_H_
