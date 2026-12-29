// Host test for the splanc.mini power-path core (mini_power.h): PD object decoding, INA226 /
// TMP117 conversions, the eFuse port retry policy, the 5/12 V rail sequencer and the budget.
#include "firmware/player_app/mini_power.h"

#include <cassert>
#include <cstdio>
#include <initializer_list>

using namespace lm_mini;

static void test_pdo() {
  // Fixed 20 V / 2.25 A (the Mac's PDO seen on the bench): V = 400 * 50 mV, I = 225 * 10 mA.
  const uint32_t fixed20 = (400u << 10) | 225u;
  Pdo p = decode_pdo(fixed20);
  assert(p.kind == Pdo::kFixed && p.mv_max == 20000 && p.ma == 2250);
  assert(pdo_max_mw(p) == 45000);
  // PPS 3.3-11 V 3 A: max 110 * 100 mV (24:17), min 33 * 100 mV (15:8), 60 * 50 mA.
  const uint32_t pps = (3u << 30) | (110u << 17) | (33u << 8) | 60u;
  p = decode_pdo(pps);
  assert(p.kind == Pdo::kPps && p.mv_max == 11000 && p.mv_min == 3300 && p.ma == 3000);
  // Battery 5-20 V 60 W, variable 5-12 V 2 A.
  p = decode_pdo((1u << 30) | (400u << 20) | (100u << 10) | 240u);
  assert(p.kind == Pdo::kBattery && p.mw == 60000 && p.mv_min == 5000);
  p = decode_pdo((2u << 30) | (240u << 20) | (100u << 10) | 200u);
  assert(p.kind == Pdo::kVariable && p.mv_max == 12000 && p.ma == 2000);
  assert(decode_pdo(0).kind == Pdo::kNone);
}

static void test_contract() {
  // Contract 20 V / 2.25 A, RDO: position 4, max 5 A requested (strap), op 1.5 A.
  const uint32_t pdo = (400u << 10) | 225u;
  const uint32_t rdo = (4u << 28) | (150u << 10) | 500u;
  uint8_t p6[6] = {(uint8_t)pdo, (uint8_t)(pdo >> 8), (uint8_t)(pdo >> 16), (uint8_t)(pdo >> 24), 0, 0};
  uint8_t r4[4] = {(uint8_t)rdo, (uint8_t)(rdo >> 8), (uint8_t)(rdo >> 16), (uint8_t)(rdo >> 24)};
  Contract c = contract_from(p6, r4);
  assert(c.pd && c.mv == 20000 && c.ma == 2250 && !c.mismatch && c.mw() == 45000);
  // Cleared registers (plain 5 V source): USB default.
  uint8_t z6[6] = {}, z4[4] = {};
  c = contract_from(z6, z4);
  assert(!c.pd && c.mv == 5000 && c.ma == kNoPdMa);
  // Mismatch bit.
  const uint32_t rdo_mm = rdo | (1u << 26);
  uint8_t m4[4] = {(uint8_t)rdo_mm, (uint8_t)(rdo_mm >> 8), (uint8_t)(rdo_mm >> 16), (uint8_t)(rdo_mm >> 24)};
  assert(contract_from(p6, m4).mismatch);
  // A PDO with an RDO that names no object (this part's 0x35 layout is uncertain): still a
  // contract, at the PDO's own current.
  c = contract_from(p6, z4);
  assert(c.pd && c.mv == 20000 && c.ma == 2250);
}

static void test_ina_tmp() {
  // 10 mOhm: 1 A = 10 mV = 4000 LSB of 2.5 uV.
  assert(ina_current_ma(4000, 10000) == 1000);
  assert(ina_current_ma(-400, 10000) == -100);
  assert(ina_current_ma(4000, 50000) == 200);  // Qwiic 50 mOhm
  assert(ina_bus_mv(4000) == 5000);            // 1.25 mV LSB
  assert(ina_cal(10000) == 5120 && ina_cal(50000) == 2048);
  assert(ina_sol_limit(1700, 10000) == 6800);  // 17 mV / 2.5 uV
  assert(kInaConfig == 0x4327);
  assert(tmp117_id_ok(0x0117) && tmp117_id_ok(0x1117) && !tmp117_id_ok(0x0116));
  assert(tmp117_mdeg(3200) == 25000);   // 25 °C
  assert(tmp117_mdeg(-128) == -1000);
  assert(exp_out1(false, false) == 0xF0 && exp_out1(true, false) == 0xF1 && exp_out1(true, true) == 0xF3);
}

static void test_port() {
  PortPolicy pol;
  Port p;
  // Off -> ramping; the fault line is low during the ramp and means nothing.
  assert(p.step(0, true, true, pol) && p.state() == Port::kRamping);
  assert(p.step(50, true, true, pol) && p.state() == Port::kRamping);
  assert(p.step(100, true, false, pol) && p.state() == Port::kOn);
  // A trip: EN low, back off 1 s, ramp again.
  assert(!p.step(200, true, true, pol) && p.state() == Port::kBackoff && p.tries() == 1);
  assert(!p.step(1100, true, false, pol));
  assert(p.step(1200, true, false, pol) && p.state() == Port::kRamping);
  assert(p.step(1300, true, false, pol) && p.state() == Port::kOn);
  // Healthy for 10 s: the count resets.
  assert(p.step(11300, true, false, pol) && p.tries() == 0);
  // Repeated trips back off doubling and lock out after max_tries.
  uint32_t t = 20000;
  for (int i = 1; i <= pol.max_tries; i++) {
    assert(!p.step(t, true, true, pol) && p.state() == Port::kBackoff && p.tries() == i);
    t += (pol.backoff_ms << (i - 1));
    assert(p.step(t, true, false, pol) && p.state() == Port::kRamping);
    t += pol.ramp_ms;
    assert(p.step(t, true, false, pol) && p.state() == Port::kOn);
    t += 10;
  }
  assert(!p.step(t, true, true, pol) && p.state() == Port::kLockout);
  assert(!p.step(t + 100000, true, false, pol) && p.state() == Port::kLockout);
  // Only the user turning it off clears the lockout.
  assert(!p.step(t + 100001, false, false, pol) && p.state() == Port::kOff);
  assert(p.step(t + 100002, true, true, pol) && p.state() == Port::kRamping);
  assert(p.trips() == (uint32_t)pol.max_tries + 2);
}

static void test_rail() {
  Rail r;
  // Boot: 5 V, ports held until drained, settled and in band.
  Rail::Out o = r.step(0, true, 5000);
  assert(!o.sel_12v && !o.ports_allowed && r.state() == Rail::kDraining);
  o = r.step(60, true, 5000);
  assert(r.state() == Rail::kSettling && !o.ports_allowed);
  o = r.step(320, true, 5010);
  assert(r.state() == Rail::kReady && o.ports_allowed && !o.sel_12v);
  // Ask for 12 V while a port is on: hold the ports, wait for them to drain.
  r.request(true);
  o = r.step(400, false, 5000);
  assert(!o.ports_allowed && !o.sel_12v && r.state() == Rail::kDraining);
  o = r.step(500, true, 5000);
  o = r.step(560, true, 5000);
  assert(o.sel_12v && r.state() == Rail::kSettling && !o.ports_allowed);
  o = r.step(820, true, 11850);
  assert(r.state() == Rail::kReady && o.ports_allowed && o.sel_12v);
  // A short dip is tolerated; a sustained one faults to 5 V with the ports off.
  o = r.step(900, false, 10000);
  assert(o.ports_allowed);
  o = r.step(1250, false, 10000);
  assert(r.state() == Rail::kFault && !o.ports_allowed && !o.sel_12v && r.last_fault() == Rail::kFaultUnder);
  // Faults stick until cleared.
  o = r.step(5000, true, 5000);
  assert(r.state() == Rail::kFault);
  r.clear_fault();
  r.step(5001, true, 5000);
  r.step(5100, true, 5000);
  o = r.step(5400, true, 11900);
  assert(r.state() == Rail::kReady && o.sel_12v);
  // Over-voltage faults at once.
  o = r.step(5500, false, 14400);
  assert(r.state() == Rail::kFault && r.last_fault() == Rail::kFaultOver && !o.sel_12v);
  // A rail that never reaches its band after the switch.
  Rail r2;
  r2.request(true);
  r2.step(0, true, 5000);
  r2.step(60, true, 5000);
  r2.step(400, true, 5000);
  assert(r2.state() == Rail::kFault && r2.last_fault() == Rail::kFaultNoSettle);
}

static void test_budget() {
  Contract c;  // 5 V 900 mA, no PD: (4.32 W - 1.5 W) x 90 % = 2.538 W for the strips
  Budget b = budget(c, 5000);
  assert(b.strip_mw == 2538 && b.total_ma == 507);
  b = budget(c, 11900);  // the same input boosted to 12 V
  assert(b.total_ma == 213);
  c.ma = 300;  // a weak source: nothing for the strips
  b = budget(c, 5000);
  assert(b.strip_mw == 0 && b.total_ma == 0);
  c.ma = kNoPdMa;
  c.pd = true;
  c.mv = 20000;
  c.ma = 2250;  // 45 W
  b = budget(c, 11900);
  assert(b.strip_mw == (45000 * 96 / 100 - kLogicReserveMw) * kConverterEffPct / 100);
  assert(b.total_ma == (uint32_t)((uint64_t)b.strip_mw * 1000 / 11900));
  assert(b.port_ma[0] == kPortMaxMa && b.port_ma[1] == kPortMaxMa);
  c.mv = 9000;
  c.ma = 1000;  // 9 W
  b = budget(c, 11900);
  assert(b.port_ma[0] == b.total_ma && b.total_ma < kPortMaxMa);
}

static void test_bus_fault() {
  // Rounds every 50 ms on a logical clock. Returns when the state last changed.
  BusFault f;
  uint32_t t = 0xfffffa00u;  // across the clock's wrap
  auto run = [&](bool held, uint32_t ms, bool want_end) {
    uint32_t changed = 0;
    bool was = f.step(t, held);
    for (uint32_t e = 0; e < ms; e += 50) {
      const bool d = f.step(t += 50, held);
      if (d != was) changed = e + 50, was = d;
    }
    assert(was == want_end);
    return changed;
  };
  assert(run(false, 5000, false) == 0);
  assert(run(true, 950, false) == 0);  // short: no fault
  run(false, 500, false);
  assert(run(true, 3000, true) == 1000);
  // A bus that comes and goes doesn't bring the ports back.
  for (int i = 0; i < 20; i++) run(false, 1500, true), run(true, 100, true);
  assert(run(false, 5000, false) == 2000);
  // Again within a minute: 4 s, 8 s, 16 s, 32 s, and no longer than that.
  for (uint32_t want : {4000u, 8000u, 16000u, 32000u, 32000u}) {
    assert(run(true, 1500, true) == 1000);
    assert(run(false, 33000, false) == want);
  }
  run(false, 60000, false);  // a quiet minute: from the start again
  run(true, 1500, true);
  assert(run(false, 5000, false) == 2000);
}

// Rounds of 50 ms with a share of the reads lost, two tries a round, as mini_board.cpp does it.
struct Lossy {
  uint32_t seed = 1, percent = 0;
  bool gone = false;
  bool read() {
    seed = seed * 1664525u + 1013904223u;
    return !gone && (seed >> 16) % 100 >= percent;
  }
  bool round() { return read() || read(); }
};

static void test_lost_reads() {
  for (uint32_t percent : {15u, 40u}) {
    Lossy bus;
    bus.percent = percent;
    Answers chip;
    Rail rail;
    Port port;
    bool en = false;
    uint32_t lost = 0, now = 1000;
    chip.round(now, true);
    auto round = [&](uint32_t mv, bool flag) {  // the rail monitor and the expander on one bus
      const bool fresh = bus.round();
      lost += !fresh;
      const bool here = chip.round(now, fresh);
      const Rail::Out r = here ? rail.step(now, !en, mv, fresh) : rail.blind();
      const bool want = r.ports_allowed && here;
      if (fresh || !want) en = port.step(now, want, flag);
      now += 50;
      return fresh;
    };
    for (int i = 0; i < 40; i++) round(5000, false);
    assert(en && port.state() == Port::kOn);
    // Ten hours: the port stays on, although one read in a round is lost all the time.
    for (int i = 0; i < 10 * 3600 * 20; i++) {
      round(5000, false);
      assert(en && port.state() == Port::kOn && rail.state() == Rail::kReady);
    }
    assert(lost > 10000);
    // A fault flag acts with the first good read.
    while (!round(5000, true)) assert(en);
    assert(!en && port.state() == Port::kBackoff);
    for (int i = 0; i < 200; i++) round(5000, false);
    assert(en);
    // The chip disappears: off within 0.5 s, and no fault that stays.
    bus.gone = true;
    const uint32_t t0 = now;
    while (en) round(5000, false);
    assert(now - t0 <= 550);
    for (int i = 0; i < 1200; i++) round(5000, false);
    assert(!en && rail.state() == Rail::kDraining);
    // It answers again (its set-up counts as a good round): on again by itself, and on it stays.
    bus.gone = false;
    chip.round(now, true);
    for (int i = 0; i < 40; i++) round(5000, false);
    assert(en && port.state() == Port::kOn);
    // A measured under-voltage is still a fault that stays.
    for (int i = 0; i < 40; i++) round(4000, false);
    assert(!en && rail.state() == Rail::kFault && rail.last_fault() == Rail::kFaultUnder);
    chip = Answers();
    rail.blind();
    assert(rail.state() == Rail::kFault);
  }
  // Exactly: 450 ms without an answer are not enough, 500 are; one good read starts over.
  Answers a;
  uint32_t t = 0xffffff00u;  // across the clock's wrap
  assert(!a.round(t, false) && !a.here() && a.round(t, true));
  for (int i = 0; i < 9; i++) assert(a.round(t += 50, false));
  assert(a.round(t += 50, true));
  for (int i = 0; i < 9; i++) assert(a.round(t += 50, false));
  assert(!a.round(t += 50, false) && !a.round(t += 50, false) && a.round(t += 50, true));
  // Transfers that time out make rounds of 0.3 s: still by the clock. One miss is never enough.
  assert(a.round(t += 300, false) && !a.round(t += 300, false));
  a.round(t, true);
  assert(a.round(t += 2000, false) && a.round(t += 50, true));
  // A line let go in the middle of a read is no 81.9 V.
  assert(!ina_bus_ok(0xFFFF) && ina_bus_ok(4000) && ina_bus_ok(0x7FFF));
  // One low reading and then none: no fault, neither while running nor after the switch.
  Rail r;
  for (uint32_t u = 0; u <= 400; u += 50) r.step(u, true, 5000);
  assert(r.state() == Rail::kReady);
  r.step(450, false, 4000);
  for (uint32_t u = 500; u < 1500; u += 50) r.step(u, false, 4000, false);
  assert(r.state() == Rail::kReady);
  r.step(1500, false, 4000);  // low again, more than 300 ms after the first
  assert(r.state() == Rail::kFault && r.last_fault() == Rail::kFaultUnder);
  Rail r3;
  for (uint32_t u = 0; u <= 5000; u += 50) r3.step(u, true, 0, false);
  assert(r3.state() == Rail::kSettling);
}

// Losses that come together, as current pulses would make them: every read is lost for
// burst_ms, then none for gap_ms. Port 0's monitor and port 1's on one bus, the rail's is fine.
static void test_lost_reads_in_bursts() {
  struct Case {
    uint32_t burst_ms, gap_ms;
    bool stays_on;
  };
  for (const Case &c : {Case{50, 50, true}, Case{100, 100, true}, Case{200, 50, true},
                        Case{450, 50, true}, Case{600, 1000, false}}) {
    Monitor mon;
    Port hit, other;
    Limiter lim;
    uint32_t now = 1000, offs = 0, last_off = 0, shortest = 0xffffffffu, retry = now;
    bool en = false, en2 = false;
    mon.round(now, true);
    lim.at_most(100);
    for (uint32_t t = 0; t < 600000; t += 50, now += 50) {
      const bool ok = t % (c.burst_ms + c.gap_ms) >= c.burst_ms;
      bool fresh = false;
      if (mon.here()) {
        fresh = ok;
        mon.round(now, ok);
      } else if (now - retry >= 2000) {
        retry = now;
        if (mon.may_try(now)) mon.round(now, ok);
      }
      const uint16_t before = lim.q8();
      lim.step(256, fresh || !mon.here());
      if (mon.here() && !fresh) assert(lim.q8() == before);  // blind: no brighter
      const bool was = en;
      en = hit.step(now, mon.here(), false);
      en2 = other.step(now, true, false);
      assert(en2);  // the other port never notices
      if (was && !en) {
        if (offs++) shortest = now - last_off < shortest ? now - last_off : shortest;
        last_off = now;
      }
    }
    if (c.stays_on) {
      assert(en && offs == 0);
    } else {
      // No flapping: the pauses grow to 32 s, so ten minutes see a few tries, not hundreds.
      assert(offs >= 1 && offs <= 30 && shortest >= 2000);
      assert(mon.back_ms() == ComeBack::kMaxMs);
    }
  }
  // An over-current in the first good read after a burst acts in that round.
  Limiter l;
  for (int i = 0; i < 9; i++) assert(l.step(256, false) == 256);
  assert(l.step(Limiter::over_q8(3200, 1600), true) == 128);
  assert(l.step(256, false) == 128 && l.step(256, true) == 130);
  assert(Limiter::over_q8(1600, 1600) == 256 && Limiter::over_q8(51, 0) == 0);
}

static void test_heartbeat() {
  Heartbeat h;
  assert(!h.stale(100000));  // not started
  assert(h.beat(1000) == 0 && h.beat(1300) == 300);
  assert(!h.stale(2800) && h.stale(2801) && h.silent_ms(2801) == 1501);
  assert(h.silent_ms(1299) == 0);  // the beat came between the clock read and this call
  // Rounds as slow as on a bus that is held, one after the other, are not silence.
  uint32_t t = 1300;
  for (int i = 0; i < 20; i++) {
    t += 1400;
    assert(!h.stale(t));
    h.beat(t);
  }
}

int main() {
  test_lost_reads();
  test_lost_reads_in_bursts();
  test_bus_fault();
  test_heartbeat();
  test_pdo();
  test_contract();
  test_ina_tmp();
  test_port();
  test_rail();
  test_budget();
  std::puts("mini_power_test: ok");
  return 0;
}
