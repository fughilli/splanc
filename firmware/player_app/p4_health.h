// p4_health.h — what a freshly installed P4 image must show before it marks itself valid,
// and the codes it leaves behind when it doesn't (pure logic, host-tested in
// p4_health_test.cc; the glue is ota_p4.cpp).
//
// The verdict itself is the Rust core's (firmware/ota boot.rs `health`: every check true
// after HEALTHY_AFTER_MS, else Failed at HEALTH_DEADLINE_MS). This file decides what the
// P4 feeds it:
//
//   render_alive      frames render
//   tls_ready         the link is up to a front end that speaks this link protocol: its
//                     HELLO arrived with LK_VERSION. NOT "runs the front end this image
//                     carries": firmware-v1.19.0 required that, and when the C6 didn't end
//                     up on the new front end every P4 update rolled back. A front end of
//                     another build still carries the lamp (same link protocol); the C6
//                     reflash is retried at every later boot and reported (c6_stale).
//   network_required  always: the link is the P4's only network
//   leased            the front end is heard from (its frames, within the link timeout)
//
// Why a rollback happened is persisted (NVS "rbwhy") and reported in
// ota_status.loader_reason after it, so the app can say more than "try another version".
#pragma once

#include <stdint.h>
#include <string.h>

namespace p4h {

// The link to the C6 front end, as link_transport.cpp sees it.
struct LinkView {
  bool up;          // the link is up (a HELLO arrived since the last link reset)
  bool heard;       // a frame from the front end within the link timeout
  bool compatible;  // its HELLO carried this link protocol's version
  bool current;     // it runs the front-end image this P4 image carries
};

// The inputs of firmware/ota's `health` (OtaHealthC minus the uptime).
struct Inputs {
  bool render_alive;
  bool tls_ready;
  bool network_required;
  bool leased;
};

inline Inputs inputs(bool render_alive, const LinkView &l) {
  return {render_alive, l.up && l.compatible, true, l.up && l.heard};
}

// The rollback code for the health check's unmet check (boot.rs first_unmet: "render",
// "tls", "network"). Codes are short: they go into NVS and over the wire as is.
inline const char *rollback_code(const char *why) {
  if (why == nullptr) return "unhealthy";
  if (strcmp(why, "render") == 0) return "render";
  if (strcmp(why, "tls") == 0) return "c6_link";   // no compatible front end on the link
  if (strcmp(why, "network") == 0) return "c6_quiet";  // the link up, the front end silent
  return "unhealthy";
}

// What the console log says for a rollback code.
inline const char *rollback_text(const char *code) {
  if (strcmp(code, "render") == 0) return "frames stopped rendering";
  if (strcmp(code, "c6_link") == 0) return "no C6 front end answered on the link";
  if (strcmp(code, "c6_quiet") == 0) return "the C6 front end stopped answering on the link";
  if (strcmp(code, "panic") == 0) return "it crashed (panic)";
  if (strcmp(code, "task_wdt") == 0) return "a task hung (task watchdog)";
  if (strcmp(code, "int_wdt") == 0) return "an interrupt hung (interrupt watchdog)";
  if (strcmp(code, "watchdog") == 0) return "it hung past the health deadline (watchdog)";
  if (strcmp(code, "brownout") == 0) return "the supply browned out";
  if (strcmp(code, "reset") == 0) return "it was reset before it proved healthy";
  return "it didn't prove healthy";
}

// The reset reasons a rolled-back boot can read (esp_reset_reason), as plain ints so this
// stays host-testable: the caller maps esp_reset_reason_t onto these.
enum class Reset : uint8_t { kOther, kPanic, kTaskWdt, kIntWdt, kWdt, kBrownout, kSw, kPowerOn };

// Why the previous (pending) boot ended, on the boot that the bootloader rolled back to.
// `stored` is what the failed image persisted before it rolled itself back (rollback_code,
// or empty): it wins, because that image rolled back on purpose (a software reset).
// Otherwise the reset itself says why: a crash, a hang, the supply.
inline const char *why_rolled_back(const char *stored, Reset r) {
  if (stored != nullptr && stored[0] != 0) return stored;
  switch (r) {
    case Reset::kPanic: return "panic";
    case Reset::kTaskWdt: return "task_wdt";
    case Reset::kIntWdt: return "int_wdt";
    case Reset::kWdt: return "watchdog";
    case Reset::kBrownout: return "brownout";
    default: return "reset";
  }
}

}  // namespace p4h
