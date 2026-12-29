// Host test of power_rhythm_core.h: which starts complete the rhythm, which one confirms it, and
// what is written for it; together with safe start, which must not take it for failed starts.
#include "firmware/player_app/power_rhythm_core.h"

#include <cstdint>
#include <cstdio>
#include <cstdlib>

#include "firmware/player_app/safe_start_core.h"

using namespace lm_rhythm;

#define CHECK(c)                                          \
  do {                                                    \
    if (!(c)) {                                           \
      std::printf("FAIL %s:%d %s\n", __FILE__, __LINE__, #c); \
      std::exit(1);                                       \
    }                                                     \
  } while (0)

namespace {
constexpr int kSoft = 3, kPanic = 4, kTaskWdt = 6;  // ESP_RST_SW / _PANIC / _TASK_WDT

struct Lamp {
  // The lamp: a lock the rhythm may take off, and the settings store.
  bool locked = true, allowed = true;
  uint8_t nvs = 0;
  bool full = false;    // no room for a new entry (erasing one still works)
  bool broken = false;  // neither
  // What happened.
  int writes = 0, erases = 0, opened = 0, confirmed = 0;
  int start_writes = 0, late_writes = 0;  // this start's; those after kResetMs
  bool open = false;

  // As a C6 does it (main.cpp rhythm_task): one look when the settings are readable, the count from
  // a task after a second while setup() is busy, and the rest from loop(), 4.3 s after the start.
  bool in_setup = false;

  void run(int reason, uint32_t on_ms, uint32_t step = 7) {
    Rhythm r;
    r.begin(reason, nvs);
    start_writes = late_writes = 0;
    bool due = false;
    for (uint32_t t = 0; t < on_ms; t += step) {
      if (in_setup && t < 4300) {
        if (t == 0) {
          CHECK(r.poll(400, locked && allowed) == Act::kNone);
          due = r.due() && locked && allowed;
        }
        if (!due || t < kSaveMs) continue;
        due = false;
      }
      const Act a = r.poll(t, locked && allowed);
      open = r.open();
      if (a == Act::kNone) continue;
      if (a == Act::kSave || a == Act::kOpen) {
        if (a == Act::kOpen) opened++;
        if (nvs == r.count() || full || broken) continue;  // NVS skips an equal value
        nvs = r.count();
        writes++, start_writes++;
        if (t > kResetMs + step) late_writes++;
      } else if (!broken) {
        nvs = 0;
        erases++;
        r.cleared();
        if (a == Act::kConfirm) confirmed++, locked = false;
      }
    }
  }
  void rhythm(int n = 6, uint32_t on_ms = 3000) {
    for (int i = 0; i < n; i++) run(kRstPowerOn, on_ms);
  }
};
}  // namespace

int main() {
  {  // the way in: six short power-ons, on for half a minute, off and on
    Lamp l;
    l.rhythm(5);
    CHECK(l.opened == 0 && l.nvs == 5 && l.locked);
    l.run(kRstPowerOn, 30000);
    CHECK(l.opened == 1 && l.open && l.locked && l.nvs == kArmed);
    l.run(kRstPowerOn, 3000);
    CHECK(l.confirmed == 1 && !l.locked && l.nvs == 0);
    // Then it is over: the next power-ons write nothing (no lock left).
    const int w = l.writes;
    l.rhythm(20);
    CHECK(l.writes == w && l.confirmed == 1);
  }
  // By timing alone, with every margin the help text leaves: on for 2..9 s, then 15..110 s.
  for (uint32_t on = 2000; on <= 9000; on += 500)
    for (uint32_t wait = 15000; wait <= 110000; wait += 5000) {
      Lamp l;
      l.rhythm(5, on);
      l.run(kRstPowerOn, wait);
      CHECK(l.locked);
      l.run(kRstPowerOn, 2000);
      CHECK(!l.locked);
    }
  for (int n = 6; n <= 12; n++) {  // miscounted: more than six is fine
    Lamp l;
    l.rhythm(n - 1);
    l.run(kRstPowerOn, 30000);
    CHECK(l.nvs == kArmed);
    l.run(kRstPowerOn, 3000);
    CHECK(!l.locked);
  }
  {  // six alone change nothing, however long the lamp then stays on
    Lamp l;
    l.rhythm(5);
    l.run(kRstPowerOn, 121000);
    CHECK(l.opened == 1 && !l.open && l.locked && l.nvs == 0);
    l.run(kRstPowerOn, 60000);
    CHECK(l.locked && l.nvs == 0);
  }
  {  // ... and the seventh within 12 s is one more short one, not the confirmation
    Lamp l;
    l.rhythm(5);
    l.run(kRstPowerOn, 11500);
    l.run(kRstPowerOn, 11500);
    CHECK(l.locked && l.confirmed == 0);
  }
  {  // staying on once in between starts over
    Lamp l;
    l.rhythm(5);
    l.run(kRstPowerOn, 11000);  // the sixth
    l.nvs = 0;
    l.rhythm(4);
    l.run(kRstPowerOn, 10500);
    CHECK(l.nvs == 0);
    l.rhythm(5);
    CHECK(l.opened == 1);
  }
  {  // the count comes from the task: starts of 1.1 s are enough, and setup() may be cut off anywhere
    Lamp l;
    l.in_setup = true;
    for (int i = 0; i < 5; i++) l.run(kRstPowerOn, 1100);
    CHECK(l.nvs == 5 && l.writes == 5);
    l.run(kRstPowerOn, 13000);
    CHECK(l.opened == 1 && l.nvs == kArmed && l.locked);
    // The switch-off that confirms it is loop()'s: one that is cut short takes nothing off, and the
    // next one does it.
    l.run(kRstPowerOn, 3000);
    CHECK(l.locked && l.nvs == kArmed);
    l.run(kRstPowerOn, 5000);
    CHECK(!l.locked && l.nvs == 0);
    for (int why = 0; why <= 15; why++) {
      if (why == kRstPowerOn || why == kRstBrownout) continue;
      Lamp m;
      m.in_setup = true;
      for (int i = 0; i < 50; i++) m.run(why, i & 1 ? 2600 : 5000);
      CHECK(m.writes == 0 && m.locked);
    }
    Lamp off;
    off.in_setup = true, off.allowed = false;
    for (int i = 0; i < 20; i++) off.run(kRstPowerOn, 3000);
    CHECK(off.writes == 0 && off.locked);
  }
  // Every reset reason ESP-IDF 5.5 knows (0 unknown .. 15 CPU lockup): only power-on and brownout
  // count, open it, or confirm it.
  for (int why = 0; why <= 15; why++) {
    const bool counts = why == 1 || why == 9;
    Lamp l;
    for (int i = 0; i < 50; i++) l.run(why, 3000);
    CHECK((l.opened > 0) == counts && l.locked);
    CHECK(counts || l.writes == 0);
    Lamp m;
    m.rhythm(5);
    m.run(kRstPowerOn, 30000);
    CHECK(m.nvs == kArmed);
    m.run(why, 3000);
    CHECK(m.locked == !counts);
  }
  {  // a crash between two power-ons doesn't lose the rhythm; one that then stays up ends it
    Lamp l;
    for (int i = 0; i < 5; i++) l.run(kRstPowerOn, 3000), l.run(kPanic, 3000);
    CHECK(l.nvs == 5);
    l.run(kTaskWdt, 11000);
    CHECK(l.nvs == 0 && l.opened == 0);
  }
  {  // a contact that bounces, or a supply that sags whenever the lights come on
    Lamp l;
    for (int i = 0; i < 1000; i++) l.run(i & 1 ? kRstPowerOn : kRstBrownout, 900);
    CHECK(l.opened == 0 && l.writes == 0);
  }
  {  // one unplugging seen as two short brownouts and a power-on: counted once
    Lamp l;
    for (int i = 0; i < 6; i++) {
      CHECK(l.opened == 0);
      l.run(kRstBrownout, 300);
      l.run(kRstBrownout, 500);
      l.run(kRstPowerOn, 3000);
    }
    CHECK(l.opened == 1 && l.writes == 6);
  }
  {  // a wall switch used all day; short outages in runs of five
    Lamp l;
    for (int i = 0; i < 1000; i++) l.run(kRstPowerOn, 12000);
    for (int k = 0; k < 200; k++) l.rhythm(4, 2000), l.run(kRstPowerOn, 12000);
    CHECK(l.opened == 0 && l.locked);
  }
  {  // irregular power cuts, 20000 of them, on for 0.2 s to 10 min: the lock only goes after six
     // short ones in a row, one of 12 s to 2 min, and another cut.
    Lamp l;
    uint32_t x = 1;
    int shorts = 0, want = 0;
    bool armed = false;
    for (int i = 0; i < 20000; i++) {
      x ^= x << 13, x ^= x >> 17, x ^= x << 5;
      static const uint32_t kOn[] = {200, 900, 2000, 5000, 9000, 10500, 20000, 100000, 130000, 600000};
      const uint32_t on = kOn[x % 10];
      l.run(kRstPowerOn, on, 50);
      if (on < 1000) continue;  // too short to be seen
      if (armed) want++, armed = false, shorts = 0, l.locked = true;
      else {
        shorts = shorts < 6 ? shorts + 1 : 6;
        const bool full = shorts == 6;
        armed = full && on > kArmMs && on < kOpenMs;
        if (armed || (on > kResetMs && !full) || on > kOpenMs) shorts = 0;
      }
      CHECK(l.confirmed == want);
    }
    CHECK(want > 0);  // the pattern itself came up, or this proves nothing
  }
  {  // the switch is off, or there is no lock: nothing opens, nothing is ever written
    for (int which = 0; which < 2; which++) {
      Lamp l;
      (which ? l.locked : l.allowed) = false;
      l.rhythm(5);
      l.run(kRstPowerOn, 30000);
      l.run(kRstPowerOn, 3000);
      CHECK(l.opened == 0 && l.confirmed == 0 && l.writes == 0 && l.erases == 0);
    }
    // Switched off while the lamp is armed: the next power-on forgets it.
    Lamp l;
    l.rhythm(5);
    l.run(kRstPowerOn, 30000);
    l.allowed = false;
    l.run(kRstPowerOn, 3000);
    CHECK(l.confirmed == 0 && l.nvs == 0);
    l.allowed = true;
    l.run(kRstPowerOn, 3000);
    CHECK(l.locked);
  }
  {  // wear, on a locked lamp: an ordinary power-on writes one entry and erases it in place
    Lamp l;
    for (int i = 0; i < 100; i++) {
      l.run(kRstPowerOn, 300000);
      CHECK(l.start_writes == 1 && l.late_writes == 0);
    }
    CHECK(l.writes == 100 && l.erases == 100);
    // A short one: one write. The sixth, left on: one more when it is armed, then the erase.
    for (int i = 0; i < 5; i++) {
      l.run(kRstPowerOn, 5000);
      CHECK(l.start_writes == 1 && l.nvs == i + 1);
    }
    l.run(kRstPowerOn, 300000);
    CHECK(l.start_writes == 2 && l.nvs == 0);
    // Restarts and crashes write nothing.
    for (int i = 0; i < 100; i++) l.run(i & 1 ? kPanic : kSoft, 300000);
    CHECK(l.writes == 107);
  }
  for (int at = 0; at <= 7; at++) {  // the store fills up, or fails, at any point: the lock stays
    for (int broken = 0; broken < 2; broken++) {
      Lamp l;
      for (int i = 0; i < 7; i++) {
        if (i == at) (broken ? l.broken : l.full) = true;
        l.run(kRstPowerOn, i == 5 ? 30000 : 3000);
      }
      // Full only from the last step on: nothing is written there, so it still works.
      CHECK(l.locked == !(at == 7 || (at == 6 && !broken)));
      for (int i = 0; i < 20; i++) l.run(kRstPowerOn, i % 3 ? 3000 : 30000);
      if (l.locked) CHECK(l.confirmed == 0);
      if (l.locked && broken) {  // it works again: an armed count left behind goes by itself
        l.broken = false;
        l.run(kSoft, 11000);
        CHECK(l.nvs == 0);
        l.run(kRstPowerOn, 3000);
        CHECK(l.locked);
      }
    }
  }
  {  // a count that can't be removed is tried again every kRetryMs, and gone once it works
    Rhythm r;
    r.begin(kSoft, kArmed);
    int tries = 0;
    for (uint32_t t = 0; t < 60000; t += 10) tries += r.poll(t, true) == Act::kClear;
    CHECK(tries == 5);
    r.cleared();
    for (uint32_t t = 60000; t < 120000; t += 10) CHECK(r.poll(t, true) == Act::kNone);
  }
  {  // a stored value nobody wrote
    Lamp l;
    l.nvs = 0xFF;
    l.run(kRstPowerOn, 3000);
    CHECK(l.opened == 0 && l.nvs == 1);
  }

  // Both counters over the same starts: safe start (failed starts, in memory a power cut clears,
  // or, on a quick replug, keeps) never sees the rhythm as failures, and crashes never count here.
  constexpr auto cut = lm_safestart::Reset::kPower;
    for (int kept = 0; kept < 2; kept++)
      for (int crashes = 0; crashes <= 2; crashes++) {
        lm_safestart::Kept k{};
        lm_safestart::clear(k);
        Lamp l;
        auto start = [&](int reason, lm_safestart::Reset reset, uint32_t on_ms) {
          if (reset == cut && !kept) k = lm_safestart::Kept{0x5A5A5A5A, 77, 1, 1, 3, 0};
          lm_safestart::SafeStart s;
          const auto how = s.begin(k, reset, false, true, true);
          for (uint32_t t = 0; t < on_ms; t += 500) CHECK(s.poll(k, t, t > 1000, true) == lm_safestart::Act::kNone);
          l.run(reason, on_ms);
          return how;
        };
        for (int c = 0; c < crashes; c++) start(kPanic, lm_safestart::Reset::kCrash, 3000);
        CHECK(l.writes == 0);
        for (int i = 0; i < 6; i++) {
          CHECK(start(kRstPowerOn, cut, i == 5 ? 30000 : 3000) == lm_safestart::Start::kNormal);
          CHECK(k.fails == 0 && k.given_up == 0);
        }
        CHECK(l.opened == 1 && l.locked);
        CHECK(start(kRstPowerOn, cut, 3000) == lm_safestart::Start::kNormal);
        CHECK(!l.locked && k.fails == 0);
        // Real crashes afterwards still count from zero.
        for (int c = 0; c < 2; c++) CHECK(start(kPanic, lm_safestart::Reset::kCrash, 3000) == lm_safestart::Start::kNormal);
        CHECK(start(kPanic, lm_safestart::Reset::kCrash, 3000) == lm_safestart::Start::kSafe);
      }

  for (uint32_t t = 0; t < 4000; t++) CHECK(glow_at(t) <= kGlow);
  CHECK(glow_at(0) == 0 && glow_at(1000) == kGlow);
  std::printf("ok\n");
}
