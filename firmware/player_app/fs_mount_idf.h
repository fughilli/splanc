// The flash behind fs_mount.h on the device: the littlefs port, never with its
// format_if_mount_failed. Shared by the player, the P4's front end and the loader.
#pragma once

#include <esp_flash.h>
#include <esp_littlefs.h>
#include <esp_partition.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <stdlib.h>

#include "firmware/player_app/fs_mount.h"

namespace lm_fs {

struct IdfOps {
  const char *base;
  const char *label;

  bool mount() {
    esp_vfs_littlefs_conf_t conf = {};
    conf.base_path = base;
    conf.partition_label = label;
    conf.format_if_mount_failed = false;
    return esp_vfs_littlefs_register(&conf) == ESP_OK;
  }

  bool blank() {
    const esp_partition_t *p =
        esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, label);
    constexpr size_t kChunk = 1024;
    uint8_t *buf = p != nullptr ? static_cast<uint8_t *>(malloc(kChunk)) : nullptr;
    if (buf == nullptr) return false;
    const bool b = all_blank(
        [p](size_t off, uint8_t *out, size_t n) { return esp_partition_read(p, off, out, n) == ESP_OK; },
        p->size, buf, kChunk);
    free(buf);
    return b;
  }

  // The partition table's first entry starts with AA 50 (it is what found our partition).
  bool reads_ok() {
    uint8_t m[2] = {0, 0};
    return esp_flash_read(esp_flash_default_chip, m, 0x8000, sizeof m) == ESP_OK && m[0] == 0xAA && m[1] == 0x50;
  }

  bool format() { return esp_littlefs_format(label) == ESP_OK; }
  void wait_ms(uint32_t ms) { vTaskDelay(pdMS_TO_TICKS(ms)); }
};

}  // namespace lm_fs
