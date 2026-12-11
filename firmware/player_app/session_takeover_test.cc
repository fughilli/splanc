// Host test for the session takeover policy (session_takeover.h, #444): when a newcomer
// may take over the live wss session, how often the app is asked, and the close sequence.
#include "firmware/player_app/session_takeover.h"

#include <cassert>
#include <cstdio>

using namespace lm_takeover;

namespace {

struct Ask {
  bool busy = false;
  int calls = 0;
  bool operator()() {
    calls++;
    return busy;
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
  not_live_or_closing_is_never_idle();
  the_close_relistens_once_acked_or_after_the_linger();
  the_close_payload_is_code_4001_and_the_reason();
  a_time_sync_ping_is_not_activity_and_control_is();
  a_holder_that_only_pings_goes_idle();
  std::puts("session_takeover_test: ok");
  return 0;
}
