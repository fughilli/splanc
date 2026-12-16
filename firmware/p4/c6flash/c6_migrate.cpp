// The one-time migration of a factory C6 (docs/design/c6-sdio-dfu.md §5).
//
// Espressif's P4 boards ship their C6 with the ESP-Hosted slave. ESP-Hosted can update
// itself from its host: it writes an image into its own inactive OTA slot and boots it.
// We hand it our flasher app. Running from that foreign slot, the flasher writes itself into
// our factory slot (0x10000) and our partition table, the P4 erases otadata, and the flasher
// restarts: the factory bootloader now finds our table and boots the flasher from the
// factory slot (otadata blank). From there the flasher writes the front end and boots it.
//
// What can go wrong, step by step (each logged as it happens):
// - before the table write: the C6 still has ESP-Hosted's table, and the flasher hands it
//   back to ESP-Hosted if the P4 goes away (idle timeout, or C6DFU_BOOT_BACK here);
// - the table write itself (one 4 KB sector, ~50 ms): a power cut inside it bricks the C6
//   (it then needs the IO9 wire or its own UART). The only such window: the bootloader
//   stays the factory one;
// - after it: every boot lands in the flasher (otadata blank, ota_0 empty or invalid), which
//   the P4 can always reach.
#include <Arduino.h>
#include <esp_hosted.h>
#include <esp_hosted_ota.h>
extern "C" {  // this one has no C++ guard of its own
#include <esp_hosted_transport_config.h>
}
#include <esp_heap_caps.h>
#include <esp_log.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/p4/c6flash/c6dfu_client.h"

#define MLOG(...)                 \
  do {                            \
    if (log) log(__VA_ARGS__);    \
  } while (0)

namespace {

// Our table's otadata and the data partitions a migrated C6 starts with blank
// (partitions_c6_frontend.csv): ESP-Hosted's leftovers there would only confuse the front
// end's NVS and littlefs.
constexpr uint32_t kTableOffset = 0x8000;
constexpr uint32_t kNvsOff = 0x9000, kNvsLen = 0x5000;
constexpr uint32_t kOtadataOff = 0xe000, kOtadataLen = 0x2000;
constexpr uint32_t kSpiffsOff = 0x310000, kSpiffsLen = 0xE0000;
constexpr uint32_t kFlashNeeded = 0x400000;  // the table ends with coredump at 0x3F0000

// Install the flasher image through ESP-Hosted's OTA. 0, C6_MIGRATE_NOT_HOSTED, or failed.
int hosted_install(const C6Pins& pins, const uint8_t* img, uint32_t size, C6Log log) {
  // Only a C6 that answers SDIO at all can be ESP-Hosted: ESP-Hosted's host code doesn't
  // take a silent card well (it carries on, then corrupts its heap tearing down).
  c6_reset_normal(pins);
  vTaskDelay(pdMS_TO_TICKS(1500));
  if (!c6_card_answers(pins)) {
    MLOG("c6migrate: nothing answers SDIO: not ESP-Hosted\n");
    return C6_MIGRATE_NOT_HOSTED;
  }
  // ESP-Hosted's own host API (not arduino's esp32-hal-hosted, which drags in its BLE and
  // Wi-Fi glue). Init resets the C6 on EN and waits for the slave.
  struct esp_hosted_sdio_config conf = INIT_DEFAULT_HOST_SDIO_CONFIG();
  conf.pin_clk.pin = pins.clk;
  conf.pin_cmd.pin = pins.cmd;
  conf.pin_d0.pin = pins.d0;
  conf.pin_d1.pin = pins.d1;
  conf.pin_d2.pin = pins.d2;
  conf.pin_d3.pin = pins.d3;
  conf.pin_reset.pin = pins.en;
  // A second attempt in one boot is refused here (the config is set once); the first stands.
  if (esp_hosted_sdio_set_config(&conf) != ESP_TRANSPORT_OK) MLOG("c6migrate: (ESP-Hosted config kept from before)\n");
  if (esp_hosted_init() != ESP_OK) {
    MLOG("c6migrate: ESP-Hosted host init failed\n");
    return C6_MIGRATE_NOT_HOSTED;
  }
  if (esp_hosted_connect_to_slave() != ESP_OK) {
    MLOG("c6migrate: no ESP-Hosted slave answered\n");
    esp_hosted_deinit();
    return C6_MIGRATE_NOT_HOSTED;
  }
  esp_hosted_coprocessor_fwver_t v = {};
  const bool have_ver = esp_hosted_get_coprocessor_fwversion(&v) == ESP_OK;
  MLOG("c6migrate: ESP-Hosted slave v%u.%u.%u%s: installing the flasher through its OTA\n", (unsigned)v.major1,
       (unsigned)v.minor1, (unsigned)v.patch1, have_ver ? "" : " (version unknown)");
  int rc = 0;
  const int64_t t0 = millis();
  if (esp_hosted_slave_ota_begin() != ESP_OK) {
    rc = -204;
  } else {
    constexpr uint32_t kChunk = 1400;  // one RPC each, well under the slave's buffers
    for (uint32_t off = 0; off < size && rc == 0; off += kChunk) {
      const uint32_t n = size - off < kChunk ? size - off : kChunk;
      if (esp_hosted_slave_ota_write(const_cast<uint8_t*>(img + off), n) != ESP_OK) {
        MLOG("c6migrate: OTA write failed at %u\n", (unsigned)off);
        rc = -205;
      }
    }
    if (rc == 0 && esp_hosted_slave_ota_end() != ESP_OK) rc = -206;
    // Boots the flasher. Older slaves (before 2.6, and the factory images that don't
    // answer the version request either) boot it on end by themselves and don't know
    // activate: asking them only costs a 5 s RPC timeout.
    const bool knows_activate = have_ver && (v.major1 > 2 || (v.major1 == 2 && v.minor1 >= 6));
    if (rc == 0 && knows_activate && esp_hosted_slave_ota_activate() != ESP_OK) rc = -207;
  }
  // The slave is gone (rebooting into the flasher): drop ESP-Hosted and its SDIO host.
  esp_log_level_set("sdmmc_io", ESP_LOG_NONE);
  esp_log_level_set("H_SDIO_DRV", ESP_LOG_NONE);
  esp_hosted_deinit();
  if (rc) {
    MLOG("c6migrate: ESP-Hosted OTA failed (%d); the C6 keeps its factory firmware\n", rc);
    return rc;
  }
  MLOG("c6migrate: flasher installed through ESP-Hosted in %u ms\n", (unsigned)(millis() - t0));
  return 0;
}

// Write one bundle image through the flasher. 0 or a C6DFU_R_*.
int put(const C6Bundle& bundle, uint32_t off, C6Log log) {
  uint32_t size = 0;
  const uint8_t* md5 = nullptr;
  uint8_t* img = c6_bundle_inflate(bundle, off, &size, &md5);
  if (!img) return C6DFU_R_BUNDLE;
  const int rc = c6dfu_write_image(off, img, size, md5, nullptr, log);
  free(img);
  return rc;
}

}  // namespace

int c6_migrate_hosted(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...)) {
  uint32_t size = 0;
  const uint8_t* md5 = nullptr;
  uint8_t* img = c6_bundle_inflate(bundle, C6_FLASHER_OFFSET, &size, &md5);
  if (!img) {
    MLOG("c6migrate: the bundle has no flasher at 0x%x\n", (unsigned)C6_FLASHER_OFFSET);
    return C6DFU_R_BUNDLE;
  }
  // 0. A flasher already running (an earlier C6 MIGRATE that stopped part-way, on either
  //    layout): carry on from it, no reset. ESP-Hosted can't install it twice, and a reset
  //    could be the wrong move mid-migration (§5.1). It says HELLO within 2 s even when an
  //    earlier session spoke to it.
  C6DfuInfo info = {};
  int rc = c6dfu_open(pins, 3000, &info, log);
  if (rc == C6DFU_R_OK) {
    MLOG("c6migrate: a flasher is running already: resuming the migration from it\n");
    free(img);
  } else {
    MLOG("c6migrate: looking for a factory ESP-Hosted C6 (flasher %u B)\n", (unsigned)size);
    rc = hosted_install(pins, img, size, log);
    free(img);
    if (rc) return rc;
    // 1. The flasher, from ESP-Hosted's slot. An old slave boots it on OTA end by itself;
    //    one that didn't is reset (the factory bootloader then boots the new slot).
    rc = c6dfu_open(pins, 20000, &info, log);
    if (rc == C6DFU_R_NO_FLASHER) {
      MLOG("c6migrate: no flasher yet: resetting the C6 into the new slot\n");
      c6_reset_normal(pins);
      rc = c6dfu_open(pins, 20000, &info, log);
    }
  }
  if (rc) {
    MLOG("c6migrate: the flasher never answered (%d). Nothing of ours was written: the C6\n"
         "c6migrate: boots ESP-Hosted's slots (the flasher hands back to ESP-Hosted if it runs)\n", rc);
    return rc;
  }
  if (info.layout == C6DFU_LAYOUT_FOREIGN && info.flash_size < kFlashNeeded) {
    MLOG("c6migrate: the C6 has %u KB of flash; our table needs %u KB: handing back to ESP-Hosted\n",
         (unsigned)(info.flash_size / 1024), (unsigned)(kFlashNeeded / 1024));
    c6dfu_boot(C6DFU_BOOT_BACK, log);
    return C6DFU_R_LAYOUT;
  }
  if (info.layout == C6DFU_LAYOUT_FOREIGN) {
    // 2. Itself into our factory slot. It runs from ESP-Hosted's inactive slot, which our
    //    factory slot must not overlap (checked by the flasher too: it refuses).
    rc = put(bundle, C6_FLASHER_OFFSET, log);
    if (rc) {
      MLOG("c6migrate: couldn't place the flasher in the factory slot (%d): handing back to ESP-Hosted\n", rc);
      c6dfu_boot(C6DFU_BOOT_BACK, log);
      return rc;
    }
    // 3. Our partition table: the one bricking window (§2.3).
    MLOG("c6migrate: writing our partition table (the C6 is not power-safe for ~50 ms)\n");
    rc = put(bundle, kTableOffset, log);
    if (rc) {
      MLOG("c6migrate: partition table write failed (%d): the C6 may not boot. Leaving the flasher\n"
           "c6migrate: running; retry C6 MIGRATE before any reset\n", rc);
      c6dfu_close();
      return rc;
    }
    // 4. Blank otadata (the bootloader boots the factory slot: the flasher) and fresh data
    //    partitions, then restart onto our layout.
    if ((rc = c6dfu_erase(kOtadataOff, kOtadataLen, log)) || (rc = c6dfu_erase(kNvsOff, kNvsLen, log))) {
      MLOG("c6migrate: erase failed (%d): the table is ours; a reset boots the flasher or the old slot\n", rc);
      c6dfu_close();
      return rc;
    }
    rc = c6dfu_boot(C6DFU_BOOT_RESTART, log);
    if (rc) MLOG("c6migrate: (no reply to the restart: resetting the C6)\n");
    if (rc) c6_reset_normal(pins);
    rc = c6dfu_open(pins, 20000, &info, log);
    if (rc == C6DFU_R_NO_FLASHER) {
      c6_reset_normal(pins);
      rc = c6dfu_open(pins, 20000, &info, log);
    }
    if (rc) {
      MLOG("c6migrate: the flasher didn't come back on our layout (%d)\n", rc);
      return rc;
    }
  }
  if (info.layout != C6DFU_LAYOUT_OURS) {
    MLOG("c6migrate: the flasher still runs on a foreign layout: stopping here\n");
    c6dfu_close();
    return C6DFU_R_LAYOUT;
  }
  // 5. On our layout: blank littlefs, then the front end, and boot it.
  if ((rc = c6dfu_erase(kSpiffsOff, kSpiffsLen, log))) {
    c6dfu_close();
    return rc;
  }
  rc = c6dfu_install(bundle, log);
  if (rc) {
    MLOG("c6migrate: front end install failed (%d): the C6 stays in the flasher (C6 DFU retries)\n", rc);
    c6dfu_close();
    return rc;
  }
  MLOG("c6migrate: done: the C6 runs our flasher + front end; the bodge is never needed\n");
  return 0;
}
