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
constexpr uint32_t kHealthyMs = 20000;                   // healthy in this start before a write

const esp_partition_t *g_factory = nullptr;
const esp_partition_t *g_app = nullptr;
OtaLdrwState g_state = {};
uint8_t g_loader = OTA_LDRW_USABLE;  // the loader in place (OTA_LDRW_*)
bool g_big_flash = false;    // more than 4 MB: a loader may also be staged / sent over Bluetooth
uint32_t g_chance_at = 0;    // the written loader's last chance of a visit (millis)
uint8_t g_head[32];          // the session's chain head (the manifest's)
// The loader that has run on this lamp (the one it came with, or the last proven): its chain
// head and size (NVS "own"). Writing exactly it back is the way home from a loader that
// failed here, and needs no marker and no visit: it has started here before.
uint8_t g_own[36];
bool g_own_known = false;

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

// The partition's chain heads read this start, for the sizes the record and the own note
// name: read a block per loop pass (warm_step), so an offer or a hand-over checks the whole
// loader without stopping loopTask for a second. Any write to the partition drops them.
OtaLdrwHeads g_heads = {};
OtaLdrwWalk g_walk = {};
bool g_walking = false;
bool g_judge_after_walk = false;  // a write ended: judge once its head is read
bool g_walk_failed = false;       // a read failed: no more walks until the next write or start
uint32_t g_walk_t0 = 0;

void heads_drop() {
  g_heads.n = 0;
  g_walking = false;
  g_walk_failed = false;
}

bool io_write(uint32_t sector, const uint8_t *data, size_t len) {
  heads_drop();
  const uint32_t off = sector * OTA_LDRW_BLOCK;
  if (g_factory == nullptr || off + OTA_LDRW_BLOCK > g_factory->size) return false;
  return esp_partition_erase_range(g_factory, off, OTA_LDRW_BLOCK) == ESP_OK &&
         esp_partition_write(g_factory, off, data, len) == ESP_OK;
}

bool io_read(uint32_t off, uint8_t *data, size_t len) {
  return g_factory != nullptr && esp_partition_read(g_factory, off, data, len) == ESP_OK;
}

const OtaLdrIo kIo = {io_put, io_get, io_write, io_read};

bool is_own(const uint8_t head[32]) { return g_own_known && memcmp(head, g_own, 32) == 0; }

void load_own() {
  Preferences p;
  g_own_known = p.begin(kNs, true) && p.getBytes("own", g_own, sizeof g_own) == sizeof g_own;
  if (g_own_known) p.end();
}

// Note the loader in place as this lamp's own (before a write touches it, and when a written
// one is proven). Its image length from the bootloader-level check.
void note_own() {
  if (g_factory == nullptr) return;
  esp_partition_pos_t pos = {g_factory->address, g_factory->size};
  esp_image_metadata_t md = {};
  if (esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) != ESP_OK || md.image_len == 0) return;
  uint8_t own[36];
  if (!ota_ldrw_head_of_factory(&kIo, md.image_len, own)) return;
  memcpy(own + 32, &md.image_len, 4);
  Preferences p;
  if (p.begin(kNs, false)) {
    if (p.putBytes("own", own, sizeof own) == sizeof own) {
      memcpy(g_own, own, sizeof own);
      g_own_known = true;
    }
    p.end();
  }
}
uint8_t g_good = 0;          // starts in a row without a crash, this one once stable
bool g_counted = false;      // this start counted
bool g_probed = false;       // a proving visit asked for in this start
const char *g_stay_why = nullptr;  // a prove-and-stay visit came back unproven: why
bool g_session = false;
uint8_t *g_buf = nullptr;    // the record being assembled (heap, only during a session)
uint32_t g_fill = 0;         // bytes of it so far
uint32_t g_blocks = 0, g_stream = 0;

// -- the record store and the sectors -----------------------------------------------------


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

bool verify_cb() { return factory_verifies(); }

void forget_record() {
  Preferences p;
  if (p.begin(kNs, false)) {
    p.remove("rec");
    p.end();
  }
}

// The loader in place, from the record, the partition and the written loader's own note.
// The record is checked against the partition by chain head (≈1 s for a whole loader; the
// image check only when that doesn't settle it), except at a start with no record or a
// proven one (`at_start`): nothing over the air changed the partition since, and a cable
// install is caught right before the next hand-over (handover_check). Returns the first
// change the check made (OTA_LDRW_FIX_*; KEEP when none or not checked).
uint8_t judge(bool at_start = false) {
  const uint32_t t0 = millis();
  refresh();
  bool verifies = true, failed = false;
  uint8_t first = OTA_LDRW_FIX_KEEP;
  const bool read = !at_start || ota_ldrw_start_reads_head(&kIo);
  // A dropped record can leave one more step (the loader in place noted as own): at most
  // three rounds, each a change, then settled.
  for (int round = 0; read && round < 3; round++) {
    const uint8_t fix = ota_ldrw_reconcile_cached(&kIo, g_own_known ? g_own : nullptr, verify_cb, &g_heads);
    if (first == OTA_LDRW_FIX_KEEP) first = fix;
    if (fix == OTA_LDRW_FIX_KEEP) break;
    if (fix == OTA_LDRW_FIX_FORGET) {
      Log().printf("[ldrw] record v%lu dropped: the partition holds %s\n", (unsigned long)g_state.version,
                   is_own(g_state.head) ? "the lamp's own loader, whole"
                   : g_state.stage == 2 ? "a whole loader not proven by a visit (published, or by cable)"
                                        : "another loader");
      forget_record();
      refresh();
    } else if (fix == OTA_LDRW_FIX_WRITTEN) {
      Log().printf("[ldrw] loader v%lu was written whole; only the last store had failed\n",
                   (unsigned long)g_state.version);
      refresh();
    } else if (fix == OTA_LDRW_FIX_NOTE_OWN) {
      note_own();
      break;
    } else {  // torn
      verifies = false;
      break;
    }
  }
  if (g_state.stage == 2) {
    Preferences o;
    uint32_t f = 0;
    if (o.begin(kOtaNs, true)) {
      f = o.getUInt("ldr_fail", 0);
      o.end();
    }
    failed = f != 0 && f == written_marker_version();
  }
  g_loader = ota_ldrw_loader_state(&kIo, verifies, failed);
  Log().printf("[ldrw] judged%s: state %u, stage %u, %lu ms\n", at_start ? " at start" : "", (unsigned)g_loader,
               (unsigned)g_state.stage, (unsigned long)(millis() - t0));
  return first;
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
const char *check_first_block(const uint8_t *b, size_t len, bool own) {
  uint8_t mine[24];
  if (len < lm_loader::kMarkerOffset + sizeof(lm_loader::Marker)) return "bad_image";
  if (g_app == nullptr || esp_partition_read(g_app, 0, mine, sizeof mine) != ESP_OK) return "flash_error";
  for (size_t i = 0; i < sizeof mine; i++) {
    if (i == 1 || (i >= 4 && i < 8)) continue;  // segment count, entry address
    if (b[i] != mine[i]) return "wrong_chip";
  }
  lm_loader::Marker mk;
  // The lamp's own loader has run here: no marker needed (the 1.19.5 loader has none). Any
  // other must report back, or no visit could prove it.
  const bool reports = lm_loader::read_marker(b + lm_loader::kMarkerOffset, sizeof mk, &mk) &&
                       mk.board == 0 && (mk.features & lm_loader::kFeatureProbe) != 0;
  return ota_ldrw_first_block(own, reports) != 0 ? "no_marker" : nullptr;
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
  load_own();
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
  uint32_t fsize = 0;
  g_big_flash = esp_flash_get_size(nullptr, &fsize) == ESP_OK && fsize > 4u * 1024 * 1024;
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
      if (r == 0) note_own();
    } else if (mine != 0 && failed == mine) {
      Log().printf("[ldrw] loader v%lu gave up after failed starts: may be written again\n",
                   (unsigned long)failed);
    }
  }
  judge(true);
  if (p.begin(kNs, false)) {
    if (p.getUChar("stayv", 0) != 0) {
      p.remove("stayv");
      g_stay_why = ota_ldrw_after_stay_visit(g_loader);
      Log().printf("[ldrw] restart into the updater with loader v%lu: %s\n",
                   (unsigned long)g_state.version, g_stay_why ? g_stay_why : "proven, stay ended");
    }
    p.end();
  }
  if (g_state.stage != 0) {
    Log().printf("[ldrw] record: stage=%u v%lu block %lu/%lu loader=%u good=%u\n", g_state.stage,
                 (unsigned long)g_state.version, (unsigned long)g_state.next_block,
                 (unsigned long)((g_state.size + OTA_LDRW_BLOCK - 1) / OTA_LDRW_BLOCK), g_loader,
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
  judge();
  const bool same_head = g_state.stage != 0 && memcmp(g_state.head, mc.sha256, 32) == 0;
  // The loader that gave up here once won't start here now: another release, or an older one.
  if (ota_ldrw_offer(g_loader, same_head) != 0) {
    // The same bytes started here and gave up: writing them again would only fail again.
    Log().printf("[ldrw] loader v%lu failed here: put the lamp's previous loader back (the return "
                 "package), or offer another release\n", (unsigned long)mc.version);
    return answer(OTA_STATE_FAILED, "loader_failed_here");
  }
  // With a loader in place: a proven app that has stayed up, and on 4 MB Wi-Fi only. Without
  // one (failed, half written): any link, so the lamp always gets a loader again.
  const bool in_place = g_loader == OTA_LDRW_USABLE || g_loader == OTA_LDRW_UNPROVEN;
  if (in_place && (!proven || millis() < kHealthyMs)) return answer(OTA_STATE_FAILED, "not_proven");
  {
    const uint8_t w = ota_ldrw_may_write(g_loader, g_good, true, ble ? 1 : 0, g_big_flash);
    if (w == 1) return answer(OTA_STATE_FAILED, "needs_starts");  // starts, not seconds
    if (w == 2) return answer(OTA_STATE_FAILED, "wifi_only");
  }

  // Before anything touches the partition: the loader in place is this lamp's own, if it is
  // usable and none is noted yet (the one it came with).
  if (g_loader == OTA_LDRW_USABLE && g_state.stage == 0 && !g_own_known) note_own();
  memcpy(g_head, mc.sha256, 32);
  const int32_t r = ota_ldrw_begin(&kIo, manifest, len, 0, g_loader);
  if (r < 0) return answer(OTA_STATE_FAILED, refusal(r));
  g_stay_why = nullptr;  // a new write: the last stay visit's reason is about another loader
  refresh();
  if (g_state.stage == 1 && g_state.next_block == 0) {
    // Nothing written yet (new, or a resume after a cut before the notes went): the old
    // loader's notes would make this one look proven (or failed).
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
    if (const char *err = check_first_block(g_buf, bl, is_own(g_head))) {
      g_fill = 0;
      return answer(OTA_STATE_FAILED, err);
    }
  }
  const int32_t r = ota_ldrw_block(&kIo, g_buf, bl, g_buf + bl);
  g_fill = 0;
  const uint8_t after = ota_ldrw_after_block(r, g_loader);
  if (r < 0) {
    if (r == OTA_LDRW_FLASH || r == OTA_LDRW_NO_RECORD) end_session();
    // The block may have erased or written its sector before it stopped: judge again.
    if (after == OTA_LDRW_JUDGE) {
      judge();
    } else {
      g_loader = after;
    }
    Log().printf("[ldrw] block %lu refused: %s\n", (unsigned long)i, refusal(r));
    return answer(r == OTA_LDRW_BAD_BLOCK ? OTA_STATE_RECEIVING : OTA_STATE_FAILED, refusal(r));
  }
  g_loader = after;
  if (r == 0) return answer(OTA_STATE_RECEIVING, nullptr);
  end_session();
  g_chance_at = millis();
  // Judged from the partition once its head is read back whole (warm_step, a block per loop
  // pass): the lamp's own loader, or a published one (the return package) over one that
  // wasn't proven, drops its record and is in place (never proven by a write); any other
  // waits for its proving visit. Until then it counts as written, not proven.
  g_judge_after_walk = true;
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

void judged_after_write() {
  const uint32_t ver = g_state.version;
  judge();
  if (g_loader == OTA_LDRW_USABLE) {
    Log().printf("[ldrw] loader v%lu written back and read back whole: in place, no visit needed\n",
                 (unsigned long)ver);
  } else {
    Log().printf("[ldrw] loader v%lu written and verified; proving visit when the lamp is unused\n",
                 (unsigned long)g_state.version);
  }
}

// The next size whose head isn't read yet (the record's, then the own note's), or 0.
uint32_t warm_next() {
  uint32_t own_size = 0;
  if (g_own_known) memcpy(&own_size, g_own + 32, 4);
  const uint32_t want[2] = {g_state.stage != 0 ? g_state.size : 0, own_size};
  for (uint32_t w : want) {
    if (w == 0 || g_factory == nullptr || w > g_factory->size) continue;
    bool have = false;
    for (uint32_t k = 0; k < g_heads.n; k++) have |= g_heads.size[k] == w;
    if (have) continue;
    if (g_heads.n >= 2) g_heads.n = 0;  // sizes that no longer matter (a note changed)
    return w;
  }
  return 0;
}

// One block of the head walk per loop pass (a few ms), never during a write.
void warm_step() {
  if (g_session) return;
  if (!g_walking) {
    const uint32_t w = g_walk_failed ? 0 : warm_next();
    if (w == 0) {
      if (g_judge_after_walk) {
        g_judge_after_walk = false;
        judged_after_write();
      }
      return;
    }
    ota_ldrw_walk_begin(&g_walk, w);
    g_walking = true;
    g_walk_t0 = millis();
    Log().printf("[ldrw] head walk of %lu B begins\n", (unsigned long)w);
  }
  uint8_t h[32];
  const int32_t r = ota_ldrw_head_step(&kIo, &g_walk, 1, h);
  if (r == 0) return;
  g_walking = false;
  Log().printf("[ldrw] head walk of %lu B %s in %lu ms\n", (unsigned long)g_walk.size,
               r == 1 ? "done" : "failed", (unsigned long)(millis() - g_walk_t0));
  if (r == 1 && g_heads.n < 2) {
    g_heads.size[g_heads.n] = g_walk.size;
    memcpy(g_heads.head[g_heads.n], h, 32);
    g_heads.n++;
  } else if (r < 0) {
    g_walk_failed = true;  // the pending judge still runs (next pass): it reads by itself
  }
}

bool poll(uint32_t now, bool stable, const Situation &sit) {
  warm_step();
  if (stable && !g_counted) {
    g_counted = true;
    Preferences p;
    if (g_good < 255 && p.begin(kNs, false)) {
      p.putUChar("good", ++g_good);
      p.end();
    }
    Log().printf("[ldrw] start counted good (%u in a row)\n", g_good);
  }
  // (not before a write that just ended is judged: it may be one that needs no visit)
  if (g_probed || g_session || g_judge_after_walk || g_loader != OTA_LDRW_UNPROVEN || !stable) return false;
  Preferences p;
  uint8_t n = 0;
  if (p.begin(kNs, true)) {
    n = p.getUChar("probes", 0);
    p.end();
  }
  OtaLdrwMoment m = {};
  m.dark = sit.dark;
  m.in_use = sit.in_use;
  m.auto_visits = n;
  m.since_chance_ms = now - g_chance_at;
  m.mesh_member = sit.mesh_member;
  m.mesh_turn = false;  // no turn-taking among members yet: (c) stays off for them
  const uint8_t why = ota_ldrw_probe_now(g_loader, &m);
  if (why == 0) {
    if (sit.dark && !sit.in_use) g_chance_at = now;
    return false;
  }
  if (p.begin(kNs, false)) {
    p.putUChar("probes", n + 1);
    p.end();
  }
  g_probed = true;
  Log().printf("[ldrw] proving visit %u to loader v%lu at %lu ms (%s)\n", n + 1,
               (unsigned long)g_state.version, (unsigned long)now, why == 2 ? "dark" : "overdue");
  return true;
}

bool counted() { return g_counted; }

uint8_t update_way() {
  const uint8_t w = ota_ldrw_update_way(g_loader);
  if (w == OTA_LDRW_WAY_PROVE_FIRST) {
    g_probed = true;
    Log().printf("[ldrw] an update first proves loader v%lu (a short visit)\n",
                 (unsigned long)g_state.version);
  }
  return w;
}

bool loader_ok() { return g_loader == OTA_LDRW_USABLE; }

const char *handover_check() {
  // A write that just ended is judged first (its own loader or the return package read back
  // whole drops its record: that's the write, not a change since).
  if (g_judge_after_walk) {
    g_judge_after_walk = false;
    judged_after_write();
  }
  const uint8_t fix = judge();
  const char *why = ota_ldrw_handover(fix);
  if (why != nullptr) Log().printf("[ldrw] no hand-over for the update: %s\n", why);
  return why;
}

uint8_t recovery_way() {
  judge();
  const uint8_t w = ota_ldrw_recovery_way(g_loader);
  if (w == OTA_LDRW_RECOVERY_PROVE_AND_STAY) {
    Preferences p;
    if (p.begin(kNs, false)) {
      p.putUChar("stayv", 1);
      p.end();
    }
    g_probed = true;
    Log().printf("[ldrw] restart into the updater proves loader v%lu and stays\n",
                 (unsigned long)g_state.version);
  }
  return w;
}

const char *stay_visit_why() { return g_stay_why; }

void cancel_stay() {
  Preferences p;
  if (p.begin(kNs, false)) {
    if (p.isKey("stayv")) p.remove("stayv");
    p.end();
  }
}

bool forget_waits() { return ota_ldrw_forget_waits(g_loader); }

}  // namespace lm_ldrw
