// The C6 rescue app (docs/design/c6-sdio-dfu.md §1.2, §5.2). Two homes, one image:
//
// - In the P4 board's C6 partition table it sits in the app/test slot, which the IDF
//   bootloader boots only when the front end in ota_0 fails validation (a torn write, an
//   erased slot). Then it enters the ROM downloader at once, and the P4 (which sees no
//   HELLO) reflashes the front end over SDIO.
// - During the one-time migration from the factory ESP-Hosted firmware it is installed
//   into an ESP-Hosted OTA slot. There it waits up to kMigrationWindowMs for the P4 to
//   hold the SDIO D2 strap, then enters the ROM downloader. No strap: it hands the board
//   back to the ESP-Hosted image it came from, so a failed migration leaves the C6 as it
//   was.
#include <Arduino.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <stdio.h>

#include "firmware/c6dfu/c6dfu.h"

namespace {

// Long enough for the P4 to finish with ESP-Hosted (an unanswered RPC costs it 5 s), close
// it and hold the strap. Only ever spent during the one-time migration.
constexpr uint32_t kMigrationWindowMs = 30000;

// The app partition to go back to: any other app slot holding a valid image, OTA slots
// first (ESP-Hosted runs from one), then factory.
const esp_partition_t *previous_app(const esp_partition_t *running) {
  const esp_partition_t *pick = nullptr;
  esp_partition_iterator_t it = esp_partition_find(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, nullptr);
  for (; it != nullptr; it = esp_partition_next(it)) {
    const esp_partition_t *p = esp_partition_get(it);
    if (p->address == running->address) continue;
    esp_app_desc_t d;
    if (esp_ota_get_partition_description(p, &d) != ESP_OK) continue;
    if (p->subtype == ESP_PARTITION_SUBTYPE_APP_TEST) continue;
    if (!pick || (pick->subtype == ESP_PARTITION_SUBTYPE_APP_FACTORY && p->subtype != ESP_PARTITION_SUBTYPE_APP_FACTORY))
      pick = p;
  }
  esp_partition_iterator_release(it);
  return pick;
}

}  // namespace

void setup() {
  const esp_partition_t *running = esp_ota_get_running_partition();
  if (running == nullptr || running->subtype == ESP_PARTITION_SUBTYPE_APP_TEST) {
    printf("[rescue] the front end did not validate: ROM downloader (SDIO) for the P4\n");
    fflush(stdout);
    c6dfu_enter_rom_download();
  }
  // Installed through ESP-Hosted's OTA. Keep the bootloader from rolling this image back
  // on the next reset (the P4 may pulse EN with the strap held): this app decides itself.
  esp_ota_mark_app_valid_cancel_rollback();
  printf("[rescue] migration: waiting %u ms for the P4's SDIO D2 strap (running from %s)\n",
         (unsigned)kMigrationWindowMs, running->label);
  const uint32_t t0 = millis();
  while (millis() - t0 < kMigrationWindowMs) {
    if (c6dfu_strap_asserted()) {
      printf("[rescue] strap held: ROM downloader\n");
      fflush(stdout);
      c6dfu_enter_rom_download();
    }
    delay(20);
  }
  const esp_partition_t *back = previous_app(running);
  printf("[rescue] no strap: handing back to %s\n", back ? back->label : "(none found)");
  if (back && esp_ota_set_boot_partition(back) == ESP_OK) {
    delay(50);
    esp_restart();
  }
  // Nothing to go back to: stay reachable for the P4 the only way left.
  c6dfu_enter_rom_download();
}

void loop() {}
