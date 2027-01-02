// The loader's version floor against the real rules (firmware/ota through its C ABI) and safe
// start's real counter, for every state a lamp's records can be in.
#include "firmware/loader/version_floor.h"

#include <cassert>
#include <cstdio>
#include <functional>
#include <map>
#include <string>
#include <vector>

#include "firmware/ota/ota_ffi.h"

namespace {

using namespace lm_loader;
namespace ss = lm_safestart;

constexpr uint32_t k1194 = 1019004, k1195 = 1019005, k1200 = 1020000, k1201 = 1020001, k1210 = 1021000;

struct Store {
  std::map<std::string, std::string> s;  // as Preferences: a missing or unreadable entry = the default
  std::map<std::string, uint32_t> u;
  std::map<std::string, bool> unreadable;
  int writes_left = 1000;  // a power cut after so many
  bool cut() { return writes_left-- <= 0; }
  size_t putString(const char *k, const char *v) { return cut() ? 0 : (s[k] = v, strlen(v)); }
  size_t putULong64(const char *k, uint64_t v) { return cut() ? 0 : (big[k] = v, 8); }
  uint64_t getULong64(const char *k, uint64_t d) { return big.count(k) ? big[k] : d; }
  size_t getBytes(const char *, void *b, size_t n) { return memset(b, 0xA1, n), n; }  // app_sha
  bool remove(const char *k) { return !cut() && (u.erase(k) + s.erase(k) + big.erase(k)) != 0; }
  std::map<std::string, uint64_t> big;
  bool isKey(const char *k) { return u.count(k) || s.count(k); }
  size_t getString(const char *k, char *b, size_t n) {
    if (!s.count(k) || unreadable[k] || s[k].size() + 1 > n) return 0;
    memcpy(b, s[k].c_str(), s[k].size() + 1);
    return s[k].size();
  }
  uint32_t getUInt(const char *k, uint32_t d) { return u.count(k) && !unreadable[k] ? u[k] : d; }
  uint8_t getUChar(const char *k, uint8_t d) { return (uint8_t)getUInt(k, d); }
  size_t putUInt(const char *k, uint32_t v) { return cut() ? 0 : (u[k] = v, 4); }
  size_t putUChar(const char *k, uint8_t v) { return cut() ? 0 : (u[k] = v, 1); }
  size_t putBytes(const char *k, const void *, size_t n) { return cut() ? 0 : (u[k] = 1, n); }
};

struct Lamp {
  Store ota, safe;
  bool has_safe = false;  // the store "splanc_safe" is there
  alignas(4) uint8_t rtc[256];
  ss::Kept &kept() { return *reinterpret_cast<ss::Kept *>(rtc + 24); }
  Lamp(uint32_t app = k1200, uint32_t pending = 0, const char *last = "ok") {
    ota.u["app_ver"] = app, ota.u["pending"] = pending, ota.s["last"] = last;
    memset(rtc, 0xA5, sizeof rtc);
    ss::clear(kept());
  }
  uint32_t settled() {
    return settled_version(ota, app_failing(find_kept(rtc, sizeof rtc), has_safe ? &safe : nullptr));
  }
};

// What the loader says to a correctly signed package, without the "older version" flag
// (loader_main.cpp on_begin): nullptr = takes it.
const char *offered(Lamp &l, uint32_t v, const char *own = "splanc-floor:1.20.0", bool older = false) {
  uint8_t mf[108] = {0};
  for (int i = 0; i < 4; i++) mf[i] = (uint8_t)(v >> 8 * i);
  mf[6] = 0x10;  // 1 MB
  const uint32_t settled = l.settled();
  if (const char *e = ota_check_floor(mf, sizeof mf, applied_floor(settled, ota_version_floor(own, true)))) return e;
  return ota_check_offer(mf, sizeof mf, true, 0x300000, settled, older);
}
bool takes(Lamp &l, uint32_t v) { return offered(l, v) == nullptr; }
bool takes_all(Lamp &l) { return takes(l, k1194) && takes(l, k1195) && takes(l, k1200) && takes(l, k1201); }

int checks = 0;
#define CHECK(x) (checks++, (x) ? (void)0 : (printf("line %d: %s\n", __LINE__, #x), assert(false)))

void a_healthy_proven_app_has_the_floor() {
  Lamp l;
  for (uint32_t old : {k1194, k1195})
    for (bool flag : {false, true}) {  // asking for an older version doesn't help
      const char *e = offered(l, old, "splanc-floor:1.20.0", flag);
      CHECK(e && !strcmp(e, "security_floor"));
    }
  CHECK(takes(l, k1200) && takes(l, k1201) && takes(l, k1210));
}

void a_failed_or_unproven_app_leaves_the_way_back_open() {
  for (const char *last : {"rolled_back", "unconfirmed", "installed", "verify_failed"})
    for (uint32_t pending : {0u, k1200}) {
      Lamp l(k1200, pending, last);
      CHECK(takes_all(l));
    }
  Lamp trial(k1200, k1200, "ok");
  CHECK(takes_all(trial));
  Lamp back(k1195, 0, "ok");  // went back, and that one is proven
  CHECK(takes(back, k1195) && takes(back, k1200));
  CHECK(offered(back, k1194, "splanc-floor:1.20.0", true) == nullptr);
}

// Without stored Wi-Fi an install is "ok" at once and never handed over: only safe start knows.
void an_app_that_keeps_crashing_leaves_it_open_whatever_the_last_result_says() {
  for (bool has_loader : {false, true}) {
    Lamp l;
    ss::SafeStart{}.begin(l.kept(), ss::Reset::kPower, false, true, has_loader);
    CHECK(offered(l, k1195) != nullptr);  // the first start after power
    for (int n = 1; n <= 40; n++) {
      ss::SafeStart s;
      const bool tried = l.safe.u.count("ldr") != 0;
      if (s.begin(l.kept(), ss::Reset::kCrash, false, true, has_loader, tried) == ss::Start::kLoader) {
        l.has_safe = true, l.safe.u["ldr"] = 1;  // safe_start.cpp, before the hand-over
      }
      CHECK(n < ss::kFails ? offered(l, k1195) != nullptr : takes_all(l));
    }
    // It starts well again: a minute later the floor is back.
    ss::SafeStart s;
    s.begin(l.kept(), ss::Reset::kPlanned, false, true, has_loader);
    for (uint32_t t = 0; t <= ss::kStableMs + 1000; t += 1000) s.poll(l.kept(), t, true, true, true);
    CHECK(s.stable());
    l.safe.u.erase("ldr");  // safe_start_poll
    CHECK(offered(l, k1195) != nullptr);
  }
  // No way to be reached, over and over: counted too.
  Lamp l;
  for (int n = 0; n <= ss::kFails; n++) {
    ss::SafeStart s;
    s.begin(l.kept(), n ? ss::Reset::kPlanned : ss::Reset::kPower, false, true, false);
    CHECK(n < ss::kFails ? offered(l, k1195) != nullptr : takes_all(l));
    for (uint32_t t = 0; t <= ss::kNoWayMs + 1000; t += 1000) s.poll(l.kept(), t, false, true);
  }
  // Safe settings remembered: the app doesn't start with the user's.
  Lamp r;
  r.has_safe = true, r.safe.u["cause"] = 2;
  CHECK(takes_all(r));
}

// What just happens, a restart or a power cut, doesn't open it.
void a_restart_a_power_cut_or_a_single_crash_keeps_the_floor() {
  using R = ss::Reset;
  const std::vector<std::vector<R>> histories = {
      {R::kPlanned}, {R::kPower}, {R::kCrash}, {R::kCrash, R::kCrash},
      {R::kPlanned, R::kPlanned, R::kPlanned, R::kPlanned, R::kPlanned},
      {R::kPower, R::kPower, R::kPower, R::kPower, R::kPower, R::kPower, R::kPower},
      {R::kCrash, R::kCrash, R::kPlanned, R::kCrash, R::kCrash},  // not in a row
      {R::kCrash, R::kCrash, R::kPower, R::kCrash, R::kCrash}};
  for (const auto &h : histories)
    for (uint32_t up_s : {0u, 5u, 59u}) {  // each start ends within its first minute
      Lamp l;
      for (R r : h) {
        ss::SafeStart s;
        s.begin(l.kept(), r, false, true, true);
        for (uint32_t t = 0; t <= up_s; t++) s.poll(l.kept(), t * 1000, true, true, true);
        CHECK(offered(l, k1195) != nullptr);
        CHECK(takes(l, k1200));
      }
    }
  // Three crashes with a good minute in between are three single ones.
  Lamp l;
  for (int n = 0; n < 10; n++) {
    ss::SafeStart s;
    s.begin(l.kept(), R::kCrash, false, true, true);
    for (uint32_t t = 0; t <= 61; t++) s.poll(l.kept(), t * 1000, true, true, true);
    CHECK(offered(l, k1195) != nullptr);
  }
}

// The P4 app (ota_p4.cpp on_begin): no loader; its own counter, the same rule, and never a
// version before 1.19.4 over a C6 with the new layout.
void the_p4() {
  bool bare = false, usb = false, asked = false;  // a bare start; no version recorded; "older" asked for
  const auto p4 = [&](Lamp &l, uint32_t v, bool pending, bool old_layout) -> const char * {
    uint8_t mf[108] = {0};
    for (int i = 0; i < 4; i++) mf[i] = (uint8_t)(v >> 8 * i);
    mf[6] = 0x10;
    if (const char *e = ota_check_c6_layout(mf, sizeof mf, old_layout)) return e;
    if (pending) return "busy";
    const bool settled = !pending && ss::intact(l.kept()) && !ss::failing(l.kept());
    if (const char *e = ota_check_floor(mf, sizeof mf, ota_version_floor("splanc-floor:1.20.0", settled))) return e;
    const ss::UpdateFloor f = ss::update_floor(settled, bare, usb ? 0 : k1200, "1.20.0", asked);
    return ota_check_offer(mf, sizeof mf, true, 0x300000, f.version, f.older_if_asked);
  };
  const auto is = [](const char *a, const char *b) { return a && !strcmp(a, b); };
  Lamp l;
  for (int n = 0; n <= 40; n++) {
    ss::SafeStart{}.begin(l.kept(), n ? ss::Reset::kCrash : ss::Reset::kPower, false, true, false);
    CHECK(n < ss::kFails ? is(p4(l, k1195, false, false), "security_floor") : p4(l, k1195, false, false) == nullptr);
    CHECK(p4(l, k1200, false, false) == nullptr && p4(l, k1201, false, false) == nullptr);
    CHECK(is(p4(l, 1019003, false, false), "radio_layout"));  // the 1.19.4 limit stays
    CHECK(is(p4(l, k1195, true, false), "busy"));
  }
  CHECK(p4(l, k1194, false, false) == nullptr);
  // The last result speaks of the other slot: a transfer that failed changes nothing.
  for (const char *last : {"", "rolled_back", "verify_failed", "installed"}) {
    Lamp f(k1200, 0, last);
    CHECK(is(p4(f, k1195, false, false), "security_floor") && p4(f, k1200, false, false) == nullptr);
  }
  Lamp d;
  d.kept().check ^= 1;
  CHECK(p4(d, k1195, false, false) == nullptr && p4(d, k1200, false, false) == nullptr);

  // The bare start: a proven 1.20.0 that crashes in normal and in safe starts ends there, and it
  // must be able to go back, also when nobody recorded its version (flashed by cable).
  constexpr uint32_t k1193 = 1019003;
  Lamp b;
  ss::Start at = ss::SafeStart{}.begin(b.kept(), ss::Reset::kPower, false, true, false, false, true);
  int crashes = 0;
  for (; at != ss::Start::kBare && crashes < 20; crashes++)
    at = ss::SafeStart{}.begin(b.kept(), ss::Reset::kCrash, false, true, false, false, true);
  CHECK(at == ss::Start::kBare && crashes == 2 * ss::kFails && b.kept().fails == 0);
  bare = true;
  const auto open = [&](Lamp &x) {
    bool ok = true;
    for (bool u : {false, true})
      for (bool q : {false, true}) {
        usb = u, asked = q;
        for (uint32_t v : {k1194, k1195, k1200, k1201}) ok &= p4(x, v, false, false) == nullptr;
        ok &= is(p4(x, k1193, false, false), "radio_layout");
      }
    usb = asked = false;
    return ok;
  };
  CHECK(open(b));
  // Restarts of the bare start, and its trial starts: one that crashes, one nobody can reach.
  ss::SafeStart s;
  CHECK(s.begin(b.kept(), ss::Reset::kPlanned, false, true, false, false, true) == ss::Start::kBare && open(b));
  for (bool reached : {true, false}) {
    b.kept().flags |= ss::kTrialNext, ss::seal(b.kept());
    ss::SafeStart t;
    CHECK(t.begin(b.kept(), ss::Reset::kPlanned, false, true, false, false, true) == ss::Start::kNormal && t.trial());
    bare = false;
    CHECK(open(b));
    ss::Act act = ss::Act::kNone;
    for (uint32_t ms = 0; !reached && act == ss::Act::kNone && ms < 200 * 1000; ms += 1000)
      act = t.poll(b.kept(), ms, false, true);
    CHECK(reached || act == ss::Act::kRestart);
    ss::SafeStart n;
    CHECK(n.begin(b.kept(), reached ? ss::Reset::kCrash : ss::Reset::kPlanned, false, true, false, false, true) == ss::Start::kBare);
    bare = true;
    CHECK(open(b));
  }
  // Starting well again shuts it.
  b.kept().flags |= ss::kTrialNext, ss::seal(b.kept());
  ss::SafeStart w;
  w.begin(b.kept(), ss::Reset::kPlanned, false, true, false, false, true);
  bare = false;
  for (uint32_t ms = 0; ms <= ss::kStableMs + 1000; ms += 1000) w.poll(b.kept(), ms, true, true, true);
  CHECK(w.stable() && is(p4(b, k1195, false, false), "security_floor") && p4(b, k1200, false, false) == nullptr);
  // A bare start for any other reason (none today): the same version or newer, asked or not.
  Lamp o;
  o.kept().bare = ss::kBareByCrashes + 1, ss::seal(o.kept());
  bare = true;
  for (bool u : {false, true})
    for (bool q : {false, true}) {
      usb = u, asked = q;
      CHECK(is(p4(o, k1195, false, false), "security_floor") && is(p4(o, k1193, false, false), "radio_layout"));
      CHECK(p4(o, k1200, false, false) == nullptr && p4(o, k1201, false, false) == nullptr);
    }
  // ... also for a later version than the floor: 1.20.1 doesn't go back to 1.20.0 there.
  CHECK(ss::update_floor(true, true, k1201, "1.20.1", true).version == k1201);
  CHECK(!ss::update_floor(true, true, k1201, "1.20.1", true).older_if_asked);
  CHECK(ss::update_floor(true, true, 0, "1.20.1", true).version == 1020001);
  // A damaged record doesn't survive the start: no bare start, and nothing is refused before it.
  o.kept().check ^= 1;
  CHECK(open(o));
}

// The app's part of one start that isn't pending (ota_app.cpp ota_app_boot, trial_poll,
// later_poll), healthy from the first second and cut after `writes` entries. Returns when the
// result was written (ms), 0 if this start had nothing to write.
constexpr uint64_t kSelf = 0x1234567890ABCDE0ull;
uint32_t app_start(Lamp &l, int writes = 1000, bool healthy = true) {
  l.ota.writes_left = writes;
  lm_trial::Boot b{};
  b.wifi_stored = true;
  b.note_read = l.ota.big.count("trial") != 0;
  b.note = l.ota.getULong64("trial", 0);
  b.installed = l.ota.getUInt("pending", 0) != 0;
  b.self = kSelf;
  char last[24] = "";
  l.ota.getString("last", last, sizeof last);
  const bool on_trial = lm_trial::at_boot(b).on_trial;
  const uint32_t later = on_trial ? 0 : lm_trial::later_after(last, b.installed);
  uint32_t wrote_at = 0;
  ss::SafeStart s;
  s.begin(l.kept(), ss::Reset::kPlanned, false, true, true);
  for (uint32_t t = 0; t <= 130 * 1000 && !wrote_at; t += 500) {
    s.poll(l.kept(), t, true, healthy, true);
    const lm_trial::Health h{t, healthy, true, false, true};
    const bool now = on_trial ? lm_trial::poll(h) == lm_trial::Verdict::kProven
                              : later && lm_trial::poll_later(h, later, ss::failing(l.kept())) == lm_trial::Later::kPassed;
    if (!now) continue;
    lm_trial::write_result(l.ota, "ok", kSelf | 1u);
    wrote_at = t;
  }
  l.ota.writes_left = 1000;
  return wrote_at;
}
bool recorded(Lamp &l) {
  return l.ota.s["last"] == "ok" && l.ota.u["pending"] == 0 && l.ota.big["trial"] == (kSelf | 1u);
}

// The result of a trial is five entries. Cut after each one, or one of them refused by the
// store: a normal start afterwards ends in "ok", and until then every update is taken.
void the_result_is_cut_after_each_step() {
  constexpr int kSteps = 5;
  const auto installed = [] {
    Lamp l(k1200, k1200, "installed");
    l.ota.u["retry"] = 1, l.ota.u["net"] = 1, l.ota.big["trial"] = kSelf;
    return l;
  };
  for (int n = 0; n <= kSteps; n++) {
    Lamp l = installed();
    CHECK(app_start(l, n) == lm_trial::kHealthyAfterMs);
    CHECK(recorded(l) == (n == kSteps));
    CHECK(takes(l, k1200) && takes(l, k1201));
    CHECK(l.ota.s["last"] == "ok" || takes(l, k1195));
    // The proven note is the last entry: a cut before it means the trial again, not the repair.
    CHECK(app_start(l) == (n == kSteps ? 0 : lm_trial::kHealthyAfterMs) && recorded(l));
    CHECK(offered(l, k1195) != nullptr && takes(l, k1200) && takes(l, k1201));
    CHECK(app_start(l) == 0);  // nothing left to write
  }
  // What an app with the old order left behind: the proven note first, then a cut. Also a record
  // with no result at all. The repair is cut after each step as well, and tried again.
  for (const char *last : {"installed", ""})
    for (uint32_t mark : {0u, k1200})
      for (int n = 0; n <= kSteps; n++) {
        Lamp l = installed();
        l.ota.big["trial"] = kSelf | 1u, l.ota.u["pending"] = mark;
        l.ota.s["last"] = last;
        if (!*last) l.ota.s.erase("last");
        CHECK(takes_all(l) && !lm_trial::settled(false, last, false));  // loader and app
        CHECK(app_start(l, 1000, /*healthy=*/false) == 0 && takes_all(l));  // not a good start
        const uint32_t at = app_start(l, n);
        CHECK(at >= ss::kStableMs && at <= ss::kStableMs + 2000);
        CHECK(takes(l, k1200) && takes(l, k1201) && (l.ota.s["last"] == "ok" || takes(l, k1195)));
        app_start(l);
        CHECK(recorded(l) && offered(l, k1195) != nullptr && takes(l, k1201));
      }
  // An "ok" with the install mark left beside it counts as on trial for the loader: heals too.
  Lamp m = installed();
  m.ota.big["trial"] = kSelf | 1u, m.ota.s["last"] = "ok";
  CHECK(takes_all(m) && app_start(m) >= ss::kStableMs && recorded(m));
  // Recorded results stay what they are.
  for (const char *last : {"rolled_back", "verify_failed"}) {
    Lamp l = installed();
    l.ota.big["trial"] = kSelf | 1u, l.ota.u["pending"] = 0, l.ota.s["last"] = last;
    CHECK(app_start(l) == 0 && l.ota.s["last"] == last && takes_all(l));
  }
  // An image whose starts fail isn't called "ok" before its good minute, whatever is recorded.
  const lm_trial::Health h{ss::kStableMs + 500, true, true, false, true};
  CHECK(lm_trial::poll_later(h, lm_trial::kRepairAfterMs, true) == lm_trial::Later::kWait);
  CHECK(lm_trial::poll_later(h, lm_trial::kRepairAfterMs, false) == lm_trial::Later::kPassed);
  const lm_trial::Health late{lm_trial::kDeadlineMs, true, true, false, true};
  CHECK(lm_trial::poll_later(late, lm_trial::kRepairAfterMs, true) == lm_trial::Later::kNotThisStart);
  static_assert(lm_trial::kRepairAfterMs == ss::kStableMs);
}

// Nothing recorded may be able to shut the lamp out.
void each_entry_damaged_and_all_together() {
  std::vector<std::function<void(Lamp &)>> damage;
  for (const char *k : {"app_ver", "pending", "last"}) {
    damage.push_back([k](Lamp &l) { l.ota.u.erase(k), l.ota.s.erase(k); });
    damage.push_back([k](Lamp &l) { l.ota.unreadable[k] = true; });
  }
  for (const char *bad : {"", "o", "ok ", "OK", "okk", "\xff\xff", "a text that is far too long for the buffer"})
    damage.push_back([bad](Lamp &l) { l.ota.s["last"] = bad; });
  for (const char *k : {"ldr", "cause"})
    damage.push_back([k](Lamp &l) { l.has_safe = true, l.safe.u[k] = 0, l.safe.unreadable[k] = true; });
  for (size_t bit = 0; bit < 8 * sizeof(ss::Kept); bit++) {
    const auto flip = [bit](Lamp &l) { l.rtc[24 + bit / 8] ^= (uint8_t)(1 << bit % 8); };
    if (bit / 8 >= offsetof(ss::Kept, pad) && bit / 8 < offsetof(ss::Kept, pad) + sizeof(ss::Kept::pad)) {
      Lamp l;  // unused bytes, outside the check: nothing reads them, nothing changes
      flip(l);
      CHECK(ss::intact(l.kept()) && !ss::failing(l.kept()) && offered(l, k1195) != nullptr && takes(l, k1200));
      continue;
    }
    damage.push_back(flip);
  }
  damage.push_back([](Lamp &l) { memset(l.rtc, 0, sizeof l.rtc); });
  damage.push_back([](Lamp &l) { memset(l.rtc, 0xFF, sizeof l.rtc); });
  for (auto &d : damage) {
    Lamp l;
    d(l);
    CHECK(takes_all(l));
  }
  Lamp all;
  for (auto &d : damage) d(all);
  CHECK(takes_all(all));
  Lamp empty;
  empty.ota = Store();
  CHECK(takes_all(empty));
}

// Whatever is recorded, the floor never refuses a version at or above it, and with the "older
// version" flag nothing else does either.
void at_or_above_the_floor_is_never_refused() {
  for (uint32_t app : {0u, k1195, k1200, k1201, k1210, 0xffffffffu})
    for (uint32_t pending : {0u, k1200, 0xffffffffu})
      for (const char *last : {"ok", "", "rolled_back", "unconfirmed", "installed", "verify_failed"})
        for (uint32_t v = k1200; v < 3000000; v += 9973) {
          Lamp l(app, pending, last);
          CHECK(offered(l, v, "splanc-floor:1.20.0", true) == nullptr);
        }
}

// The power goes after every number of writes of an install, over an old and over a new app.
void a_power_cut_while_an_install_is_noted() {
  const uint8_t sha[32] = {0};
  for (uint32_t before : {0u, k1195, k1200})
    for (int n = 0; n <= 6; n++) {
      Lamp l(before, 0, "ok");
      l.ota.writes_left = n;
      note_installed(l.ota, k1201, 1000, sha);
      CHECK(takes(l, k1201));  // never a lamp that takes nothing
      if (n > 0 || before < k1200) CHECK(takes(l, k1195));  // never the new one as proven
    }
}

// Begun, dropped, begun again: what was taken once is taken again, whatever the records say.
void a_dropped_transfer_goes_on() {
  uint8_t mf[108], job[112] = {0};
  for (int i = 0; i < 108; i++) mf[i] = job[i] = (uint8_t)(i * 7);
  CHECK(begun_before(job, sizeof job, mf, sizeof mf));
  for (int i = 0; i < 108; i++) {  // any other package is judged as a new one
    mf[i] ^= 1;
    CHECK(!begun_before(job, sizeof job, mf, sizeof mf));
    mf[i] ^= 1;
  }
  CHECK(!begun_before(job, 0, mf, sizeof mf) && !begun_before(job, sizeof job, mf, 0));
}

// The hand-over with a settings store that takes no writes: no note, the count alone says it.
void a_hand_over_nothing_could_note() {
  Lamp l;
  ss::Start got = ss::SafeStart{}.begin(l.kept(), ss::Reset::kPower, false, true, true);
  int n = 0;
  for (; got != ss::Start::kLoader && n < 20; n++) got = ss::SafeStart{}.begin(l.kept(), ss::Reset::kCrash, false, true, true);
  CHECK(got == ss::Start::kLoader);
  CHECK(!l.has_safe && takes_all(l));
  ss::SafeStart{}.begin(l.kept(), ss::Reset::kPlanned, false, true, true);  // back in the app
  CHECK(!(l.kept().flags & ss::kHandedOver));
}

void package(uint8_t *mf, uint32_t v) {
  memset(mf, 0, 108);
  for (int i = 0; i < 4; i++) mf[i] = (uint8_t)(v >> 8 * i);
  mf[6] = 0x10;
}

// One lamp of today: a proven 1.20.0 over a loader from before 1.20.0, which compares
// `app_ver`.
void an_older_loader_and_an_app_that_keeps_crashing() {
  Lamp l;
  uint8_t mf[108];
  package(mf, k1195);
  const auto old_loader = [&] { return ota_check_offer(mf, sizeof mf, true, 0x300000, l.ota.getUInt("app_ver", 0), false); };
  CHECK(old_loader() != nullptr);  // healthy: refused
  ss::Start got = ss::SafeStart{}.begin(l.kept(), ss::Reset::kPower, false, true, true);
  int starts = 1;
  for (; got != ss::Start::kLoader && starts < 20; starts++) {
    CHECK(old_loader() != nullptr);
    got = ss::SafeStart{}.begin(l.kept(), ss::Reset::kCrash, false, true, true);
  }
  CHECK(got == ss::Start::kLoader && starts <= 2 * ss::kFails + 1);
  lm_trial::note_hand_over(l.ota, /*on_trial=*/false);  // ota_app_to_loader
  CHECK(l.ota.s["last"] == "ok" && old_loader() == nullptr);
  CHECK(takes(l, k1195));  // and a new loader too
  package(mf, k1200);
  CHECK(old_loader() == nullptr);
  // Nobody came: back in the app the version is there again, and refused once it runs well.
  CHECK(lm_trial::restore_version(l.ota) && l.ota.u["app_ver"] == k1200);
  package(mf, k1195);
  CHECK(old_loader() != nullptr);
}

// The loader's on_begin with its stored job, over a lamp whose app slot is damaged.
struct Transfer {
  Lamp &l;
  uint8_t job[112] = {0};
  size_t job_len = 0;
  bool bootable = false;
  const char *begin(const uint8_t *mf) {
    const bool resumed = begun_before(job, job_len, mf, 108);
    const bool failing = (!bootable && job_len == 0) ||
                         app_failing(find_kept(l.rtc, sizeof l.rtc), l.has_safe ? &l.safe : nullptr);
    const uint32_t settled = resumed ? 0 : settled_version(l.ota, failing);
    if (const char *e = ota_check_floor(mf, 108, applied_floor(settled, ota_version_floor("splanc-floor:1.20.0", true)))) return e;
    if (const char *e = ota_check_offer(mf, 108, true, 0x300000, bootable ? settled : 0, false)) return e;
    memcpy(job, mf, 108);
    job_len = sizeof job;
    bootable = false;
    return nullptr;
  }
};
void accepted_dropped_and_begun_again() {
  uint8_t old[108], other[108];
  package(old, k1195);
  package(other, k1194);
  Lamp l;
  Transfer t{l};
  CHECK(t.begin(old) == nullptr);       // the app is damaged: the way back is open
  for (int n = 0; n < 5; n++) CHECK(t.begin(old) == nullptr);  // dropped, restarted, begun again
  CHECK(t.begin(other) != nullptr);     // another old one is a new offer
  uint8_t now[108];
  package(now, k1201);
  CHECK(t.begin(now) == nullptr && t.begin(now) == nullptr);
  Lamp healthy;
  Transfer h{healthy};
  h.bootable = true;
  CHECK(h.begin(old) != nullptr && h.begin(old) != nullptr);  // refused stays refused
}

// The reverse of a store that takes no writes: a healthy lamp keeps its floor.
void a_store_without_writes_does_not_open_a_healthy_lamp_for_good() {
  Lamp l;
  l.has_safe = true;
  l.ota.writes_left = l.safe.writes_left = 0;
  CHECK(offered(l, k1195) != nullptr);
  ss::Start got = ss::Start::kNormal;
  for (int n = 0; got != ss::Start::kLoader && n < 20; n++) got = ss::SafeStart{}.begin(l.kept(), ss::Reset::kCrash, false, true, true);
  CHECK(got == ss::Start::kLoader && takes_all(l));
  l.safe.u["ldr"] = 1;  // noted while the store still worked; it can't be removed any more
  for (int n = 0; n < 3; n++) {
    ss::SafeStart s;
    s.begin(l.kept(), ss::Reset::kPlanned, false, true, true, true);
    CHECK(takes_all(l));  // not good yet
    for (uint32_t t = 0; t <= 61; t++) s.poll(l.kept(), t * 1000, true, true, true);
    CHECK(offered(l, k1195) != nullptr && takes(l, k1200));
  }
}

// An app that has been up for a good minute: in every
// start 1.20.0 or later is taken, by the app and by the loader.
void an_app_up_for_a_minute_takes_1200_and_later() {
  Lamp l;
  for (int n = 0; n < 30; n++) {
    ss::SafeStart s;
    CHECK(s.begin(l.kept(), n ? ss::Reset::kCrash : ss::Reset::kPower, false, true, true) == ss::Start::kNormal);
    for (uint32_t t = 0; t <= 70; t++) s.poll(l.kept(), t * 1000, true, true, true);
    CHECK(offered(l, k1195) != nullptr);
    CHECK(takes(l, k1200) && takes(l, k1201) && takes(l, k1210));
  }
}

void other_builds() {  // an older or a development loader applies none
  Lamp l;
  for (const char *own : {"splanc-floor:1.19.5", "splanc-floor:0.0.0-dev", "splanc-floor:1.20.0-5-g1a2b3c4d"})
    CHECK(offered(l, k1195, own, true) == nullptr);
}

}  // namespace

int main() {
  a_healthy_proven_app_has_the_floor();
  a_failed_or_unproven_app_leaves_the_way_back_open();
  an_app_that_keeps_crashing_leaves_it_open_whatever_the_last_result_says();
  a_restart_a_power_cut_or_a_single_crash_keeps_the_floor();
  the_p4();
  the_result_is_cut_after_each_step();
  each_entry_damaged_and_all_together();
  at_or_above_the_floor_is_never_refused();
  a_power_cut_while_an_install_is_noted();
  a_dropped_transfer_goes_on();
  a_hand_over_nothing_could_note();
  an_older_loader_and_an_app_that_keeps_crashing();
  accepted_dropped_and_begun_again();
  a_store_without_writes_does_not_open_a_healthy_lamp_for_good();
  an_app_up_for_a_minute_takes_1200_and_later();
  other_builds();
  printf("%d checks passed\n", checks);
}
