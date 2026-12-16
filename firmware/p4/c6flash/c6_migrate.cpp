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
#include <esp32-hal-hosted.h>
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
  const size_t got = tinfl_decompress_mem_to_mem(img, size, z, zsize, TINFL_FLAG_PARSE_ZLIB_HEADER);
  if (got != size) {
    MLOG("c6migrate: rescue image inflate gave %u of %u B\n", (unsigned)got, (unsigned)size);
    free(img);
    return -203;
  }
  MLOG("c6migrate: looking for a factory ESP-Hosted C6 (rescue image %u B)\n", (unsigned)size);
  hostedSetPins(pins.clk, pins.cmd, pins.d0, pins.d1, pins.d2, pins.d3, pins.en);
  if (!hostedInitWiFi()) {  // resets the C6 (EN), connects to the slave, reads its version
    MLOG("c6migrate: no ESP-Hosted slave answered\n");
    hostedDeinitWiFi();
    free(img);
    return C6_MIGRATE_NOT_HOSTED;
  }
  uint32_t ma = 0, mi = 0, pa = 0;
  hostedGetSlaveVersion(&ma, &mi, &pa);
  MLOG("c6migrate: ESP-Hosted slave v%u.%u.%u (%s): installing the rescue app through its OTA\n", (unsigned)ma,
       (unsigned)mi, (unsigned)pa, hostedGetSlaveTargetName());
  int rc = 0;
  const int64_t t0 = millis();
  if (!hostedBeginUpdate()) {
    rc = -204;
  } else {
    constexpr uint32_t kChunk = 1400;  // one RPC each, well under the slave's buffers
    for (uint32_t off = 0; off < size && rc == 0; off += kChunk) {
      const uint32_t n = size - off < kChunk ? size - off : kChunk;
      if (!hostedWriteUpdate(img + off, n)) {
        MLOG("c6migrate: OTA write failed at %u\n", (unsigned)off);
        rc = -205;
      }
    }
    if (rc == 0 && !hostedEndUpdate()) rc = -206;
    // Boots the rescue app (older slaves boot it on end; activate then fails harmlessly).
    if (rc == 0 && !hostedActivateUpdate()) rc = -207;
  }
  free(img);
  // The slave is gone (rebooting into the rescue app): drop ESP-Hosted and its SDIO host.
  esp_log_level_set("transport", ESP_LOG_NONE);
  hostedDeinitWiFi();
  if (rc) {
    MLOG("c6migrate: ESP-Hosted OTA failed (%d); the C6 keeps its factory firmware\n", rc);
    return rc;
  }
  MLOG("c6migrate: rescue app installed in %u ms; strap for the ROM downloader\n", (unsigned)(millis() - t0));
  vTaskDelay(pdMS_TO_TICKS(1000));  // the slave reboots into the rescue app
  rc = c6_flash(pins, bundle, C6_ENTER_STRAP_HOLD, log);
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
