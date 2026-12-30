// long_frame.h: how long a frame holds the player lock, and that it leaves no LED out.
#include "firmware/player_app/long_frame.h"

#include <cstdio>
#include <cstdlib>
#include <initializer_list>

using lm_longframe::BatchHold;
using lm_longframe::CoreShare;
using lm_longframe::Hold;
using lm_longframe::SplitFrame;

#define CHECK(c)                                          \
  do {                                                    \
    if (!(c)) {                                           \
      printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      exit(1);                                            \
    }                                                     \
  } while (0)

struct Run {
  uint32_t leds, pauses, longest_hold_ms, frame_ms, paused_ms;
};

// The render loop's use of it: `n` LEDs of `led_us` each, from counter value `t`.
static Run frame(uint32_t n, uint32_t led_us, uint32_t hz, uint32_t t) {
  const uint32_t ms = hz / 1000;
  const uint32_t t0 = t;
  Hold hold(t, hz);
  uint32_t locked = t;
  uint64_t total = 0;
  Run r{};
  for (uint32_t i = 0; i < n; i++) {
    if (hold.due(t)) {
      const uint32_t held = (t - locked) / ms;
      if (held > r.longest_hold_ms) r.longest_hold_ms = held;
      const uint32_t began = t;
      t += lm_longframe::kPauseMs * ms;
      total += lm_longframe::kPauseMs;
      hold.resumed(began, t, lm_longframe::kPauseMs * 1000);
      locked = t;
      r.pauses++;
    }
    t += led_us * (hz / 1000000);
    r.leds++;
  }
  r.paused_ms = hold.paused_c() / ms;
  r.frame_ms = (uint32_t)(total + (uint64_t)n * led_us / 1000);
  (void)t0;
  return r;
}

// The P4: frames of 1,024 LEDs split across two cores through the lamp's own CoreShare, in
// virtual time. `slow(frame, led)`: the LED runs into the step limit. Beside them the network
// loop, whose passes need `kPassMs` of the CPU and get it only in the pauses and between frames.
struct P4 {
  uint32_t longest_pass_ms = 0, longest_hold_ms = 0, by_led_frames = 0, frame_ms = 0;
};
// Measured on the lamp, 2026-12-29: with a loop, 16 LEDs in one call took 450 ms and one LED
// 100 ms. The lanes try all LEDs of a call together first and run into the limit once (77 ms),
// then the call goes on one LED at a time (23 ms). A usual LED takes 0.03 ms.
constexpr uint32_t kLanesUs = 77000, kCutUs = 23000, kUsualUs = 30;
struct Costs {
  uint32_t cut_us = kCutUs, lanes_us = kLanesUs;
  bool whole_calls = false;  // what the lamp did before: a call shades all its LEDs, one LED too
                             // goes through the lanes, and the worker takes the next 16
  uint32_t pass_ms = 140;    // CPU time of a network pass
};
template <typename Slow>
static P4 p4_frames(uint32_t frames, int core1_faster_percent, const Costs &k, Slow slow) {
  P4 r;
  constexpr uint32_t kHz = 400000000, kUs = 400;
  uint64_t t = 0;  // us
  uint32_t need = k.pass_ms * 1000;
  uint64_t pass_began = 0;
  auto gap = [&](uint32_t us) {
    for (uint32_t left = us; left > 0;) {
      const uint32_t d = left < need ? left : need;
      need -= d, left -= d, t += d;
      if (need == 0) {
        const uint32_t ms = (uint32_t)((t - pass_began) / 1000);
        if (ms > r.longest_pass_ms) r.longest_pass_ms = ms;
        pass_began = t, need = k.pass_ms * 1000;
      }
    }
  };
  for (uint32_t f = 0; f < frames; f++) {
    const uint64_t frame_began = t;
    BatchHold hold((uint32_t)(t * kUs), kHz);
    SplitFrame s;
    s.n = 1024;
    CoreShare core[2];
    uint32_t shaded = 0, paused_us = 0;
    for (;;) {
      s.pause = false;
      s.chunk = hold.batch(16, core[0].limit() || core[1].limit());
      const uint64_t locked = t;
      uint64_t at[2] = {t, t};
      bool on[2] = {true, true};
      while (on[0] || on[1]) {
        const int c = !on[0] || (on[1] && at[1] < at[0]) ? 1 : 0;  // whoever is free first
        uint32_t i, m;
        if (!core[c].claim(s, c == 0 ? &hold : nullptr, (uint32_t)(at[c] * kUs), 16, &i, &m)) {
          on[c] = false;
          continue;
        }
        uint32_t leds = 0, cut = 0;
        bool any = false;
        for (uint32_t j = 0; j < m; j++) any |= slow(f, i + j);
        uint64_t us = any && (m > 1 || k.whole_calls) ? k.lanes_us : 0;
        while (leds < m) {
          const bool x = slow(f, i + leds);
          leds++, cut += x, us += x ? k.cut_us : kUsualUs;
          if (x && !k.whole_calls) break;
        }
        at[c] += c == 1 ? us * (100 - core1_faster_percent) / 100 : us;
        shaded += leds;
        core[c].done(s, c == 1 && !k.whole_calls, leds, 0, cut != 0);  // no LED without a colour: the limit alone counts
      }
      t = at[0] > at[1] ? at[0] : at[1];
      const uint32_t held = (uint32_t)((t - locked) / 1000);
      if (held > r.longest_hold_ms) r.longest_hold_ms = held;
      hold.batch(16, core[0].limit() || core[1].limit());
      if (s.next >= s.n && !core[0].left() && !core[1].left()) break;
      const uint32_t b = (uint32_t)(t * kUs), us = hold.pause_ms() * 1000;
      gap(us);
      paused_us += us;
      hold.resumed(b, (uint32_t)(t * kUs), us);
    }
    CHECK(shaded == 1024);
    if (hold.by_led()) r.by_led_frames++;
    const uint32_t work_ms = (uint32_t)((t - frame_began - paused_us) / 1000);
    gap(lm_longframe::sleep_after(work_ms / 3, paused_us) * 1000);  // the pacing leaves 25 %
    r.frame_ms = (uint32_t)((t - frame_began) / 1000);
  }
  return r;
}
// The longest pass and hold for whichever core is the faster one, passes of 20 to 140 ms.
template <typename Slow>
static P4 p4_worst(const char *what, uint32_t frames, Costs k, Slow slow) {
  P4 w;
  for (int faster : {-3, -1, 0, 1, 3}) {
    for (uint32_t pass : {20u, 60u, 100u, 140u}) {
      k.pass_ms = pass;
      const P4 r = p4_frames(frames, faster, k, slow);
      if (r.longest_pass_ms > w.longest_pass_ms) w.longest_pass_ms = r.longest_pass_ms;
      if (r.longest_hold_ms > w.longest_hold_ms) w.longest_hold_ms = r.longest_hold_ms;
      if (r.frame_ms > w.frame_ms) w.frame_ms = r.frame_ms;
      w.by_led_frames = r.by_led_frames;
    }
  }
  printf("%-44s pass %4u ms, hold %4u ms, frame %u ms\n", what, (unsigned)w.longest_pass_ms,
         (unsigned)w.longest_hold_ms, (unsigned)w.frame_ms);
  return w;
}

int main() {
  for (uint32_t hz : {160000000u, 400000000u}) {
    for (uint32_t t : {0u, 0xFFFFFFFFu - 1000u, 0x80000000u}) {
      // An ordinary effect never pauses (30 fps, 1,024 LEDs).
      Run r = frame(1024, 32, hz, t);
      CHECK(r.pauses == 0 && r.leds == 1024 && r.paused_ms == 0);
      // A heavy one (1.5 s a frame) pauses and draws every LED.
      r = frame(1024, 1500, hz, t);
      CHECK(r.leds == 1024 && r.pauses >= 14 && r.longest_hold_ms <= 101);
      CHECK(r.paused_ms == r.pauses * lm_longframe::kPauseMs);
      // The step limit on every LED (a minute a frame): held for one LED more than kHoldMs at most.
      r = frame(1024, 60000, hz, t);
      CHECK(r.leds == 1024 && r.longest_hold_ms <= lm_longframe::kHoldMs + 60);
      CHECK(r.frame_ms > 60000);
      // On a C6 an LED at the limit takes 80 ms. In a crossfade the loop may be in either
      // effect or in both (160 ms per LED). Hold only looks at the time, so it makes no
      // difference that the other effect still gave the LED a colour.
      for (uint32_t led_ms : {80u, 160u}) {
        r = frame(1024, led_ms * 1000, hz, t);
        CHECK(r.leds == 1024 && r.pauses >= 511 && r.longest_hold_ms <= lm_longframe::kHoldMs + led_ms);
      }
    }
  }
  {  // The P4 with a loop in the effect.
    auto all = [](uint32_t, uint32_t) { return true; };
    // What it did before: the second core could take another 16 LEDs before the pause. The lamp
    // showed a pass of 888 ms.
    Costs before;
    before.whole_calls = true;
    P4 r = p4_worst("before: every LED", 2, before, all);
    CHECK(r.longest_hold_ms > 850 && r.longest_pass_ms > 850);
    // Now: every pass within 700 ms, with room.
    const Costs now;
    r = p4_worst("every LED", 3, now, all);
    CHECK(r.longest_pass_ms <= 500 && r.longest_hold_ms <= 250 && r.by_led_frames == 3);
    CHECK(r.frame_ms < 40000);
    // A usual effect: never LED by LED, never a pause.
    r = p4_worst("usual", 50, now, [](uint32_t, uint32_t) { return false; });
    CHECK(r.by_led_frames == 0 && r.longest_hold_ms < 100);
    // Back and forth in every rhythm, and a loop on some LEDs only.
    P4 w;
    for (uint32_t on = 1; on <= 3; on++) {
      for (uint32_t off = 1; off <= 40; off += 3) {
        for (uint32_t pass : {20u, 60u, 100u, 140u}) {
          for (int faster : {-3, 0, 3}) {
            Costs k = now;
            k.pass_ms = pass;
            r = p4_frames(60, faster, k, [=](uint32_t f, uint32_t i) { return f % (on + off) < on && i % 97 < 40; });
            if (r.longest_pass_ms > w.longest_pass_ms) w = r;
          }
        }
      }
    }
    printf("back and forth: pass %u ms\n", (unsigned)w.longest_pass_ms);
    CHECK(w.longest_pass_ms <= 700);
    r = p4_worst("one LED in 16", 5, now, [](uint32_t, uint32_t i) { return i % 16 == 15; });
    CHECK(r.longest_pass_ms <= 700);
    r = p4_worst("the last LEDs", 5, now, [](uint32_t, uint32_t i) { return i >= 1000; });
    CHECK(r.longest_pass_ms <= 700);
    // A crossfade between two effects that both loop.
    Costs both = now;
    both.cut_us *= 2, both.lanes_us *= 2;
    r = p4_worst("a loop in both effects of a crossfade", 2, both, all);
    CHECK(r.longest_pass_ms <= 700);
    // A loop of dearer steps: three times as long to the limit.
    Costs dear = now;
    dear.cut_us *= 3, dear.lanes_us *= 3;
    r = p4_worst("every LED, steps three times as dear", 2, dear, all);
    CHECK(r.longest_pass_ms <= 1200);
  }
  // The pauses come off the sleep after the frame: the frame period stays what it was.
  using lm_longframe::sleep_after;
  CHECK(sleep_after(78, 0) == 78 && sleep_after(1, 0) == 1);
  CHECK(sleep_after(78, 60000) == 18);
  CHECK(sleep_after(78, 77000) == 4 && sleep_after(78, 90000000) == 4);

  // The sleep counts from when it begins (#1058). Nothing ran in between: as paced.
  using lm_longframe::sleep_left;
  CHECK(sleep_left(8, 2, 8000) == 8 && sleep_left(8, 2, 7600) == 8);
  // 5.9 ms of other tasks after the pacing: they come off, so the start stays where it was.
  CHECK(sleep_left(8, 2, 2100) == 2 && sleep_left(8, 1, 2600) == 3);
  // The network's share stays, also when the next start is already past.
  CHECK(sleep_left(8, 2, 400) == 2 && sleep_left(8, 2, -5000) == 2 && sleep_left(1, 1, -1) == 1);
  // A clock step back never makes it longer; a shorter sleep asked for (blink, dither) stays.
  CHECK(sleep_left(8, 2, 4000000000LL) == 8 && sleep_left(1, 3, 9000) == 1);
  // The timer's time counts, not the cycles (an idle CPU's counter comes out short), also past
  // the counter's wrap (27 s at 160 MHz).
  Hold h(0, 160000000);
  for (int i = 0; i < 2000; i++) h.resumed(0, 13 * 160000, 20000);
  CHECK(h.paused_us() == 40000000);
  printf("OK\n");
  return 0;
}
