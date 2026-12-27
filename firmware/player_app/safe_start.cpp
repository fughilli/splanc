#include "safe_start.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_system.h>
#include <string.h>

#include <atomic>

#include "firmware/player_app/safe_start_core.h"
#include "player_ffi.h"
#include "serial_log.h"

namespace {

using namespace lm_safestart;

__attribute__((section(".rtc_noinit.lm_kept.5_safe"))) Kept g_kept;
SafeStart g_safe;
Start g_start = Start::kNormal;
bool g_remembered = false;
std::atomic<bool> g_changed{false};
uint32_t g_restart_at = 0;
constexpr const char *kNs = "safe";
constexpr const char *kKey = "on";
constexpr uint32_t kReplyMs = 1500;  // the reply to the change goes out first

Reset last_reset() {
  switch (esp_reset_reason()) {
    case ESP_RST_PANIC:
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return Reset::kCrash;
    case ESP_RST_POWERON:
    case ESP_RST_BROWNOUT:
    case ESP_RST_UNKNOWN:
      return Reset::kPower;
    default:
      return Reset::kPlanned;
  }
}

void remember(bool on) {
  if (on == g_remembered) return;
  Preferences p;
  if (!p.begin(kNs, false)) return;
  if (on) p.putBool(kKey, true); else p.remove(kKey);
  p.end();
  g_remembered = on;
}

// Welcome.safe_start, encoded once (SafeStart: reason = 1, off = 2, failed_starts = 3).
void tell_the_app() {
  static uint8_t msg[96];
  static const char *const kOff[] = {"leds", "led_pins", "ethernet", "network_outputs", "tracker", "driver", "effect"};
  size_t n = 0;
  msg[n++] = 1 << 3;
  msg[n++] = g_safe.cause() == Cause::kCrash ? 2 : 1;
  for (const char *off : kOff) {
    const size_t len = strlen(off);
    msg[n++] = 2 << 3 | 2;
    msg[n++] = (uint8_t)len;
    memcpy(msg + n, off, len);
    n += len;
  }
  if (g_safe.failed()) {
    msg[n++] = 3 << 3;
    msg[n++] = g_safe.failed() & 0x7F;
  }
  lm_player_set_safe_start(msg, n);
}

}  // namespace

void safe_start_boot(bool watch) {
  Preferences p;
  if (p.begin(kNs, true)) {
    g_remembered = p.getBool(kKey, false);
    p.end();
  }
  g_start = g_safe.begin(g_kept, last_reset(), g_remembered, watch, /*has_loader=*/false);
  if (g_start != Start::kSafe) {
    if (g_safe.failed()) Log().printf("[safe] %u failed starts in a row\n", (unsigned)g_safe.failed());
    return;
  }
  Log().printf("[safe] SAFE START (%s): the saved LEDs, pins, Ethernet, modules, driver and effect stay unused; "
               "saving one of them tries them again\n",
               g_remembered ? "as last time, nothing changed" : g_safe.cause() == Cause::kCrash ? "it kept crashing" : "no link to the radio");
}

bool safe_start_active(void) { return g_start == Start::kSafe; }

void safe_start_poll(bool way_out, bool rendering) {
  static bool told = false;
  if (!told && safe_start_active()) {
    told = true;
    tell_the_app();
  }
  const uint32_t now = millis();
  if (g_changed.exchange(false)) {
    remember(false);
    if (safe_start_active() && !g_restart_at) {
      Log().printf("[safe] a setting changed: restarting with the saved settings\n");
      g_restart_at = (now + kReplyMs) | 1;
    }
  }
  if (g_restart_at && (int32_t)(now - g_restart_at) >= 0) esp_restart();
  switch (g_safe.poll(g_kept, now, way_out, rendering)) {
    case Act::kRemember:
      remember(true);
      break;
    case Act::kRestart:
      Log().printf("[safe] no link to the radio: restarting\n");
      delay(200);  // the log drains
      esp_restart();
    case Act::kNone:
      break;
  }
}

void safe_start_settings_changed(void) {
  if (g_remembered || safe_start_active()) g_changed = true;
}
