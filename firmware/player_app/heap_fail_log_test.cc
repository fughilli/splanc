// heap_fail_log.h: the hook records, loopTask prints; failures past what was printed are counted,
// and a failure while printing (a failure inside the failure) neither recurses nor is lost.
#include "firmware/player_app/heap_fail_log.h"

#include <cassert>
#include <cstdio>
#include <cstring>
#include <random>
#include <type_traits>
#include <vector>

using heap_fail::Log;
using heap_fail::Rec;

static std::vector<Rec> take(Log &l, unsigned max, uint32_t *lost) {
  std::vector<Rec> out;
  *lost = heap_fail::drain(l, max, [&](const Rec &r) { out.push_back(r); });
  return out;
}

// The C6 layout (Slots in RTC no-init, `head` in .bss).
struct Split {
  std::atomic<uint32_t> head{0};
  heap_fail::Slots s;
  // RTC no-init after a power-on (garbage) or a reset (the last boot's records).
  void garbage(uint32_t seed) {
    std::mt19937 g(seed);
    auto *p = reinterpret_cast<unsigned char *>(&s);
    for (size_t i = 0; i < sizeof s; i++) p[i] = (unsigned char)g();
  }
};

static std::vector<Rec> take(Split &l, unsigned max, uint32_t *lost) {
  std::vector<Rec> out;
  *lost = heap_fail::drain(l.head, l.s, max, [&](const Rec &r) { out.push_back(r); });
  return out;
}

static void split_tests() {
  uint32_t lost = 0;
  for (uint32_t seed = 0; seed < 200; seed++) {  // garbage in every slot, then a boot: nothing shown
    Split l;
    l.garbage(seed);
    heap_fail::clear(l.s);
    assert(heap_fail::pending(l.head, l.s) == 0);
    assert(take(l, 8, &lost).empty() && lost == 0);
  }
  {  // the last boot's records, every sequence number matching a fresh boot's first record
     // numbers (the worst garbage): clear() hides them all
    Split l;
    for (unsigned k = 0; k < heap_fail::kSlots; k++) {
      l.s.seq[k] = k + 1;
      l.s.rec[k] = heap_fail::RawRec{0xdead, 0xdead, 0xdead, "old", 0xdead};
    }
    l.s.tail = 0;
    heap_fail::clear(l.s);
    assert(take(l, 8, &lost).empty() && lost == 0);
    heap_fail::record(l.head, l.s, 12, 0x80c, "new", 34, 56);  // this boot's first: only it
    auto r = take(l, 8, &lost);
    assert(r.size() == 1 && r[0].size == 12 && r[0].free_b == 34 && r[0].pc == 56 && lost == 0);
    assert(std::strcmp(r[0].fn, "new") == 0);
  }
  for (uint32_t seed = 0; seed < 50; seed++) {  // after garbage + clear, a partial fill: exactly what
                                                // this boot wrote, never a garbage slot
    Split l;
    l.garbage(seed);
    heap_fail::clear(l.s);
    const uint32_t n = seed % 12;
    for (uint32_t i = 0; i < n; i++) heap_fail::record(l.head, l.s, 500 + i, 0, "m", 0, 0);
    auto r = take(l, 16, &lost);
    const uint32_t shown = n < heap_fail::kSlots ? n : heap_fail::kSlots;
    assert(r.size() == shown && lost == n - shown);
    for (uint32_t j = 0; j < shown; j++) assert(r[j].size == 500 + (n - shown) + j);
  }
  {  // the same cases as Log: order, values, passes, overwrite counted
    Split l;
    l.garbage(7);
    heap_fail::clear(l.s);
    heap_fail::record(l.head, l.s, 292, 0x80c, "heap_caps_malloc", 1164, 0x40801234);
    heap_fail::record(l.head, l.s, 20, 0x80c, "heap_caps_malloc", 1100, 0);
    auto r = take(l, 8, &lost);
    assert(r.size() == 2 && lost == 0 && r[0].size == 292 && r[0].caps == 0x80c && r[0].pc == 0x40801234);
    assert(take(l, 8, &lost).empty() && lost == 0);
    for (uint32_t i = 0; i < 6; i++) heap_fail::record(l.head, l.s, 100 + i, 0, "m", 0, 0);
    auto a = take(l, 4, &lost);
    assert(a.size() == 4 && lost == 0 && heap_fail::pending(l.head, l.s) == 2);
    auto b = take(l, 4, &lost);
    assert(b.size() == 2 && b[0].size == 104 && lost == 0);
    for (uint32_t i = 0; i < 12; i++) heap_fail::record(l.head, l.s, 1000 + i, 0, "m", 0, 0);
    auto c = take(l, 8, &lost);
    assert(lost == 4 && c.size() == 8 && c.front().size == 1004 && c.back().size == 1011);
  }
  {  // a failure inside the failure: no recursion, the nested one comes out of the next pass
    Split l;
    l.garbage(9);
    heap_fail::clear(l.s);
    heap_fail::record(l.head, l.s, 324, 0x80c, "heap_caps_malloc", 240, 0);
    int emitted = 0, depth = 0, max_depth = 0;
    lost = heap_fail::drain(l.head, l.s, 8, [&](const Rec &) {
      depth++;
      max_depth = depth > max_depth ? depth : max_depth;
      emitted++;
      heap_fail::record(l.head, l.s, 92, 0x1800, "heap_caps_malloc", 60, 0);
      depth--;
    });
    assert(emitted == 1 && max_depth == 1 && lost == 0);
    auto next = take(l, 8, &lost);
    assert(next.size() == 1 && next[0].size == 92 && lost == 0);
    for (int pass = 0; pass < 100; pass++) {  // every print refused: never more than kSlots behind
      heap_fail::drain(l.head, l.s, 8, [&](const Rec &) { heap_fail::record(l.head, l.s, 92, 0, "m", 0, 0); });
      assert(heap_fail::pending(l.head, l.s) <= heap_fail::kSlots);
    }
  }
  {  // a slot being written when loopTask reads it (an interrupt mid-record): skipped, counted
    Split l;
    heap_fail::clear(l.s);
    heap_fail::record(l.head, l.s, 7, 0, "m", 0, 0);
    l.s.seq[0] = 0;
    auto r = take(l, 8, &lost);
    assert(r.empty() && lost == 1);
  }
  {  // the counter wraps: still in order, still counted
    Split l;
    heap_fail::clear(l.s);
    l.head.store(0xFFFFFFFEu);
    l.s.tail = 0xFFFFFFFEu;
    for (uint32_t i = 0; i < 4; i++) heap_fail::record(l.head, l.s, 50 + i, 0, "m", 0, 0);
    auto r = take(l, 8, &lost);
    assert(r.size() == 4 && r[0].size == 50 && r[3].size == 53 && lost == 0);
  }
  static_assert(std::is_trivial<heap_fail::Slots>::value, "Slots lives in no-init RAM");
}

int main() {
  uint32_t lost = 0;
  {  // nothing recorded: nothing printed, nothing lost
    Log l;
    assert(take(l, 8, &lost).empty() && lost == 0);
  }
  {  // records come out once, oldest first, with what was recorded
    Log l;
    heap_fail::record(l, 292, 0x80c, "heap_caps_malloc", 1164, 0x40801234);
    heap_fail::record(l, 20, 0x80c, "heap_caps_malloc", 1100, 0);
    auto r = take(l, 8, &lost);
    assert(r.size() == 2 && lost == 0);
    assert(r[0].size == 292 && r[0].caps == 0x80c && r[0].free_b == 1164 && r[0].pc == 0x40801234);
    assert(r[1].size == 20);
    assert(take(l, 8, &lost).empty() && lost == 0 && heap_fail::pending(l) == 0);
  }
  {  // more than one pass prints: the rest waits for the next pass, none lost
    Log l;
    for (uint32_t i = 0; i < 6; i++) heap_fail::record(l, 100 + i, 0, "m", 0, 0);
    auto a = take(l, 4, &lost);
    assert(a.size() == 4 && lost == 0 && heap_fail::pending(l) == 2);
    auto b = take(l, 4, &lost);
    assert(b.size() == 2 && b[0].size == 104 && lost == 0);
  }
  {  // a dozen in a row (a memory test): the newest 8 shown, the 4 overwritten counted
    Log l;
    for (uint32_t i = 0; i < 12; i++) heap_fail::record(l, 1000 + i, 0, "m", 0, 0);
    auto r = take(l, 8, &lost);
    assert(lost == 4 && r.size() == 8 && r.front().size == 1004 && r.back().size == 1011);
    assert(take(l, 8, &lost).empty() && lost == 0);
  }
  {  // a failure inside the failure: printing a record is refused memory and records again.
     // It must not recurse, must end, and the nested failure comes out of the next pass.
    Log l;
    heap_fail::record(l, 324, 0x80c, "heap_caps_malloc", 240, 0);
    int emitted = 0, depth = 0, max_depth = 0;
    lost = heap_fail::drain(l, 8, [&](const Rec &r) {
      depth++;
      max_depth = depth > max_depth ? depth : max_depth;
      emitted++;
      heap_fail::record(l, 92, 0x1800, "heap_caps_malloc", 60, 0);  // the line's buffer refused
      depth--;
      (void)r;
    });
    assert(emitted == 1 && max_depth == 1 && lost == 0);
    auto next = take(l, 8, &lost);
    assert(next.size() == 1 && next[0].size == 92 && lost == 0);
  }
  {  // every print refused, for many passes: one record per print, never more than kSlots behind
    Log l;
    heap_fail::record(l, 1, 0, "m", 0, 0);
    for (int pass = 0; pass < 100; pass++) {
      heap_fail::drain(l, 8, [&](const Rec &) { heap_fail::record(l, 92, 0, "m", 0, 0); });
      assert(heap_fail::pending(l) <= heap_fail::kSlots);
    }
  }
  {  // a slot being written when loopTask reads it (an interrupt mid-record): skipped, counted
    Log l;
    heap_fail::record(l, 7, 0, "m", 0, 0);
    l.seq[0].store(0);  // as record() leaves it until the record is whole
    auto r = take(l, 8, &lost);
    assert(r.empty() && lost == 1);
  }
  {  // the counter wraps (2^32 failures): still in order, still counted
    Log l;
    l.head.store(0xFFFFFFFEu);
    l.tail = 0xFFFFFFFEu;
    for (uint32_t i = 0; i < 4; i++) heap_fail::record(l, 50 + i, 0, "m", 0, 0);
    auto r = take(l, 8, &lost);
    assert(r.size() == 4 && r[0].size == 50 && r[3].size == 53 && lost == 0);
  }
  split_tests();
  std::puts("heap_fail_log_test: ok");
  return 0;
}
