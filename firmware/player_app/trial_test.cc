// Host model of a lamp's start from the update loader: bootloader (IDF rollback), loader
// (firmware/ota boot.rs loader_decide, mirrored here) and the app. `v9` false: the app before
// trial.h (pending verify until healthy, else invalid). `v9` true: trial.h with the real safe
// start (safe_start_core.h). Every scenario that locked a lamp in the loader is red without
// trial.h and green with it, except the ones marked R1, which only a new loader can close.
#include "firmware/player_app/trial.h"

#include <cassert>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "firmware/player_app/safe_start_core.h"

using namespace lm_trial;
namespace ss = lm_safestart;

namespace {

enum class Ota : uint8_t { kNone, kNew, kPending, kValid, kAborted, kInvalid };
enum class Rst : uint8_t { kPower, kSoft, kCrash };  // loader classes 0/1, 2, 3/4
enum class Wifi : uint8_t { kReach, kGone, kNone };  // W+, W-, W0

// What happens during one start of the app (or the loader), in the order it happens.
enum class Ev : uint8_t {
  kCutLoader,      // power cut in the loader after it wrote retry=1, before the app is selected
  kCutEarly,       // power cut in the app before marking valid (0.1-1 s)
  kCrashEarly,     // crash before marking valid
  kCutAfterRetry,  // v9 early writes: cut after retry=0 ...
  kCutAfterNote,   // ... after the note ...
  kCutAfterValid,  // ... after mark valid, before anything else
  kCrashSetup,     // crash in setup() after mark valid, before Bluetooth
  kCut,            // power cut later in the start (after T_mark, before healthy)
  kCrash,          // crash later in the start
  kHang,           // hang: the RTC watchdog resets (a crash class)
  kRestart,        // a planned restart (Wi-Fi saved, LED count, ...)
  kHealthy,        // up 20 s+, rendering, Bluetooth advertising: and stays up past 60 s
  kDeadlineBle,    // 120 s: render dead, but Bluetooth answers
  kDeadlineNet,    // 120 s with net=1 and no lease (router gone), Bluetooth answers
  kDeadlineNone,   // 120 s: reachable in no way
};

constexpr int kMaxStarts = 200;

// The loader's and the app's settings a hand-over could touch, written through
// note_hand_over itself.
struct Store {
  std::map<std::string, uint64_t> u{{"app_ver", 1020000}, {"sfloor", 3}, {"kepoch", 2},
                                    {"krevoked", 1}, {"pending", 0}, {"net", 0}};
  std::string last;
  uint8_t sha = 0xA1;  // app_sha, all bytes the same
  size_t putUInt(const char *k, uint32_t v) { return u[k] = v, 4; }
  uint32_t getUInt(const char *k, uint32_t d) const { return u.count(k) ? (uint32_t)u.at(k) : d; }
  size_t putULong64(const char *k, uint64_t v) { return u[k] = v, 8; }
  uint64_t getULong64(const char *k, uint64_t d) const { return u.count(k) ? u.at(k) : d; }
  size_t getBytes(const char *k, void *b, size_t n) {
    assert(!strcmp(k, "app_sha"));
    return memset(b, sha, n), n;
  }
  bool remove(const char *k) { return u.erase(k) != 0; }
  void installed(uint8_t by, uint32_t v) { sha = by, u["app_ver"] = v; }  // the loader's part
  size_t putUChar(const char *k, uint8_t v) { return u[k] = v, 1; }
  size_t putString(const char *k, const char *v) { return assert(!strcmp(k, "last")), last = v, strlen(v); }
};

struct Lamp {
  bool v9;
  Wifi wifi = Wifi::kGone;
  bool nvs_full = false;  // writes after the first boot fail
  // flash
  Ota ota = Ota::kNone;
  uint8_t retry = 0, handoff = 0, net = 0;
  uint32_t pending_nvs = 0;  // the loader's "pending" (set at install)
  bool note_set = false;
  uint64_t note = 0;
  std::string last;
  // Safe start: RTC memory (garbage after a power cut) and its notes in the settings store
  ss::Kept rtc{};
  bool remembered = false, loader_tried = false;
  int safe_starts = 0, loader_visits = 0;
  bool in_safe = false;
  // What is wrong for good, start after start (events are one-offs)
  bool count_late = false;       // the crash comes before safe start has counted this start
  bool bad_setup = false;        // this image crashes in setup() in every start
  bool bad_with_settings = false;  // ... only with the user's settings
  bool radio_dead = false;       // neither Bluetooth nor network ever starts
  // where it is now
  bool in_app = false, in_loader = false, proven_now = false;
  std::string loader_reason;
  Store store;
  bool old_open = true;      // the loader takes an older package in every visit so far
  uint64_t self = 0x1234567890ABCDE0ull;  // this image's note_of(.., false)
  int starts = 0;

  bool stored() const { return wifi != Wifi::kNone; }
  bool put_ok() const { return !nvs_full; }

  // --- the loader (boot.rs loader_decide + loader_main.cpp setup), at a boot with `r` ---
  // Returns true when it hands the boot to the app (which then runs `ev`).
  bool loader(Rst r, std::vector<Ev> &evs) {
    in_loader = true;
    in_app = false;
    const uint8_t h = handoff;
    handoff = 0;  // one-shot
    int app;      // 0 missing, 1 bootable, 2 aborted, 3 invalid
    switch (ota) {
      case Ota::kAborted: app = 2; break;
      case Ota::kInvalid: app = 3; break;
      default: app = 1;
    }
    if (h == 1 && app == 1) {  // update hand-over: back to the app after 5 min idle
      loader_reason = "update";
      return boot_app_from_loader(evs);
    }
    if (h != 0) return recover("handoff");
    if (app == 3) return recover("rolled_back");
    if (app == 2) {
      if (r == Rst::kPower && retry == 0) {
        retry = 1;  // "retrying it once"
        if (!evs.empty() && evs.front() == Ev::kCutLoader) {
          evs.erase(evs.begin());
          return power_on(evs);
        }
        return boot_app_from_loader(evs);
      }
      return recover("rolled_back");
    }
    return boot_app_from_loader(evs);
  }
  bool recover(const char *why) {
    loader_reason = why;
    return false;
  }
  bool boot_app_from_loader(std::vector<Ev> &evs) {
    ota = Ota::kNew;  // esp_ota_set_boot_partition
    return bootloader(Rst::kSoft, evs);
  }

  // --- the bootloader ---
  bool bootloader(Rst r, std::vector<Ev> &evs) {
    if (ota == Ota::kNew) {
      ota = Ota::kPending;
      return app(r, evs);
    }
    if (ota == Ota::kPending) ota = Ota::kAborted;
    if (ota == Ota::kValid) return app(r, evs);
    return loader(r, evs);
  }
  bool power_on(std::vector<Ev> &evs) { return bootloader(Rst::kPower, evs); }

  // --- the app ---
  bool app(Rst r, std::vector<Ev> &evs) {
    in_app = true;
    in_loader = false;
    starts++;
    if (r == Rst::kPower) memset(&rtc, 0x5A, sizeof rtc);
    if (starts >= kMaxStarts) return true;  // endless restarts: the scenario looks at the counts
    Ev ev = evs.empty() ? Ev::kHealthy : evs.front();
    if (!evs.empty()) evs.erase(evs.begin());
    auto again = [&](Rst rr) { return rr == Rst::kPower ? power_on(evs) : bootloader(rr, evs); };
    if (ev == Ev::kCutEarly) return again(Rst::kPower);
    if (ev == Ev::kCrashEarly) return again(Rst::kCrash);
    bool on_trial = false, pending = ota == Ota::kPending;
    if (v9) {
      // ota_app_trial_early
      if (pending) {
        Boot b{true, stored(), note_set, note, retry, pending_nvs != 0, self};
        Plan p = at_boot(b);
        if (p.clear_retry && put_ok()) retry = 0;
        if (ev == Ev::kCutAfterRetry) return again(Rst::kPower);
        if (p.write_note && put_ok()) note_set = true, note = p.note;
        if (ev == Ev::kCutAfterNote) return again(Rst::kPower);
        if (p.confirm && put_ok()) last = "ok", pending_nvs = 0;
        ota = Ota::kValid;
        if (ev == Ev::kCutAfterValid) return again(Rst::kPower);
        pending = false;
      }
      // ota_app_boot
      Boot b{false, stored(), note_set, note, 0, pending_nvs != 0, self};
      Plan p = at_boot(b);
      if (p.write_note && put_ok()) note_set = true, note = p.note;
      on_trial = p.on_trial;
      // safe start, right behind it in setup()
      if (count_late && (bad_setup || ev == Ev::kCrashSetup)) return again(Rst::kCrash);
      s_ = ss::SafeStart();
      const ss::Reset why = r == Rst::kPower ? ss::Reset::kPower
                            : r == Rst::kCrash ? ss::Reset::kCrash
                                               : ss::Reset::kPlanned;
      if (r == Rst::kPower) loader_tried = false;
      const ss::Start st = s_.begin(rtc, why, remembered, true, !pending && stored(), loader_tried);
      if (st == ss::Start::kLoader) {
        evs.insert(evs.begin(), ev);  // nothing of this start happened yet
        if (put_ok()) loader_tried = true;
        return to_loader(on_trial, evs);
      }
      in_safe = st == ss::Start::kSafe;
      if (in_safe) safe_starts++;
      restore_version(store);
      if (bad_setup || (bad_with_settings && !in_safe)) return again(Rst::kCrash);
    }
    if (ev == Ev::kCrashSetup) return again(Rst::kCrash);
    if (ev == Ev::kCutAfterRetry || ev == Ev::kCutAfterNote || ev == Ev::kCutAfterValid) ev = Ev::kCut;
    switch (ev) {
      case Ev::kCut: return again(Rst::kPower);
      case Ev::kCrash:
      case Ev::kHang: return again(Rst::kCrash);
      case Ev::kRestart: return again(Rst::kSoft);
      default: break;
    }
    // health
    const bool render = ev == Ev::kHealthy;
    const bool ble = ev != Ev::kDeadlineNone && !radio_dead;
    const bool net_unmet = ev == Ev::kDeadlineNet;
    if (v9) {
      for (uint32_t t = 0; t <= 130000; t += 500) {
        const ss::Act act = s_.poll(rtc, t, ble && t >= 2000, render, ble && t >= 2000);
        if (s_.stable()) loader_tried = false;
        if (act == ss::Act::kRemember) remembered = true;
        if (act == ss::Act::kRestart) return again(Rst::kSoft);
        if (!on_trial) continue;
        const Verdict v = poll({t, render, ble && t >= 2000, in_safe, stored()});
        if (v == Verdict::kWait) continue;
        if (v == Verdict::kToLoader) return to_loader(true, evs);
        note = self | 1u;
        note_set = true;
        retry = 0;
        pending_nvs = 0;
        last = v == Verdict::kProven ? "ok" : "unconfirmed";
        on_trial = false;
      }
      if (!pending) {
        proven_now = true;
        return true;
      }
    }
    if (pending) {  // v8 (or v9 when marking valid failed): bootloader rules
      const bool healthy = render && !net_unmet && ble;
      if (healthy) {
        ota = Ota::kValid;
        retry = 0;
        pending_nvs = 0;
        last = "ok";
        proven_now = true;
        return true;
      }
      ota = Ota::kInvalid;  // esp_ota_mark_app_invalid_rollback_and_reboot
      return bootloader(Rst::kSoft, evs);
    }
    proven_now = true;
    return true;
  }

  bool to_loader(bool on_trial, std::vector<Ev> &evs) {  // ota_app_to_loader
    loader_visits++;
    ota = Ota::kNone;  // esp_ota_set_boot_partition(loader) erases otadata
    handoff = 1;       // "update": the loader returns to the app after 5 min idle
    store.last = last;
    store.u["pending"] = pending_nvs;
    note_hand_over(store, on_trial);
    last = store.last;
    pending_nvs = store.u["pending"];
    old_open &= store.u["app_ver"] == 0;
    return bootloader(Rst::kSoft, evs);
  }
  ss::SafeStart s_;

  // A start from the loader: an update's handoff (or a crash-loop visit), then `evs`.
  void from_loader(std::vector<Ev> evs, bool install = true) {
    handoff = 0;
    ota = Ota::kNone;
    if (install) pending_nvs = 7, last = "installed", retry = 0;
    in_loader = true;
    boot_app_from_loader(evs);
  }
  // What a user does when the lamp is dark: unplug and plug in, `n` times, nothing else
  // going wrong. True: the app is up (Bluetooth answers).
  bool comes_back(int n = 3) {
    for (int i = 0; i < n; i++) {
      if (in_app) return true;
      std::vector<Ev> none;
      power_on(none);
    }
    return in_app;
  }
};

Lamp run(bool v9, Wifi w, std::vector<Ev> evs, bool nvs_full = false) {
  Lamp l;
  l.v9 = v9;
  l.wifi = w;
  l.nvs_full = nvs_full;
  l.from_loader(evs);
  return l;
}

// Locked out for good: in the loader after any number of power-ons, and the loader is
// unreachable (Wi-Fi gone).
bool locked(Lamp l) { return !l.comes_back(5); }

void rows() {
  using V = std::vector<Ev>;
  const Wifi G = Wifi::kGone;
  // Row 1: one early cut: the loader's retry, then up.
  for (bool v9 : {false, true}) assert(!locked(run(v9, G, V{Ev::kCutEarly})));
  // Row 2: a cut after T_mark: v8 aborted + retried; v9 never in the loader.
  {
    Lamp l = run(true, G, V{Ev::kCut});
    assert(l.in_app && l.proven_now && l.starts == 2);
    assert(!locked(run(false, G, V{Ev::kCut})));
  }
  // Row 3: two cuts. v8 locked. v9: locked only if both are early (REMAINS R1).
  assert(locked(run(false, G, V{Ev::kCut, Ev::kCut})));
  assert(locked(run(false, G, V{Ev::kCutEarly, Ev::kCutEarly})));
  assert(!locked(run(true, G, V{Ev::kCut, Ev::kCut})));
  assert(!locked(run(true, G, V{Ev::kCutEarly, Ev::kCut})));
  assert(!locked(run(true, G, V{Ev::kCut, Ev::kCutEarly})));
  assert(locked(run(true, G, V{Ev::kCutEarly, Ev::kCutEarly})));    // R1
  assert(locked(run(true, G, V{Ev::kCutEarly, Ev::kCutLoader})));   // R1, the loader window
  assert(locked(run(true, G, V{Ev::kCutEarly, Ev::kCrashEarly})));  // R1
  // three, four cuts after T_mark: always back
  assert(!locked(run(true, G, V{Ev::kCut, Ev::kCut, Ev::kCut, Ev::kCut})));
  // Row 4: one crash, retry unused: v8 back after a power-on (a528); v9 never leaves the app.
  assert(!locked(run(false, G, V{Ev::kCrash})));
  {
    Lamp l = run(true, G, V{Ev::kCrash});
    assert(l.in_app && l.proven_now);
  }
  // Row 5: cut then crash, crash then crash (the user's power-on between): v8 locked.
  assert(locked(run(false, G, V{Ev::kCut, Ev::kCrash})));
  assert(!locked(run(true, G, V{Ev::kCut, Ev::kCrash})));
  assert(!locked(run(true, G, V{Ev::kCrash, Ev::kCut})));
  {  // v8: crash (rolled_back) -> power-on -> retry -> crash -> locked
    Lamp l = run(false, G, V{Ev::kCrash});
    assert(l.in_loader);
    std::vector<Ev> c{Ev::kCrash};
    l.power_on(c);
    assert(locked(l));
  }
  // Row 6/7: planned restarts in the window: v8 in the loader at the first, locked after a
  // power-on and a second; v9 ends in the app every time (Wi-Fi saved, LED count, ...).
  {
    Lamp l = run(false, G, V{Ev::kRestart});
    assert(l.in_loader);
    std::vector<Ev> c{Ev::kRestart};
    l.power_on(c);
    assert(locked(l));
  }
  {
    Lamp l = run(true, G, V{Ev::kRestart, Ev::kRestart, Ev::kRestart});
    assert(l.in_app && l.proven_now);
  }
  // Row 8: router gone in the first two minutes after an update (net=1): v8 INVALID, locked.
  assert(locked(run(false, G, V{Ev::kDeadlineNet})));
  {
    Lamp l = run(true, G, V{Ev::kDeadlineNet});  // Bluetooth answers: kept, "unconfirmed"
    assert(l.in_app && l.last == "unconfirmed");
  }
  // Row 9: render dead at 120 s, Bluetooth up: v8 locked; v9 kept. Reachable in no way: the
  // loader, and the next power-on brings the app back.
  assert(locked(run(false, G, V{Ev::kDeadlineBle})));
  {
    Lamp l = run(true, G, V{Ev::kDeadlineBle});
    assert(l.in_app && l.last == "unconfirmed");
  }
  {  // reachable in no way: the loader ("update": back by itself after 5 min), trial goes on
    Lamp l = run(true, G, V{Ev::kDeadlineNone, Ev::kDeadlineNone});
    assert(l.in_app && l.proven_now && l.last == "ok" && l.starts == 3);
  }
  // Hangs (RTC watchdog = a crash class): the guard, never locked; W- -> loader at the 9th.
  {
    V nine(9, Ev::kHang);
    // Three starts, three safe ones, the loader (and back by itself), three more, then a safe
    // start that works: kept, but never called "ok".
    Lamp l = run(true, G, nine);
    assert(l.in_app && l.in_safe && l.loader_visits == 1 && l.last == "unconfirmed");
    Lamp v8 = run(false, G, V{Ev::kHang});  // v8: hang (rolled_back), power-on, hang: locked
    assert(v8.in_loader);
    std::vector<Ev> h{Ev::kHang};
    v8.power_on(h);
    assert(locked(v8));
  }
  {  // no Wi-Fi stored: never the loader, however often it hangs or crashes
    Lamp l = run(true, Wifi::kNone, V(12, Ev::kCrash));
    assert(l.in_app && l.loader_visits == 0);
  }
  // Rows 10/11: cuts at each v9 early write: never worse than before.
  for (Ev cut : {Ev::kCutAfterRetry, Ev::kCutAfterNote, Ev::kCutAfterValid}) {
    assert(!locked(run(true, G, V{cut})));
    assert(!locked(run(true, G, V{cut, Ev::kCut})));
    assert(!locked(run(true, G, V{Ev::kCutEarly, cut})));  // after the loader's retry: cleared
  }
  // Row 12: settings store full: retry can't be cleared, the note can't be written: marked
  // valid anyway (not on trial). Not locked by later cuts.
  assert(!locked(run(true, G, V{Ev::kCut, Ev::kCut}, true)));
  // Row 13: a proven image after a crash-loop visit: valid at once, no trial.
  {
    Lamp l = run(true, G, V{});
    assert(l.in_app && l.note == (l.self | 1u));
    std::vector<Ev> evs{Ev::kCut, Ev::kCut};
    l.handoff = 3;
    l.ota = Ota::kNone;
    l.power_on(evs);  // the loader (crash_loop) ... then the user's power-on
    assert(l.comes_back(2));
    assert(l.retry == 0);
  }
  // An install of an image that proved itself before (v9 -> 1.19.5 -> v9, v9 over v9): tried
  // again, "ok" when healthy, never left at "installed" (a528).
  {
    Lamp l = run(true, G, V{});
    assert(l.last == "ok" && l.note == (l.self | 1u));
    l.from_loader(V{Ev::kHealthy});
    assert(l.in_app && l.last == "ok" && l.pending_nvs == 0);
    l.from_loader(V{Ev::kDeadlineBle});  // installed again, misses something: not "ok"
    assert(l.in_app && l.last == "unconfirmed");
  }
  {  // a loader visit (no install) of a proven image: valid at once, last untouched
    Lamp l = run(true, G, V{});
    l.last = "rolled_back";
    l.from_loader(V{Ev::kDeadlineNone}, false);
    assert(l.in_app && l.last == "rolled_back");
  }
  {  // W0 install: confirmed at once
    Lamp l = run(true, Wifi::kNone, V{Ev::kDeadlineNone});
    assert(l.in_app && l.last == "ok" && l.pending_nvs == 0);
  }
  // W0 (a new lamp after a USB flash: the loader starts first, BootApp, pending): proven at
  // once, never on trial, never the loader.
  {
    Lamp l = run(true, Wifi::kNone, V{Ev::kCrash, Ev::kCrash, Ev::kCut, Ev::kCut});
    assert(l.in_app && l.note == (l.self | 1u));
  }
}

// Would the loader take a package of this version now (session.rs check_offer: a valid app's
// known version is the floor)?
bool takes(const Lamp &l, uint32_t v) {
  const uint32_t have = l.ota == Ota::kAborted || l.ota == Ota::kInvalid ? 0 : l.store.u.at("app_ver");
  return have == 0 || v >= have;
}
// Everything but the version, the result and the install note is as it was.
bool rest_untouched(const Lamp &l) {
  auto a = Store().u, b = l.store.u;
  for (const char *k : {"app_ver", "app_was", "pending"}) a.erase(k), b.erase(k);
  return a == b;
}

// "unconfirmed" at a later start.
void later_starts() {
  using lm_trial::Later;
  const Health good{kHealthyAfterMs, true, true, false, true};
  auto with = [&](auto f) { Health h = good; f(h); return poll_later(h); };
  assert(poll_later(good) == Later::kPassed);
  assert(with([](Health &h) { h.uptime_ms = kHealthyAfterMs - 1; }) == Later::kWait);
  assert(with([](Health &h) { h.uptime_ms = kDeadlineMs - 1; }) == Later::kPassed);
  for (uint32_t t : {kHealthyAfterMs, kDeadlineMs - 1, kDeadlineMs}) {
    const Later want = t < kDeadlineMs ? Later::kWait : Later::kNotThisStart;
    assert(with([&](Health &h) { h.uptime_ms = t, h.render_alive = false; }) == want);
    assert(with([&](Health &h) { h.uptime_ms = t, h.safe_start = true; }) == want);
    // Reachable in no way: a trial would go to the loader here; this only ends the look.
    assert(with([&](Health &h) { h.uptime_ms = t, h.reachable = false; }) == want);
  }
}

Lamp bad(void (*what)(Lamp &), Wifi w) {
  Lamp l;
  l.v9 = true;
  l.wifi = w;
  what(l);
  l.from_loader({});
  return l;
}

// An update that crashes in the first steps of setup(), in every start. It was marked valid
// before that, so the bootloader no longer takes it back: safe start has to.
void bad_updates() {
  {  // every start: the loader, again and again, 7 starts apart, "rolled_back" for the clients
    Lamp l = bad([](Lamp &x) { x.bad_setup = true; }, Wifi::kReach);
    assert(l.starts == kMaxStarts && l.loader_visits == (kMaxStarts - 1) / 7);
    assert(l.last == "rolled_back" && l.pending_nvs == 0);
  }
  {  // ... and it can be replaced by the release before it; the security floor stays
    Lamp l = bad([](Lamp &x) { x.bad_setup = true; }, Wifi::kReach);
    assert(l.loader_visits > 0 && l.old_open && rest_untouched(l));
    l = bad([](Lamp &x) { x.radio_dead = true; }, Wifi::kReach);
    assert(l.loader_visits > 0 && l.old_open && rest_untouched(l));
  }
  {  // an image that passed its trial start and crashes later: the loader, and in every visit
     // the release before it is taken there; the version is back for a start that works
    Lamp l = run(true, Wifi::kReach, {});
    assert(l.last == "ok" && l.loader_visits == 0 && l.store.u["app_ver"] == 1020000);
    l.bad_setup = true;
    l.starts = 0;
    std::vector<Ev> none;
    l.power_on(none);
    assert(l.loader_visits > 1 && l.last == "ok");  // also after coming back from the loader
    assert(l.old_open && rest_untouched(l));
    restore_version(l.store);
    assert(l.store.u["app_ver"] == 1020000);
  }
  {  // only with the user's settings: a safe start, which stays up; never called "ok"
    Lamp l = bad([](Lamp &x) { x.bad_with_settings = true; }, Wifi::kReach);
    assert(l.in_app && l.in_safe && l.starts == 4 && l.loader_visits == 0);
    assert(l.last == "unconfirmed" && l.remembered);
  }
  {  // the same without stored Wi-Fi
    Lamp l = bad([](Lamp &x) { x.bad_with_settings = true; }, Wifi::kNone);
    assert(l.in_app && l.in_safe && l.starts == 4);
  }
  {  // Why safe start counts right behind the mark (main.cpp setup): a crash before the count
     // restarts the lamp without end, no safe start, no loader.
    Lamp l = bad([](Lamp &x) { x.bad_setup = x.count_late = true; }, Wifi::kReach);
    assert(l.starts == kMaxStarts && l.loader_visits == 0 && l.safe_starts == 0);
  }
  {  // a full settings store changes nothing about it
    Lamp l = bad([](Lamp &x) { x.bad_setup = x.nvs_full = true; }, Wifi::kReach);
    assert(l.loader_visits == (kMaxStarts - 1) / 7);
  }
  {  // neither Bluetooth nor network ever starts: the loader gets its turn
    Lamp l = bad([](Lamp &x) { x.radio_dead = true; }, Wifi::kReach);
    assert(l.loader_visits > 0 && l.last == "rolled_back");
  }
}

// Cuts at every early write, up to six in a row, in every order, with and without stored
// Wi-Fi and with a full settings store. Locked only after two early deaths in a row (R1).
void every_order() {
  const Ev all[] = {Ev::kCutAfterRetry, Ev::kCutAfterNote, Ev::kCutAfterValid, Ev::kCrashSetup,
                    Ev::kCut, Ev::kCrash, Ev::kRestart, Ev::kDeadlineNet};
  const int n = sizeof all / sizeof all[0];
  int cases = 0;
  for (Wifi w : {Wifi::kReach, Wifi::kGone, Wifi::kNone})
    for (bool full : {false, true})
      for (int len = 1; len <= 5; len++) {
        int total = 1;
        for (int k = 0; k < len; k++) total *= n;
        for (int c = 0; c < total; c++) {
          std::vector<Ev> evs;
          bool early = false;  // cut before the image was marked valid
          for (int k = 0, x = c; k < len; k++, x /= n) evs.push_back(all[x % n]);
          for (int k = 0; k + 1 < len; k++)
            early |= full && (evs[k] == Ev::kCutAfterRetry || evs[k] == Ev::kCutAfterNote) &&
                     (evs[k + 1] == Ev::kCutAfterRetry || evs[k + 1] == Ev::kCutAfterNote);
          cases++;
          if (early) continue;  // the retry can't be given back: R1
          const Lamp l = run(true, w, evs, full);
          assert(!locked(l) && l.starts <= 2 * len + 2);
          // No image ends up proven without a version.
          assert(!l.in_app || l.last != "ok" || !takes(l, 1019005));
        }
      }
  printf("every_order: %d cases\n", cases);
}

}  // namespace

// The previous release offered while this image runs: open until it has proved itself, shut
// (and nothing written) once it has; the security floor is never touched.
void older_offers() {
  for (const char *last : {"", "installed", "ok", "unconfirmed", "rolled_back", "verify_failed"}) {
    for (bool on_trial : {false, true}) {
      const bool open = on_trial || !strcmp(last, "unconfirmed");
      assert(version_is_floor(on_trial, last) == !open);
      assert(!version_is_floor(on_trial, last, /*failing=*/true));
      if (!open) continue;
      Store s;
      s.last = last;
      assert(note_older_offer(s) && s.u["app_ver"] == 0 && s.last == last);
      assert(restore_version(s) && s.u == Store().u && !restore_version(s));
    }
  }
  struct Full : Store {
    size_t putUInt(const char *, uint32_t) { return 0; }
  } full;  // the settings store refuses: no hand-over that the loader would refuse again
  assert(!note_older_offer(full));

  // The offer never finishes: the loader returns to the app, or the power goes. The version is
  // back at the next start, before the image is healthy; once it is, older packages are refused.
  for (Ev next : {Ev::kDeadlineBle, Ev::kHealthy, Ev::kCut, Ev::kRestart}) {
    Lamp l = run(true, Wifi::kReach, {Ev::kDeadlineBle});
    assert(l.in_app && l.last == "unconfirmed" && !takes(l, 1019005));
    assert(!version_is_floor(false, l.last.c_str()) && note_older_offer(l.store));
    assert(takes(l, 1019005));
    l.from_loader({next}, /*install=*/false);
    assert(l.in_app && l.store.u["app_ver"] == 1020000 && l.store.u == Store().u);
    if (poll_later({kHealthyAfterMs, true, true, false, true}) == Later::kPassed) l.last = "ok";
    assert(version_is_floor(false, l.last.c_str()) && !takes(l, 1019005) && takes(l, 1020000));
  }
  {  // a trial that failed, and passes after the loader's return
    Lamp l = run(true, Wifi::kReach, {});
    note_hand_over(l.store, true);
    assert(takes(l, 1019005));
    l.from_loader({});
    assert(l.last == "ok" && !takes(l, 1019005) && l.store.u == Store().u);
  }
  // Cleared twice in a row: still there. Another package installed since: its own version stays,
  // and the note never comes back over it, a package without a version included.
  for (uint32_t next : {0u, 1019005u, 1021000u}) {
    Store s;
    note_hand_over(s, true);
    note_hand_over(s, true);
    Store same = s;
    assert(restore_version(same) && same.u["app_ver"] == 1020000);
    s.installed(0xB2, next);
    Store early = s;  // the new one dies before its first restore, on trial
    assert(!restore_version(s) && s.u["app_ver"] == next && !s.u.count("app_was"));
    note_hand_over(early, true);
    assert(early.u["app_ver"] == 0 && restore_version(early) == (next != 0));
    assert(early.u["app_ver"] == next);
  }
}

int main() {
  older_offers();
  // trial.h units
  uint8_t sha[32];
  for (int i = 0; i < 32; i++) sha[i] = (uint8_t)(i * 7 + 1);
  assert((note_of(sha, true) & 1u) == 1u && (note_of(sha, false) & 1u) == 0u);
  sha[0] ^= 0x80;  // another build
  assert(note_of(sha, false) != note_of(sha, false) - 2);
  // Without stored Wi-Fi: never on trial, never to the loader.
  for (bool pending : {false, true})
    for (bool installed : {false, true}) {
      Plan p = at_boot({pending, false, true, 0x10, 1, installed, 0x10});
      assert(!p.on_trial && p.write_note && p.note == 0x11 && p.confirm == (pending && installed));
    }
  assert(poll({kDeadlineMs, false, false, false, false}) == Verdict::kProvenUnmet);
  assert(poll({kDeadlineMs, false, false, false, true}) == Verdict::kToLoader);
  rows();
  later_starts();
  bad_updates();
  every_order();
  // A plain restart: only a confirmed image, no loader write, and this start counted good.
  assert(plain_restart_refusal(true, true, false, false) == nullptr);
  assert(!strcmp(plain_restart_refusal(true, true, true, false), "loader_writing"));
  assert(!strcmp(plain_restart_refusal(true, true, false, true), "safe_start"));
  assert(!strcmp(plain_restart_refusal(false, true, false, false), "not_proven"));
  assert(!strcmp(plain_restart_refusal(true, false, false, false), "not_settled"));
  assert(!strcmp(plain_restart_refusal(false, false, true, true), "loader_writing"));
  std::puts("trial_test: ok");
  return 0;
}
