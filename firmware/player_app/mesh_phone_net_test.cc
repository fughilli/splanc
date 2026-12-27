// Host tests for the safety net that gives the mesh's memory back to a phone (mesh_phone_net.h).
#include "firmware/player_app/mesh_phone_net.h"

#include <cassert>

#include "rr_case.h"

using namespace lm_mesh_phone_net;

namespace {
struct Lamp {
  Net net;
  In in{0, true, false, 0, 0, false, false};
  bool room = true;
  uint32_t off = 0;
  // `ms` of loop passes, 10 ms apart, as mesh_glue.h runs them.
  void run(int64_t ms) {
    for (const int64_t end = in.now_ms + ms; in.now_ms < end; in.now_ms += 10) {
      const Act a = net.step(in);
      if (a == Act::kOff) in.member = false, off++;
      if (a == Act::kOn && room) in.member = true, net.came_back(in);
    }
  }
  // A phone's visit: refusals 1.4 s after it connects, the answer (if any) after them.
  void visit(uint32_t refusals, bool answered, int64_t ms = 14000) {
    in.phone = true;
    run(1400);
    in.refused += refusals;
    run(600);
    if (answered) in.delivered++;
    run(ms - 2000);
    in.phone = false;
    run(1000);
  }
};
}  // namespace

static void test_silent_connection_fires_at_once() {
  Lamp l;
  l.in.phone = true;
  l.run(1400);
  l.in.refused += 3;
  l.run(kSettleMs + kLeaveMs + 20);
  assert(l.off == 1 && !l.in.member && l.net.fired == 1);
}

// Refusals while no phone gets as far as a connection count too.
static void test_no_connection_possible() {
  Lamp l;
  l.run(10);
  l.in.refused += 3;
  l.run(5000);
  assert(l.off == 1);
}

static void test_stuck_answer_fires_with_one_refusal() {
  Lamp l;
  l.in.phone = true;
  l.in.stuck = true;  // a poor link alone: never
  l.run(60000);
  assert(l.off == 0);
  l.in.refused++;
  l.run(1000);
  assert(l.off == 1);
}

static void test_three_silent_connections() {
  Lamp l;
  l.visit(1, false);
  l.visit(1, false);
  assert(l.off == 0);
  l.visit(1, false);
  assert(l.off == 1);
}

// 580+580 while requests are still answered: refusals, but every connection gets its answer.
static void test_answering_lamp_never_fires() {
  Lamp l;
  for (uint32_t i = 0; i < 500; i++) l.visit(i % 4, true);
  assert(l.off == 0 && l.net.fired == 0);
  for (uint32_t i = 0; i < 50; i++) l.visit(0, false);  // a phone that only looks
  assert(l.off == 0);
}

static void test_comes_back_when_the_phones_have_gone() {
  Lamp l;
  l.visit(3, false);
  assert(l.off == 1);
  l.in.phone = true;  // a phone that stays is never cut off
  l.run(3 * 3600 * 1000);
  assert(!l.in.member);
  l.in.phone = false;
  l.run(1000);
  assert(l.in.member && l.net.back == 1);  // off for over an hour: at once
}

static void test_waits_double_and_are_forgotten() {
  Lamp l;
  const int64_t want[] = {3, 6, 12, 24, 30, 30};
  for (int64_t m : want) {
    l.visit(3, false);
    assert(!l.in.member);
    l.run(m * 60000 - 2000);
    assert(!l.in.member);
    l.run(3000);
    assert(l.in.member);
  }
  l.run(kForgetMs);
  l.visit(3, false);
  l.run(kWaitMs + 1000);
  assert(l.in.member);
}

// Phones that look in every two minutes can't keep the mesh off, nor can a failed start.
static void test_never_off_for_good() {
  Lamp l;
  l.visit(3, false);
  for (int i = 0; i < 29; i++) l.run(100000), l.visit(0, true, 4000);
  assert(!l.in.member);
  l.run(kOffMaxMs / 2);
  assert(l.in.member);
  Lamp k;
  k.room = false;
  k.visit(3, false);
  k.run(2 * 3600 * 1000);
  assert(!k.in.member);
  k.room = true;
  k.run(kRetryMs + 20);
  assert(k.in.member);
}

// A lamp used over Wi-Fi: nobody connects over Bluetooth, and now and then something is refused.
static void test_single_refusals_without_a_phone() {
  Lamp l;
  l.run(10);
  for (int i = 0; i < 48; i++) l.in.refused++, l.run(3600 * 1000);
  for (int i = 0; i < 1000; i++) l.in.refused++, l.run(kStaleMs + 10);
  assert(l.off == 0);
  l.in.refused++;  // three close together: a phone can't even connect
  l.run(5000);
  l.in.refused += 2;
  l.run(kSettleMs + kLeaveMs + 20);
  assert(l.off == 1);
}

// The same with a phone that stays connected and asks nothing.
static void test_single_refusals_with_an_idle_phone() {
  Lamp l;
  l.in.phone = true;
  l.run(10);
  for (int i = 0; i < 48; i++) l.in.refused++, l.run(3600 * 1000);
  assert(l.off == 0);
}

// Connections a day apart are no row.
static void test_bad_connections_far_apart() {
  Lamp l;
  for (int i = 0; i < 20; i++) l.visit(1, false), l.run(kRowMs);
  assert(l.off == 0);
}

// Refused again and again, never three seconds of quiet, the phone stays.
static void test_refusals_that_do_not_stop() {
  Lamp l;
  l.in.phone = true;
  l.run(1400);
  for (int i = 0; i < 5; i++) l.in.refused++, l.run(2000);
  assert(l.off == 0);
  for (int i = 0; i < 2; i++) l.in.refused++, l.run(2000);
  assert(l.off == 1);
}

// The small hello gets through, the answer the phone came for loses a piece, every time.
static void hello_then(Lamp &l, bool lost, bool again) {
  Answers a;
  uint32_t pieces = 0;
  const uint32_t d0 = l.in.delivered;
  const auto pass = [&](bool wait) {
    l.in.delivered = d0 + a.step(wait, l.in.phone, pieces);
    l.in.holed = a.holed;
    l.run(200);
  };
  l.in.phone = true;
  pass(false);
  pass(true);
  pass(false);  // the hello
  if (lost) l.in.refused++, pieces++;
  pass(true);
  pass(false);
  if (again) pass(true), pass(false);
  l.run(20000);
  l.in.phone = false;
  pass(false);
  l.run(9000);
}
static void test_hello_answered_request_lost() {
  Lamp l;
  hello_then(l, true, false);
  hello_then(l, true, false);
  assert(l.off == 0);
  hello_then(l, true, false);
  assert(l.off == 1);
  Lamp k;  // asked again and answered whole: fine
  for (int i = 0; i < 20; i++) hello_then(k, true, true);
  assert(k.off == 0);
  Lamp m;  // a good connection ends the row
  for (int i = 0; i < 20; i++) hello_then(m, i % 3 != 2, false);
  assert(m.off == 0);
}

// What the board showed: some pieces of the answer lost, the rest acknowledged at once.
static void test_a_partly_lost_answer_is_none() {
  Answers a;
  assert(a.step(false, true, 0) == 0);
  assert(a.step(true, true, 0) == 0 && a.step(false, true, 0) == 1);  // whole
  assert(a.step(true, true, 2) == 1 && a.step(false, true, 2) == 1);  // two pieces lost
  assert(a.step(true, true, 2) == 1 && a.step(true, true, 3) == 1);   // lost while waiting
  assert(a.step(false, true, 3) == 1);
  assert(a.step(false, true, 5) == 1);  // all of it lost: nothing ever waits
  assert(a.step(true, true, 5) == 1 && a.step(false, true, 5) == 2);  // the next one is whole
  assert(a.step(true, true, 5) == 2 && a.step(false, false, 5) == 2);  // the phone has gone
  Lamp l;
  l.in.phone = true;
  l.run(1400);
  l.in.refused += 3;
  Answers b;
  b.step(false, true, 0);
  b.step(true, true, 3);
  l.in.delivered = b.step(false, true, 3);
  l.run(kSettleMs + kLeaveMs + 20);
  assert(l.off == 1);
}

static void test_refusals_before_the_first_step() {
  Lamp l;
  l.in.refused = 8;
  l.run(60000);
  assert(l.off == 0);
}

// A lamp that isn't a member (listening, or no mesh) has nothing to give back here.
static void test_not_a_member() {
  Lamp l;
  l.in.member = false;
  for (int i = 0; i < 20; i++) l.visit(4, false);
  assert(l.off == 0);
  l.in.member = true;  // joins now: old refusals don't count
  l.run(60000);
  assert(l.off == 0);
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_phone_net",
                      {
                          {"silent_connection_fires_at_once", test_silent_connection_fires_at_once},
                          {"no_connection_possible", test_no_connection_possible},
                          {"stuck_answer_fires_with_one_refusal", test_stuck_answer_fires_with_one_refusal},
                          {"three_silent_connections", test_three_silent_connections},
                          {"answering_lamp_never_fires", test_answering_lamp_never_fires},
                          {"comes_back_when_the_phones_have_gone", test_comes_back_when_the_phones_have_gone},
                          {"waits_double_and_are_forgotten", test_waits_double_and_are_forgotten},
                          {"never_off_for_good", test_never_off_for_good},
                          {"single_refusals_without_a_phone", test_single_refusals_without_a_phone},
                          {"single_refusals_with_an_idle_phone", test_single_refusals_with_an_idle_phone},
                          {"bad_connections_far_apart", test_bad_connections_far_apart},
                          {"refusals_that_do_not_stop", test_refusals_that_do_not_stop},
                          {"hello_answered_request_lost", test_hello_answered_request_lost},
                          {"a_partly_lost_answer_is_none", test_a_partly_lost_answer_is_none},
                          {"refusals_before_the_first_step", test_refusals_before_the_first_step},
                          {"not_a_member", test_not_a_member},
                      });
}
