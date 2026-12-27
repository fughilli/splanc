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

}  // namespace heap_fail
