// The P4 + C6 link, both chips' real code over the simulated bus (link_sim.h).
//
// The scenario behind these: an OTA to PixieLamp2 failed with 30 s timeouts and
// "bad_message" replies. A 4 KiB OTA chunk crosses the link as two fragments; with the
// C6's send slots full of OSC and the P4 slow to read, the C6 sent the first fragment,
// gave up on the second, and the P4 decoded the client's next request with that stale
// fragment in front of it.
#include <string.h>

#include <random>
#include <vector>

#include "frontend_link.h"
#include "link_sim.h"
#include "firmware/player_app/p4_health.h"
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
// relay drops the session and the client retries), and nothing of it reaches the P4.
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

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "link_sim"); }
