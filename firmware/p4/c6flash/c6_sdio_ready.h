// Bounded wait for the C6's SDIO function 1, before essl_init (rig-5 board B, 2026-12-16).
//
// IDF's essl_sdio_init() enables function 1 and then waits for its ready bit with no time
// limit (it ignores wait_ms). The C6's SDIO hardware answers card init on its own; the ready
// bit comes only once its firmware starts the slave driver. A C6 app that never does (a
// front end that hangs early, the bench's stuck stand-in, anything after a software reset
// that left the SDIO block up) therefore held the P4 inside essl_init for good, before it
// could fall back to the D2 strap. Wait here instead, bounded; call essl_init only on true.
#pragma once

#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <sdmmc_cmd.h>

#ifndef SD_IO_CCCR_FN_ENABLE  // CCCR registers (SDIO spec; sd_protocol_defs.h in IDF)
#define SD_IO_CCCR_FN_ENABLE 0x02
#endif
#ifndef SD_IO_CCCR_FN_READY
#define SD_IO_CCCR_FN_READY 0x03
#endif

// The card's aligned DMA buffer. sdmmc_card_init would allocate one per open
// (SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF) and nothing in IDF frees it: every update of the C6 lost
// 528 B of internal memory. One for the player's link, the flasher client and the ROM path: all
// three run on the loop task (or setup), each only once the one before has closed the bus.
alignas(128) inline uint8_t c6_card_buf[512];

inline bool c6_sdio_fn1_ready(sdmmc_card_t *card, int timeout_ms) {
  constexpr uint8_t kFn1 = 1 << 1;  // CCCR I/O enable / ready bit of function 1
  uint8_t ioe = 0, ior = 0;
  if (sdmmc_io_read_byte(card, 0, SD_IO_CCCR_FN_ENABLE, &ioe) != ESP_OK) return false;
  if (sdmmc_io_write_byte(card, 0, SD_IO_CCCR_FN_ENABLE, ioe | kFn1, &ioe) != ESP_OK) return false;
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  for (;;) {
    if (sdmmc_io_read_byte(card, 0, SD_IO_CCCR_FN_READY, &ior) != ESP_OK) return false;
    if (ior & kFn1) return true;
    if (esp_timer_get_time() >= end) return false;
    vTaskDelay(1);
  }
}
