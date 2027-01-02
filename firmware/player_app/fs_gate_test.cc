// Host tests for the transport gate (fs_gate.h, #2405): which messages wait for the fs writer,
// and the order of the answers when one waits.
#include "firmware/player_app/fs_gate.h"

#include <cassert>
#include <string>
#include <vector>

#include "rr_case.h"

using fs_gate::Msg;
using fs_gate::touches_flash;

static Msg submit(bool plain, uint32_t import_hash = 0, bool whole = true) {
  Msg m;
  m.effect = true;
  m.whole = whole;
  m.plain = plain;
  m.import_hash = import_hash;
  return m;
}
static Msg window(int kind, bool last) {
  Msg m;
  m.upload = true;
  m.kind = kind;
  m.last = last;
  return m;
}

static void test_plain_submit_does_not_wait() {
  assert(!touches_flash(submit(true), 0, 0));
  // Its module read ahead (or known absent): still no flash read.
  assert(!touches_flash(submit(true, 0x1234), 0x1234, 0));
  assert(!touches_flash(submit(true, 0x1234), 0, 0x1234));
  // A module not read ahead yet: read from the flash, so it waits.
  assert(touches_flash(submit(true, 0x1234), 0x9999, 0));
}

static void test_store_and_transition_wait() {
  assert(touches_flash(submit(false), 0, 0));  // store: true, or a power transition
  assert(touches_flash(submit(true, 0, false), 0, 0));  // the whole frame not seen: as before
}

static void test_upload_windows() {
  for (int kind = 2; kind <= 4; kind++) assert(!touches_flash(window(kind, false), 0, 0));  // RAM
  assert(touches_flash(window(3, true), 0, 0));  // groups: saved in place
  assert(touches_flash(window(4, true), 0, 0));  // a module: saved in place
  assert(touches_flash(window(0, false), 0, 0));  // a map window streams to a file
  assert(touches_flash(window(1, true), 0, 0));   // topology
  // An effect upload's last window: as the effect it completes.
  Msg e = window(2, true);
  e.effect = true;
  e.whole = true;
  e.plain = true;
  assert(!touches_flash(e, 0, 0));
  e.plain = false;
  assert(touches_flash(e, 0, 0));
  e.plain = true;
  e.whole = false;  // the window couldn't be put together with the rest: as before
  assert(touches_flash(e, 0, 0));
}

static void test_other_messages() {
  Msg m;
  assert(!touches_flash(m, 0, 0));  // a slider, a status question
  m.other_flash = true;             // a keypoint, a stored-map read...
  assert(touches_flash(m, 0, 0));
}

// A connection as the transports run it (netstack_transport.cpp, improv_ble_netstack.cpp): each
// pass handles messages in order and stops at the first one the gate holds; nothing behind it
// is read. Returns the answers, in order, over passes with the writer busy for `busy` passes.
static std::vector<std::string> run(const std::vector<std::pair<std::string, Msg>> &in, int busy) {
  std::vector<std::string> out;
  size_t next = 0;
  for (int pass = 0; next < in.size() && pass < 100; pass++) {
    const bool writing = pass < busy;
    while (next < in.size()) {
      if (writing && touches_flash(in[next].second, 0, 0)) break;  // offered again next pass
      out.push_back(in[next].first);
      next++;
    }
  }
  return out;
}

static void test_answer_order() {
  Msg slider;
  // A held store submit, then a plain one and a slider: answered in the order sent, the plain one
  // only after the store submit (never applied before it).
  const auto a = run({{"store", submit(false)}, {"plain", submit(true)}, {"slider", slider}}, 3);
  assert((a == std::vector<std::string>{"store", "plain", "slider"}));
  // While the writer writes, a plain submit and what follows go at once (pass 0).
  const auto b = run({{"plain", submit(true)}, {"slider", slider}, {"plain2", submit(true)}}, 1000);
  assert((b == std::vector<std::string>{"plain", "slider", "plain2"}));
  // A plain one first, then a store one: the plain one is not held up by the one behind it.
  std::vector<std::string> seen;
  size_t next = 0;
  const std::vector<std::pair<std::string, Msg>> c{{"plain", submit(true)}, {"store", submit(false)}};
  while (next < c.size() && !touches_flash(c[next].second, 0, 0)) seen.push_back(c[next++].first);
  assert((seen == std::vector<std::string>{"plain"}));
}

int main(int argc, char **argv) {
  return rr::RunCases(argc, argv, "fs_gate",
                      {
                          {"plain_submit_does_not_wait", test_plain_submit_does_not_wait},
                          {"store_and_transition_wait", test_store_and_transition_wait},
                          {"upload_windows", test_upload_windows},
                          {"other_messages", test_other_messages},
                          {"answer_order", test_answer_order},
                      });
}
