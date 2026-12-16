// Put the ESP32-C6 into its ROM downloader from software, without the IO9 strap
// (docs/design/c6-sdio-dfu.md). The ROM's joint download mode listens on the SDIO slave,
// where the P4's c6flash finds it.
#pragma once

#include "firmware/c6dfu/c6dfu_strap.h"

#ifdef __cplusplus
extern "C" {
#endif

// Set LP_AON_FORCE_DOWNLOAD_BOOT and reset the HP system: the ROM takes the download path.
// The bit survives the reset; the P4's EN pulse after flashing (a chip reset) clears it.
__attribute__((noreturn)) void c6dfu_enter_rom_download(void);

// Read the SDIO D2 strap now (pull-up on, input), debounced (c6dfu_strap_held). Safe from
// the earliest init: registers and ROM delays only.
int c6dfu_strap_asserted(void);

// Clear a force-download bit left set (a reset the ROM didn't honour it on). Returns
// whether it was set.
int c6dfu_clear_force_download(void);

#ifdef __cplusplus
}
#endif
