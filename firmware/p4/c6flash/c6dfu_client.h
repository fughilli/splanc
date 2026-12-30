// The P4's side of the C6 flasher (docs/design/c6-sdio-dfu.md §3): open SDIO to the
// flasher app, and write bundle images through it (c6dfu_proto.h over link frames).
//
// One session at a time, and only while nothing else has the SDMMC host (the player's link
// closes it first). Every call logs through `log` (printf-like, may be null).
#pragma once

#include <stdint.h>

#include "firmware/p4/c6flash/c6_flasher.h"

enum {
  C6DFU_R_OK = 0,
  C6DFU_R_NO_FLASHER = -300,  // nothing on SDIO said HELLO with LK_FE_FLASHER in time
  C6DFU_R_NO_REPLY = -301,    // the flasher stopped answering
  C6DFU_R_REFUSED = -302,     // the flasher refused a request (its status is logged)
  C6DFU_R_VERIFY = -303,      // written, but the MD5 read back differs
  C6DFU_R_NO_MEM = -304,
  C6DFU_R_LAYOUT = -305,      // the flasher isn't running on the layout this step needs
  C6DFU_R_BUNDLE = -306,      // the bundle lacks an image or is corrupt
};

typedef int (*C6Log)(const char* fmt, ...);

struct C6DfuInfo {
  uint32_t run_off, run_len, flash_size;
  uint8_t layout;  // C6DFU_LAYOUT_*
};

// Hold SDIO D2 low, pulse EN, keep holding long enough for the front end's boot check (or
// the stuck app's) to see it, then let go. The C6 restarts into the flasher, if it has one.
// Step-by-step SDIO trace on the console (bench: c6migrate "C6 TRACE").
extern bool c6dfu_trace;

void c6dfu_strap_reset(const C6Pins& pins);

// Open SDIO and wait for the flasher's HELLO, then ask its INFO. Up to `timeout_ms` (card
// init is retried: the flasher's slave comes up a moment after it boots).
int c6dfu_open(const C6Pins& pins, int timeout_ms, C6DfuInfo* info, C6Log log);
void c6dfu_close();

// Lend the session its SDIO buffers (internal, DMA-capable): a frame for sending (at least
// LK_HEADER + LK_MTU) and the receive stream (at least 3 frames). The player lends its link's
// own, idle while the link is down, so a C6 update allocates nothing in internal RAM
// (firmware-v1.19.0: allocations in the middle of a big fixture's boot fragmented it).
// Null (or too small) hands them back: later sessions allocate their own once.
void c6dfu_lend_buffers(uint8_t* tx, size_t tx_cap, uint8_t* rx, size_t rx_cap);

// Open SDIO and read the first HELLO from whatever runs (front end or flasher): its
// LK_FE_* features and image SHA. The host stays open on success (c6dfu_close).
int c6dfu_hello(const C6Pins& pins, int timeout_ms, uint8_t* features, uint8_t sha[32], C6Log log);
// Ask the running front end (LK_FE_DFU in its HELLO) to restart into the flasher
// (LK_OP_DFU). C6DFU_R_OK also when the flasher already runs.
int c6dfu_ask_frontend(const C6Pins& pins, int timeout_ms, C6Log log);
// Get the flasher running and open it: ask the front end, else the D2 strap across a reset
// (a stuck front end). The bench's way in; the player asks on its own link.
int c6dfu_enter(const C6Pins& pins, C6DfuInfo* info, C6Log log);

int c6dfu_erase(uint32_t off, uint32_t len, C6Log log);
// The C6 flash's MD5 over [off, off+len) / one WRITE request (<= C6DFU_WRITE_MAX bytes, erased
// flash): the open session's raw requests, for bench diagnostics (c6migrate "C6 PEEK").
int c6dfu_md5(uint32_t off, uint32_t len, uint8_t out[16], C6Log log);
int c6dfu_write(uint32_t off, const uint8_t* data, uint32_t len, C6Log log);
// Write `size` bytes at `off` unless the MD5 there already matches `md5`: erase, write,
// read back. *skipped (may be null) says it was already in place.
int c6dfu_write_image(uint32_t off, const uint8_t* data, uint32_t size, const uint8_t md5[16], bool* skipped,
                      C6Log log);
// Ask for the next boot (C6DFU_BOOT_*). The flasher restarts once it has replied, and the
// session is closed.
int c6dfu_boot(uint8_t mode, C6Log log);

// One bundle image inflated into a fresh PSRAM buffer (free() it), with its MD5.
uint8_t* c6_bundle_inflate(const C6Bundle& b, uint32_t offset, uint32_t* size, const uint8_t** md5);

// The whole regular update (the player's DFU, §2): with the flasher running on our layout
// (open it first: c6dfu_open), write the bundle's images that live above the flasher's
// boot sectors and outside its own slot (the front end), then boot ota_0.
int c6dfu_install(const C6Bundle& bundle, C6Log log);
