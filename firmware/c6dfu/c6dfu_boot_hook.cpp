// The front end's grace check (docs/design/c6-sdio-dfu.md §1.2): at the CORE init stage,
// before FreeRTOS starts and before Wi-Fi, BLE or any of our constructors run, read the SDIO
// D2 strap. Asserted (the P4 holds it low across the reset it just gave) -> the ROM
// downloader, so a front end that hangs later in boot is still recoverable without the IO9
// bodge. Not asserted -> one GPIO read, a few µs.
//
// Linked with alwayslink: nothing references it; the linker script collects the init table.
#include <esp_private/startup_internal.h>

#include "firmware/c6dfu/c6dfu.h"

ESP_SYSTEM_INIT_FN(c6dfu_boot_check, CORE, BIT(0), 2) {
  c6dfu_clear_force_download();
  if (c6dfu_strap_asserted()) c6dfu_enter_rom_download();
  return ESP_OK;
}
