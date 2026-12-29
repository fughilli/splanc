// Host unit tests for the stable-MAC rejoin guards (join_guard.h).
#include "firmware/player_app/join_guard.h"

#include <cassert>
#include <cstring>

#include "rr_case.h"

using lm_join::AssocWatch;
using lm_join::AuthWatch;
using lm_join::MacStep;

static void test_carry_round_trips_and_rejects_garbage() {
  uint16_t s = 0;
  for (uint16_t v : {0, 1, 2047, 4095}) {
    assert(lm_join::carry_unpack(lm_join::carry_pack(v), &s) && s == v);
  }
  // power-on garbage / a cleared record (WIFI COLD) is not a carry
  assert(!lm_join::carry_unpack(0, &s));
  assert(!lm_join::carry_unpack(0xffffffffu, &s));
  assert(!lm_join::carry_unpack(lm_join::carry_pack(100) ^ 0x00010000u, &s));
  assert(!lm_join::carry_unpack((lm_join::carry_pack(100) & 0xffff0000u) | 0x1064u, &s));
}

static void test_boot_seq_continues_past_a_carry_else_random() {
  // A soft reset: the next boot starts past every number the previous one could have
  // sent after its last save, so an AP still holding that station sees "newer" frames.
  assert(lm_join::boot_seq(true, 1000, 7) == 1000 + lm_join::kCarryMargin);
  assert(lm_join::boot_seq(true, 4000, 7) == (4000 + lm_join::kCarryMargin) % 4096);  // wraps
  // A power cut: no record, a random start (never the old constant 0).
  assert(lm_join::boot_seq(false, 1000, 0x1234) == 0x234);
}

static void test_first_jump_is_half_the_space_then_quarters() {
  assert(lm_join::jumped(100, 0) == 2148);
  assert(lm_join::jumped(3000, 0) == (3000 + 2048) % 4096);
  // An AP that drops anything within half the space behind the last number it saw (L):
  // whatever our start s in that window, the first jump lands outside it.
  for (uint16_t L : {0, 1000, 2047, 4095}) {
    for (uint16_t back : {0, 1, 1000, 2047}) {
      const uint16_t s = (uint16_t)((L - back) & 0x0fff);
      const uint16_t j = lm_join::jumped(s, 0);
      const uint16_t behind = (uint16_t)((L - j) & 0x0fff);  // how far j is behind L
      assert(behind >= 2048);  // i.e. j is in the half "ahead of" L: newer
    }
  }
  // later jumps visit the four quadrants
  uint16_t s = 777;
  int seen = 1 << (s / 1024);
  for (uint32_t n = 1; n < 4; n++) {
    s = lm_join::jumped(s, n);
    seen |= 1 << (s / 1024);
  }
  assert(seen == 0xf);
}

static void test_alternate_mac_is_stable_laa_unicast_and_differs() {
  const uint8_t f[6] = {0x98, 0x88, 0xe0, 0x71, 0x22, 0x6c};
  uint8_t a[6], b[6];
  lm_join::alternate_mac(f, a);
  lm_join::alternate_mac(f, b);
  assert(memcmp(a, b, 6) == 0);                     // stable: the same lease every time
  assert(a[0] == 0x9a && memcmp(a + 1, f + 1, 5) == 0);
  assert((a[0] & 0x02) && !(a[0] & 0x01));          // locally administered, unicast
  const uint8_t laa[6] = {0x02, 0x0c, 0x6a, 1, 2, 3};  // already LAA: still differs
  lm_join::alternate_mac(laa, a);
  assert(memcmp(a, laa, 6) != 0 && !(a[0] & 0x01));
}

static void test_mac_ladder() {
  assert(lm_join::next_step(MacStep::kFactory) == MacStep::kAlternate);
  assert(lm_join::next_step(MacStep::kAlternate) == MacStep::kRandom);
  assert(lm_join::next_step(MacStep::kRandom) == MacStep::kRandom);
}

static void test_answered_auth_never_resends_or_falls_back() {
  AuthWatch w;
  w.on_auth_sent(1000);
  w.on_auth_response();
  w.on_auth_sent(2000);  // a later re-join (assoc stalled): still the same, answered MAC
  assert(!w.resend_due(2000 + lm_join::kResendMs * 10));
  assert(!w.fall_back(2000 + lm_join::kFallbackMs * 2));
  // a new MAC starts unanswered
  w.new_mac();
  w.on_auth_sent(9000);
  assert(w.resend_due(9000 + lm_join::kResendMs));
}

static void test_unanswered_auth_resends_every_period() {
  AuthWatch w;
  w.on_auth_sent(0, true);
  assert(!w.resend_due(lm_join::kResendMs - 1));
  assert(w.resend_due(lm_join::kResendMs));
  assert(!w.resend_due(lm_join::kResendMs + 10));  // rate-limited
  for (uint32_t t = 200; t < 2 * lm_join::kResendMs; t += 200) w.on_auth_sent(t, t % 400 == 0);
  assert(w.resend_due(2 * lm_join::kResendMs));
  assert(w.tries() == 5 && w.acked() == 3);
  assert(w.waited_ms(2 * lm_join::kResendMs) == 2 * lm_join::kResendMs);
}

static void test_falls_back_within_seconds_not_a_minute() {
  // The outage: 60 s of unanswered auth before the old random-MAC fallback.
  assert(lm_join::kFallbackMs <= 3000);
  AuthWatch w;
  w.on_auth_sent(5000);
  assert(!w.fall_back(5000 + lm_join::kFallbackMs - 1));
  assert(w.fall_back(5000 + lm_join::kFallbackMs));
  w.new_mac();
  assert(!w.fall_back(5000 + 3 * lm_join::kFallbackMs));  // the new MAC's own clock
  w.on_auth_sent(20000);
  assert(w.fall_back(20000 + lm_join::kFallbackMs));
}

static void test_rejoin_after_a_silent_drop_resends_goodbye() {
  // mesh_smoke rejoin (merge train 1221-138): joined (auth answered at boot), then the
  // link dropped with no goodbye (wired PROV to another network and back). The AP still
  // held our station and ignored every auth; the latched "answered" suppressed the
  // goodbye resend forever, so the board never rejoined. After a completed join, unanswered
  // auth must re-arm the goodbye, while the MAC (known to the AP) still never falls back.
  AuthWatch w;
  w.on_auth_sent(1000);
  w.on_auth_response();
  w.on_joined();         // 4-way done: link up
  w.on_auth_sent(50000);  // link dropped silently; re-joining the same AP
  assert(!w.resend_due(50000 + lm_join::kResendMs - 1));
  assert(w.resend_due(50000 + lm_join::kResendMs));
  assert(!w.fall_back(50000 + 10 * lm_join::kFallbackMs));  // known MAC: goodbye, not ladder
  // and within one attempt the rig-2 protection holds: answered -> no goodbye mid-assoc
  w.on_auth_response();
  w.on_auth_sent(60000);
  assert(!w.resend_due(60000 + 10 * lm_join::kResendMs));
}

static void test_answered_then_silent_resends_after_the_hold() {
  // #2215: the AP answered, then ignored every auth for over a minute; no goodbye went out.
  AuthWatch w;
  w.on_auth_sent(1000);
  w.on_auth_response();
  for (uint32_t t = 2000; t < 2000 + lm_join::kAnsweredHoldMs; t += 200) {
    w.on_auth_sent(t);
    assert(!w.resend_due(t));
  }
  const uint32_t due = 2000 + lm_join::kAnsweredHoldMs;
  assert(w.resend_due(due));
  assert(!w.resend_due(due + 10));  // rate-limited as before
  assert(w.resend_due(due + lm_join::kResendMs));
  assert(!w.fall_back(due + 10 * lm_join::kFallbackMs));  // a known MAC keeps its address
  // An answer starts the hold again.
  w.on_auth_response();
  w.on_auth_sent(due + 2000);
  assert(!w.resend_due(due + 2000 + lm_join::kAnsweredHoldMs - 1));
  assert(w.resend_due(due + 2000 + lm_join::kAnsweredHoldMs));
}

static void test_reset_keeps_answered() {
  // A new AP/channel restarts the clock but the MAC is still one the AP answered.
  AuthWatch w;
  w.on_auth_sent(0);
  w.on_auth_response();
  w.reset();
  w.on_auth_sent(100);
  assert(w.answered() && !w.fall_back(100 + 10 * lm_join::kFallbackMs));
}

static void test_new_ap_forgets_answered() {
  // Another AP (new credentials, another BSSID) may hold its own stale station for us.
  AuthWatch w;
  w.on_auth_sent(0);
  w.on_auth_response();
  w.new_ap();
  w.on_auth_sent(100);
  assert(!w.answered() && w.resend_due(100 + lm_join::kResendMs));
  assert(w.fall_back(100 + lm_join::kFallbackMs));
}

static void test_wrap_safe() {
  AuthWatch w;
  uint32_t t0 = 0xFFFFF000u;
  w.on_auth_sent(t0);
  assert(w.resend_due(t0 + lm_join::kResendMs));
  assert(w.fall_back(t0 + lm_join::kFallbackMs));
}

static void test_assoc_resends_then_restarts() {
  // The rig-2 churn: assoc unanswered for 1 s -> back to auth, every time. Now the same
  // request is re-sent each second, and the join restarts only after the third.
  AssocWatch a;
  a.start(100);
  assert(a.poll(100 + lm_join::kAssocResendMs - 1) == AssocWatch::Action::kWait);
  assert(a.poll(100 + lm_join::kAssocResendMs) == AssocWatch::Action::kResend);
  assert(a.tries() == 2);
  assert(a.poll(100 + lm_join::kAssocResendMs + 500) == AssocWatch::Action::kWait);
  assert(a.poll(100 + 2 * lm_join::kAssocResendMs) == AssocWatch::Action::kResend);
  assert(a.tries() == 3);
  assert(a.poll(100 + 3 * lm_join::kAssocResendMs - 1) == AssocWatch::Action::kWait);
  assert(a.poll(100 + 3 * lm_join::kAssocResendMs) == AssocWatch::Action::kRestart);
  // a new attempt starts over
  a.start(10000);
  assert(a.poll(10000 + lm_join::kAssocResendMs) == AssocWatch::Action::kResend);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "join_guard",
                      {
                          {"carry_round_trips_and_rejects_garbage", test_carry_round_trips_and_rejects_garbage},
                          {"boot_seq_continues_past_a_carry_else_random",
                           test_boot_seq_continues_past_a_carry_else_random},
                          {"first_jump_is_half_the_space_then_quarters",
                           test_first_jump_is_half_the_space_then_quarters},
                          {"alternate_mac_is_stable_laa_unicast_and_differs",
                           test_alternate_mac_is_stable_laa_unicast_and_differs},
                          {"mac_ladder", test_mac_ladder},
                          {"answered_auth_never_resends_or_falls_back",
                           test_answered_auth_never_resends_or_falls_back},
                          {"unanswered_auth_resends_every_period", test_unanswered_auth_resends_every_period},
                          {"falls_back_within_seconds_not_a_minute", test_falls_back_within_seconds_not_a_minute},
                          {"answered_then_silent_resends_after_the_hold",
                           test_answered_then_silent_resends_after_the_hold},
                          {"reset_keeps_answered", test_reset_keeps_answered},
                          {"rejoin_after_a_silent_drop_resends_goodbye",
                           test_rejoin_after_a_silent_drop_resends_goodbye},
                          {"new_ap_forgets_answered", test_new_ap_forgets_answered},
                          {"wrap_safe", test_wrap_safe},
                          {"assoc_resends_then_restarts", test_assoc_resends_then_restarts},
                      });
}
