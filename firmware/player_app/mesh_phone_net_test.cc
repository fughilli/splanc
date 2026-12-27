// Host tests for the safety net that gives the mesh's memory back to a phone (mesh_phone_net.h).
#include "firmware/player_app/mesh_phone_net.h"

#include <cassert>
#include <fstream>
#include <sstream>
#include <string>

#include "rr_case.h"

using namespace lm_mesh_phone_net;

namespace {
// The lamp as mesh_glue.h runs it: loop passes 10 ms apart.
struct Lamp {
  Net net;
  bool member = true, phone = false, room = true;
  uint32_t refused = 0;
  int64_t now = 1000;
  uint32_t off = 0, cuts = 0, cuts_lost = 0;  // cuts_lost: requests that find no command buffer

  void run(int64_t ms) {
    for (const int64_t end = now + ms; now < end; now += 10) {
      const Act a = net.step({now, member, phone, refused});
      if (a == Act::kOff) member = false, off++;
      if (a == Act::kCut) {
        assert(!member);  // the mesh's memory is free
        cuts++;
        if (cuts_lost != 0) {
          cuts_lost--;
        } else {
          phone = false;
        }
      }
      if (a == Act::kOn && room) member = true, net.came_back();
    }
  }
  // An allocation of `size` fails.
  void refuse(uint32_t size, bool dma) { refused += counts(size, dma, true, phone); }
  void refuse_wifi(uint32_t size) { refused += counts(size, true, false, phone); }  // its encryption
  void visit(bool short_of_memory, int64_t ms = 5000) {
    phone = true, run(1400);
    if (short_of_memory) refuse(324, true);
    run(ms), phone = false, run(9000);
  }
};
}  // namespace

// Each of them once, on a phone's connection: the mesh is off and the link has ended in a second.
static void test_any_bluetooth_refusal_fires_at_once() {
  const struct {
    uint32_t size;
    bool dma;
  } asked[] = {{292, true}, {276, true}, {324, true}, {116, true}, {2048, true}, {3844, false}, {2052, false}, {1536, false}};
  for (const auto &x : asked) {
    Lamp l;
    l.phone = true, l.run(5000);
    l.refuse(x.size, x.dma), l.run(1000);
    assert(l.off == 1 && l.cuts == 1 && !l.phone);
    Lamp k;  // in the pass in which the phone shows as connected
    k.run(5000), k.phone = true, k.refuse(x.size, x.dma), k.run(1000);
    assert(k.off == 1 && !k.phone);
    Lamp m;  // half a second before
    m.run(5000), m.refuse(x.size, x.dma), m.run(500);
    assert(m.off == 0);
    m.phone = true, m.run(1000);
    assert(m.off == 1 && !m.phone);
  }
}

// Ending the link takes a command buffer, which may be refused as well.
static void test_the_link_ends_even_if_not_at_first() {
  Lamp l;
  l.cuts_lost = 3;
  l.phone = true, l.run(1000), l.refuse(292, true), l.run(500);
  assert(l.off == 1 && l.phone);
  l.run(3 * kCutMs + 100);
  assert(l.cuts == 4 && !l.phone);
  l.phone = true, l.run(60000);  // it connects again and is left alone
  assert(l.cuts == 4 && l.phone);
}

// The outcome rule never saw these: the hello answered, then the controller has no memory to
// receive the request; 100 connections of 30 s, and one of an hour.
static void test_requests_the_lamp_never_receives() {
  Lamp l;
  int n = 0;
  for (; n < 100 && l.off == 0; n++) l.phone = true, l.run(800), l.refuse(292, true), l.run(30000), l.phone = false, l.run(5000);
  assert(n == 1 && l.off == 1);
  Lamp k;
  k.phone = true, k.run(800);
  int seconds = 0;
  for (; seconds < 3600 && k.phone; seconds++) k.refuse(292, true), k.run(1000);
  assert(seconds == 1 && k.off == 1);
}

static void test_a_phone_that_cannot_connect() {
  Lamp l;
  l.refuse(292, true), l.run(12000), l.refuse(292, true), l.run(12000);
  assert(l.off == 0);
  l.refuse(292, true), l.run(kLeaveMs + 20);
  assert(l.off == 1 && l.cuts == 0);
}

static void test_single_refusals_without_a_phone() {
  Lamp l;
  for (int i = 0; i < 1000; i++) l.refuse(292, true), l.run(kAloneMs / 2 + 100);
  for (int i = 0; i < 48; i++) l.refuse(292, true), l.run(3600 * 1000);
  assert(l.off == 0);
}

// Wi-Fi uploads, an effect's scratch, small ones: never, with a phone or without.
static void test_other_refusals_never_fire() {
  Lamp l;
  for (int i = 0; i < 20000; i++) {
    l.phone = i / 1000 % 2 != 0;
    l.refuse(1991, false), l.refuse(3072, false), l.refuse(4608, false), l.refuse(5992, false), l.refuse(24, true);
    l.run(100);
  }
  assert(l.off == 0);
}

static void test_no_shortage_never_fires() {
  Lamp l;
  for (int i = 0; i < 500; i++) l.visit(false, 45000);
  assert(l.off == 0);
}

static void test_comes_back_when_the_phones_have_gone() {
  Lamp l;
  l.visit(true);
  assert(l.off == 1);
  l.phone = true, l.run(3 * 3600 * 1000);  // a phone that stays is never cut off
  assert(!l.member && l.phone);
  l.phone = false, l.run(1000);
  assert(l.member && l.net.back == 1);  // off for over an hour: at once
}

static void test_waits_double_and_are_forgotten() {
  Lamp l;
  const int64_t want[] = {3, 6, 12, 24, 30, 30};
  for (int64_t m : want) {
    l.phone = true, l.run(1000), l.refuse(292, true), l.run(1000);  // the link ends within it
    assert(!l.member && !l.phone);
    l.run(m * 60000 - 2000);
    assert(!l.member);
    l.run(3000);
    assert(l.member);
  }
  l.run(kForgetMs);
  l.visit(true), l.run(kWaitMs);
  assert(l.member);
}

// Phones that look in every two minutes can't keep the mesh off, nor can a failed start.
static void test_never_off_for_good() {
  Lamp l;
  l.visit(true);
  for (int i = 0; i < 27; i++) l.run(105000), l.visit(false);
  assert(!l.member);
  l.run(kOffMaxMs / 2);
  assert(l.member);
  Lamp k;
  k.room = false;
  k.visit(true), k.run(2 * 3600 * 1000);
  assert(!k.member);
  k.room = true;
  k.run(kRetryMs + 20);
  assert(k.member);
}

// A lamp that isn't a member (listening, or no mesh) has nothing to give back here, and what
// was refused before the mesh started is no reason afterwards.
static void test_not_a_member() {
  Lamp l;
  l.member = false;
  for (int i = 0; i < 20; i++) l.visit(true);
  l.refuse(292, true), l.refuse(292, true), l.refuse(292, true), l.run(20);
  l.member = true, l.run(60000);
  assert(l.off == 0);
}

// Wi-Fi's encryption refused memory: with a phone connected the mesh goes off at once.
static void test_wifi_encryption_with_a_phone() {
  for (const uint32_t size : {1600u, 400u}) {
    Lamp l;
    l.phone = true, l.run(5000), l.refuse_wifi(size), l.run(1000);
    assert(l.off == 1 && !l.phone);
  }
}

// Without a phone never, however many; nor do they count when one connects right after.
// Bluetooth's own three still do.
static void test_wifi_encryption_without_a_phone() {
  Lamp l;
  for (int i = 0; i < 10000; i++) l.refuse_wifi(1600), l.refuse_wifi(400), l.run(100);
  l.refuse_wifi(1600), l.phone = true, l.run(5000);
  assert(l.off == 0);
  l.phone = false, l.run(1000);
  l.refuse(292, true), l.refuse_wifi(1600), l.run(1000), l.refuse(292, true), l.run(1000);
  assert(l.off == 0);
  l.refuse(292, true), l.run(1000);
  assert(l.off == 1);
}

// An app that links the lamp, or takes it out of its mesh, while the net keeps the mesh off:
// refused, so the stored membership stays; the mesh comes back to it.
static void test_an_app_joins_during_the_pause() {
  Lamp l;
  int stored = 1;  // the mesh the lamp belongs to
  const auto join = [&](int mesh) { return l.net.refuses_app() ? false : (stored = mesh, true); };
  l.phone = true, l.run(1000), l.refuse(292, true), l.run(1000);
  assert(l.off == 1);
  for (int i = 0; i < 100; i++) l.phone = true, assert(!join(2) && !join(1)), l.run(10000);
  l.phone = false, l.run(kWaitMs + 2 * kRetryMs);
  assert(stored == 1 && l.member && !l.net.refuses_app() && join(2));
}

// Off with nothing stored (left over the console, or never saved): not refused for good.
static void test_no_membership_is_not_stuck() {
  Net n;
  int64_t t = 1000000;
  n.step({t, true, true, 0});
  assert(n.step({t += 10, true, true, 1}) == Act::kTell && !n.refuses_app());
  assert(n.step({t += kLeaveMs, true, true, 1}) == Act::kOff && n.refuses_app());
  bool asked = false;
  for (const int64_t end = t + kWaitMs + 1000; t < end && !asked; t += 100) {
    assert(n.refuses_app());
    asked = n.step({t, false, false, 1}) == Act::kOn;
  }
  assert(asked);
  n.nothing_read(ENOMEM);  // the file didn't open for lack of memory: still a member, asked again
  assert(n.refuses_app());
  asked = false;
  for (const int64_t end = t + 2 * kRetryMs; t < end && !asked; t += 100) asked = n.step({t, false, false, 1}) == Act::kOn;
  assert(asked && n.refuses_app());
  n.nothing_read(ENOENT);
  assert(!n.refuses_app());
  for (int i = 0; i < 100000; i++) assert(n.step({t += 100, false, i % 2 != 0, 1}) == Act::kNone);
  n.step({t += 100, true, true, 1});  // a new mesh: the net works for it
  assert(n.step({t += 100, true, true, 2}) == Act::kTell);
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
static void test_an_effect_on_its_way_goes_first() {
  // Without one 0.4 s, as ever; with one the mesh stays until it is through, 1.7 s at most.
  for (const int64_t busy_ms : {0, 700, 1500, 60000}) {
    Net n;
    int64_t off = -1;
    assert(n.step({1000, true, true, 0}) == Act::kNone);
    assert(n.step({1010, true, true, 1}) == Act::kTell && n.holds_files(1010));
    for (int64_t t = 10; off < 0; t += 10) {
      assert(t < 5000);
      const Act a = n.step({1010 + t, true, true, 1, t < busy_ms});
      if (a == Act::kOff) off = t;
    }
    assert(off == (busy_ms < 400 ? 400 : busy_ms < 1700 ? busy_ms : 1700));
    // Files wait until the link has ended, and never for long.
    const int64_t at = 1010 + off;
    assert(n.holds_files(at) && !n.holds_files(at + 1500));
    assert(n.step({at + 10, false, true, 1}) == Act::kCut && n.holds_files(at + 10));
    assert(n.step({at + 20, false, false, 1}) == Act::kNone && !n.holds_files(at + 20));
  }
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "mesh_phone_net",
                      {
                          CASE(any_bluetooth_refusal_fires_at_once),
                          CASE(the_link_ends_even_if_not_at_first),
                          CASE(requests_the_lamp_never_receives),
                          CASE(a_phone_that_cannot_connect),
                          CASE(single_refusals_without_a_phone),
                          CASE(other_refusals_never_fire),
                          CASE(no_shortage_never_fires),
                          CASE(comes_back_when_the_phones_have_gone),
                          CASE(waits_double_and_are_forgotten),
                          CASE(never_off_for_good),
                          CASE(not_a_member),
                          CASE(wifi_encryption_with_a_phone),
                          CASE(wifi_encryption_without_a_phone),
                          CASE(an_app_joins_during_the_pause),
                          CASE(no_membership_is_not_stuck),
                          CASE(buffer_sizes),
                          CASE(an_effect_on_its_way_goes_first),
                      });
}
