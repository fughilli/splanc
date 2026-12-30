// The front end's boot-time strap check (docs/design/c6-sdio-dfu.md §2.2): if the P4 holds
// SDIO D2 low, restart into the flasher. A normal boot pays one pin read, a few µs before
// any app code runs, so a lamp never blips for it. It runs as a SECONDARY-stage init
// function (after flash and heap, before app_main): an app that hangs or crashes later
// in its own setup is still caught by a reset with the strap held.
#include <esp_private/startup_internal.h>

#include "firmware/c6dfu/c6dfu.h"

ESP_SYSTEM_INIT_FN(c6dfu_boot_check, SECONDARY, BIT(0), 199) {
  if (c6dfu_strap_asserted()) c6dfu_boot_flasher();
  return ESP_OK;
}
