// Flash the on-board ESP32-C6 from the P4 over SDIO (docs/design/p4-c6-split.md §5.1,
// docs/design/c6-sdio-dfu.md).
//
// The C6 ROM's SDIO downloader only loads RAM and jumps (the SIP protocol), so the P4
// uploads Espressif's flasher stub (esp-flasher-stub, pinned) through it and then drives
// the stub with esptool commands over the SDIO packet registers. The images come from a
// bundle built by c6_bundle.py, zlib-compressed, each checked by MD5 after writing; an
// image whose region already holds it (by MD5) is not written at all, so the bootloader and
// partition table are written only when they change.
//
// Getting the C6 into its ROM downloader needs no IO9 bodge (c6-sdio-dfu.md §1.2): our C6
// images enter it themselves, on LK_OP_DFU or when the P4 holds SDIO D2 low across a reset.
// The SDIO pins are slot 1 through the GPIO matrix. The SDMMC host must be free.
#pragma once

#include <stddef.h>
#include <stdint.h>

struct C6Pins {
  int en;    // C6 EN (CHIP_PU), active high
  int boot;  // C6 IO9 if a bodge wire brings it to the P4 (low at reset = ROM downloader), else -1
  int clk, cmd, d0, d1, d2, d3;  // P4 GPIOs of the SDIO slot; d2 doubles as the DFU strap
};

// The Waveshare ESP32-P4-WIFI6 / Espressif P4 boards: EN on GPIO54, SDIO slot 1 on
// 18/19/14..17. GPIO4 is where older bring-up boards jumpered the C6's IO9 (pad 4 of J2): it
// is still driven low during a strap reset so a C6 that predates the strap check (an old
// front end, a blank C6) is caught on boards that have the wire. Bodge-free boards don't
// need it: GPIO4 is then an unconnected header pin.
constexpr C6Pins kWaveshareP4Wifi6 = {54, 4, 18, 19, 14, 15, 16, 17};

// A c6_bundle.py blob: its images and the app's ELF SHA-256.
struct C6Bundle {
  const uint8_t* data;
  size_t len;
};

// The app ELF SHA-256 the bundle carries (32 bytes), or nullptr if it isn't a bundle.
const uint8_t* c6_bundle_app_sha(const C6Bundle& b);

// The image the bundle writes at `offset` (uncompressed size, zlib stream), or false.
bool c6_bundle_image(const C6Bundle& b, uint32_t offset, uint32_t* size, const uint8_t** z, uint32_t* zsize);

// How the C6 gets to its ROM downloader for c6_flash.
enum C6Enter {
  // Hold SDIO D2 (and the IO9 bodge pin) low, pulse EN, keep holding 1.5 s: our front end's
  // boot check or the rescue app sees the strap; a bodged board's ROM sees IO9.
  C6_ENTER_STRAP,
  // Hold SDIO D2 low without a reset: the rescue app, just installed through ESP-Hosted and
  // running, is waiting for it (c6-sdio-dfu.md §5.2). Avoids a reset, which the factory
  // bootloader could answer with a rollback.
  C6_ENTER_STRAP_HOLD,
  // The front end was just sent LK_OP_DFU and is resetting into the ROM by itself.
  C6_ENTER_COMMANDED,
};

// c6_flash's results. Negative = failed; the "no downloader" ones mean the C6 never reached
// its ROM downloader (or isn't listening on SDIO there), so nothing was written.
enum {
  C6_FLASH_OK = 0,
  C6_FLASH_NO_CARD = -3,      // no SDIO answer
  C6_FLASH_NO_LINK = -4,      // card, but the SLC setup didn't take
  C6_FLASH_NO_SIP = -5,       // the stub upload failed: not the ROM downloader
  C6_FLASH_NO_STUB = -6,      // the stub didn't start: not the ROM downloader
};
inline bool c6_flash_no_downloader(int rc) { return rc <= C6_FLASH_NO_CARD && rc >= C6_FLASH_NO_STUB; }

// Get the C6 into its ROM downloader (`enter`), upload the stub, write and verify every
// image that differs, then reset it into its new firmware (EN pulse: a chip reset, which
// also clears the force-download bit). Progress goes to `log` (printf-like; may be null).
int c6_flash(const C6Pins& pins, const C6Bundle& bundle, C6Enter enter, int (*log)(const char* fmt, ...));

// The one-time migration of a factory C6 (Espressif's ESP-Hosted slave, c6-sdio-dfu.md
// §5.2): install the bundle's rescue image (the one at C6_RESCUE_OFFSET) through
// ESP-Hosted's own OTA, then c6_flash(C6_ENTER_STRAP_HOLD) the whole bundle. Returns 0 when
// the C6 now runs the bundle; C6_MIGRATE_NOT_HOSTED when no ESP-Hosted slave answered;
// another negative on failure (the rescue app hands a C6 that didn't make it back to
// ESP-Hosted on its own).
enum { C6_MIGRATE_NOT_HOSTED = -200 };
constexpr uint32_t C6_RESCUE_OFFSET = 0x10000;  // the app/test slot (partitions_c6_frontend.csv)
int c6_migrate_hosted(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...));

// Whether anything on the C6 answers SDIO card init right now (the ROM downloader, our
// front end, ESP-Hosted). Takes and frees the SDMMC host.
bool c6_card_answers(const C6Pins& pins);

// Reset the C6 into its own firmware (no strap: EN pulsed, D2 and IO9 released).
void c6_reset_normal(const C6Pins& pins);
