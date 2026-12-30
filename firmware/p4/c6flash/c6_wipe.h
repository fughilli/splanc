// Clean a P4 board's C6 before the board is given back (c6migrate "C6 WIPE",
// docs/design/c6-sdio-dfu.md §3.1): erase everything a run can leave behind (settings,
// front end, files, crash dump) and prove by MD5 that it is blank. The C6 is left in its
// flasher; the next P4 player installs its front end from there.
//
// Never erased: the bootloader, the partition table and the flasher. Nothing outside the
// board can reach this C6, so losing one of them needs a wire on the board. c6_wipe_allowed
// refuses their addresses for every single erase, whatever the caller asks for.
//
// Order: otadata first. While it is being erased the front end's slot is still whole, so a
// power cut leaves a C6 that boots the front end or the flasher. Once it is blank the
// bootloader boots the factory app, the flasher, without looking at ota_0: a cut in the
// middle of any later erase doesn't depend on how a bootloader judges a torn image (migrated
// boards keep the factory's bootloader, which isn't built here). The C6 is restarted right
// there, and only if the flasher answers does the wipe go on: up to that point nothing has
// gone that a normal front-end update doesn't erase too.
//
// Pure (no IDF), so the host test runs the same code against a simulated flash.
#pragma once

#include <stdint.h>
#include <string.h>

#define C6_WIPE_SECTOR 0x1000u
#define C6_WIPE_CHUNK 0x10000u  // one erase or MD5 request: well inside the reply timeouts
#define C6_WIPE_FLASH_END 0x400000u

struct C6Range {
  const char* name;
  uint32_t off, len;
};

// partitions_c6_frontend.csv (layout_test compares them).
constexpr C6Range kC6WipeKeep[] = {
    {"bootloader", 0x0, 0x8000},
    {"table", 0x8000, 0x1000},
    {"flasher", 0x10000, 0x60000},
};
constexpr C6Range kC6WipeErase[] = {
    {"otadata", 0xE000, 0x2000},  // first: see above
    {"app0", 0x70000, 0x2A0000},
    {"nvs", 0x9000, 0x5000},
    {"spiffs", 0x310000, 0xE0000},
    {"coredump", 0x3F0000, 0x10000},
};

enum { C6_WIPE_OK = 0, C6_WIPE_REFUSED = -320, C6_WIPE_NOT_BLANK = -321 };

// Whether [off, off+len) may be erased: sector-aligned, inside the flash, and clear of
// everything in kC6WipeKeep.
inline bool c6_wipe_allowed(uint32_t off, uint32_t len) {
  const uint64_t end = (uint64_t)off + len;
  if (len == 0 || off % C6_WIPE_SECTOR || len % C6_WIPE_SECTOR || end > C6_WIPE_FLASH_END) return false;
  for (const C6Range& k : kC6WipeKeep)
    if (off < (uint64_t)k.off + k.len && end > k.off) return false;
  return true;
}

// The session's erase and MD5 (c6dfu_erase, c6dfu_md5), and the MD5 of `len` 0xFF bytes.
// restart_flasher restarts the C6 and waits for its flasher. erase, md5 and restart_flasher
// return 0 or an error, which ends the wipe and is returned.
struct C6WipeOps {
  void* ctx;
  int (*erase)(void* ctx, uint32_t off, uint32_t len);
  int (*md5)(void* ctx, uint32_t off, uint32_t len, uint8_t out[16]);
  void (*blank_md5)(void* ctx, uint32_t len, uint8_t out[16]);
  int (*restart_flasher)(void* ctx);
  void (*done)(void* ctx, const C6Range& r);  // r reads back blank (may be null)
};

inline int c6_wipe_erase(const C6WipeOps& o, uint32_t off, uint32_t len) {
  return c6_wipe_allowed(off, len) ? o.erase(o.ctx, off, len) : C6_WIPE_REFUSED;
}

inline int c6_wipe_is_blank(const C6WipeOps& o, const C6Range& r) {
  for (uint32_t at = 0; at < r.len; at += C6_WIPE_CHUNK) {
    const uint32_t n = r.len - at < C6_WIPE_CHUNK ? r.len - at : C6_WIPE_CHUNK;
    uint8_t have[16], want[16];
    if (const int rc = o.md5(o.ctx, r.off + at, n, have)) return rc;
    o.blank_md5(o.ctx, n, want);
    if (memcmp(have, want, sizeof want) != 0) return C6_WIPE_NOT_BLANK;
  }
  return C6_WIPE_OK;
}

inline int c6_wipe(const C6WipeOps& o) {
  for (const C6Range& r : kC6WipeErase) {
    for (uint32_t at = 0; at < r.len; at += C6_WIPE_CHUNK) {
      const uint32_t n = r.len - at < C6_WIPE_CHUNK ? r.len - at : C6_WIPE_CHUNK;
      if (const int rc = c6_wipe_erase(o, r.off + at, n)) return rc;
    }
    if (const int rc = c6_wipe_is_blank(o, r)) return rc;
    // otadata is blank: see the flasher start from it before anything else goes.
    if (&r == &kC6WipeErase[0])
      if (const int rc = o.restart_flasher(o.ctx)) return rc;
  }
  // Once more over everything, now that all the erases are done.
  for (const C6Range& r : kC6WipeErase) {
    if (const int rc = c6_wipe_is_blank(o, r)) return rc;
    if (o.done) o.done(o.ctx, r);
  }
  return C6_WIPE_OK;
}
