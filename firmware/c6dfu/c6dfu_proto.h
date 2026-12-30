// The P4 <-> C6 flasher protocol (docs/design/c6-sdio-dfu.md §3): requests and replies
// carried in LK_LINK frames (firmware/p4/link/link_codec.h) whose op byte is LK_OP_FLASH,
// over the same SDIO link the front end uses. Pure C, no platform code: the C6 flasher
// app, the P4's client and the host test share it.
//
//   request  (P4 -> C6): LK_OP_FLASH, cmd, tag, then the command's arguments (u32 LE)
//   reply    (C6 -> P4): LK_OP_FLASH, cmd | C6DFU_REPLY, tag, status, then its data
//
// One request is in flight at a time: the P4 waits for each reply (it is the flow
// control: a write is acknowledged once it is in flash).
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "firmware/p4/link/link_codec.h"

#ifdef __cplusplus
extern "C" {
#endif

enum {
  // Reply: run_off u32, run_len u32 (the partition the flasher runs from: never
  // writable), flash_size u32, layout u8 (C6DFU_LAYOUT_*).
  C6DFU_INFO = 1,
  // off u32, len u32: erase. Both multiples of C6DFU_SECTOR.
  C6DFU_ERASE = 2,
  // off u32, then up to C6DFU_WRITE_MAX bytes: write them there (already erased).
  C6DFU_WRITE = 3,
  // off u32, len u32. Reply: the MD5 of those bytes (16).
  C6DFU_MD5 = 4,
  // mode u8 (C6DFU_BOOT_*): reply, then restart into it.
  C6DFU_BOOT = 5,
};
enum { C6DFU_REPLY = 0x80 };

enum {
  C6DFU_OK = 0,
  C6DFU_BAD_ARGS = 1,          // malformed, unaligned or past the end of flash
  C6DFU_OVERLAPS_RUNNING = 2,  // would touch the flasher's own image
  C6DFU_FLASH_ERR = 3,
  C6DFU_NO_TARGET = 4,  // BOOT: nothing valid to boot there
  C6DFU_UNKNOWN = 5,
};

enum {
  C6DFU_BOOT_OTA0 = 1,     // the front end (ota_0); the bootloader checks it, else back here
  C6DFU_BOOT_FLASHER = 2,  // this app again (erase otadata: the factory slot boots)
  C6DFU_BOOT_BACK = 3,     // the app it was installed over (migration abort: ESP-Hosted)
  C6DFU_BOOT_RESTART = 4,  // just restart (the partition table on flash changed)
};

enum {
  C6DFU_LAYOUT_OURS = 1,     // running from the factory slot "flasher" of our table
  C6DFU_LAYOUT_FOREIGN = 2,  // installed into someone else's OTA slot (ESP-Hosted's)
};

#define C6DFU_SECTOR 4096u
#define C6DFU_WRITE_MAX 4000u
#define C6DFU_REQ_HDR 3u    // op, cmd, tag
#define C6DFU_REPLY_HDR 4u  // op, cmd | REPLY, tag, status
#define C6DFU_INFO_LEN 13u
// The factory app label the flasher is installed under in our table (partitions_c6_frontend.csv).
#define C6DFU_FLASHER_LABEL "flasher"

typedef struct {
  uint8_t cmd, tag;
  uint32_t off, len;    // ERASE, MD5; WRITE: off and the data length
  const uint8_t *data;  // WRITE
  uint8_t mode;         // BOOT
} c6dfu_req;

static inline void c6dfu_put32(uint8_t *p, uint32_t v) {
  p[0] = (uint8_t)v;
  p[1] = (uint8_t)(v >> 8);
  p[2] = (uint8_t)(v >> 16);
  p[3] = (uint8_t)(v >> 24);
}
static inline uint32_t c6dfu_get32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

// A request's bytes (from the op byte on), or 0 when it doesn't fit `cap`.
static inline size_t c6dfu_req_encode(const c6dfu_req *r, uint8_t *out, size_t cap) {
  size_t n = C6DFU_REQ_HDR;
  switch (r->cmd) {
    case C6DFU_INFO: break;
    case C6DFU_ERASE:
    case C6DFU_MD5: n += 8; break;
    case C6DFU_WRITE:
      if (r->len > C6DFU_WRITE_MAX) return 0;
      n += 4 + r->len;
      break;
    case C6DFU_BOOT: n += 1; break;
    default: return 0;
  }
  if (n > cap) return 0;
  out[0] = LK_OP_FLASH;
  out[1] = r->cmd;
  out[2] = r->tag;
  if (r->cmd == C6DFU_ERASE || r->cmd == C6DFU_MD5 || r->cmd == C6DFU_WRITE) c6dfu_put32(out + 3, r->off);
  if (r->cmd == C6DFU_ERASE || r->cmd == C6DFU_MD5) c6dfu_put32(out + 7, r->len);
  if (r->cmd == C6DFU_WRITE) {
    for (uint32_t i = 0; i < r->len; i++) out[7 + i] = r->data[i];
  }
  if (r->cmd == C6DFU_BOOT) out[3] = r->mode;
  return n;
}

// Parse a request (from the op byte on). 1 on success; 0 for anything malformed.
static inline int c6dfu_req_decode(const uint8_t *p, size_t n, c6dfu_req *r) {
  if (n < C6DFU_REQ_HDR || p[0] != LK_OP_FLASH || (p[1] & C6DFU_REPLY)) return 0;
  r->cmd = p[1];
  r->tag = p[2];
  r->off = r->len = 0;
  r->data = 0;
  r->mode = 0;
  switch (r->cmd) {
    case C6DFU_INFO: return n == C6DFU_REQ_HDR;
    case C6DFU_ERASE:
    case C6DFU_MD5:
      if (n != C6DFU_REQ_HDR + 8) return 0;
      r->off = c6dfu_get32(p + 3);
      r->len = c6dfu_get32(p + 7);
      return 1;
    case C6DFU_WRITE:
      if (n < C6DFU_REQ_HDR + 4 + 1 || n > C6DFU_REQ_HDR + 4 + C6DFU_WRITE_MAX) return 0;
      r->off = c6dfu_get32(p + 3);
      r->len = (uint32_t)(n - C6DFU_REQ_HDR - 4);
      r->data = p + 7;
      return 1;
    case C6DFU_BOOT:
      if (n != C6DFU_REQ_HDR + 1) return 0;
      r->mode = p[3];
      return 1;
    default: return 1;  // well-formed but unknown: answered C6DFU_UNKNOWN
  }
}

static inline size_t c6dfu_reply_encode(uint8_t cmd, uint8_t tag, uint8_t status, const uint8_t *data, size_t n,
                                        uint8_t *out, size_t cap) {
  if (C6DFU_REPLY_HDR + n > cap) return 0;
  out[0] = LK_OP_FLASH;
  out[1] = (uint8_t)(cmd | C6DFU_REPLY);
  out[2] = tag;
  out[3] = status;
  for (size_t i = 0; i < n; i++) out[C6DFU_REPLY_HDR + i] = data[i];
  return C6DFU_REPLY_HDR + n;
}

static inline int c6dfu_reply_decode(const uint8_t *p, size_t n, uint8_t *cmd, uint8_t *tag, uint8_t *status,
                                     const uint8_t **data, size_t *data_len) {
  if (n < C6DFU_REPLY_HDR || p[0] != LK_OP_FLASH || !(p[1] & C6DFU_REPLY)) return 0;
  *cmd = (uint8_t)(p[1] & ~C6DFU_REPLY);
  *tag = p[2];
  *status = p[3];
  *data = p + C6DFU_REPLY_HDR;
  *data_len = n - C6DFU_REPLY_HDR;
  return 1;
}

// Whether ERASE / WRITE / MD5 may touch [off, off + len): C6DFU_OK or the status to refuse
// with. Nothing writes over the running image (run_off, run_len): the flasher would
// execute half-erased code.
static inline uint8_t c6dfu_check_range(uint8_t cmd, uint32_t off, uint32_t len, uint32_t flash_size,
                                        uint32_t run_off, uint32_t run_len) {
  const uint64_t end = (uint64_t)off + len;
  if (len == 0 || end > flash_size) return C6DFU_BAD_ARGS;
  if (cmd == C6DFU_MD5) return C6DFU_OK;
  if (cmd == C6DFU_ERASE && (off % C6DFU_SECTOR || len % C6DFU_SECTOR)) return C6DFU_BAD_ARGS;
  if (cmd == C6DFU_WRITE && len > C6DFU_WRITE_MAX) return C6DFU_BAD_ARGS;
  if (cmd != C6DFU_ERASE && cmd != C6DFU_WRITE) return C6DFU_BAD_ARGS;
  if (end > run_off && (uint64_t)run_off + run_len > off) return C6DFU_OVERLAPS_RUNNING;
  return C6DFU_OK;
}

#ifdef __cplusplus
}
#endif
