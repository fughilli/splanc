// Every order of "a cache miss pauses" and "the tick ends the pause" around the five looks: an
// unfinished erase must never be taken for a finished one, a finished one must be accepted.
#include <assert.h>
#include <stdio.h>

#include "firmware/player_app/flash_suspend/lm_pause.h"

struct Chip {
  bool erasing, paused, ctl;  // ctl: the controller's flag
  void miss() { if (erasing && !paused) paused = ctl = true; }
  void tick_resume() { if (paused) paused = ctl = false; }
  unsigned sr1() const { return erasing && !paused ? 1 : 0; }
  unsigned sr2() const { return paused ? 0x80 : 0; }
};

int main() {
  int looks = 0, weak = 0;
  // Per gap (before each of the 5 looks): nothing, a pause, or the tick's resume. The tick comes
  // once a ms and a look takes some 10 us, so at most one resume per look.
  for (int code = 0; code < 243; code++)
    for (int start = 0; start < 2; start++) {
      Chip c{true, start == 1, start == 1};
      int k = code, res = 0;
      auto gap = [&] { int a = k % 3; k /= 3; if (a == 1) c.miss(); if (a == 2) { res++; c.tick_resume(); } };
      gap(); const bool b = c.ctl;
      gap(); const unsigned s1 = c.sr1();
      gap(); const unsigned s2 = c.sr2();
      gap(); const unsigned s1b = c.sr1();
      gap(); const bool a = c.ctl;
      if (res > 1) continue;
      looks++;
      assert(lm_pause_look(b, s1, s2, s1b, a) != LM_PAUSE_DONE);
      if (!b && !(s1 & 1)) weak++;  // the vendor's test (flag, then BUSY) would have said "done"
    }
  assert(weak > 0);
  assert(lm_pause_look(false, 0, 0, 0, false) == LM_PAUSE_DONE);
  assert(lm_pause_look(false, 0, 0x80, 0, false) == LM_PAUSE_BY_CHIP);
  volatile lm_pause_t p = {};
  assert(!lm_pause_tick(&p, false) && p.paused_ms == 0);
  lm_pause_begin(&p);
  for (int i = 0; i < 1000; i++) assert(!lm_pause_tick(&p, false));  // a long erase without pauses
  for (int i = 1; i < LM_PAUSE_CAP_MS; i++) assert(!lm_pause_tick(&p, true));
  assert(!p.capped && lm_pause_tick(&p, true) && p.capped && lm_pause_tick(&p, false));
  // The next erase is paused before the wait for it begins: a full 60 ms again, not at once.
  lm_pause_end(&p);
  assert(!lm_pause_tick(&p, true) && !p.capped);
  lm_pause_begin(&p);
  assert(!p.capped && p.paused_ms == 0);
  // A wait that gave up and left the erase paused: the tick still ends the pause.
  lm_pause_end(&p);
  for (int i = 1; i < LM_PAUSE_CAP_MS; i++) assert(!lm_pause_tick(&p, true));
  assert(lm_pause_tick(&p, true));
  printf("%d orders, %d where the vendor's test would be wrong\n", looks, weak);
}
