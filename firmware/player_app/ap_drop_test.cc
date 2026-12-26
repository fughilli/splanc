// Host unit tests for ap_drop.h: a deauth / disassoc from our AP with a defined reason acts
// at once when unicast and after a re-check with the AP when group-addressed; a reserved
// reason (a frame damaged on the air: a QoS Null's QoS control, a beacon's TSF) never does.
#include "firmware/player_app/ap_drop.h"

#include <cassert>
#include <cstring>
#include <vector>

#include "rr_case.h"

using lm_join::ap_drop_after_recheck;
using lm_join::ap_drop_check;
using lm_join::ApDrop;

static const uint8_t kUs[6] = {0x40, 0x4c, 0xca, 0x11, 0x22, 0x33};
static const uint8_t kAp[6] = {0x02, 0x42, 0xac, 0x00, 0x00, 0x01};
static const uint8_t kBcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

static std::vector<uint8_t> mgmt(uint8_t fc, const uint8_t *a1, uint16_t reason) {
  std::vector<uint8_t> b(26, 0);
  b[0] = fc;
  memcpy(&b[4], a1, 6);
  memcpy(&b[10], kAp, 6);
  memcpy(&b[16], kAp, 6);
  b[24] = reason & 0xff;
  b[25] = reason >> 8;
  return b;
}

static ApDrop check(const std::vector<uint8_t> &b) { return ap_drop_check(b.data(), uint32_t(b.size())); }

static void test_a_unicast_one_with_a_defined_reason_acts_at_once() {
  assert(check(mgmt(0xc0, kUs, 7)) == ApDrop::kAct);   // class 3 frame from a non-associated STA
  assert(check(mgmt(0xa0, kUs, 8)) == ApDrop::kAct);   // leaving
  assert(check(mgmt(0xc0, kUs, 1)) == ApDrop::kAct);
  assert(check(mgmt(0xa0, kUs, 66)) == ApDrop::kAct);  // the last defined code
}

static void test_a_group_addressed_one_is_rechecked_with_the_ap() {
  assert(check(mgmt(0xc0, kBcast, 3)) == ApDrop::kRecheck);
  assert(check(mgmt(0xa0, kBcast, 3)) == ApDrop::kRecheck);
  static const uint8_t mcast[6] = {0x01, 0x00, 0x5e, 0x00, 0x00, 0x01};
  assert(check(mgmt(0xc0, mcast, 3)) == ApDrop::kRecheck);
  // A router restarting: none of the attempts ACKed, so the lamp drops the link and re-joins.
  assert(ap_drop_after_recheck(false, lm_join::kApRecheckTries));
  assert(ap_drop_after_recheck(false, lm_join::kApRecheckGone));
  // The AP ACKs one, after misses on busy air: still associated (a real drop comes back as a
  // unicast deauth, reason 7).
  assert(!ap_drop_after_recheck(true, lm_join::kApRecheckTries - 1));
  assert(!ap_drop_after_recheck(true, 0));
  // Too few attempts got on the air to say (the TX queue busy): no evidence, stay.
  assert(!ap_drop_after_recheck(false, lm_join::kApRecheckGone - 1));
  assert(!ap_drop_after_recheck(false, 0));
}

static void test_a_damaged_frame_with_a_reserved_reason_does_not() {
  // A QoS Null (0xc8, QoS control 0) with one bit flipped: a deauth with "reason 0", the
  // CI 51180468887 false disconnect.
  std::vector<uint8_t> f = mgmt(0xc8, kUs, 0);
  f[0] = 0xc0;
  assert(check(f) == ApDrop::kBadReason);
  // Our AP's beacon (0x80) one bit from a disassoc: its "reason" is the TSF's low 16 bits.
  f = mgmt(0x80, kBcast, 0x1a40);
  f[0] = 0xa0;
  assert(check(f) == ApDrop::kBadReason);
  assert(check(mgmt(0xa0, kUs, 67)) == ApDrop::kBadReason);
  // Cut short before the reason: nothing to act on.
  f = mgmt(0xc0, kUs, 7);
  assert(ap_drop_check(f.data(), 24) == ApDrop::kBadReason);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "ap_drop",
                      {
                          {"unicast_defined_reason_acts", test_a_unicast_one_with_a_defined_reason_acts_at_once},
                          {"group_addressed_rechecked", test_a_group_addressed_one_is_rechecked_with_the_ap},
                          {"damaged_reserved_reason_ignored", test_a_damaged_frame_with_a_reserved_reason_does_not},
                      });
}
