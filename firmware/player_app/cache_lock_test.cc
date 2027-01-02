// Host test for the render task's flash-cache lock (cache_lock.h, #920): the EXTMEM register
// sequence copied from the C6 ROM's Cache_Lock_Addr / Cache_Unlock_Addr, the range splitting
// of its Cache_Op_Addr, and the per-generation probe policy.
#include "firmware/player_app/cache_lock.h"

#include <cassert>
#include <cstdio>
#include <map>
#include <vector>

using namespace lm_cache_lock;

namespace {

// A fake EXTMEM block: records every access; LOCK_DONE drops on an ENA write and comes back
// after `busy_reads` polls, like the hardware finishing the tag walk.
struct FakeRegs {
  struct Access {
    bool write;
    uint32_t off, v;
  };
  std::map<uint32_t, uint32_t> reg{{kLockCtrl, kLockDone}, {kLockSize, 0xABCD0000u}};
  std::vector<Access> log;
  int busy_reads = 2, busy = 0;
  uint32_t read(uint32_t off) {
    uint32_t v = reg[off];
    if (off == kLockCtrl && busy > 0) {
      busy--;
      v &= ~kLockDone;
      if (busy == 0) reg[kLockCtrl] = (reg[kLockCtrl] & ~(kLockEna | kUnlockEna)) | kLockDone;
    }
    log.push_back({false, off, v});
    return v;
  }
  void write(uint32_t off, uint32_t v) {
    log.push_back({true, off, v});
    reg[off] = v;
    if (off == kLockCtrl && (v & (kLockEna | kUnlockEna))) busy = busy_reads;
  }
  std::vector<Access> writes() const {
    std::vector<Access> w;
    for (const auto &a : log)
      if (a.write) w.push_back(a);
    return w;
  }
};

void lock_items_matches_the_rom_sequence() {
  FakeRegs r;
  lock_items(r, 0x42001c60, 0x8000, false);
  auto w = r.writes();
  assert(w.size() == 4);
  assert(w[0].off == kLockAddr && w[0].v == 0x42001c60);
  assert(w[1].off == kLockMap && w[1].v == 0x3F);
  assert(w[2].off == kLockSize && w[2].v == (0xABCD0000u | 0x8000u) && "size in the low half, upper kept");
  assert(w[3].off == kLockCtrl && (w[3].v & kLockEna) && !(w[3].v & kUnlockEna));
  // It waited for LOCK_DONE: the last access is a CTRL read with DONE set.
  assert(!r.log.back().write && r.log.back().off == kLockCtrl && (r.log.back().v & kLockDone));
  int polls = 0;
  for (const auto &a : r.log)
    if (!a.write && a.off == kLockCtrl) polls++;
  assert(polls == 1 + r.busy_reads + 1 && "read-modify-write, then spin until DONE");
}

void unlock_sets_the_unlock_bit() {
  FakeRegs r;
  lock_items(r, 0x42000000, 32, true);
  auto w = r.writes();
  assert(w[3].off == kLockCtrl && (w[3].v & kUnlockEna) && !(w[3].v & kLockEna));
}

void lock_range_is_line_aligned_and_chunked() {
  FakeRegs r;
  // 0x42001c7a .. 0x42013000: start aligned down to 0x42001c60, end up to a line.
  assert(lock_range(r, 0x42001c7a, 0x42012ff1, false) == 0);
  std::vector<std::pair<uint32_t, uint32_t>> ops;  // (addr, size)
  uint32_t addr = 0;
  for (const auto &a : r.writes()) {
    if (a.off == kLockAddr) addr = a.v;
    if (a.off == kLockSize) ops.push_back({addr, a.v & 0xFFFF});
  }
  assert(!ops.empty());
  assert(ops.front().first == 0x42001c60);
  uint32_t next = 0x42001c60;
  for (const auto &op : ops) {
    assert(op.first == next && "pieces are contiguous");
    assert(op.second > 0 && op.second <= kChunk && op.second % kLine == 0);
    next += op.second;
  }
  assert(next == 0x42013000 && "the end is rounded up to a whole line");
}

void lock_range_rejects_unmapped_addresses_like_the_rom() {
  FakeRegs r;
  assert(lock_range(r, 0x40800000, 0x40800100, false) == 1 && "IRAM is not cache-mapped");
  assert(lock_range(r, kCacheBase + kCacheSpan - 32, kCacheBase + kCacheSpan + 32, false) == 1);
  assert(r.log.empty() && "a rejected range touches no register");
  assert(lock_range(r, 0x42000100, 0x42000100, false) == 0 && r.log.empty());
}

using A = Prober::Action;

// Runs n frames at `cycles` through the prober; returns the last end() verdict.
Prober::Verdict frames(Prober &p, uint32_t gen, int n, uint32_t cycles, std::vector<A> *acts) {
  Prober::Verdict v;
  for (int i = 0; i < n; i++) {
    acts->push_back(p.begin(gen));
    acts->push_back(p.end(cycles, &v));
  }
  return v;
}

// One relock (the relock frame at `r`, then kProbe locked frames at `l`); the verdict.
Prober::Verdict relock(Prober &p, uint32_t gen, uint32_t r, uint32_t l, std::vector<A> *acts) {
  frames(p, gen, 1, r, acts);
  return frames(p, gen, Prober::kProbe, l, acts);
}

void a_faster_lock_is_kept_once_kConfirm_relocks_agree() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 38000, &acts);
  assert(p.state() == Prober::kRelock && !p.locked());
  acts.clear();
  assert(p.boost_relock() && "a light frame relocks above every task");
  frames(p, 1, 1, 60000, &acts);  // the relock frame (cold cache)
  assert(acts[0] == Prober::kUnlockInvalidate && acts[1] == Prober::kLock && p.locked());
  assert(!p.boost_relock());
  acts.clear();
  auto v = frames(p, 1, Prober::kProbe, 21000, &acts);
  assert(v.decided && !v.keep && v.retry && "the first lock is not confirmed yet");
  assert(acts.back() == Prober::kUnlock && !p.locked() && p.state() == Prober::kRelock);
  assert(p.redone() == 1 && p.rejected() == 0 && p.best() == 21000);
  acts.clear();
  v = relock(p, 1, 60000, 21100, &acts);  // within best / kAgree, but only the second relock
  assert(acts[0] == Prober::kUnlockInvalidate && "the next relock invalidates again");
  assert(!v.keep && v.retry && p.redone() == 2);
  v = relock(p, 1, 60000, 21000, &acts);
  assert(!v.keep && v.retry && p.redone() == 3);
  v = relock(p, 1, 60000, 21050, &acts);
  assert(!v.keep && v.retry && p.redone() == 4 && "kMatches agree, but only the fourth relock");
  v = relock(p, 1, 60000, 21200, &acts);
  assert(v.decided && v.keep && v.agreed && p.state() == Prober::kKeep && p.locked());
  assert(p.u() == 38000 && p.l() == 21200 && p.kept() == 1 && p.tries() == Prober::kConfirm);
  assert(p.r() == 60000);  // the relock frame's cycles, logged as r=
  acts.clear();
  frames(p, 1, 100, 21500, &acts);
  for (A a : acts) assert(a == Prober::kNone && "a kept lock is left alone");
}

void a_disturbed_first_lock_is_never_kept() {
  // The first relock was disturbed (an interrupt mid-frame): it locked fewer of the frame's
  // lines, so it is slower than the next one, but still faster than unlocked.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 200000, &acts);
  auto v = relock(p, 1, 238000, 172000, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 205000, 143000, &acts);  // much better: the first one was off
  assert(!v.keep && v.retry && p.best() == 143000 && "a new best needs its own confirmation");
  for (uint32_t i = 1; i < Prober::kMatches; i++) {
    v = relock(p, 1, 205000, 143100, &acts);
    assert(!v.keep && v.retry);
  }
  v = relock(p, 1, 205000, 143400, &acts);
  assert(v.keep && v.agreed && p.l() == 143400 && p.tries() == 5);
}

void a_disturbed_later_lock_is_dropped_for_the_agreeing_one() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 200000, &acts);
  auto v = relock(p, 1, 205000, 143000, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 238000, 160000, &acts);  // disturbed: slower than best by more than 1/kAgree
  assert(!v.keep && v.retry && p.best() == 143000);
  v = relock(p, 1, 205000, 142900, &acts);
  assert(!v.keep && v.retry && "agrees, but only the third relock");
  v = relock(p, 1, 205000, 143000, &acts);
  assert(!v.keep && v.retry && "agrees with two, not kMatches");
  v = relock(p, 1, 205000, 143100, &acts);
  assert(v.keep && v.agreed && p.tries() == 5);
}

void two_bad_locks_do_not_confirm_each_other() {
  // Train 1229-629 (#2404): two bad relocks at 152868 and 153426, with u=176-200k. They
  // agree within 1/kAgree, and the second was kept: 9 % on every frame of the generation.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 188000, &acts);
  auto v = relock(p, 1, 204057, 152868, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 204061, 153426, &acts);
  assert(!v.keep && v.retry && "two bad relocks look like two good ones");
  v = relock(p, 1, 204073, 140196, &acts);
  assert(!v.keep && v.retry && "a new best needs its own confirmation");
  for (uint32_t i = 1; i < Prober::kMatches; i++) {
    v = relock(p, 1, 204073, 140300, &acts);
    assert(!v.keep && v.retry);
  }
  v = relock(p, 1, 204073, 140702, &acts);
  assert(v.keep && v.agreed && p.l() == 140702 && p.tries() == 6);

  // The good value came first: a later pair of disturbed ones does not outvote it...
  Prober q;
  frames(q, 1, Prober::kProbe, 188000, &acts);
  relock(q, 1, 204057, 139058, &acts);
  relock(q, 1, 204057, 153558, &acts);
  v = relock(q, 1, 204057, 152961, &acts);
  assert(!v.keep && v.retry);
  for (uint32_t i = 1; i < Prober::kMatches; i++) {
    v = relock(q, 1, 204057, 139900, &acts);
    assert(!v.keep && v.retry);
  }
  v = relock(q, 1, 204057, 140100, &acts);
  assert(v.keep && v.agreed && q.l() == 140100);
}

void four_bad_relocks_in_a_row_are_not_kept() {
  // Train 1230-655 with a quarter of the relocks bad (#2404 reopened), the first load of each
  // board that kept a bad lock: three of four agreed, 5 % above the good lock's 140k.
  const uint32_t bad[][4] = {{146824, 152073, 146346, 146718}, {152563, 146204, 147110, 146604}};
  for (const auto &ls : bad) {
    Prober p;
    std::vector<A> acts;
    frames(p, 1, Prober::kProbe, 192055, &acts);
    Prober::Verdict v;
    for (uint32_t l : ls) {
      v = relock(p, 1, 203229, l, &acts);
      assert(!v.keep && v.retry && !p.locked());
    }
    for (uint32_t i = 0; i < Prober::kMatches; i++) {
      v = relock(p, 1, 203229, 139800, &acts);
      assert(!v.keep && v.retry);
    }
    v = relock(p, 1, 203229, 140100, &acts);
    assert(v.keep && v.agreed && p.l() == 140100);
  }
}

// Relocks at the given costs after a light u; none before the last is kept. Its verdict.
template <size_t N>
Prober::Verdict relocks(Prober &p, uint32_t u, const uint32_t (&ls)[N]) {
  std::vector<A> acts;
  Prober::Verdict v;
  frames(p, 1, Prober::kProbe, u, &acts);
  for (size_t i = 0; i < N; i++) {
    v = relock(p, 1, 203684, ls[i], &acts);
    if (i + 1 < N) assert(!v.keep && v.retry);
  }
  return v;
}

void bad_relocks_in_a_row_do_not_outvote_a_real_best() {
  // Train 1231-716, relock_force: gen 55 on c6-c9f54c and gen 77 on c6-711130. Good relocks that
  // agree came first, then 7 and 8 bad ones. The last agreed with six bad ones and was kept.
  const uint32_t c9f54c[] = {140614, 138910, 142189, 140693, 153157, 153076, 153252, 153451, 153283, 148500, 150611};
  const uint32_t c711130[] = {148026, 140597, 140613, 153159, 152948, 153286, 153020, 152945, 164228, 153070, 153178};
  std::vector<A> acts;
  Prober p, q;
  auto v = relocks(p, 184963, c9f54c);
  assert(!v.keep && v.retry && !p.locked());
  v = relock(p, 1, 203684, 140700, &acts);
  assert(v.keep && v.agreed && p.l() == 140700);
  v = relocks(q, 202804, c711130);
  assert(!v.keep && v.retry && "one partner is enough: the best is a real lock's cost");
  v = relock(q, 1, 203684, 140600, &acts);
  assert(!v.keep && v.retry && "a good lock still needs kMatches");
  v = relock(q, 1, 203684, 140650, &acts);
  assert(v.keep && v.agreed && q.l() == 140650);
}

void a_lone_light_best_does_not_end_the_protection() {
  // Two relocks agree at 140k, bad ones follow, then one from lighter frames at 130k is the best.
  // The bad level still outvotes nothing. Without agreement the last fast lock is kept, as before.
  for (uint32_t light : {3u, 10u, 15u}) {
    Prober p;
    std::vector<A> acts;
    frames(p, 1, Prober::kProbe, 188000, &acts);
    Prober::Verdict v;
    for (uint32_t t = 1; t <= Prober::kLightTries; t++) {
      v = relock(p, 1, 203684, t <= 2 ? 140000 : t == light ? 130000 : 153000, &acts);
      assert(t < Prober::kLightTries ? !v.keep && v.retry : v.keep && !v.agreed);
    }
  }
  // A lock at the agreed level may outvote the lone best, with the same kOutvote partners.
  const uint32_t good[] = {140000, 140100, 130000, 140200, 140000, 140300, 140100, 140200};
  Prober q;
  auto v = relocks(q, 188000, good);
  assert(v.keep && v.agreed && q.l() == 140200 && q.tries() == Prober::kOutvote + 2);
  // The next generation starts without the agreed level.
  std::vector<A> acts;
  frames(q, 2, Prober::kProbe, 188000, &acts);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(q, 2, 203684, 153000, &acts);
  assert(v.keep && v.agreed);
}

void locks_that_never_agree_keep_the_last_fast_one() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 200000, &acts);
  const uint32_t ls[] = {170000, 150000, 180000, 160000, 190000, 143000, 197000, 165000,
                         174500, 154000, 184600, 128000, 195000, 146700, 134000, 138000};
  static_assert(sizeof(ls) / sizeof(ls[0]) == Prober::kLightTries, "one cost per try");
  Prober::Verdict v;
  for (uint32_t t = 0; t < Prober::kLightTries; t++) {
    v = relock(p, 1, 230000, ls[t], &acts);
    assert(v.decided && (t + 1 < Prober::kLightTries ? v.retry && !v.keep : v.keep));
  }
  assert(!v.agreed && p.state() == Prober::kKeep && p.locked() && p.tries() == Prober::kLightTries);
  assert(p.redone() == Prober::kLightTries - 1 && "bounded: kLightTries relock frames");
}

void two_agreeing_locks_after_a_light_best_are_kept() {
  // relock_force gen 87: the first relock's probe window held lighter frames (u=173k against
  // ~195k), so its l set a best no real lock matches. The next ones agree with
  // each other: kOutvote of them outvote it, and that lock is kept, not the last try's bad one.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 173087, &acts);
  auto v = relock(p, 1, 205384, 139869, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 205894, 145720, &acts);  // 4.2 % above best: no
  assert(!v.keep && v.retry && p.best() == 139869);
  for (uint32_t i = 1; i < Prober::kOutvote; i++) {
    v = relock(p, 1, 205396, 145679, &acts);  // agrees with i, but not with the best
    assert(!v.keep && v.retry);
  }
  v = relock(p, 1, 205396, 145700, &acts);
  assert(v.keep && v.agreed && p.l() == 145700 && p.tries() == Prober::kOutvote + 2);
}

void a_lock_agreeing_with_an_earlier_relock_is_kept() {
  // relock_force gen 39, train 1226-435: 146.6k, then a light 140.1k (the best), then 144.3k,
  // which agrees with the first relock but neither with the best nor with the one before it.
  // Relocks that agree with those two are kept in the end, not the last try's bad 152.2k.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 166154, &acts);
  auto v = relock(p, 1, 237943, 146607, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 204867, 140071, &acts);  // 4.5 % below: no
  assert(!v.keep && v.retry && p.best() == 140071);
  v = relock(p, 1, 204923, 144322, &acts);  // 3.0 % above best and the last; 1.6 % below the first
  assert(!v.keep && v.retry);
  relock(p, 1, 204923, 145100, &acts);
  v = relock(p, 1, 204923, 152200, &acts);
  assert(!v.keep && v.retry && p.tries() == 5);
  for (uint32_t i = 3; i < Prober::kOutvote; i++) {
    v = relock(p, 1, 204923, 145000, &acts);
    assert(!v.keep && v.retry);
  }
  v = relock(p, 1, 204923, 145100, &acts);
  assert(v.keep && v.agreed && p.l() == 145100 && p.tries() == 9);
}

void a_slower_lock_is_retried_then_dropped() {
  Prober p;
  std::vector<A> acts;
  frames(p, 7, Prober::kProbe, 3000000, &acts);
  assert(p.state() == Prober::kRelock && !p.boost_relock() && "a heavy frame relocks unboosted");
  for (uint32_t t = 1; t <= Prober::kTries; t++) {
    acts.clear();
    frames(p, 7, 1, 3100000, &acts);  // relock frame
    assert(acts[0] == Prober::kUnlockInvalidate && acts[1] == Prober::kLock);
    Prober::Verdict v;
    for (uint32_t i = 0; i < Prober::kProbe; i++) {
      p.begin(7);
      A a = p.end(3010000, &v);
      if (i + 1 < Prober::kProbe) assert(a == Prober::kNone);
      else assert(a == Prober::kUnlock && "a rejected lock is dropped");
    }
    assert(v.decided && !v.keep && v.retry == (t < Prober::kTries));
    assert(!p.locked());
  }
  assert(p.state() == Prober::kOff && p.rejected() == Prober::kTries);
  acts.clear();
  frames(p, 7, 50, 3000000, &acts);
  for (A a : acts) assert(a == Prober::kNone && "off until the next generation");
}

void a_lock_that_fills_the_cache_is_cut_and_not_retried() {
  // signf2M, train 1226-448: u=2.33M, the first relock agreed with nothing (2.32M), then
  // every relock held the wrong lines and the frame ran 5.8M. Each try ran 8 frames at that
  // speed and the generation was rejected after the fourth. Now the second such frame cuts it.
  Prober p;
  std::vector<A> acts;
  frames(p, 35, Prober::kProbe, 2325209, &acts);
  auto v = relock(p, 35, 2373678, 2315338, &acts);
  assert(v.decided && v.retry && !v.cut);
  acts.clear();
  frames(p, 35, 1, 2542786, &acts);  // relock frame
  v = frames(p, 35, 1, 5807072, &acts);
  assert(!v.decided && "one slow frame can be a burst");
  acts.clear();
  v = frames(p, 35, 1, 5807072, &acts);
  assert(v.decided && v.cut && !v.keep && !v.retry && acts.back() == Prober::kUnlock);
  assert(p.state() == Prober::kOff && !p.locked() && p.cut() == 1 && p.rejected() == 1);
  assert(p.tries() == 2);
  acts.clear();
  frames(p, 35, 50, 2325209, &acts);
  for (A a : acts) assert(a == Prober::kNone && "unlocked until the next generation");
  assert(p.begin(36) == Prober::kNone && p.state() == Prober::kProbeU && "the next one probes");
}

void a_light_cut_on_a_stale_u_relocks_at_once() {
  // Kiosk look, train 1226-438 gen 4: u=50k from frames before its input arrived, then every
  // lock 112k, cut. The frames right after it run 167k unlocked: the lock was good, the u was
  // not. It used to run unlocked for kRetryFrames (~2 s) first (#2485).
  Prober p;
  std::vector<A> acts;
  frames(p, 4, Prober::kProbe, 50372, &acts);
  frames(p, 4, 1, 172551, &acts);
  auto v = frames(p, 4, Prober::kCutFrames, 112643, &acts);
  assert(v.decided && v.cut && p.state() == Prober::kOff);
  frames(p, 4, Prober::kProbe - 1, 167000, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0);
  frames(p, 4, 1, 166921, &acts);
  assert(p.state() == Prober::kRelock && p.retries() == 1 && p.tries() == 0 && p.u() == 166921);
  acts.clear();
  relock(p, 4, 173129, 112092, &acts);
  assert(acts[0] == Prober::kUnlockInvalidate && acts[1] == Prober::kLock);
  for (uint32_t i = 2; i < Prober::kConfirm; i++) relock(p, 4, 173129, 112400, &acts);
  v = relock(p, 4, 172729, 112850, &acts);
  assert(v.keep && v.agreed && p.locked());

  // sweep16, fx_bench on c6-fa0324 (train 1230-649's run): 30.8k, lock 50.9k, then 45.9k.
  Prober b;
  frames(b, 3, Prober::kProbe, 30816, &acts);
  frames(b, 3, 1, 254302, &acts);
  v = frames(b, 3, Prober::kCutFrames, 50943, &acts);
  assert(v.cut);
  frames(b, 3, Prober::kProbe, 45916, &acts);
  assert(b.state() == Prober::kRelock);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(b, 3, 60000, 21055, &acts);
  assert(v.keep && b.l() == 21055);

  // Not again in this generation, and the later retry is still there after a second cut.
  Prober q;
  frames(q, 4, Prober::kProbe, 50000, &acts);
  frames(q, 4, 1, 170000, &acts);
  frames(q, 4, Prober::kCutFrames, 112000, &acts);
  frames(q, 4, Prober::kProbe, 70000, &acts);
  frames(q, 4, 1, 170000, &acts);
  v = frames(q, 4, Prober::kCutFrames, 112000, &acts);
  assert(v.cut && q.cut() == 2 && q.retries() == 1);
  frames(q, 4, Prober::kProbe, 167000, &acts);
  assert(q.state() == Prober::kOff && q.retries() == 1);
  frames(q, 4, Prober::kRetryFrames, 167000, &acts);
  assert(q.state() == Prober::kProbeU && q.retries() == 2);
}

void a_light_cut_waits_when_its_u_holds_or_a_write_runs() {
  std::vector<A> acts;
  for (int busy = 0; busy < 2; busy++) {
    Prober p;
    frames(p, 4, Prober::kProbe, 50000, &acts);
    frames(p, 4, 1, 170000, &acts);
    auto v = frames(p, 4, Prober::kCutFrames, 112000, &acts);
    assert(v.cut);
    p.set_context(busy != 0, 0);
    acts.clear();
    frames(p, 4, Prober::kProbe, busy ? 167000 : 60000, &acts);
    for (A a : acts) assert(a == Prober::kNone);
    assert(p.state() == Prober::kOff && p.retries() == 0);
  }
  // Light by its stale u, heavy by the real one: not relocked above every task.
  Prober h;
  frames(h, 4, Prober::kProbe, 300000, &acts);
  frames(h, 4, 1, 900000, &acts);
  frames(h, 4, Prober::kCutFrames, 700000, &acts);
  frames(h, 4, Prober::kProbe, 800000, &acts);
  assert(h.state() == Prober::kOff && h.retries() == 0);
}

void a_light_reject_on_a_stale_u_starts_over() {
  // osc_deck_follow on c6-70dba8: u=65k, every lock 93k (not far enough above u for a cut),
  // seven rejected in a row; the settled frame runs 147k unlocked.
  Prober p;
  std::vector<A> acts;
  frames(p, 4, Prober::kProbe, 65468, &acts);
  auto v = relock(p, 4, 158392, 92907, &acts);
  assert(v.decided && v.retry && !v.cut && acts.back() == Prober::kUnlock);
  assert(p.state() == Prober::kOff && !p.locked());
  frames(p, 4, Prober::kProbe, 147000, &acts);
  assert(p.state() == Prober::kRelock && p.u() == 147000 && p.tries() == 0 && p.retries() == 1);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(p, 4, 158000, 92870, &acts);
  assert(v.keep && v.agreed && p.locked() && p.rejected() == 1);

  // u holds: the relocks go on where they were, and u is not measured a third time.
  Prober q;
  frames(q, 4, Prober::kProbe, 65000, &acts);
  relock(q, 4, 158000, 70000, &acts);
  frames(q, 4, Prober::kProbe, 66000, &acts);
  assert(q.state() == Prober::kRelock && q.u() == 65000 && q.tries() == 1 && q.retries() == 0);
  for (uint32_t i = 1; i < Prober::kRejectTries; i++) {
    assert(q.state() == Prober::kRelock);
    v = relock(q, 4, 158000, 70000, &acts);
  }
  assert(!v.keep && !v.retry && q.state() == Prober::kOff && q.rejected() == Prober::kRejectTries);
}

void a_light_cut_is_probed_once_more_later() {
  // A cut whose u holds: kRetryFrames later the probe starts again from a fresh u. A second
  // cut in the same generation is final.
  std::vector<A> acts;
  Prober::Verdict v;
  Prober p;
  frames(p, 4, Prober::kProbe, 50372, &acts);
  frames(p, 4, 1, 172551, &acts);
  frames(p, 4, Prober::kCutFrames, 112643, &acts);
  // kRetryFrames, the last of them the first of the quiet stretch, then the rest of it.
  frames(p, 4, Prober::kRetryFrames + Prober::kQuietFrames - 2, 50400, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0);
  frames(p, 4, 1, 50400, &acts);
  assert(p.state() == Prober::kProbeU && p.retries() == 1 && p.tries() == 0);

  Prober q;  // cut twice: off for the rest of the generation
  frames(q, 4, Prober::kProbe, 50000, &acts);
  frames(q, 4, 1, 170000, &acts);
  frames(q, 4, Prober::kCutFrames, 112000, &acts);
  frames(q, 4, Prober::kRetryFrames + Prober::kQuietFrames - 1, 50000, &acts);
  frames(q, 4, Prober::kProbe, 50000, &acts);
  frames(q, 4, 1, 170000, &acts);
  v = frames(q, 4, Prober::kCutFrames, 112000, &acts);
  assert(v.cut && q.cut() == 2 && q.retries() == 1);
  frames(q, 4, 10 * Prober::kRetryFrames, 50000, &acts);
  assert(q.state() == Prober::kOff && q.retries() == 1);
  assert(q.begin(5) == Prober::kNone && q.state() == Prober::kProbeU && "a new one probes");
}

// grp_helper, fx_bench_groups train 1226-474 on c6-ca3a70 (gen 4): u=572k, a good first lock
// (554k, not yet confirmed), then a relock disturbed by littlefs writes and slow loop passes
// held the wrong lines (981k) and was cut. A heavy effect used to stay unlocked from there
// (590.8k for the whole measurement); it now probes once more after a quiet stretch.
constexpr uint32_t kGrpU = 572222, kGrpL = 554054, kGrpBad = 981070;
constexpr uint32_t kBudget30 = 160000000 / 30;  // one 30 fps frame at 160 MHz

void cut_grp_helper(Prober &p, std::vector<A> *acts) {
  frames(p, 4, Prober::kProbe, kGrpU, acts);
  auto v = relock(p, 4, 612296, kGrpL, acts);
  assert(v.decided && v.retry && !v.cut);
  frames(p, 4, 1, 662232, acts);  // the disturbed relock frame
  v = frames(p, 4, Prober::kCutFrames, kGrpBad, acts);
  assert(v.decided && v.cut && p.state() == Prober::kOff && p.cut() == 1);
}

void a_heavy_cut_is_probed_once_more_after_a_quiet_stretch() {
  Prober p;
  std::vector<A> acts;
  p.set_context(false, kBudget30);
  assert(!p.boost_relock());
  cut_grp_helper(p, &acts);
  // Flash writes and disturbed frames hold the retry back: busy frames and frames that don't
  // agree within 1/kSteady never complete a quiet stretch.
  frames(p, 4, Prober::kRetryFrames - 1, 590766, &acts);
  p.set_context(true, kBudget30);
  frames(p, 4, 20, 590766, &acts);
  p.set_context(false, kBudget30);
  for (int i = 0; i < 20; i++) frames(p, 4, 1, i % 2 ? 700000 : 590766, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0 && "not while writing or disturbed");
  acts.clear();
  frames(p, 4, Prober::kQuietFrames, 590766, &acts);
  assert(p.state() == Prober::kProbeU && p.retries() == 1);
  for (A a : acts) assert(a == Prober::kNone && "waiting and probing touch no lock");
  frames(p, 4, Prober::kProbe, kGrpU, &acts);
  assert(p.state() == Prober::kRelock && !p.boost_relock() && "heavy: relocks unboosted");
  relock(p, 4, 612296, kGrpL, &acts);
  auto v = relock(p, 4, 640396, 555902, &acts);
  assert(v.keep && v.agreed && p.locked() && p.l() == 555902);
}

void a_heavy_cut_waits_for_quiet_only_so_long() {
  Prober p;
  std::vector<A> acts;
  p.set_context(false, kBudget30);
  cut_grp_helper(p, &acts);
  p.set_context(true, kBudget30);  // then the writer never goes idle
  auto v = frames(p, 4, Prober::kRetryFrames + Prober::kQuietMaxFrames - 2, kGrpU, &acts);
  assert(!v.unquiet && p.unquiet() == 0);
  v = frames(p, 4, 1, kGrpU, &acts);
  assert(v.unquiet && "the give-up is logged");
  assert(p.state() == Prober::kOff && p.retries() == 0 && p.unquiet() == 1);
  assert(p.last_quiet().busy && p.last_quiet().frames == 0 && "why: a write ran");
  p.set_context(false, kBudget30);
  frames(p, 4, 10 * Prober::kRetryFrames, kGrpU, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0 && "given up for this generation");
}

void a_heavy_cut_retries_only_when_its_worst_lock_fits_a_frame() {
  // signf2M, train 1226-448: u=2.33M, every relock 5.8M. At 30 fps (5.33M cycles a frame) two
  // such frames would start late: no retry. Nor without a known frame budget.
  Prober p;
  std::vector<A> acts;
  p.set_context(false, kBudget30);
  frames(p, 35, Prober::kProbe, 2325209, &acts);
  relock(p, 35, 2373678, 2315338, &acts);
  frames(p, 35, 1, 2542786, &acts);
  auto v = frames(p, 35, Prober::kCutFrames, 5807072, &acts);
  assert(v.cut);
  frames(p, 35, 10 * Prober::kRetryFrames, 2325209, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0 && p.unquiet() == 0);

  Prober q;
  q.set_context(false, 0);
  cut_grp_helper(q, &acts);
  frames(q, 4, 10 * Prober::kRetryFrames, kGrpU, &acts);
  assert(q.state() == Prober::kOff && q.retries() == 0 && "no budget, no heavy retry");

  // The retry's fresh u decides again: grown past the budget, it probes but never relocks.
  Prober r;
  r.set_context(false, kBudget30);
  cut_grp_helper(r, &acts);
  frames(r, 4, Prober::kRetryFrames + Prober::kQuietFrames - 1, kGrpU, &acts);
  assert(r.state() == Prober::kProbeU && r.retries() == 1);
  acts.clear();
  frames(r, 4, Prober::kProbe, 2400000, &acts);
  assert(r.state() == Prober::kOff && !r.locked());
  for (A a : acts) assert(a == Prober::kNone);
}

void one_slow_locked_frame_does_not_cut_a_lock() {
  // A light effect (38k) with one Wi-Fi burst in its first locked frame: the lock is judged
  // on its kProbe frames as before.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 38000, &acts);
  frames(p, 1, 1, 60000, &acts);  // relock frame
  Prober::Verdict v = frames(p, 1, 1, 90000, &acts);
  assert(!v.decided);
  v = frames(p, 1, Prober::kProbe - 1, 21000, &acts);
  assert(v.decided && !v.cut && v.retry && p.l() == 21000 && p.cut() == 0);
}

// A generation whose kept lock is `l`; all its relocks agreed.
void keep_light(Prober &p, uint32_t gen, uint32_t l, std::vector<A> *acts) {
  frames(p, gen, Prober::kProbe, 188000, acts);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) relock(p, gen, 204000, l, acts);
  assert(p.state() == Prober::kKeep && p.locked() && p.l() == l);
}

void a_bad_kept_lock_is_repaired_later() {
  // kConfirm bad relocks in a row agree: nothing tells them apart, the lock is kept. The
  // recheck finds a faster one.
  Prober p;
  std::vector<A> acts;
  keep_light(p, 1, 153000, &acts);
  acts.clear();
  frames(p, 1, Prober::kRecheckFrames + Prober::kQuietFrames - 2, 153000, &acts);
  for (A a : acts) assert(a == Prober::kNone && "the lock stays until the recheck");
  assert(p.state() == Prober::kKeep);
  frames(p, 1, 1, 153000, &acts);
  assert(p.state() == Prober::kRelock && p.locked() && p.boost_relock());
  acts.clear();
  auto v = relock(p, 1, 204000, 140200, &acts);
  assert(acts[0] == Prober::kUnlockInvalidate && acts[1] == Prober::kLock);
  assert(v.decided && v.recheck && v.keep && v.repaired && !v.retry);
  assert(p.state() == Prober::kKeep && p.locked() && p.l() == 140200);
  assert(p.rechecks() == 1 && p.repaired() == 1 && p.kept() == 1);
}

void a_good_kept_lock_is_rechecked_kRechecks_times() {
  Prober p;
  std::vector<A> acts;
  keep_light(p, 1, 140200, &acts);
  int relocks = 0, longest = 0, run = 0;
  Prober::Verdict v;
  for (int i = 0; i < 50000; i++) {
    const bool cold = p.begin(1) == Prober::kUnlockInvalidate;
    p.end(cold ? 204000 : 140300, &v);
    relocks += cold;
    run = cold ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  assert(relocks == (int)Prober::kRechecks && longest == 1 && "single cold frames, bounded");
  assert(p.rechecks() == Prober::kRechecks && p.repaired() == 0 && p.locked());
}

void a_bad_recheck_runs_again_and_never_during_a_write() {
  Prober p;
  std::vector<A> acts;
  keep_light(p, 1, 140200, &acts);
  p.set_context(true, 0);
  frames(p, 1, Prober::kRecheckFrames + 1000, 140200, &acts);
  assert(p.state() == Prober::kKeep && "no relock frame while the flash is written");
  p.set_context(false, 0);
  frames(p, 1, Prober::kQuietFrames, 140200, &acts);
  assert(p.state() == Prober::kRelock);
  auto v = relock(p, 1, 204000, 153000, &acts);  // disturbed
  assert(v.recheck && !v.keep && v.retry && p.state() == Prober::kKeep && p.locked());
  frames(p, 1, Prober::kQuietFrames, 153000, &acts);
  v = relock(p, 1, 204000, 140900, &acts);  // compared with the kept lock, not the disturbed one
  assert(v.recheck && v.keep && !v.repaired && p.l() == 140900 && p.rechecks() == 1);

  // Never as good again: after kRecheckTries the generation is probed afresh, and that ends too.
  Prober q;
  keep_light(q, 1, 140200, &acts);
  frames(q, 1, Prober::kRecheckFrames + Prober::kQuietFrames - 1, 140200, &acts);
  for (uint32_t t = 0; t < Prober::kRecheckTries; t++) {
    assert(q.state() == Prober::kRelock);
    v = relock(q, 1, 204000, 153000, &acts);
    if (t + 1 < Prober::kRecheckTries) frames(q, 1, Prober::kQuietFrames, 153000, &acts);
  }
  assert(q.state() == Prober::kProbeU && !q.locked() && v.recheck && v.retry);

  // A recheck that locked the wrong lines is dropped after kCutFrames.
  Prober w;
  keep_light(w, 1, 100000, &acts);
  frames(w, 1, Prober::kRecheckFrames + Prober::kQuietFrames - 1, 100000, &acts);
  frames(w, 1, 1, 204000, &acts);
  v = frames(w, 1, Prober::kCutFrames, 180000, &acts);
  assert(v.recheck && acts.back() == Prober::kUnlock && w.state() == Prober::kProbeU);
}

void a_heavy_effect_keeps_the_two_relock_rule() {
  Prober p;
  std::vector<A> acts;
  p.set_context(false, 160000000 / 30);
  frames(p, 1, Prober::kProbe, 600000, &acts);
  relock(p, 1, 640000, 560000, &acts);
  auto v = relock(p, 1, 640000, 561000, &acts);
  assert(v.keep && v.agreed && p.tries() == 2);
  acts.clear();
  frames(p, 1, 20000, 561000, &acts);
  for (A a : acts) assert(a == Prober::kNone && "no recheck: its relock frame is not boosted");
}

void bad_relocks_are_rarely_kept() {
  // relock_force on trains 1230-654 and 655: 27 % of the relocks bad, near 146.5k or 152k instead of
  // 140k, each independent of the one before. Bad locks kept after the load, and after the first recheck.
  uint32_t x = 12345, bad = 0, still = 0;
  auto rnd = [&] { return x = x * 1664525u + 1013904223u, x >> 16; };
  const uint32_t n = 20000;
  Prober p;
  for (uint32_t g = 1; g <= n; g++) {
    uint32_t l = 0, first = 0;
    Prober::Verdict v;
    for (uint32_t i = 0; i < 800; i++) {
      const bool cold = p.begin(g) == Prober::kUnlockInvalidate;
      if (cold) l = rnd() % 100 < 27 ? (rnd() % 2 ? 145900 + rnd() % 1500 : 151300 + rnd() % 1500) : 139500 + rnd() % 1200;
      p.end(cold ? 204000 : p.locked() ? l : 188000, &v);
      if (v.keep && !first) first = l;
    }
    bad += first > 144000, still += l > 144000;
  }
  std::printf("27%% bad relocks: %u kept, %u after the recheck, of %u\n", bad, still, n);
  assert(bad <= n / 1000 && still <= n / 1000);
}

void a_new_generation_unlocks_and_probes_again() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe + Prober::kConfirm * (1 + Prober::kProbe), 20000, &acts);
  assert(p.state() == Prober::kKeep && p.locked());
  assert(p.begin(2) == Prober::kUnlock && !p.locked() && p.state() == Prober::kProbeU);
  Prober::Verdict v;
  assert(p.end(30000, &v) == Prober::kNone && p.u() == 30000);
}

void a_kept_lock_that_turns_slow_is_reprobed() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe + Prober::kConfirm * (1 + Prober::kProbe), 20000, &acts);
  assert(p.state() == Prober::kKeep);
  acts.clear();
  frames(p, 1, Prober::kProbe - 1, 31000, &acts);  // > 1.5 x 20000, one short of the limit
  frames(p, 1, 1, 29000, &acts);                   // under: the count restarts
  frames(p, 1, Prober::kProbe - 1, 31000, &acts);
  assert(p.state() == Prober::kKeep && p.locked());
  Prober::Verdict v;
  p.begin(1);
  assert(p.end(31000, &v) == Prober::kUnlock);
  assert(p.state() == Prober::kProbeU && !p.locked() && p.reprobed() == 1);
}

// #2550, train 0102-747 `empty` on c6-11f914: u=154.6k; the load's fx.pb and its mesh record
// were written during the first relock and its locked frames (235k), which cut the lock; the
// retry then never came, and the effect ran unlocked 15 % slower until the next load.
void a_lock_is_not_judged_while_the_flash_is_written() {
  Prober p;
  std::vector<A> acts;
  frames(p, 2, Prober::kProbe, 154648, &acts);
  p.set_context(true, 0);  // the load's pair write
  acts.clear();
  frames(p, 2, 1, 161964, &acts);
  auto v = frames(p, 2, Prober::kCutFrames, 234965, &acts);
  assert(!v.decided && p.cut() == 0 && p.tries() == 0 && !p.locked() && "no relock, no verdict");
  for (A a : acts) assert(a != Prober::kUnlockInvalidate && a != Prober::kLock);
  assert(p.state() == Prober::kRelock);
  p.set_context(false, 0);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(p, 2, 161964, 134008, &acts);
  assert(v.keep && v.agreed && p.locked() && p.cut() == 0 && p.tries() == Prober::kConfirm);

  // A write that starts after the relock: that probe is void and relocks after it.
  Prober q;
  frames(q, 2, Prober::kProbe, 154648, &acts);
  frames(q, 2, 1, 161964, &acts);
  assert(q.locked() && q.tries() == 1);
  q.set_context(true, 0);
  acts.clear();
  v = frames(q, 2, 1, 234965, &acts);
  assert(!v.decided && !q.locked() && q.tries() == 0 && acts.back() == Prober::kUnlock);
  frames(q, 2, 20, 234965, &acts);
  assert(q.state() == Prober::kRelock && q.cut() == 0 && q.rejected() == 0);
  q.set_context(false, 0);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(q, 2, 161964, 134008, &acts);
  assert(v.keep && q.locked() && q.cut() == 0);
}

// The same effect's retry with frames that never agree within 1/kSteady (one Wi-Fi burst is
// more than 1/8 of a ~1 ms frame): a light retry waits kQuietLightFrames for quiet at most.
void a_light_retry_does_not_wait_for_quiet_forever() {
  Prober p;
  std::vector<A> acts;
  frames(p, 2, Prober::kProbe, 154648, &acts);
  frames(p, 2, 1, 161964, &acts);
  auto v = frames(p, 2, Prober::kCutFrames, 234965, &acts);  // cut with no write running
  assert(v.cut && p.state() == Prober::kOff);
  const uint32_t most = Prober::kRetryFrames + Prober::kQuietLightFrames + 1;
  for (uint32_t i = 0; i < most && p.retries() == 0; i++) frames(p, 2, 1, i % 2 ? 180000 : 155000, &acts);
  assert(p.retries() == 1 && p.state() == Prober::kProbeU && p.unquiet() == 0);
  // Not while the flash is written, though, however long it waited.
  Prober q;
  frames(q, 2, Prober::kProbe, 154648, &acts);
  frames(q, 2, 1, 161964, &acts);
  frames(q, 2, Prober::kCutFrames, 234965, &acts);
  q.set_context(true, 0);
  frames(q, 2, Prober::kRetryFrames + 2 * Prober::kQuietLightFrames, 155000, &acts);
  assert(q.retries() == 0 && q.state() == Prober::kOff);
  q.set_context(false, 0);
  frames(q, 2, 1, 155000, &acts);
  assert(q.retries() == 1 && q.state() == Prober::kProbeU);
}

// led_latch_gate, 0102-747 on c6-fa0324 (gen 4): cut, retried and kept; the lock turned slow
// and was reprobed, and that probe was cut again. The retry was spent, so the effect ran
// unlocked 41 s, until the next load. A reprobe is a new start: it gets a retry of its own.
void a_reprobed_lock_gets_its_own_retry() {
  Prober p;
  std::vector<A> acts;
  frames(p, 4, Prober::kProbe, 197400, &acts);
  frames(p, 4, 1, 198156, &acts);
  auto v = frames(p, 4, Prober::kCutFrames, 319806, &acts);
  assert(v.cut);
  frames(p, 4, Prober::kRetryFrames + Prober::kQuietFrames - 1, 210134, &acts);
  assert(p.retries() == 1 && p.state() == Prober::kProbeU);
  frames(p, 4, Prober::kProbe, 210134, &acts);
  for (uint32_t i = 0; i < Prober::kConfirm; i++) v = relock(p, 4, 198000, 158200, &acts);
  assert(v.keep && p.locked());
  frames(p, 4, Prober::kProbe, 287641, &acts);  // the kept lock turned slow: reprobed
  assert(p.state() == Prober::kProbeU && p.reprobed() == 1);
  frames(p, 4, Prober::kProbe, 210108, &acts);
  frames(p, 4, 1, 197558, &acts);
  v = frames(p, 4, Prober::kCutFrames, 319392, &acts);
  assert(v.cut && p.cut() == 2);
  frames(p, 4, Prober::kRetryFrames + Prober::kQuietFrames - 1, 210108, &acts);
  assert(p.retries() == 2 && p.state() == Prober::kProbeU && "the reprobe's cut is retried too");
}

void the_first_frame_starts_a_probe() {
  Prober p;
  assert(p.begin(0) == Prober::kNone && p.state() == Prober::kProbeU && "gen 0 still counts");
}

}  // namespace

int main() {
  lock_items_matches_the_rom_sequence();
  unlock_sets_the_unlock_bit();
  lock_range_is_line_aligned_and_chunked();
  lock_range_rejects_unmapped_addresses_like_the_rom();
  a_faster_lock_is_kept_once_kConfirm_relocks_agree();
  a_disturbed_first_lock_is_never_kept();
  a_disturbed_later_lock_is_dropped_for_the_agreeing_one();
  locks_that_never_agree_keep_the_last_fast_one();
  two_agreeing_locks_after_a_light_best_are_kept();
  a_lock_agreeing_with_an_earlier_relock_is_kept();
  a_slower_lock_is_retried_then_dropped();
  a_lock_that_fills_the_cache_is_cut_and_not_retried();
  one_slow_locked_frame_does_not_cut_a_lock();
  a_light_cut_on_a_stale_u_relocks_at_once();
  a_light_cut_waits_when_its_u_holds_or_a_write_runs();
  a_light_reject_on_a_stale_u_starts_over();
  a_light_cut_is_probed_once_more_later();
  a_heavy_cut_is_probed_once_more_after_a_quiet_stretch();
  a_heavy_cut_waits_for_quiet_only_so_long();
  a_heavy_cut_retries_only_when_its_worst_lock_fits_a_frame();
  two_bad_locks_do_not_confirm_each_other();
  four_bad_relocks_in_a_row_are_not_kept();
  bad_relocks_in_a_row_do_not_outvote_a_real_best();
  a_lone_light_best_does_not_end_the_protection();
  a_bad_kept_lock_is_repaired_later();
  a_good_kept_lock_is_rechecked_kRechecks_times();
  a_bad_recheck_runs_again_and_never_during_a_write();
  a_heavy_effect_keeps_the_two_relock_rule();
  bad_relocks_are_rarely_kept();
  a_new_generation_unlocks_and_probes_again();
  a_kept_lock_that_turns_slow_is_reprobed();
  a_lock_is_not_judged_while_the_flash_is_written();
  a_light_retry_does_not_wait_for_quiet_forever();
  a_reprobed_lock_gets_its_own_retry();
  the_first_frame_starts_a_probe();
  std::printf("cache_lock_test: ok\n");
  return 0;
}
