// The C6 side of the bodge-free reflash (docs/design/c6-sdio-dfu.md): read the SDIO D2
// "virtual strap" the P4 holds across a reset, and hand the C6 to the flasher app in the
// factory slot.
#pragma once

#include "firmware/c6dfu/c6dfu_strap.h"

#ifdef __cplusplus
extern "C" {
#endif

// Whether the P4 holds SDIO D2 (C6 GPIO22) low now (c6dfu_strap_held): one pin read when
// it doesn't. Leaves the pin as an input with its pull-up; SDIO slave init takes it back.
int c6dfu_strap_asserted(void);

// Whether this board's partition table has the flasher (a factory app labelled
// C6DFU_FLASHER_LABEL): only then does c6dfu_boot_flasher() lead anywhere.
int c6dfu_have_flasher(void);

// Restart into the flasher: erase otadata, so the bootloader boots the factory slot, and
// restart. Returns (0) only when this table has no flasher: nothing was changed.
int c6dfu_boot_flasher(void);

#ifdef __cplusplus
}
#endif
