// Host tests for the safety net that gives the mesh's memory back to a phone (mesh_phone_net.h).
#include "firmware/player_app/mesh_phone_net.h"

#include <cassert>
#include <fstream>
#include <sstream>
#include <string>

#include "rr_case.h"

using namespace lm_mesh_phone_net;

namespace {
// The lamp as mesh_glue.h runs it: loop passes 10 ms apart, the real Answers and Net.
struct Lamp {
  Net net;
  Answers answers;
  Refused refused = {};
  bool member = true, phone = false, wait = false, room = true, cut = false;
  int64_t now = 1000, asked = 0;
  uint32_t off = 0;

  void run(int64_t ms) {
    for (const int64_t end = now + ms; now < end; now += 10) {
      answers.step(wait, phone, refused);
      const Act a = net.step({now, member, phone, refused.all, answers.delivered, answers.broken, asked});
      if (a == Act::kOff) {
        member = false, off++;
        if (answers.broken) cut = true;  // mesh_glue.h ends the link
      }
      if (a == Act::kOn && room) member = true, net.came_back();
    }
  }
  void refuse(uint32_t n = 1) { refused.all += n; }
  void lose_piece() { refused.all++, refused.pieces++; }
  void refuse_buffer() { refused.all++, refused.buffers++; }
  void connect() { phone = true, run(500); }
  void leave() { phone = wait = false, run(9000); }
  void ask() { asked = now, run(100); }
  // An answer that the controller acknowledges after `ms`, whatever became of its pieces.
  void answer(int64_t ms = 200) { wait = true, run(ms), wait = false, run(10); }
  // A whole visit: hello, then a request; `lost`: a piece of that answer finds no memory.
  void visit(bool lost, int64_t stays = 5000) {
    connect(), ask(), answer(), ask();
    if (lost) lose_piece();
    answer(), run(stays), leave();
  }
};
}  // namespace

// The three buffers of a connection, each refused once; the phone asks and stays.
static void test_request_buffer_refused() {
  Lamp l;
  l.phone = true, l.refuse_buffer(), l.run(500);
  l.ask();  // it arrives; the lamp can't read it
  l.run(2 * kSilentMs + 1000);
  assert(l.off == 1 && l.cut);
}
static void test_answer_buffer_refused() {
  Lamp l;
  l.phone = true, l.refuse_buffer(), l.run(500);
  for (int i = 0; i < 5; i++) l.ask(), l.answer(), l.run(4000);  // "acknowledged", nothing was sent
  assert(l.answers.delivered == 0 && l.off == 1 && l.cut);
}
static void test_frame_buffer_refused_on_every_pass() {
  Lamp l;
  l.connect(), l.ask();
  for (int i = 0; i < 2200; i++) l.refuse_buffer(), l.run(10);
  assert(l.off == 1 && l.cut);
}

static void test_pieces_lost_the_rest_acknowledged() {
  Lamp l;
  l.connect(), l.ask(), l.lose_piece(), l.lose_piece(), l.answer();
  l.run(2 * kSilentMs + 1000);
  assert(l.answers.delivered == 0 && l.off == 1 && l.cut);
}

static void test_hello_whole_the_answer_lost_every_time() {
  Lamp l;
  l.visit(true);
  assert(l.off == 0);
  l.visit(true);
  assert(l.off == 1);
  Lamp k;  // two minutes between the tries
  k.visit(true), k.run(120000), k.visit(true);
  assert(k.off == 1);
}

static void test_refusals_that_do_not_stop() {
  Lamp l;
  l.connect(), l.ask();
  for (int i = 0; i < 22; i++) l.refuse(), l.run(1000);
  assert(l.off == 1);
}

// An answer that waits to be acknowledged for good, after a whole one.
static void test_stuck_answer() {
  Lamp l;
  l.connect(), l.ask(), l.answer(), l.ask(), l.refuse(), l.wait = true;
  l.run(2 * kSilentMs + 1000);
  assert(l.off == 1);
}

// Connections that break before anything arrives.
static void test_connections_that_come_to_nothing() {
  Lamp l;
  l.phone = true, l.refuse(), l.run(300), l.leave();
  assert(l.off == 0);
  l.phone = true, l.refuse(), l.run(300), l.leave();
  assert(l.off == 1);
}

// Wi-Fi setup: "provisioning" gets through, the result half a minute later doesn't.
static void test_wifi_setup_result_lost() {
  Lamp l;
  l.connect(), l.ask(), l.answer(), l.run(32000), l.lose_piece(), l.answer(), l.run(2 * kSilentMs + 1000);
  assert(l.off == 1 && l.cut);
  Lamp k;  // and unanswered from the start
  k.connect(), k.ask(), k.refuse(), k.run(2 * kSilentMs + 1000);
  assert(k.off == 1);
}

// Wi-Fi only: uploads and single refusals, for days.
static void test_no_phone_never_fires() {
  Lamp l;
  for (int i = 0; i < 48; i++) l.refuse(4), l.run(3600 * 1000);
  for (int i = 0; i < 200; i++) l.refuse(), l.asked = l.now, l.run(1000);
  assert(l.off == 0 && l.net.fired == 0);
}

static void test_no_shortage_never_fires() {
  Lamp l;
  for (int i = 0; i < 50; i++) l.connect(), l.run(20000), l.leave();           // only looks
  for (int i = 0; i < 50; i++) l.connect(), l.ask(), l.run(45000), l.leave();  // a weak link: no answer
  for (int i = 0; i < 50; i++) l.connect(), l.ask(), l.answer(40000), l.leave();
  assert(l.off == 0);
}

static void test_answered_in_the_end_never_fires() {
  Lamp l;
  for (int i = 0; i < 200; i++) {
    l.connect(), l.ask(), l.refuse(i % 4), l.run(i % 9000), l.answer();  // refused with a fallback, slow, whole
    l.ask(), l.lose_piece(), l.answer(), l.run(6000), l.ask(), l.answer();  // asked again, then whole
    l.leave();
  }
  l.connect(), l.ask(), l.answer();  // a phone that stays and asks nothing
  for (int i = 0; i < 500; i++) l.refuse(), l.run(60000);
  assert(l.off == 0);
}

static void test_a_strike_wears_off() {
  Lamp l;
  for (int i = 0; i < 20; i++) l.visit(true), l.run(kRowMs);
  assert(l.off == 0);
  for (int i = 0; i < 20; i++) l.visit(true), l.visit(false);  // a good visit ends the row
  assert(l.off == 0);
}

static void silent(Lamp &l) { l.connect(), l.ask(), l.lose_piece(), l.answer(), l.run(2 * kSilentMs + 1000); }

static void test_comes_back_when_the_phones_have_gone() {
  Lamp l;
  silent(l);
  assert(l.off == 1);
  l.run(3 * 3600 * 1000);  // a phone that stays is never cut off
  assert(!l.member);
  l.leave();
  assert(l.member && l.net.back == 1);  // off for over an hour: at once
}

static void test_waits_double_and_are_forgotten() {
  Lamp l;
  const int64_t want[] = {3, 6, 12, 24, 30, 30};
  for (int64_t m : want) {
    silent(l), l.leave();
    assert(!l.member);
    l.run(m * 60000 - 11000);
    assert(!l.member);
    l.run(4000);
    assert(l.member);
  }
  l.run(kForgetMs);
  silent(l), l.leave(), l.run(kWaitMs);
  assert(l.member);
}

// Phones that look in every two minutes can't keep the mesh off, nor can a failed start.
static void test_never_off_for_good() {
  Lamp l;
  silent(l), l.leave();
  for (int i = 0; i < 27; i++) l.run(100000), l.visit(false);
  assert(!l.member);
  l.run(kOffMaxMs / 2);
  assert(l.member);
  Lamp k;
  k.room = false;
  silent(k), k.leave(), k.run(2 * 3600 * 1000);
  assert(!k.member);
  k.room = true;
  k.run(kRetryMs + 20);
  assert(k.member);
}

// A lamp that isn't a member (listening, or no mesh) has nothing to give back here.
static void test_not_a_member() {
  Lamp l;
  l.member = false;
  for (int i = 0; i < 20; i++) l.visit(true);
  assert(l.off == 0);
  l.member = true;  // joins now: old strikes don't count
  l.run(60000), l.visit(true);
  assert(l.off == 0);
}

// One strike, then the mesh goes off and starts again (a join, the net itself), or the lamp
// restarts: the next bad visit is the first.
static void test_a_start_clears_the_strikes() {
  Lamp l;
  l.visit(true);
  assert(l.net.strikes == 1);
  l.member = false, l.run(10), l.member = true, l.run(10);
  assert(l.net.strikes == 0);
  l.visit(true);
  assert(l.off == 0);
  l.visit(true);
  assert(l.off == 1);
  l.run(kWaitMs);
  assert(l.member && l.net.strikes == 0);
  l.visit(true);
  assert(l.off == 1);
  assert(Net{}.strikes == 0);
}

// The sizes of is_phone_buffer are the ones the Bluetooth host asks for.
static void test_buffer_sizes() {
  std::ifstream f("firmware/blehost/ble_ffi.rs");
  std::stringstream ss;
  ss << f.rdbuf();
  const std::string s = ss.str();
  const auto num = [&](const char *name) {
    const size_t at = s.find(std::string("const ") + name + ":");
    assert(at != std::string::npos);
    return (uint32_t)std::stoul(s.substr(s.find('=', at) + 1));
  };
  const uint32_t frame = num("PLAYER_FRAME_MAX"), reply = num("PLAYER_REPLY_MAX"), ring = num("RING_BYTES");
  assert(is_phone_buffer(frame) && is_phone_buffer(reply + 4) && is_phone_buffer(frame + 4 + ring));
}

#define CASE(name) {#name, test_##name}
int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_phone_net",
                      {
                          CASE(request_buffer_refused),
                          CASE(answer_buffer_refused),
                          CASE(frame_buffer_refused_on_every_pass),
                          CASE(pieces_lost_the_rest_acknowledged),
                          CASE(hello_whole_the_answer_lost_every_time),
                          CASE(refusals_that_do_not_stop),
                          CASE(stuck_answer),
                          CASE(connections_that_come_to_nothing),
                          CASE(wifi_setup_result_lost),
                          CASE(no_phone_never_fires),
                          CASE(no_shortage_never_fires),
                          CASE(answered_in_the_end_never_fires),
                          CASE(a_strike_wears_off),
                          CASE(comes_back_when_the_phones_have_gone),
                          CASE(waits_double_and_are_forgotten),
                          CASE(never_off_for_good),
                          CASE(not_a_member),
                          CASE(a_start_clears_the_strikes),
                          CASE(buffer_sizes),
                      });
}
