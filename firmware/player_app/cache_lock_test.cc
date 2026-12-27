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

void a_faster_lock_is_kept_once_a_second_relock_agrees() {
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
  v = relock(p, 1, 60000, 21200, &acts);  // within best / kAgree
  assert(acts[0] == Prober::kUnlockInvalidate && "the next relock invalidates again");
  assert(v.decided && v.keep && v.agreed && p.state() == Prober::kKeep && p.locked());
  assert(p.u() == 38000 && p.l() == 21200 && p.kept() == 1 && p.tries() == 2);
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
  v = relock(p, 1, 205000, 143400, &acts);
  assert(v.keep && v.agreed && p.l() == 143400 && p.tries() == 3);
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
  assert(v.keep && v.agreed && p.tries() == 3);
}

void locks_that_never_agree_keep_the_last_fast_one() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 200000, &acts);
  const uint32_t ls[] = {170000, 150000, 180000, 160000};
  Prober::Verdict v;
  for (uint32_t t = 0; t < Prober::kTries; t++) {
    v = relock(p, 1, 230000, ls[t], &acts);
    assert(v.decided && (t + 1 < Prober::kTries ? v.retry && !v.keep : v.keep));
  }
  assert(!v.agreed && p.state() == Prober::kKeep && p.locked() && p.tries() == Prober::kTries);
  assert(p.redone() == Prober::kTries - 1 && "bounded: kTries relock frames per generation");
}

void two_agreeing_locks_after_a_light_best_are_kept() {
  // relock_force gen 87: the first relock's probe window held lighter frames (u=173k against
  // ~195k), so its l set a best no real lock matches. The next two agree with each other:
  // that lock is kept, not the last try's disturbed one.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 173087, &acts);
  auto v = relock(p, 1, 205384, 139869, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 205894, 145720, &acts);  // 4.2 % above best: no
  assert(!v.keep && v.retry && p.best() == 139869);
  v = relock(p, 1, 205396, 145679, &acts);  // agrees with the relock before it
  assert(v.keep && v.agreed && p.l() == 145679 && p.tries() == 3);
}

void a_lock_agreeing_with_an_earlier_relock_is_kept() {
  // relock_force gen 39, train 1226-435: 146.6k, then a light 140.1k (the best), then 144.3k,
  // which agrees with the first relock but neither with the best nor with the one before it.
  // It is kept at try 3, not relocked for the last try's disturbed 152.2k.
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe, 166154, &acts);
  auto v = relock(p, 1, 237943, 146607, &acts);
  assert(!v.keep && v.retry);
  v = relock(p, 1, 204867, 140071, &acts);  // 4.5 % below: no
  assert(!v.keep && v.retry && p.best() == 140071);
  v = relock(p, 1, 204923, 144322, &acts);  // 3.0 % above best and the last; 1.6 % below the first
  assert(v.keep && v.agreed && p.l() == 144322 && p.tries() == 3);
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

void a_light_cut_is_probed_once_more_later() {
  // Kiosk look, train 1226-438 gen 4: u=50k from frames before its input arrived, then every
  // lock 112k. Cut; kRetryFrames later the probe starts again from the real u (167k) and
  // keeps the 112k lock. A second cut in the same generation is final.
  Prober p;
  std::vector<A> acts;
  frames(p, 4, Prober::kProbe, 50372, &acts);
  frames(p, 4, 1, 172551, &acts);
  auto v = frames(p, 4, Prober::kCutFrames, 112643, &acts);
  assert(v.decided && v.cut && p.state() == Prober::kOff);
  // kRetryFrames, the last of them the first of the quiet stretch, then the rest of it.
  frames(p, 4, Prober::kRetryFrames + Prober::kQuietFrames - 2, 167000, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0);
  frames(p, 4, 1, 167000, &acts);
  assert(p.state() == Prober::kProbeU && p.retries() == 1 && p.tries() == 0);
  frames(p, 4, Prober::kProbe, 166921, &acts);
  relock(p, 4, 173129, 112092, &acts);
  v = relock(p, 4, 172729, 112850, &acts);
  assert(v.keep && v.agreed && p.locked());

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
  p.set_context(true, kBudget30);  // the writer never goes idle
  cut_grp_helper(p, &acts);
  frames(p, 4, Prober::kRetryFrames + Prober::kQuietMaxFrames, kGrpU, &acts);
  assert(p.state() == Prober::kOff && p.retries() == 0 && p.unquiet() == 1);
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

void a_new_generation_unlocks_and_probes_again() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe + 2 * (1 + Prober::kProbe), 20000, &acts);
  assert(p.state() == Prober::kKeep && p.locked());
  assert(p.begin(2) == Prober::kUnlock && !p.locked() && p.state() == Prober::kProbeU);
  Prober::Verdict v;
  assert(p.end(30000, &v) == Prober::kNone && p.u() == 30000);
}

void a_kept_lock_that_turns_slow_is_reprobed() {
  Prober p;
  std::vector<A> acts;
  frames(p, 1, Prober::kProbe + 2 * (1 + Prober::kProbe), 20000, &acts);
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
  a_faster_lock_is_kept_once_a_second_relock_agrees();
  a_disturbed_first_lock_is_never_kept();
  a_disturbed_later_lock_is_dropped_for_the_agreeing_one();
  locks_that_never_agree_keep_the_last_fast_one();
  two_agreeing_locks_after_a_light_best_are_kept();
  a_lock_agreeing_with_an_earlier_relock_is_kept();
  a_slower_lock_is_retried_then_dropped();
  a_lock_that_fills_the_cache_is_cut_and_not_retried();
  one_slow_locked_frame_does_not_cut_a_lock();
  a_light_cut_is_probed_once_more_later();
  a_heavy_cut_is_probed_once_more_after_a_quiet_stretch();
  a_heavy_cut_waits_for_quiet_only_so_long();
  a_heavy_cut_retries_only_when_its_worst_lock_fits_a_frame();
  a_new_generation_unlocks_and_probes_again();
  a_kept_lock_that_turns_slow_is_reprobed();
  the_first_frame_starts_a_probe();
  std::printf("cache_lock_test: ok\n");
  return 0;
}
