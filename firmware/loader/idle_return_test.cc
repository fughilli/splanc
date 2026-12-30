#undef NDEBUG
#include "firmware/loader/idle_return.h"

#include <cassert>
#include <cstdio>
#include <functional>
#include <initializer_list>

using lm_loader::IdleReturn;

constexpr uint32_t kNever = 0;  // (a return is never at 0)

// Seconds after its start until the loader gives the lamp back (kNever: not within 3 hours),
// while `each` does something with it every second.
static uint32_t gives_back(uint32_t t0, const std::function<void(IdleReturn &, uint32_t s, uint32_t now)> &each) {
  IdleReturn r;
  r.begin(t0, IdleReturn::kIdleMs);
  for (uint32_t s = 0; s < 3 * 3600; s++) {
    const uint32_t now = t0 + s * 1000;
    if (r.due(now)) {
      assert(!r.due(now + 1));  // once
      return s;
    }
    each(r, s, now);
  }
  return kNever;
}

int main() {
  IdleReturn off;  // not started: never
  off.client(1), off.offer(1, 7), off.progress(1, 1 << 20), off.refused(1);
  assert(!off.due(1) && !off.due(3600 * 1000));

  // Also across the wrap of millis().
  for (uint32_t t0 : std::initializer_list<uint32_t>{1000, 0xFFFFFFFFu - 10 * 1000, 0xFFFFFFFFu - 400 * 1000}) {
    // Nobody there, or a connection that is only held open.
    assert(gives_back(t0, [](IdleReturn &, uint32_t, uint32_t) {}) == 300);
    // Clients that connect again and again: 15 minutes at most, however often.
    for (uint32_t every : {1u, 11u, 60u, 299u}) {
      assert(gives_back(t0, [=](IdleReturn &r, uint32_t s, uint32_t now) {
               if (s % every == 0) r.client(now);
             }) == 900);
    }

    // A refused offer: 30 s, also with a client that connects again and again, and with one
    // that keeps offering.
    for (uint32_t every : {1u, 11u}) {
      for (bool offers : {false, true}) {
        assert(gives_back(t0, [=](IdleReturn &r, uint32_t s, uint32_t now) {
                 if (s == 5 || (offers && s > 5 && s % every == 0)) r.refused(now);
                 if (s % every == 0) r.client(now);
               }) == 35);
      }
    }
    // Late in a visit a refusal gives no extra time.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s < 890) r.client(now);
             if (s >= 890) r.refused(now);
           }) == 900);
    // The right package within those 30 s is taken: the usual time again, for
    // clients too.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s == 5) r.refused(now);
             if (s == 20) r.offer(now, 7);
             if (s == 200) r.client(now);
           }) == 500);

    // Accepted offers without data: the limit holds.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s % 10 == 0) r.offer(now, 7);
           }) == 900);
    // Also when the start of the package comes again and again and it never gets further:
    // 5 minutes after the last new part.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s % 60 == 0) r.offer(now, 7);
             r.progress(now, (s % 60 + 1) * 1024);
           }) == 900);
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s == 0 || s >= 1000) r.client(now), r.offer(now, 7);
             r.progress(now, (s < 1000 ? s + 1 : 1000) * 1024);
           }) == 999 + 300);
    // Two packages by turns, too: only the first few changes count.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s % 60 == 0) r.offer(now, 7 + s / 60 % 2);
             r.progress(now, (s % 60 + 1) * 1024);
           }) == 900);
    // A trickle is no progress.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s % 10 == 0) r.client(now);
             r.progress(now, s);
           }) == 900);

    // An image that really comes in goes on past the limit, at 1 KB/s over a link that drops
    // every minute and starts over 8 KB back; and stops 5 minutes after it does.
    uint32_t at = 0;
    assert(gives_back(t0, [&](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s >= 2300) return;
             if (s % 60 == 0) at = at > 8192 ? at - 8192 : 0, r.client(now), r.offer(now, 7);
             r.progress(now, at += 1024);
           }) >= 2200 + 300);
    // A second package after the first one failed near its end.
    assert(gives_back(t0, [](IdleReturn &r, uint32_t s, uint32_t now) {
             if (s == 0) r.offer(now, 7);
             if (s == 1000) r.offer(now, 8);
             if (s < 2000) r.progress(now, (s % 1000 + 1) * 1024);
           }) == 1999 + 300);
  }
  puts("ok");
}
