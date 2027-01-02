// map_reply.h: a map upload's reply waits for its flash commit; a failed commit answers an
// error, never the "saved" reply; a client that left gets nothing; a failed save that is still
// the latest sends the lamp back to its stored map.
#include "map_reply.h"

#include <cassert>
#include <cstdio>

using map_reply::Out;

int main() {
  const uint8_t ok_reply[] = {1, 2, 3, 4};
  {  // held, then the commit lands: the reply goes out as it was, to the sender
    map_reply::Slot s;
    map_reply::Release prev;
    const uint32_t q = map_reply::take_seq(s);
    assert(map_reply::hold(s, q, 2, 7, ok_reply, sizeof ok_reply, &prev) && prev.out == Out::kNone);
    map_reply::Release r = map_reply::done(s, q, true);
    assert(r.out == Out::kReply && r.src == 2 && r.conn == 7 && r.len == sizeof ok_reply &&
           memcmp(r.bytes, ok_reply, 4) == 0);
    assert(!s.held && map_reply::done(s, q, true).out == Out::kNone);  // once
    assert(!map_reply::restore_due(s, q, true));  // stored: nothing to go back to
  }
  {  // the commit fails (flash full / write error): the app gets an error, not "saved", and
     // the lamp goes back to the stored map
    map_reply::Slot s;
    const uint32_t q = map_reply::take_seq(s);
    assert(map_reply::hold(s, q, 1, 1, ok_reply, sizeof ok_reply, nullptr));
    map_reply::Release r = map_reply::done(s, q, false);
    assert(r.out == Out::kError && r.src == 1 && r.conn == 1);
    assert(!s.held);
    assert(map_reply::restore_due(s, q, false));
  }
  {  // a newer upload of the same kind before the commit: the older sender hears it isn't kept
    map_reply::Slot s;
    const uint8_t newer[] = {9, 9};
    map_reply::Release prev;
    const uint32_t q1 = map_reply::take_seq(s);
    assert(map_reply::hold(s, q1, 1, 3, ok_reply, sizeof ok_reply, &prev));
    const uint32_t q2 = map_reply::take_seq(s);
    assert(q2 != q1);
    assert(map_reply::hold(s, q2, 2, 4, newer, sizeof newer, &prev));
    assert(prev.out == Out::kSuperseded && prev.src == 1 && prev.conn == 3);
    // The older commit was already being written: its result releases nothing, and its
    // failure doesn't reload the stored map (map_superseded: the newer map stays).
    assert(map_reply::done(s, q1, false).out == Out::kNone && s.held);
    assert(!map_reply::restore_due(s, q1, false));
    map_reply::Release r = map_reply::done(s, q2, true);
    assert(r.out == Out::kReply && r.src == 2 && r.conn == 4 && r.len == 2 && r.bytes[0] == 9);
  }
  {  // a newer upload arrives while a failed one waits for its reload (or one saved in place,
     // with no reply held): the newer one wins, no reload
    map_reply::Slot s;
    const uint32_t q1 = map_reply::take_seq(s);
    assert(map_reply::hold(s, q1, 1, 1, ok_reply, sizeof ok_reply, nullptr));
    assert(map_reply::done(s, q1, false).out == Out::kError);
    (void)map_reply::take_seq(s);  // the newer save (in place: nothing held)
    assert(!map_reply::restore_due(s, q1, false));
  }
  {  // the client leaves while its reply waits: dropped, and the next client in the same slot
     // gets nothing when the commit lands; nothing stays held
    map_reply::Slot s;
    const uint32_t q = map_reply::take_seq(s);
    assert(map_reply::hold(s, q, 1, 2, ok_reply, sizeof ok_reply, nullptr));
    assert(!map_reply::gone(s, 1, 3));  // another session: not this one's reply
    assert(!map_reply::gone(s, 2, 2));  // another transport
    assert(s.held);
    assert(map_reply::gone(s, 1, 2));
    assert(!s.held);
    assert(map_reply::done(s, q, true).out == Out::kNone);
    assert(map_reply::done(s, q, false).out == Out::kNone);
    // ...a failed save still sends the lamp back to its stored map (the lamp isn't the client)
    assert(map_reply::restore_due(s, q, false));
    // ...and the next upload holds as usual
    const uint32_t q2 = map_reply::take_seq(s);
    map_reply::Release prev;
    assert(map_reply::hold(s, q2, 1, 2, ok_reply, sizeof ok_reply, &prev) && prev.out == Out::kNone);
  }
  {  // the old map's LED groups: gone once the new map is stored, kept when its save fails
    map_reply::Leftovers l;
    assert(!l.done(true, true));  // the stored map again: nothing to drop
    l.replaced();
    assert(!l.done(false, true));
    assert(!l.done(true, true));  // (a later save of the kept map's fixture doesn't drop them)
    l.replaced();
    assert(l.done(true, true));
    assert(!l.done(true, true));  // once
    // two uploads: the older one's save fails, the newer one is stored
    l.replaced();
    l.replaced();
    assert(!l.done(false, false));
    assert(l.done(true, true));
    // ...the older one is stored, the newer one fails: the stored map is the older upload
    l.replaced();
    l.replaced();
    assert(l.done(true, false));
    assert(!l.done(false, true));
  }
  {  // too big to hold, or empty: answered at once by the caller (nothing held)
    map_reply::Slot s;
    uint8_t big[map_reply::kCap + 1] = {};
    assert(!map_reply::hold(s, map_reply::take_seq(s), 1, 1, big, sizeof big, nullptr));
    const uint32_t q = map_reply::take_seq(s);
    assert(!map_reply::hold(s, q, 1, 1, big, 0, nullptr));
    assert(!s.held && map_reply::done(s, q, false).out == Out::kNone);
  }
  printf("map_reply_test: PASS\n");
  return 0;
}
