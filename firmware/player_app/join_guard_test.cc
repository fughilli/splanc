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

using lm_join::KeyWatch;

static KeyWatch::Action key_run(KeyWatch &w, uint32_t &now, uint32_t ms) {
  for (uint32_t end = now + ms; now != end;) {
    now += 20;
    const KeyWatch::Action a = w.poll(now);
    if (a != KeyWatch::Action::kWait) return a;
  }
  return KeyWatch::Action::kWait;
}

static void test_a_repeated_association_answer_is_asked_about_at_once() {
  KeyWatch w;
  uint32_t now = 0xffffff00u;  // across the wrap
  const uint32_t t0 = now;
  w.start(now);
  // the seven repeats of the train's stall, a few ms apart
  for (int i = 0; i < 7; i++) {
    now += 4;
    w.on_answer(now, true);
    assert(w.poll(now) == KeyWatch::Action::kWait);
  }
  const uint32_t last = now;
  assert(key_run(w, now, 1000) == KeyWatch::Action::kAssociate && w.was_repeat());
  assert(now - last == lm_join::kKeyRepeatMs);
  // the AP answers and starts the key exchange: nothing more until the restart
  w.on_answer(now + 5, false);
  w.on_key();
  assert(key_run(w, now, 3000) == KeyWatch::Action::kWait);
  // the exchange itself stalls: the restart comes when it always did
  assert(key_run(w, now, 5000) == KeyWatch::Action::kRestart);
  assert(now - t0 > lm_join::kKeyRestartMs && now - t0 <= lm_join::kKeyRestartMs + 20);
}

static void test_a_lost_ack_that_the_ap_got_over_changes_nothing() {
  // one repeat, our second ACK arrives, the key message follows
  KeyWatch w;
  uint32_t now = 1000;
  w.start(now);
  w.on_answer(now + 3, true);
  assert(key_run(w, now, 100) == KeyWatch::Action::kWait);
  w.on_key();
  assert(key_run(w, now, 3800) == KeyWatch::Action::kWait);
}

static void test_silence_after_the_association_is_asked_about_twice() {
  KeyWatch w;
  uint32_t now = 1000;
  w.start(now);
  assert(key_run(w, now, 4000) == KeyWatch::Action::kAssociate && !w.was_repeat());
  assert(now == 1000 + lm_join::kKeySilentMs);
  assert(key_run(w, now, 4000) == KeyWatch::Action::kAssociate);
  assert(now == 1000 + 2 * lm_join::kKeySilentMs);
  assert(key_run(w, now, 4000) == KeyWatch::Action::kRestart);
  assert(now <= 1000 + lm_join::kKeyRestartMs + 20);
  // a slow AP, its first key message after 1.4 s: left alone
  w.start(now);
  assert(key_run(w, now, 1400) == KeyWatch::Action::kWait);
  w.on_key();
  assert(key_run(w, now, 2500) == KeyWatch::Action::kWait);
}

// The one stall of a provoked run (30 restarts with the fault, 31 December), with the times of
// its log: both requests of the attempt were used up, the first while the lamp still couldn't
// acknowledge, the second never confirmed by the AP; the lamp then waited for the restart.
static void test_a_logged_stall_with_an_unconfirmed_request_recovers() {
  KeyWatch w;
  uint32_t now = 6392;
  w.start(now);
  for (; now < 6410; now += 3) w.on_answer(now, true);  // seven repeats
  w.on_answer(now, true);
  assert(key_run(w, now, 1000) == KeyWatch::Action::kAssociate && now <= 6630);  // 6610: confirmed
  w.on_answer(now + 2, false);  // the answer to it, and its repeats: our ACK still doesn't go out
  for (int i = 0; i < 4; i++) w.on_answer(now += 5, true);
  assert(key_run(w, now, 1000) == KeyWatch::Action::kAssociate && now <= 6850);  // 6831
  w.on_lost();                                                                  // "(not ACKed)"
  // The AP is there again: the next request gets the key exchange going, long before 10397.
  assert(key_run(w, now, 5000) == KeyWatch::Action::kAssociate);
  assert(now <= 7070);
  w.on_answer(now + 2, false);
  w.on_key();
  assert(key_run(w, now, 3000) == KeyWatch::Action::kWait);
}

// An AP that never confirms anything: few requests, and the restart comes when it always did.
// One request is up to three sends of at most 113 B at 1 Mb/s (192 us + 8 us a byte), and holds
// the loop for at most 3 * (airtime + 12 ms) (mgmt_send_acked).
static void test_an_ap_that_never_confirms_is_left_to_the_restart() {
  constexpr uint32_t kSends = 3, kAirUs = 192 + 8 * 113, kHoldMs = kSends * (kAirUs + 12000) / 1000 + 1;
  for (const bool answers : {false, true}) {  // silent, or it hears us and repeats its answer
    KeyWatch w;
    const uint32_t t0 = 0xfffff000u;  // across the wrap
    uint32_t now = t0, asks = 0;
    w.start(now);
    if (answers) w.on_answer(now, true);
    while (key_run(w, now, 5000) == KeyWatch::Action::kAssociate) {
      asks++;
      now += kHoldMs;  // the sends, none confirmed
      w.on_lost();
      if (answers) w.on_answer(now, true);
    }
    assert(now - t0 > lm_join::kKeyRestartMs && now - t0 <= lm_join::kKeyRestartMs + 20);
    assert(asks >= lm_join::kKeyAsks && asks <= lm_join::kKeyAsks + lm_join::kKeyLost);
    assert(asks * kSends * kAirUs <= lm_join::kKeyRestartMs * 1000 / 200);  // 0.5 % of the time
  }
  // nor does a request that falls due in the last moment hold the restart back
  KeyWatch w;
  uint32_t now = 1000;
  w.start(now);
  w.on_answer(now + lm_join::kKeyRestartMs - lm_join::kKeySilentMs - 100, false);
  assert(key_run(w, now, 5000) == KeyWatch::Action::kRestart);
}

using lm_join::ApWatch;

// Polls every 20 ms from `from` until something other than kWait, at most `ms`.
static ApWatch::Action run(ApWatch &w, uint32_t &now, uint32_t ms, bool up = true, bool heard = false) {
  for (uint32_t end = now + ms; now != end;) {
    now += 20;
    const ApWatch::Action a = w.poll(now, up, heard);
    if (a != ApWatch::Action::kWait) return a;
  }
  return ApWatch::Action::kWait;
}

static void test_a_vanished_ap_is_lost_after_unanswered_questions() {
  ApWatch w;
  uint32_t now = 0xfffff000u;  // across the wrap
  assert(run(w, now, 60000, true, true) == ApWatch::Action::kWait);
  const uint32_t t0 = now;
  for (uint32_t i = 0; i < lm_join::kApAsks; i++) assert(run(w, now, 7000) == ApWatch::Action::kAsk);
  assert(run(w, now, 7000) == ApWatch::Action::kLost);
  assert(now - t0 == lm_join::kApQuietMs + lm_join::kApAsks * lm_join::kApAskEveryMs);
  // reported once; the next link starts over
  assert(run(w, now, 60000, false) == ApWatch::Action::kWait);
  assert(run(w, now, lm_join::kApQuietMs - 20) == ApWatch::Action::kWait);
}

static void test_an_ap_that_answers_keeps_its_link() {
  ApWatch w;
  uint32_t now = 0;
  for (int i = 0; i < 100; i++) {  // beacons unheard for ten minutes, every question ACKed
    assert(run(w, now, 7000) == ApWatch::Action::kAsk);
    w.on_answer();
  }
  // one frame after four failed questions is as good
  for (uint32_t i = 0; i + 1 < lm_join::kApAsks; i++) assert(run(w, now, 7000) == ApWatch::Action::kAsk);
  now += 20;
  assert(w.poll(now, true, true) == ApWatch::Action::kWait);
  assert(run(w, now, lm_join::kApQuietMs - 20) == ApWatch::Action::kWait);
}

static void test_not_listening_is_not_silence() {
  ApWatch w;
  uint32_t now = 0;
  // a sweep on other channels, and a loop that stood still: neither counts as quiet
  assert(run(w, now, 5000) == ApWatch::Action::kWait);
  assert(run(w, now, 3000, false) == ApWatch::Action::kWait);
  assert(run(w, now, lm_join::kApQuietMs - 20) == ApWatch::Action::kWait);
  now += 30000;
  assert(w.poll(now, true, false) == ApWatch::Action::kWait);
  assert(run(w, now, lm_join::kApQuietMs - 20) == ApWatch::Action::kWait);
}

static void test_a_lost_ap_heard_again_is_scanned_for_at_once() {
  lm_join::ReturnWatch w;
  uint32_t now = 0xffff0000u;  // across the wrap
  assert(!w.poll(now, true, false, true));  // nothing was lost
  assert(w.scan_gap(60000) == 60000);
  w.on_lost(now);
  assert(w.scan_gap(60000) == lm_join::kLostGapMs);
  assert(w.scan_gap(20000) == 20000 && w.scan_gap(300000) == 300000);
  now += 600000;
  assert(!w.poll(now, true, false, false));  // silence
  assert(!w.poll(now, false, false, true));  // a scan is running
  assert(w.poll(now, true, false, true));
  // beaconing on, but the scans don't find our network: few extra ones
  int scans = 0;
  for (uint32_t end = now + 600000; now != end;) {
    now += 100;
    scans += w.poll(now, true, false, true);
  }
  assert(scans >= 10 && scans <= 13);
  now += 60000;
  assert(!w.poll(now, true, true, true));  // joined: done
  assert(!w.poll(now, true, false, true));
  w.on_lost(now);  // the next loss starts over
  assert(w.poll(now, true, false, true));
}

using lm_join::LinkProof;
using lm_join::TsfWatch;

static const uint8_t kAp[6] = {2, 0, 0, 0, 0, 1}, kAp2[6] = {2, 0, 0, 0, 0, 2};

static void test_an_ap_restart_shows_in_its_clock() {
  TsfWatch w;
  for (uint32_t t = 1000; t < 2000; t += 2) assert(!w.on_beacon(kAp, t));
  assert(!w.on_beacon(kAp, 1995));  // jitter
  assert(!w.on_beacon(kAp, 3));     // one beacon behind may be damaged ...
  assert(!w.on_beacon(kAp, 3));     // ... also when it is read twice
  assert(w.on_beacon(kAp, 4));      // the next one confirms it
  assert(!w.on_beacon(kAp, 6));     // reported once
  assert(!w.on_beacon(kAp, 900));
  // a damaged one between good ones, forwards or backwards
  assert(!w.on_beacon(kAp, 5));
  assert(!w.on_beacon(kAp, 902));
  assert(!w.on_beacon(kAp, 6));
  assert(!w.on_beacon(kAp, 904));
  // two damaged ones far apart confirm nothing
  assert(!w.on_beacon(kAp, 10));
  assert(!w.on_beacon(kAp, 10 + lm_join::kTsfConfirm + 1));
  // a new link starts over
  w.reset();
  assert(!w.on_beacon(kAp, 1));
  assert(!w.on_beacon(kAp, 2));
}

static void test_another_ap_has_another_clock() {
  TsfWatch w;
  for (uint32_t t = 9000; t < 9100; t += 2) assert(!w.on_beacon(kAp, t));
  // moved to a second AP of the same network that has run for less long, and back again
  for (uint32_t t = 100; t < 200; t += 2) assert(!w.on_beacon(kAp2, t));
  for (uint32_t t = 9200; t < 9300; t += 2) assert(!w.on_beacon(kAp, t));
  // beacons of both in turn: never two in a row to compare
  for (uint32_t i = 0; i < 100; i++) {
    assert(!w.on_beacon(kAp2, 300 + i));
    assert(!w.on_beacon(kAp, 9400 + i));
  }
  assert(!w.on_beacon(kAp, 5));
  assert(w.on_beacon(kAp, 7));
}

// Polls every 20 ms until something other than kWait, at most `ms`; `answers`: the router
// answers each question at once.
static LinkProof::Action prove(LinkProof &p, uint32_t &now, uint32_t ms, bool answers, bool listening = true,
                               bool can_ask = true, uint32_t *asked = nullptr) {
  for (uint32_t end = now + ms; now != end;) {
    now += 20;
    const LinkProof::Action a = p.poll(now, true, listening, can_ask);
    if (a == LinkProof::Action::kLost) return a;
    if (a == LinkProof::Action::kAsk) {
      if (asked) ++*asked;
      if (answers) {
        p.on_proof(now);
        p.on_router_answer();
      }
    }
  }
  return LinkProof::Action::kWait;
}

static void test_a_quiet_healthy_link_stays() {
  LinkProof p;
  uint32_t now = 0xffff0000u, asked = 0;  // across the wrap
  assert(prove(p, now, 30 * 60000, true, true, true, &asked) == LinkProof::Action::kWait);
  assert(asked >= 80 && asked <= 91);  // one small question every 20 s
}

static void test_an_ap_that_forgot_us_is_left_within_half_a_minute() {
  LinkProof p;
  uint32_t now = 0;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  const uint32_t t0 = now;
  assert(prove(p, now, 60000, false) == LinkProof::Action::kLost);
  assert(now - t0 <= lm_join::kProofQuietMs + (lm_join::kProofAsks + 1) * lm_join::kProofAskEveryMs);
}

static void test_a_restarted_ap_is_asked_at_once() {
  LinkProof p;
  uint32_t now = 0;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  p.on_ap_restart();
  uint32_t t0 = now;
  assert(prove(p, now, 60000, false) == LinkProof::Action::kLost);
  assert(now - t0 <= (lm_join::kProofRestartAsks + 1) * lm_join::kProofAskEveryMs);
  // its clock jumped but it still knows us: the link stays
  LinkProof q;
  assert(prove(q, now, 60000, true) == LinkProof::Action::kWait);
  q.on_ap_restart();
  assert(prove(q, now, 60000, true) == LinkProof::Action::kWait);
}

static void test_a_router_that_never_answers_proves_nothing() {
  LinkProof p;
  uint32_t now = 0, asked = 0;
  assert(prove(p, now, 30 * 60000, false, true, true, &asked) == LinkProof::Action::kWait);
  assert(asked > 0 && asked <= 8 * 30);
  LinkProof q;  // no router address to ask for
  assert(prove(q, now, 30 * 60000, false, true, false) == LinkProof::Action::kWait);
  // the AP's restart is reason enough
  p.on_ap_restart();
  q.on_ap_restart();
  assert(prove(p, now, 1000, false) == LinkProof::Action::kLost);
  assert(prove(q, now, 1000, false, true, false) == LinkProof::Action::kLost);
}

static void test_a_router_that_stops_answering_costs_few_rejoins() {
  // data still flows, the questions are ignored: every decrypted frame is proof
  LinkProof p;
  uint32_t now = 0;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  p.on_proof(now);
  for (int i = 0; i < 200; i++) {
    assert(prove(p, now, 19000, false) == LinkProof::Action::kWait);
    p.on_proof(now);
  }
  // nothing else flows, and after each rejoin it answers once and stops again
  int lost = 0;
  uint32_t last = 0, gap = 0;
  for (const uint32_t end = now + 24 * 3600000u; now < end;) {
    prove(p, now, 10000, true);
    while (now < end && prove(p, now, 10000, false) != LinkProof::Action::kLost) {
    }
    if (now >= end) break;
    if (lost > 0) {
      assert(now - last >= lm_join::kProofGapMs);
      assert(now - last + 60000 >= gap);  // never shorter than the pause before
      gap = now - last;
    }
    last = now;
    lost++;
    p.poll(now += 20, false, true, true);  // joining again
  }
  assert(lost >= 5 && lost <= 32);
  // a restarted AP needs no pause
  prove(p, now, 60000, true);
  p.on_ap_restart();
  assert(prove(p, now, 5000, false) == LinkProof::Action::kLost);
}

static void test_a_new_group_key_changes_nothing() {
  LinkProof p;
  uint32_t now = 0;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  for (int hour = 0; hour < 24; hour++) {
    // group frames every 5 s, then the AP's message with the new key (a unicast frame) ...
    for (int i = 0; i < 360; i++) {
      assert(prove(p, now, 5000, true) == LinkProof::Action::kWait);
      p.on_proof(now);
    }
    p.on_proof(now);
    // ... and if that message was missed, group frames no longer decrypt: the router answers
    assert(prove(p, now, 30 * 60000, true) == LinkProof::Action::kWait);
  }
}

static void test_no_verdict_while_not_listening() {
  LinkProof p;
  uint32_t now = 0;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  // off the channel for minutes, then a loop that stood still: the questions start afresh
  assert(prove(p, now, 300000, false, false) == LinkProof::Action::kWait);
  assert(prove(p, now, (lm_join::kProofAsks - 1) * lm_join::kProofAskEveryMs, false) == LinkProof::Action::kWait);
  now += 5000;
  assert(p.poll(now, true, true, true) == LinkProof::Action::kWait);
  assert(prove(p, now, (lm_join::kProofAsks - 1) * lm_join::kProofAskEveryMs, false) == LinkProof::Action::kWait);
  // a new link knows nothing of the old one's router
  assert(p.poll(now += 20, false, true, true) == LinkProof::Action::kWait);
  assert(prove(p, now, 30 * 60000, false) == LinkProof::Action::kWait);
}

static void test_a_checked_link_is_proven_or_left_within_seconds() {
  uint32_t now = 0xffffe000u;
  LinkProof p;
  assert(prove(p, now, 60000, true) == LinkProof::Action::kWait);
  p.check(now);  // healthy: the first answer ends the check, the link stays
  assert(p.checking());
  assert(prove(p, now, 40, true) == LinkProof::Action::kWait && !p.checking());
  assert(prove(p, now, 30 * 60000, true) == LinkProof::Action::kWait);
  // dead: left within the questions, each time it is asked for, without the growing pauses
  for (int i = 0; i < 3; i++) {
    prove(p, now, 10000, true);
    p.check(now);
    const uint32_t t0 = now;
    assert(prove(p, now, 60000, false) == LinkProof::Action::kLost && !p.checking());
    assert(now - t0 <= (lm_join::kCheckAsks + 1) * lm_join::kProofAskEveryMs);
    p.poll(now += 20, false, true, true);  // joining again
  }
  // a router that never answered, or that we can't ask, is no reason to keep it either
  LinkProof q;
  assert(prove(q, now, 60000, false, true, false) == LinkProof::Action::kWait);
  q.check(now);
  assert(prove(q, now, 60000, false, true, false) == LinkProof::Action::kLost);
  // any other frame with our keys proves the link too
  LinkProof o;
  assert(prove(o, now, 1000, false) == LinkProof::Action::kWait);
  o.check(now);
  assert(prove(o, now, 2000, false) == LinkProof::Action::kWait && o.checking());
  o.on_proof(now);
  assert(!o.checking() && prove(o, now, 2000, false) == LinkProof::Action::kWait);
  // off the channel for a while: no question is wasted there, but the check still ends
  LinkProof r;
  assert(prove(r, now, 60000, true) == LinkProof::Action::kWait);
  r.check(now);
  assert(prove(r, now, 6000, false, false) == LinkProof::Action::kWait && r.checking());
  assert(prove(r, now, 1000, true) == LinkProof::Action::kWait && !r.checking());
  r.check(now);
  const uint32_t t0 = now;
  assert(prove(r, now, 60000, false, false) == LinkProof::Action::kLost);
  assert(now - t0 <= lm_join::kCheckMaxMs + 20);
  // asked for before the first pass of a new link, and forgotten when the link goes
  LinkProof n;
  n.check(now);
  assert(prove(n, now, 100, true) == LinkProof::Action::kWait && !n.checking());
  n.check(now);
  n.poll(now += 20, false, true, true);
  assert(!n.checking());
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
                          {"a_repeated_association_answer_is_asked_about_at_once",
                           test_a_repeated_association_answer_is_asked_about_at_once},
                          {"a_lost_ack_that_the_ap_got_over_changes_nothing",
                           test_a_lost_ack_that_the_ap_got_over_changes_nothing},
                          {"silence_after_the_association_is_asked_about_twice",
                           test_silence_after_the_association_is_asked_about_twice},
                          {"a_logged_stall_with_an_unconfirmed_request_recovers",
                           test_a_logged_stall_with_an_unconfirmed_request_recovers},
                          {"an_ap_that_never_confirms_is_left_to_the_restart",
                           test_an_ap_that_never_confirms_is_left_to_the_restart},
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
                          {"a_vanished_ap_is_lost_after_unanswered_questions",
                           test_a_vanished_ap_is_lost_after_unanswered_questions},
                          {"an_ap_that_answers_keeps_its_link", test_an_ap_that_answers_keeps_its_link},
                          {"not_listening_is_not_silence", test_not_listening_is_not_silence},
                          {"a_lost_ap_heard_again_is_scanned_for_at_once",
                           test_a_lost_ap_heard_again_is_scanned_for_at_once},
                          {"an_ap_restart_shows_in_its_clock", test_an_ap_restart_shows_in_its_clock},
                          {"another_ap_has_another_clock", test_another_ap_has_another_clock},
                          {"a_router_that_stops_answering_costs_few_rejoins",
                           test_a_router_that_stops_answering_costs_few_rejoins},
                          {"a_new_group_key_changes_nothing", test_a_new_group_key_changes_nothing},
                          {"a_quiet_healthy_link_stays", test_a_quiet_healthy_link_stays},
                          {"an_ap_that_forgot_us_is_left_within_half_a_minute",
                           test_an_ap_that_forgot_us_is_left_within_half_a_minute},
                          {"a_restarted_ap_is_asked_at_once", test_a_restarted_ap_is_asked_at_once},
                          {"a_router_that_never_answers_proves_nothing",
                           test_a_router_that_never_answers_proves_nothing},
                          {"no_verdict_while_not_listening", test_no_verdict_while_not_listening},
                          {"a_checked_link_is_proven_or_left_within_seconds",
                           test_a_checked_link_is_proven_or_left_within_seconds},
                      });
}
