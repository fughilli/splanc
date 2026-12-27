#include "firmware/player_app/safe_start.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_attr.h>
#include <esp_system.h>
#include <stdlib.h>
#include <string.h>

#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"

// netstack_transport.h (weak: the vendor-stack bench images have no netstack).
void netstack_prepare_restart(void) __attribute__((weak));
#if CONFIG_IDF_TARGET_ESP32P4
extern "C" void lm_quiesce_for_restart(void);  // main.cpp: render, LED, DDP and Ethernet DMA stop
#endif

namespace {

using namespace lm_safestart;

// RTC no-init, kept across an OTA-loader stay (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt).
__attribute__((section(".rtc_noinit.lm_kept.2_safe"))) Kept g_kept;

constexpr const char *kNs = "splanc_safe";
constexpr const char *kKey = "cause";  // the remembered flag: why (Cause)

SafeStart g_safe;
volatile bool g_remembered = false;
uint8_t g_cause = 0;
uint8_t *g_msg = nullptr;  // the encoded SafeStart, only in a safe start
size_t g_msg_len = 0;
bool g_published = false;
constexpr size_t kMsgCap = 128;

Reset reset_kind() {
  switch (esp_reset_reason()) {
    case ESP_RST_PANIC:
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return Reset::kCrash;
    case ESP_RST_SW:
      return Reset::kPlanned;
    default:
      return Reset::kPower;
  }
}

void remember(uint8_t cause) {
  Preferences p;
  if (!p.begin(kNs, false)) return;
  if (cause) {
    p.putUChar(kKey, cause);
  } else {
    p.remove(kKey);
  }
  p.end();
  g_remembered = cause != 0;
}

}  // namespace

lm_safestart::Start safe_start_boot(bool watch, bool has_loader) {
  Preferences p;
  if (p.begin(kNs, true)) {  // no namespace on a healthy lamp
    g_cause = p.getUChar(kKey, 0);
    p.end();
  }
  g_remembered = g_cause != 0;
  const Start s = g_safe.begin(g_kept, reset_kind(), g_remembered, watch, has_loader);
  if (g_safe.cause() != Cause::kNone) g_cause = (uint8_t)g_safe.cause();
  if (g_safe.failed() || s != Start::kNormal) {
    Log().printf("[safe] start=%s failed=%u cause=%u remembered=%d\n",
                 s == Start::kSafe ? "safe" : s == Start::kLoader ? "loader" : "normal",
                 (unsigned)g_safe.failed(), (unsigned)g_cause, (int)g_remembered);
  }
  if (s != Start::kSafe) return s;
  // SafeStart { reason = 1; failed_starts = 3; } then `off` (2) as things are left off.
  g_msg = static_cast<uint8_t *>(malloc(kMsgCap));
  if (g_msg) {
    const uint8_t head[] = {0x08, g_cause, 0x18, g_safe.failed()};
    memcpy(g_msg, head, sizeof head);
    g_msg_len = sizeof head;
  }
  return s;
}

bool safe_start_active(void) { return g_safe.safe(); }
extern "C" bool lm_safe_start_active(void) { return g_safe.safe(); }

void safe_start_left_off(const char *what) {
  Log().printf("[safe] left off: %s\n", what);
  const size_t n = strlen(what);
  if (!g_msg || g_msg_len + 2 + n > kMsgCap) return;
  g_msg[g_msg_len++] = 0x12;
  g_msg[g_msg_len++] = (uint8_t)n;
  memcpy(g_msg + g_msg_len, what, n);
  g_msg_len += n;
  if (g_published) lm_player_set_safe_start(g_msg, g_msg_len);
}

void safe_start_publish(void) {
  g_published = true;
  if (g_msg) lm_player_set_safe_start(g_msg, g_msg_len);
}

void safe_start_poll(bool way_out, bool rendering) {
  switch (g_safe.poll(g_kept, millis(), way_out, rendering)) {
    case Act::kNone:
      return;
    case Act::kRemember:
      if (!g_remembered) remember(g_cause ? g_cause : (uint8_t)Cause::kCrash);
      Log().printf("[safe] this start works: safe starts until a setting changes\n");
      return;
    case Act::kRestart:
      Log().printf("[safe] no way to reach this lamp since it started: restarting (failed %u)\n",
                   (unsigned)g_kept.fails);
      delay(100);  // let the log drain
#if CONFIG_IDF_TARGET_ESP32P4
      lm_quiesce_for_restart();
#endif
      if (netstack_prepare_restart) netstack_prepare_restart();
      esp_restart();
  }
}

#if CONFIG_IDF_TARGET_ESP32P4
void safe_start_no_memory(void) {
  if (g_safe.no_memory(g_kept)) {
    safe_start_request_restart();
  } else {
    Log().printf("[safe] a safe start had no memory for the link either: not restarting again\n");
  }
}
#endif

void safe_start_forget_count(void) { clear(g_kept); }

void safe_start_settings_changed(void) {
  if (g_remembered) remember(0);
  if (!g_safe.safe()) return;
  Log().printf("[safe] a setting changed: starting normally\n");
  safe_start_request_restart();
}

void safe_start_file_written(const char *path) {
  if ((g_remembered || g_safe.safe()) && holds_setting(path)) safe_start_settings_changed();
}
