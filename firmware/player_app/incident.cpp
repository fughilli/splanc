// The incident ("traceback") ring, firmware half (incident.h; core: incident_ring.h; design:
// docs/design/device-log.md "Incident ring"). The ring lives in RTC no-init RAM (976 B, out
// of the LP SRAM the HP heap otherwise gets), so the records survive a panic, a watchdog and
// esp_restart, and a power-on clears them (the header's magic + crc32 fail on random RAM).
//
// A capture copies plain fields into a record on the caller's stack and commits it to a slot
// claimed with one atomic add: no allocation and no blocking lock, so it runs from any task,
// the shutdown handler and the panic handler. (The heap's largest-block read takes the heap's
// spinlock for a moment; the panic path skips it.)
#include "incident.h"

#include <Arduino.h>
#include <esp_cpu.h>
#include <esp_heap_caps.h>
#include <esp_private/cache_utils.h>    // spi_flash_cache_enabled (IRAM)
#include <esp_private/panic_internal.h>  // panic_info_t
#include <esp_private/system_internal.h>  // esp_reset_reason_get_hint
#include <esp_system.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <strings.h>

#include "firmware/player_app/build_info.h"
#include "serial_log.h"

using namespace lm_incident;

namespace {

// RTC no-init, inside the prefix the OTA loader keeps out of its heap (boot_mark.h
// kKeepBytes; ld/esp32c6_iram_to_flash.txt pins .rtc_noinit.lm_kept.* there): a rollback to
// the loader must not lose the records of the crash that caused it.
__attribute__((section(".rtc_noinit.lm_kept.1_incident"))) Store g_store;
Ring g_ring(&g_store);  // the claim counter (ordinary RAM: rebuilt at boot)
RateLimit g_rate;
Storm g_busy(kBusyStorm, kBusyWindowMs);
bool g_ready = false;
volatile bool g_in_panic = false;
// The longest loopTask gap since the last record, and the current pass's excuse.
volatile uint32_t g_loop_max_ms = 0;
volatile bool g_loop_excused = false;

uint32_t now_ms() { return (uint32_t)(esp_timer_get_time() / 1000); }

extern "C" uint32_t lm_clock_wall_get(int64_t *unix_us, int64_t *at_us, int64_t *err_us, uint8_t *source)
    __attribute__((weak));

// The sources every chip has: heap, clock, firmware, the loop, the triggering task.
void fill_core(Record &r, bool panic) {
  r.heap_free = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
  r.heap_min = (uint32_t)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL);
  // The largest block walks the heap under its lock: never from the panic handler (the
  // crashed code may hold it, or the other core may on the P4).
  if (!panic) r.heap_largest = (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL);
  if (lm_clock_wall_get) {
    int64_t unix_us = 0, at_us = 0, err_us = 0;
    uint8_t src = 0;
    if (lm_clock_wall_get(&unix_us, &at_us, &err_us, &src) && unix_us > 0) r.wall_s = (uint32_t)(unix_us / 1000000);
  }
  r.fw = pack_version(LM_VERSION, LM_GIT_COMMIT_SHORT);
  r.loop_stall_ms = ms16(g_loop_max_ms);
  g_loop_max_ms = 0;
  if (xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED) {
    TaskHandle_t t = xTaskGetCurrentTaskHandle();
    if (t) {
      put_str(r.task, sizeof r.task, pcTaskGetName(t));
      // FreeRTOS on these ports counts the high-water mark in bytes (StackType_t = uint8_t).
      r.stack_wm = ms16((uint32_t)uxTaskGetStackHighWaterMark(t) * sizeof(StackType_t));
    }
  }
  if (panic) r.flags |= kFlagPanicPath;
}

// kStorageLost and kLedPower have their own limit: one per tag and arg.
bool capture(uint8_t kind, const char *tag, int32_t arg, uint8_t code, bool panic) {
  if (!g_ready) return false;
  const uint32_t now = now_ms();
  const bool ok = lm_incident::capture(g_ring, g_rate, kind, tag, arg, code, now, panic || kind == kStorageLost || kind == kLedPower, [&](Record &r) {
    fill_core(r, panic);
    if (lm_incident_fill_net) lm_incident_fill_net(&r, panic);
    if (lm_incident_fill_link) lm_incident_fill_link(&r, panic);
  });
  // The log line comes after the record is in, and only where the log ring's mutex may be
  // taken (never from an ISR, with the scheduler stopped, or in the panic handler).
  if (ok && !panic && !xPortInIsrContext() && xTaskGetSchedulerState() == taskSCHEDULER_RUNNING) {
    char t[12];
    memcpy(t, tag ? tag : "", 11);
    t[11] = 0;
    Log().printf("[incident] #%lu kind=%u %s arg=%ld code=%u\n", (unsigned long)(g_ring.count() - 1),
                 (unsigned)kind, t, (long)arg, (unsigned)code);
  }
  return ok;
}

void on_restart() { capture(kRestart, "restart", 0, 0, false); }

// The panic handler's half: a record if the flash cache is on (this code runs from flash) and
// the faulting task's stack has room for it (a stack overflow must not fault again in here).
__attribute__((noinline)) void on_panic(const panic_info_t *info) {  // flash, not IRAM
  uint8_t *base = pxTaskGetStackStart(nullptr);
  const uintptr_t sp = (uintptr_t)esp_cpu_get_sp();
  const bool on_task_stack = base && sp > (uintptr_t)base && sp < (uintptr_t)base + 0x10000;
  if (on_task_stack && sp - (uintptr_t)base < 1024) return;
  const esp_reset_reason_t hint = esp_reset_reason_get_hint();
  const bool wdt = info->exception == PANIC_EXCEPTION_IWDT || info->exception == PANIC_EXCEPTION_TWDT ||
                   hint == ESP_RST_TASK_WDT || hint == ESP_RST_INT_WDT;
  const char *tag = info->exception == PANIC_EXCEPTION_IWDT   ? "int_wdt"
                    : wdt                                     ? "task_wdt"
                    : info->exception == PANIC_EXCEPTION_ABORT ? "abort"
                                                               : "panic";
  capture(wdt ? kWatchdog : kPanic, tag, (int32_t)(uintptr_t)info->addr, (uint8_t)info->exception, true);
}

}  // namespace

extern "C" {

void __real_esp_panic_handler(panic_info_t *info);

// boot_mark.h's panic hook (main.cpp, the C6 / P4 player): the faulting PC for the next boot's
// "died at" report. Weak: the front end has no boot mark.
void lm_bootmark_on_panic(uint32_t pc, uint16_t exception) __attribute__((weak));

// -Wl,--wrap=esp_panic_handler (BUILD.bazel :incident). In IRAM: the cache may be off, so both
// hooks (flash) run only with it on; once per boot (lm_incident::panic_dispatch).
IRAM_ATTR void __wrap_esp_panic_handler(panic_info_t *info) {
  panic_dispatch(
      g_in_panic, spi_flash_cache_enabled(),
      [info] {
        if (lm_bootmark_on_panic) lm_bootmark_on_panic((uint32_t)(uintptr_t)info->addr, (uint16_t)info->exception);
      },
      [info] {
        if (g_ready) on_panic(info);
      });
  __real_esp_panic_handler(info);
}

void lm_incident_boot(void) {
  if (g_ready) return;
  const Boot b = g_ring.boot();
  g_ready = true;
  esp_register_shutdown_handler(on_restart);
  Log().printf("[incident] ring %s: %lu kept (%lu ever), boot %u, %u B rtc\n",
               b == Boot::kCold ? "cleared (power-on)" : b == Boot::kWarm ? "kept" : "rebuilt",
               (unsigned long)g_ring.stored(), (unsigned long)g_ring.count(), (unsigned)g_ring.boot_count(),
               (unsigned)sizeof g_store);
}

bool lm_incident_capture(uint8_t kind, const char *tag, int32_t arg, uint8_t code) {
  return capture(kind, tag, arg, code, false);
}

bool lm_incident_storage_lost(const char *file, int32_t what, uint8_t code) {
  if (!g_ready || lm_incident::holds(g_ring, kStorageLost, file, what)) return false;
  return capture(kStorageLost, file, what, code, false);
}

bool lm_incident_led_power(const char *tag, int32_t arg) {
  if (!g_ready || lm_incident::holds(g_ring, kLedPower, tag, arg)) return false;
  return capture(kLedPower, tag, arg, 0, false);
}

// The close reasons (DEVLOG-DESIGN.md "Session close reasons") the client did not ask for.
void lm_incident_session_close(uint8_t reason, int32_t err) {
  switch (reason) {
    case 2:   // tls read error
    case 3:   // ws protocol
    case 4:   // reply write stall (no ACK 3 s)
    case 5:   // reply write error
    case 6:   // pong write
    case 8:   // peer gone (snd_una frozen)
    case 10:  // handshake fail
    case 11:  // alloc fail
    case 16:  // record too big
      break;
    default:
      return;
  }
  char tag[12];
  snprintf(tag, sizeof tag, "close:%u", (unsigned)reason);
  capture(kSessionClose, tag, err, reason, false);
}

void lm_incident_alloc_fail(uint32_t bytes) { capture(kAllocFail, "alloc", (int32_t)bytes, 0, false); }

void lm_incident_loop_gap(uint32_t ms) {
  if (ms > g_loop_max_ms) g_loop_max_ms = ms;
  const bool excused = g_loop_excused;
  g_loop_excused = false;
  if (ms > kLoopStallMs && !excused) capture(kLoopStall, "loop", (int32_t)ms, 0, false);
}

void lm_incident_loop_excuse(void) { g_loop_excused = true; }

void lm_incident_busy_total(uint32_t total) {
  if (const uint32_t n = g_busy.feed(total, now_ms())) capture(kGatewayBusy, "gw_busy", (int32_t)n, 0, false);
}

}  // extern "C"

int lm_incident_serve(const lm_devlog::Request &q, uint32_t max_bytes, uint8_t *out, size_t cap) {
  if (!g_ready) return lm_devlog::encode_error(q, "unsupported", out, cap);
  return encode_incidents(g_ring, q, max_bytes, out, cap);
}

extern "C" {

uint16_t lm_incident_boot_count(void) { return g_ready ? g_ring.boot_count() : 0; }

uint32_t lm_incident_newest_life(uint8_t *kind, uint8_t *boots_ago, uint8_t *code, uint32_t *arg) {
  if (!g_ready) return 0;
  for (uint32_t i = g_ring.stored(); i-- > 0;) {
    const Record *r = g_ring.at(i);
    if (r == nullptr) continue;
    if (r->kind != kPanic && r->kind != kWatchdog && r->kind != kRestart && r->kind != kBootDied) continue;
    *kind = r->kind;
    const uint16_t ago = (uint16_t)(g_ring.boot_count() - r->boot_count);
    *boots_ago = ago > 255 ? 255 : (uint8_t)ago;
    *code = r->code;
    *arg = (uint32_t)r->arg;
    return 1;
  }
  return 0;
}

int lm_incident_summary(char *buf, size_t cap) {
  const uint32_t n = g_ring.stored();
  const Record *last = n ? g_ring.at(n - 1) : nullptr;
  return snprintf(buf, cap, "kept=%lu ever=%lu boot=%u last=%u@%lu", (unsigned long)n,
                  (unsigned long)g_ring.count(), (unsigned)g_ring.boot_count(), last ? (unsigned)last->kind : 0u,
                  last ? (unsigned long)last->uptime_ms : 0ul);
}

void lm_incident_console(const char *arg) {
  while (*arg == ' ') arg++;
  char line[400];
  if (!strncasecmp(arg, "TEST", 4)) {
    const bool ok = capture(kTest, "console", 0, 0, false);
    Log().printf("[incident] test record %s\n", ok ? "taken" : "held off (rate limit)");
  } else if (!strncasecmp(arg, "PANIC", 5)) {
    Log().printf("[incident] aborting on request\n");
    delay(100);  // let the log drain
    abort();
  } else {
    lm_incident_summary(line, sizeof line);
    Log().printf("[incident] %s\n", line);
    for (uint32_t i = 0; i < g_ring.stored(); i++) {
      if (const Record *r = g_ring.at(i)) {
        format_record(*r, line, sizeof line);
        Log().printf("%s\n", line);
      } else {
        Log().printf("[incident] #%lu torn\n", (unsigned long)i);
      }
    }
    Log().printf("[incident] end\n");
  }
}

}  // extern "C"
