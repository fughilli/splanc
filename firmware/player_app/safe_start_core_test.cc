#include "firmware/player_app/safe_start_core.h"

#include <cassert>
#include <cstdio>
#include <cstring>

using namespace lm_safestart;

// A lamp: RTC memory, the remembered flag in NVS, and what is wrong with it.
struct Lamp {
  Kept rtc;
  bool remembered = false, watch = true, has_loader = false;
  bool loader_tried = false;  // the glue's NVS note: cleared by a power cut and a stable start
  uint32_t bt_at_ms = 2000;   // Bluetooth comes up this long after boot (0: never)
  int loader_visits = 0;
  bool note_broken = false;   // NVS full or damaged: the note is never written
  bool settings_block = false;            // the saved settings leave no way out
  bool radio_dead = false;                // nothing does
  uint32_t settings_crash_ms = 0;         // the saved settings crash this long after boot
  uint32_t always_crash_ms = 0;           // it crashes whatever the settings
  uint32_t way_ms = 3000;                 // a healthy way out needs this long
  Reset why = Reset::kPower;
  int starts = 0, safe = 0;
  uint64_t ms = 0;
  SafeStart s;

  Lamp() { cut(); }
  void cut() {
    memset(&rtc, 0x5A, sizeof rtc);
    why = Reset::kPower;
    loader_tried = false;  // the user's "switch it off and on"
  }
  // One start, at most `run_ms`. True: still running then.
  bool start(uint32_t run_ms = 10 * 60 * 1000) {
    s = SafeStart();
    starts++;
    if (s.begin(rtc, why, remembered, watch, has_loader, loader_tried) == Start::kLoader) {
      loader_tried = !note_broken;  // the glue's note, written at the hand-over
      loader_visits++;
      ms += 5 * 60 * 1000;  // no update comes: back to the app (a software reset)
      why = Reset::kPlanned;
      return true;
    }
    const bool normal = !s.safe();
    if (!normal) safe++;
    const uint32_t crash = normal && settings_crash_ms ? settings_crash_ms : always_crash_ms;
    for (uint32_t t = 0; t < run_ms; t += 10, ms += 10) {
      if (crash && t >= crash) {
        why = Reset::kCrash;
        return false;
      }
      const bool way = !radio_dead && !(settings_block && normal) && t > way_ms;
      const bool bt = !radio_dead && bt_at_ms && t >= bt_at_ms;
      const Act a = s.poll(rtc, t, way, t > 500, bt);
      if (s.stable()) loader_tried = false;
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
  // #1974: stored Wi-Fi out of reach, and a crash that safe settings don't cure.
  {  // Bluetooth usable before each crash: one loader visit, then the app, reachable over
     // Bluetooth between crashes. Without end, and no NVS note written after the first.
    Lamp l;
    l.has_loader = true;
    l.always_crash_ms = 30000;  // Bluetooth up at 2 s: 28 s of it
    for (int i = 0; i < 60; i++) l.start();
    assert(l.loader_visits == 1 && l.loader_tried && l.s.start() == Start::kNormal);
    // The user switches it off and on: one visit again, then the app.
    l.cut();
    for (int i = 0; i < 30; i++) l.start();
    assert(l.loader_visits == 2);
  }
  {  // Crashing before Bluetooth is up: the loader again and again, the only way in.
    Lamp l;
    l.has_loader = true;
    l.always_crash_ms = 1000;
    for (int i = 0; i < 70; i++) l.start();
    assert(l.loader_visits == 10);  // one visit every 2 * kFails + 1 starts
    // Bluetooth up too briefly (under kBtUsableMs) counts as not up.
    Lamp m;
    m.has_loader = true;
    m.always_crash_ms = 2000 + kBtUsableMs - 1000;
    for (int i = 0; i < 70; i++) m.start();
    assert(m.loader_visits == 10);
  }
  {  // Switching between the two (a crash that moves with what is running).
    Lamp l;
    l.has_loader = true;
    l.always_crash_ms = 1000;  // early: visits
    for (int i = 0; i < 21; i++) l.start();
    assert(l.loader_visits == 3);
    l.always_crash_ms = 30000;  // now late: Bluetooth works; the streak still visited -> app
    const int v = l.loader_visits;
    for (int i = 0; i < 40; i++) l.start();
    assert(l.loader_visits == v);
    l.always_crash_ms = 1000;  // early again: Bluetooth gone, the loader comes back
    for (int i = 0; i < 14; i++) l.start();
    assert(l.loader_visits > v);
    // Fixed: a stable start clears the note.
    l.always_crash_ms = 0;
    assert(l.start() && !l.loader_tried);
  }
  {  // The note can't be written: endless loader visits, never "stay in the app".
    Lamp l;
    l.has_loader = true;
    l.note_broken = true;
    l.always_crash_ms = 30000;  // Bluetooth usable, yet no note: visits go on
    for (int i = 0; i < 70; i++) l.start();
    assert(l.loader_visits == 10);
  }
  {  // No way into the loader (has_loader false in the glue): never the loader.
    Lamp l;
    l.always_crash_ms = 1000;
    for (int i = 0; i < 40; i++) l.start();
    assert(l.loader_visits == 0 && l.s.start() == Start::kNormal);
  }
  {  // One crash in a remembered safe start doesn't end it.
    Lamp l;
    l.settings_block = true;
    l.settle();
    l.why = Reset::kCrash;
    assert(l.start() && l.s.safe());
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
