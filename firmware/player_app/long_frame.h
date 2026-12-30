// A frame that takes long must not keep the lamp from answering. The render task holds the
// player lock for a whole frame and runs above the network; an effect whose shade() runs into
// the VM's step limit (fx_vm DEFAULT_BUDGET) on every LED would hold it for up to a minute.
// So the frame pauses every kHoldMs, lets the waiting tasks in for kPauseMs, and carries on
// with the same frame: no LED is left out. The pauses come off the sleep the pacing leaves
// after the frame, so a heavy effect keeps its rate. Pure logic, host-tested (long_frame_test.cc).
#pragma once

#include <stdint.h>

#include <atomic>

namespace lm_longframe {

constexpr uint32_t kHoldMs = 100;  // frames shorter than this never pause
constexpr uint32_t kPauseMs = 20;  // less than the share the pacing leaves (25% of the compute, //firmware/fps)
constexpr uint32_t kLongPauseMs = 150;  // once a frame goes LED by LED (BatchHold): one whole pass of the network loop
constexpr uint32_t kMinSleepMs = 4;  // after every frame that paused (fps MIN_SLICE_MS)

// The sleep after a frame: `delay_ms` is the pacing's, for a frame without its pauses.
constexpr uint32_t sleep_after(uint32_t delay_ms, uint32_t paused_us) {
  if (paused_us == 0) return delay_ms;
  return delay_ms > paused_us / 1000 + kMinSleepMs ? delay_ms - paused_us / 1000 : kMinSleepMs;
}

// The sleep when the render task really goes to sleep. The pacing works `delay_ms` out while the
// frame is still ending; what runs between that and the sleep (Bluetooth, the timer task, the LED
// push, and all of it slower during a flash erase) used to come on top and made the next frame
// late (#1058: 5-7 ms). `left_us` is what is left until the next frame's start. Never longer than
// `delay_ms`, never shorter than `floor_ms`, the network's share of the frame's compute.
constexpr uint32_t sleep_left(uint32_t delay_ms, uint32_t floor_ms, int64_t left_us) {
  const uint32_t left_ms = left_us <= 0 ? 0 : left_us >= 1000 * (int64_t)delay_ms ? delay_ms : (uint32_t)((left_us + 500) / 1000);
  const uint32_t ms = left_ms > floor_ms ? left_ms : floor_ms;
  return ms < delay_ms ? ms : delay_ms;
}

// Cycle counters (32 bits, wrapping): cheap enough to ask after every LED.
class Hold {
 public:
  Hold(uint32_t now_c, uint32_t cpu_hz) : since_c_(now_c), max_c_(cpu_hz / 1000 * kHoldMs) {}
  bool due(uint32_t now_c) const { return now_c - since_c_ >= max_c_; }
  // After the pause that began at `began_c`: the lock is held again since `now_c`. `us`: how
  // long it was by the system timer; the cycle counter comes out short over an idle CPU.
  void resumed(uint32_t began_c, uint32_t now_c, uint32_t us) {
    paused_c_ += now_c - began_c;
    paused_us_ += us;
    since_c_ = now_c;
  }
  // Cycles counted while paused: not the effect's.
  uint32_t paused_c() const { return paused_c_; }
  uint32_t paused_us() const { return paused_us_; }

 protected:
  uint32_t since_c_;
  uint32_t max_c_;
  uint32_t paused_c_ = 0;
  uint32_t paused_us_ = 0;
};

// The P4's: it shades up to 16 LEDs per call and can only pause between calls. Its own class,
// so the other chips' code stays free of it. A call ends after the first LED the step limit
// stopped (lm_fx_shade_batch); from then on the frame goes LED by LED.
class BatchHold : public Hold {
 public:
  using Hold::Hold;
  // LEDs to shade in the next call. `limit`: an LED of this frame ran into the step limit.
  uint32_t batch(uint32_t full, bool limit) {
    if (limit) by_led_ = true;
    return by_led_ ? 1 : full;
  }
  bool by_led() const { return by_led_; }
  // With no session yet the P4's network loop runs below the render task and gets the CPU only in
  // these pauses; a pass takes up to 140 ms, so 20 ms at a time spread one over many holds.
  uint32_t pause_ms() const { return by_led_ ? kLongPauseMs : kPauseMs; }

 private:
  bool by_led_ = false;
};

// A frame split across the P4's two cores (docs/design/p4-dual-core.md): each takes the next
// 16 LEDs until none are left or a pause is due.
struct SplitFrame {
  std::atomic<uint32_t> next{0};
  std::atomic<uint32_t> chunk{16};  // LEDs per turn: 16, or 1 (BatchHold::batch)
  std::atomic<bool> pause{false};   // both cores stop after their call
  uint32_t n = 0;
};

// One core's part of it. claim(), shade, done(), until claim() says no; what is left of a turn
// then stays for after the pause.
class CoreShare {
 public:
  void begin() {
    i0_ = c1_ = cut_ = 0;
    limit_ = false;
  }
  // `hold`: the render task's; it alone reads the clock (each core has its own cycle counter).
  // False: a pause, or no LEDs left. True: shade up to *m LEDs from *i on.
  bool claim(SplitFrame &f, BatchHold *hold, uint32_t now_c, uint32_t full, uint32_t *i, uint32_t *m) {
    if (hold) {
      f.chunk.store(hold->batch(full, limit_), std::memory_order_relaxed);
      if (hold->due(now_c)) f.pause.store(true, std::memory_order_relaxed);
    }
    if (f.pause.load(std::memory_order_relaxed)) return false;
    const uint32_t chunk = f.chunk.load(std::memory_order_relaxed);
    if (i0_ >= c1_) {
      const uint32_t c0 = f.next.fetch_add(chunk, std::memory_order_relaxed);
      if (c0 >= f.n) return false;
      i0_ = c0;
      c1_ = c0 + chunk < f.n ? c0 + chunk : f.n;
    }
    *i = i0_;
    *m = c1_ - i0_ < chunk ? c1_ - i0_ : chunk;
    return true;
  }
  // `leds` of them are done, `cut` of these have no colour. `limit`: one ran into the step
  // limit (in a crossfade the other effect may still have given it a colour). `worker`: not the render
  // task's core. It can't tell the time, and another 16 now would hold the lock for twice as
  // long: the render task decides, after a pause.
  void done(SplitFrame &f, bool worker, uint32_t leds, uint32_t cut, bool limit) {
    i0_ += leds;
    cut_ += cut;
    limit_ |= limit;
    if (worker && limit && f.chunk.load(std::memory_order_relaxed) != 1)
      f.pause.store(true, std::memory_order_relaxed);
  }
  uint32_t cut() const { return cut_; }
  bool limit() const { return limit_; }
  bool left() const { return i0_ < c1_; }

 private:
  uint32_t i0_ = 0, c1_ = 0, cut_ = 0;
  bool limit_ = false;
};

}  // namespace lm_longframe
