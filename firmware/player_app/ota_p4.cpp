// Firmware update for the ESP32-P4 player (docs/design/p4-c6-split.md §5.1): the P4 takes
// its own image, in the app, while it keeps rendering. There is no loader: the C6 front end
// stays reachable whatever the P4 runs, which is the job the loader does on a C6.
//
// One package updates BOTH chips. The P4 image carries the C6 front end's images
// (//firmware/p4/c6flash), and at boot the P4 reflashes the C6 whenever the C6 runs
// anything else (link_transport.cpp). So:
//   ota_begin (signed manifest, board 16) -> ota_chunk... into the slot not running ->
//   ota_finish (read-back SHA-256 + image check) -> select it, restart -> the new P4
//   boots pending verify, flashes its C6 images onto the C6 -> healthy (renders, and the
//   link is up to a C6 running the image this P4 carries) -> marked valid.
// A new P4 that crashes, hangs (RTC watchdog) or isn't healthy by the deadline is rolled
// back by the IDF bootloader; the old P4 then finds the new C6 image and puts its own back.
//
// The C6 forwards the OTA arms here (relay_main.cpp, the front end). The decisions (offer
// checks, session bookkeeping, key epochs, the health verdict, the wire) are the
// host-tested Rust core (firmware/ota) the C6 loader uses; this file is the glue.
#include <esp_attr.h>
#include "miniz.h"  // the ROM's tinfl (esp_rom)
#include <Arduino.h>
#include <Preferences.h>
#include <esp_flash.h>
#include <esp_image_format.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_timer.h>
#include <esp_system.h>
#include <hal/rwdt_ll.h>
#include <mbedtls/ecdsa.h>
#include <mbedtls/sha256.h>
#include <soc/rtc.h>
#include <stdarg.h>
#include <string.h>

#include "firmware/loader/ota_kat.h"
#include "carried_bundle.h"
#include "firmware/player_app/safe_start.h"
#include "firmware/p4/frontend_area/frontend_area.h"
#include "firmware/blehost/ble_frame.h"
#include "firmware/ota/ota_ffi.h"
#include "firmware/ota/ota_key.h"
#include "firmware/player_app/build_info.h"
#include "firmware/player_app/ota_app.h"
#include "firmware/player_app/serial_log.h"
#include "netstack_transport.h"

#include "firmware/player_app/planned_restart.h"
#include "firmware/player_app/safe_start.h"
#include "p4_health.h"
#if defined(LM_FLASH_SUSPEND)
#include "firmware/player_app/flash_suspend/lm_flash_suspend.h"
#endif

// link_transport.cpp: the link to the C6 front end (p4_health.h), and its image vs the one
// this P4 carries (the first 4 bytes of each ELF SHA-256).
p4h::LinkView link_c6_view();
bool link_c6_layout_old();
void link_c6_images(uint8_t running[4], uint8_t carried[4]);
void link_c6_try_again();

// Arduino's initArduino() marks a pending app valid at boot unless this says the app
// will decide later. It will: ota_app_poll, once healthy.
extern "C" bool verifyRollbackLater() { return true; }

namespace {

// The same namespace as the C6 (docs/design/ota.md "State"), with the P4's own keys.
// The health deadline and the RTC watchdog are the C6's (OTA_HEALTH_DEADLINE_MS,
// OTA_WATCHDOG_MS): the first boot of a new pair reflashes the C6 before the link comes
// up, well inside both.
constexpr const char *kOtaNs = "splanc_ota";

Preferences g_ota;
bool g_nvs = false;
const esp_partition_t *g_running = nullptr;
const esp_partition_t *g_next = nullptr;  // the slot an update goes to (never the running one)
bool g_pending = false;                   // this boot is a fresh install, pending verify
uint32_t g_restart_at = 0;                // a reply is in flight; restart then (0 = none)
uint32_t g_app_version = 0;               // manifest version of the running image (0 unknown)
uint32_t g_progress = 0;  // ota_app_progress(): times an update reached a new, higher offset
// The furthest offset of the update in progress (by version and size): a begin, an abort or a
// chunk sent again is no progress, so they can't keep holding off a bare start's trial.
uint32_t g_reach_version = 0, g_reach_size = 0, g_reach = 0;

void note_progress() {
  if (ota_session_version() != g_reach_version || ota_session_size() != g_reach_size) {
    g_reach_version = ota_session_version();
    g_reach_size = ota_session_size();
    g_reach = 0;
  }
  if (ota_session_offset() > g_reach) {
    g_reach = ota_session_offset();
    g_progress++;
  }
}
bool g_version_checked = false;
char g_last[24] = "";
// Why the last install rolled back (p4_health.h codes: render, c6_link, c6_quiet, panic,
// task_wdt, int_wdt, watchdog, brownout, reset), reported in ota_status.loader_reason
// while last_result is "rolled_back". NVS "rbwhy" is what a failing image leaves for the
// boot after it; "rbinfo" this, kept until the next install.
char g_rb_why[16] = "";
const char *g_error = nullptr;  // the last refusal, reported until the next request
OtaKeyStateC g_keys = {};
int g_crypto_ok = -1;  // known-answer self-test: -1 not run yet

void log_line(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
void log_line(const char *fmt, ...) {
  char buf[200];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(buf, sizeof buf, fmt, ap);
  va_end(ap);
  Log().printf("[ota] %s\n", buf);
}

// Per-slot records ("v_<label>", "n_<label>", "s_<label>"): what the receiver wrote into
// that slot, so the image running there can tell whether it is still that image (a USB
// flash since makes its version unknown).
void slot_key(char *out, size_t cap, char kind, const esp_partition_t *p) {
  snprintf(out, cap, "%c_%s", kind, p->label);
}

void set_last(const char *r) {
  strncpy(g_last, r, sizeof g_last - 1);
  g_last[sizeof g_last - 1] = 0;
  if (g_nvs) g_ota.putString("last", g_last);
}

// -- the watchdog -----------------------------------------------------------------------

// The RTC (LP) watchdog: independent of the CPUs and every task, so a pending image that
// hangs anywhere still resets, and a reset while pending verify rolls back.
void arm_health_deadline(uint32_t ms) {
  rwdt_dev_t *hw = RWDT_DEV_GET();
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
  rwdt_dev_t *hw = RWDT_DEV_GET();
  rwdt_ll_write_protect_disable(hw);
  rwdt_ll_disable(hw);
  rwdt_ll_write_protect_enable(hw);
}

// -- signatures (as the C6 loader, loader_main.cpp) -------------------------------------

bool p256_verify(const uint8_t pub[65], const uint8_t *msg, size_t len, const uint8_t sig[64]) {
  uint8_t hash[32];
  if (mbedtls_sha256(msg, len, hash, 0) != 0) return false;
  mbedtls_ecp_group grp;
  mbedtls_ecp_point q;
  mbedtls_mpi r, s;
  mbedtls_ecp_group_init(&grp);
  mbedtls_ecp_point_init(&q);
  mbedtls_mpi_init(&r);
  mbedtls_mpi_init(&s);
  int rc = mbedtls_ecp_group_load(&grp, MBEDTLS_ECP_DP_SECP256R1);
  if (rc == 0) rc = mbedtls_ecp_point_read_binary(&grp, &q, pub, 65);
  if (rc == 0) rc = mbedtls_mpi_read_binary(&r, sig, 32);
  if (rc == 0) rc = mbedtls_mpi_read_binary(&s, sig + 32, 32);
  if (rc == 0) rc = mbedtls_ecdsa_verify(&grp, hash, sizeof hash, &q, &r, &s);
  mbedtls_mpi_free(&s);
  mbedtls_mpi_free(&r);
  mbedtls_ecp_point_free(&q);
  mbedtls_ecp_group_free(&grp);
  return rc == 0;
}

// A good signature must verify and a flipped bit must not, so a broken verifier can't
// silently accept (or refuse) everything.
bool crypto_ok() {
  if (g_crypto_ok < 0) {
    bool good = p256_verify(ota_kat::kPublic, ota_kat::kSigned, sizeof ota_kat::kSigned, ota_kat::kSignature);
    uint8_t bad[64];
    memcpy(bad, ota_kat::kSignature, 64);
    bad[7] ^= 1;
    bool refused = !p256_verify(ota_kat::kPublic, ota_kat::kSigned, sizeof ota_kat::kSigned, bad);
    g_crypto_ok = good && refused;
    log_line("signature self-test %s", g_crypto_ok ? "ok" : "FAILED: refusing updates");
  }
  return g_crypto_ok == 1;
}

const ota_key::Key *ring_key(uint8_t id) {
  for (int i = 0; i < ota_key::kRingLen; i++)
    if (ota_key::kRing[i].id == id && ota_key::kRing[i].has) return &ota_key::kRing[i];
  return nullptr;
}

void save_key_state(const OtaKeyStateC &k) {
  // Never lowered (the core refuses a record that would), written before use.
  g_ota.putUInt("kepoch", k.epoch);
  g_ota.putUInt("krevoked", k.revoked);
  g_ota.putUChar("sfloor", k.security_floor);
  g_keys = k;
}

const char *apply_key_epoch(const uint8_t *p, size_t len) {
  OtaEpochC e;
  if (!ota_epoch_parse(p, len, &e)) return "bad_epoch";
  const ota_key::Key *k = ring_key(e.signer);
  bool sig = k && p256_verify(k->pub, e.signed_bytes, sizeof e.signed_bytes, e.signature);
  OtaKeyStateC next;
  const char *err = ota_epoch_apply(&g_keys, p, len, sig, ota_key::kRingMask, &next);
  if (err != nullptr && strcmp(err, "stale_epoch") == 0) return nullptr;
  if (err != nullptr) return err;
  save_key_state(next);
  log_line("key epoch %lu accepted (signed by key %u): revoked=0x%lx", (unsigned long)next.epoch, e.signer,
           (unsigned long)next.revoked);
  return nullptr;
}

// The manifest's ring key (its id, not revoked, at/above the security floor) and the
// signature with it. Null on success.
const char *check_manifest(const uint8_t *m, size_t len) {
  OtaManifestC mc;
  if (!ota_manifest_parse(m, len, &mc)) return "bad_manifest";
  uint8_t id = 0;
  if (const char *err = ota_key_select(m, len, ota_key::kRingMask, &g_keys, &id)) return err;
  const ota_key::Key *k = ring_key(id);
  if (!k || !p256_verify(k->pub, mc.signed_bytes, sizeof mc.signed_bytes, mc.signature)) return "bad_signature";
  return nullptr;
}

// -- slots ------------------------------------------------------------------------------

// SHA-256 of the first `size` bytes of `p`.
bool slot_sha256(const esp_partition_t *p, uint32_t size, uint8_t out[32]) {
  constexpr uint32_t kChunk = 4096;
  uint8_t *buf = static_cast<uint8_t *>(malloc(kChunk));
  if (!buf) return false;
  mbedtls_sha256_context h;
  mbedtls_sha256_init(&h);
  bool ok = mbedtls_sha256_starts(&h, 0) == 0;
  for (uint32_t off = 0; ok && off < size; off += kChunk) {
    uint32_t n = size - off < kChunk ? size - off : kChunk;
    ok = esp_partition_read(p, off, buf, n) == ESP_OK && mbedtls_sha256_update(&h, buf, n) == 0;
  }
  ok = ok && mbedtls_sha256_finish(&h, out) == 0;
  mbedtls_sha256_free(&h);
  free(buf);
  return ok;
}

// -- the payload's split between the slot and its area (frontend_area.h) ----------------
//
// The payload is the app image, padded to 4 KB, then the C6 front-end bundle. The image
// goes into the slot; what follows it goes into the slot's area, found by following the
// image's headers as they stream in (fe_area::ImageEnd). An older image (1.19.x: the
// bundle inside the image) has nothing after it, so all of it goes into the slot.
struct Route {
  fe_area::ImageEnd end;
  uint32_t fed = 0;          // payload bytes `end` has seen
  uint32_t bundle_at = 0;    // where the bundle starts in the payload; 0 until known
  uint32_t area = 0;         // the flash address of g_next's area
  uint32_t area_erased = 0;  // the area's bytes erased in this session, from its start
} g_route;

void route_feed(uint32_t offset, const uint8_t *d, size_t n) {
  // No area (frontend_areas_usable): the whole payload goes into the slot, as 1.19.x wrote it.
  if (!g_route.area || g_route.bundle_at || g_route.end.bad() || offset != g_route.fed) return;
  g_route.end.feed(d, n);
  g_route.fed += n;
  if (const uint32_t len = g_route.end.length()) g_route.bundle_at = fe_area::bundle_offset(len);
}

// A new session, or one resumed at `offset`: the image bytes already in the slot tell
// where the bundle starts.
void route_begin(uint32_t offset) {
  g_route = Route{};
  g_route.area = g_next && frontend_areas_usable() ? fe_area::area_for_slot(g_next->address) : 0;
  uint8_t buf[256];
  const uint32_t upto = offset < g_next->size ? offset : g_next->size;
  for (uint32_t o = 0; o < upto && !g_route.bundle_at && !g_route.end.bad(); o += sizeof buf) {
    const uint32_t n = upto - o < sizeof buf ? upto - o : sizeof buf;
    if (esp_partition_read(g_next, o, buf, n) != ESP_OK) break;
    route_feed(o, buf, n);
  }
  // Resumed inside the area: what is written there stays. Erase from the next sector on:
  // the bytes resent into the sector holding `offset` are the same as those already there
  // (or still 0xFF), so writing them again without an erase changes nothing.
  if (g_route.bundle_at && offset > g_route.bundle_at)
    g_route.area_erased = fe_area::align_up(offset - g_route.bundle_at);
}

// Where the slot's part of the payload ends: the bundle's start once known, else the slot.
uint32_t slot_part_end() { return g_route.bundle_at ? g_route.bundle_at : g_next->size; }

// SHA-256 of the payload as written: `size` bytes, the slot's part then the area's.
bool payload_sha256(uint32_t size, uint8_t out[32]) {
  const uint32_t in_slot = size < slot_part_end() ? size : slot_part_end();
  constexpr uint32_t kChunk = 4096;
  uint8_t *buf = static_cast<uint8_t *>(malloc(kChunk));
  if (!buf) return false;
  mbedtls_sha256_context h;
  mbedtls_sha256_init(&h);
  bool ok = mbedtls_sha256_starts(&h, 0) == 0;
  for (uint32_t off = 0; ok && off < size; off += kChunk) {
    uint32_t n = size - off < kChunk ? size - off : kChunk;
    if (off < in_slot && off + n > in_slot) n = in_slot - off;  // never straddle: in_slot is 4 KB aligned
    ok = (off < in_slot ? esp_partition_read(g_next, off, buf, n)
                        : esp_flash_read(nullptr, buf, g_route.area + (off - in_slot), n)) == ESP_OK &&
         mbedtls_sha256_update(&h, buf, n) == 0;
  }
  ok = ok && mbedtls_sha256_finish(&h, out) == 0;
  mbedtls_sha256_free(&h);
  free(buf);
  return ok;
}

// The running image's manifest version: what the receiver recorded for this slot, if the
// slot still holds that image. Checked once, lazily (hashing 3 MB takes a moment).
uint32_t app_version() {
  if (g_version_checked || !g_nvs || !g_running) return g_app_version;
  g_version_checked = true;
  char kv[16], kn[16], ks[16];
  slot_key(kv, sizeof kv, 'v', g_running);
  slot_key(kn, sizeof kn, 'n', g_running);
  slot_key(ks, sizeof ks, 's', g_running);
  uint32_t v = g_ota.getUInt(kv, 0), size = g_ota.getUInt(kn, 0);
  uint8_t want[32], got[32];
  if (v == 0 || size == 0 || size > g_running->size || g_ota.getBytes(ks, want, sizeof want) != sizeof want) return 0;
  g_app_version = slot_sha256(g_running, size, got) && memcmp(got, want, 32) == 0 ? v : 0;
  log_line("%s holds manifest v%lu? %s", g_running->label, (unsigned long)v,
           g_app_version ? "yes" : "no: USB-flashed or changed");
  return g_app_version;
}

// The resume record names a slot too: a transfer only resumes into the slot it started in.
bool load_job(uint8_t rec[OTA_RESUME_LEN]) {
  char slot[17] = "";
  if (!g_nvs || !g_next) return false;
  g_ota.getString("job_slot", slot, sizeof slot);
  return strcmp(slot, g_next->label) == 0 && g_ota.getBytes("job", rec, OTA_RESUME_LEN) == OTA_RESUME_LEN;
}

void save_job() {
  uint8_t rec[OTA_RESUME_LEN];
  if (ota_session_resume_record(rec)) g_ota.putBytes("job", rec, sizeof rec);
}

void forget_job() {
  g_ota.remove("job");
  g_ota.remove("job_slot");
}

// -- status -----------------------------------------------------------------------------

int reply_status(uint8_t state, uint8_t *out, size_t cap) {
  OtaStatusC s;
  memset(&s, 0, sizeof s);
  s.mode = OTA_MODE_APP;
  s.state = state;
  if (ota_session_active()) {
    s.version = ota_session_version();
    s.size = ota_session_size();
    s.offset = ota_session_offset();
  } else {
    uint8_t rec[OTA_RESUME_LEN];
    if (load_job(rec)) ota_resume_info(rec, sizeof rec, &s.version, &s.size, &s.offset);
  }
  s.error = g_error;
  s.app_version = app_version();
  s.app_fw_version = LM_VERSION;
  // There is no loader on the P4: loader_reason says why the last install rolled back, or
  // "c6_stale" while the C6 runs another front end than this image carries (the link works;
  // the reflash is retried at every boot).
  const p4h::LinkView link = link_c6_view();
  s.loader_reason = strcmp(g_last, "rolled_back") == 0 ? g_rb_why : link.up && !link.current ? "c6_stale" : "";
  s.last_result = g_last;
  // 4 KB (see MAX_CHUNK_P4, firmware/ota/src/session.rs), less on a Bluetooth link: its
  // frames are at most BLE_PLAYER_FRAME_MAX, and a client sends chunks of max_chunk.
  s.max_chunk = lm_dispatch_over_ble() ? BLE_OTA_MAX_CHUNK : OTA_MAX_CHUNK;
  s.slot_size = g_next ? g_next->size : 0;
  s.key_epoch = g_keys.epoch;
  s.revoked_keys = g_keys.revoked;
  s.security_floor = g_keys.security_floor;
  return (int)ota_encode_status(&s, out, cap);
}

int refuse(const char *code, uint8_t *out, size_t cap) {
  g_error = code;
  log_line("refused: %s", code);
  return reply_status(OTA_STATE_FAILED, out, cap);
}

// -- the arms ---------------------------------------------------------------------------

// Each erase of the update, 64 KB at most (#1925): with flash auto-suspend on, an erase gives
// way to every cache miss, and a render that misses all the time could starve it. If one
// erase takes longer than this (about 5x a GD25Q128E's typical 64 KB erase, past its 1.2 s
// datasheet maximum), the rest of this update's flash operations run with the cache off
// again: one late frame per erase instead of an erase that never ends. Set before the
// first P4 run with auto-suspend, not tuned to it.
constexpr int64_t kStarvedEraseUs = 1500000;
struct EraseStats {
  uint32_t blocks;
  int64_t longest_us;
  uint32_t suspends_at_begin;
  bool held;
};
static EraseStats g_es = {};

uint32_t suspends_now() {
#if defined(LM_FLASH_SUSPEND)
  return lm_flash_suspends();
#else
  return 0;
#endif
}

void erase_hold_release() {
#if defined(LM_FLASH_SUSPEND)
  lm_flash_auto_suspend_hold(0);
#endif
  g_es.held = false;
}

// Erases [at, at + len) in pieces that never cross a 64 KB boundary (one block erase each),
// timing every piece (`[ota] erase` lines, set against the render's `[late]` intervals).
// `erase(a, n)` erases one piece.
template <class F>
esp_err_t erase_timed(uint32_t at, uint32_t len, F erase) {
  while (len > 0) {
    uint32_t n = 0x10000 - (at & 0xFFFF);
    if (n > len) n = len;
    const uint32_t s0 = suspends_now();
    const int64_t t0 = esp_timer_get_time();
    const esp_err_t e = erase(at, n);
    const int64_t us = esp_timer_get_time() - t0;
    const uint32_t sus = suspends_now() - s0;
    g_es.blocks++;
    if (us > g_es.longest_us) g_es.longest_us = us;
    log_line("erase at %lu %lu B us=%lld suspends=%lu%s", (unsigned long)at, (unsigned long)n, (long long)us,
             (unsigned long)sus, g_es.held ? " held" : "");
    if (e != ESP_OK) return e;
#if defined(LM_FLASH_SUSPEND)
    if (us > kStarvedEraseUs && lm_flash_auto_suspend_on() && !g_es.held) {
      lm_flash_auto_suspend_hold(1);
      g_es.held = true;
      log_line("erase took %lld ms (> %lld): the rest of this update runs with the cache off", (long long)(us / 1000),
               (long long)(kStarvedEraseUs / 1000));
    }
#endif
    at += n;
    len -= n;
  }
  return ESP_OK;
}

int on_begin(const uint8_t *frame, const OtaClientMsg &m, uint8_t *out, size_t cap) {
  if (!g_nvs || !g_next) return refuse("legacy_layout", out, cap);  // the one-time USB migration
  // First of all, pending or not, and before anything is written: never a P4 firmware that
  // can't reach this lamp's C6 (`allow_downgrade` doesn't help).
  if (const char *err = ota_check_c6_layout(frame + m.manifest_off, m.manifest_len, link_c6_layout_old()))
    return refuse(err, out, cap);
  if (g_pending) return refuse("busy", out, cap);  // this image hasn't proved itself yet
  if (!crypto_ok()) return refuse("bad_signature", out, cap);
  if (m.epoch_len > 0) {
    if (const char *err = apply_key_epoch(frame + m.epoch_off, m.epoch_len)) return refuse(err, out, cap);
  }
  const uint8_t *mf = frame + m.manifest_off;
  const char *key_err = check_manifest(mf, m.manifest_len);
  if (key_err != nullptr && strcmp(key_err, "bad_signature") != 0) return refuse(key_err, out, cap);
  // The package carries the C6 front end's image too, so this covers both chips.
  // Not g_last: it speaks of the other slot.
  const bool settled = !g_pending && !lm_safe_start_failing();
  if (key_err == nullptr) {
    if (const char *old = ota_check_floor(mf, m.manifest_len, OTA_OWN_FLOOR(settled)))
      return refuse(old, out, cap);
  }
  uint8_t rec[OTA_RESUME_LEN];
  const bool resume = load_job(rec);
  // The chip id picks the board the core accepts: P4 player images only (board 16).
  // Room for the payload: the slot for the image, the slot's area for the front end after it.
  const uint32_t room =
      g_next->size + (frontend_areas_usable() && fe_area::area_for_slot(g_next->address) ? fe_area::kAreaSize : 0);
  // A bare start (#2435) that a crash loop led to is never settled: every signed version from
  // 1.19.4 on, so that the lamp can go back. The key epoch above holds as ever.
  const lm_safestart::UpdateFloor floor =
      lm_safestart::update_floor(settled, safe_start_bare(), app_version(), LM_VERSION, m.allow_downgrade);
  const char *err = ota_session_begin(mf, m.manifest_len, key_err == nullptr, room, OTA_CHIP_ESP32P4,
                                      floor.version, floor.older_if_asked, resume ? rec : nullptr,
                                      resume ? sizeof rec : 0);
  if (err != nullptr) return refuse(err, out, cap);
  // Persist the session before the first erase, so a dropped link or a power cut resumes.
  if (!ota_session_resume_record(rec) || g_ota.putBytes("job", rec, sizeof rec) != sizeof rec ||
      g_ota.putString("job_slot", g_next->label) == 0) {
    ota_session_reset();
    return refuse("flash_error", out, cap);
  }
  route_begin(ota_session_offset());
  erase_hold_release();
  g_es = {};
  g_es.suspends_at_begin = suspends_now();
  g_error = nullptr;
  // A new install: the last one's rollback reason no longer applies.
  g_rb_why[0] = 0;
  g_ota.remove("rbwhy");
  g_ota.remove("rbinfo");
  log_line("begin version=%lu size=%lu into %s at offset %lu", (unsigned long)ota_session_version(),
           (unsigned long)ota_session_size(), g_next->label, (unsigned long)ota_session_offset());
  return reply_status(OTA_STATE_RECEIVING, out, cap);
}

// Compressed chunks ("ota_deflate", ota_chunk.inflated_len): raw deflate of up to 16 KB
// of the image, inflated by the ROM's tinfl into a PSRAM buffer, then planned and written
// exactly like a plain chunk. The whole slice fits the output buffer, so no 32 KB
// dictionary.
//
// The working memory is taken with a transfer's first chunk and given back once it is idle:
// as statics its 31 KB came out of the internal heap the C6 link and Ethernet live on, for
// good. (g_inflated had EXT_RAM_BSS_ATTR, which this SDK ignores.) Internal RAM where it
// matters, if there is enough: the decompressor (~11 KB: its Huffman tables, read at random
// per symbol; in PSRAM a compressed update was slower than a plain one, 73 s vs 47 s) and
// the flash bounce buffer.
constexpr size_t kInflatedCap = 16384, kBounce = 4096;
constexpr size_t kKeepFree = 16 * 1024;  // of the internal DMA heap, for the rest of the player
struct Work {
  uint8_t *inflated = nullptr;  // PSRAM
  tinfl_decompressor *tinfl = nullptr;
  uint8_t *bounce = nullptr;  // internal, or null: written straight from PSRAM (slower)
  uint32_t used_ms = 0;
} g_work;

void *take_internal(size_t n) {
  if (heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL) < n + kKeepFree) return nullptr;
  return heap_caps_malloc(n, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}

void work_take() {
  g_work.used_ms = millis();
  if (!g_work.bounce) g_work.bounce = static_cast<uint8_t *>(take_internal(kBounce));
}

bool work_take_inflate() {
  if (!g_work.tinfl) g_work.tinfl = static_cast<tinfl_decompressor *>(take_internal(sizeof(tinfl_decompressor)));
  if (!g_work.tinfl)
    g_work.tinfl =
        static_cast<tinfl_decompressor *>(heap_caps_malloc(sizeof(tinfl_decompressor), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!g_work.inflated)
    g_work.inflated = static_cast<uint8_t *>(heap_caps_malloc(kInflatedCap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  return g_work.tinfl && g_work.inflated;
}

// ota_app_poll: no chunk for a while (finished, aborted, the client gone; a resume takes it
// again).
void work_release_idle() {
  if (!g_work.used_ms || millis() - g_work.used_ms < 10000) return;
  erase_hold_release();  // an update that stopped (a dropped link) doesn't keep the hold
  free(g_work.inflated);
  free(g_work.tinfl);
  free(g_work.bounce);
  g_work = Work{};
}
// Where a transfer's time goes on this side (logged at ota_finish): chunks, the image
// bytes they carried, and the µs spent inflating, erasing, writing and in everything
// else between one chunk's arrival and the next (the link, the front end, the network).
struct ChunkTimes {
  uint32_t chunks, bytes;
  int64_t inflate_us, erase_us, write_us, first_us, last_us;
};
static ChunkTimes g_ct = {};


// esp_flash_write takes a source outside internal RAM (the link's message buffer and
// g_work.inflated are PSRAM) through a 32-byte stack buffer: a bus acquire + cache disable /
// enable per 32 bytes, 128 per 4 KB. It was 37% of a P4 update (24.6 s of 66.7 s for
// 3 MB). From internal RAM it writes the 4 KB in one go: so copy each 4 KB here first.
// `to_area`: `at` is in the slot's area (a flash address there), else in the slot.
esp_err_t write_via_internal(bool to_area, uint32_t at, const uint8_t *src, size_t len) {
  auto put = [&](uint32_t a, const uint8_t *p, size_t n) {
    return to_area ? esp_flash_write(nullptr, p, a, n) : esp_partition_write(g_next, a, p, n);
  };
  if (!g_work.bounce) return put(at, src, len);
  for (size_t o = 0; o < len; o += kBounce) {
    const size_t n = len - o < kBounce ? len - o : kBounce;
    memcpy(g_work.bounce, src + o, n);
    if (const esp_err_t e = put(at + o, g_work.bounce, n); e != ESP_OK) return e;
  }
  return ESP_OK;
}

// Writes payload bytes [at, at + len): the slot's part into the slot, the rest into the
// slot's area (erased ahead in 64 KB blocks). ESP_ERR_INVALID_SIZE: the image is bigger
// than the slot, or the bundle than the area.
esp_err_t write_payload(uint32_t at, const uint8_t *src, size_t len) {
  const uint32_t split = slot_part_end();
  if (at < split) {
    const size_t n = len < split - at ? len : split - at;
    if (at + n > g_next->size) return ESP_ERR_INVALID_SIZE;  // an image bigger than the slot
    if (const esp_err_t e = write_via_internal(false, at, src, n); e != ESP_OK) return e;
    at += n;
    src += n;
    len -= n;
  }
  if (len == 0) return ESP_OK;
  if (!g_route.bundle_at || !g_route.area) return ESP_ERR_INVALID_SIZE;
  const uint32_t off = at - g_route.bundle_at;
  if (off + len > fe_area::kAreaSize) return ESP_ERR_INVALID_SIZE;
  while (g_route.area_erased < off + len) {
    const uint32_t n = fe_area::kAreaSize - g_route.area_erased < 0x10000 ? fe_area::kAreaSize - g_route.area_erased
                                                                          : 0x10000;
    if (const esp_err_t e = erase_timed(g_route.area + g_route.area_erased, n,
                                        [](uint32_t a, uint32_t k) { return esp_flash_erase_region(nullptr, a, k); });
        e != ESP_OK)
      return e;
    g_route.area_erased += n;
  }
  return write_via_internal(true, g_route.area + off, src, len);
}

// Inflates m's data into g_work.inflated: its length, or 0 if it isn't exactly inflated_len
// bytes of valid raw deflate (or there is no memory for it).
size_t inflate_chunk(const uint8_t *frame, const OtaClientMsg &m) {
  if (m.inflated_len == 0 || m.inflated_len > kInflatedCap || !work_take_inflate()) return 0;
  tinfl_init(g_work.tinfl);
  size_t in_len = m.data_len, out_len = m.inflated_len;
  const tinfl_status st = tinfl_decompress(g_work.tinfl, frame + m.data_off, &in_len, g_work.inflated,
                                           g_work.inflated, &out_len, TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
  return st == TINFL_STATUS_DONE && out_len == m.inflated_len ? out_len : 0;
}

int on_chunk(const uint8_t *frame, const OtaClientMsg &m, uint8_t *out, size_t cap) {
  OtaPlanC p;
  const uint8_t *data = frame + m.data_off;
  size_t len = m.data_len;
  const int64_t t0 = esp_timer_get_time();
  if (g_ct.chunks == 0) g_ct.first_us = t0;
  work_take();
  if (m.inflated_len != 0) {
    len = inflate_chunk(frame, m);
    if (len == 0) return refuse("bad_chunk", out, cap);
    data = g_work.inflated;
  }
  const int64_t t1 = esp_timer_get_time();
  g_ct.inflate_us += t1 - t0;
  const char *err = ota_session_plan(m.offset, data, len, OTA_CHIP_ESP32P4, &p);
  if (err != nullptr) {
    // out_of_order keeps the session: ota_status.offset says where to resume.
    if (strcmp(err, "bad_image") == 0 || strcmp(err, "wrong_chip") == 0) ota_session_reset();
    return refuse(err, out, cap);
  }
  route_feed(p.write_at, data, p.len);
  // The plan's erase is in payload offsets: only the slot's part of it is the slot's (the
  // area is erased as it is written, write_payload).
  const uint32_t erase_end = p.erase_off + p.erase_len < slot_part_end() ? p.erase_off + p.erase_len : slot_part_end();
  if (p.erase_len > 0 && erase_end > p.erase_off &&
      erase_timed(p.erase_off, erase_end - p.erase_off,
                  [](uint32_t a, uint32_t k) { return esp_partition_erase_range(g_next, a, k); }) != ESP_OK)
    return refuse("flash_error", out, cap);
  const int64_t t2 = esp_timer_get_time();
  if (const esp_err_t e = write_payload(p.write_at, data, p.len); e != ESP_OK) {
    if (e == ESP_ERR_INVALID_SIZE) ota_session_reset();
    return refuse(e == ESP_ERR_INVALID_SIZE ? "too_large" : "flash_error", out, cap);
  }
  const int64_t t3 = esp_timer_get_time();
  g_ct.erase_us += t2 - t1;
  g_ct.write_us += t3 - t2;
  g_ct.chunks++;
  g_ct.bytes += p.len;
  g_ct.last_us = t3;
  if (ota_session_commit(&p)) save_job();
  note_progress();
  g_error = nullptr;
  return reply_status(OTA_STATE_RECEIVING, out, cap);
}

int on_finish(uint8_t *out, size_t cap) {
  if (const char *err = ota_session_finish_ready()) return refuse(err, out, cap);
  if (g_ct.chunks) {
    const int64_t span = g_ct.last_us - g_ct.first_us;
    log_line("transfer: %lu chunks, %lu B in %lld ms: inflate %lld ms, erase %lld ms, write %lld ms, the rest %lld ms",
             (unsigned long)g_ct.chunks, (unsigned long)g_ct.bytes, (long long)(span / 1000),
             (long long)(g_ct.inflate_us / 1000), (long long)(g_ct.erase_us / 1000), (long long)(g_ct.write_us / 1000),
             (long long)((span - g_ct.inflate_us - g_ct.erase_us - g_ct.write_us) / 1000));
    log_line("erases: %lu, longest %lld ms, suspends %lu, auto-suspend %s%s", (unsigned long)g_es.blocks,
             (long long)(g_es.longest_us / 1000), (unsigned long)(suspends_now() - g_es.suspends_at_begin),
#if defined(LM_FLASH_SUSPEND)
             lm_flash_auto_suspend_on() ? "on" : "off",
#else
             "off",
#endif
             g_es.held ? " (held after a starved erase)" : "");
    g_ct = {};
  }
  erase_hold_release();
  uint8_t want[32], got[32];
  ota_session_sha256(want);
  const uint32_t size = ota_session_size(), v = ota_session_version(), t0 = millis();
  const bool hash_ok = payload_sha256(size, got) && memcmp(got, want, 32) == 0;
  // What the slot itself holds of it (the image; all of an older payload): the record the
  // image checks at boot (app_version) is of those bytes.
  const uint32_t in_slot = size < slot_part_end() ? size : slot_part_end();
  uint8_t slot_digest[32];
  const bool slot_ok = hash_ok && (in_slot == size ? (memcpy(slot_digest, got, 32), true)
                                                   : slot_sha256(g_next, in_slot, slot_digest));
  esp_partition_pos_t pos = {g_next->address, g_next->size};
  esp_image_metadata_t md = {};
  const bool image_ok = slot_ok && esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) == ESP_OK;
  log_line("verify %s: sha256=%s image=%s (%lu ms)", g_next->label, hash_ok ? "ok" : "MISMATCH",
           image_ok ? "ok" : "BAD", (unsigned long)(millis() - t0));
  if (!image_ok) {
    forget_job();  // start over: the bytes on flash aren't the signed image
    ota_session_reset();
    set_last("verify_failed");
    return refuse("verify_failed", out, cap);
  }
  {
    // Installing it raises the security floor (never lowered).
    uint8_t rec[OTA_RESUME_LEN];
    if (ota_session_resume_record(rec)) {
      OtaKeyStateC k = g_keys;
      k.security_floor = ota_floor_after(&g_keys, rec, OTA_MANIFEST_LEN);
      if (k.security_floor != g_keys.security_floor) save_key_state(k);
    }
  }
  char kv[16], kn[16], ks[16];
  slot_key(kv, sizeof kv, 'v', g_next);
  slot_key(kn, sizeof kn, 'n', g_next);
  slot_key(ks, sizeof ks, 's', g_next);
  g_ota.putUInt(kv, v);
  g_ota.putUInt(kn, in_slot);
  g_ota.putBytes(ks, slot_digest, sizeof slot_digest);
  if (in_slot < size)
    log_line("front end: %lu B into %s's area at 0x%lx", (unsigned long)(size - in_slot), g_next->label,
             (unsigned long)g_route.area);
  if (esp_ota_set_boot_partition(g_next) != ESP_OK) {
    ota_session_reset();
    return refuse("flash_error", out, cap);
  }
  // Cleared by the new image once it proves healthy; a rollback finds it still set.
  g_ota.putString("pending", g_next->label);
  link_c6_try_again();  // the user asked: an old C6 front end gets its tries again
  forget_job();
  set_last("installed");
  g_error = nullptr;
  const int n = reply_status(OTA_STATE_INSTALLED, out, cap);
  ota_session_reset();
  g_restart_at = millis() + 400;  // once the reply is on its way through the C6
  if (g_restart_at == 0) g_restart_at = 1;
  log_line("installed v%lu in %s: restarting into it", (unsigned long)v, g_next->label);
  return n;
}

}  // namespace

void ota_app_boot() {
  g_running = esp_ota_get_running_partition();
  g_next = esp_ota_get_next_update_partition(nullptr);
  if (g_next && g_running && g_next->address == g_running->address) g_next = nullptr;
  g_nvs = g_ota.begin(kOtaNs, false);
  if (g_nvs) {
    g_ota.getString("last", g_last, sizeof g_last);
    g_ota.getString("rbinfo", g_rb_why, sizeof g_rb_why);
    g_keys.epoch = g_ota.getUInt("kepoch", 0);
    g_keys.revoked = g_ota.getUInt("krevoked", 0);
    g_keys.security_floor = g_ota.getUChar("sfloor", 0);
  }
  esp_ota_img_states_t st;
  g_pending = g_running && esp_ota_get_state_partition(g_running, &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY;
  if (g_pending) arm_health_deadline(OTA_WATCHDOG_MS);
  if (g_nvs && !g_pending) {
    // An install that never proved itself: the bootloader brought back the other slot.
    char pending[17] = "";
    g_ota.getString("pending", pending, sizeof pending);
    if (pending[0] && g_running && strcmp(pending, g_running->label) != 0) {
      set_last("rolled_back");
      // Why: what the failed image left (it rolled itself back), else the reset that ended
      // its boot (a crash, a hang, the supply).
      char stored[16] = "";
      g_ota.getString("rbwhy", stored, sizeof stored);
      const esp_reset_reason_t rr = esp_reset_reason();
      const p4h::Reset r = rr == ESP_RST_PANIC      ? p4h::Reset::kPanic
                           : rr == ESP_RST_TASK_WDT ? p4h::Reset::kTaskWdt
                           : rr == ESP_RST_INT_WDT  ? p4h::Reset::kIntWdt
                           : rr == ESP_RST_WDT      ? p4h::Reset::kWdt
                           : rr == ESP_RST_BROWNOUT ? p4h::Reset::kBrownout
                           : rr == ESP_RST_SW       ? p4h::Reset::kSw
                           : rr == ESP_RST_POWERON  ? p4h::Reset::kPowerOn
                                                    : p4h::Reset::kOther;
      strncpy(g_rb_why, p4h::why_rolled_back(stored, r), sizeof g_rb_why - 1);
      g_rb_why[sizeof g_rb_why - 1] = 0;
      g_ota.putString("rbinfo", g_rb_why);
      g_ota.remove("rbwhy");
      log_line("the update in %s didn't prove healthy (%s: %s): rolled back to %s", pending, g_rb_why,
               p4h::rollback_text(g_rb_why), g_running->label);
    }
    if (pending[0]) g_ota.remove("pending");
  }
  log_line("layout=%s running=%s next=%s pending=%d last=%s", g_next ? "a/b" : "single-slot",
           g_running ? g_running->label : "-", g_next ? g_next->label : "-", g_pending, g_last);
}

bool ota_app_pending() { return g_pending; }
// This image is confirmed and nothing is being installed: the C6 may be updated now.
bool ota_app_idle() { return !g_pending && !ota_session_active() && g_restart_at == 0; }
uint32_t ota_app_progress() { return g_progress; }

void ota_app_poll(bool render_alive, bool, bool, bool) {
  work_release_idle();
  const uint32_t now = millis();
  if (g_restart_at != 0 && (int32_t)(now - g_restart_at) >= 0) {
    g_restart_at = 0;
    delay(50);
    lm_planned_restart();
  }
  if (!g_pending) return;
  // Healthy = it renders, and the link is up to a front end that speaks this link protocol
  // (p4_health.h). Not necessarily the front-end image this P4 carries: a C6 that didn't
  // take the reflash still carries the lamp, and the reflash is retried at every boot.
  const p4h::LinkView link = link_c6_view();
  const p4h::Inputs in = p4h::inputs(render_alive, link);
  OtaHealthC h = {now, in.render_alive, in.tls_ready, in.network_required, in.leased};
  const char *why = nullptr;
  const uint8_t v = ota_health(&h, &why);
  if (v == 1) {
    g_pending = false;
    esp_ota_mark_app_valid_cancel_rollback();
    disarm_health_deadline();
    if (g_nvs) g_ota.remove("pending");
    set_last("ok");
    if (link.current) {
      log_line("healthy after %lu ms: marked valid", (unsigned long)now);
    } else {
      uint8_t run[4], want[4];
      link_c6_images(run, want);
      log_line("healthy after %lu ms: marked valid, but the C6 runs front end %02x%02x%02x%02x, not this "
               "image's %02x%02x%02x%02x (c6_stale): the reflash is retried at the next boot",
               (unsigned long)now, run[0], run[1], run[2], run[3], want[0], want[1], want[2], want[3]);
    }
  } else if (v == 2) {
    const char *code = p4h::rollback_code(why);
    log_line("not healthy by the deadline (%s: %s): rolling back", code, p4h::rollback_text(code));
    // For the boot after the rollback, which reports it (loader_reason).
    if (g_nvs) g_ota.putString("rbwhy", code);
    delay(100);
    lm_planned_restart_prepare();
    const esp_err_t e = esp_ota_mark_app_invalid_rollback_and_reboot();
    // It returns only when it refuses: "no suitable app" when the previous image was
    // USB-flashed (blank otadata: no entry for its slot). 1.19.0 then retried it every
    // loop until the RTC watchdog reset the chip ~60 s later (rig-5). A reset is enough:
    // the bootloader aborts a pending image that restarts and boots the other slot.
    log_line("rollback refused (%s): restarting, the bootloader brings back the other slot", esp_err_to_name(e));
    delay(100);
    esp_restart();
  }
}

int ota_app_dispatch(const uint8_t *msg, size_t len, uint8_t *out, size_t cap) {
  OtaClientMsg m;
  if (ota_parse_client(msg, len, &m) != 0) return 0;  // let the player answer it
  switch (m.arm) {
    case OTA_ARM_GET_STATUS:
      return reply_status(ota_session_active() ? OTA_STATE_RECEIVING : OTA_STATE_IDLE, out, cap);
    case OTA_ARM_BEGIN:
      return on_begin(msg, m, out, cap);
    case OTA_ARM_CHUNK:
      return on_chunk(msg, m, out, cap);
    case OTA_ARM_FINISH:
      return on_finish(out, cap);
    case OTA_ARM_ABORT:
      // The slot keeps what arrived (and the resume record): the same manifest resumes.
      ota_session_reset();
      g_error = nullptr;
      return reply_status(OTA_STATE_IDLE, out, cap);
    case OTA_ARM_REBOOT:
      if (m.target == 1) return refuse("no_loader", out, cap);  // the P4 has none (§5.1)
      if (safe_start_bare()) return refuse("bare_start", out, cap);  // (lm_bare_start_gate too)
      g_restart_at = millis() + 400;
      return reply_status(OTA_STATE_REBOOTING, out, cap);
    default:
      return 0;
  }
}
