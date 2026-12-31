// The cache lock's rule (cache_lock.h) against made-up relocks, printed as the [cachelock] lines
// of a relock_force run. Built once with the real rule and once per broken copy of it (BUILD.bazel),
// so test_relock_force_rules.py can ask relock_force's own verdict about each.
//
//   relock_force_sim <runs> <share of bad relocks, %> <share of loads that lock wrong lines, %>
//
// Costs are relock_force's: 204 k cycles unlocked, 141 k with a good lock. A bad relock is one fixed
// level, 9 % above a good one: the hardest case for the rule, since bad ones then agree. A load
// that locks wrong lines runs 20 % slower than unlocked after every relock.
#include HEADER

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <random>

using lm_cache_lock::Prober;

int main(int argc, char **argv) {
  if (argc != 4) return 2;
  const int runs = atoi(argv[1]);
  const uint32_t bad_pct = atoi(argv[2]), wrong_pct = atoi(argv[3]);
  std::mt19937 rng(7);  // only its raw output is used: the same numbers with every library
  const auto pct = [&](uint32_t p) { return rng() % 100 < p; };
  const auto noise = [&](uint32_t c) { return c + rng() % (c / 200); };  // up to 0.5 %
  for (int r = 0; r < runs; r++) {
    Prober p;
    printf("=== run %d\n", r);
    for (int i = 0; i < 2; i++) printf("[cachelock] gen=1 keep u=90000 l=80000 r=90000\n");  // the setup effect
    for (uint32_t gen = 2; gen < 102; gen++) {
      const bool wrong = pct(wrong_pct);
      uint32_t locked = 0;
      // About 3.5 s at 55 frames per second: the next load comes before the first recheck.
      for (int f = 0; f < 190; f++) {
        p.begin(gen);
        uint32_t cost = noise(p.locked() ? locked : 204000);
        if (p.state() == Prober::kRelock) locked = wrong ? 244800 : pct(bad_pct) ? 153700 : 141000;
        Prober::Verdict v;
        p.end(cost, &v);
        if (!v.decided || v.recheck) continue;
        printf("[cachelock] gen=%u %s u=%u l=%u r=204000\n", (unsigned)gen,
               v.keep ? v.agreed ? "keep" : "keep-last" : v.retry ? "retry" : v.cut ? "cut" : "reject",
               (unsigned)p.u(), (unsigned)p.l());
        if (v.keep) break;
      }
    }
  }
}
