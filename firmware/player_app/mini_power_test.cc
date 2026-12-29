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
