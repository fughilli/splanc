#include "firmware/player_app/systimer_guard.h"

#include "rr_case.h"

using sg::Fix;

constexpr int64_t kMs = sg::kTicksPerMs;
constexpr uint64_t kOff = 12345;  // unit1 - unit0 at boot

// Run `ms` healthy 1 kHz checks from (u0, u0 + kOff); returns the last u0.
static uint64_t healthy(sg::Guard &g, uint64_t u0, int ms) {
  for (int i = 0; i < ms; i++, u0 += kMs) RR_CHECK(sg::check(g, u0, u0 + kOff, kMs).fix == Fix::kNone);
  return u0 - kMs;
}

// The mesh_smoke failure on c6-711f48 (`millis() stepped -88081 ms`): unit 0 lost every bit
// from 26 up (84 x 2^24 ticks) at ~89.7 s of uptime; unit 1 carried on.
RR_CASE(unit0_losing_its_high_bits_is_reloaded_from_unit1) {
  sg::Guard g;
  uint64_t u0 = healthy(g, 89'000 * kMs, 700);  // ~89.7 s
  uint64_t t0 = u0 + kMs, t1 = t0 + kOff;       // the true values one tick later
  uint64_t bad0 = t0 & ((1ull << 26) - 1);
  RR_CHECK(t0 - bad0 == 84ull << 24);
  sg::Verdict v = sg::check(g, bad0, t1, kMs);
  RR_CHECK(v.fix == Fix::kUnit0);
  RR_CHECK(v.u0 == t0 && v.u1 == t1);
  RR_CHECK(v.step == -(int64_t)(84ull << 24));
  RR_CHECK(g.fixed0 == 1 && g.worst_step == v.step);
  // The repaired counter carries on as if nothing happened.
  healthy(g, t0 + kMs, 50);
  RR_CHECK(g.fixed0 == 1);
}

// m7 r6: bits 18..25 cleared (a 2.5 s step); the step need not be whole 2^26 chunks.
RR_CASE(a_mid_bits_step_is_reloaded_too) {
  sg::Guard g;
  uint64_t u0 = healthy(g, 94'000 * kMs, 800) + kMs;
  uint64_t bad0 = u0 & ~(0xFFull << 18);
  sg::Verdict v = sg::check(g, bad0, u0 + kOff, kMs);
  RR_CHECK(v.fix == Fix::kUnit0 && v.u0 == u0);
}

// The FreeRTOS tick counter damaged instead: unit 1 is reloaded from unit 0.
RR_CASE(unit1_damage_is_reloaded_from_unit0) {
  sg::Guard g;
  uint64_t u0 = healthy(g, 300'000 * kMs, 10) + kMs;
  sg::Verdict v = sg::check(g, u0, (u0 + kOff) & ((1ull << 26) - 1), kMs);
  RR_CHECK(v.fix == Fix::kUnit1 && v.u0 == u0 && v.u1 == u0 + kOff);
  RR_CHECK(g.fixed1 == 1 && g.fixed0 == 0);
}

// Both counters losing the same bits together: rebuilt from the last good reading plus
// the independent elapsed estimate.
RR_CASE(both_damaged_together_are_rebuilt_from_the_last_reading) {
  sg::Guard g;
  uint64_t u0 = healthy(g, 200'000 * kMs, 10);
  uint64_t mask = (1ull << 26) - 1;
  sg::Verdict v = sg::check(g, (u0 + kMs) & mask, (u0 + kMs + kOff) & mask, kMs);
  RR_CHECK(v.fix == Fix::kBoth);
  RR_CHECK(v.u0 == u0 + kMs && v.u1 == u0 + kMs + kOff);
  RR_CHECK(g.fixed_both == 1);
}

// Long but legitimate gaps (interrupts off for a flash write, a stalled tick) and the
// read jitter between the two counters never trigger a reload.
RR_CASE(gaps_and_read_jitter_are_not_steps) {
  sg::Guard g;
  uint64_t u0 = healthy(g, 1'000 * kMs, 10);
  u0 += 150 * kMs;  // a 150 ms gap
  RR_CHECK(sg::check(g, u0, u0 + kOff + 40, 150 * kMs).fix == Fix::kNone);
  u0 += kMs;
  RR_CHECK(sg::check(g, u0, u0 + kOff - 30, kMs).fix == Fix::kNone);
  RR_CHECK(g.fixed0 + g.fixed1 + g.fixed_both == 0);
}

// The first reading is only a baseline.
RR_CASE(first_check_sets_the_baseline) {
  sg::Guard g;
  RR_CHECK(sg::check(g, 5, 5 + kOff, 0).fix == Fix::kNone);
  RR_CHECK(g.have && g.off == (int64_t)kOff && g.checks == 1);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "systimer_guard"); }
