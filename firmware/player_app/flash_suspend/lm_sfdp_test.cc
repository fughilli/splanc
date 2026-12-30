// Host test for the P4 auto-suspend policy (lm_sfdp.h, #1925): the exact-id allow-list and
// the SFDP checks that tell a GD25Q128E (suspend qualified) from a GD25Q127C/Q128C with the
// same JEDEC id.
#include "firmware/player_app/flash_suspend/lm_sfdp.h"

#include <cassert>
#include <cstdio>
#include <cstring>

namespace {

// The GD25Q127C's published header (datasheet table 7.3): JESD216 v1.0, basic table 9 DWORDs
// at 0x30.
const uint8_t kHdrC[16] = {'S', 'F', 'D', 'P', 0x00, 0x01, 0x01, 0xFF,
                           0x00, 0x00, 0x01, 0x09, 0x30, 0x00, 0x00, 0xFF};

void test_allow_list() {
  const lm_sus_part *p = lm_sus_find(0xC84018);
  assert(p && p->tsus_us == 50 && p->trs_us == 100);
  assert(lm_sus_find(0xC84019) == nullptr);  // GD25Q256E: not (yet) allowed
  assert(lm_sus_find(0x464016) == nullptr);  // the C6's XMC: the C6 path, not this list
  assert(lm_sus_find(0xEF4018) == nullptr);
}

void test_header() {
  uint32_t ptp = 0;
  uint8_t n = 0;
  assert(lm_sfdp_header(kHdrC, &ptp, &n) == LM_SFDP_SHORT_TABLE && n == 9 && ptp == 0x30);
  uint8_t e[16];
  memcpy(e, kHdrC, 16);
  e[5] = 0x06;   // JESD216B
  e[11] = 0x10;  // 16 DWORDs
  assert(lm_sfdp_header(e, &ptp, &n) == LM_SFDP_OK && n == 16 && ptp == 0x30);
  e[0] = 0xFF;
  assert(lm_sfdp_header(e, &ptp, &n) == LM_SFDP_NO_SIGNATURE);
  memcpy(e, kHdrC, 16);
  e[11] = 0x10;
  e[8] = 0xC8;  // a vendor table first
  assert(lm_sfdp_header(e, &ptp, &n) == LM_SFDP_NOT_JEDEC);
}

void test_suspend() {
  uint32_t rs = 0;
  // Supported (bit 31 = 0), erase resume-to-suspend count 1 -> 128 us; 7A 75 7A 75.
  const uint8_t ok[8] = {0x00, 0x00, 0x10, 0x00, 0x7A, 0x75, 0x7A, 0x75};
  assert(lm_sfdp_suspend(ok, &rs) == LM_SFDP_OK && rs == 128);
  const lm_sus_part *p = lm_sus_find(0xC84018);
  assert(lm_sus_trs(p, rs) == 128);  // the table's longer interval wins
  assert(lm_sus_trs(p, 64) == 100);  // the datasheet's 100 us otherwise
  uint8_t no[8];
  memcpy(no, ok, 8);
  no[3] = 0x80;
  assert(lm_sfdp_suspend(no, &rs) == LM_SFDP_NO_SUSPEND);
  memcpy(no, ok, 8);
  no[6] = 0x30;  // another resume opcode
  assert(lm_sfdp_suspend(no, &rs) == LM_SFDP_WRONG_OPCODES);
  memcpy(no, ok, 8);
  no[4] = 0x75, no[5] = 0x7A;  // swapped program suspend/resume
  assert(lm_sfdp_suspend(no, &rs) == LM_SFDP_WRONG_OPCODES);
  memcpy(no, ok, 8);
  no[2] = 0x70;  // count 7 -> 512 us (Microchip SST26's): more than the 8-bit tRS holds
  assert(lm_sfdp_suspend(no, &rs) == LM_SFDP_BAD_INTERVAL && rs == 512);
}

}  // namespace

int main() {
  test_allow_list();
  test_header();
  test_suspend();
  std::puts("lm_sfdp_test: ok");
  return 0;
}
