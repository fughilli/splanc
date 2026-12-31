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
  bool bare_ok = false;                   // a P4 with a confirmed image (#2435)
  uint32_t bare_crash_ms = 0;             // even a bare start crashes this long after boot
  bool client = false;                    // a client stays connected in bare starts, idle
  Reset why = Reset::kPower;
  int starts = 0, safe = 0, bare = 0, trials = 0;
  uint64_t last_trial_ms = 0;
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
    const Start st = s.begin(rtc, why, remembered, watch, has_loader, loader_tried, bare_ok);
    if (st == Start::kBare) {
      bare++;
      for (uint32_t t = 0; t < run_ms; t += 1000, ms += 1000) {
        if (bare_crash_ms && t >= bare_crash_ms) {
          why = Reset::kCrash;
          return false;
        }
        if (s.poll(rtc, t, true, false, true, client, false) == Act::kTrial) {
          why = Reset::kPlanned;
          return false;
        }
      }
      why = Reset::kPlanned;
      return true;
    }
    if (s.trial()) {
      trials++;
      last_trial_ms = ms;
    }
    if (st == Start::kLoader) {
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

// One start of a P4 (no loader, a confirmed image: bare_ok), by what goes on in it:
//   'L' the front end (the way out) never comes up: the no-way restart at kNoWayMs;
//   'K' it crashes at 4 s, before the front end is up;
//   'C' the front end is up at 1 s, then it crashes at 4 s (the test image's crash);
//   'G' the front end is up at 1 s and it runs on, healthy (then a planned restart).
// Returns what the start was. 100 ms steps (the core counts steps, capped).
static Start run_one(Kept &k, Reset &why, bool &remembered, char ev) {
  SafeStart s;
  const Start st = s.begin(k, why, remembered, true, false, false, true);
  if (st == Start::kBare) return st;
  for (uint32_t t = 0;; t += 100) {
    const bool link = (ev == 'C' || ev == 'G') && t >= 1000;
    if ((ev == 'C' || ev == 'K') && t >= 4000) {
      why = Reset::kCrash;
      return st;
    }
    const Act a = s.poll(k, t, link, t > 500, true);
    if (a == Act::kRemember) remembered = true;
    if (a == Act::kRestart) {
      why = Reset::kPlanned;
      return st;
    }
    if (t >= 3 * kNoWayMs) {  // nothing restarted it (a good start, or one past its watch)
      why = Reset::kPlanned;
      return st;
    }
  }
}

// From a power cut: the starts in `seq`, then `tail` repeated up to `more` times. The number of
// tail starts before a bare start (-1: none in `more`, -2: one already within `seq`).
static int bare_after(const char *seq, char tail, int more) {
  Kept k;
  memset(&k, 0x5A, sizeof k);
  Reset why = Reset::kPower;
  bool remembered = false;
  for (const char *c = seq; *c; c++)
    if (run_one(k, why, remembered, *c) == Start::kBare) return -2;
  for (int i = 0; i < more; i++)
    if (run_one(k, why, remembered, tail) == Start::kBare) return i;
  return -1;
}

// Every order of 'L', 'K', 'C', 'G' up to kOrderLen starts, then for ever: a crash loop with the
// front end up ('C'): a bare start within kBareBound starts; a crash loop before the front end is
// up ('K'): within kBareBoundK; the front end gone for good ('L'): never a bare start after the
// orders' own (the user's settings light the lamp; there is nothing to update over).
constexpr int kOrderLen = 6;
constexpr int kBareBound = 2 * kFails + 1;
constexpr int kBareBoundK = 3 * kFails;
static void every_order() {
  char seq[kOrderLen + 1];
  int worst = 0, worst_k = 0, orders = 0;
  for (int len = 0; len <= kOrderLen; len++) {
    int n = 1;
    for (int i = 0; i < len; i++) n *= 4;
    for (int code = 0; code < n; code++) {
      int c = code;
      for (int i = 0; i < len; i++, c /= 4) seq[i] = "LKCG"[c % 4];
      seq[len] = 0;
      orders++;
      const int crash = bare_after(seq, 'C', 30);
      if (crash == -1) {
        fprintf(stderr, "no bare start after \"%s\" + C x30\n", seq);
        assert(!"a crash loop with the front end up never reached the bare start");
      }
      if (crash > worst) worst = crash;
      const int early = bare_after(seq, 'K', 30);
      if (early == -1) {
        fprintf(stderr, "no bare start after \"%s\" + K x30\n", seq);
        assert(!"a crash loop before the front end is up never reached the bare start");
      }
      if (early > worst_k) worst_k = early;
      // Its first start may already be bare: the orders' crashes decided that, not the L.
      const int gone = bare_after(seq, 'L', 30);
      if (gone > 0) {
        fprintf(stderr, "bare start after \"%s\" + L x%d\n", seq, gone);
        assert(!"a bare start without a front end");
      }
    }
  }
  printf("every order of L/K/C/G up to %d starts (%d orders): bare start within %d starts of C (bound %d), "
         "%d of K (bound %d)\n",
         kOrderLen, orders, worst + 1, kBareBound, worst_k + 1, kBareBoundK);
  assert(worst + 1 <= kBareBound);
  assert(worst_k + 1 <= kBareBoundK);
}

int main() {
  {  // ac58's case: the first start has no way out (the C6 is late), every start after it
     // crashes with the front end up. Once took a power cut; now the bare start comes.
    const int n = bare_after("L", 'C', 20);
    assert(n >= 0 && n + 1 <= kBareBound);
    assert(bare_after("", 'C', 20) >= 0);  // the plain crash loop, as before
    // a3ff's case: one start without the C6, then every start crashes before it is up.
    const int k = bare_after("L", 'K', 20);
    assert(k >= 0 && k + 1 <= kBareBoundK);
    assert(bare_after("L", 'L', 30) == -1);  // the C6 gone for good: never bare
  }
  every_order();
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
  // -- #2435: the P4's bare start --------------------------------------------------------
  {  // Crashes in normal and safe starts, a confirmed image: a bare start after 3 + 3, and it
     // stays there (the step that crashed is not run in it).
    Lamp l;
    l.bare_ok = true;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 6; i++) assert(!l.start() && l.bare == 0);
    l.start(60 * 1000);
    assert(l.s.bare() && l.bare == 1 && l.s.cause() == Cause::kCrash);
  }
  {  // The same lamp before: the loop goes on for ever, no bare start (bare_ok false: a C6 or
     // C3, or an image not confirmed yet, whose rollback decides).
    Lamp l;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 40; i++) assert(!l.start());
    assert(l.bare == 0);
  }
  {  // A loader board keeps its loader: never a bare start.
    Lamp l;
    l.bare_ok = true;
    l.has_loader = true;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 40; i++) l.start();
    assert(l.bare == 0 && l.loader_visits > 0);
  }
  {  // No way out (a dead C6), with or without crashes in between: never a bare start.
    Lamp l;
    l.bare_ok = true;
    l.radio_dead = true;
    for (int i = 0; i < 40; i++) l.start(5 * 60 * 1000);
    assert(l.bare == 0);
    Lamp m;
    m.bare_ok = true;
    m.radio_dead = true;
    for (int i = 0; i < 40; i++) {
      m.always_crash_ms = i % 2 ? 2000 : 0;
      m.start(5 * 60 * 1000);
    }
    assert(m.bare == 0);
  }
  {  // A power cut at every step of the streak, and in the bare stage: the count starts again.
    for (int cut_at = 0; cut_at < 8; cut_at++) {
      Lamp l;
      l.bare_ok = true;
      l.always_crash_ms = 2000;
      for (int i = 0; i < cut_at; i++) l.start(60 * 1000);
      l.cut();
      for (int i = 0; i < 6; i++) assert(!l.start() && !l.s.bare());
      l.start(60 * 1000);
      assert(l.s.bare());
    }
  }
  {  // A crash in a bare start, and a planned restart (not a trial): still bare.
    Lamp l;
    l.bare_ok = true;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 6; i++) l.start();
    l.start(60 * 1000);
    assert(l.s.bare());
    l.bare_crash_ms = 3000;
    assert(!l.start() && l.s.bare());
    assert(!l.start() && l.s.bare());
    l.bare_crash_ms = 0;
    l.why = Reset::kPlanned;
    l.start(60 * 1000);
    assert(l.s.bare() && l.trials == 0);
    // A bare start that crashes kFails times in a row can't be what holds the lamp: a trial
    // normal start follows, without the pause (each boot would start the pause again).
    l.bare_crash_ms = 3000;
    for (int i = 0; i < kFails; i++) assert(!l.start() && l.s.bare() && l.trials == 0);
    l.bare_crash_ms = 0;
    assert(!l.start() && l.trials == 1);  // the trial (crashing, as always_crash_ms says)
    assert(l.rtc.tries == 0);
    l.start(60 * 1000);
    assert(l.s.bare() && l.rtc.tries == 1);  // one failed trial: the next pause is 20 min
  }
  {  // The way back without hands: a trial normal start after 10, 20, 40, then every 120
     // minutes of nothing going on; each crashes, and it is straight back in the bare stage.
    Lamp l;
    l.bare_ok = true;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 6; i++) l.start();
    const uint32_t want_min[] = {10, 20, 40, 120, 120, 120};
    for (uint32_t w : want_min) {
      const uint64_t t0 = l.ms;
      assert(!l.start(200 * 60 * 1000) && l.s.bare());  // the bare start, until its pause is over
      assert((l.ms - t0) / 60000 == w);
      const int trials = l.trials;
      assert(!l.start() && l.trials == trials + 1);  // the trial crashes
      assert(l.bare >= 1);
    }
  }
  {  // A trial that lasts kStableMs ends the streak; one that crashes just before doesn't.
    for (uint32_t crash : {kStableMs - 1000, kStableMs + 10000}) {
      Lamp l;
      l.bare_ok = true;
      l.always_crash_ms = 2000;
      for (int i = 0; i < 6; i++) l.start();
      l.start(200 * 60 * 1000);  // bare, until the trial
      l.always_crash_ms = crash;
      assert(!l.start() && l.trials == 1);  // the trial, crashing at `crash`
      const bool lasted = crash > kStableMs;
      l.start(60 * 1000);
      assert(l.s.bare() == !lasted);
      if (lasted) assert(l.s.failed() == 1 && !l.s.safe());  // a crash count of 1, as any lamp
    }
  }
  {  // A trial without a way out for kNoWayMs goes back to the bare stage too.
    Lamp l;
    l.bare_ok = true;
    l.always_crash_ms = 2000;
    for (int i = 0; i < 6; i++) l.start();
    l.start(200 * 60 * 1000);
    l.always_crash_ms = 0;
    l.radio_dead = true;
    assert(!l.start() && l.trials == 1);
    assert(l.rtc.tries == 0);
    const uint64_t t0 = l.ms;
    assert(!l.start(200 * 60 * 1000) && l.s.bare());
    // It counts as a failed trial: the next pause is the longer one.
    assert(l.rtc.tries == 1 && (l.ms - t0) / 60000 == 20);
  }
  {  // A planned restart during a healthy trial (a setting that needs one, in its first minute)
     // is not a failure of it: a trial again, the pause count unchanged.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    k.tries = 1;
    k.flags = kTrialNext;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kPlanned, false, true, false, false, true) == Start::kNormal && s.trial());
    for (uint32_t t = 0; t < 30 * 1000; t += 10) assert(s.poll(k, t, t > 3000, t > 500, true) == Act::kNone);
    SafeStart n;  // restarted 30 s in, by a setting
    assert(n.begin(k, Reset::kPlanned, false, true, false, false, true) == Start::kNormal && n.trial());
    assert(k.tries == 1 && k.bare == 1);
    for (uint32_t t = 0; t <= kStableMs + 5000; t += 10) n.poll(k, t, t > 3000, t > 500, true);
    assert(n.stable() && k.bare == 0 && k.tries == 0);
  }
  {  // Three starts without a way out, then a safe start that lasts: the streak is over, and a
     // later crash streak reaches the bare start again (the no-way flag doesn't outlive it).
    Lamp l;
    l.bare_ok = true;
    l.settings_block = true;
    assert(l.settle() == Start::kSafe && l.s.stable());
    assert(!(l.rtc.flags & kNoWayStreak));
    l.settings_block = false;
    l.always_crash_ms = 2000;
    l.remembered = false;
    for (int i = 0; i < 6; i++) l.start();
    l.start(60 * 1000);
    assert(l.s.bare());
  }
  {  // An update that moves on holds the trial off past the pause, an idle client for at most
     // kBareHoldMs (a forgotten browser tab doesn't keep the lamp dark), both from one hold.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kCrash, false, true, false, false, true) == Start::kBare);
    uint32_t t = 0;
    const uint32_t min = 60 * 1000;
    for (; t < 9 * min; t += 1000) assert(s.poll(k, t, true, false, true, false, false) == Act::kNone);
    // An update begins at 9 min and moves on (a new offset every 5 s) until 24 min: no trial.
    for (; t < 24 * min; t += 1000)
      assert(s.poll(k, t, true, false, true, true, t % 5000 == 0) == Act::kNone);
    // It stops; its client stays connected, idle: the hold (from 10 min) runs out at 40 min.
    for (; t < 10 * min + kBareHoldMs; t += 1000) assert(s.poll(k, t, true, false, true, true, false) == Act::kNone);
    assert(s.poll(k, t, true, false, true, true, false) == Act::kTrial);
    assert(k.flags & kTrialNext);
    SafeStart n;
    assert(n.begin(k, Reset::kPlanned, false, true, false, false, true) == Start::kNormal && n.trial());
  }
  {  // An update that goes on and on (or updates one after another) holds the trial off for at
     // most kBareUpdateHoldMs after the pause; then it comes even during the update.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kCrash, false, true, false, false, true) == Start::kBare);
    uint32_t t = 0, trial_at = 0;
    for (; t < 24 * 3600 * 1000u && !trial_at; t += 1000)
      if (s.poll(k, t, true, false, true, true, t % 5000 == 0) == Act::kTrial) trial_at = t;
    assert(trial_at == kBarePauseMs[0] + kBareUpdateHoldMs);
  }
  {  // Endless begin/chunk/abort from a client: no new offset, so no update hold; the client's
     // own hold ends it. (The glue counts only a new, higher offset of one update as `active`.)
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kCrash, false, true, false, false, true) == Start::kBare);
    uint32_t t = 0, trial_at = 0;
    for (; t < 24 * 3600 * 1000u && !trial_at; t += 1000)
      if (s.poll(k, t, true, false, true, true, false) == Act::kTrial) trial_at = t;
    assert(trial_at == kBarePauseMs[0] + kBareHoldMs);
  }
  {  // An update moving on during the pause doesn't stretch the pause; the hold starts when the
     // pause ends and the trial comes once the update stops moving for kBareQuietMs.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kCrash, false, true, false, false, true) == Start::kBare);
    const uint32_t min = 60 * 1000;
    uint32_t t = 0, trial_at = 0;
    for (; t < 24 * 3600 * 1000u && !trial_at; t += 1000) {
      const bool moved = t >= 5 * min && t < 12 * min && t % 5000 == 0;
      if (s.poll(k, t, true, false, true, false, moved) == Act::kTrial) trial_at = t;
    }
    assert(trial_at >= 12 * min - 5000 + kBareQuietMs && trial_at <= 12 * min + kBareQuietMs);
  }
  {  // Clients that keep coming and going (a bridge, an app that reconnects every 5 min) share
     // one hold: the trial comes kBareHoldMs after the pause at the latest.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kCrash, false, true, false, false, true) == Start::kBare);
    const uint32_t min = 60 * 1000;
    uint32_t trial_at = 0;
    for (uint32_t t = 0; t < 24 * 60 * min && !trial_at; t += 1000) {
      const bool busy = (t / min) % 5 != 4;  // connected 4 min of every 5
      if (s.poll(k, t, true, false, true, busy, false) == Act::kTrial) trial_at = t;
    }
    assert(trial_at && trial_at <= kBarePauseMs[0] + kBareHoldMs);
  }
  {  // A confirmed new image installed from the bare stage (bare_ok false while it is pending):
     // it starts normally and its health check decides; nothing of the bare stage is left.
    Kept k;
    memset(&k, 0, sizeof k);
    clear(k);
    k.bare = 1;
    k.tries = 2;
    seal(k);
    SafeStart s;
    assert(s.begin(k, Reset::kPlanned, false, true, false, false, false) == Start::kNormal);
    assert(!s.trial() && k.bare == 0 && k.tries == 0);
  }
  {  // The version floor of a bare start's update: NVS's, else the built version.
    assert(bare_floor(1019005, "1.18.0") == 1019005);
    assert(bare_floor(0, "1.19.5") == 1019005);
    assert(bare_floor(0, "v1.20.0-rc1") == 1020000);
    assert(bare_floor(0, "0.0.0-dev") == 0);
    assert(bare_floor(0, "dev") == 0 && bare_floor(0, "") == 0 && bare_floor(0, nullptr) == 0);
    assert(bare_floor(0, "1.2") == 0 && bare_floor(0, "1.2.3.4") == 0 && bare_floor(0, "1.1000.0") == 0);
  }
  puts("safe_start_core_test: ok");
}
