// The C6 player's flash erase pauses once per stretch of drawing instead of once per cache miss
// (#867): lm_one_pause.c.
#pragma once
#include "esp_flash.h"

#ifdef __cplusplus
extern "C" {
#endif

// Once at boot, right after auto-suspend was turned on, before any other flash operation.
void lm_one_pause_install(esp_flash_t *chip);
// From the 1 kHz tick interrupt, before anything there can read flash: ends a pause that has
// lasted too long (lm_pause.h). In IRAM.
void lm_one_pause_tick(void);

#ifdef __cplusplus
}
#endif
