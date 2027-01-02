// ESP32-C6 L1 flash-cache line locking for the render task (docs/design/flash-auto-suspend.md,
// "Cache lock"). Header-only and register-access agnostic, so the register sequence and the
// lock/probe policy are host-tested (cache_lock_test.cc); main.cpp drives it with MMIO.
//
// The register sequence is our copy of the C6 ROM's Cache_Lock_Addr / Cache_Unlock_Addr
// (rev0 ROM, 0x40027af0 / 0x40027b36), which ESP-IDF does not use on the C6. Disassembled:
//   Cache_Lock_Addr(addr, size): rejects the range (returns 1) unless both addr and
//     addr+size-1 are cache-mapped flash (Cache_Address_Through_Cache: >= 0x42000000 and
//     below 0x42000000 + (16 MB >> MMU page mode)), then Cache_Op_Addr(addr, size,
//     line=32, max_sync_num=0x8000, Cache_Lock_ICache_Items).
//   Cache_Op_Addr: aligns the start down to a line, rounds the end up to one, and calls the
//     op once per piece, pieces split at 32 * 0x8000 = 1 MB boundaries. The op's size field
//     is 16 bits, so a piece over 64 KB is silently truncated: callers keep ranges small
//     (kChunk below) and never rely on that split.
//   Cache_Lock_ICache_Items(addr, size) / Cache_Unlock_ICache_Items (EXTMEM, 0x600C8000):
//     L1_CACHE_LOCK_ADDR (0x90)  = addr
//     L1_CACHE_LOCK_MAP  (0x8C)  = 0x3f            (every cache level; bit 4 is the L1)
//     L1_CACHE_LOCK_SIZE (0x94)  = size, low 16 bits (bytes; the upper half kept)
//     L1_CACHE_LOCK_CTRL (0x88) |= LOCK_ENA (bit 0) or UNLOCK_ENA (bit 1)
//     spin until L1_CACHE_LOCK_CTRL.LOCK_DONE (bit 2) reads 1.
// The hardware marks the tag entries of the lines in the range that are resident; nothing
// is fetched and absent lines stay unlocked.
#pragma once

#include <cstdint>

namespace lm_cache_lock {

// EXTMEM (soc/extmem_reg.h) offsets and bits.
constexpr uint32_t kExtmemBase = 0x600C8000u;
constexpr uint32_t kLockCtrl = 0x88u;
constexpr uint32_t kLockMap = 0x8Cu;
constexpr uint32_t kLockAddr = 0x90u;
constexpr uint32_t kLockSize = 0x94u;
constexpr uint32_t kLockEna = 1u << 0;
constexpr uint32_t kUnlockEna = 1u << 1;
constexpr uint32_t kLockDone = 1u << 2;
constexpr uint32_t kLockMapAll = 0x3Fu;

constexpr uint32_t kLine = 32;          // L1 cache line (Cache_Get_ICache_Line_Size)
constexpr uint32_t kChunk = 0x8000u;    // bytes per lock op: well inside the 16-bit size field
constexpr uint32_t kCacheBase = 0x42000000u;
constexpr uint32_t kCacheSpan = 0x1000000u;  // 16 MB at the 64 KB MMU page mode

// One lock or unlock op over [addr, addr+size), size <= 0xFFFF. Regs provides
// uint32_t read(uint32_t off) and void write(uint32_t off, uint32_t v), off from kExtmemBase.
template <class Regs>
void lock_items(Regs &r, uint32_t addr, uint32_t size, bool unlock) {
  r.write(kLockAddr, addr);
  r.write(kLockMap, kLockMapAll);
  r.write(kLockSize, (r.read(kLockSize) & 0xFFFF0000u) | (size & 0xFFFFu));
  r.write(kLockCtrl, r.read(kLockCtrl) | (unlock ? kUnlockEna : kLockEna));
  while ((r.read(kLockCtrl) & kLockDone) == 0) {
  }
}

// Lock (or unlock) every resident line of [start, end): line-aligned like Cache_Op_Addr, in
// kChunk pieces. Returns 1 (and touches nothing) if the range is not cache-mapped flash,
// like Cache_Lock_Addr; 0 otherwise.
template <class Regs>
int lock_range(Regs &r, uint32_t start, uint32_t end, bool unlock) {
  if (end <= start) return 0;
  if (start < kCacheBase || end - 1 >= kCacheBase + kCacheSpan) return 1;
  uint32_t a = start & ~(kLine - 1);
  const uint32_t e = (end + kLine - 1) & ~(kLine - 1);
  while (a < e) {
    const uint32_t n = e - a < kChunk ? e - a : kChunk;
    lock_items(r, a, n, unlock);
    a += n;
  }
  return 0;
}

// The lock policy, per render generation (an effect load, clear, JIT toggle...). The lock is
// earned, not assumed: kProbe frames unlocked (min cycles u), one relock frame, kProbe frames
// locked (min l). main.cpp runs the relock frame above every task: a preempted relock frame
// locks the other task's lines too (the loop task round-robins with render while a client is
// connected) and the worse lock it leaves still passes `l <= u`, then drops frames in littlefs
// writes. Interrupts still run during the relock frame, so one relock can still be disturbed.
// Hence a lock is kept only when it is faster than unlocked (l <= u) AND a second relock in
// the same generation agrees with it: |l - e| <= best / kAgree (2.5%) for some earlier relock's
// l = e of this generation, where best is the lowest l probed so far. Any earlier relock, not
// just the best: a best can come from lighter frames, not a better lock, and the two relocks
// that agree need not be next to each other (relock_force, gen 87: l=139.9k beside u=173k,
// the next two agreed at 145.7k; gen 39 of train 1226-435: 146.6k, a light 140.1k, then
// 144.3k, which agrees with the first. Checked only against the best and the relock before
// it, that one was relocked and the last-try fallback kept a disturbed 152.2k). One relock frame's lock is the frame's own working set, a
// fixed size for a given program and image, so two undisturbed relocks agree within ~2%;
// a disturbed one holds fewer of the frame's lines and probes several % slower. This needs no
// earlier "good" value, so the first relock of a generation is checked like every other. A
// lock that is slower than unlocked, or that does not agree, is dropped and relocked after
// the kProbe locked frames, up to kTries relock frames per generation (each ~1.3-1.5 ms at the
// top priority, at least kProbe frames apart). If the last try is faster than unlocked but
// never agreed, it is kept anyway (the old policy); slower, the generation runs unlocked. A
// kept lock is re-probed if kProbe frames in a row run at more than 3/2 of l.
//
// A lock under which the first kCutFrames locked frames all run at more than 3/2 of u holds
// the wrong lines: the relock frame left too few of the frame's own lines resident (the rest
// of its working set can't be cached past the locked ways) and the frame runs 1.6-2.5x
// slower. It is dropped at once and the generation runs unlocked: such a lock comes back on
// every relock of that generation (fx_bench trains 1226-432..448: 49 of 68 generations that
// hit one hit it again on the next try, and all 19 light effects that hit one rejected after
// four), and each try used to cost 8 frames at that speed; since kCutFrames it costs 2.
//
// A cut gets one more probe kRetryFrames later, from a fresh u: its cut can be a u measured on
// lighter frames than the effect settles to (an OSC deck or a kiosk look whose input arrives
// after the load: u=50k, every lock 112k, and the next generation of the same look probed
// u=167k and kept that 112k lock), or a relock frame that something disturbed. Heavy effects
// (u > kBoostMaxCycles) get it too: their relock frame is not boosted, so other work can share
// it, and the lock is worth far more than it looked. fx_bench_groups, train 1226-474 on
// c6-ca3a70: grp_helper's first lock probed 554k against 572k unlocked, its second relock ran
// right after 400 ms of littlefs writes and slow loop passes, held the wrong lines (981k) and
// was cut; with no retry the effect then ran 590.8k for the rest of the generation, 6 % slower
// than the 555.8k it ran locked on the next board. The group effects gain 4-8 % from a kept
// lock (helper_base 571k locked vs 621k unlocked, base 404k vs 433k), not the ~0.3 % assumed
// before for heavy effects.
//
// Most cuts of a light effect are of the first kind (#2485: 557 of 607 whose retry was logged,
// 12-27 to 12-30, had a fresh u more than 1.2x the first), and the lamp ran unlocked for the
// ~2 s to the retry, up to twice as slow. A lock less far above a stale u was rejected try after
// try instead, and after the last the generation stayed unlocked. So the kProbe frames right
// after a light effect's first lock slower than u measure u again: when it is more than
// 1/kStaleU above the old one, the old one was measured on lighter frames, the verdict says
// nothing about the lock, and the relocks start over at once on the new u. Otherwise the
// generation goes on as it would have: the next relock, or after a cut the retry below. Once
// per generation.
//
// The retry must not cost a visible frame, and must not relock into the same disturbance:
//  - it waits for a quiet stretch first: kQuietFrames frames in a row that agree within
//    1/kSteady (no preemption, no flash stall in them) with no flash write in progress
//    (set_context busy: the littlefs writer task), at most kQuietMaxFrames frames; a lamp
//    that never gets quiet keeps running unlocked;
//  - a heavy effect retries only when even the worst lock (2.5x u, above) and the cold relock
//    frame fit in one frame period (set_context budget): a bad retry then costs two slower
//    frames that still start on time, never a late frame. Without a budget it does not retry.
//
// Light effects (u <= kBoostMaxCycles) need more than one agreement (#2404). Some relocks catch
// a worse set of lines even when nothing disturbs them: with every interrupt off for the whole
// relock frame 5 % of them still did (relock_force's effect: 13 of 255 at ~153k cycles against
// 140k; interrupts on: 15 of 338). The relock frame itself takes as long as ever, so r does not
// show it, and the costs are a few fixed levels, so two bad relocks agree: train 1229-629 kept
// 13 bad locks of 300, with 8 % of its relocks bad. How often it happens depends on the image.
// But one relock says nothing about the next (after a bad one 5 of 104 were bad, after a good
// one 63 of 1718), so the best of several is a good lock: a light effect relocks at least
// kConfirm times and keeps a lock within 1/kAgree of the best once kMatches earlier relocks
// agree with it. The numbers are for an image where 27 % of the relocks are bad (trains 1230-654
// and 655: four relocks, two agreeing, kept a bad lock in 2 of 4 runs of 100 loads). A best from
// lighter frames, which no real lock matches, is outvoted by kOutvote relocks that agree with the
// one kept. A best that two relocks agreed on is a real lock's cost: only a lock at that cost can
// still outvote (train 1231-716: 7 and 8 bad relocks in a row outvoted good ones). At most
// kLightTries relock frames, each a cold frame of ~1.3 ms; if none of the first kRejectTries is
// faster than unlocked, no more.
//
// A light effect's kept lock is rechecked: kRecheckFrames after it was kept, in a quiet stretch
// with no flash write in progress, one more relock frame runs and its lock replaces the old one.
//  - as fast as the lock it replaced: done;
//  - faster by more than 1/kAgree: the kept lock was a bad one, now repaired;
//  - slower by more than that: this relock was a bad one. Its lock stays until the next quiet
//    stretch and the recheck runs again; after kRecheckTries the generation is probed afresh.
// kRechecks per generation, the second kRecheckAgain frames after the first.
//
// No relock frame and no verdict while the flash is written (set_context busy: the littlefs
// writer task). A load writes its effect and the mesh record as a pair (76-460 ms) right when
// the first relock runs, and frames that share the CPU and the flash with those writes run
// slower than any lock: they cut good locks (#2550: all 5 light cuts in 179 fx_bench_netstack
// and fx_bench_jit_netstack logs, 12-29 to 01-02, fell in the load's writes; train 0102-747's
// `empty`: u=154.6k, its first lock 235k while fx.pb and its record were written, cut, then
// unlocked 15 % slower). A relock waits for the write to end; a probe of a lock that a write
// overlaps is void and relocks after it, without counting as a try.
//
// A light effect's retry waits for a quiet stretch at most kQuietLightFrames, then runs
// anyway with no write in progress: 1/kSteady of a light frame is ~100 us, less than one Wi-Fi
// burst, and in 0102-747 the stretch never came in the 2.8 s to the next load. Its relock
// frame runs above every task and its u is the lowest of kProbe frames, so a disturbed frame
// can't mislead it. A kept lock probed afresh (reprobed, or after its rechecks) is a new start:
// its cut gets its retry again (led_latch_gate, 0102-747: a reprobed lock cut once more ran
// unlocked for 41 s).
class Prober {
 public:
  static constexpr uint32_t kProbe = 8;
  static constexpr uint32_t kTries = 4;   // relock frames per probe of a heavy effect, at most
  static constexpr uint32_t kLightTries = 16;  // the same for a light one (u <= kBoostMaxCycles)
  static constexpr uint32_t kRejectTries = 8;  // the same while no lock was faster than unlocked
  static constexpr uint32_t kConfirm = 5;      // relock frames a light effect's kept lock needs
  static constexpr uint32_t kMatches = 3;      // earlier relocks that must agree with it
  static constexpr uint32_t kOutvote = 6;      // the same for a lock slower than the best
  static constexpr uint32_t kAgree = 40;  // two locks agree within 1/kAgree of the best
  // Raise the relock frame above every task only if the unlocked frame is this light (3 ms
  // at 160 MHz: any 30+ fps effect). A heavy effect's relock frame (fx_bench, wifi_cadence:
  // up to ~150 ms) would hold Wi-Fi and BLE off for the whole frame; it relocks unboosted.
  static constexpr uint32_t kBoostMaxCycles = 480000;
  // Locked frames that must all run past 3/2 of u before a lock is cut (one frame can be a
  // Wi-Fi burst on a light effect).
  static constexpr uint32_t kCutFrames = 2;
  // Frames after a cut before its one more probe (~2 s at 30 fps).
  static constexpr uint32_t kRetryFrames = 60;
  // A light effect's u was measured on lighter frames when a fresh one is more than 1/kStaleU above.
  static constexpr uint32_t kStaleU = 4;
  // The retry's quiet stretch: kQuietFrames frames in a row within 1/kSteady of u with no flash
  // write in progress, waited for at most kQuietMaxFrames frames (~10 s at 30 fps).
  static constexpr uint32_t kQuietFrames = 8;
  static constexpr uint32_t kSteady = 8;
  static constexpr uint32_t kQuietMaxFrames = 300;
  // A light effect's retry waits for the quiet stretch this long at most (~1 s at 30 fps).
  static constexpr uint32_t kQuietLightFrames = 30;
  // Rechecks of a light effect's kept lock: frames until the first, from there to the next,
  // how many per generation, and relock frames in each.
  static constexpr uint32_t kRecheckFrames = 240;
  static constexpr uint32_t kRecheckAgain = 2400;
  static constexpr uint32_t kRechecks = 2;
  static constexpr uint32_t kRecheckTries = 4;
  enum State : uint8_t { kProbeU, kRelock, kProbeL, kKeep, kOff };
  enum Action : uint8_t {
    kNone,
    kUnlock,            // drop the lock
    kUnlockInvalidate,  // drop the lock and invalidate the cache (before the relock frame)
    kLock,              // lock what the frame left resident (after the relock frame)
  };
  struct Verdict {
    bool decided = false;  // a probe just ended (log it)
    bool keep = false;
    bool retry = false;
    bool agreed = false;  // kept because two relocks agreed (not the last-try fallback)
    bool cut = false;     // dropped early, the generation runs unlocked (kCutFrames)
    bool recheck = false;   // a recheck's relock was probed: keep = done, retry = a bad relock
    bool repaired = false;  // the recheck found the kept lock to be a bad one
    bool unquiet = false;   // a cut's retry gave up waiting for quiet: see last_quiet()
  };
  // The quiet check when a retry gave up (#2550: so a case explains itself): frames in the
  // last stretch, its lightest and heaviest frame, and whether a flash write was running.
  struct Quiet {
    uint32_t frames = 0, qmin = 0, qmax = 0;
    bool busy = false;
  };

  // What the render loop knows each frame: a flash write is in progress (`busy`), and the
  // cycles one frame period holds at the current rate (`budget`, 0 = unknown).
  void set_context(bool busy, uint32_t budget) { busy_ = busy, budget_ = budget; }

  // Before the frame: what to do given the render generation.
  Action begin(uint32_t gen) {
    Action a = kNone;
    if (gen != gen_ || !started_) {
      started_ = true;
      gen_ = gen;
      a = locked_ ? kUnlock : kNone;
      locked_ = false;
      retried_ = false, in_retry_ = false, retry_wait_ = 0, quiet_ = 0, quiet_waited_ = 0;
      fresh_ = 0, refreshed_ = false, resume_ = false;
      rechecks_left_ = kRechecks;
      start_probe();
    }
    if (state_ == kRelock && !busy_) {
      locked_ = false;
      relocking_ = true;
      return kUnlockInvalidate;
    }
    return a;  // (a relock waits while the flash is written)
  }

  // After the frame, with its cycle count: what to do, and the probe verdict if one ended.
  Action end(uint32_t cycles, Verdict *v) {
    *v = Verdict{};
    switch (state_) {
      case kProbeU:
        if (cycles < u_) u_ = cycles;
        if (++k_ >= kProbe) {
          // A retry's fresh u decides again whether its worst lock still fits a frame period.
          state_ = in_retry_ && !retry_fits() ? kOff : kRelock;
          in_retry_ = false;
        }
        return kNone;
      case kRelock:
        if (!relocking_) return kNone;  // deferred (begin: a flash write)
        relocking_ = false;
        r_ = cycles;
        if (!checking_) tries_++;
        locked_ = true;
        state_ = kProbeL, k_ = 0, l_ = UINT32_MAX;
        return kLock;
      case kProbeL: {
        if (busy_) {
          // A flash write overlaps this lock's frames: they say nothing about it. Relock after
          // the write, and this one is no try.
          if (checking_) {
            check_tries_--;
          } else {
            tries_--;
          }
          locked_ = false;
          state_ = kRelock;
          return kUnlock;
        }
        if (cycles < l_) l_ = cycles;
        ++k_;
        if (checking_) return end_recheck(v);
        const bool cut = k_ >= kCutFrames && l_ > u_ + u_ / 2;
        if (k_ < kProbe && !cut) return kNone;
        v->decided = true;
        v->cut = cut;
        const bool fast = l_ <= u_;
        const uint32_t tol = best_ == UINT32_MAX ? 0 : best_ / kAgree;
        uint32_t near = 0;  // earlier relocks of this generation it agrees with
        uint32_t with_best = 0;  // and how many of them are at the best, itself included
        for (uint32_t i = 0; i + 1 < tries_; i++) {
          near += l_ + tol >= seen_[i] && l_ <= seen_[i] + tol;
          with_best += seen_[i] <= best_ + tol;
        }
        if (with_best >= 2) real_ = best_;  // two relocks agreed on it: a real lock's cost
        const bool light = u_ <= kBoostMaxCycles;
        const bool any_fast = fast || best_ <= u_;
        const uint32_t most = !light ? kTries : any_fast ? kLightTries : kRejectTries;
        const bool at_best = best_ == UINT32_MAX || l_ <= best_ + tol;
        const bool enough = at_best ? near >= kMatches : near >= kOutvote && (!real_ || l_ <= real_ + real_ / kAgree);
        v->agreed = fast && (light ? tries_ >= kConfirm && enough : near >= 1);
        if (l_ < best_) best_ = l_;
        seen_[tries_ - 1] = l_;
        v->keep = v->agreed || (fast && tries_ >= most);
        v->retry = !v->keep && !cut && tries_ < most;
        if (v->keep) {
          kept_++;
          enter_keep(light && rechecks_left_ > 0 ? (rechecks_left_ == kRechecks ? kRecheckFrames : kRecheckAgain) : 0);
          return kNone;
        }
        if (fast) {
          redone_++;  // faster than unlocked but not confirmed: relock again
        } else {
          rejected_++;
        }
        if (cut) {
          cut_++;
          if (!retried_ && retry_fits()) retry_wait_ = kRetryFrames, quiet_ = 0, quiet_waited_ = 0;
        }
        locked_ = false;
        state_ = v->retry ? kRelock : kOff;
        if (light && !fast && !refreshed_) {
          fresh_ = kProbe, fresh_u_ = UINT32_MAX;  // is u still right? Then on with the relocks
          resume_ = v->retry;
          state_ = kOff;
        }
        return kUnlock;
      }
      case kKeep:
        bad_ = cycles > l_ + l_ / 2 ? bad_ + 1 : 0;
        if (bad_ < kProbe) {
          // The recheck waits its time out, then for a quiet stretch.
          if (check_wait_ > 1) {
            check_wait_--;
          } else if (check_wait_ == 1 && quiet_frame(cycles)) {
            if (check_tries_ == 0) ref_ = qmin_;  // what the kept lock runs at now
            check_wait_ = 0, check_tries_++;
            checking_ = true;
            state_ = kRelock;
          }
          return kNone;
        }
        reprobed_++;
        locked_ = false;
        retried_ = false;  // a new start: its cut gets the retry again
        start_probe();
        return kUnlock;
      case kOff:
        if (fresh_ > 0) {
          if (cycles < fresh_u_) fresh_u_ = cycles;
          if (--fresh_ == 0) {
            refreshed_ = true;
            if (!busy_ && fresh_u_ > u_ + u_ / kStaleU && fresh_u_ <= kBoostMaxCycles) {
              retry_wait_ = 0;
              retries_++;
              start_probe();
              u_ = fresh_u_;
              state_ = kRelock;  // u is measured: relock on the next frame
              return kNone;
            }
            if (resume_) {
              state_ = kRelock;
              return kNone;
            }
          }
        }
        if (retry_wait_ > 1) {
          retry_wait_--;
        } else if (retry_wait_ == 1) {
          const bool quiet = quiet_frame(cycles);
          const bool light_due = u_ <= kBoostMaxCycles && !busy_ && quiet_waited_ >= kQuietLightFrames;
          if ((quiet || light_due) && retry_fits()) {
            retry_wait_ = 0;
            retried_ = true, in_retry_ = true;
            retries_++;
            start_probe();
          } else if (++quiet_waited_ >= kQuietMaxFrames) {
            retry_wait_ = 0;  // never quiet: this generation stays unlocked
            retried_ = true;
            unquiet_++;
            last_quiet_ = {quiet_, qmin_, qmax_, busy_};
            if (v) v->unquiet = true;
          }
        }
        return kNone;
    }
    return kNone;
  }

  State state() const { return state_; }
  // After begin(): this frame is a relock frame light enough to run above every task.
  bool boost_relock() const { return state_ == kRelock && u_ <= kBoostMaxCycles; }
  bool locked() const { return locked_; }
  uint32_t gen() const { return gen_; }
  uint32_t u() const { return u_; }
  uint32_t l() const { return l_; }
  uint32_t r() const { return r_; }  // the last relock frame's cycles
  uint32_t tries() const { return tries_; }  // relock frames this generation
  uint32_t best() const { return best_; }    // the lowest l probed this generation
  uint32_t redone() const { return redone_; }  // fast locks relocked for not agreeing
  uint32_t kept() const { return kept_; }
  uint32_t rejected() const { return rejected_; }
  uint32_t reprobed() const { return reprobed_; }
  Quiet last_quiet() const { return last_quiet_; }
  uint32_t cut() const { return cut_; }  // locks dropped early (kCutFrames)
  uint32_t retries() const { return retries_; }  // probed again after a cut
  uint32_t unquiet() const { return unquiet_; }  // retries given up: no quiet stretch came
  uint32_t rechecks() const { return rechecks_; }  // kept locks relocked once more later
  uint32_t repaired() const { return repaired_; }  // of those, bad locks replaced
  uint32_t ref() const { return ref_; }  // the kept lock's cost just before its recheck

 private:
  // A retry may run: a light effect always (its relock frame is boosted, ~1 ms), a heavy one
  // only when its worst lock (5/2 u) fits in one frame period.
  bool retry_fits() const {
    if (u_ <= kBoostMaxCycles) return true;
    return budget_ > 0 && (uint64_t)u_ * 5 / 2 <= budget_;
  }

  // One more frame outside a relock. True once kQuietFrames in a row agree within 1/kSteady of
  // the stretch's lightest with no flash write in progress. (The stretch's lightest, not the
  // pre-cut u: a cut's retry exists for a u probed on lighter frames.)
  bool quiet_frame(uint32_t cycles) {
    if (busy_) {
      quiet_ = 0;
    } else if (quiet_ == 0) {
      quiet_ = 1, qmin_ = qmax_ = cycles;
    } else {
      const uint32_t lo = cycles < qmin_ ? cycles : qmin_;
      const uint32_t hi = cycles > qmax_ ? cycles : qmax_;
      if (hi <= lo + lo / kSteady) {
        quiet_++, qmin_ = lo, qmax_ = hi;
      } else {
        quiet_ = 1, qmin_ = qmax_ = cycles;  // a disturbed frame: start over from it
      }
    }
    return quiet_ >= kQuietFrames;
  }

  // Keep the lock; `recheck` frames from now, look at it again (0: never).
  void enter_keep(uint32_t recheck) {
    state_ = kKeep, bad_ = 0, quiet_ = 0;
    check_wait_ = recheck, check_tries_ = 0;
  }

  // A locked frame after a recheck's relock (l_ and k_ are up to date).
  Action end_recheck(Verdict *v) {
    // A lock on the wrong lines (kCutFrames): don't stay on it, probe the generation afresh.
    const bool cut = k_ >= kCutFrames && l_ > ref_ + ref_ / 2;
    if (k_ < kProbe && !cut) return kNone;
    checking_ = false;
    v->decided = v->recheck = true;
    if (l_ <= ref_ + ref_ / kAgree) {
      v->keep = true;
      v->repaired = l_ + l_ / kAgree < ref_;
      rechecks_++;
      repaired_ += v->repaired;
      rechecks_left_--;
      enter_keep(rechecks_left_ > 0 ? kRecheckAgain : 0);
      return kNone;
    }
    v->retry = true;
    if (!cut && check_tries_ < kRecheckTries) {
      state_ = kKeep, bad_ = 0, quiet_ = 0, check_wait_ = 1;  // the next quiet stretch
      return kNone;
    }
    rechecks_++;
    rechecks_left_--;
    locked_ = false;
    retried_ = false;  // probed afresh: a new start
    start_probe();
    return kUnlock;
  }

  void start_probe() {
    checking_ = false, check_wait_ = 0;
    state_ = kProbeU, k_ = 0, u_ = UINT32_MAX, tries_ = 0, best_ = UINT32_MAX, real_ = 0;
  }

  State state_ = kOff;
  bool started_ = false;
  bool locked_ = false;
  uint32_t gen_ = 0, k_ = 0, u_ = UINT32_MAX, l_ = UINT32_MAX, bad_ = 0, tries_ = 0, r_ = 0;
  uint32_t best_ = UINT32_MAX;
  uint32_t real_ = 0;  // the lowest best two relocks of this generation agreed on, 0: none yet
  uint32_t seen_[kLightTries] = {};  // each relock's l this generation, seen_[0..tries_-1]
  uint32_t kept_ = 0, rejected_ = 0, reprobed_ = 0, redone_ = 0, cut_ = 0, retries_ = 0;
  bool retried_ = false;     // this generation already had its retry after a cut
  bool in_retry_ = false;    // probing u for that retry
  uint32_t retry_wait_ = 0;  // frames until it (1: waiting for the quiet stretch)
  uint32_t quiet_ = 0, quiet_waited_ = 0, unquiet_ = 0, qmin_ = 0, qmax_ = 0;
  uint32_t fresh_ = 0, fresh_u_ = 0;  // frames left of the fresh u after a light cut, its min
  bool refreshed_ = false;   // this generation already measured u again
  bool resume_ = false;      // relocks are left when that u holds
  bool busy_ = false;
  bool relocking_ = false;
  Quiet last_quiet_;  // begin() ran this frame's relock (not deferred by a write)
  uint32_t budget_ = 0;
  bool checking_ = false;  // the relock under way is a recheck of a kept lock
  uint32_t check_wait_ = 0;   // frames until the recheck (1: waiting for the quiet stretch, 0: none)
  uint32_t check_tries_ = 0;  // relock frames of this recheck
  uint32_t rechecks_left_ = 0, ref_ = 0, rechecks_ = 0, repaired_ = 0;
};

}  // namespace lm_cache_lock
