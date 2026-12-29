// map_reply.h: a map upload's reply waits for its flash commit; a failed commit answers an
// error, never the "saved" reply.
#include "map_reply.h"

#include <cassert>
#include <cstdio>

using map_reply::Out;

int main() {
  const uint8_t ok_reply[] = {1, 2, 3, 4};
  {  // held, then the commit lands: the reply goes out as it was, to the sender
    map_reply::Slot s;
    map_reply::Release prev;
    const uint32_t q = map_reply::next_seq(s);
    assert(map_reply::hold(s, q, 2, ok_reply, sizeof ok_reply, &prev) && prev.out == Out::kNone);
    map_reply::Release r = map_reply::done(s, q, true);
    assert(r.out == Out::kReply && r.src == 2 && r.len == sizeof ok_reply && memcmp(r.bytes, ok_reply, 4) == 0);
    assert(!s.held && map_reply::done(s, q, true).out == Out::kNone);  // once
  }
  {  // the commit fails (flash full / write error): the app gets an error, not "saved"
    map_reply::Slot s;
    const uint32_t q = map_reply::next_seq(s);
    assert(map_reply::hold(s, q, 1, ok_reply, sizeof ok_reply, nullptr));
    map_reply::Release r = map_reply::done(s, q, false);
    assert(r.out == Out::kError && r.src == 1);
    assert(!s.held);
  }
  {  // a newer upload of the same kind before the commit: the older sender hears it isn't kept
    map_reply::Slot s;
    const uint8_t newer[] = {9, 9};
    map_reply::Release prev;
    const uint32_t q1 = map_reply::next_seq(s);
    assert(map_reply::hold(s, q1, 1, ok_reply, sizeof ok_reply, &prev));
    const uint32_t q2 = map_reply::next_seq(s);
    assert(q2 != q1);
    assert(map_reply::hold(s, q2, 2, newer, sizeof newer, &prev));
    assert(prev.out == Out::kSuperseded && prev.src == 1);
    // The older commit was already being written: its result releases nothing.
    assert(map_reply::done(s, q1, false).out == Out::kNone && s.held);
    map_reply::Release r = map_reply::done(s, q2, true);
    assert(r.out == Out::kReply && r.src == 2 && r.len == 2 && r.bytes[0] == 9);
  }
  {  // too big to hold, or empty: answered at once by the caller (nothing held)
    map_reply::Slot s;
    uint8_t big[map_reply::kCap + 1] = {};
    assert(!map_reply::hold(s, map_reply::next_seq(s), 1, big, sizeof big, nullptr));
    assert(!map_reply::hold(s, map_reply::next_seq(s), 1, big, 0, nullptr));
    assert(!s.held && map_reply::done(s, map_reply::next_seq(s) - 1, false).out == Out::kNone);
  }
  printf("map_reply_test: PASS\n");
  return 0;
}
