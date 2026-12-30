// Flash auto-suspend at run time (spi_flash_os_func_app.c here, desk D-459, PR-41; the P4:
// #1925): while the flash erases or programs, code keeps running from it (the flash
// controller suspends the erase for each cache miss and resumes it), so a flash write no
// longer stalls the render task. Off until lm_flash_auto_suspend_enable() succeeds.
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
  LM_FLASH_SUSPEND_NO_SFDP = 5,  // the P4: the flash's SFDP table doesn't show suspend support
};

// Turn auto-suspend on if this chip and flash support it; *chip_id = the flash's JEDEC id.
// The C6: an ESP32-C6 >= v0.2 with the XMC flash of the C6FH4. The P4: >= v3.0, an exact id
// on lm_sus_parts (lm_sfdp.h) and an SFDP table that reports suspend/resume with 75h/7Ah.
// LM_FLASH_SUSPEND_ON, or why not (then the stock cache-disabling lock stays).
int lm_flash_auto_suspend_enable(uint32_t *chip_id);
// 1 once enabled.
int lm_flash_auto_suspend_on(void);
// While held, operations disable the cache as the stock lock does (an erase then runs on
// without giving way): the P4 update's cap on a starved erase (#1925). Between operations.
void lm_flash_auto_suspend_hold(int hold);
int lm_flash_auto_suspend_held(void);
// Erase/program suspends since boot (the P4; 0 elsewhere).
uint32_t lm_flash_suspends(void);
// The P4's SFDP verdict (LM_SFDP_*, 0xFF: not read) and the tRS programmed (us).
int lm_flash_sfdp_verdict(uint8_t *trs_us);

#ifdef __cplusplus
}
#endif
