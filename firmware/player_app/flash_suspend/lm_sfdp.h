// Which flash may run with auto-suspend on the ESP32-P4 (#1925), as pure functions so the
// policy is host-tested (lm_sfdp_test.cc); spi_flash_os_func_app.c reads the chip.
//
// Two checks, both required (an unknown or doubtful chip keeps the stock cache-disabling
// lock, which is safe):
//  1. the exact JEDEC id is on lm_sus_parts (with the datasheet's tSUS / tRS);
//  2. the flash's own SFDP table (JESD216) says it supports suspend/resume with 75h / 7Ah.
//     The JEDEC id alone can't tell parts apart: 0xC84018 is both the GD25Q128E, which
//     Espressif qualifies for auto-suspend ("GD25QxxE series"), and the GD25Q127C/Q128C,
//     which it doesn't. The C series' SFDP basic table is JESD216 v1.0, 9 DWORDs (GD25Q127C
//     datasheet, table 7.3), and the suspend fields (DWORDs 12-13) only exist in tables of
//     16 DWORDs or more (JESD216A and later), so a C-series part can't pass.
#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  uint32_t jedec;   // manufacturer << 16 | device id
  uint8_t tsus_us;  // CS# high to the next command after a suspend (datasheet max; at least it)
  uint8_t trs_us;   // resume to the next suspend (datasheet min; at least it)
} lm_sus_part;

// The P4 boards' flash we accept. GigaDevice 16 MB (GD25Q128E): tSUS max 20 us (50 used,
// IDF's default and the C series' figure), tRS min 100 us (GD25Q128E rev 1.4 AC table).
// Not here: 0xC84019 (GD25Q256E, 32 MB): IDF doesn't list it and it needs 4-byte addresses.
static const lm_sus_part lm_sus_parts[] = {
    {0xC84018u, 50, 100},
};

static inline const lm_sus_part *lm_sus_find(uint32_t jedec) {
  for (size_t i = 0; i < sizeof lm_sus_parts / sizeof lm_sus_parts[0]; i++)
    if (lm_sus_parts[i].jedec == jedec) return &lm_sus_parts[i];
  return NULL;
}

enum {
  LM_SFDP_OK = 0,
  LM_SFDP_NO_SIGNATURE = 1,   // no "SFDP" at address 0
  LM_SFDP_NOT_JEDEC = 2,      // the first parameter header isn't the JEDEC basic table
  LM_SFDP_SHORT_TABLE = 3,    // fewer than 16 DWORDs: no suspend fields (JESD216 v1.0)
  LM_SFDP_NO_SUSPEND = 4,     // DWORD 12 says suspend/resume isn't supported
  LM_SFDP_WRONG_OPCODES = 5,  // DWORD 13 isn't 75h / 7Ah
  LM_SFDP_BAD_INTERVAL = 6,   // the table's resume-to-suspend interval is over 255 us
};

// hdr: the 16 bytes at SFDP address 0 (signature + the first parameter header). On success
// *ptp = the basic table's SFDP address, *dwords = its length.
static inline int lm_sfdp_header(const uint8_t hdr[16], uint32_t *ptp, uint8_t *dwords) {
  if (!(hdr[0] == 'S' && hdr[1] == 'F' && hdr[2] == 'D' && hdr[3] == 'P')) return LM_SFDP_NO_SIGNATURE;
  // First parameter header at 8: ID LSB, minor, major, length (DWORDs), PTP (3 bytes), ID MSB.
  if (hdr[8] != 0x00 || hdr[15] != 0xFF) return LM_SFDP_NOT_JEDEC;
  *dwords = hdr[11];
  *ptp = (uint32_t)hdr[12] | (uint32_t)hdr[13] << 8 | (uint32_t)hdr[14] << 16;
  return *dwords < 16 ? LM_SFDP_SHORT_TABLE : LM_SFDP_OK;
}

// dw: the basic table's DWORDs 12 and 13 (8 bytes, little-endian, read at ptp + 44).
// JESD216A+ (as laid out in e.g. Microchip's SST26 SFDP appendix): DWORD 12 bit 31 =
// suspend/resume supported when 0; bits 23:20 = erase resume-to-suspend interval,
// (n + 1) * 64 us. DWORD 13 bytes 0..3 = program resume, program suspend, (erase) resume,
// (erase) suspend instructions. On success *rs_us = the erase interval.
static inline int lm_sfdp_suspend(const uint8_t dw[8], uint32_t *rs_us) {
  const uint32_t d12 = (uint32_t)dw[0] | (uint32_t)dw[1] << 8 | (uint32_t)dw[2] << 16 | (uint32_t)dw[3] << 24;
  if (d12 & 0x80000000u) return LM_SFDP_NO_SUSPEND;
  if (dw[4] != 0x7A || dw[5] != 0x75 || dw[6] != 0x7A || dw[7] != 0x75) return LM_SFDP_WRONG_OPCODES;
  *rs_us = (((d12 >> 20) & 0xFu) + 1) * 64;
  return *rs_us > 255 ? LM_SFDP_BAD_INTERVAL : LM_SFDP_OK;
}

// The tRS to program: the larger of the datasheet's and the table's (longer is always safe:
// the erase gets more time between suspends).
static inline uint8_t lm_sus_trs(const lm_sus_part *p, uint32_t sfdp_rs_us) {
  return (uint8_t)(sfdp_rs_us > p->trs_us ? sfdp_rs_us : p->trs_us);
}

#ifdef __cplusplus
}
#endif
