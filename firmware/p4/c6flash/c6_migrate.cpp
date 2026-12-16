// The one-time migration of a factory C6 (docs/design/c6-sdio-dfu.md §5.2).
//
// Espressif's P4 boards ship their C6 with the ESP-Hosted slave. ESP-Hosted can update
// itself from its host: it writes an image into its own inactive OTA slot and boots it.
// We hand it our rescue app (the image the bundle writes to the C6's app/test slot). The
// rescue app, running from an OTA slot, waits for the P4's SDIO D2 strap and enters the C6
// ROM downloader, where c6_flash writes the whole bundle. If the downloader never answers,
// the rescue app hands the C6 back to ESP-Hosted by itself (no strap within its window).
//
// Nothing here can brick the C6: ESP-Hosted writes only its inactive slot; the factory
// bootloader and partition table stay until c6_flash, which writes them last.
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
#include <miniz.h>
#include <string.h>

#include "firmware/p4/c6flash/c6_flasher.h"

#define MLOG(...)                 \
  do {                            \
    if (log) log(__VA_ARGS__);    \
  } while (0)

int c6_migrate_hosted(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...)) {
  uint32_t size = 0, zsize = 0;
  const uint8_t* z = nullptr;
  if (!c6_bundle_image(bundle, C6_RESCUE_OFFSET, &size, &z, &zsize)) {
    MLOG("c6migrate: the bundle has no rescue image at 0x%x\n", (unsigned)C6_RESCUE_OFFSET);
    return -201;
  }
  uint8_t* img = static_cast<uint8_t*>(heap_caps_malloc(size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!img) img = static_cast<uint8_t*>(malloc(size));
  if (!img) return -202;
  // The ROM's inflater, with its ~11 KB state on the heap (tinfl_decompress_mem_to_mem keeps
  // it on the stack: more than a loop task has).
  size_t got = 0;
  tinfl_decompressor* inf = static_cast<tinfl_decompressor*>(malloc(sizeof(tinfl_decompressor)));
  if (inf) {
    tinfl_init(inf);
    size_t in_n = zsize, out_n = size;
    const tinfl_status st = tinfl_decompress(inf, z, &in_n, img, img, &out_n,
                                             TINFL_FLAG_PARSE_ZLIB_HEADER | TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
    got = st == TINFL_STATUS_DONE ? out_n : 0;
    free(inf);
  }
  if (got != size) {
    MLOG("c6migrate: rescue image inflate gave %u of %u B\n", (unsigned)got, (unsigned)size);
    free(img);
    return -203;
  }
  MLOG("c6migrate: looking for a factory ESP-Hosted C6 (rescue image %u B)\n", (unsigned)size);
  // Only a C6 that answers SDIO at all can be ESP-Hosted: ESP-Hosted's host code doesn't
  // take a silent card well (it carries on, then corrupts its heap tearing down).
  c6_reset_normal(pins);
  vTaskDelay(pdMS_TO_TICKS(1500));
  if (!c6_card_answers(pins)) {
    MLOG("c6migrate: nothing answers SDIO: not ESP-Hosted\n");
    free(img);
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
    free(img);
    return C6_MIGRATE_NOT_HOSTED;
  }
  if (esp_hosted_connect_to_slave() != ESP_OK) {
    MLOG("c6migrate: no ESP-Hosted slave answered\n");
    esp_hosted_deinit();
    free(img);
    return C6_MIGRATE_NOT_HOSTED;
  }
  esp_hosted_coprocessor_fwver_t v = {};
  const bool have_ver = esp_hosted_get_coprocessor_fwversion(&v) == ESP_OK;
  MLOG("c6migrate: ESP-Hosted slave v%u.%u.%u%s: installing the rescue app through its OTA\n", (unsigned)v.major1,
       (unsigned)v.minor1, (unsigned)v.patch1, have_ver ? "" : " (version unknown)");
  int rc = 0;
  const int64_t t0 = millis();
  if (esp_hosted_slave_ota_begin() != ESP_OK) {
    rc = -204;
  } else {
    constexpr uint32_t kChunk = 1400;  // one RPC each, well under the slave's buffers
    for (uint32_t off = 0; off < size && rc == 0; off += kChunk) {
      const uint32_t n = size - off < kChunk ? size - off : kChunk;
      if (esp_hosted_slave_ota_write(img + off, n) != ESP_OK) {
        MLOG("c6migrate: OTA write failed at %u\n", (unsigned)off);
        rc = -205;
      }
    }
    if (rc == 0 && esp_hosted_slave_ota_end() != ESP_OK) rc = -206;
    // Boots the rescue app. Older slaves (before 2.6, and the factory images that don't
    // answer the version request either) boot it on end by themselves and don't know
    // activate: asking them costs a 5 s RPC timeout, and the rescue app's window runs.
    const bool knows_activate = have_ver && (v.major1 > 2 || (v.major1 == 2 && v.minor1 >= 6));
    if (rc == 0 && knows_activate && esp_hosted_slave_ota_activate() != ESP_OK) rc = -207;
  }
  free(img);
  // The slave is gone (rebooting into the rescue app): drop ESP-Hosted and its SDIO host.
  esp_log_level_set("sdmmc_io", ESP_LOG_NONE);
  esp_log_level_set("H_SDIO_DRV", ESP_LOG_NONE);
  esp_hosted_deinit();
  if (rc) {
    MLOG("c6migrate: ESP-Hosted OTA failed (%d); the C6 keeps its factory firmware\n", rc);
    return rc;
  }
  MLOG("c6migrate: rescue app installed in %u ms; strap for the ROM downloader\n", (unsigned)(millis() - t0));
  vTaskDelay(pdMS_TO_TICKS(1000));  // the slave reboots into the rescue app
  rc = c6_flash(pins, bundle, C6_ENTER_STRAP_HOLD, log);
  if (c6_flash_no_downloader(rc)) {
    // Missed it (still booting, or not up yet): c6_flash's closing EN pulse restarted the
    // rescue app (it marked itself valid, so the bootloader keeps it); catch it at boot.
    MLOG("c6migrate: once more, with a reset\n");
    rc = c6_flash(pins, bundle, C6_ENTER_STRAP, log);
  }
  if (rc == 0) {
    MLOG("c6migrate: done: the C6 runs our images; the bodge is never needed again\n");
    return 0;
  }
  if (c6_flash_no_downloader(rc)) {
    // c6_flash's closing EN pulse started the rescue app over without the strap: it hands
    // the C6 back to ESP-Hosted within ~10 s.
    MLOG("c6migrate: the forced ROM downloader did not answer on SDIO (%d); the C6 goes back to ESP-Hosted\n", rc);
  }
  return rc;
}
