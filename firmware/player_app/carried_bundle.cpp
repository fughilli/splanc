// The C6 front-end bundle this P4 build carries, found in flash (carried_bundle.h,
// firmware/p4/frontend_area/frontend_area.h). No bytes of it are in this image: only its
// length and SHA-256 (c6_bundle_id.h, generated at build time).
#include "carried_bundle.h"

#include <esp_flash.h>
#include <esp_heap_caps.h>
#include <esp_image_format.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_rom_md5.h>
#include <esp_timer.h>
#include <mbedtls/sha256.h>
#include <stdio.h>
#include <string.h>

#include "firmware/p4/c6flash/c6dfu_client.h"
#include "firmware/p4/frontend_area/c6_bundle_id.h"
#include "firmware/p4/frontend_area/frontend_area.h"

namespace {

C6Bundle g_bundle = {nullptr, 0};
bool g_done = false;
int g_usable = -1;  // frontend_areas_usable(), once read

// SHA-256 of `len` bytes of flash at `addr`, read in 4 KB pieces.
bool flash_sha(uint32_t addr, uint32_t len, uint8_t out[32]) {
  // The read buffer lives in PSRAM only while hashing: a static one cost 4 KB of
  // internal RAM for good (p4_internal_ram_budget_test). This runs once, in
  // netstack_setup() before the render task starts, so no frame waits on it. Without
  // PSRAM it falls back to a small stack buffer (fe_area::for_each_chunk, host-tested).
  uint8_t small[256];
  uint8_t *buf = static_cast<uint8_t *>(heap_caps_malloc(4096, MALLOC_CAP_SPIRAM));
  const bool psram = buf != nullptr;
  const uint32_t cap = psram ? 4096 : sizeof small;
  if (!psram) buf = small;
  const int64_t t0 = esp_timer_get_time();
  mbedtls_sha256_context c;
  mbedtls_sha256_init(&c);
  mbedtls_sha256_starts(&c, 0);
  const bool ok = fe_area::for_each_chunk(
      len, buf, cap,
      [addr](uint32_t o, uint8_t *b, uint32_t n) { return esp_flash_read(nullptr, b, addr + o, n) == ESP_OK; },
      [&c](const uint8_t *b, uint32_t n) { mbedtls_sha256_update(&c, b, n); });
  if (ok) mbedtls_sha256_finish(&c, out);
  mbedtls_sha256_free(&c);
  if (psram) heap_caps_free(buf);
  printf("[c6] bundle hash at 0x%lx: %lu B in %lu us through a %lu B %s buffer%s\n", (unsigned long)addr,
         (unsigned long)len, (unsigned long)(esp_timer_get_time() - t0), (unsigned long)cap,
         psram ? "PSRAM" : "stack", ok ? "" : ", read failed");
  return ok;
}

bool holds_bundle(uint32_t addr) {
  uint8_t got[32];
  return flash_sha(addr, kCarriedBundleLen, got) && memcmp(got, kCarriedBundleSha, 32) == 0;
}

// Maps `len` bytes of flash at `addr` (an area: outside the partition table) for reading.
const uint8_t *map(uint32_t addr, uint32_t len) {
  const esp_partition_t *p = nullptr;
  if (esp_partition_register_external(nullptr, addr, fe_area::align_up(len), "c6_bundle", ESP_PARTITION_TYPE_DATA,
                                      ESP_PARTITION_SUBTYPE_ANY, &p) != ESP_OK)
    return nullptr;
  const void *ptr = nullptr;
  esp_partition_mmap_handle_t h = 0;
  if (esp_partition_mmap(p, 0, fe_area::align_up(len), ESP_PARTITION_MMAP_DATA, &ptr, &h) != ESP_OK) {
    esp_partition_deregister_external(p);
    return nullptr;
  }
  return static_cast<const uint8_t *>(ptr);  // mapped for good: read whenever the C6 needs it
}

// Maps `len` bytes at `offset` in the running slot (the first boot after 1.19.x: the
// bundle after the image) for reading.
const uint8_t *map_in_slot(const esp_partition_t *slot, uint32_t offset, uint32_t len) {
  const void *ptr = nullptr;
  esp_partition_mmap_handle_t h = 0;
  if (esp_partition_mmap(slot, offset, len, ESP_PARTITION_MMAP_DATA, &ptr, &h) != ESP_OK) return nullptr;
  return static_cast<const uint8_t *>(ptr);
}

}  // namespace

bool frontend_areas_usable() {
  if (g_usable >= 0) return g_usable;
  uint32_t flash = 0;
  if (esp_flash_get_size(nullptr, &flash) != ESP_OK) flash = 0;
  constexpr size_t kMax = 32;
  uint32_t parts[kMax][2];
  size_t n = 0;
  bool all = true;
  esp_partition_iterator_t it = esp_partition_find(ESP_PARTITION_TYPE_ANY, ESP_PARTITION_SUBTYPE_ANY, nullptr);
  for (; it; it = esp_partition_next(it)) {
    const esp_partition_t *p = esp_partition_get(it);
    if (n == kMax) {
      all = false;
      continue;
    }
    parts[n][0] = p->address;
    parts[n][1] = p->size;
    ++n;
  }
  esp_partition_iterator_release(it);
  g_usable = all && fe_area::areas_usable(flash, parts, n);
  printf("[c6] front-end areas: flash %lu MB, %u partitions: %s\n", (unsigned long)(flash >> 20), (unsigned)n,
         g_usable ? "usable" : "NOT usable: the front end stays after the image in the slot");
  return g_usable;
}

void carried_bundle_init() {
  if (g_done) return;
  g_done = true;
  const esp_partition_t *run = esp_ota_get_running_partition();
  const uint32_t area = run ? fe_area::area_for_slot(run->address) : 0;
  if (!area) {
    printf("[c6] bundle: running from 0x%lx, not an app slot of this layout: no C6 front end to flash\n",
           run ? (unsigned long)run->address : 0UL);
    return;
  }
  // Read before map() registers an area as a partition of its own.
  const bool usable = frontend_areas_usable();
  if (usable && holds_bundle(area)) {
    if (const uint8_t *p = map(area, kCarriedBundleLen)) g_bundle = {p, kCarriedBundleLen};
    else printf("[c6] bundle: area 0x%lx couldn't be mapped\n", (unsigned long)area);
    return;
  }
  // Installed by 1.19.x, or on a board without the areas: the bundle follows the image in
  // the slot, and is used where it is. Nothing is copied: the slot keeps it until this slot
  // is next written, and then the new image brings its own.
  esp_partition_pos_t pos = {run->address, run->size};
  esp_image_metadata_t md = {};
  const uint32_t tail = esp_image_get_metadata(&pos, &md) == ESP_OK ? fe_area::bundle_offset(md.image_len) : 0;
  if (!tail || tail + kCarriedBundleLen > run->size || !holds_bundle(run->address + tail)) {
    printf("[c6] bundle: not in this slot's area (0x%lx) nor after the image: the C6 can't be reflashed\n",
           (unsigned long)area);
    return;
  }
  if (const uint8_t *p = map_in_slot(run, tail, kCarriedBundleLen)) g_bundle = {p, kCarriedBundleLen};
  printf("[c6] bundle: after the image in %s (+0x%lx)%s\n", run->label, (unsigned long)tail,
         g_bundle.data ? "" : ", couldn't be mapped");
}

C6Bundle carried_bundle() { return g_bundle; }

namespace {

const esp_partition_t *other_slot() {
  const esp_partition_t *run = esp_ota_get_running_partition(), *p = esp_ota_get_next_update_partition(nullptr);
  return run && p && p->address != run->address ? p : nullptr;
}

// Maps the other slot whole; unmap with *h. nullptr when it can't be.
const uint8_t *map_other_slot(const esp_partition_t *slot, esp_partition_mmap_handle_t *h) {
  const void *ptr = nullptr;
  return esp_partition_mmap(slot, 0, slot->size, ESP_PARTITION_MMAP_DATA, &ptr, h) == ESP_OK
             ? static_cast<const uint8_t *>(ptr)
             : nullptr;
}

// The bundle at `p` (at most `room` bytes), its length from its own table; {nullptr, 0} if none.
C6Bundle bundle_at(const uint8_t *p, size_t room) {
  const size_t len = fe_area::bundle_length(p, room);
  return len ? C6Bundle{p, len} : C6Bundle{nullptr, 0};
}

bool unpacks_whole(const C6Bundle &b) {
  const uint32_t off = c6_bundle_front_end_offset(b);
  uint32_t size = 0;
  const uint8_t *want = nullptr;
  uint8_t *img = off ? c6_bundle_inflate(b, off, &size, &want) : nullptr;
  if (!img) return false;
  uint8_t got[16];
  md5_context_t c;
  esp_rom_md5_init(&c);
  esp_rom_md5_update(&c, img, size);
  esp_rom_md5_final(got, &c);
  c6_unpack_free(img);
  return memcmp(got, want, 16) == 0;
}

}  // namespace

bool rollback_knows_flasher() {
  const esp_partition_t *slot = other_slot();
  if (!slot) return false;
  esp_partition_mmap_handle_t h = 0;
  const uint8_t *p = map_other_slot(slot, &h);
  if (!p) return false;
  // sdio_retry's line in link_transport.cpp, in every release from 1.19.4 on.
  const bool knows = fe_area::find(p, slot->size, "[link] the C6 is in its flasher", 31) != nullptr;
  esp_partition_munmap(h);
  printf("[c6] the release in %s %s a C6 in its flasher\n", slot->label, knows ? "can talk to" : "can't talk to");
  return knows;
}

static C6Bundle find_previous(uint32_t sha4) {
  const esp_partition_t *slot = other_slot();
  if (!slot) return {nullptr, 0};
  const uint8_t head[4] = {(uint8_t)(sha4 >> 24), (uint8_t)(sha4 >> 16), (uint8_t)(sha4 >> 8), (uint8_t)sha4};
  // Its area (1.20 on), else its image or what follows it (1.19.x).
  const uint32_t area = frontend_areas_usable() ? fe_area::area_for_slot(slot->address) : 0;
  if (area) {
    if (const uint8_t *p = map(area, fe_area::kAreaSize)) {
      const C6Bundle b = bundle_at(p, fe_area::kAreaSize);
      if (b.data && memcmp(b.data + 8, head, 4) == 0 && unpacks_whole(b)) return b;
    }
  }
  esp_partition_mmap_handle_t h = 0;
  const uint8_t *p = map_other_slot(slot, &h);
  if (!p) return {nullptr, 0};
  for (const uint8_t *at = p; (at = fe_area::find(at, slot->size - (at - p), "C6B1", 4)) != nullptr; at++) {
    const C6Bundle b = bundle_at(at, slot->size - (at - p));
    if (b.data && memcmp(b.data + 8, head, 4) == 0 && unpacks_whole(b)) return b;
  }
  esp_partition_munmap(h);
  return {nullptr, 0};
}

C6Bundle previous_bundle(uint32_t sha4) {
  static uint32_t asked = 0;  // looked for once: what it maps stays mapped
  static C6Bundle found = {nullptr, 0};
  if (asked != sha4) found = find_previous(sha4);
  asked = sha4;
  return found;
}
