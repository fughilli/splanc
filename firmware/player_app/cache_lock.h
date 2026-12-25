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
// locked (min l). It stays only if l <= u; otherwise it is dropped and retried (a relock
// frame preempted by Wi-Fi can lock that task's lines too and fill whole cache sets), up to
// kTries, then the generation runs unlocked. main.cpp runs the relock frame above every task:
// a preempted relock frame also passed `l <= u` with a worse lock (the loop task round-robins
// with render while a client is connected), and that lock dropped frames in littlefs writes. A kept lock is re-probed if kProbe frames in a
// row run at more than 3/2 of l.
class Prober {
 public:
  static constexpr uint32_t kProbe = 8;
  static constexpr uint32_t kTries = 3;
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
  };

  // Before the frame: what to do given the render generation.
  Action begin(uint32_t gen) {
    Action a = kNone;
    if (gen != gen_ || !started_) {
      started_ = true;
      gen_ = gen;
      a = locked_ ? kUnlock : kNone;
      locked_ = false;
      start_probe();
    }
    if (state_ == kRelock) {
      locked_ = false;
      return kUnlockInvalidate;
    }
    return a;
  }

  // After the frame, with its cycle count: what to do, and the probe verdict if one ended.
  Action end(uint32_t cycles, Verdict *v) {
    *v = Verdict{};
    switch (state_) {
      case kProbeU:
        if (cycles < u_) u_ = cycles;
        if (++k_ >= kProbe) state_ = kRelock;
        return kNone;
      case kRelock:
        r_ = cycles;
        locked_ = true;
        state_ = kProbeL, k_ = 0, l_ = UINT32_MAX;
        return kLock;
      case kProbeL: {
        if (cycles < l_) l_ = cycles;
        if (++k_ < kProbe) return kNone;
        v->decided = true;
        v->keep = l_ <= u_;
        v->retry = !v->keep && ++tries_ < kTries;
        if (v->keep) {
          kept_++;
          state_ = kKeep, bad_ = 0;
          return kNone;
        }
        rejected_++;
        locked_ = false;
        state_ = v->retry ? kRelock : kOff;
        return kUnlock;
      }
      case kKeep:
        bad_ = cycles > l_ + l_ / 2 ? bad_ + 1 : 0;
        if (bad_ < kProbe) return kNone;
        reprobed_++;
        locked_ = false;
        start_probe();
        return kUnlock;
      case kOff:
        return kNone;
    }
    return kNone;
  }

  State state() const { return state_; }
  bool locked() const { return locked_; }
  uint32_t gen() const { return gen_; }
  uint32_t u() const { return u_; }
  uint32_t l() const { return l_; }
  uint32_t r() const { return r_; }  // the last relock frame's cycles
  uint32_t tries() const { return tries_; }
  uint32_t kept() const { return kept_; }
  uint32_t rejected() const { return rejected_; }
  uint32_t reprobed() const { return reprobed_; }

 private:
  void start_probe() { state_ = kProbeU, k_ = 0, u_ = UINT32_MAX, tries_ = 0; }

  State state_ = kOff;
  bool started_ = false;
  bool locked_ = false;
  uint32_t gen_ = 0, k_ = 0, u_ = UINT32_MAX, l_ = UINT32_MAX, bad_ = 0, tries_ = 0, r_ = 0;
  uint32_t kept_ = 0, rejected_ = 0, reprobed_ = 0;
};

}  // namespace lm_cache_lock
