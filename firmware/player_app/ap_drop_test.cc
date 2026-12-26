// Host unit tests for ap_drop.h: a deauth / disassoc from our AP is acted on when its FCS
// matches, unicast or broadcast; a frame damaged on the air (one flipped bit, a short PHY
// length, zeroed bytes) is not; with no FCS in the buffer only a defined reason counts.
#include "firmware/player_app/ap_drop.h"

#include <cassert>
#include <cstring>
#include <vector>

#include "rr_case.h"

using lm_join::ApDrop;
using lm_join::ap_drop_check;

static uint32_t crc32(const uint8_t *p, uint32_t n) {
  uint32_t c = 0xffffffffu;
  for (uint32_t i = 0; i < n; i++) {
    c ^= p[i];
    for (int k = 0; k < 8; k++) c = (c >> 1) ^ (0xedb88320u & (0u - (c & 1)));
  }
  return ~c;
}

static const uint8_t kUs[6] = {0x40, 0x4c, 0xca, 0x11, 0x22, 0x33};
static const uint8_t kAp[6] = {0x02, 0x42, 0xac, 0x00, 0x00, 0x01};

// A frame as the reap hands it up: MPDU, its FCS, then padding to the 4-byte boundary.
struct Frame {
  std::vector<uint8_t> b;
  uint32_t sig_len;
};

static Frame mgmt(uint8_t fc, const uint8_t *a1, uint16_t reason) {
  Frame f;
  f.b.assign(26, 0);
  f.b[0] = fc;
  memcpy(&f.b[4], a1, 6);
  memcpy(&f.b[10], kAp, 6);
  memcpy(&f.b[16], kAp, 6);
  f.b[22] = 0x30;  // sequence
  f.b[24] = reason & 0xff;
  f.b[25] = reason >> 8;
  const uint32_t c = crc32(f.b.data(), 26);
  for (int i = 0; i < 4; i++) f.b.push_back((c >> (8 * i)) & 0xff);
  f.sig_len = uint32_t(f.b.size());  // 30
  while (f.b.size() % 4) f.b.push_back(0);
  return f;
}

static ApDrop check(const Frame &f) {
  return ap_drop_check(f.b.data(), uint32_t(f.b.size()), f.sig_len, crc32);
}

static void test_the_crc_is_the_fcs() {
  // The FCS of "123456789" (the CRC-32 check value).
  assert(crc32(reinterpret_cast<const uint8_t *>("123456789"), 9) == 0xcbf43926u);
}

static void test_a_genuine_deauth_or_disassoc_acts_unicast_and_broadcast() {
  static const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
  assert(check(mgmt(0xc0, kUs, 7)) == ApDrop::kAct);
  assert(check(mgmt(0xa0, kUs, 8)) == ApDrop::kAct);
  // A router restarting deauthenticates everyone at once: still acted on.
  assert(check(mgmt(0xc0, bcast, 3)) == ApDrop::kAct);
  assert(check(mgmt(0xa0, bcast, 3)) == ApDrop::kAct);
  // The FCS decides, not the reason: an AP that sends a reserved code is still obeyed.
  assert(check(mgmt(0xa0, kUs, 0)) == ApDrop::kAct);
}

static void test_a_damaged_frame_does_not() {
  // Our AP's beacon (0x80) with one bit flipped reads as a disassoc: its FCS is the beacon's.
  Frame f = mgmt(0x80, kUs, 0x1234);
  f.b[0] = 0xa0;
  assert(check(f) == ApDrop::kDamaged);
  // A QoS Null (0xc8, QoS control 0) one bit from a deauth: "reason 0".
  f = mgmt(0xc8, kUs, 0);
  f.b[0] = 0xc0;
  assert(check(f) == ApDrop::kDamaged);
  // A genuine deauth damaged after its header: zeroed bytes, a flipped reason bit.
  f = mgmt(0xc0, kUs, 7);
  f.b[24] = 0;
  assert(check(f) == ApDrop::kDamaged);
  f = mgmt(0xc0, kUs, 7);
  f.b[12] ^= 0x10;
  assert(check(f) == ApDrop::kDamaged);
  // A short PHY length (#1793's control): the MPDU ends 4 bytes early, the "FCS" is data.
  f = mgmt(0xc0, kUs, 7);
  f.sig_len -= 4;
  assert(check(f) == ApDrop::kDamaged);
  f.b.push_back(0);
  f.b.push_back(0);
  f.b.push_back(0);
  f.b.push_back(0);
  f.sig_len = 30;
  f.b[29] ^= 1;  // the FCS itself hit
  assert(check(f) == ApDrop::kDamaged);
}

static void test_without_the_fcs_only_a_defined_reason_counts() {
  Frame f = mgmt(0xc0, kUs, 7);
  f.sig_len = 0;  // unknown
  assert(check(f) == ApDrop::kAct);
  f = mgmt(0xa0, kUs, 0);
  f.sig_len = 0;
  assert(check(f) == ApDrop::kBadReason);
  f = mgmt(0xa0, kUs, 4096 + 300);  // a beacon timestamp's low bits
  f.sig_len = 64;                    // past the buffer: the FCS is not in it
  assert(check(f) == ApDrop::kBadReason);
  // Shorter than a reason field: nothing to go on.
  f = mgmt(0xc0, kUs, 7);
  assert(ap_drop_check(f.b.data(), 24, 0, crc32) == ApDrop::kBadReason);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "ap_drop",
                       {
                           {"the_crc_is_the_fcs", test_the_crc_is_the_fcs},
                           {"a_genuine_deauth_or_disassoc_acts_unicast_and_broadcast",
                            test_a_genuine_deauth_or_disassoc_acts_unicast_and_broadcast},
                           {"a_damaged_frame_does_not", test_a_damaged_frame_does_not},
                           {"without_the_fcs_only_a_defined_reason_counts",
                            test_without_the_fcs_only_a_defined_reason_counts},
                       });
}
