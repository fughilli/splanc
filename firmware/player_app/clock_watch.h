// clock_watch.h — keep esp_timer (millis()/micros()) monotonic on the C6 (D-733 / #615).
//
// Some C6 boards occasionally lose the high-order bits of a systimer counter in one step:
// millis() falls back by a whole multiple of 2^24 ticks (`[clock] millis() stepped
// -88081 ms`), which breaks every clock built on it (esp_timer alarms, the render clock,
// mesh time, schedules, DHCP lease ages). The two systimer counters run from the same
// clock, so the undamaged one says what the damaged one should read.
//
// A FreeRTOS tick hook (1 kHz, ISR context) reads both counters, asks systimer_guard.h
// whether one jumped, and reloads it on the spot (SYSTIMER LOAD), so a step is undone
// within a millisecond. [mono] on the [net] cadence reports the checks and repairs, and
// the first two repairs are logged with the raw before/after values for the record.
//
// Footprint: on the C6 IRAM and the heap are the same SRAM, and the boot LED budget
// (board.max_leds) is sized from what is left, so only the few-instruction tick_hook()
// shim is in IRAM. The check itself runs from flash and is skipped while the flash cache
// is off or suspended (any flash operation, when auto-suspend is off; see tick_hook in
// main.cpp): the next check after it compares against the last good reading, so a step in
// that window is still caught, just a few ms later.
#pragma once

#include <stdint.h>
#include <string.h>
#include <esp_cpu.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <esp_private/cache_utils.h>  // spi_flash_cache_enabled (IRAM)

#include "systimer_guard.h"

namespace cw {

inline volatile bool g_mac_ok = false;  // set once esp_wifi_start() has clocked the MAC

constexpr uintptr_t kSys = 0x6000A000;  // DR_REG_SYSTIMER_BASE (ESP32-C6)
inline volatile uint32_t &R(uintptr_t off) {
  return *reinterpret_cast<volatile uint32_t *>(kSys + off);
}

// Snapshot and read a counter (the IDF/ROM systimer_hal_get_counter_value sequence).
inline uint64_t read_unit(int u) {
  volatile uint32_t &op = R(u == 0 ? 0x04 : 0x08);
  op = (1u << 30);  // TIMER_UNITn_UPDATE
  for (int i = 0; i < 1000 && !(op & (1u << 29)); i++) {  // TIMER_UNITn_VALUE_VALID
  }
  const uintptr_t hi = u == 0 ? 0x40 : 0x48, lo = u == 0 ? 0x44 : 0x4c;
  uint32_t l0 = R(lo), h, l1;
  do {
    l1 = l0;
    h = R(hi);
    l0 = R(lo);
  } while (l0 != l1);
  return ((uint64_t)(h & 0xFFFFF) << 32) | l1;
}

// Reload a counter: LOAD_HI/LO, then TIMER_UNITn_LOAD.
inline void load_unit(int u, uint64_t v) {
  R(u == 0 ? 0x0c : 0x14) = (uint32_t)(v >> 32) & 0xFFFFF;
  R(u == 0 ? 0x10 : 0x18) = (uint32_t)v;
  R(u == 0 ? 0x5c : 0x60) = 1;
}

inline uint32_t mac_now() {  // the WiFi MAC's free-running 1 MHz counter (lmac::mac_us)
  return g_mac_ok ? *reinterpret_cast<volatile uint32_t *>(0x600AD000) : 0;
}

struct Event {
  uint32_t check;     // guard check number
  uint8_t fix;        // sg::Fix
  uint64_t a0, a1;    // the counters as read (damaged)
  uint64_t l0, l1;    // the last good reading (1 tick earlier)
  uint64_t f0, f1;    // what they read after the repair
  int64_t step;       // ticks
  uint32_t mac;       // MAC 1 MHz counter at detection
  char task[8];       // the task the tick interrupted
};
constexpr uint32_t kEvents = 2;

struct State {
  sg::Guard g;
  uint32_t last_cyc = 0;
  Event ev[kEvents];
  volatile uint32_t nev = 0;
  uint32_t printed = 0;
};
inline State s;

// One check (ISR context, 1 kHz, from tick_hook). ~2 us.
inline void tick() {
  State &st = s;
  const uint64_t l0 = st.g.last0, l1 = st.g.last1;
  const uint32_t cyc = esp_cpu_get_cycle_count();
  const uint64_t u0 = read_unit(0);
  const uint64_t u1 = read_unit(1);
  // A higher-priority interrupt between the reads makes them disagree: skip this tick.
  if ((int64_t)(read_unit(0) - u0) > sg::kTolTicks / 2 && st.g.have) return;
  // Independent elapsed estimate: the CPU cycle counter at 160 MHz = 10 cycles per tick.
  // (It stops in WFI, so it can under-read; only used when both counters jumped.)
  const int64_t expect = st.last_cyc ? (int64_t)((uint32_t)(cyc - st.last_cyc) / 10) : 0;
  st.last_cyc = cyc;
  sg::Verdict v = sg::check(st.g, u0, u1, expect > 0 ? expect : sg::kTicksPerMs);
  if (v.fix == sg::Fix::kNone) return;
  // Compensate for the ticks spent between the reads and the load.
  const uint32_t lag = (uint32_t)(esp_cpu_get_cycle_count() - cyc) / 10;
  if (v.fix == sg::Fix::kUnit0 || v.fix == sg::Fix::kBoth) load_unit(0, v.u0 + lag);
  if (v.fix == sg::Fix::kUnit1 || v.fix == sg::Fix::kBoth) load_unit(1, v.u1 + lag);
  const uint64_t f0 = read_unit(0), f1 = read_unit(1);
  if (v.fix != sg::Fix::kUnit1) {
    // esp_timer's alarm (comparator 2, target mode on unit 0) may have been armed against
    // the damaged count: fire it 100 us from now. Its ISR runs what is due and re-arms the
    // next alarm itself, so an early alarm is harmless.
    const uint64_t t = f0 + 1600;
    R(0x2c) = (uint32_t)(t >> 32) & 0xFFFFF;  // TARGET2_HI
    R(0x30) = (uint32_t)t;                    // TARGET2_LO
    R(0x58) = 1;                              // COMP2_LOAD
  }
  if (v.fix != sg::Fix::kUnit0) {
    R(0x50) = 1;  // COMP0_LOAD: re-base the OS tick's period alarm (unit 1) on the new count
  }
  st.g.rebase(f0, f1);
  if (v.fix == sg::Fix::kBoth) st.g.off = v.u1 - v.u0;  // keep the boot offset
  if (st.nev < kEvents) {
    Event &e = st.ev[st.nev];
    e.check = st.g.checks;
    e.fix = (uint8_t)v.fix;
    e.a0 = u0;
    e.a1 = u1;
    e.l0 = l0;
    e.l1 = l1;
    e.f0 = f0;
    e.f1 = f1;
    e.step = v.step;
    e.mac = mac_now();
    const char *nm = pcTaskGetName(nullptr);
    strncpy(e.task, nm ? nm : "?", sizeof e.task - 1);
    e.task[sizeof e.task - 1] = 0;
    st.nev = st.nev + 1;
  }
}

// The registered FreeRTOS tick hook: the only part in IRAM (the tick interrupt also runs
// while a flash operation has the cache off, when flash code cannot run).
void tick_hook();

}  // namespace cw
