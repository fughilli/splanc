// Flash auto-suspend at run time (spi_flash_os_func_app.c here, desk D-459, PR-41): while
// littlefs erases or programs the flash, code keeps running from it (the flash controller
// suspends the erase for each cache miss and resumes it), so a flash write no longer stalls
// the render task. Off until lm_flash_auto_suspend_enable() succeeds.
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
  LM_FLASH_SUSPEND_ON = 0,
  LM_FLASH_SUSPEND_NO_CHIP = 1,
  LM_FLASH_SUSPEND_OLD_CHIP = 2,
  LM_FLASH_SUSPEND_UNSUPPORTED_FLASH = 3,
  LM_FLASH_SUSPEND_SETUP_FAILED = 4,
  // #2012: the flash stayed busy or suspended after a resume and 1.5 s of waiting.
  LM_FLASH_SUSPEND_FLASH_BUSY = 5,
  // #2012: idle, but a read of a known value (image magic at 0x0, the JEDEC id) disagreed.
  LM_FLASH_SUSPEND_READ_CHECK_FAILED = 6,
};

// What lm_flash_auto_suspend_enable() found before switching auto-suspend on (#2012): the
// status registers before anything was sent and after the resume + wait, how many 20 ms
// cache-off windows the wait took, and the known-value read.
typedef struct {
  uint8_t sr1_before, sr2_before, sr1_after, sr2_after;
  uint16_t windows;
  uint8_t magic;
  uint32_t id;
} lm_flash_settle_t;
const lm_flash_settle_t *lm_flash_settle_report(void);

// Turn auto-suspend on if this chip and flash support it (an ESP32-C6 >= v0.2 with the XMC
// flash of the C6FH4); *chip_id = the flash's JEDEC id. LM_FLASH_SUSPEND_ON, or why not
// (then the stock cache-disabling lock stays).
int lm_flash_auto_suspend_enable(uint32_t *chip_id);
// 1 once enabled.
int lm_flash_auto_suspend_on(void);

#ifdef __cplusplus
}
#endif
