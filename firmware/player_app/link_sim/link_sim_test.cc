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
#include "link_sim.h"
#include "firmware/player_app/p4_health.h"
#include "firmware/player_app/safe_start_core.h"
#include "rr_case.h"

// link_transport.cpp's OTA health view (ota_p4.cpp's input) and its image check.
p4h::LinkView link_c6_view();
bool link_c6_current();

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
  linksim::run_ms(1000);
  RR_CHECK(frontend_p4_up());
  // The C6 runs the front end this P4 carries: healthy, current.
  const p4h::LinkView v = link_c6_view();
  RR_CHECK(v.up && v.heard && v.compatible && v.current);
  RR_CHECK(linksim::p4_stats().find("c6=current") != std::string::npos);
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

// An older front end (no LK_FE_DFU) on our layout, from before the flasher's command (rig-5
// boards A and B on their bench images): the P4 gets the flasher with the SDIO D2 strap,
// installs the front end it carries, and from then on knows the C6 as ours.
RR_CASE(older_front_end_on_our_layout_is_updated_through_the_strap) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.flasher_layout = true, .strap_hook = true});
  RR_CHECK(linksim::boot());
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
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(linksim::c6_updates().flasher_installs == 0);
  uint32_t v = 0;
  RR_CHECK(linksim::nvs_has("bodged", &v) && v == 1);
  RR_CHECK(!linksim::nvs_has("ours"));  // no flasher on huge_app: the strap never applies
  RR_CHECK(link_c6_current());
}

// A known bodged board (its NVS says so) goes straight to the ROM at every release, as
// 1.18/1.19 did: no strap first, and no once-per-image limit.
RR_CASE(a_known_bodged_board_goes_straight_to_the_rom) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.io9_wire = true, .huge_app = true});
  linksim::nvs_put("bodged", 1);
  RR_CHECK(linksim::boot());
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
  RR_CHECK(!linksim::boot());  // nothing answers after the cut
  uint32_t v = 0;
  RR_CHECK(linksim::nvs_has("bodged", &v) && v == 1);
  RR_CHECK(!linksim::c6_runs_carried_image());
  linksim::run_ms(120 * 1000);  // the retry's backoff: every sixth miss goes to the ROM
  RR_CHECK(linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().rom_writes == 1);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(link_c6_current());
}

// No way in (no flasher, no wire): the P4 tries once per image pair, marks it tried, and
// runs with the front end it has, reported stale (the app says the front end is outdated).
RR_CASE(older_front_end_with_no_way_in_is_tried_once_and_used_as_is) {
  linksim::set_c6_runs_other_image(true);
  RR_CHECK(linksim::boot());
  RR_CHECK(!linksim::c6_runs_carried_image());
  RR_CHECK(linksim::c6_updates().straps == 1);
  RR_CHECK(linksim::c6_updates().rom_tries == 1);
  RR_CHECK(linksim::nvs_has("older"));
  RR_CHECK(!linksim::nvs_has("bodged"));
  RR_CHECK(linksim::p4_stats().find("c6=stale") != std::string::npos);
}

// ...and at the next boot with the same pair it doesn't strap or reset the C6 again.
RR_CASE(older_front_end_already_tried_is_left_alone) {
  linksim::set_c6_runs_other_image(true);
  // a5a5 (the other image) / 5a5a (the carried one): older_key in link_transport.cpp.
  linksim::nvs_put("older", 0xa5a55a5au);
  RR_CHECK(linksim::boot());
  RR_CHECK(linksim::c6_updates().straps == 0);
  RR_CHECK(linksim::c6_updates().rom_tries == 0);
  RR_CHECK(linksim::p4_stats().find("c6=stale") != std::string::npos);
}

// A bodged board that c6migrate already moved onto our layout: the ROM refuses to write
// (not huge_app) and the P4 falls back to the flasher.
RR_CASE(a_bodged_board_on_our_layout_uses_its_flasher) {
  linksim::set_c6_runs_other_image(true);
  linksim::set_c6_board({.flasher_layout = true, .strap_hook = true, .io9_wire = true});
  linksim::nvs_put("bodged", 1);
  RR_CHECK(linksim::boot());
  RR_CHECK(linksim::c6_updates().rom_writes == 0);
  RR_CHECK(linksim::c6_updates().flasher_installs == 1);
  RR_CHECK(link_c6_current());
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
  // Every open retry and the relink ran card init, none of them left a buffer behind.
  RR_CHECK(linksim::card_buffers() == 0);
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
  // Every open retry and the relink ran card init, none of them left a buffer behind.
  RR_CHECK(linksim::card_buffers() == 0);
}

// The radio chip restarts while the P4's internal memory is used up (a tracker, Ethernet and a
// stored effect at once): the link comes back all the same, every time, because a reopen takes
// none. It gave its driver back before, and then nothing could reach the lamp.
RR_CASE(reopens_with_no_memory_left) {
  RR_CHECK(boot_dfu_front_end());
  const int inits = linksim::host_inits();
  linksim::set_p4_out_of_dma(true);
  linksim::set_freed_memory_is_taken(true);
  for (int i = 0; i < 5; i++) {
    linksim::c6_restart_ms(800);
    linksim::run_ms(40000);
    RR_CHECK(frontend_p4_up());
    RR_CHECK(forward(1, message(70, 40 + i), 1000) > 0);
  }
  RR_CHECK(p4_stat("noise") == 0);
  RR_CHECK(linksim::lost_to_c6() == 0);
  RR_CHECK(linksim::host_inits() == inits);
  RR_CHECK(linksim::last_resort().empty());
  linksim::set_p4_out_of_dma(false);
  linksim::set_freed_memory_is_taken(false);
}

// A kept driver that doesn't get through is set up from nothing after two tries.
RR_CASE(a_kept_driver_that_fails_twice_is_set_up_again) {
  RR_CHECK(boot_dfu_front_end());
  const int inits = linksim::host_inits(), resets = linksim::host_resets();
  linksim::fail_host_resets(2);
  linksim::c6_restart_ms(100);
  linksim::run_ms(12000);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(linksim::host_resets() == resets + 2);
  RR_CHECK(linksim::host_inits() == inits + 1);
  RR_CHECK(forward(1, message(70, 50), 1000) > 0);
}

// ...and with no memory for that: Ethernet off first, then a restart, once each.
RR_CASE(no_memory_for_the_driver_drops_ethernet_then_restarts) {
  RR_CHECK(boot_dfu_front_end());
  linksim::set_p4_out_of_dma(true);
  linksim::set_freed_memory_is_taken(true);
  linksim::fail_host_resets(2);
  linksim::c6_restart_ms(100);
  linksim::run_ms(25000);
  RR_CHECK(!frontend_p4_up());
  RR_CHECK(linksim::last_resort() == "ethernet ");
  linksim::run_ms(200000);
  RR_CHECK(linksim::last_resort() == "ethernet restart ");
  linksim::set_p4_out_of_dma(false);
  linksim::set_freed_memory_is_taken(false);
  linksim::run_ms(320000);
  RR_CHECK(frontend_p4_up());
}

// Memory that Ethernet gave up is enough: no restart, and the count starts again.
RR_CASE(memory_back_after_ethernet_went_off_needs_no_restart) {
  RR_CHECK(boot_dfu_front_end());
  linksim::set_p4_out_of_dma(true);
  linksim::set_freed_memory_is_taken(true);
  linksim::fail_host_resets(2);
  linksim::c6_restart_ms(100);
  linksim::run_ms(25000);
  RR_CHECK(linksim::last_resort() == "ethernet ");
  linksim::set_p4_out_of_dma(false);
  linksim::set_freed_memory_is_taken(false);
  linksim::run_ms(60000);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(linksim::last_resort() == "ethernet ");
}

// A lack of memory is not the C6's fault: it is neither reset nor written for it, though the
// link misses round after round. (A silent one is: a_silent_radio_chip_is_no_lack_of_memory.)
RR_CASE(no_memory_leaves_the_radio_chip_alone) {
  RR_CHECK(boot_dfu_front_end());
  linksim::set_p4_out_of_dma(true);
  linksim::set_freed_memory_is_taken(true);
  linksim::fail_host_resets(2);
  linksim::c6_restart_ms(100);
  const int resets = linksim::c6_resets(), straps = linksim::c6_updates().straps, rom = linksim::c6_updates().rom_tries;
  linksim::run_ms(25000);
  RR_CHECK(linksim::last_resort() == "ethernet ");
  linksim::run_ms(600000);  // past the restart that isn't one here: round 7 and more
  RR_CHECK(linksim::last_resort() == "ethernet restart ");
  RR_CHECK(linksim::c6_resets() == resets);
  RR_CHECK(linksim::c6_updates().straps == straps);
  RR_CHECK(linksim::c6_updates().rom_tries == rom);
}

// Three starts in a row lose the link and have no memory for it, and so does the safe start
// after them: back to the settings, and no restart any more. The link is still looked for, for
// good: when there is memory again, hours later, the lamp is back without a restart or a power cut.
RR_CASE(no_memory_in_a_safe_start_either_keeps_looking_for_good) {
  using namespace lm_safestart;
  Kept rtc = {};
  const Start want[] = {Start::kNormal, Start::kNormal, Start::kNormal, Start::kSafe, Start::kNormal};
  for (int i = 0; i < 5; i++) {
    SafeStart s;
    RR_CHECK(s.begin(rtc, i ? Reset::kPlanned : Reset::kPower, false, true, false) == want[i]);
    linksim::set_p4_out_of_dma(false);
    linksim::set_freed_memory_is_taken(false);
    RR_CHECK(boot_dfu_front_end());
    linksim::set_p4_out_of_dma(true);
    linksim::set_freed_memory_is_taken(true);
    linksim::fail_host_resets(2);
    linksim::c6_restart_ms(100);
    // (The link code's pause between two looks is not back at 5 s: only the lamp starts anew here.)
    for (int t = 0; t < 60 && linksim::last_resort() != "ethernet restart "; t++) linksim::run_ms(60000);
    RR_CHECK(linksim::last_resort() == "ethernet restart ");  // lm_link_restart asks no_memory()
    RR_CHECK(s.no_memory(rtc) == (i < 4));
  }
  linksim::run_ms(3 * 3600 * 1000);
  RR_CHECK(!frontend_p4_up());
  RR_CHECK(linksim::last_resort() == "ethernet restart ");
  linksim::set_p4_out_of_dma(false);
  linksim::set_freed_memory_is_taken(false);
  linksim::run_ms(330000);  // the longest pause between two looks is 320 s
  RR_CHECK(frontend_p4_up());
  RR_CHECK(linksim::last_resort() == "ethernet restart ");
}

// A radio chip that stays silent for ten minutes is not a lack of memory, whether there is
// plenty or none: Ethernet stays on, the lamp isn't restarted.
RR_CASE(a_silent_radio_chip_is_no_lack_of_memory) {
  for (bool out : {false, true}) {
    RR_CHECK(boot_dfu_front_end());
    const int resets = linksim::c6_resets(), straps = linksim::c6_updates().straps;
    linksim::set_c6_dead(true);
    linksim::run_ms(300000);
    RR_CHECK(linksim::c6_resets() > resets);           // the third miss
    RR_CHECK(linksim::c6_updates().straps > straps);  // the sixth
    if (out) linksim::set_p4_out_of_dma(true);
    linksim::run_ms(290000);
    RR_CHECK(!frontend_p4_up());
    RR_CHECK(linksim::last_resort().empty());
    linksim::set_p4_out_of_dma(false);
    linksim::set_c6_dead(false);
    linksim::run_ms(330000);
    RR_CHECK(frontend_p4_up());
  }
}

// A P4 with no internal memory for the link's buffers (firmware 1.19.4 with 1024+1024 LEDs and
// Ethernet): it never came up, the C6 said "retry in a moment" for good, and the P4 polled the
// bus into a null buffer. The C6 now says the player failed to start, and the P4 takes the
// link up as soon as there is room.
RR_CASE(p4_out_of_memory_for_the_link_is_reported_and_recovers) {
  RR_CHECK(linksim::boot_p4_out_of_dma());
  linksim::run_ms(30000);
  RR_CHECK(!frontend_p4_up());
  RR_CHECK(!frontend_p4_failed());  // could still be booting
  linksim::run_ms(35000);
  RR_CHECK(frontend_p4_failed());
  linksim::set_p4_out_of_dma(false);
  linksim::run_ms(10000);
  RR_CHECK(frontend_p4_up());
  RR_CHECK(!frontend_p4_failed());
  RR_CHECK(forward(1, message(100, 35), 1000) > 0);
}

// The same after it had been up: a restart (a new LED count) that never comes back.
RR_CASE(p4_that_does_not_come_back_is_reported) {
  RR_CHECK(boot_dfu_front_end());
  RR_CHECK(!frontend_p4_failed());
  linksim::p4_stall_ms(90000);
  linksim::run_ms(20000);
  RR_CHECK(!frontend_p4_up() && !frontend_p4_failed());
  linksim::run_ms(45000);
  RR_CHECK(frontend_p4_failed());
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "link_sim"); }
