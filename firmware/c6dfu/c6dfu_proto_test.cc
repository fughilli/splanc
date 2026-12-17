// c6dfu_proto.h: requests and replies round-trip, malformed frames are refused, and no
// erase or write may touch the flasher's own image or run past the end of flash.
#include "firmware/c6dfu/c6dfu_proto.h"

#include <cstring>
#include <vector>

#include "rr_case.h"

namespace {

constexpr uint32_t kFlash = 4u << 20;
constexpr uint32_t kRunOff = 0x10000, kRunLen = 0x60000;  // the flasher's factory slot

// The wire bytes live in the caller's `wire` (a WRITE's decoded data points into them), else
// in a buffer of this function's that outlives the call.
c6dfu_req roundtrip(const c6dfu_req &in, size_t *wire_len = nullptr, std::vector<uint8_t> *wire = nullptr) {
  static std::vector<uint8_t> scratch;
  std::vector<uint8_t> &buf = wire ? *wire : scratch;
  buf.assign(C6DFU_REQ_HDR + 4 + C6DFU_WRITE_MAX, 0);
  const size_t n = c6dfu_req_encode(&in, buf.data(), buf.size());
  if (wire_len) *wire_len = n;
  c6dfu_req out = {};
  if (n == 0 || !c6dfu_req_decode(buf.data(), n, &out)) out.cmd = 0xff;
  return out;
}

}  // namespace

RR_CASE(erase_and_md5_carry_offset_and_length) {
  for (uint8_t cmd : {(uint8_t)C6DFU_ERASE, (uint8_t)C6DFU_MD5}) {
    const c6dfu_req r = roundtrip({cmd, 7, 0x70000, 0x2A0000, nullptr, 0});
    RR_CHECK(r.cmd == cmd);
    RR_CHECK(r.tag == 7);
    RR_CHECK(r.off == 0x70000u);
    RR_CHECK(r.len == 0x2A0000u);
  }
}

RR_CASE(write_carries_its_data) {
  std::vector<uint8_t> data(C6DFU_WRITE_MAX);
  for (size_t i = 0; i < data.size(); i++) data[i] = (uint8_t)(i * 7);
  size_t wire = 0;
  std::vector<uint8_t> bytes;  // r.data points into these
  const c6dfu_req r = roundtrip({C6DFU_WRITE, 1, 0x71000, (uint32_t)data.size(), data.data(), 0}, &wire, &bytes);
  RR_CHECK(wire <= (size_t)LK_MTU);  // one link frame
  RR_CHECK(r.cmd == C6DFU_WRITE);
  RR_CHECK(r.off == 0x71000u);
  RR_CHECK(r.len == data.size());
  RR_CHECK(std::memcmp(r.data, data.data(), data.size()) == 0);
}

RR_CASE(write_past_the_maximum_is_not_encoded) {
  std::vector<uint8_t> data(C6DFU_WRITE_MAX + 1);
  uint8_t buf[2 * C6DFU_WRITE_MAX];
  const c6dfu_req r = {C6DFU_WRITE, 1, 0, (uint32_t)data.size(), data.data(), 0};
  RR_CHECK(c6dfu_req_encode(&r, buf, sizeof buf) == 0u);
}

RR_CASE(boot_and_info_roundtrip) {
  RR_CHECK(roundtrip({C6DFU_BOOT, 3, 0, 0, nullptr, C6DFU_BOOT_BACK}).mode == C6DFU_BOOT_BACK);
  RR_CHECK(roundtrip({C6DFU_INFO, 4, 0, 0, nullptr, 0}).cmd == C6DFU_INFO);
}

RR_CASE(malformed_requests_are_refused) {
  c6dfu_req r;
  const uint8_t wrong_op[] = {LK_OP_HELLO, C6DFU_INFO, 0};
  RR_CHECK(!c6dfu_req_decode(wrong_op, sizeof wrong_op, &r));
  const uint8_t short_erase[] = {LK_OP_FLASH, C6DFU_ERASE, 0, 0, 0, 1, 0};
  RR_CHECK(!c6dfu_req_decode(short_erase, sizeof short_erase, &r));
  const uint8_t empty_write[] = {LK_OP_FLASH, C6DFU_WRITE, 0, 0, 0, 7, 0};
  RR_CHECK(!c6dfu_req_decode(empty_write, sizeof empty_write, &r));
  const uint8_t a_reply[] = {LK_OP_FLASH, C6DFU_INFO | C6DFU_REPLY, 0, 0};
  RR_CHECK(!c6dfu_req_decode(a_reply, sizeof a_reply, &r));
  const uint8_t unknown[] = {LK_OP_FLASH, 0x33, 9};
  RR_CHECK(c6dfu_req_decode(unknown, sizeof unknown, &r));  // answered C6DFU_UNKNOWN
  RR_CHECK(r.cmd == 0x33);
}

RR_CASE(reply_roundtrip) {
  const uint8_t md5[16] = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16};
  uint8_t buf[64];
  const size_t n = c6dfu_reply_encode(C6DFU_MD5, 9, C6DFU_OK, md5, sizeof md5, buf, sizeof buf);
  uint8_t cmd, tag, status;
  const uint8_t *data;
  size_t len;
  RR_CHECK(c6dfu_reply_decode(buf, n, &cmd, &tag, &status, &data, &len));
  RR_CHECK(cmd == C6DFU_MD5);
  RR_CHECK(tag == 9);
  RR_CHECK(status == C6DFU_OK);
  RR_CHECK(len == sizeof md5);
  RR_CHECK(std::memcmp(data, md5, sizeof md5) == 0);
  uint8_t req[8];
  const c6dfu_req r = {C6DFU_INFO, 1, 0, 0, nullptr, 0};
  const size_t rn = c6dfu_req_encode(&r, req, sizeof req);
  RR_CHECK(!c6dfu_reply_decode(req, rn, &cmd, &tag, &status, &data, &len));  // a request is no reply
}

RR_CASE(nothing_touches_the_running_image) {
  // The front end's slot right after the flasher's: fine.
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x70000, 0x2A0000, kFlash, kRunOff, kRunLen) == C6DFU_OK);
  // The bootloader, the table, otadata below it: fine (the migration and the bodge path).
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x0, 0x10000, kFlash, kRunOff, kRunLen) == C6DFU_OK);
  // One sector into either end of the flasher: refused.
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0xF000, 0x2000, kFlash, kRunOff, kRunLen) == C6DFU_OVERLAPS_RUNNING);
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x6F000, 0x1000, kFlash, kRunOff, kRunLen) == C6DFU_OVERLAPS_RUNNING);
  RR_CHECK(c6dfu_check_range(C6DFU_WRITE, 0x6FFFF, 1, kFlash, kRunOff, kRunLen) == C6DFU_OVERLAPS_RUNNING);
  RR_CHECK(c6dfu_check_range(C6DFU_WRITE, 0x70000, 1, kFlash, kRunOff, kRunLen) == C6DFU_OK);
  // Reading it back is fine (the P4 checks what is installed).
  RR_CHECK(c6dfu_check_range(C6DFU_MD5, kRunOff, kRunLen, kFlash, kRunOff, kRunLen) == C6DFU_OK);
}

RR_CASE(ranges_stay_inside_flash_and_aligned) {
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x3F0000, 0x10000, kFlash, kRunOff, kRunLen) == C6DFU_OK);
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x3F0000, 0x20000, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x70800, 0x1000, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x70000, 0x800, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  RR_CHECK(c6dfu_check_range(C6DFU_ERASE, 0x70000, 0, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  // No u32 wrap-around past the end.
  RR_CHECK(c6dfu_check_range(C6DFU_MD5, 0xFFFFF000u, 0x2000, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  RR_CHECK(c6dfu_check_range(C6DFU_WRITE, 0x80000, C6DFU_WRITE_MAX + 1, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
  RR_CHECK(c6dfu_check_range(C6DFU_BOOT, 0x80000, 1, kFlash, kRunOff, kRunLen) == C6DFU_BAD_ARGS);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "c6dfu_proto"); }
