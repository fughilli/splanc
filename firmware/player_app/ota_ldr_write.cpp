// See ota_ldr_write.h.
#include "firmware/player_app/ota_ldr_write.h"

#include <Arduino.h>
#include <Preferences.h>
#include <esp_flash.h>
#include <esp_image_format.h>
#include <mbedtls/ecdsa.h>
#include <mbedtls/sha256.h>
#include <stdlib.h>
#include <string.h>

#include "firmware/loader/loader_marker.h"
#include "firmware/ota/ota_ffi.h"
#include "firmware/ota/ota_key.h"
#include "firmware/player_app/serial_log.h"

namespace lm_ldrw {
namespace {

constexpr const char *kNs = "splanc_ldrw";
constexpr const char *kOtaNs = "splanc_ota";
constexpr uint32_t kRecordBytes = OTA_LDRW_BLOCK + 32;  // one record of the stream
constexpr uint8_t kMaxProbes = 3;                        // proving visits per written loader
constexpr uint32_t kHealthyMs = 20000;                   // healthy in this start before a write

const esp_partition_t *g_factory = nullptr;
const esp_partition_t *g_app = nullptr;
OtaLdrwState g_state = {};
bool g_torn = false;         // the factory partition doesn't verify (a write under way)
uint8_t g_good = 0;          // starts in a row without a crash, this one once stable
bool g_counted = false;      // this start counted
bool g_probed = false;       // a proving visit asked for in this start
bool g_session = false;
uint8_t *g_buf = nullptr;    // the record being assembled (heap, only during a session)
uint32_t g_fill = 0;         // bytes of it so far
uint32_t g_blocks = 0, g_stream = 0;

// -- the record store and the sectors -----------------------------------------------------

bool io_put(const uint8_t *rec, size_t len) {
  Preferences p;
  if (!p.begin(kNs, false)) return false;
  const bool ok = p.putBytes("rec", rec, len) == len;
  p.end();
  return ok;
}

bool io_get(uint8_t *rec, size_t len) {
  Preferences p;
  if (!p.begin(kNs, true)) return false;
  const bool ok = p.getBytesLength("rec") == len && p.getBytes("rec", rec, len) == len;
  p.end();
  return ok;
}

bool io_write(uint32_t sector, const uint8_t *data, size_t len) {
  const uint32_t off = sector * OTA_LDRW_BLOCK;
  if (g_factory == nullptr || off + OTA_LDRW_BLOCK > g_factory->size) return false;
  return esp_partition_erase_range(g_factory, off, OTA_LDRW_BLOCK) == ESP_OK &&
         esp_partition_write(g_factory, off, data, len) == ESP_OK;
}

bool io_read(uint32_t off, uint8_t *data, size_t len) {
  return g_factory != nullptr && esp_partition_read(g_factory, off, data, len) == ESP_OK;
}

const OtaLdrIo kIo = {io_put, io_get, io_write, io_read};

void forget_record() {
  Preferences p;
  if (p.begin(kNs, false)) {
    p.remove("rec");
    p.remove("probes");
    p.end();
  }
}

bool factory_verifies() {
  if (g_factory == nullptr) return false;
  esp_partition_pos_t pos = {g_factory->address, g_factory->size};
  esp_image_metadata_t md = {};
  return esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) == ESP_OK;
}

// The version the written loader notes in ldr_up / ldr_fail: its marker's, never 0 (a build
// without one counts as 1), not the manifest's (which can be 0 in a development build).
uint32_t written_marker_version() {
  uint8_t raw[sizeof(lm_loader::Marker)];
  lm_loader::Marker mk;
  if (g_factory == nullptr ||
      esp_partition_read(g_factory, lm_loader::kMarkerOffset, raw, sizeof raw) != ESP_OK ||
      !lm_loader::read_marker(raw, sizeof raw, &mk)) {
    return 0;
  }
  return mk.version;
}

void refresh() {
  if (!ota_ldrw_state(&kIo, &g_state)) memset(&g_state, 0, sizeof g_state);
}

// -- the signature (as the loader checks an app: ring key, key state, P-256) --------------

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

const char *check_signature(const uint8_t *m, size_t len) {
  OtaManifestC mc;
  if (!ota_manifest_parse(m, len, &mc)) return "bad_manifest";
  OtaKeyStateC ks = {};
  Preferences p;
  if (p.begin(kOtaNs, true)) {
    ks.epoch = p.getUInt("kepoch", 0);
    ks.revoked = p.getUInt("krevoked", 0);
    ks.security_floor = p.getUChar("sfloor", 0);
    p.end();
  }
  uint8_t id = 0;
  if (const char *err = ota_key_select(m, len, ota_key::kRingMask, &ks, &id)) return err;
  for (int i = 0; i < ota_key::kRingLen; i++) {
    const ota_key::Key &k = ota_key::kRing[i];
    if (k.id == id && k.has) {
      return p256_verify(k.pub, mc.signed_bytes, sizeof mc.signed_bytes, mc.signature)
                 ? nullptr
                 : "bad_signature";
    }
  }
  return "unknown_key";
}

// Block 0 of the new loader, before its sector is erased: an image for this board (the
// header the running app's start proves: flash mode/size/frequency, chip, revisions), with a
// marker that reports back (kFeatureProbe), or no way to prove it ever starts.
const char *check_first_block(const uint8_t *b, size_t len) {
  uint8_t mine[24];
  if (len < lm_loader::kMarkerOffset + sizeof(lm_loader::Marker)) return "bad_image";
  if (g_app == nullptr || esp_partition_read(g_app, 0, mine, sizeof mine) != ESP_OK) return "flash_error";
  for (size_t i = 0; i < sizeof mine; i++) {
    if (i == 1 || (i >= 4 && i < 8)) continue;  // segment count, entry address
    if (b[i] != mine[i]) return "wrong_chip";
  }
  lm_loader::Marker mk;
  if (!lm_loader::read_marker(b + lm_loader::kMarkerOffset, sizeof mk, &mk) || mk.board != 0 ||
      (mk.features & lm_loader::kFeatureProbe) == 0) {
    return "no_marker";
  }
  return nullptr;
}

const char *refusal(int32_t c) {
  switch (c) {
    case OTA_LDRW_NOT_A_LOADER: return "bad_manifest";
    case OTA_LDRW_BAD_BLOCK: return "bad_chunk";
    case OTA_LDRW_BAD_LENGTH: return "bad_chunk";
    case OTA_LDRW_BAD_END: return "bad_chunk";
    case OTA_LDRW_DONE: return "overflow";
    case OTA_LDRW_NO_RECORD: return "store_full";
    case OTA_LDRW_NOT_VERIFIED: return "verify_failed";
    case OTA_LDRW_FLASH: return "flash_error";
    default: return "no_session";
  }
}

uint32_t record_len(uint32_t i) {
  const uint32_t last = g_blocks - 1;
  return (i < last ? OTA_LDRW_BLOCK : g_state.size - OTA_LDRW_BLOCK * last) + 32;
}

uint32_t record_start(uint32_t i) { return i * kRecordBytes; }

Answer answer(uint8_t state, const char *error) {
  refresh();
  Answer a = {state, error, g_state.version, g_stream, 0};
  a.offset = g_state.stage == 1 ? record_start(g_state.next_block) + g_fill : g_stream;
  return a;
}

void end_session() {
  ota_ldrw_end();
  free(g_buf);
  g_buf = nullptr;
  g_fill = 0;
  g_session = false;
}

}  // namespace

void boot(const esp_partition_t *factory, const esp_partition_t *app) {
  g_factory = factory;
  g_app = app;
  refresh();
  Preferences p;
  const esp_reset_reason_t why = esp_reset_reason();
  const bool crash = why == ESP_RST_PANIC || why == ESP_RST_INT_WDT || why == ESP_RST_TASK_WDT ||
                     why == ESP_RST_WDT || why == ESP_RST_BROWNOUT;
  if (p.begin(kNs, false)) {
    g_good = p.getUChar("good", 0);
    if (crash && g_good != 0) p.putUChar("good", g_good = 0);
    p.end();
  }
  if (g_state.stage == 1) g_torn = g_state.next_block > 0 || !factory_verifies();
  if (g_state.stage == 2) {
    // Back from a visit to the written loader? Its own notes say whether it started.
    uint32_t up = 0, failed = 0;
    if (p.begin(kOtaNs, true)) {
      up = p.getUInt("ldr_up", 0);
      failed = p.getUInt("ldr_fail", 0);
      p.end();
    }
    const uint32_t mine = written_marker_version();
    if (mine != 0 && up == mine && failed != up) {
      const int32_t r = ota_ldrw_proven(&kIo);
      Log().printf("[ldrw] loader v%lu started here and reported back: %s\n",
                   (unsigned long)up, r == 0 ? "proven" : "(record not stored)");
      refresh();
    } else if (mine != 0 && failed == mine) {
      Log().printf("[ldrw] loader v%lu gave up after failed starts: may be written again\n",
                   (unsigned long)failed);
    }
  }
  if (g_state.stage != 0) {
    Log().printf("[ldrw] record: stage=%u v%lu block %lu/%lu torn=%d good=%u\n", g_state.stage,
                 (unsigned long)g_state.version, (unsigned long)g_state.next_block,
                 (unsigned long)((g_state.size + OTA_LDRW_BLOCK - 1) / OTA_LDRW_BLOCK), g_torn,
                 g_good);
  }
}

bool is_loader(const uint8_t *manifest, size_t len) {
  OtaManifestC mc;
  return ota_manifest_parse(manifest, len, &mc) && (mc.flags & OTA_FLAG_LOADER) != 0;
}

Answer begin(const uint8_t *manifest, size_t len, bool proven, bool ble) {
  if (g_factory == nullptr || g_app == nullptr) return answer(OTA_STATE_FAILED, "legacy_layout");
  OtaManifestC mc;
  if (!ota_manifest_parse(manifest, len, &mc) || (mc.flags & OTA_FLAG_CHAIN) == 0) {
    return answer(OTA_STATE_FAILED, "bad_manifest");
  }
  if (mc.size > g_factory->size) return answer(OTA_STATE_FAILED, "too_large");
  if (const char *err = check_signature(manifest, len)) return answer(OTA_STATE_FAILED, err);
  refresh();
  // The written loader gave up on this board: a later write of any loader starts afresh.
  {
    Preferences o;
    uint32_t failed = 0;
    if (o.begin(kOtaNs, true)) {
      failed = o.getUInt("ldr_fail", 0);
      o.end();
    }
    if (g_state.stage >= 2 && failed != 0 && failed == written_marker_version()) forget_record();
    refresh();
  }
  const bool same = g_state.stage == 1 && g_state.version == mc.version && g_state.size == mc.size;
  const bool resuming_torn = same && g_torn;
  if (!resuming_torn) {
    // Starting (or resuming a write that hasn't touched the factory partition yet): a lamp
    // that has stayed up, and on 4 MB Wi-Fi only (12 minutes over Bluetooth).
    if (!proven || millis() < kHealthyMs) return answer(OTA_STATE_FAILED, "not_proven");
    const uint8_t w = ota_ldrw_may_write(g_good, true, ble ? 1 : 0, false);
    if (w == 1) return answer(OTA_STATE_FAILED, "not_proven");
    if (w == 2) return answer(OTA_STATE_FAILED, "wifi_only");
  }
  const int32_t r = ota_ldrw_begin(&kIo, manifest, len, 0);
  if (r < 0) return answer(OTA_STATE_FAILED, refusal(r));
  if (r == 1) {
    // A new write: the old loader's notes would make this one look proven (or failed).
    Preferences o;
    if (o.begin(kOtaNs, false)) {
      o.remove("ldr_up");
      o.remove("ldr_fail");
      o.end();
    }
    Preferences p;
    if (p.begin(kNs, false)) {
      p.remove("probes");
      p.end();
    }
  }
  refresh();
  if (g_state.stage != 1) {
    ota_ldrw_end();
    return answer(OTA_STATE_INSTALLED, nullptr);  // written already: nothing to send
  }
  if (g_buf == nullptr) g_buf = static_cast<uint8_t *>(malloc(kRecordBytes));
  if (g_buf == nullptr) {
    ota_ldrw_end();
    return answer(OTA_STATE_FAILED, "no_memory");
  }
  g_blocks = (mc.size + OTA_LDRW_BLOCK - 1) / OTA_LDRW_BLOCK;
  g_stream = mc.size + 32 * g_blocks;
  g_fill = 0;
  g_session = true;
  Log().printf("[ldrw] write of loader v%lu %s at block %lu (%s)\n", (unsigned long)mc.version,
               r == 1 ? "begins" : "resumes", (unsigned long)g_state.next_block, ble ? "ble" : "wifi");
  return answer(OTA_STATE_RECEIVING, nullptr);
}

Answer chunk(uint32_t offset, const uint8_t *data, size_t len) {
  if (!g_session) return answer(OTA_STATE_FAILED, "no_session");
  const uint32_t i = g_state.next_block;
  const uint32_t want = record_start(i) + g_fill;
  if (offset != want) return answer(OTA_STATE_RECEIVING, "out_of_order");
  const uint32_t rl = record_len(i);
  if (g_fill + len > rl) return answer(OTA_STATE_FAILED, "bad_chunk");  // chunks don't span records
  memcpy(g_buf + g_fill, data, len);
  g_fill += len;
  if (g_fill < rl) return answer(OTA_STATE_RECEIVING, nullptr);
  const uint32_t bl = rl - 32;
  if (i == 0) {
    if (const char *err = check_first_block(g_buf, bl)) {
      g_fill = 0;
      return answer(OTA_STATE_FAILED, err);
    }
  }
  const int32_t r = ota_ldrw_block(&kIo, g_buf, bl, g_buf + bl);
  g_fill = 0;
  if (r < 0) {
    if (r == OTA_LDRW_FLASH || r == OTA_LDRW_NO_RECORD) end_session();
    Log().printf("[ldrw] block %lu refused: %s\n", (unsigned long)i, refusal(r));
    return answer(r == OTA_LDRW_BAD_BLOCK ? OTA_STATE_RECEIVING : OTA_STATE_FAILED, refusal(r));
  }
  g_torn = true;
  if (r == 0) return answer(OTA_STATE_RECEIVING, nullptr);
  end_session();
  g_torn = false;
  Log().printf("[ldrw] loader v%lu written and verified; proving visit when the lamp is unused\n",
               (unsigned long)g_state.version);
  return answer(OTA_STATE_INSTALLED, nullptr);
}

Answer abort() {
  end_session();
  return answer(OTA_STATE_IDLE, nullptr);
}

Answer status() {
  refresh();
  return answer(g_session ? OTA_STATE_RECEIVING : g_state.stage >= 2 ? OTA_STATE_INSTALLED : OTA_STATE_IDLE,
                nullptr);
}

bool active() { return g_session; }

bool poll(uint32_t now, bool stable, bool unused) {
  if (stable && !g_counted) {
    g_counted = true;
    Preferences p;
    if (g_good < 255 && p.begin(kNs, false)) {
      p.putUChar("good", ++g_good);
      p.end();
    }
  }
  if (g_probed || g_session || g_state.stage != 2 || !stable || !unused) return false;
  Preferences p;
  uint8_t n = 0;
  if (p.begin(kNs, false)) {
    n = p.getUChar("probes", 0);
    if (n < kMaxProbes) p.putUChar("probes", n + 1);
    p.end();
  }
  if (n >= kMaxProbes) {
    g_probed = true;  // no more: the app may write a loader again (the way out)
    return false;
  }
  g_probed = true;
  Log().printf("[ldrw] proving visit %u of %u to loader v%lu at %lu ms\n", n + 1, kMaxProbes,
               (unsigned long)g_state.version, (unsigned long)now);
  return true;
}

bool loader_ok() { return g_state.stage == 0 || g_state.stage == 3; }

bool forget_waits() { return g_state.stage == 1 && g_torn; }

}  // namespace lm_ldrw
