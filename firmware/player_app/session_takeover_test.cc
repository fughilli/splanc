// Host test for the session takeover policy (session_takeover.h, #444): when a newcomer
// may take over the live wss session, how often the app is asked, and the close sequence.
#include "firmware/player_app/session_takeover.h"

#include <cassert>
#include <cstdio>

using namespace lm_takeover;

namespace {

struct Ask {
  bool busy = false;
  bool hold = false;  // an upload, an update: never cut
  int calls = 0;
  Busy operator()() {
    calls++;
    return hold ? Busy::kHold : busy ? Busy::kBusy : Busy::kIdle;
  }
};

void a_fresh_session_is_not_idle() {
  Policy p;
  Ask ask;
  p.on_session_start(1000);
  assert(!p.idle(true, 1000, [&] { return ask(); }));
  assert(!p.idle(true, 1000 + kIdleMs - 1, [&] { return ask(); }));
  assert(ask.calls == 0 && "the app is only asked once the client has been quiet");
  assert(p.idle(true, 1000 + kIdleMs, [&] { return ask(); }));
}

void a_client_message_restarts_the_idle_clock() {
  Policy p;
  Ask ask;
  p.on_session_start(0);
  assert(p.idle(true, kIdleMs + 10, [&] { return ask(); }));
  p.on_client_message(kIdleMs + 20);
  assert(!p.idle(true, kIdleMs + 30, [&] { return ask(); }));
  assert(p.idle(true, 2 * kIdleMs + 20, [&] { return ask(); }));
}

void a_busy_app_keeps_its_session_and_is_asked_at_a_bounded_rate() {
  Policy p;
  Ask ask;
  ask.busy = true;  // e.g. a mapping pattern running, an FX-debugger pause
  p.on_session_start(0);
  uint32_t t = kIdleMs;
  for (int i = 0; i < 100; i++, t += 10) assert(!p.idle(true, t, [&] { return ask(); }));
  // 1 s of 10 ms scans: asked about twice, not 100 times.
  assert(ask.calls >= 2 && ask.calls <= 3);
  ask.busy = false;  // it finished
  t += kAskBusyEveryMs;
  assert(p.idle(true, t, [&] { return ask(); }));
}

// A lamp's scans every 100 ms from `from` to `to` with a test pattern lit and a newcomer
// waiting: the transport's keepalive (a ping per kPingEveryMs of quiet), answered or not.
// Returns when the session counted as idle (0 = never).
uint32_t scan(Policy &p, Ask &ask, uint32_t from, uint32_t to, bool answers) {
  uint32_t quiet = from;
  for (uint32_t t = from; t != to; t += 100) {
    if (t - quiet > kPingEveryMs) {
      p.on_ping();
      quiet = t;
      if (answers) p.on_heard(t + 20);
    }
    if (p.idle(true, t, [&] { return ask(); })) return t;
  }
  return 0;
}

void a_frozen_client_loses_a_lit_pattern_after_three_unanswered_pings() {
  Policy p;
  Ask ask;
  ask.busy = true;
  p.on_session_start(1000);
  const uint32_t at = scan(p, ask, 1000, 1000 + 120000, false);
  assert(at >= 1000 + 45000 && "never before three pings went unanswered");
  assert(at <= 1000 + 50000);
}

void a_client_that_answers_keeps_a_lit_pattern_for_30_minutes() {
  Policy p;
  Ask ask;
  ask.busy = true;
  p.on_session_start(0);
  const uint32_t at = scan(p, ask, 0, kBusyMaxMs + 60000, true);
  assert(at >= kBusyMaxMs && at <= kBusyMaxMs + 1000);
}

void a_message_now_and_then_keeps_it_for_good() {
  Policy p;
  Ask ask;
  ask.busy = true;
  p.on_session_start(0);
  // Three hours of capture, the app's own request once a minute, across the 30 min limit.
  for (uint32_t t = 0; t < 3 * 60 * 60000u; t += 60000) {
    assert(scan(p, ask, t, t + 60000, true) == 0);
    p.on_client_message(t + 60000);
    p.on_heard(t + 60000);
  }
}

void one_answer_after_two_missed_pings_starts_over() {
  Policy p;
  Ask ask;
  ask.busy = true;
  p.on_session_start(0);
  assert(scan(p, ask, 0, 44000, false) == 0);  // two pings missed: a phone briefly in the background
  p.on_heard(44000);
  assert(scan(p, ask, 44000, 44000 + 45000, false) == 0 && "three more pings to go");
}

void silence_without_pings_is_not_gone() {
  // The send window was never free, so nothing was asked: silence alone proves nothing.
  Policy p;
  p.on_session_start(0);
  p.on_ping();
  p.on_ping();
  assert(!p.gone(kGoneMs * 4));
  p.on_ping();
  assert(p.gone(kGoneMs * 4));
}

void an_upload_or_update_is_never_taken_over() {
  Policy p;
  Ask ask;
  ask.hold = true;
  p.on_session_start(0);
  assert(scan(p, ask, 0, 2 * kBusyMaxMs, false) == 0);
}

void not_live_or_closing_is_never_idle() {
  Policy p;
  Ask ask;
  p.on_session_start(0);
  assert(!p.idle(false, kIdleMs * 2, [&] { return ask(); }) && "no upgraded session");
  p.begin_close(kIdleMs * 2);
  assert(!p.idle(true, kIdleMs * 3, [&] { return ask(); }) && "already handing it over");
}

void the_close_relistens_once_acked_or_after_the_linger() {
  Policy p;
  assert(!p.should_relisten(5, true, true) && "nothing pending");
  p.begin_close(1000);
  assert(p.closing());
  assert(!p.should_relisten(1100, false, true));
  assert(p.should_relisten(1100, true, true) && "close frames ACKed");
  assert(p.should_relisten(1000 + kCloseLingerMs + 1, false, true) && "linger elapsed");
  assert(p.should_relisten(1001, false, false) && "the slot already closed");
  p.relistened();
  assert(!p.closing());
  p.on_session_start(2000);
  assert(!p.closing());
}

void a_goodbye_without_a_fin_is_overdue_after_the_linger() {
  uint32_t since = 0;
  assert(!goodbye_overdue(since, false, 5000) && since == 0 && "not closing");
  assert(!goodbye_overdue(since, true, 5000) && "the close starts the clock");
  assert(!goodbye_overdue(since, true, 5000 + kGoodbyeLingerMs - 1));
  assert(goodbye_overdue(since, true, 5000 + kGoodbyeLingerMs));
  // The FIN came (or the slot was cleared): the next close gets the whole linger again.
  assert(!goodbye_overdue(since, false, 9000) && since == 0);
  assert(!goodbye_overdue(since, true, 9001));
  assert(!goodbye_overdue(since, true, 9001 + kGoodbyeLingerMs - 1));
}

void a_goodbye_is_timed_across_the_clock_wrap() {
  uint32_t since = 0;
  assert(!goodbye_overdue(since, true, 0xfffffff0u));
  assert(!goodbye_overdue(since, true, 0xfffffff0u + kGoodbyeLingerMs - 1));
  assert(goodbye_overdue(since, true, 0xfffffff0u + kGoodbyeLingerMs));
  since = 0;
  assert(!goodbye_overdue(since, true, 0) && since != 0 && "millis() == 0 still starts it");
}

// ClientMessage frames as the clients encode them: the oneof arm's tag first.
const uint8_t kPing[] = {0x12, 0x09, 0x09, 0, 0, 0, 0, 0, 0, 0xf0, 0x3f};  // time_sync_ping{t0: 1}
const uint8_t kSetUniforms[] = {0xba, 0x01, 0x00};                        // set_uniforms{} (arm 23)
const uint8_t kGetStatus[] = {0x4a, 0x00};                                // get_status{} (arm 9)
const uint8_t kSetPower[] = {0x92, 0x08, 0x00};                           // set_power{} (arm 130)

void a_time_sync_ping_is_not_activity_and_control_is() {
  assert(!counts_as_activity(kPing, sizeof kPing) && "the heartbeat");
  assert(counts_as_activity(kSetUniforms, sizeof kSetUniforms));
  assert(counts_as_activity(kGetStatus, sizeof kGetStatus));
  assert(counts_as_activity(kSetPower, sizeof kSetPower) && "a two-byte tag");
  // Unreadable first tags count (never make a busy session idle by accident).
  assert(counts_as_activity(nullptr, 0));
  const uint8_t truncated[] = {0x92};
  assert(counts_as_activity(truncated, sizeof truncated));
  const uint8_t overlong[] = {0x80, 0x80, 0x80, 0x80, 0x80, 0x12};
  assert(counts_as_activity(overlong, sizeof overlong));
}

// The Dec 5 show: a holder that only heartbeats (a time_sync_ping every 4 s, the agent's
// busy cadence) must still go idle kIdleMs after its last real message, so a newcomer can
// take the lamp over. The transport feeds the clock only what counts_as_activity.
void a_holder_that_only_pings_goes_idle() {
  Policy p;
  Ask ask;
  p.on_session_start(0);
  p.on_client_message(1000);  // a real control message
  uint32_t t = 1000;
  for (; t < 1000 + kIdleMs; t += 4000) {
    if (counts_as_activity(kPing, sizeof kPing)) p.on_client_message(t);
    assert(!p.idle(true, t, [&] { return ask(); }));
  }
  assert(p.idle(true, 1000 + kIdleMs, [&] { return ask(); }) && "pings didn't keep it busy");
  // A real message makes it busy again.
  if (counts_as_activity(kSetUniforms, sizeof kSetUniforms)) p.on_client_message(1000 + kIdleMs + 1);
  assert(!p.idle(true, 1000 + kIdleMs + 2, [&] { return ask(); }));
}

void the_close_payload_is_code_4001_and_the_reason() {
  uint8_t b[64];
  size_t n = close_payload(b, sizeof b);
  assert(n == 2 + strlen(kCloseReason));
  assert(b[0] == 0x0f && b[1] == 0xa1);  // 4001
  assert(memcmp(b + 2, "taken over", 10) == 0);
  assert(close_payload(b, 3) == 0);
}

}  // namespace

int main() {
  a_fresh_session_is_not_idle();
  a_client_message_restarts_the_idle_clock();
  a_busy_app_keeps_its_session_and_is_asked_at_a_bounded_rate();
  a_frozen_client_loses_a_lit_pattern_after_three_unanswered_pings();
  a_client_that_answers_keeps_a_lit_pattern_for_30_minutes();
  a_message_now_and_then_keeps_it_for_good();
  one_answer_after_two_missed_pings_starts_over();
  silence_without_pings_is_not_gone();
  an_upload_or_update_is_never_taken_over();
  not_live_or_closing_is_never_idle();
  the_close_relistens_once_acked_or_after_the_linger();
  a_goodbye_without_a_fin_is_overdue_after_the_linger();
  a_goodbye_is_timed_across_the_clock_wrap();
  the_close_payload_is_code_4001_and_the_reason();
  a_time_sync_ping_is_not_activity_and_control_is();
  a_holder_that_only_pings_goes_idle();
  std::puts("session_takeover_test: ok");
  return 0;
}
