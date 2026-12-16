// Our C6 apps read the flash over SPI1 in DIO, not QIO (docs/design/c6-sdio-dfu.md §5.1).
//
// The C6 SDK we link is Arduino's qio_qspi build: esp_flash reads use quad I/O. That needs the
// flash's QE bit, which only a QIO bootloader sets; the app never does. Espressif's factory
// ESP-Hosted bootloader runs the flash in DIO and leaves QE clear, so under it every
// esp_flash_read() returns garbage (rig-5 board B, 2026-12-16: the flasher's own image at
// 0x190000 read as 0xFF; 0x0 and 0x8000 read the same bytes), while code runs fine (the cache
// uses the bootloader's DIO setup) and erase/program (single-line commands) land. The flasher
// could not verify a write or validate an image, and after the migration the front end's NVS
// and littlefs would read garbage too. DIO works whether or not QE is set; this runs before
// anything reads the flash (Arduino's NVS init, the partition reads).
#include <esp_flash.h>
#include <esp_private/startup_internal.h>

ESP_SYSTEM_INIT_FN(c6dfu_flash_dio, SECONDARY, BIT(0), 100) {
  if (esp_flash_default_chip != nullptr &&
      (esp_flash_default_chip->read_mode == SPI_FLASH_QIO || esp_flash_default_chip->read_mode == SPI_FLASH_QOUT)) {
    esp_flash_default_chip->read_mode = SPI_FLASH_DIO;
  }
  return ESP_OK;
}
