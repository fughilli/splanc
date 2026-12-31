// The P4 + C6 link, both chips' real code over the simulated bus (link_sim.h).
//
// The scenario behind these: an OTA to PixieLamp2 failed with 30 s timeouts and
// "bad_message" replies. A 4 KiB OTA chunk crosses the link as two fragments; with the
// C6's send slots full of OSC and the P4 slow to read, the C6 sent the first fragment,
// gave up on the second, and the P4 decoded the client's next request with that stale
// fragment in front of it.
#include <stdlib.h>
#include <string.h>

#include <algorithm>
#include <random>
#include <string>
#include <vector>

#include "frontend_link.h"
#include "incident_ring.h"
#include "link_sim.h"
#include "firmware/player_app/p4_health.h"
#include "rr_case.h"

// link_transport.cpp's OTA health view (ota_p4.cpp's input) and its image check.
p4h::LinkView link_c6_view();
bool link_c6_current();
bool netstack_leased();
void link_c6_try_again();
bool link_c6_layout_old();  // ota_p4.cpp: may this lamp go back to a firmware before 1.19.4?

namespace {

using Bytes = std::vector<uint8_t>;

// A message of `len` bytes whose content says where it came from (so a splice shows).
Bytes message(size_t len, uint8_t tag) {
  Bytes b(len);
  for (size_t i = 0; i < len; i++) b[i] = (uint8_t)(tag * 31 + i * 7);
  return b;
}

// frontend_forward, as relay_main.cpp calls it; the reply checked against the stand-in
// player's when it answers.
int forward(uint16_t session, const Bytes &m, int timeout_ms) {
  uint8_t out[64];
  const int n = frontend_forward(session, m.data(), m.size(), out, sizeof out, timeout_ms);
  if (n > 0) {
    const Bytes want = linksim::reply_for(m.size());
    if ((size_t)n != want.size() || memcmp(out, want.data(), want.size()) != 0) {
      const unsigned got = n >= 6 ? (unsigned)(out[2] | out[3] << 8 | out[4] << 16 | (unsigned)out[5] << 24) : 0;
      printf("SPLICED: sent %zu B, the P4 answered for a %u B message\n", m.size(), got);
      RR_CHECK(!"the reply is not this message's");
    }
  }
  return n;
}

void osc(int count) {
  for (int i = 0; i < count; i++) {
    const Bytes d = message(64, (uint8_t)(200 + i));
    frontend_link_osc(d.data(), d.size());
  }
}

// The size of an OTA chunk message: 4096 B of image plus its protobuf envelope.
constexpr size_t kOtaChunkMsg = 4096 + 12;

}  // namespace

RR_CASE(boots) {
  RR_CHECK(linksim::boot());
  RR_CHECK(linksim::p4_waiting_calls() > 0);  // the power rhythm counts while the P4 waits
  linksim::run_ms(1000);
  RR_CHECK(frontend_p4_up());
  // The C6 runs the front end this P4 carries: healthy, current.
  const p4h::LinkView v = link_c6_view();
  RR_CHECK(v.up && v.heard && v.compatible && v.current);
  RR_CHECK(linksim::p4_stats().find("c6=current") != std::string::npos);
}

// The P4's telemetry record rides its HEARTBEAT: the front end holds the same bytes.
RR_CASE(p4_telemetry_reaches_the_front_end) {
  RR_CHECK(linksim::boot());
  linksim::run_ms(2500);
  uint8_t out[LK_TM_MAX];
  uint32_t layout = 0;
  int64_t at_us = 0, off_us = 0;
  int32_t rtt_us = 0;
  const uint32_t n = frontend_p4_telemetry(out, &layout, &at_us, &off_us, &rtt_us);
  RR_CHECK(Bytes(out, out + n) == linksim::p4_telemetry());
  RR_CHECK(layout == 1);
  RR_CHECK(linksim::now_us() - at_us <= 1500 * 1000);  // sent once a second
}

// The front end's own lock state follows the P4's status (p4_lock.h has the rules).
RR_CASE(the_front_end_knows_the_p4_lock) {
  lm_p4lock::P4Lock &l = frontend_p4_lock();
  RR_CHECK(linksim::boot());
  linksim::run_ms(2500);
  RR_CHECK(!l.locked());
  linksim::p4_kiosk(true);
  linksim::run_ms(1500);
  RR_CHECK(l.locked() && l.network_locked());
  // The P4 is gone: still locked, the network settings open after kSilentMs.
  linksim::p4_stall_ms(lm_p4lock::kSilentMs + 10000);
  for (uint32_t t = 0; t < lm_p4lock::kSilentMs + 5000; t += 1000) {
    linksim::run_ms(1000);
    l.poll((uint32_t)(linksim::now_us() / 1000));
    if (t == lm_p4lock::kSilentMs - 5000) RR_CHECK(l.network_locked());
  }
  RR_CHECK(l.locked() && !l.network_locked());
  // It is back: locked as before. Then unlocked there, by whatever way.
  linksim::run_ms(10000);
  RR_CHECK(l.network_locked());
  // In a bare start it hasn't read its lock: locked, but new Wi-Fi details get in. Whether it had
  // been in kiosk mode or not, and what this chip keeps stays.
  for (const bool kiosk : {true, false}) {
    linksim::p4_kiosk(kiosk);
    linksim::run_ms(2500);
    RR_CHECK(l.locked() == kiosk && l.network_locked() == kiosk);
    linksim::p4_bare_start(true);
    linksim::p4_kiosk(false);  // as the P4 sees itself then
    linksim::run_ms(2500);
    RR_CHECK(l.locked() && !l.network_locked() && l.to_save() == kiosk);
    RR_CHECK(!frontend_p4_unlocked(1));
    linksim::p4_bare_start(false);
    linksim::p4_kiosk(kiosk);
    linksim::run_ms(2500);
    RR_CHECK(l.locked() == kiosk && l.network_locked() == kiosk);
  }
  linksim::p4_kiosk(true);
  linksim::run_ms(2500);
  RR_CHECK(l.network_locked());
  linksim::p4_kiosk(false);
  linksim::run_ms(1500);
  RR_CHECK(!l.locked());
}

RR_CASE(small_message_round_trip) {
  RR_CHECK(linksim::boot());
  const Bytes m = message(100, 1);
  RR_CHECK(forward(1, m, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == m);
}

RR_CASE(ota_chunk_crosses_as_two_fragments) {
  RR_CHECK(linksim::boot());
  const Bytes m = message(kOtaChunkMsg, 2);
  RR_CHECK(forward(1, m, 10000) > 0);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == m);
}

// The failure itself: three of the C6's four send slots hold OSC the P4 hasn't read, the
// P4 stalls for 300 ms, and an OTA chunk is forwarded, then a small request. Both must
// reach the P4 exactly as sent (the old front end sent the chunk's first fragment into
// the last slot, gave up on the second after 50 ms, and the next request arrived spliced
// onto the stale fragment).
RR_CASE(full_send_queue_and_stalled_p4_never_splice) {
  RR_CHECK(linksim::boot());
  linksim::p4_stall_ms(300);
  osc(3);
  RR_CHECK(linksim::c6_slots_busy() == 3);
  const Bytes chunk = message(kOtaChunkMsg, 3);
  const Bytes next = message(40, 4);
  const int n_chunk = forward(1, chunk, 10000);
  linksim::run_ms(400);  // the stall is over: the P4 reads whatever the C6 left it
  const int n_next = forward(1, next, 1000);
  // Nothing the P4 received may be anything but one of the two, whole.
  for (const linksim::Delivered &d : linksim::delivered()) {
    if (d.bytes != chunk && d.bytes != next) {
      printf("SPLICED: the P4 received %zu B (sent %zu and %zu)\n", d.bytes.size(), chunk.size(), next.size());
      RR_CHECK(!"a message arrived spliced");
    }
  }
  RR_CHECK(n_chunk > 0 && n_next > 0);
  RR_CHECK(linksim::delivered().size() == 2);
  RR_CHECK(linksim::delivered()[0].bytes == chunk);
  RR_CHECK(linksim::delivered()[1].bytes == next);
  RR_CHECK(linksim::osc_received().size() == 3);
}

// A P4 that stays away past the forward's deadline: the message is refused whole (-2, the
// relay answers it error{busy} and the client retries), and nothing of it reaches the P4.
RR_CASE(stall_past_deadline_sends_nothing) {
  RR_CHECK(linksim::boot());
  linksim::p4_stall_ms(2000);
  osc(3);
  RR_CHECK(forward(1, message(kOtaChunkMsg, 5), 1000) == -2);
  linksim::run_ms(1500);  // the stall ends; the P4 drains the OSC
  const Bytes next = message(40, 6);
  RR_CHECK(forward(1, next, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == next);
}

// The P4's own guard, for a partial message an older front end (or a lost frame) leaves
// behind: a fragment from another session starts over, and the drop is counted.
RR_CASE(p4_drops_partial_message_on_session_change) {
  RR_CHECK(linksim::boot());
  const Bytes stale = message(100, 7), fresh = message(50, 8);
  lk_header h = {};
  h.ver = LK_VERSION;
  h.type = LK_PLAYER;
  h.flags = LK_MORE;
  h.session = 1;
  h.len = (uint16_t)stale.size();
  linksim::inject_to_p4(h, stale.data());
  h.flags = 0;
  h.session = 2;
  h.len = (uint16_t)fresh.size();
  linksim::inject_to_p4(h, fresh.data());
  linksim::run_ms(20);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == fresh);
  RR_CHECK(linksim::p4_stats().find("torn=1") != std::string::npos);
}

// A soak: OTA-sized and small messages with OSC bursts and P4 stalls between them, on a
// fixed seed. A forward ends one of four ways (frontend_link.h): the P4's reply (n > 0),
// no reply in time (0: sent, answered too late), the P4 counted down (-1: not sent), or
// refused whole (-2: not sent). Whatever the mix, the P4 receives every sent message
// whole and in order, nothing else, and a reply always belongs to its own message.
RR_CASE(osc_and_stalls_soak) {
  RR_CHECK(linksim::boot());
  std::mt19937 rng(746);
  std::vector<Bytes> sent;
  int outcomes[4] = {};  // replied, late, down, refused
  for (int i = 0; i < 300; i++) {
    if (rng() % 3 == 0) linksim::p4_stall_ms((int)(rng() % 400));
    osc((int)(rng() % 5));
    const Bytes m = message(rng() % 2 ? kOtaChunkMsg : 1 + rng() % 200, (uint8_t)i);
    const int n = forward((uint16_t)(1 + rng() % 2), m, rng() % 4 == 0 ? 200 : 2000);
    RR_CHECK(n > 0 || n == 0 || n == -1 || n == -2);
    if (n >= 0) sent.push_back(m);
    outcomes[n > 0 ? 0 : n == 0 ? 1 : n == -1 ? 2 : 3]++;
    linksim::run_ms((int)(rng() % 30));
  }
  linksim::run_ms(1000);
  printf("soak: %d replied, %d late, %d P4 down, %d refused; %zu delivered\n", outcomes[0], outcomes[1],
         outcomes[2], outcomes[3], linksim::delivered().size());
  RR_CHECK(linksim::delivered().size() == sent.size());
  for (size_t i = 0; i < sent.size(); i++) RR_CHECK(linksim::delivered()[i].bytes == sent[i]);
  RR_CHECK(outcomes[0] > 0 && outcomes[3] > 0);  // the soak did reach the refusal path
  RR_CHECK(linksim::p4_stats().find("torn=0") != std::string::npos);
}

// A P4 that answers after the forward's deadline (a slow effect load, a flash write: the
// relay waits 1 s for most arms). Its late answer must never be taken for the NEXT message's
// on the same session: on 1.19.3 it was, and the next message's own answer then came with
// nobody waiting and was dropped, leaving that client a reply behind until it reconnected.
// The late answer goes to its client as it arrives; the next message gets its own.
RR_CASE(late_reply_is_never_the_next_messages) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(1500);
  const Bytes slow = message(100, 10);
  RR_CHECK(forward(1, slow, 1000) == 0);  // no answer in time
  const Bytes next = message(60, 11);
  RR_CHECK(forward(1, next, 3000) > 0);  // forward() checks the answer is `next`'s own
  RR_CHECK(linksim::delivered().size() == 2);
  int late = 0;
  for (const auto &w : linksim::ws_sends()) {
    RR_CHECK(w.session == 1);
    RR_CHECK(w.bytes == linksim::reply_for(slow.size()));
    late++;
  }
  RR_CHECK(late == 1);  // the slow one's answer reached its client, once
  RR_CHECK(forward(1, message(70, 12), 1000) > 0);  // and the session stays in step
  RR_CHECK(linksim::ws_sends().size() == 1);
}

// The late answer lands while the front end waits on ANOTHER session: each answer reaches
// only its own session.
RR_CASE(late_reply_goes_to_its_own_session) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(1200);
  const Bytes slow = message(90, 13);
  RR_CHECK(forward(2, slow, 1000) == 0);
  RR_CHECK(forward(1, message(50, 14), 2000) > 0);  // session 1 gets its own answer
  RR_CHECK(linksim::ws_sends().size() == 1);
  RR_CHECK(linksim::ws_sends()[0].session == 2);
  RR_CHECK(linksim::ws_sends()[0].bytes == linksim::reply_for(slow.size()));
}

// A P4 silent past the forward's wait (kP4TimeoutUs: the relay answers the client's next
// messages player_unavailable meanwhile): its answer, arriving with nobody waiting, still
// reaches the client (on 1.19.3 it was dropped).
RR_CASE(late_reply_with_nobody_waiting_reaches_the_client) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_stall_ms(1500);
  const Bytes slow = message(110, 17);
  RR_CHECK(forward(1, slow, 1000) == 0);
  RR_CHECK(!frontend_p4_up());
  linksim::run_ms(800);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(linksim::ws_sends().size() == 1);
  RR_CHECK(linksim::ws_sends()[0].session == 1);
  RR_CHECK(linksim::ws_sends()[0].bytes == linksim::reply_for(slow.size()));
  RR_CHECK(forward(1, message(30, 18), 1000) > 0);
}

// A client that leaves with an answer still owed: that answer is dropped, never handed to the
// next client the session id goes to, and the new client gets its own.
RR_CASE(late_reply_of_a_closed_session_is_dropped) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(1500);
  RR_CHECK(forward(1, message(80, 15), 1000) == 0);
  frontend_link_session_closed(1);  // that client went away; a new one takes session 1
  RR_CHECK(forward(1, message(40, 16), 3000) > 0);  // its own answer, not the old client's
  RR_CHECK(linksim::ws_sends().empty());
}

// -- C10 (ctrldrop): a forward that fails answers that request, never drops the session ----

// relay_main.cpp's answer to a failed forward, with error{code, message} encoded as
// "E:<code>" (the chip's encoder is ota_encode_error). `live`: the message was a live move
// (relay_main.cpp asks lm_live_move). g_errors_encoded counts the errors it encoded.
int g_errors_encoded = 0;
std::string relay_answer(int fwd, bool live = false) {
  uint8_t out[64];
  const int n = frontend_unsent_reply(
      fwd, live,
      [](const char *code, const char *, uint8_t *o, size_t cap) {
        g_errors_encoded++;
        return snprintf(reinterpret_cast<char *>(o), cap, "E:%s", code);
      },
      out, sizeof out);
  RR_CHECK(n >= 0);  // never -1: the relay closes nothing
  return std::string(reinterpret_cast<const char *>(out), n > 0 ? (size_t)n : 0);
}

// A slow P4 with the link's send queue full (slider traffic, OSC, its log): a control finds no
// room within its 1 s. Nothing of it was sent, so nothing is owed, and the client gets
// error{busy} for that one request. The relay used to turn it into "drop the session" (-1):
// the phone lost its control link because the P4 was slow for a second.
RR_CASE(full_link_queue_answers_busy_and_keeps_the_session) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(1500);  // the P4 reads nothing, but still talks: it counts as up
  osc(4);
  RR_CHECK(linksim::c6_slots_busy() == 4);
  const int n = forward(1, message(40, 30), 1000);
  RR_CHECK(n == kFwdUnsent);
  RR_CHECK(relay_answer(n) == "E:busy");
  RR_CHECK(linksim::c6_stats().find("owed=0") != std::string::npos);  // nothing sent, nothing owed
  linksim::run_ms(800);  // the P4 is back
  const Bytes next = message(50, 31);
  RR_CHECK(forward(1, next, 1000) > 0);  // its own answer
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == next);
  RR_CHECK(linksim::ws_sends().empty());
}

// The same full queue under a drag: an unsent LIVE move (a seq'd uncommitted set_uniforms /
// set_crossfade) gets no reply at all, not error{busy}: nobody awaits it (the app frees its
// live slot after 100 ms, the next move supersedes it) and a busy is only noise, a toast on an
// app before #1126. An awaited request in the same stall (a commit, a get) still gets busy,
// and a live move the P4 refused still gets error{refused}.
RR_CASE(unsent_live_move_gets_no_reply_awaited_request_gets_busy) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(3000);  // both forwards below fall in it
  osc(4);
  RR_CHECK(linksim::c6_slots_busy() == 4);
  const int live = forward(1, message(40, 50), 1000);
  RR_CHECK(live == kFwdUnsent);
  g_errors_encoded = 0;
  RR_CHECK(relay_answer(live, /*live=*/true).empty());  // 0 bytes: no reply
  RR_CHECK(g_errors_encoded == 0);                      // and no error encoded
  const int commit = forward(1, message(45, 51), 1000);
  RR_CHECK(commit == kFwdUnsent);
  RR_CHECK(relay_answer(commit, /*live=*/false) == "E:busy");
  RR_CHECK(g_errors_encoded == 1);
  RR_CHECK(linksim::c6_stats().find("owed=0") != std::string::npos);  // neither is owed
  linksim::run_ms(1500);  // the P4 is back: the session is in step
  const Bytes next = message(50, 52);
  RR_CHECK(forward(1, next, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == next);
  RR_CHECK(linksim::ws_sends().empty());
  RR_CHECK(relay_answer(kFwdRefused, /*live=*/true) == "E:refused");
}

// A message of more fragments than the send queue holds (> 4 x 4080 B) whose tail misses its
// deadline: the P4 holds its first fragments. The front end tells it to drop them (a fragment
// of another session tears a message, link_transport.cpp) before anything else goes, so the
// session's next message is not decoded behind them; the client gets error{busy}.
RR_CASE(mid_message_send_failure_answers_busy_and_drops_the_partial) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_busy_ms(1500);
  const Bytes big = message(4 * 4080 + 100, 32);  // five fragments: four go, the fifth can't
  const int n = forward(1, big, 300);
  RR_CHECK(n == kFwdUnsent);
  RR_CHECK(relay_answer(n) == "E:busy");
  linksim::run_ms(1500);  // the P4 reads the four fragments, then the abort
  const Bytes next = message(60, 33);
  RR_CHECK(forward(1, next, 1000) > 0);  // its own answer (forward() checks)
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == next);
  RR_CHECK(linksim::p4_stats().find("torn=1") != std::string::npos);
  RR_CHECK(forward(1, message(70, 34), 1000) > 0);  // and stays in step
  RR_CHECK(linksim::delivered().size() == 2);
  RR_CHECK(linksim::ws_sends().empty());
}

// The same failure with the P4 back before the next message is forwarded from ANOTHER
// session, then this one: each gets its own answer.
RR_CASE(partial_abort_then_other_sessions) {
  RR_CHECK(linksim::boot());
  linksim::p4_busy_ms(1500);
  RR_CHECK(forward(2, message(4 * 4080 + 200, 35), 300) == kFwdUnsent);
  linksim::p4_busy_ms(0);
  const Bytes a = message(45, 36), b = message(55, 37);
  RR_CHECK(forward(1, a, 2000) > 0);
  RR_CHECK(forward(2, b, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 2);
  RR_CHECK(linksim::delivered()[0].bytes == a);
  RR_CHECK(linksim::delivered()[1].bytes == b);
}

// The P4 refuses a message in place of a reply (LK_OP_RESET of its session: another session's
// upload holds the player, a window out of order, too big). Only that request failed: the P4
// keeps the session (its kiosk unlock, its pushes), so the client gets error{refused} and keeps
// its socket. Dropping it would only make the client reconnect and resend.
RR_CASE(p4_refusal_is_an_error_reply_not_a_drop) {
  RR_CHECK(linksim::boot());
  linksim::clear_ws_sends();
  linksim::p4_refuse_len(77);
  const int n = forward(1, message(77, 38), 1000);
  RR_CHECK(n == kFwdRefused);
  RR_CHECK(relay_answer(n) == "E:refused");
  RR_CHECK(linksim::c6_stats().find("owed=0") != std::string::npos);
  const Bytes next = message(40, 39);
  RR_CHECK(forward(1, next, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 2);
  RR_CHECK(linksim::delivered()[1].bytes == next);
  RR_CHECK(linksim::ws_sends().empty());
}

// A session reset still owed (its client left; the queue was full) holds that session's next
// message back until it goes. A full queue past the deadline: error{busy}, nothing sent; once
// the P4 reads again the reset goes first and the new client's message gets its own answer.
RR_CASE(unflushable_reset_answers_busy) {
  RR_CHECK(linksim::boot());
  linksim::p4_busy_ms(1500);
  osc(4);
  frontend_link_session_closed(1);  // its LK_OP_RESET can't go out yet
  const int n = forward(1, message(40, 40), 500);
  RR_CHECK(n == kFwdUnsent);
  RR_CHECK(relay_answer(n) == "E:busy");
  RR_CHECK(linksim::delivered().empty());
  linksim::run_ms(1200);
  const Bytes next = message(41, 41);
  RR_CHECK(forward(1, next, 1000) > 0);
  RR_CHECK(linksim::delivered().size() == 1);
  RR_CHECK(linksim::delivered()[0].bytes == next);
}

// Measurement (printed, ctrldrop C10): how long the relay's loopTask blocks in frontend_forward
// per slider move at 30 Hz on the gateway's own P4, for a P4 that takes `ms` per message, and for
// one stalled past the 1 s wait. The bus itself is instant here: these are the P4's share.
RR_CASE(measure_slider_move_block_at_30hz) {
  RR_CHECK(linksim::boot());
  struct Run {
    const char *what;
    int dispatch_ms, busy_ms;
  } runs[] = {{"P4 instant", 0, 0}, {"P4 5 ms/msg", 5, 0}, {"P4 30 ms/msg", 30, 0},
              {"P4 60 ms/msg", 60, 0}, {"P4 busy 400 ms once", 0, 400}, {"P4 busy 3 s", 0, 3000}};
  for (const Run &r : runs) {
    linksim::p4_dispatch_ms(r.dispatch_ms);
    if (r.busy_ms) linksim::p4_busy_ms(r.busy_ms);
    std::vector<int64_t> block;
    int64_t busy_total = 0;
    const int64_t t_start = linksim::now_us();
    for (int i = 0; i < 90; i++) {  // 3 s of moves
      const int64_t t0 = linksim::now_us();
      forward(1, message(48, (uint8_t)i), 1000);
      const int64_t dt = linksim::now_us() - t0;
      block.push_back(dt);
      busy_total += dt;
      const int64_t gap = 33333 - dt;
      if (gap > 1000) linksim::run_ms((int)(gap / 1000));
    }
    std::sort(block.begin(), block.end());
    const int64_t span = linksim::now_us() - t_start;
    printf("C10 measure: %-20s per move p50 %5.1f ms p90 %6.1f ms max %6.1f ms; loopTask in forward %3d%% of %.1f s\n",
           r.what, block[45] / 1000.0, block[81] / 1000.0, block.back() / 1000.0, (int)(100 * busy_total / span),
           span / 1e6);
    linksim::p4_dispatch_ms(0);
    linksim::run_ms(1500);  // late answers in, the next run starts clean
  }
}

// firmware-v1.19.0's field rollback: the C6 stays on another front end (the reflash fails).
// The link still comes up to it (the 5 s retry), it speaks the link protocol, so a fresh
// P4 image counts it as healthy and reports the C6 as stale, instead of rolling back.
// Last: it leaves the C6 on the other image.
RR_CASE(zz_stale_front_end_still_carries_the_link) {
  linksim::set_c6_runs_other_image(true);
  linksim::boot();  // the P4's boot handshake gives up on the mismatch and tries the reflash
  linksim::run_ms(20000);  // the 5 s retry takes the front end it finds
  RR_CHECK(frontend_p4_up());
  const p4h::LinkView v = link_c6_view();
  RR_CHECK(v.up);
  RR_CHECK(v.heard);
  RR_CHECK(v.compatible);
  RR_CHECK(!v.current);
  RR_CHECK(!link_c6_current());
  const p4h::Inputs in = p4h::inputs(true, v);
  RR_CHECK(in.tls_ready && in.leased);
  RR_CHECK(linksim::p4_stats().find("c6=stale") != std::string::npos);
  // Messages still cross.
  const Bytes m = message(300, 9);
  RR_CHECK(forward(1, m, 2000) > 0);
}

// An older front end carries the lamp until its effect runs and its Wi-Fi has settled; then
// the P4 updates it (link_transport.cpp older_update_poll, 45 s after boot).
constexpr int kOlderMs = 60 * 1000;

// The lamp is never kept waiting in setup() (dark) for the search: boot ends with the older
// front end in use and the C6 untouched, and nothing starts while this P4 image is on trial
// or an update is being uploaded.
RR_CASE(older_front_end_is_updated_only_once_the_lamp_runs) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::set_ota_busy(true);
  RR_CHECK(linksim::boot());
  RR_CHECK(frontend_p4_up());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().straps == 0 && linksim::c6_updates().rom_tries == 0);
  RR_CHECK(!linksim::nvs_has("older_n"));
  linksim::set_ota_busy(false);
  linksim::run_ms(20 * 1000);
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(frontend_p4_up());
  RR_CHECK(link_c6_current());
}

// Nobody is cut off for it: the P4 waits while an app is connected, and while a schedule rule
// is about to fire. The Welcome announces the update meanwhile.
RR_CASE(older_front_end_waits_for_the_app_to_leave_and_for_the_schedule) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  RR_CHECK(linksim::boot());
  RR_CHECK(linksim::update_announced());
  RR_CHECK(forward(1, message(50, 3), 2000) > 0);
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().rom_tries == 0);
  uint32_t w = 0;
  RR_CHECK(linksim::nvs_has("older_w", &w) && w == 1);
  linksim::set_rule_due(true);
  frontend_link_session_closed(1);
  linksim::run_ms(5000);
  RR_CHECK(linksim::c6_updates().rom_tries == 0);
  linksim::set_rule_due(false);
  linksim::run_ms(20 * 1000);
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(!linksim::update_announced());
  RR_CHECK(linksim::nvs_has("older_w", &w) && w == 0);
}

// A phone that never leaves (a kiosk's) held the update up for a whole start: the next one
// doesn't wait for it.
RR_CASE(older_front_end_waits_for_an_app_during_one_start_only) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("older_w", 1);
  RR_CHECK(linksim::boot());
  RR_CHECK(forward(1, message(50, 3), 2000) > 0);
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_runs_carried_image());
}

// An older front end (no LK_FE_DFU) on our layout, from before the flasher's command (rig-5
// boards A and B on their bench images): the P4 gets the flasher with the SDIO D2 strap,
// installs the front end it carries, and from then on knows the C6 as ours.
RR_CASE(older_front_end_on_our_layout_is_updated_through_the_strap) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.flasher_layout = true, .strap_hook = true});
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().flasher_installs == 1);
  RR_CHECK(linksim::c6_updates().rom_tries == 0);  // the flasher was enough: no IO9 strap
  RR_CHECK(link_c6_current());
  RR_CHECK(linksim::p4_stats().find("c6=current") != std::string::npos);
}

// The field case: a bodged board on 1.18/1.19's layout (huge_app, no flasher). The P4 finds
// no flasher, reaches the ROM through the IO9 wire, writes the front end it carries into
// app0, and remembers the wire for the next releases.
RR_CASE(older_front_end_on_a_bodged_huge_app_board_is_updated_through_the_rom) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(linksim::c6_updates().flasher_installs == 0);
  uint32_t v = 0;
  RR_CHECK(linksim::nvs_has("bodged", &v) && v == 1);
  RR_CHECK(!linksim::nvs_has("ours"));  // no flasher on huge_app: the strap never applies
  RR_CHECK(link_c6_current());
  RR_CHECK(link_c6_layout_old());
}

// A known bodged board (its NVS says so) goes straight to the ROM at every release, as
// 1.18/1.19 did: no strap first, and no once-per-image limit.
RR_CASE(a_known_bodged_board_goes_straight_to_the_rom) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("bodged", 1);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().straps == 0);
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(link_c6_current());
}

// Power-loss: the cut comes in the middle of the ROM write. The wire was remembered before
// the write began, the C6 answers nothing, and the P4's retry writes it again through the
// ROM (not the flasher it doesn't have) until the front end is back.
RR_CASE(a_rom_write_cut_by_a_power_loss_is_written_again) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::cut_power_in_next_rom_write();
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);  // nothing answers after the cut
  RR_CHECK(!link_c6_layout_old());  // a silent C6: not known, so it counts as the new layout
  uint32_t v = 0;
  RR_CHECK(linksim::nvs_has("bodged", &v) && v == 1);
  RR_CHECK(!linksim::c6_runs_carried_image());
  linksim::run_ms(120 * 1000);  // the retry's backoff: every sixth miss goes to the ROM
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(link_c6_current());
}

// No way in (no flasher, no wire): one search to the end is enough for this image pair; the P4
// runs with the front end it has, reported stale (the app says the front end is outdated).
RR_CASE(older_front_end_with_no_way_in_is_tried_and_used_as_is) {
  linksim::set_c6_runs_other_image(true);
  RR_CHECK(linksim::boot());
  RR_CHECK(!linksim::usb_only_reported());  // not known before the search
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::usb_only_reported());
  RR_CHECK(!linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().straps == 1);
  RR_CHECK(linksim::c6_updates().rom_tries == 4);
  uint32_t n = 0;
  RR_CHECK(linksim::nvs_has("older") && linksim::nvs_has("older_n", &n) && n == 4);
  RR_CHECK(linksim::nvs_has("rom", &n) && n == 0x2222);  // four entries, no card each time
  RR_CHECK(!linksim::nvs_has("bodged"));
  RR_CHECK(!link_c6_layout_old());  // no wire, no flasher heard of: not known
  RR_CHECK(linksim::p4_stats().find("c6=stale") != std::string::npos);
}

// ...and after three tries with the same pair it doesn't strap or reset the C6 again.
RR_CASE(older_front_end_already_tried_is_left_alone) {
  linksim::set_c6_runs_other_image(true);
  // a5a5 (the other image) / 5a5a (the carried one): older_key in link_transport.cpp.
  linksim::nvs_put("older", 0xa5a55a5au);
  linksim::nvs_put("older_n", 3);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().straps == 0);
  RR_CHECK(linksim::c6_updates().rom_tries == 0);
  RR_CHECK(linksim::p4_stats().find("c6=stale") != std::string::npos);
}

// Searched to the end before this start: the Welcome says so from the first HELLO on, and no
// longer once the user installs an update (the search runs again then). Three tries that were
// cut off prove nothing about the board.
RR_CASE(older_front_end_only_usb_can_update_is_reported) {
  linksim::set_c6_runs_other_image(true);
  linksim::nvs_put("older", 0xa5a55a5au);
  linksim::nvs_put("older_n", 4);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::usb_only_reported());
  RR_CHECK(linksim::c6_updates().straps == 0 && linksim::c6_updates().rom_tries == 0);
  link_c6_try_again();
  RR_CHECK(linksim::boot());
  RR_CHECK(!linksim::usb_only_reported());
  RR_CHECK(linksim::update_announced());
}
RR_CASE(older_front_end_whose_tries_were_cut_off_is_not_reported_as_usb_only) {
  linksim::set_c6_runs_other_image(true);
  linksim::nvs_put("older", 0xa5a55a5au);
  linksim::nvs_put("older_n", 3);
  RR_CHECK(linksim::boot());
  RR_CHECK(!linksim::usb_only_reported());
}

// Power lost after the try was counted, before the wire was found (#2302): the next boot
// looks again and updates the front end.
RR_CASE(a_wired_board_cut_before_the_wire_was_found_is_updated_at_the_next_boot) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("older", 0xa5a55a5au);
  linksim::nvs_put("older_n", 2);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  uint32_t n = 0;
  RR_CHECK(linksim::nvs_has("older_n", &n) && n == 3);  // counted before trying
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(link_c6_current());
}

// The wire is there, but an entry into the ROM can miss (a rig board: 4 of 13).
RR_CASE(missed_rom_entries_are_repeated_in_the_same_search) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::miss_next_rom_entries(3);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().rom_tries == 4);
  uint32_t rom = 0;
  RR_CHECK(linksim::nvs_has("rom", &rom) && rom == 0x5551);  // three misses, then it answered
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(link_c6_current());
}

// The tries belong to one pair of images: another update starts with none.
RR_CASE(tries_of_another_image_pair_do_not_count) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("older", 0xa5a51234u);
  linksim::nvs_put("older_n", 3);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  uint32_t n = 0;
  RR_CHECK(linksim::nvs_has("older_n", &n) && n == 1);
  RR_CHECK(linksim::c6_runs_carried_image());
}

// Installing an update (the same one included) gives a front end that had its tries new ones.
RR_CASE(an_update_the_user_installs_tries_the_front_end_again) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("older", 0xa5a55a5au);
  linksim::nvs_put("older_n", 3);
  link_c6_try_again();
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_runs_carried_image());
}

// A bodged board that c6migrate already moved onto our layout: the ROM refuses to write
// (not huge_app) and the P4 falls back to the flasher.
RR_CASE(a_bodged_board_on_our_layout_uses_its_flasher) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.flasher_layout = true, .strap_hook = true, .io9_wire = true});
  linksim::nvs_put("bodged", 1);
  RR_CHECK(linksim::boot());
  linksim::run_ms(kOlderMs);
  RR_CHECK(linksim::c6_updates().rom_writes == 0);
  RR_CHECK(linksim::c6_updates().flasher_installs == 1);
  RR_CHECK(link_c6_current());
}

// -- boards without the wire: our layout, the C6 written through its flasher ----------------
//
// The front end's slot is written in place: what always starts is the flasher, and the P4
// writes the front end again from its own flash, with no network. Every case below ends with
// a front end on the link, whatever the power did.

namespace {

using linksim::Cut;
constexpr linksim::C6Board kNoWire = {.flasher_layout = true, .strap_hook = true};
constexpr Cut kCuts[] = {Cut::kBeforeBlank, Cut::kAfterBlank,   Cut::kErase,      Cut::kWrite,
                         Cut::kBeforeCheck, Cut::kBeforeChoice, Cut::kAfterChoice};

// The lamp starts with the previous release's front end on the C6.
void start_with_previous_front_end() {
  frontend_link_set_features(LK_FE_DFU);
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board(kNoWire);
  linksim::set_previous_in_other_slot(true);
}

// A later life: the same board, with whatever the last one left on the C6 and in NVS.
void start_with_previous_front_end_kept() {
  frontend_link_set_features(LK_FE_DFU);
  linksim::set_c6_board(kNoWire);
  linksim::set_previous_in_other_slot(true);
}

bool radio_works() { return frontend_p4_up() && netstack_leased() && !linksim::c6_in_flasher(); }

}  // namespace

// setup() writes nothing to the C6 (the lamp is dark in it): the front end in use carries the
// link when it returns, and the update runs from the loop, once.
RR_CASE(no_wire_update_runs_from_the_loop) {
  start_with_previous_front_end();
  linksim::set_trial(true, true);
  linksim::boot();
  linksim::run_ms(30 * 1000);
  RR_CHECK(linksim::c6_updates().flasher_installs == 1);
  RR_CHECK(linksim::c6_updates().app_writes == 1);
  RR_CHECK(radio_works() && link_c6_current());
}

// Power lost at every step, on trial, over a release that knows the flasher (1.19.4 on): the
// bootloader brings that release back, and it writes its own front end again.
RR_CASE(no_wire_cut_on_trial_the_release_brought_back_gets_the_radio_back) {
  for (const Cut at : kCuts) {
    RR_CHECK(linksim::until_power_cut([&] {
      RR_CHECK(linksim::until_power_cut([&] {
        start_with_previous_front_end();
        linksim::set_trial(true, true);
        linksim::cut_power_at(at);
        linksim::boot();
        linksim::run_ms(60 * 1000);
      }));
      start_with_previous_front_end_kept();
      linksim::set_p4_rolled_back();
      linksim::boot();
      linksim::run_ms(60 * 1000);
      RR_CHECK(radio_works());
      RR_CHECK(linksim::c6_runs_carried_image());
      linksim::cut_power();  // this life is over: the next step's starts afresh
    }));
  }
}

// Over a release from before the flasher (1.19.3 or older) nothing is written to the C6 while
// a power cut could bring that release back: it would take the flasher for a front end.
RR_CASE(no_wire_over_an_older_release_the_c6_waits_for_the_confirmation) {
  start_with_previous_front_end();
  linksim::set_trial(true, false);
  RR_CHECK(linksim::boot());
  linksim::run_ms(110 * 1000);  // the trial's whole deadline
  RR_CHECK(radio_works());
  RR_CHECK(linksim::update_announced());
  RR_CHECK(linksim::c6_updates().straps == 0 && linksim::c6_updates().flasher_installs == 0);
  linksim::set_trial(false);
  linksim::run_ms(30 * 1000);
  RR_CHECK(radio_works() && link_c6_current());
  RR_CHECK(linksim::c6_updates().app_writes == 1);
}

// ...and once it is confirmed, a cut at every step is only a restart of the same P4 image.
RR_CASE(no_wire_cut_after_the_confirmation_the_same_image_gets_the_radio_back) {
  for (const Cut at : kCuts) {
    const int writes = linksim::c6_updates().app_writes;
    RR_CHECK(linksim::until_power_cut([&] {
      RR_CHECK(linksim::until_power_cut([&] {
        start_with_previous_front_end();
        linksim::set_trial(true, false);
        linksim::cut_power_at(at);
        RR_CHECK(linksim::boot());
        linksim::set_trial(false);
        linksim::run_ms(120 * 1000);
      }));
      start_with_previous_front_end_kept();
      linksim::boot();
      linksim::run_ms(60 * 1000);
      RR_CHECK(radio_works());
      RR_CHECK(link_c6_current());
      RR_CHECK(linksim::c6_updates().app_writes - writes <= 2);
      linksim::cut_power();
    }));
  }
}

// -- the memory a front end is unpacked into ------------------------------------------------

namespace {
constexpr linksim::C6Board kWired = {.io9_wire = true, .huge_app = true};
int unpack_events() {
  int n = 0;
  for (const linksim::Incident &i : linksim::incidents()) n += i.tag == "c6_unpack";
  return n;
}
void start_kept(const linksim::C6Board &board) {
  if (board.flasher_layout) frontend_link_set_features(LK_FE_DFU);
  linksim::set_c6_board(board);
}
// A life that ends with the power going while the C6 is written (`at`).
bool cut_while_writing(const linksim::C6Board &board, Cut at) {
  return linksim::until_power_cut([&] {
    linksim::set_c6_runs_other_image(true);
    start_kept(board);
    linksim::cut_power_at(at);
    linksim::boot();
    linksim::run_ms(120 * 1000);
  });
}
}  // namespace

// After a cut write the lamp has no radio. Its memory is taken at the start, before maps,
// effects and textures: with no big block left afterwards, the front end still comes back.
RR_CASE(a_cut_write_takes_its_memory_before_anything_else_loads) {
  for (const linksim::C6Board &board : {kWired, kNoWire}) {
    for (const Cut at : {Cut::kErase, Cut::kWrite}) {
      RR_CHECK(linksim::until_power_cut([&] {
        RR_CHECK(cut_while_writing(board, at));
        uint32_t need = 0;
        RR_CHECK(linksim::nvs_has("cut", &need) && need > 1024 * 1024);
        start_kept(board);
        linksim::set_psram_full_once_started(true);
        linksim::boot();
        linksim::run_ms(60 * 1000);
        RR_CHECK(radio_works() && link_c6_current());
        RR_CHECK(unpack_events() == 0);
        RR_CHECK(linksim::nvs_has("cut", &need) && need == 0);  // and given back
        linksim::cut_power();
      }));
    }
  }
}

// If it can't be had even then: one event, a new try every 30 s, and the lamp's loop runs on.
RR_CASE(a_cut_write_without_memory_is_tried_again_every_30_s) {
  for (const linksim::C6Board &board : {kWired, kNoWire}) {
    RR_CHECK(linksim::until_power_cut([&] {
      RR_CHECK(cut_while_writing(board, Cut::kWrite));
      start_kept(board);
      linksim::fail_big_psram(3);  // at the start, then twice from the loop
      const int before = linksim::c6_updates().rom_writes + linksim::c6_updates().app_writes;
      linksim::boot();
      linksim::run_ms(55 * 1000);
      RR_CHECK(!radio_works());
      RR_CHECK(linksim::c6_updates().rom_writes + linksim::c6_updates().app_writes == before);
      linksim::run_ms(50 * 1000);
      RR_CHECK(radio_works() && link_c6_current());
      RR_CHECK(unpack_events() == 1);
      linksim::cut_power();
    }));
  }
}

// An ordinary update without the memory: the front end that runs keeps the radio, untouched,
// until there is room.
RR_CASE(an_update_without_memory_leaves_the_running_front_end_alone) {
  for (const linksim::C6Board &board : {kWired, kNoWire}) {
    RR_CHECK(linksim::until_power_cut([&] {
      linksim::set_c6_runs_other_image(true);
      start_kept(board);
      linksim::fail_big_psram(2);
      RR_CHECK(linksim::boot());
      for (int s = 0; s < 45; s++) {
        linksim::run_ms(1000);
        RR_CHECK(radio_works());
      }
      RR_CHECK(!link_c6_current());
      uint32_t cut = 0;  // the last board left the key, cleared
      RR_CHECK(!linksim::nvs_has("cut", &cut) || cut == 0);
      linksim::run_ms(120 * 1000);
      RR_CHECK(radio_works() && link_c6_current());
      RR_CHECK(unpack_events() == 1);
      linksim::cut_power();
    }));
  }
}

// Cut again in the write that repairs the first cut, and once more: still the radio back.
RR_CASE(no_wire_cut_three_times_in_a_row) {
  RR_CHECK(linksim::until_power_cut([&] {
    for (int k = 0; k < 3; k++) {
      RR_CHECK(linksim::until_power_cut([&] {
        if (k == 0) start_with_previous_front_end();
        else start_with_previous_front_end_kept();
        linksim::cut_power_at(k == 1 ? Cut::kErase : Cut::kWrite);
        linksim::boot();
        linksim::run_ms(60 * 1000);
      }));
    }
    start_with_previous_front_end_kept();
    linksim::boot();
    linksim::run_ms(60 * 1000);
    RR_CHECK(radio_works() && link_c6_current());
    linksim::cut_power();
  }));
}

// A new front end that is written whole and never answers: after three installs the previous
// one is put back from the P4's other slot, and stays, also after a restart. No P4 rollback.
RR_CASE(no_wire_new_front_end_that_does_not_run_is_replaced_by_the_previous_one) {
  RR_CHECK(linksim::until_power_cut([&] {
    start_with_previous_front_end();
    linksim::set_new_front_end_wont_run(true);
    // Off the network from the start (the update runs in the first pass) until it answers for good.
    const int64_t t0 = linksim::now_us();
    linksim::boot();
    int64_t back = t0;
    while (linksim::now_us() - t0 < 15LL * 60 * 1000 * 1000) {
      linksim::run_ms(100);
      if (!radio_works()) back = linksim::now_us();
    }
    printf("off the network for %d s\n", (int)((back - t0) / 1000000));
    RR_CHECK(back - t0 > 60LL * 1000 * 1000 && back - t0 < 150LL * 1000 * 1000);
    RR_CHECK(radio_works() && !link_c6_current());
    RR_CHECK(linksim::c6_updates().flasher_installs == 4);
    RR_CHECK(linksim::c6_updates().app_writes == 2);  // the new one once, the previous one once
    linksim::cut_power();
  }));
  start_with_previous_front_end_kept();
  linksim::set_new_front_end_wont_run(true);
  RR_CHECK(linksim::boot());
  linksim::run_ms(10 * 60 * 1000);
  RR_CHECK(radio_works());
  RR_CHECK(linksim::c6_updates().flasher_installs == 4);  // given up on for this pair of images
}

// The same with the wire, on huge_app.
RR_CASE(wired_new_front_end_that_does_not_run_is_replaced_by_the_previous_one) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::set_previous_in_other_slot(true);
  linksim::set_new_front_end_wont_run(true);
  RR_CHECK(linksim::boot());
  linksim::run_ms(20 * 60 * 1000);
  RR_CHECK(frontend_p4_up() && !link_c6_current());
  RR_CHECK(linksim::c6_updates().rom_writes == 4);
}

// The slow tries start afresh at power-on: a lamp whose radio chip works by then is back within
// two minutes, not an hour later. Through three power cuts, each in the middle of an hour's wait.
RR_CASE(no_wire_slow_tries_begin_soon_after_a_power_cut) {
  for (int k = 0; k < 3; k++) {
    RR_CHECK(linksim::until_power_cut([&] {
      if (k == 0) start_with_previous_front_end();
      else start_with_previous_front_end_kept();
      linksim::set_previous_in_other_slot(false);
      linksim::set_new_front_end_wont_run(true);
      const int before = linksim::c6_updates().flasher_installs;
      linksim::boot();
      linksim::run_ms(110 * 1000);
      RR_CHECK(linksim::c6_updates().flasher_installs > before);
      linksim::run_ms(20 * 60 * 1000);
      RR_CHECK(!radio_works());
      linksim::cut_power();
    }));
  }
  start_with_previous_front_end_kept();
  linksim::set_previous_in_other_slot(false);
  const int64_t t0 = linksim::now_us();
  linksim::boot();
  while (!radio_works() && linksim::now_us() - t0 < 3600LL * 1000 * 1000) linksim::run_ms(100);
  RR_CHECK(linksim::now_us() - t0 < 120LL * 1000 * 1000);
  RR_CHECK(link_c6_current());
}

// The previous front end isn't there: the new one is tried again for as long as it takes, once
// an hour, and nothing is erased for it (it is in place already).
RR_CASE(no_wire_without_a_previous_front_end_it_keeps_trying_slowly) {
  start_with_previous_front_end();
  linksim::set_previous_in_other_slot(false);
  linksim::set_new_front_end_wont_run(true);
  linksim::boot();
  linksim::run_ms(5 * 3600 * 1000);
  const int n = linksim::c6_updates().flasher_installs;
  RR_CHECK(n >= 6 && n <= 9);
  RR_CHECK(linksim::c6_updates().app_writes == 1);
  linksim::set_new_front_end_wont_run(false);
  linksim::run_ms(2 * 3600 * 1000);
  RR_CHECK(radio_works() && link_c6_current());
}

// The new layout, as a lamp learns it: the front end's HELLO says it can restart into its
// flasher. The wire an older firmware found on this board doesn't change that.
RR_CASE(a_c6_with_a_flasher_is_the_new_layout) {
  linksim::nvs_put("bodged", 1);
  frontend_link_set_features(LK_FE_DFU);
  RR_CHECK(linksim::boot());
  uint32_t v = 0;
  RR_CHECK(linksim::nvs_has("ours", &v) && v == 1);
  RR_CHECK(!link_c6_layout_old());
}

namespace {

// A number from the P4's link stats line ("relinks=3" -> 3).
unsigned p4_stat(const char *key) {
  const std::string s = linksim::p4_stats();
  const std::string k = std::string(" ") + key + "=";
  const size_t at = s.find(k);
  RR_CHECK(at != std::string::npos);
  return (unsigned)strtoul(s.c_str() + at + k.size(), nullptr, 10);
}

// A front end that takes LK_OP_DFU: the P4 counts its C6 as its own, and may reset it.
bool boot_dfu_front_end() {
  frontend_link_set_features(LK_FE_DFU);
  return linksim::boot();
}

}  // namespace

// The P4's own loop away past the link-lost time (Ethernet coming up at runtime held it
// ~2.5 s on a board): the front end was there all along. Its queued frames are read and the
// link kept; reopening it against a slave that kept running desynchronised it for good (rx
// noise, the C6 never hearing the P4: the app saw player_unavailable for over a minute).
RR_CASE(p4_loop_stall_past_link_lost_keeps_the_link) {
  RR_CHECK(boot_dfu_front_end());
  RR_CHECK(forward(1, message(100, 30), 1000) > 0);
  linksim::p4_stall_ms(3000);
  linksim::run_ms(3200);
  linksim::run_ms(500);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(p4_stat("relinks") == 0);
  RR_CHECK(p4_stat("noise") == 0);
  RR_CHECK(p4_stat("c6resets") == 0);
  RR_CHECK(forward(1, message(120, 31), 1000) > 0);
  RR_CHECK(linksim::lost_to_c6() == 0);
}

// The C6's loop blocked past the link-lost time, its slave still answering: no bus errors,
// so the link is kept and it carries on when the front end does.
RR_CASE(front_end_quiet_on_a_live_bus_keeps_the_link) {
  RR_CHECK(boot_dfu_front_end());
  linksim::c6_stall_ms(4000);
  linksim::run_ms(4500);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(p4_stat("relinks") == 0);
  RR_CHECK(p4_stat("noise") == 0);
  RR_CHECK(forward(1, message(90, 32), 1000) > 0);
}

// The same front end wedged for good (past kWedgedUs): the P4 resets its C6 and reopens the
// link from scratch on both sides, which then carries messages again, with no noise.
RR_CASE(wedged_front_end_is_reset_and_the_link_recovers) {
  RR_CHECK(boot_dfu_front_end());
  linksim::c6_stall_ms(12000);
  linksim::run_ms(12000);
  RR_CHECK(p4_stat("c6resets") == 1);
  RR_CHECK(p4_stat("relinks") == 1);
  linksim::run_ms(8000);  // sdio_retry's next look
  RR_CHECK(frontend_p4_up());
  RR_CHECK(p4_stat("noise") == 0);
  RR_CHECK(forward(1, message(150, 33), 1000) > 0);
  RR_CHECK(linksim::lost_to_c6() == 0);
}

// The C6 restarted on its own (a crash): the bus errors, the link is reopened to the fresh
// slave without resetting the C6 again (its crash report is on its next boot's console).
RR_CASE(restarted_front_end_is_reopened_without_a_reset) {
  RR_CHECK(boot_dfu_front_end());
  const int resets_at_boot = linksim::c6_resets();
  linksim::c6_restart_ms(800);
  linksim::run_ms(3000);
  RR_CHECK(p4_stat("relinks") == 1);
  RR_CHECK(p4_stat("c6resets") == 0);
  linksim::run_ms(8000);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(p4_stat("noise") == 0);
  RR_CHECK(forward(1, message(70, 34), 1000) > 0);
  RR_CHECK(linksim::c6_resets() == resets_at_boot);
  // Every open retry and the relink ran card init: only the open link's buffer is left.
  RR_CHECK(linksim::card_buffers() == 1);
}

// A P4 with no internal DMA memory left (firmware 1.19.4 with 1024+1024 LEDs and Ethernet
// never brought the link up: its buffers were taken last). The link's DMA buffers are static
// now and its drivers have their own reserve (net_arena.h), so it comes up anyway.
RR_CASE(p4_out_of_dma_memory_still_brings_the_link_up) {
  RR_CHECK(linksim::boot_p4_out_of_dma());
  linksim::run_ms(10000);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(!frontend_p4_failed());
  RR_CHECK(forward(1, message(100, 35), 1000) > 0);
}

// The same after it had been up: a restart (a new LED count) that never comes back.
RR_CASE(p4_that_does_not_come_back_is_reported) {
  RR_CHECK(boot_dfu_front_end());
  RR_CHECK(!frontend_p4_failed());
  RR_CHECK(linksim::incidents().empty());
  linksim::p4_stall_ms(90000);
  linksim::run_ms(20000);
  RR_CHECK(!frontend_p4_up() && !frontend_p4_failed());
  RR_CHECK(linksim::incidents().size() == 1);
  RR_CHECK(linksim::incidents()[0].kind == lm_incident::kP4LinkLost && linksim::incidents()[0].tag == "p4_lost");
  linksim::run_ms(45000);
  RR_CHECK(frontend_p4_failed());
  RR_CHECK(linksim::incidents().size() == 2);
  RR_CHECK(linksim::incidents()[1].kind == lm_incident::kP4LinkLost && linksim::incidents()[1].tag == "p4_no_start");
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "link_sim"); }
