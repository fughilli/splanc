// The C6 front-end bundle this P4 build carries, found in flash (carried_bundle.h,
// firmware/p4/frontend_area/frontend_area.h). No bytes of it are in this image: only its
// length and SHA-256 (c6_bundle_id.h, generated at build time).
#include "carried_bundle.h"

#include <esp_flash.h>
#include <esp_image_format.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <mbedtls/sha256.h>
#include <stdio.h>
#include <string.h>

#include "firmware/p4/frontend_area/c6_bundle_id.h"
#include "firmware/p4/frontend_area/frontend_area.h"

namespace {

C6Bundle g_bundle = {nullptr, 0};
bool g_done = false;
int g_usable = -1;  // frontend_areas_usable(), once read

// SHA-256 of `len` bytes of flash at `addr`, read in 4 KB pieces.
bool flash_sha(uint32_t addr, uint32_t len, uint8_t out[32]) {
  static uint8_t buf[4096];
  mbedtls_sha256_context c;
  mbedtls_sha256_init(&c);
  mbedtls_sha256_starts(&c, 0);
  for (uint32_t o = 0; o < len; o += sizeof buf) {
    const uint32_t n = len - o < sizeof buf ? len - o : sizeof buf;
    if (esp_flash_read(nullptr, buf, addr + o, n) != ESP_OK) {
      mbedtls_sha256_free(&c);
      return false;
    }
    mbedtls_sha256_update(&c, buf, n);
  }
  mbedtls_sha256_finish(&c, out);
  mbedtls_sha256_free(&c);
  return true;
}

bool holds_bundle(uint32_t addr) {
  uint8_t got[32];
  return flash_sha(addr, kCarriedBundleLen, got) && memcmp(got, kCarriedBundleSha, 32) == 0;
}

// Copies the bundle from `from` into the area at `area` (erased first), and checks it.
bool copy_bundle(uint32_t from, uint32_t area) {
  static uint8_t buf[4096];
  if (esp_flash_erase_region(nullptr, area, fe_area::align_up(kCarriedBundleLen)) != ESP_OK) return false;
  for (uint32_t o = 0; o < kCarriedBundleLen; o += sizeof buf) {
    const uint32_t n = kCarriedBundleLen - o < sizeof buf ? kCarriedBundleLen - o : sizeof buf;
    if (esp_flash_read(nullptr, buf, from + o, n) != ESP_OK || esp_flash_write(nullptr, buf, area + o, n) != ESP_OK)
      return false;
  }
  return holds_bundle(area);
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
  if (!usable || !holds_bundle(area)) {
    // The first boot after 1.19.x installed this image: the bundle follows the image in the
    // slot. Copy it to the area (a power cut mid-copy: the next boot does it again).
    esp_partition_pos_t pos = {run->address, run->size};
    esp_image_metadata_t md = {};
    const uint32_t tail = esp_image_get_metadata(&pos, &md) == ESP_OK ? fe_area::bundle_offset(md.image_len) : 0;
    if (!tail || tail + kCarriedBundleLen > run->size || !holds_bundle(run->address + tail)) {
      printf("[c6] bundle: not in this slot's area (0x%lx) nor after the image: the C6 can't be reflashed\n",
             (unsigned long)area);
      return;
    }
    if (!usable) {  // this board keeps it there (frontend_areas_usable)
      if (const uint8_t *p = map_in_slot(run, tail, kCarriedBundleLen)) g_bundle = {p, kCarriedBundleLen};
      return;
    }
    const bool ok = copy_bundle(run->address + tail, area);
    printf("[c6] bundle: copied from the slot's tail to its area 0x%lx: %s\n", (unsigned long)area,
           ok ? "ok" : "FAILED (the slot's copy is used; tried again next boot)");
    if (!ok) {
      if (const uint8_t *p = map_in_slot(run, tail, kCarriedBundleLen)) g_bundle = {p, kCarriedBundleLen};
      return;
    }
  }
  if (const uint8_t *p = map(area, kCarriedBundleLen)) g_bundle = {p, kCarriedBundleLen};
  else printf("[c6] bundle: area 0x%lx couldn't be mapped\n", (unsigned long)area);
}

C6Bundle carried_bundle() { return g_bundle; }
