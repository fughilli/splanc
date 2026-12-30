// Counts the loader's starts before anything else and gives the app its turn when the loader
// can't start (start_guard_core.h; docs/design/ota.md "A loader that can't start").
//
// Order of a start:
//  1. __wrap_esp_perip_clk_init (radio_quiesce.cpp), in call_start_cpu0, before the heap
//     exists: count. Up to there the bootloader's own watchdog runs.
//  2. __wrap_app_main, the first code of the main task, before Arduino, the settings store,
//     the file system and the radios: arm the watchdog, and after three failed starts select
//     the app (otadata: outlives a power cut) and restart.
#include "firmware/loader/start_guard.h"

#include <nvs.h>
#include <nvs_flash.h>

#include "esp_attr.h"
#include "esp_image_format.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_rom_sys.h"
#include "esp_system.h"
#include "firmware/loader/build_info.h"
#include "firmware/loader/loader_marker.h"
#include "firmware/player_app/boot_mark.h"
#include "hal/rwdt_ll.h"
#include "soc/reset_reasons.h"
#include "soc/rtc.h"

namespace {

using lm_loader::Start;

// The app's RTC no-init block first (its clock carry, crash counter, boot mark, incident
// ring): both images start .rtc_noinit at the bottom of LP RAM, and this image has nothing
// else there, so the array covers the app's block and keeps it out of the loader's heap
// (which otherwise takes all of LP RAM and writes over the app's records on every loader
// start). The app's records reach past boot_mark.h kKeepBytes today; room to grow here.
// Behind it the loader's own count, where the app has its heap: a visit to the app ends the
// row, which is right.
constexpr size_t kAppBytes = 6 * 1024;
static_assert(kAppBytes >= lm_bootmark::kKeepBytes);
struct RtcBlock {
  uint8_t app[kAppBytes];
  lm_loader::Kept starts;
};
RTC_NOINIT_ATTR __attribute__((used, aligned(4))) RtcBlock g_rtc;

// Longer than any one step of a start: formatting and copying the old file system, checking
// a 2.3 MB image.
constexpr uint32_t kWatchdogMs = 120 * 1000;

Start g_start = Start::kAll;

void arm_watchdog(uint32_t ms) {
  rwdt_dev_t *hw = RWDT_DEV_GET();
  const uint32_t ticks = (uint32_t)((uint64_t)ms * rtc_clk_slow_freq_get_hz() / 1000);
  rwdt_ll_write_protect_disable(hw);
  rwdt_ll_disable(hw);
  rwdt_ll_set_flashboot_en(hw, false);
  rwdt_ll_set_sys_reset_length(hw, WDT_RESET_SIG_LENGTH_3_2us);
  rwdt_ll_set_cpu_reset_length(hw, WDT_RESET_SIG_LENGTH_3_2us);
  // The whole chip, the modem too; LP RAM (the count) keeps its contents.
  rwdt_ll_config_stage(hw, WDT_STAGE0, ticks, WDT_STAGE_ACTION_RESET_RTC);
  rwdt_ll_disable_stage(hw, WDT_STAGE1);
  rwdt_ll_disable_stage(hw, WDT_STAGE2);
  rwdt_ll_disable_stage(hw, WDT_STAGE3);
  rwdt_ll_feed(hw);
  rwdt_ll_enable(hw);
  rwdt_ll_write_protect_enable(hw);
}

bool intact(const esp_partition_t *app) {
  if (app == nullptr) return false;
  esp_partition_pos_t pos = {app->address, app->size};
  esp_image_metadata_t md = {};
  return esp_image_verify(ESP_IMAGE_VERIFY_SILENT, &pos, &md) == ESP_OK;
}

// For the app: this loader gave up, don't hand over to it by yourself (NVS ldr_fail = its
// version). After the app was selected: whatever goes wrong here, the app is next.
void note_failure() {
  if (nvs_flash_init() != ESP_OK) return;
  nvs_handle_t h;
  if (nvs_open("splanc_ota", NVS_READWRITE, &h) != ESP_OK) return;
  nvs_set_u32(h, "ldr_fail", lm_loader::version_number(LM_VERSION));
  nvs_commit(h);
  nvs_close(h);
}

}  // namespace

extern "C" void loader_count_start(void) {
  lm_loader::count_start(g_rtc.starts, esp_rom_get_reset_reason(0) == RESET_REASON_CHIP_POWER_ON);
}

extern "C" void __real_app_main(void);
extern "C" void __wrap_app_main(void) {
  arm_watchdog(kWatchdogMs);
  const uint32_t n = g_rtc.starts.starts;
  if (n > lm_loader::kTries) {
    const esp_partition_t *app =
        esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_0, nullptr);
    g_start = lm_loader::decide(n, intact(app));
    esp_rom_printf("[loader] start %u in a row: mode=%d\n", (unsigned)n, (int)g_start);
    if (g_start == Start::kAppFirst) {
      if (esp_ota_set_boot_partition(app) == ESP_OK) {
        lm_loader::start_worked(g_rtc.starts);  // its next visit gets kTries again
        note_failure();
        esp_restart();
      }
      g_start = lm_loader::decide(n, false);
      esp_rom_printf("[loader] the app can't be selected: mode=%d\n", (int)g_start);
    }
  }
#if LM_LOADER_FAULT == 1  // HITL: crashes in every start, right behind the count
  abort();
#elif LM_LOADER_FAULT == 2  // HITL: hangs there
  arm_watchdog(5 * 1000);
  for (;;) {
  }
#endif
  __real_app_main();
}

uint8_t *loader_app_rtc(unsigned *len) {
  *len = lm_bootmark::kKeepBytes;
  return g_rtc.app;
}

Start loader_start() { return g_start; }
uint32_t loader_start_number() { return g_rtc.starts.starts; }
void loader_start_worked() { lm_loader::start_worked(g_rtc.starts); }

void loader_watchdog_feed() {
  rwdt_dev_t *hw = RWDT_DEV_GET();
  rwdt_ll_write_protect_disable(hw);
  rwdt_ll_feed(hw);
  rwdt_ll_write_protect_enable(hw);
}
