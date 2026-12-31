// Heap allocation failures, recorded where they happen and printed later by loopTask.
//
// The failed-allocation hook (main.cpp on_heap_alloc_failed) runs on whatever task or interrupt
// was refused: the BLE controller's ble_ll_task (2,560 B), the writer, an ISR. Printing there
// took ~1.7 KB of that stack (vsnprintf) and, when the line's ~92 B buffer was itself refused,
// called the hook again with no end. So the hook only records: no print, no allocation, no
// lock, a few words of stack. loopTask prints what was recorded (heap_fail::drain).
//
// Records go round kSlots slots. Failures that come faster than loopTask prints them overwrite
// the oldest unprinted ones; drain() counts those and the caller says how many were not shown,
// so a missing line never reads as "no failure". Pure logic, host-tested (heap_fail_log_test).
#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>

namespace heap_fail {

struct Rec {
  uint32_t size = 0;       // bytes asked for
  uint32_t caps = 0;       // MALLOC_CAP_* asked for
  uint32_t free_b = 0;     // free heap at the failure
  const char *fn = nullptr;  // the allocator's name (a string literal: never freed)
  uintptr_t pc = 0;        // the first code address on the refused task's stack (0: none)
};

constexpr unsigned kSlots = 8;

struct Log {
  std::atomic<uint32_t> head{0};  // failures recorded so far (any task, any interrupt)
  uint32_t tail = 0;              // the next one to print (loopTask only)
  std::atomic<uint32_t> seq[kSlots] = {};  // a slot's record number + 1 once written whole
  Rec slot[kSlots];
};

// Any task or interrupt, also a failure inside a failure: no allocation, no print, no lock.
inline void record(Log &l, uint32_t size, uint32_t caps, const char *fn, uint32_t free_b, uintptr_t pc) {
  const uint32_t i = l.head.fetch_add(1, std::memory_order_relaxed);
  const unsigned s = i % kSlots;
  l.seq[s].store(0, std::memory_order_relaxed);  // being written: a reader skips it
  std::atomic_signal_fence(std::memory_order_seq_cst);
  Rec &r = l.slot[s];
  r.size = size;
  r.caps = caps;
  r.free_b = free_b;
  r.fn = fn;
  r.pc = pc;
  l.seq[s].store(i + 1, std::memory_order_release);
}

// loopTask: hands at most `max` records recorded since the last call to `emit` (oldest first),
// and returns how many since the last call it can't show (overwritten before they were read,
// or being overwritten as it read them). `emit` may itself be refused memory and record: such
// a record is counted in `head` after this call's snapshot and comes out of the next call.
template <class F>
inline uint32_t drain(Log &l, unsigned max, F &&emit) {
  const uint32_t head = l.head.load(std::memory_order_acquire);
  uint32_t lost = 0;
  if (head - l.tail > kSlots) {
    lost = head - l.tail - kSlots;
    l.tail = head - kSlots;
  }
  for (unsigned n = 0; l.tail != head && n < max;) {
    const uint32_t i = l.tail++;
    const unsigned s = i % kSlots;
    const Rec r = l.slot[s];
    std::atomic_signal_fence(std::memory_order_seq_cst);
    if (l.seq[s].load(std::memory_order_acquire) != i + 1) {
      lost++;  // overwritten by a newer failure while unread
      continue;
    }
    emit(r);
    n++;
  }
  return lost;
}

// Records not yet handed out (for a status line).
inline uint32_t pending(const Log &l) { return l.head.load(std::memory_order_relaxed) - l.tail; }

// The C6 player's layout (main.cpp, LM_HEAP_FAIL_RTC): the same log with everything but `head`
// out of normal RAM. At 580+580 LEDs with the mesh on, the C6's main heap is at the edge of the
// one block the mesh asks for (55,284 B): the 200 B of Log in .bss cost the mesh its start in 3
// of 11 boots. So the slots, their sequence numbers and `tail` live in RTC no-init memory
// (`Slots`, a section past every record the app keeps: tests/test_rtc_keep.py), and only `head`,
// the one counter any task or interrupt advances (fetch_add, an atomic read-modify-write that is
// not used on LP memory), stays in .bss. Every other access to the slots is a plain word load or
// store, which LP memory takes from any task or interrupt like normal RAM.
//
// RTC no-init holds garbage after a power-on, and it keeps the previous boot's records after a
// reset: clear() zeroes the sequence numbers and `tail` once at boot, before the hook is
// registered, so a slot is shown only if this boot's record() wrote it (its sequence number is
// the record number + 1, and record numbers start again at 0 with `head` in .bss). The previous
// boot's records are not printed after a restart (not in 1.19.6).
//
// The P4 keeps `Log` above unchanged (its program must stay byte-for-byte the same).

struct RawRec {  // Rec without default member initializers: trivial, so it can live in no-init RAM
  uint32_t size;
  uint32_t caps;
  uint32_t free_b;
  const char *fn;
  uintptr_t pc;
};

struct Slots {           // trivial: RTC no-init (garbage until clear())
  uint32_t tail;           // the next one to print (loopTask only)
  uint32_t seq[kSlots];    // a slot's record number + 1 once written whole, 0 while being written
  RawRec rec[kSlots];
};

// Once at boot, before the hook can record and before loopTask drains.
inline void clear(Slots &s) {
  s.tail = 0;
  for (unsigned k = 0; k < kSlots; k++) __atomic_store_n(&s.seq[k], 0u, __ATOMIC_RELAXED);
}

// Any task or interrupt, also a failure inside a failure: no allocation, no print, no lock.
inline void record(std::atomic<uint32_t> &head, Slots &s, uint32_t size, uint32_t caps, const char *fn,
                   uint32_t free_b, uintptr_t pc) {
  const uint32_t i = head.fetch_add(1, std::memory_order_relaxed);
  const unsigned k = i % kSlots;
  __atomic_store_n(&s.seq[k], 0u, __ATOMIC_RELAXED);  // being written: a reader skips it
  std::atomic_signal_fence(std::memory_order_seq_cst);
  RawRec &r = s.rec[k];
  r.size = size;
  r.caps = caps;
  r.free_b = free_b;
  r.fn = fn;
  r.pc = pc;
  __atomic_store_n(&s.seq[k], i + 1, __ATOMIC_RELEASE);
}

// As drain(Log&) above: loopTask only.
template <class F>
inline uint32_t drain(const std::atomic<uint32_t> &head_a, Slots &s, unsigned max, F &&emit) {
  const uint32_t head = head_a.load(std::memory_order_acquire);
  uint32_t lost = 0;
  if (head - s.tail > kSlots) {
    lost = head - s.tail - kSlots;
    s.tail = head - kSlots;
  }
  for (unsigned n = 0; s.tail != head && n < max;) {
    const uint32_t i = s.tail++;
    const unsigned k = i % kSlots;
    const RawRec r = s.rec[k];
    std::atomic_signal_fence(std::memory_order_seq_cst);
    if (__atomic_load_n(&s.seq[k], __ATOMIC_ACQUIRE) != i + 1) {
      lost++;  // overwritten by a newer failure while unread, or being written
      continue;
    }
    Rec out;
    out.size = r.size;
    out.caps = r.caps;
    out.free_b = r.free_b;
    out.fn = r.fn;
    out.pc = r.pc;
    emit(out);
    n++;
  }
  return lost;
}

inline uint32_t pending(const std::atomic<uint32_t> &head, const Slots &s) {
  return head.load(std::memory_order_relaxed) - s.tail;
}

}  // namespace heap_fail
