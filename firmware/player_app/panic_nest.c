// A panic while the flash can't be read ends in a clean reset (#2109).
//
// The exception vector (_panic_handler, IRAM) hands every exception and unhandled interrupt to
// two small IRAM stubs, xt_unhandled_exception and panicHandler, which call the panic handler
// proper; that one lies in flash (CONFIG_ESP_PANIC_HANDLER_IRAM is off in the prebuilt SDK, and
// turning it on would cost ~4.5 KB of internal RAM: boot heap, docs/design/flash-auto-suspend.md).
// With the flash unreadable, the handler's first fetch faults, the vector runs again, and the
// chip loops there until a watchdog resets it, with the first exception lost.
//
// The player links with --wrap for both stubs, so the vector calls the two below. The first
// entry notes the exception in RTC memory and goes on to the stock handler. An entry while the
// handler is still running (it faulted: the flash is unreadable) resets the chip at once, as a
// panic. Everything here is IRAM, DRAM, RTC or ROM: no string, no constant in flash
// (cache_off_iram_test checks the linked image).
#include <stdint.h>

#include "esp_attr.h"
#include "esp_system.h"
#include "firmware/player_app/panic_nest.h"

void esp_reset_reason_set_hint(esp_reset_reason_t hint);  // esp_private/system_internal.h (IRAM)
void esp_restart_noos(void) __attribute__((noreturn));    // the same (IRAM)
void __real_xt_unhandled_exception(void *frame);
void __real_panicHandler(void *frame);

// Kept across an OTA-loader stay too (.rtc_noinit.lm_kept.*, ld/esp32c6_iram_to_flash.txt).
__attribute__((section(".rtc_noinit.lm_kept.5_panic"))) lm_panic_note_t lm_panic_note;
static volatile uint32_t s_depth;  // .bss: 0 at every start

// The vector's frame (riscv/vectors.S, RvExcFrame): mepc first; mcause, mtval at 136, 140.
static IRAM_ATTR void enter(const uint32_t *frame) {
  if (s_depth++ == 0) {
    lm_panic_note.mepc = frame[0];
    lm_panic_note.mcause = frame[34];
    lm_panic_note.mtval = frame[35];
    lm_panic_note.nested_mepc = 0;
    lm_panic_note.magic = LM_PANIC_NOTE_FIRST;
    return;
  }
  lm_panic_note.nested_mepc = frame[0];
  lm_panic_note.magic = LM_PANIC_NOTE_NESTED;
  esp_reset_reason_set_hint(ESP_RST_PANIC);
  esp_restart_noos();
}

IRAM_ATTR void __wrap_xt_unhandled_exception(void *frame) {
  enter((const uint32_t *)frame);
  __real_xt_unhandled_exception(frame);
}

IRAM_ATTR void __wrap_panicHandler(void *frame) {
  enter((const uint32_t *)frame);
  __real_panicHandler(frame);
}
