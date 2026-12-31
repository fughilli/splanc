// See ota_app.h and docs/design/ota.md. The decisions (health verdict, crash-loop
// count, offer checks, wire encoding) are the host-tested Rust core (firmware/ota,
// reached through ota_ffi.h); this file is the ESP-IDF glue around them.
#include "firmware/player_app/ota_app.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_app_desc.h>
#include <esp_attr.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_system.h>
#include <hal/rwdt_ll.h>
#include <mbedtls/sha256.h>
#include <soc/rtc.h>
#include <string.h>

#include "firmware/player_app/build_info.h"
#include "firmware/blehost/ble_frame.h"
#include "firmware/loader/loader_marker.h"
#include "firmware/ota/ota_ffi.h"
#include "firmware/player_app/ota_ldr_write.h"
#include "firmware/player_app/serial_log.h"
#include "firmware/player_app/trial.h"

// main.cpp (weak: some bench images link this without the player).
extern "C" void lm_planned_restart_prepare(void) __attribute__((weak));
// netstack_transport.cpp (weak, as above): a mesh member tells its gateway it is leaving.
void netstack_mesh_leaving(void) __attribute__((weak));
// safe_start.cpp (weak, as above).
extern "C" bool lm_safe_start_active(void) __attribute__((weak));
// main.cpp (weak, as above): the message being answered came over Bluetooth.
extern "C" bool lm_reply_over_ble(void) __attribute__((weak));
// main.cpp (weak, as above): what the lamp is doing now, for the timing of a proving visit
// to a written loader (dark, in use, a mesh member).
extern "C" void lm_lamp_situation(bool *dark, bool *in_use, bool *mesh_member) __attribute__((weak));
extern "C" bool lm_safe_start_failing(void) __attribute__((weak));

static void planned_restart_prep() {
  if (lm_planned_restart_prepare) lm_planned_restart_prepare();
}

// Arduino's initArduino() marks a pending app valid at boot unless this says the app
// will decide later. It will: ota_app_poll, once healthy.
extern "C" bool verifyRollbackLater() { return true; }

namespace {

constexpr const char *kOtaNs = "splanc_ota";

// kOldRule: pending verify, the bootloader and boot.rs health decide (no loader to hand over
// to, or marking valid failed). kTrial: the app's own trial (trial.h). kTrialStay: the same,
// after selecting the loader failed: stays in the app and doesn't try again this start.
enum : uint8_t { kNotPending = 0, kOldRule = 1, kTrial = 2, kTrialStay = 3 };
uint8_t g_pending = kNotPending;
uint32_t g_later = 0;             // up this long, this start may still write "ok" (trial.h later_after); 0: no
bool g_network_required = false; // the loader was online when it booted us
const esp_partition_t *g_loader = nullptr;
const esp_partition_t *g_slot = nullptr;
uint32_t g_handoff_at = 0;       // restart into the loader then (0 = none)
bool g_plain = false;            // ... or a plain restart, the loader not involved
bool g_older_offer = false;      // ... with an older package, over an image that isn't proven
uint32_t g_app_version = 0;      // manifest version of this image (0 unknown)
bool g_version_checked = false;
char g_last[24] = "";
uint32_t g_loader_version = 0;
uint32_t g_key_epoch = 0, g_revoked = 0, g_floor = 0;  // the loader's key state (NVS)

// The RTC (LP) watchdog: independent of the CPU and every task, so a pending app that
// hangs anywhere still resets — and a reset while pending verify rolls back. The
// inline LL calls, as the swarm loader found the wdt_hal_* path never armed it.
void arm_health_deadline(uint32_t ms) {
  rwdt_dev_t *hw = RWDT_DEV_GET();  // LP_WDT on the C6, RTCCNTL on the C3
  uint32_t ticks = (uint32_t)((uint64_t)ms * rtc_clk_slow_freq_get_hz() / 1000);
  rwdt_ll_write_protect_disable(hw);
  rwdt_ll_disable(hw);
  rwdt_ll_set_flashboot_en(hw, false);
  rwdt_ll_set_sys_reset_length(hw, WDT_RESET_SIG_LENGTH_3_2us);
  rwdt_ll_set_cpu_reset_length(hw, WDT_RESET_SIG_LENGTH_3_2us);
  rwdt_ll_config_stage(hw, WDT_STAGE0, ticks, WDT_STAGE_ACTION_RESET_RTC);
  rwdt_ll_disable_stage(hw, WDT_STAGE1);
  rwdt_ll_disable_stage(hw, WDT_STAGE2);
  rwdt_ll_disable_stage(hw, WDT_STAGE3);
  rwdt_ll_feed(hw);
  rwdt_ll_enable(hw);
  rwdt_ll_write_protect_enable(hw);
}

void disarm_health_deadline() {
  rwdt_dev_t *hw = RWDT_DEV_GET();  // LP_WDT on the C6, RTCCNTL on the C3
  rwdt_ll_write_protect_disable(hw);
  rwdt_ll_disable(hw);
  rwdt_ll_write_protect_enable(hw);
}

bool ota_layout() { return g_loader != nullptr && g_slot != nullptr; }
// This image's starts fail: then it doesn't refuse the version before it, proven or not.
bool starts_fail() { return lm_safe_start_failing && lm_safe_start_failing(); }

// What the loader on this lamp can do; false: one from before the marker.
bool loader_marker(lm_loader::Marker *m) {
  uint8_t raw[sizeof *m];
  return g_loader != nullptr &&
         esp_partition_read(g_loader, lm_loader::kMarkerOffset, raw, sizeof raw) == ESP_OK &&
         lm_loader::read_marker(raw, sizeof raw, m);
}

// Leave a note for the loader and make the next boot the loader (selecting the
// factory app erases otadata).
void schedule_handoff(uint8_t handoff) {
  Preferences p;
  if (p.begin(kOtaNs, false)) {
    p.putUChar("handoff", handoff);
    p.end();
  }
  g_plain = false;
  g_handoff_at = millis() + 400;  // after the reply is on the wire
  if (g_handoff_at == 0) g_handoff_at = 1;
  // In a mesh: the gateway stops waiting for this fixture now, not one timeout per
  // operation for as long as the update takes (ctrldrop C11). Out with the next tick.
  if (netstack_mesh_leaving) netstack_mesh_leaving();
}

// A plain restart in 400 ms (no note: the next start is the app's, as after a power cut).
void schedule_handoff_plain() {
  g_handoff_at = millis() + 400;
  if (g_handoff_at == 0) g_handoff_at = 1;
  g_plain = true;
  if (netstack_mesh_leaving) netstack_mesh_leaving();
}

// This image's manifest version: what the loader recorded at install, if the slot
// still holds that image (a USB flash since then makes it unknown). Checked once,
// lazily: hashing the slot takes a few hundred ms.
uint32_t app_version() {
  if (g_version_checked) return g_app_version;
  g_version_checked = true;
  Preferences p;
  uint8_t want[32];
  uint32_t v = 0, size = 0;
  if (p.begin(kOtaNs, true)) {
    v = p.getUInt("app_ver", 0);
    size = p.getUInt("app_size", 0);
    if (p.getBytes("app_sha", want, sizeof want) != sizeof want) v = 0;
    p.end();
  }
  if (v == 0 || g_slot == nullptr || size == 0 || size > g_slot->size) return g_app_version = 0;
  // A one-shot read buffer: 2 KB of heap for the few hundred ms of hashing (was a
  // static, i.e. 2 KB of .bss for the whole process — boot heap that sizes
  // max_leds), or a small stack chunk if the heap can't spare it.
  constexpr uint32_t kChunk = 2048;
  uint8_t small[256];
  uint8_t *heap = static_cast<uint8_t *>(malloc(kChunk));
  uint8_t *buf = heap ? heap : small;
  const uint32_t cap = heap ? kChunk : sizeof small;
  mbedtls_sha256_context h;
  mbedtls_sha256_init(&h);
  bool ok = mbedtls_sha256_starts(&h, 0) == 0;
  for (uint32_t off = 0; ok && off < size; off += cap) {
    uint32_t n = size - off < cap ? size - off : cap;
    ok = esp_partition_read(g_slot, off, buf, n) == ESP_OK && mbedtls_sha256_update(&h, buf, n) == 0;
  }
  free(heap);
  uint8_t got[32];
  ok = ok && mbedtls_sha256_finish(&h, got) == 0;
  mbedtls_sha256_free(&h);
  g_app_version = ok && memcmp(got, want, 32) == 0 ? v : 0;
  Log().printf("[ota] slot holds manifest v%lu? %s (%lu B re-hashed)\n", (unsigned long)v,
               g_app_version ? "yes" : "no: USB-flashed or changed", (unsigned long)size);
  return g_app_version;
}

int status_reply(uint8_t state, const char *error, uint8_t *out, size_t cap) {
  OtaStatusC s;
  memset(&s, 0, sizeof s);
  s.mode = OTA_MODE_APP;
  s.state = state;
  s.error = error;
  s.app_version = ota_layout() ? app_version() : 0;
  s.app_fw_version = LM_VERSION;
  s.loader_reason = "";
  s.last_result = g_last;
  s.loader_version = g_loader_version;
  s.max_chunk = lm_dispatch_over_ble() ? BLE_OTA_MAX_CHUNK : OTA_MAX_CHUNK;  // ble_frame.h
  s.slot_size = g_slot ? g_slot->size : 0;
  s.key_epoch = g_key_epoch;
  s.revoked_keys = g_revoked;
  s.security_floor = g_floor;
  return (int)ota_encode_status(&s, out, cap);
}

int ldrw_reply(const lm_ldrw::Answer &a, uint8_t *out, size_t cap) {
  OtaStatusC s;
  memset(&s, 0, sizeof s);
  s.mode = OTA_MODE_APP;
  s.state = a.state;
  s.error = a.error;
  s.version = a.version;
  s.size = a.size;
  s.offset = a.offset;
  s.app_version = ota_layout() ? app_version() : 0;
  s.app_fw_version = LM_VERSION;
  s.loader_reason = "loader_write";
  s.last_result = g_last;
  s.loader_version = g_loader_version;
  s.max_chunk = OTA_MAX_CHUNK;
  s.slot_size = g_loader ? g_loader->size : 0;
  s.key_epoch = g_key_epoch;
  s.revoked_keys = g_revoked;
  s.security_floor = g_floor;
  return (int)ota_encode_status(&s, out, cap);
}

uint64_t self_note(bool proven) {
  return lm_trial::note_of(esp_app_get_description()->app_elf_sha256, proven);
}

// A start with a loader behind it: the trial's three early writes (trial.h). The order
// matters: a cut between any two leaves the loader's retry no more spent than before.
// Returns whether this start is on trial.
bool trial_begin(bool pending) {
  lm_trial::Boot b{};
  b.pending = pending;
  b.wifi_stored = ota_app_loader_reachable();
  b.self = self_note(false);
  Preferences p;
  if (p.begin(kOtaNs, true)) {
    b.retry = p.getUChar("retry", 0);
    b.installed = p.getUInt("pending", 0) != 0;
    b.note_read = p.isKey("trial");
    b.note = b.note_read ? p.getULong64("trial", 0) : 0;
    p.end();
  }
  const lm_trial::Plan plan = lm_trial::at_boot(b);
  bool wrote = true;
  if (plan.clear_retry || plan.write_note || plan.confirm) {
    wrote = p.begin(kOtaNs, false);
    if (wrote) {
      if (plan.clear_retry) wrote = p.putUChar("retry", 0) == 1;
      if (plan.write_note) wrote = p.putULong64("trial", plan.note) == 8 && wrote;
      if (plan.confirm) {  // no Wi-Fi stored: confirmed at once, the clients' "ok"
        wrote = p.putString("last", "ok") > 0 && wrote;
        wrote = p.putUInt("pending", 0) == 4 && wrote;
        strcpy(g_last, "ok");
      }
      p.end();
    }
  }
  if (plan.mark_valid) {
    const esp_err_t e = esp_ota_mark_app_valid_cancel_rollback();
    Log().printf("[ota] trial: start from the loader marked valid at %lu ms (err=%d) retry=%u\n",
                 (unsigned long)millis(), (int)e, (unsigned)b.retry);
  }
  if (!wrote) Log().printf("[ota] trial: the settings store refused a write\n");
  return plan.on_trial;
}

void trial_poll(uint32_t now, bool render_alive, bool reachable) {
  lm_trial::Health h = {now, render_alive, reachable,
                        lm_safe_start_active && lm_safe_start_active(), true};
  lm_trial::Verdict v = lm_trial::poll(h);
  if (v == lm_trial::Verdict::kToLoader) {
    if (g_pending == kTrialStay) return;
    h.wifi_stored = ota_app_loader_reachable();
    v = lm_trial::poll(h);
  }
  if (v == lm_trial::Verdict::kWait) return;
  if (v == lm_trial::Verdict::kToLoader) {
    Log().printf("[ota] trial: not reachable by the deadline\n");
    planned_restart_prep();
    ota_app_to_loader();     // returns only if the loader can't be selected
    g_pending = kTrialStay;  // keeps running, as safe start does without a way out
    disarm_health_deadline();
    return;
  }
  g_pending = kNotPending;
  disarm_health_deadline();
  const bool ok = v == lm_trial::Verdict::kProven;
  const char *last = ok ? "ok" : "unconfirmed";
  Preferences p;
  if (p.begin(kOtaNs, false)) {
    lm_trial::write_result(p, last, self_note(true));  // cut or refused: healed at a later start
    p.end();
  }
  strcpy(g_last, last);
  Log().printf("[ota] trial: %s after %lu ms (unmet: %s)\n", last, (unsigned long)now,
               ok ? "-" : lm_trial::unmet(h));
}

void later_poll(uint32_t now, bool render_alive, bool reachable) {
  const lm_trial::Later v = lm_trial::poll_later(
      {now, render_alive, reachable, lm_safe_start_active && lm_safe_start_active(), true}, g_later,
      starts_fail());
  if (v == lm_trial::Later::kWait) return;
  g_later = 0;
  if (v != lm_trial::Later::kPassed) return;
  Preferences p;
  bool wrote = false;
  if (p.begin(kOtaNs, false)) {
    wrote = lm_trial::write_result(p, "ok", self_note(true));
    p.end();
  }
  if (!wrote) return;  // the settings store is full: the next start tries again
  strcpy(g_last, "ok");
  Log().printf("[ota] trial: ok at a later start, after %lu ms\n", (unsigned long)now);
}

}  // namespace

int ota_app_stand_in_status(uint8_t *out, size_t cap) {
  // Not this C6's own update history (g_last, its app version, its slot): a client
  // watching a P4 update took the C6's stale "rolled_back" for the P4's verdict.
  OtaStatusC s;
  memset(&s, 0, sizeof s);
  s.mode = OTA_MODE_APP;
  s.state = OTA_STATE_IDLE;
  s.error = "player_unavailable";
  s.app_fw_version = LM_VERSION;
  s.loader_reason = "";
  s.last_result = "";
  s.max_chunk = lm_dispatch_over_ble() ? BLE_OTA_MAX_CHUNK : OTA_MAX_CHUNK;  // ble_frame.h
  return (int)ota_encode_status(&s, out, cap);
}

void ota_app_boot() {
  g_loader = esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_FACTORY, nullptr);
  // The P4 board's C6 front end: its factory slot is the SDIO flasher (c6-sdio-dfu.md), no
  // network OTA loader. The P4 does that C6's updates; this image keeps the legacy hooks.
  if (g_loader != nullptr && strcmp(g_loader->label, "flasher") == 0) g_loader = nullptr;
  const esp_partition_t *running = esp_ota_get_running_partition();
  g_slot = running && running->subtype == ESP_PARTITION_SUBTYPE_APP_OTA_0 ? running : nullptr;

  uint32_t loader_failed = 0;
  Preferences p;
  if (p.begin(kOtaNs, true)) {
    p.getString("last", g_last, sizeof g_last);
    g_loader_version = p.getUInt("ldr_ver", 0);
    g_network_required = p.getUChar("net", 0) != 0;
    g_key_epoch = p.getUInt("kepoch", 0);
    g_revoked = p.getUInt("krevoked", 0);
    g_floor = p.getUChar("sfloor", 0);
    loader_failed = p.getUInt("ldr_fail", 0);
    p.end();
  }

  esp_ota_img_states_t st;
  g_pending = running && esp_ota_get_state_partition(running, &st) == ESP_OK &&
                      st == ESP_OTA_IMG_PENDING_VERIFY
                  ? kOldRule
                  : kNotPending;
  if (ota_layout()) {
    const bool on_trial = trial_begin(g_pending != kNotPending);
    const bool still = g_pending != kNotPending &&
                       esp_ota_get_state_partition(running, &st) == ESP_OK &&
                       st == ESP_OTA_IMG_PENDING_VERIFY;
    g_pending = still ? kOldRule : on_trial ? kTrial : kNotPending;
  }
  if (g_pending) arm_health_deadline(OTA_WATCHDOG_MS);
  if (ota_layout() && !g_pending && p.begin(kOtaNs, true)) {
    g_later = lm_trial::later_after(g_last, p.getUInt("pending", 0) != 0);
    p.end();
  }

  if (ota_layout()) lm_ldrw::boot(g_loader, g_slot);
  Log().printf("[ota] layout=%s slot=%s pending=%d net_required=%d last=%s\n",
               ota_layout() ? "loader+app" : "legacy", g_slot ? g_slot->label : "-", g_pending,
               g_network_required, g_last);
  // Its own line about this is lost over USB: a watchdog reset takes the port away.
  if (loader_failed)
    Log().printf("[ota] loader v%lu failed 3 starts in a row and selected the app\n",
                 (unsigned long)loader_failed);
}

// An install that is still pending verify is the bootloader's to roll back if it crashes.
// And one the app may hand over to: the loader the lamp came with, or a written one that has
// started here and reported back (#1989): never one half-written or not yet proven.
bool ota_app_has_loader() { return ota_layout() && g_pending != kOldRule && lm_ldrw::loader_ok(); }

bool ota_app_loader_reachable() {
  lm_loader::Marker m;
  if (loader_marker(&m)) {
    // It noted itself that it can't start: no way in there, whatever it could do.
    Preferences o;
    if (o.begin(kOtaNs, true)) {
      const uint32_t failed = o.getUInt("ldr_fail", 0);
      o.end();
      if (failed != 0 && failed == m.version) return false;
    }
    if (m.features & lm_loader::kFeatureBle) return true;
  }
  // The loader joins with what the app stored (NVS "ledmapper" ssid/pass, loader_main.cpp).
  Preferences p;
  if (!p.begin("ledmapper", true)) return false;
  const bool has = p.isKey("ssid") && p.getString("ssid", "").length() > 0;
  p.end();
  return has;
}

// It keeps dying soon after boot, with safe settings too, and rollback covers only a fresh
// install: hand the fixture to the loader (recovery, reason crash_loop) instead of looping.
void ota_app_to_loader() {
  Log().printf("[ota] crash loop: handing over to the loader\n");
  // The note only after the loader was selected: a failed selection must not leave a note
  // for a later loader to act on. A cut between the two: no note, the app again.
  const esp_err_t sel = esp_ota_set_boot_partition(g_loader);
  if (sel != ESP_OK) {
    Log().printf("[ota] crash loop: selecting the loader failed (%d): staying\n", (int)sel);
    return;
  }
  Preferences w;
  if (w.begin(kOtaNs, false)) {
    // "update", not crash_loop: every loader since the first (firmware 1.12.0) returns to the
    // app by itself after 5 minutes without an update session (boot.rs idle_timeout_ms), and
    // at any reset (the note is one-shot). A crash loop then never ends in a lamp that can't
    // be reached: Wi-Fi in the loader for 5 minutes, Bluetooth in the app between loops.
    // A loader that returns from every reason (loader_marker.h) gets the real one: then it
    // also takes new Wi-Fi details, which this app can't any more.
    lm_loader::Marker m;
    const bool returns = loader_marker(&m) && (m.features & lm_loader::kFeatureReturns);
    w.putUChar("handoff", returns ? OTA_HANDOFF_CRASH_LOOP : OTA_HANDOFF_UPDATE);
    lm_trial::note_hand_over(w, g_pending >= kTrial);
    w.end();
  }
  // setup() calls this before it opens the console: without a drain the line above would die
  // with this start. Last, so that a crash in here still ends in the loader.
  if (!log_drain_running()) {
    Serial.begin(115200);
    Serial.setTxTimeoutMs(100);
    log_drain_start();
  }
  delay(100);
  esp_restart();  // in setup(): nothing runs yet that would have to stop
}

void ota_app_restore_version() {
  if (!ota_layout()) return;
  Preferences p;
  if (!p.begin(kOtaNs, false)) return;
  if (lm_trial::restore_version(p))
    Log().printf("[ota] stored version was cleared: v%lu again\n",
                 (unsigned long)p.getUInt("app_ver", 0));
  p.end();
}

bool ota_app_pending() { return g_pending != kNotPending; }
uint32_t ota_app_progress() { return 0; }  // the loader receives it, not the app

uint32_t ota_app_forget_wifi_wait_ms() {
  constexpr uint32_t kBleFinishMs = 12u * 60u * 1000u;  // a 4 MB loader over Bluetooth
  return lm_ldrw::forget_waits() ? kBleFinishMs : 0;
}

bool ota_app_proven() {
  return ota_layout() && !ota_app_pending() && strcmp(g_last, "ok") == 0;
}

void ota_app_poll(bool render_alive, bool tls_ready, bool leased, bool reachable) {
  uint32_t now = millis();
  if (g_handoff_at != 0 && (int32_t)(now - g_handoff_at) >= 0) {
    g_handoff_at = 0;
    const bool plain = g_plain;
    g_plain = false;
    if (plain && lm_ldrw::active()) {
      // A loader write began in the meantime: it goes on, the restart is dropped.
      Log().printf("[ota] restart dropped: a loader write began\n");
      return;
    }
    Log().printf(plain ? "[ota] restarting (asked for)\n" : "[ota] restarting into the loader\n");
    delay(50);
    planned_restart_prep();
    // As late as possible, and not if the image has just proved itself. If it isn't cleared, the
    // loader refuses the package.
    if (!plain && g_older_offer && !lm_trial::version_is_floor(g_pending >= kTrial, g_last, starts_fail())) {
      Preferences p;
      if (p.begin(kOtaNs, false)) {
        lm_trial::note_older_offer(p);
        p.end();
      }
    }
    if (!plain && g_loader) esp_ota_set_boot_partition(g_loader);
    esp_restart();
  }
  if (g_later) later_poll(now, render_alive, reachable);
  lm_ldrw::Situation sit = {false, true, false};  // unknown: in use
  if (lm_lamp_situation) lm_lamp_situation(&sit.dark, &sit.in_use, &sit.mesh_member);
  if (ota_layout() && g_handoff_at == 0 && lm_ldrw::poll(now, ota_app_proven() && now > 20000, sit)) {
    schedule_handoff(OTA_HANDOFF_PROBE);  // back in seconds; the restart prep runs at the handoff
  }
  if (!g_pending) return;
  if (g_pending >= kTrial) return trial_poll(now, render_alive, reachable);
  OtaHealthC h = {now, render_alive, tls_ready, g_network_required, leased};
  const char *why = nullptr;
  uint8_t v = ota_health(&h, &why);
  if (v == 1) {
    g_pending = kNotPending;
    esp_ota_mark_app_valid_cancel_rollback();
    disarm_health_deadline();
    Preferences p;
    if (p.begin(kOtaNs, false)) {
      p.putUInt("pending", 0);
      p.putUChar("retry", 0);
      p.putUChar("net", 0);
      p.putString("last", "ok");
      p.end();
    }
    strcpy(g_last, "ok");
    Log().printf("[ota] healthy after %lu ms: marked valid\n", (unsigned long)now);
  } else if (v == 2) {
    Log().printf("[ota] not healthy by the deadline (%s): rolling back to the loader\n",
                 why ? why : "?");
    delay(100);
    planned_restart_prep();
    esp_ota_mark_app_invalid_rollback_and_reboot();  // -> factory (the loader)
  }
}

int ota_app_dispatch(const uint8_t *msg, size_t len, uint8_t *out, size_t cap) {
  OtaClientMsg m;
  if (ota_parse_client(msg, len, &m) != 0) return 0;  // let the player answer it
  switch (m.arm) {
    case OTA_ARM_GET_STATUS:
      return status_reply(OTA_STATE_IDLE, ota_layout() ? lm_ldrw::stay_visit_why() : "legacy_layout", out, cap);
    case OTA_ARM_BEGIN: {
      if (!ota_layout()) return status_reply(OTA_STATE_FAILED, "legacy_layout", out, cap);
      if (lm_ldrw::is_loader(msg + m.manifest_off, m.manifest_len)) {
        // A new loader: this app writes it (#1989), the loader can't replace itself.
        const bool ble = lm_reply_over_ble && lm_reply_over_ble();
        return ldrw_reply(lm_ldrw::begin(msg + m.manifest_off, m.manifest_len, ota_app_proven(), ble),
                          out, cap);
      }
      // Shape, size and version order only: the LOADER is the authority on the signature
      // (it holds the trusted key), so a bad signature costs one round trip through it.
      const char *err = ota_check_offer(msg + m.manifest_off, m.manifest_len, true, g_slot->size,
                                        app_version(), m.allow_downgrade);
      g_older_offer = false;
      if (err != nullptr && strcmp(err, "downgrade") == 0 &&
          !lm_trial::version_is_floor(g_pending >= kTrial, g_last, starts_fail())) {
        err = ota_check_offer(msg + m.manifest_off, m.manifest_len, true, g_slot->size, 0,
                              m.allow_downgrade);
        g_older_offer = err == nullptr;
        Log().printf("[ota] an older package over an image that isn't proven: %s\n", err ? err : "ok");
      }
      // Below the oldest version this image goes back to: binding once it has proved itself.
      if (err == nullptr) {
        const bool settled = lm_trial::settled(ota_app_pending(), g_last, starts_fail());
        err = ota_check_floor(msg + m.manifest_off, m.manifest_len, OTA_OWN_FLOOR(settled));
        if (err != nullptr) g_older_offer = false;
      }
      if (err != nullptr) return status_reply(OTA_STATE_FAILED, err, out, cap);
      // The whole check of the loader in place, right before any hand-over (a cable install
      // since the last start is noticed here): changed or torn, no hand-over, the app keeps
      // running. After the offer check, so a package refused anyway costs nothing.
      if (const char *why = lm_ldrw::handover_check()) {
        g_older_offer = false;
        return status_reply(OTA_STATE_FAILED, why, out, cap);
      }
      // The update runs in the loader in place: a written one not yet started here is proven
      // first, by a short visit within this update; with none in place, one is written first.
      switch (lm_ldrw::update_way()) {
        case OTA_LDRW_WAY_PROVE_FIRST:
          g_older_offer = false;  // the visit installs nothing: the offer comes again after it
          schedule_handoff(OTA_HANDOFF_PROBE);
          return status_reply(OTA_STATE_REBOOTING, "proving_loader", out, cap);
        case OTA_LDRW_WAY_WRITE_LOADER:
          return status_reply(OTA_STATE_FAILED, "loader_unproven", out, cap);
        default:
          break;
      }
      Log().printf("[ota] update offered: handing over to the loader\n");
      schedule_handoff(OTA_HANDOFF_UPDATE);
      return status_reply(OTA_STATE_REBOOTING, nullptr, out, cap);
    }
    case OTA_ARM_CHUNK:
      if (lm_ldrw::active()) {
        if (m.inflated_len != 0) {  // records are checked as sent: no deflate here
          lm_ldrw::Answer a = lm_ldrw::abort();
          a.state = OTA_STATE_FAILED;
          a.error = "no_compression";
          return ldrw_reply(a, out, cap);
        }
        return ldrw_reply(lm_ldrw::chunk(m.offset, msg + m.data_off, m.data_len), out, cap);
      }
      return status_reply(OTA_STATE_FAILED, "not_in_loader", out, cap);
    case OTA_ARM_FINISH:
      if (lm_ldrw::active()) return ldrw_reply(lm_ldrw::status(), out, cap);
      return status_reply(OTA_STATE_FAILED, "not_in_loader", out, cap);
    case OTA_ARM_ABORT:
      if (lm_ldrw::active()) return ldrw_reply(lm_ldrw::abort(), out, cap);
      return status_reply(OTA_STATE_FAILED, "not_in_loader", out, cap);
    case OTA_ARM_REBOOT:
      if (m.target == 1) {
        if (!ota_layout()) return status_reply(OTA_STATE_FAILED, "legacy_layout", out, cap);
        switch (lm_ldrw::recovery_way()) {
          case OTA_LDRW_RECOVERY_PROVE_AND_STAY:
            // The user asked for the dark time: the visit proves the written loader and the
            // lamp stays in it; if it doesn't prove itself it comes back and says why.
            schedule_handoff(OTA_HANDOFF_STAY);
            return status_reply(OTA_STATE_REBOOTING, "proving_loader", out, cap);
          case OTA_LDRW_RECOVERY_REFUSE:
            return status_reply(OTA_STATE_FAILED, "loader_unproven", out, cap);
          default:
            break;
        }
        schedule_handoff(OTA_HANDOFF_STAY);
        return status_reply(OTA_STATE_REBOOTING, nullptr, out, cap);
      }
      // A restart into the loader still to come is called off, as always.
      if (g_handoff_at != 0 && !g_plain) {
        g_handoff_at = 0;
        lm_ldrw::cancel_stay();
        return status_reply(OTA_STATE_IDLE, nullptr, out, cap);
      }
      lm_ldrw::cancel_stay();
      if (g_handoff_at != 0) return status_reply(OTA_STATE_REBOOTING, nullptr, out, cap);
      // Otherwise a plain restart (the clean starts a loader write needs, without a power cut).
      if (const char *why = lm_trial::plain_restart_refusal(
              ota_app_proven(), lm_ldrw::counted(), lm_ldrw::active(),
              lm_safe_start_active && lm_safe_start_active()))
        return status_reply(OTA_STATE_IDLE, why, out, cap);
      Log().printf("[ota] restart asked for: in 400 ms\n");
      {
        // The reply first (its first build of a start hashes the slot, ~0.4 s), then the 400 ms.
        const int n = status_reply(OTA_STATE_REBOOTING, nullptr, out, cap);
        schedule_handoff_plain();
        return n;
      }
    default:
      return 0;
  }
}
