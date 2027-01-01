#include "firmware/player_app/safe_start.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_attr.h>
#include <esp_system.h>
#include <stdlib.h>
#include <string.h>

#include "firmware/player_app/planned_restart.h"
#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"

namespace {

using namespace lm_safestart;

// RTC no-init, kept across an OTA-loader stay (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt).
__attribute__((section(".rtc_noinit.lm_kept.2_safe"))) Kept g_kept;

constexpr const char *kNs = "splanc_safe";
constexpr const char *kKey = "cause";  // the remembered flag: why (Cause)
// This crash streak has visited the update loader (safe_start_core.h begin, loader_tried).
// Written once per streak, removed by a stable start or a power cut: no writes while a lamp
// keeps looping, either way.
constexpr const char *kLoaderKey = "ldr";

// A note that can't be written (NVS full or damaged) reads back as "not visited": the lamp
// then keeps visiting the loader, never "stays in the app" on a note it doesn't have.
bool loader_note(bool on) {
  Preferences p;
  if (!p.begin(kNs, false)) return false;
  const bool ok = on ? p.putUChar(kLoaderKey, 1) == 1 : p.remove(kLoaderKey);
  p.end();
  return ok;
}

SafeStart g_safe;
volatile bool g_remembered = false;
bool g_loader_tried = false;  // the NVS note, as read at boot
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

lm_safestart::Start safe_start_boot(bool watch, bool has_loader, bool bare_ok) {
  Preferences p;
  if (p.begin(kNs, true)) {  // no namespace on a healthy lamp
    g_cause = p.getUChar(kKey, 0);
    p.end();
  }
  g_remembered = g_cause != 0;
  bool tried = false;
  if (p.begin(kNs, true)) {
    tried = p.getUChar(kLoaderKey, 0) != 0;
    p.end();
  }
  const Reset reset = reset_kind();
  if (tried && reset == Reset::kPower) {  // switched off and on: one loader visit again
    loader_note(false);
    tried = false;
  }
  g_loader_tried = tried;
  const Start s = g_safe.begin(g_kept, reset, g_remembered, watch, has_loader, tried, bare_ok);
  if (s == Start::kLoader && !tried && !loader_note(true))
    Log().printf("[safe] loader visit not noted (NVS): the next streak visits again\n");
  if (g_safe.cause() != Cause::kNone) g_cause = (uint8_t)g_safe.cause();
  if (g_safe.failed() || s != Start::kNormal || g_safe.trial()) {
    Log().printf("[safe] start=%s failed=%u cause=%u remembered=%d%s\n",
                 s == Start::kSafe     ? "safe"
                 : s == Start::kLoader ? "loader"
                 : s == Start::kBare   ? "bare"
                                       : "normal",
                 (unsigned)g_safe.failed(), (unsigned)g_cause, (int)g_remembered,
                 g_safe.trial() ? " (a trial from the bare start)" : "");
  }
  if (s == Start::kBare) {
    Log().printf("[safe] bare start (try %u): status and an update only, no settings read\n",
                 (unsigned)g_kept.tries);
  }
  if (s != Start::kSafe && s != Start::kBare) return s;
  // SafeStart { reason = 1; failed_starts = 3; waiting_for_update = 4 } then `off` (2) as
  // things are left off.
  g_msg = static_cast<uint8_t *>(malloc(kMsgCap));
  if (g_msg) {
    const uint8_t head[] = {0x08, g_cause, 0x18, g_safe.failed(), 0x20, 1};
    g_msg_len = s == Start::kBare ? sizeof head : 4;
    memcpy(g_msg, head, g_msg_len);
  }
  return s;
}

bool safe_start_active(void) { return g_safe.safe(); }
bool safe_start_bare(void) { return g_safe.bare(); }
extern "C" bool lm_safe_start_active(void) { return g_safe.safe(); }
extern "C" bool lm_safe_start_failing(void) {
  return g_remembered || g_loader_tried || !intact(g_kept) || failing(g_kept);
}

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

void safe_start_poll(bool way_out, bool rendering, bool bt_up, bool busy, bool active) {
  const Act act = g_safe.poll(g_kept, millis(), way_out, rendering, bt_up, busy, active);
  if (g_loader_tried && g_safe.stable()) {  // a good start: the next streak may visit the loader
    g_loader_tried = false;
    loader_note(false);
  }
  switch (act) {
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
      lm_planned_restart();
      return;
    case Act::kTrial:
      Log().printf("[safe] bare start: nothing going on for a while, a trial normal start (try %u)\n",
                   (unsigned)g_kept.tries);
      delay(100);
      lm_planned_restart();
      return;
  }
}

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
