#include "firmware/player_app/safe_start_core.h"

#include <cassert>
#include <cstdio>
#include <cstring>

using namespace lm_safestart;

// A lamp: RTC memory, the remembered flag in NVS, and what is wrong with it.
struct Lamp {
  Kept rtc;
  bool remembered = false, watch = true, has_loader = false;
  bool settings_block = false;            // the saved settings leave no way out
  bool radio_dead = false;                // nothing does
  uint32_t settings_crash_ms = 0;         // the saved settings crash this long after boot
  uint32_t always_crash_ms = 0;           // it crashes whatever the settings
  uint32_t way_ms = 3000;                 // a healthy way out needs this long
  uint32_t no_memory_ms = 0;              // the link is lost, and has no memory, this long after boot
  bool safe_no_memory = false;            // ...in a safe start too
  Reset why = Reset::kPower;
  int starts = 0, safe = 0;
  uint64_t ms = 0;
  SafeStart s;

  Lamp() { cut(); }
  void cut() {
    memset(&rtc, 0x5A, sizeof rtc);
    why = Reset::kPower;
  }
  // One start, at most `run_ms`. True: still running then.
  bool start(uint32_t run_ms = 10 * 60 * 1000) {
    s = SafeStart();
    starts++;
    if (s.begin(rtc, why, remembered, watch, has_loader) == Start::kLoader) return true;
    const bool normal = !s.safe();
    if (!normal) safe++;
    const uint32_t crash = normal && settings_crash_ms ? settings_crash_ms : always_crash_ms;
    for (uint32_t t = 0; t < run_ms; t += 10, ms += 10) {
      if (crash && t >= crash) {
        why = Reset::kCrash;
        return false;
      }
      const bool lost = no_memory_ms && (normal || safe_no_memory) && t >= no_memory_ms;
      const bool way = !radio_dead && !(settings_block && normal) && t > way_ms && !lost;
      if (lost && t == no_memory_ms && s.no_memory(rtc)) {
        why = Reset::kPlanned;
        return false;
      }
      const Act a = s.poll(rtc, t, way, t > 500);
      if (a == Act::kRemember) remembered = true;
      if (a == Act::kRestart) {
        why = Reset::kPlanned;
        return false;
      }
    }
    why = Reset::kPlanned;
    return true;
  }
  Start settle(int max = 20) {
    for (int i = 0; i < max; i++)
      if (start()) return s.start();
    assert(!"restarts for ever");
    return Start::kNormal;
  }
};

int main() {
  {  // Healthy, through power cuts and planned restarts, however quick.
    Lamp l;
    for (int i = 0; i < 60; i++) {
      if (i % 3 == 0) l.cut();
      l.start(i % 2 ? 100 : 5000);
      assert(l.s.start() == Start::kNormal);
    }
    assert(l.safe == 0 && !l.remembered);
  }
  {  // A crash now and then, after a minute, never adds up.
    Lamp l;
    l.settings_crash_ms = 5 * 60 * 1000;
    for (int i = 0; i < 20; i++) assert(!l.start());
    assert(l.safe == 0);
  }
  {  // Settings without a way out: reachable by itself in under five minutes.
    Lamp l;
    l.settings_block = true;
    assert(l.settle() == Start::kSafe);
    assert(l.starts == kFails + 1 && l.remembered);
    assert(l.s.cause() == Cause::kNoWayOut && l.s.failed() == kFails);
    assert(l.ms - 10 * 60 * 1000 <= 5 * 60 * 1000);
    // Nothing changed: safe at once, also after a power cut. No loop.
    for (int i = 0; i < 6; i++) {
      if (i & 1) l.cut();
      const int n = l.starts;
      assert(l.settle() == Start::kSafe && l.starts == n + 1);
    }
    // Corrected: a normal start. "Corrected" to something as bad: safe again.
    l.remembered = false;
    l.settings_block = false;
    const int n = l.starts;
    assert(l.settle() == Start::kNormal && l.starts == n + 1);
    l.settings_block = true;
    assert(l.settle() == Start::kSafe);
  }
  for (uint32_t at : {1u, 5000u, 50000u}) {  // Settings that crash, before and after the way out
    Lamp l;
    l.has_loader = true;
    l.settings_crash_ms = at;
    assert(l.settle() == Start::kSafe && l.starts == kFails + 1 && l.remembered);
    assert(l.s.cause() == Cause::kCrash);
  }
  {  // It crashes in a safe start too: the loader where there is one, with a clean count.
    Lamp l;
    l.has_loader = true;
    l.always_crash_ms = 2000;
    assert(l.settle() == Start::kLoader);
    assert(l.starts == 2 * kFails + 1 && l.safe == kFails && !l.remembered);
    assert(l.rtc.fails == 0 && l.rtc.given_up == 0);
    // Without one, normal starts: nothing better is left to try.
    Lamp m;
    m.always_crash_ms = 2000;
    for (int i = 0; i < 30; i++) m.start();
    assert(m.safe == kFails && m.s.start() == Start::kNormal && !m.remembered);
  }
  {  // One crash in a remembered safe start doesn't end it.
    Lamp l;
    l.settings_block = true;
    l.settle();
    l.why = Reset::kCrash;
    assert(l.start() && l.s.safe());
  }
  {  // A P4's link is lost and has no memory (it was up before): three restarts, then a safe start.
    Lamp l;
    l.no_memory_ms = 45 * 1000;
    assert(l.settle() == Start::kSafe && l.starts == kFails + 1);
    assert(l.s.cause() == Cause::kNoWayOut && l.s.failed() == kFails && l.remembered);
  }
  {  // A planned restart in between (an update, a new LED count) clears the count, as ever.
    Lamp l;
    l.no_memory_ms = 45 * 1000;
    for (int i = 0; i < 6; i++) {
      assert(!l.start() && !l.start() && l.rtc.fails == 2);
      assert(l.start(10 * 1000));
      l.why = Reset::kPlanned;
    }
    assert(l.safe == 0);
  }
  {  // Reachable for a minute first: a good start, each time. Never adds up.
    Lamp l;
    l.no_memory_ms = 70 * 1000;
    for (int i = 0; i < 20; i++) assert(!l.start() && l.rtc.fails == 1);
    assert(l.safe == 0);
  }
  {  // A safe start has no memory for it either: back to the settings, and no more restarts.
    Lamp l;
    l.no_memory_ms = 45 * 1000;
    l.safe_no_memory = true;
    assert(l.settle() == Start::kNormal && l.starts == kFails + 2 && l.safe == 1);
    assert(l.rtc.given_up == 1 && !l.s.no_memory(l.rtc));
  }
  {  // A dead radio: not the settings. Back to them, and left alone until power is cut.
    Lamp l;
    l.radio_dead = true;
    assert(l.settle() == Start::kNormal);
    assert(l.safe == 1 && !l.remembered);
    int n = l.starts;
    assert(l.settle() == Start::kNormal && l.starts == n + 1);
    l.radio_dead = false;  // it comes back
    assert(l.settle() == Start::kNormal && l.rtc.given_up == 0);
  }
  {  // A P4 whose C6 never answered: not watched, but its crashes count.
    Lamp l;
    l.watch = false;
    l.radio_dead = true;
    for (int i = 0; i < 10; i++) assert(l.settle() == Start::kNormal);
    assert(l.starts == 10 && l.safe == 0);
    l.settings_crash_ms = 2000;
    for (int i = 0; i < kFails + 1; i++) l.start();
    assert(l.safe == 1);
  }
  {  // A blocked loop (a C6's image being written, minutes) isn't time without a way out.
    Kept k;
    memset(&k, 0, sizeof k);
    SafeStart s;
    s.begin(k, Reset::kPower, false, true, false);
    uint32_t t = 0;
    for (int i = 0; i < 10; i++) assert(s.poll(k, t += 180 * 1000, false, true) == Act::kNone);
  }
  {  // A way out lost later in a start: the show runs on.
    Kept k;
    memset(&k, 0, sizeof k);
    SafeStart s;
    s.begin(k, Reset::kPower, false, true, false);
    uint32_t t = 0;
    for (; t < 5 * 60 * 1000; t += 1000) assert(s.poll(k, t, true, true) == Act::kNone);
    for (; t < 60 * 60 * 1000; t += 1000) assert(s.poll(k, t, false, true) == Act::kNone);
  }
  {  // Any noise in RTC memory reads as a first start.
    for (int v = 0; v < 256; v++) {
      Kept k;
      memset(&k, v, sizeof k);
      SafeStart s;
      assert(s.begin(k, Reset::kCrash, false, true, true) == Start::kNormal && k.fails == 1);
    }
  }
  assert(holds_setting("/lfs/map.pb") && holds_setting("/lfs/loop.3") && holds_setting("/lfs/gm.0"));
  // Written on their own, or kept in force: never a reason to restart.
  for (const char *p : {"/lfs/tls_id.bin", "/lfs/mesh_ctr.bin", "/lfs/mesh_look.bin", "/lfs/pose.pb",
                        "/lfs/power.cfg", "/lfs/kiosk.cfg", "/lfs/colorcorr.lut", "/lfs/kp_a.0"})
    assert(!holds_setting(p));
  puts("safe_start_core_test: ok");
}
