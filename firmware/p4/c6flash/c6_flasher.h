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
// This ROM path needs the IO9 bodge wire: the C6 ROM starts its SDIO downloader only for
// the GPIO9 strap (c6-sdio-dfu.md §7). Bodge-free boards go through our flasher app instead
// (c6dfu_client.h); this path stays for boards with the wire and for their one-time move to
// the flasher layout. The SDIO pins are slot 1 through the GPIO matrix. The SDMMC host must
// be free.
#pragma once

#include <stddef.h>
#include <stdint.h>

struct C6Pins {
  int en;    // C6 EN (CHIP_PU), active high
  int boot;  // C6 IO9 if a bodge wire brings it to the P4 (low at reset = ROM downloader), else -1
  int clk, cmd, d0, d1, d2, d3;  // P4 GPIOs of the SDIO slot; d2 doubles as the DFU strap
};

// The Waveshare ESP32-P4-WIFI6 / Espressif P4 boards: EN on GPIO54, SDIO slot 1 on
// 18/19/14..17. GPIO4 is where bring-up boards jumpered the C6's IO9 (pad 4 of J2); on a
// bodge-free board it is an unconnected header pin, and c6_flash simply finds no ROM.
constexpr C6Pins kWaveshareP4Wifi6 = {54, -1, 18, 19, 14, 15, 16, 17};
// The same board with the bodge wire (C6 IO9 -> P4 GPIO4): only c6migrate's "C6 BRINGUP".
constexpr C6Pins kWaveshareP4Wifi6Bodged = {54, 4, 18, 19, 14, 15, 16, 17};

// A c6_bundle.py blob: its images and the app's ELF SHA-256.
struct C6Bundle {
  const uint8_t* data;
  size_t len;
};

// The app ELF SHA-256 the bundle carries (32 bytes), or nullptr if it isn't a bundle, or one
// packed in a way this firmware doesn't know (c6_bundle_format.h).
const uint8_t* c6_bundle_app_sha(const C6Bundle& b);

// The unpacked size of the image the bundle writes at `offset`, or false.
bool c6_bundle_image(const C6Bundle& b, uint32_t offset, uint32_t* size);
// Its images in write order: how many, the i-th one's offset, an offset's MD5 (16 bytes).
uint32_t c6_bundle_count(const C6Bundle& b);
uint32_t c6_bundle_offset(const C6Bundle& b, uint32_t i);
bool c6_bundle_md5(const C6Bundle& b, uint32_t offset, const uint8_t** md5);
// That image unpacked into PSRAM (c6_unpack_free() it), after `gap` unused bytes, and its MD5,
// which it has been checked against. nullptr: no such image, no memory, or it is damaged.
uint8_t* c6_bundle_inflate(const C6Bundle& b, uint32_t offset, uint32_t* size, const uint8_t** md5, size_t gap = 0);
void c6_unpack_free(uint8_t* p);
// Unpacking needs one big block. c6_unpack_need: how big for this bundle's front end, on any
// path. c6_unpack_lend: use the caller's block from now on instead of allocating (nullptr, 0:
// allocate again). The caller keeps it until nothing unpacked into it is in use.
size_t c6_unpack_need(const C6Bundle& b);
void c6_unpack_lend(uint8_t* block, size_t cap);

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

// Get the C6 into its ROM downloader (IO9 low across EN: needs pins.boot, the bodge), upload
// the stub, write and verify every image that differs, then reset it into its new firmware
// (EN pulse). Progress goes to `log` (printf-like; may be null).
//
// `dma`, when given (internal, DMA-capable, at least c6_flash_dma_size() bytes), is the
// SDIO bounce buffer: the link's own receive buffer, idle while the link is down. Without
// it c6_flash allocates one and frees it, which on a fixture with a big LED map left
// internal RAM fragmented: the next big allocation failed (firmware-v1.19.0, 1620 LEDs).
// The command staging buffer is in PSRAM. Nothing it allocates outlives the call.
int c6_flash(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...), uint8_t* dma = nullptr,
             size_t dma_cap = 0);
size_t c6_flash_dma_size();

// Bodged boards on the 1.18/1.19 layout (Arduino's huge_app: the front end in app0 at
// 0x10000, no flasher; what firmware-v1.18.x..1.19.x wrote through the ROM path). Through the
// ROM downloader (IO9 strap, so pins.boot), check that the C6's partition table is that
// layout (the MD5 of its entries), then write the bundle's front end (its image at
// C6_APP0_OFFSET) into huge_app's app0 and verify it. Nothing else is touched: the table,
// otadata and the bootloader stay. A cut write leaves app0 torn, and the ROM path (in mask
// ROM) writes it again at the next try. C6_FLASH_WRONG_LAYOUT: another table, nothing written.
enum { C6_FLASH_WRONG_LAYOUT = -30 };
constexpr uint32_t C6_APP0_OFFSET = 0x70000;     // the front end in a bundle (our layout's ota_0)
constexpr uint32_t C6_HUGE_APP_APP0 = 0x10000;   // huge_app's app0 (ota_0)
// The offset of the front end in a bundle: C6_APP0_OFFSET, or 0x10000 in 1.19.3's and older
// ones, which were made for huge_app. 0: it has none.
uint32_t c6_bundle_front_end_offset(const C6Bundle& b);
// `rom_answered`, when given, runs once the ROM and the stub answer, before anything is
// written: the player remembers the wire there, so a cut write is retried at the next boot.
int c6_flash_huge_app(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...),
                      uint8_t* dma = nullptr, size_t dma_cap = 0, void (*rom_answered)() = nullptr);

// Bodged boards only (pins.boot): the ROM downloader and the stub as c6_flash, then erase
// [offset, offset + len) (4 KB-aligned) and reset the C6 into its own firmware. len 0 only
// reports the MD5 of the first 4 KB at `offset` (a probe that the wire works). For a C6 left
// in an app that never serves SDIO: erasing its otadata boots the other app again.
int c6_rom_erase(const C6Pins& pins, uint32_t offset, uint32_t len, int (*log)(const char* fmt, ...));

// The one-time migration of a factory C6 (Espressif's ESP-Hosted slave, c6-sdio-dfu.md §5):
// install the full bundle's flasher (the image at C6_FLASHER_OFFSET) through ESP-Hosted's
// own OTA; from that foreign slot the flasher writes itself into our factory slot and our
// partition table, restarts on our layout and writes the front end. Never called by the
// player: c6migrate's "C6 MIGRATE" only, until the path is proven on hardware. Returns 0
// when the C6 runs the front end; C6_MIGRATE_NOT_HOSTED when no ESP-Hosted slave answered
// (nothing was changed); another negative on failure (logged with what state it left).
enum { C6_MIGRATE_NOT_HOSTED = -200 };
constexpr uint32_t C6_FLASHER_OFFSET = 0x10000;  // the factory slot (partitions_c6_frontend.csv)
int c6_migrate_hosted(const C6Pins& pins, const C6Bundle& bundle, int (*log)(const char* fmt, ...));

// Whether anything on the C6 answers SDIO card init right now (the ROM downloader, our
// front end, ESP-Hosted). Takes and frees the SDMMC host.
bool c6_card_answers(const C6Pins& pins);

// Reset the C6 into its own firmware (no strap: EN pulsed, D2 and IO9 released).
void c6_reset_normal(const C6Pins& pins);
