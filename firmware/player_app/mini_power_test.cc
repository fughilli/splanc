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

// A port that comes on at `t`; returns the time of its first round as "on".
static uint32_t port_on(Port &p, uint32_t t) {
  while (p.state() != Port::kOn) {
    assert(p.step(t, true, false));
    t += 50;
  }
  return t;
}

// Rounds of 50 ms with the fault line held low until the port goes off; returns how long it took.
static uint32_t until_off(Port &p, uint32_t &t) {
  const uint32_t t0 = t;
  while (p.step(t, true, true)) t += 50;
  return t - t0;
}

static void test_port() {
  const PortPolicy pol;
  Port p;
  // Off -> ramping; the fault line is low during the ramp and means nothing.
  assert(p.step(0, true, true) && p.state() == Port::kRamping);
  assert(p.step(50, true, true) && p.state() == Port::kRamping);
  assert(p.step(100, true, false) && p.state() == Port::kOn);
  // A real trip: the eFuse is latched, so the line stays low. After 2 s of it EN goes low (which
  // is what clears the latch), 1 s of back-off, then a new ramp.
  uint32_t t = 200;
  assert(until_off(p, t) == 2000 && p.state() == Port::kBackoff && p.tries() == 1 && p.trips() == 1);
  assert(!p.tripped_over() && p.dips() == 0);
  assert(!p.step(t + 900, true, true));
  assert(p.step(t + 1000, true, true) && p.state() == Port::kRamping);
  assert(p.step(t + 1100, true, false) && p.state() == Port::kOn);
  // Healthy for 10 s: the count resets.
  assert(p.step(t + 11100, true, false) && p.tries() == 0);
  // Trips in a row back off doubling and lock out after max_tries.
  t = 20000;
  for (int i = 1; i <= pol.max_tries; i++) {
    assert(until_off(p, t) == 2000 && p.state() == Port::kBackoff && p.tries() == i);
    t += pol.backoff_ms << (i - 1);
    assert(p.step(t, true, true) && p.state() == Port::kRamping);
    t += pol.ramp_ms;
    assert(p.step(t, true, false) && p.state() == Port::kOn);
    t += 10;
  }
  assert(until_off(p, t) == 2000 && p.state() == Port::kLockout);
  assert(!p.step(t + 100000, true, false) && p.state() == Port::kLockout);
  // Only the user turning it off clears the lockout.
  assert(!p.step(t + 100001, false, false) && p.state() == Port::kOff);
  assert(p.step(t + 100002, true, true) && p.state() == Port::kRamping);
  assert(p.trips() == (uint32_t)pol.max_tries + 2);
  // A strip that is shorted from the start: the line never comes up. Off 2 s after the ramp time.
  Port s;
  uint32_t u = 0;
  assert(until_off(s, u) == pol.ramp_ms + pol.confirm_ms && s.state() == Port::kBackoff);
  // Long rounds: 2 s with fewer than ten reads are not enough.
  Port l;
  uint32_t v = port_on(l, 0);
  for (int i = 0; i < 9; i++) assert(l.step(v += 400, true, true));
  assert(!l.step(v += 400, true, true));
  // Across the clock's wrap.
  Port w;
  uint32_t x = port_on(w, 0xfffffa00u);
  assert(until_off(w, x) == 2000);
}

// A port without a strip beside one with a strip: the eFuse blocks reverse current and pulls the
// line low for a moment, again and again. The port stays on, nothing counts as a trip, and the
// limiter both ports share never dims the strip.
static void test_port_dips() {
  uint32_t seed = 7;
  auto rnd = [&](uint32_t n) {  // xorshift: two draws in a round must not hang together
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    return seed % n;
  };
  for (uint32_t percent : {1u, 30u, 85u}) {  // of the reads that find the line low
    Port empty, strip;
    Limiter lim;
    uint32_t now = 0, low = 0, off_edges = 0;
    bool was_e = false, was_s = false;
    for (int i = 0; i < 2 * 3600 * 20; i++, now += 50) {
      // As in the driver: a low line is read a second time in the same round.
      const bool first = i > 10 && rnd(100) < percent, line_low = first && rnd(100) < percent;
      if (first && !line_low) empty.glimpsed();
      low += first;
      const bool e = empty.step(now, true, line_low), s = strip.step(now, true, false);
      if (i > 10 && ((e && !was_e) || (s && !was_s))) lim.at_most(26);  // a port that comes on
      if (i > 10) lim.step(256, true);
      off_edges += was_e && !e;
      was_e = e;
      was_s = s;
      assert(e && s && lim.q8() == 256);
    }
    assert(off_edges == 0 && empty.trips() == 0 && empty.tries() == 0 && empty.state() == Port::kOn);
    uint32_t ms = 0;
    const uint32_t dips = empty.take_dips(&ms);
    assert(low > 0 && dips > 0 && dips <= low && ms < 2000);
    assert(empty.dips() == 0 && strip.take_dips(&ms) == 0);
  }
  // Exactly: low for 1.95 s and high once is a dip, and the 2 s start over.
  Port p;
  uint32_t t = port_on(p, 0);
  for (int k = 0; k < 3; k++) {
    for (int i = 0; i < 40; i++, t += 50) assert(p.step(t, true, true));
    assert(p.step(t, true, false) && p.state() == Port::kOn && p.trips() == 0);
    t += 50;
  }
  uint32_t ms = 0;
  assert(p.take_dips(&ms) == 3 && ms == 2000);
  assert(until_off(p, t) == 2000 && p.trips() == 1);
  // Switched off by the user with the line low: off at once, and nothing is carried over.
  Port q;
  t = port_on(q, 0);
  for (int i = 0; i < 30; i++, t += 50) assert(q.step(t, true, true));
  assert(!q.step(t, false, true) && q.state() == Port::kOff);
  t = port_on(q, t + 50);
  assert(until_off(q, t) == 2000);
}

// A slow part needs 160 ms for 12 V, more than the 100 ms of the ramp time: no trip.
static void test_port_slow_start() {
  for (uint32_t up_ms : {60u, 100u, 160u, 400u}) {
    Port p;
    for (uint32_t t = 0; t < 1000; t += 50) {
      assert(p.step(t, true, t < up_ms));
      const bool on = t >= up_ms && t >= 100;
      assert(p.state() == (on ? Port::kOn : Port::kRamping));
    }
    assert(p.trips() == 0 && p.dips() == 0 && p.tries() == 0);
  }
}

// Over-current: the monitor's alert pulls the line, off in the round that sees both.
static void test_port_over_current() {
  Port a;
  uint32_t u = port_on(a, 0);
  assert(a.step(u, true, false, true) && a.trips() == 0);  // the line is high: a garbled read
  assert(!a.step(u + 50, true, true, true) && a.state() == Port::kBackoff);
  assert(a.trips() == 1 && a.tripped_over());
  // In the middle of a wait for a latched trip, too.
  Port p;
  uint32_t t = port_on(p, 0);
  for (int i = 0; i < 5; i++, t += 50) assert(p.step(t, true, true));
  assert(!p.step(t, true, true, true) && p.tripped_over());
  // Charging a strip's capacitors during the ramp is none, at its end it is.
  Port q;
  assert(q.step(0, true, true, true) && q.step(50, true, true, true));
  assert(!q.step(100, true, true, true) && q.state() == Port::kBackoff);
  assert(kPortTripMa == 1700 && kPortTripMa > (int32_t)kPortMaxMa);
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
  // With 12 V chosen a fault sticks until cleared, although the task asks for 12 V every round.
  for (uint32_t u = 1300; u < 90000; u += 50) {
    r.request(true);
    o = r.step(u, true, 5000);
    assert(r.state() == Rail::kFault && !o.sel_12v && !o.ports_allowed);
  }
  r.clear_fault();
  r.step(90001, true, 5000);
  r.step(90100, true, 5000);
  o = r.step(90400, true, 11900);
  assert(r.state() == Rail::kReady && o.sel_12v);
  // Over-voltage faults at once.
  o = r.step(90500, false, 14400);
  assert(r.state() == Rail::kFault && r.last_fault() == Rail::kFaultOver && !o.sel_12v);
  // A rail that never reaches its band after the switch.
  Rail r2;
  r2.request(true);
  r2.step(0, true, 5000);
  r2.step(60, true, 5000);
  r2.step(400, true, 5000);
  assert(r2.state() == Rail::kFault && r2.last_fault() == Rail::kFaultNoSettle);
  // Never 12 V while a port may still be on: not without a read-back, however long.
  Rail r3;
  r3.request(true);
  for (uint32_t u = 0; u < 60000; u += 50) assert(!r3.step(u, u % 100 == 0, 5000).sel_12v);
}

// The task's use of it: request() every round, ports on when allowed. `mv` as a function of
// whether the ports are on. Returns the times the ports went on.
template <class F>
static int rail_run(Rail &r, uint32_t &now, uint32_t ms, F mv, uint32_t lost_every = 0) {
  int ons = 0;
  bool en = r.state() == Rail::kReady;
  for (uint32_t e = 0, n = 0; e < ms; e += 50, n++) {
    r.request(false);
    const bool on = r.step(now += 50, !en, mv(en), !(lost_every && n % lost_every == 0)).ports_allowed;
    ons += on && !en;
    en = on;
  }
  return ons;
}

static void test_rail_comes_back() {
  auto good = [](bool) { return 5000u; };
  Rail r;
  uint32_t now = 1000;
  assert(rail_run(r, now, 1000, good) == 1 && r.state() == Rail::kReady);
  // One sag: off, and back after 2 s in band (plus the drain and settle times).
  rail_run(r, now, 350, [](bool) { return 4000u; });
  assert(r.state() == Rail::kFault);
  assert(rail_run(r, now, 1900, good) == 0);
  assert(rail_run(r, now, 700, good) == 1);
  // Not while it is low, however long; the wait starts with the first good reading.
  rail_run(r, now, 60000, [](bool) { return 4000u; });
  assert(r.state() == Rail::kFault);
  assert(rail_run(r, now, 3000, good) == 0 && rail_run(r, now, 2000, good) == 1);  // 4 s: again within a minute
  // A rail that sags whenever a port is on: a few tries in ten minutes, not 86 a minute.
  const int tries = rail_run(r, now, 600000, [](bool on) { return on ? 4000u : 5000u; });
  assert(tries >= 5 && tries <= 25 && r.back_ms() == ComeBack::kMaxMs);
  // A quiet minute with the ports on: from 2 s again.
  while (r.state() != Rail::kReady) rail_run(r, now, 50, good);
  rail_run(r, now, 61000, good);
  rail_run(r, now, 350, [](bool) { return 4000u; });
  assert(r.state() == Rail::kFault && r.back_ms() == 2000);
  // Lost readings are not good ones: with every second one lost no time adds up.
  assert(rail_run(r, now, 20000, good, 2) == 0);
  rail_run(r, now, 60000, [](bool) { return 0u; }, 1);
  assert(r.state() == Rail::kFault);
  // Some are lost: later, but it comes.
  assert(rail_run(r, now, 4000, good, 5) == 1);
  // Too much: off at once, and it stays off, also when it is measured during another fault.
  rail_run(r, now, 50, [](bool) { return 6100u; });
  assert(r.state() == Rail::kFault && r.last_fault() == Rail::kFaultOver);
  assert(rail_run(r, now, 300000, good) == 0);
  r.clear_fault();
  assert(rail_run(r, now, 1000, good) == 1);
  rail_run(r, now, 350, [](bool) { return 4000u; });
  rail_run(r, now, 50, [](bool) { return 12000u; });
  assert(r.last_fault() == Rail::kFaultOver && rail_run(r, now, 300000, good) == 0);
}

// 12 V: the wish, its ports, a rail with a voltage of its own (`v`), a dip on demand.
struct Rig12 {
  Rail r;
  uint32_t now;
  double v = 5000;
  bool en = false;
  int ons = 0, to_12 = 0, writes = 0;
  bool flag = false;
  bool wires = true;  // the eFuses report "off" while their ports are off
  explicit Rig12(uint32_t t, double mv = 5000) : now(t), v(mv) {}
  void run(uint32_t ms, bool want, bool dip = false, double tau_ms = 10500) {
    for (uint32_t e = 0; e < ms; e += 50) {
      r.request(want);
      const bool off = !en, was = r.sel_12v();
      const Rail::Out o = r.step(now += 50, off, (uint32_t)v, true, wires);
      if (o.sel_12v && !was) {
        to_12++;
        assert(off);  // the ports read as off in the round that selects 12 V
        if (!r.held_12v() && !flag) writes++, flag = true;
      }
      if (flag && r.held_12v()) writes++, flag = false;
      ons += o.ports_allowed && !en;
      en = o.ports_allowed;
      if (dip) v = 4000;
      else if (o.sel_12v) v = 11900;
      else if (v > 5000) v = v * (1 - 50 / tau_ms) > 5000 ? v * (1 - 50 / tau_ms) : 5000;
      else v = 5000;
    }
  }
};

static void test_rail_12v_comes_back(uint32_t t0) {
  // Chosen now: until 12 V has held 5 s, a fault waits for the user.
  Rig12 a(t0);
  a.run(1000, false);
  a.run(2000, true);
  assert(a.r.state() == Rail::kReady && a.r.sel_12v() && !a.r.held_12v());
  a.run(500, true, true);
  a.run(300000, true);
  assert(a.r.stays_off() && !a.r.sel_12v() && a.to_12 == 1 && a.writes == 1);
  a.r.clear_fault();
  a.run(7000, true);
  assert(a.r.state() == Rail::kReady && a.r.held_12v() && a.to_12 == 2 && a.writes == 2);
  // It has held: a dip comes back to 12 V after 2 s in band, without a write.
  a.run(500, true, true);
  assert(a.r.state() == Rail::kFault && !a.r.stays_off() && a.r.back_ms() == 2000 && !a.r.sel_12v());
  a.run(1800, true);
  assert(!a.r.sel_12v());
  a.run(1200, true);
  assert(a.r.state() == Rail::kReady && a.r.sel_12v() && a.to_12 == 3 && a.writes == 2);
  // Again and again: longer each time, up to 32 s, still no write; 2 s after a quiet minute.
  const int before = a.to_12;
  for (int i = 0; i < 20; i++) {
    a.run(500, true, true);
    while (a.r.state() != Rail::kReady) a.run(50, true);
  }
  assert(a.r.back_ms() == ComeBack::kMaxMs && a.to_12 - before == 20 && a.writes == 2);
  a.run(120000, true);
  assert(a.r.state() == Rail::kReady && a.r.sel_12v());
  a.run(500, true, true);
  assert(a.r.back_ms() == 2000);
  // Set to 5 V meanwhile: never 12 V again.
  const int n = a.to_12;
  a.run(300000, false);
  assert(a.r.state() == Rail::kReady && a.to_12 == n && !a.r.held_12v());
  // Too much stays off, with 12 V that has held as well.
  Rig12 b(t0);
  b.r.start(true, true);
  b.run(10000, true);
  assert(b.r.held_12v() && b.writes == 2);
  b.v = 14400;
  b.run(300000, true);
  assert(b.r.stays_off() && b.r.last_fault() == Rail::kFaultOver && b.to_12 == 1);
  // Stored, but the lamp restarted before 12 V had held: one try, then it is the user's turn.
  Rig12 e(t0);
  e.r.start(true, false);
  e.run(2000, true);
  e.run(500, true, true);
  e.run(300000, true);
  assert(e.r.stays_off() && e.to_12 == 1);
  // The five seconds count from ready, not from the switch: without its monitor nothing holds.
  Rail g;
  uint32_t t = t0;
  g.start(true, false);
  for (int i = 0; i < 3; i++) g.step(t += 50, true, 5000);
  assert(g.sel_12v());
  for (int i = 0; i < 110; i++) g.blind(), t += 50;
  for (int i = 0; i < 60; i++) g.step(t += 50, true, 11900);
  assert(g.state() == Rail::kReady && !g.held_12v());
  for (int i = 0; i < 60; i++) g.step(t += 50, true, 11900);
  assert(g.held_12v());
  // A stored 12 V worked before: a dip right after the start comes back, with one flag write.
  Rig12 c(t0);
  c.r.start(true, true);
  c.run(1000, true);
  c.run(500, true, true);
  c.run(3000, true);
  assert(c.r.sel_12v() && c.r.state() == Rail::kReady && c.writes == 1);
  c.run(6000, true);
  assert(c.writes == 2 && c.r.held_12v());
}

static void test_rail_fault_wires(uint32_t t0) {
  // A new 12 V with a port that reads as on although it is off: no 12 V and no port on, for as
  // long as it reads like that.
  Rig12 a(t0);
  a.wires = false;
  a.run(1000, false);
  assert(a.en && a.ons == 1);
  a.run(Rail::kWiresMs - 100, true);
  assert(!a.en && !a.r.refused_12v() && a.r.state() == Rail::kDraining);
  a.run(1000, true);
  assert(a.r.refused_12v() && a.r.want_12v() && !a.en && a.ons == 1 && !a.r.sel_12v());
  a.run(300000, true);
  assert(a.to_12 == 0 && a.writes == 0 && a.ons == 1 && a.r.refused_12v());
  // It says "off" for a moment: not enough. For 5 s in one piece: 12 V by itself.
  a.wires = true;
  a.run(Rail::kWiresBackMs - 200, true);
  a.wires = false;
  a.run(100, true);
  a.wires = true;
  a.run(Rail::kWiresBackMs - 200, true);
  assert(a.to_12 == 0 && a.r.refused_12v() && !a.en);
  a.run(400, true);
  assert(a.to_12 == 1 && !a.r.refused_12v());
  a.run(6000, true);
  assert(a.r.held_12v() && a.en);
  // Confirmed now: the wires no longer keep the lamp dark, not after a dip and not at a start.
  a.wires = false;
  a.run(500, true, true);
  a.run(3000, true);
  assert(a.r.state() == Rail::kReady && a.r.sel_12v() && a.en);
  Rig12 b(t0);
  b.wires = false;
  b.r.start(true, true);
  b.run(1000, true);
  assert(b.to_12 == 1 && b.en && !b.r.refused_12v());
  // To 5 V and to 12 V again is a new wish. So is a stored one that never held.
  a.run(30000, false);
  a.run(6000, true);
  assert(a.r.refused_12v() && !a.r.sel_12v() && !a.en);
  // The user takes 5 V instead: the ports come on.
  a.run(2000, false);
  assert(!a.r.refused_12v() && a.r.state() == Rail::kReady && !a.r.sel_12v() && a.en);
  Rig12 c(t0);
  c.wires = false;
  c.r.start(true, false);
  c.run(7000, true);
  assert(c.to_12 == 0 && c.r.refused_12v() && !c.en);
  // Wires that say "off" for a round now and then don't start the time limit again.
  Rail e;
  uint32_t u = t0;
  e.start(true, false);
  for (int i = 0; i < 140; i++) {
    const Rail::Out o = e.step(u += 50, true, 5000, true, i % 20 == 7);
    assert(!o.sel_12v && !o.ports_allowed);
  }
  assert(e.refused_12v());
  // The time limit counts only while the expander confirms the ports are off, and in one piece.
  Rail d;
  uint32_t t = t0;
  d.start(true, false);
  for (int i = 0; i < 2000; i++) assert(!d.step(t += 50, i % 60 != 0, 5000, true, false).sel_12v && !d.refused_12v());
}

// A board whose settings survive a restart, wired up as the task does it. The supply goes away
// `after` ms after 12 V (`on_12v`) or a port comes on, `weak` more times.
struct Board12 {
  struct Nvs {
    bool v12 = true, ok = true;
    uint8_t tries = 0, ports = 1;
  } nvs;
  bool on_12v = false;
  int weak = 0, resets = 0, writes = 0;
  uint32_t after = 100, now = 0, up = 0, down = 0;
  bool en = false, going = false;
  bool wires = true;  // the eFuses report "off" while their ports are off
  double v = 5000;
  Rail r;
  Tries t;
  Tries::Hold hold = Tries::kNone;
  explicit Board12(uint32_t t0) : now(t0) {}
  void boot(bool power = true) {
    r = Rail();
    r.start(nvs.v12, nvs.ok);
    t.start(now, nvs.v12, nvs.tries, power);
    en = going = false, up = 0, v = 5000;
  }
  void keep(bool changed) {
    if (changed) nvs.tries = t.stored(), writes++;
  }
  void choose(bool v12) {  // set_rail_12v
    if (v12 != nvs.v12) nvs.ok = false;
    nvs.v12 = v12;
    keep(t.clear());
  }
  void port(bool on) {  // set_port
    nvs.ports = on;
    if (on) keep(t.clear());
  }
  void fails() {
    if (weak <= 0 || going) return;
    weak--, going = true, down = now + after;
  }
  // Runs for `ms`, through every reset.
  void run(uint32_t ms) {
    for (uint32_t e = 0; e < ms; e += 50) {
      now += 50, up += 50;
      r.request(nvs.v12);
      hold = t.hold(now);
      r.hold_12v(hold != Tries::kNone);
      const bool was = r.sel_12v(), was_en = en;
      const Rail::Out o = r.step(now, !en, (uint32_t)v, true, wires);
      if (o.sel_12v && !was) {
        keep(t.raise(now, true));
        if (on_12v) fails();
      }
      if (r.held_12v()) nvs.ok = true;
      const bool may = nvs.ports && o.ports_allowed && hold == Tries::kNone;
      en = may && (en || t.counted());
      keep(may && !en ? t.raise(now, r.want_12v()) : t.tick(now));
      if (en && !was_en) {
        assert((nvs.tries & ~Tries::kLate) >= 1 || up > Tries::kGoodMs);  // written before the port comes on
        if (!on_12v) fails();
      }
      assert(!(en && nvs.v12 && !o.sel_12v));  // 12 V chosen: never a port on at 5 V
      v = o.sel_12v ? 11900 : 5000;
      if (going && (int32_t)(now - down) >= 0) {
        resets++;
        boot();
      }
    }
  }
};

static void test_tries(uint32_t t0) {
  for (bool v12 : {true, false}) {
    // An undisturbed start: at once, and nothing is left of it after a minute.
    Board12 a(t0);
    a.nvs.v12 = v12;
    a.boot();
    a.run(1000);
    assert(a.en && a.r.sel_12v() == v12 && a.nvs.tries == 1);
    a.run(Tries::kGoodMs - 2000);
    assert(a.nvs.tries == (v12 ? 1 | Tries::kLate : 1));
    a.run(3000);
    assert(a.en && a.nvs.tries == 0 && a.writes == (v12 ? 3 : 2));
    a.run(3600000);
    assert(a.writes == (v12 ? 3 : 2) && a.resets == 0);
    // Three in a row, whenever in the first minute the supply goes: ports off, the settings stay,
    // no restart for ten minutes, then one each time. The writes: two each.
    for (uint32_t after : {100u, 1500u, 4500u, 8000u, 30000u, 59000u}) {
      Board12 d(t0);
      d.nvs.v12 = v12;
      d.weak = 1000, d.after = after;
      d.boot();
      d.run(4 * (after + 1000) + 3 * Tries::kSettleMs);
      assert(d.resets == 3 && !d.en && d.hold == Tries::kOff && d.nvs.v12 == v12 && d.nvs.tries == Tries::kHeld);
      d.run(Tries::kAgainMs - d.up - 1000);
      assert(d.resets == 3 && !d.en && !d.r.sel_12v());
      const int w = d.writes;
      d.run(10 * (Tries::kAgainMs + after + 1000));
      assert(d.resets >= 12 && d.resets <= 14 && d.nvs.v12 == v12 && d.writes - w <= 3 * 11);
      // The cause is gone: on by itself at the next try.
      d.weak = 0, d.going = false;
      d.run(Tries::kAgainMs + Tries::kGoodMs + 2000);
      assert(d.en && d.r.sel_12v() == v12 && d.nvs.tries == 0);
    }
    // Two, then it works: the next broken start counts from one again.
    Board12 c(t0);
    c.nvs.v12 = v12;
    c.weak = 2;
    c.boot();
    c.run(120000);
    assert(c.resets == 2 && c.en && c.nvs.tries == 0);
    c.weak = 1;
    c.boot();
    c.run(3000);
    assert(c.resets == 3 && (c.nvs.tries & ~Tries::kLate) <= 2 && c.hold != Tries::kOff);
    // Held, and somebody pulls the plug and puts it back: one try, at once.
    for (bool shorted : {true, false}) {
      Board12 h(t0);
      h.nvs.v12 = v12;
      h.weak = shorted ? 4 : 3;
      h.boot();
      h.run(60000);
      assert(h.hold == Tries::kOff && h.resets == 3);
      h.boot();
      h.run(1000);
      assert(shorted ? h.resets == 4 && h.hold == Tries::kOff && !h.en : h.resets == 3 && h.en);
      h.run(Tries::kGoodMs + 1000);
      assert(shorted ? !h.en && h.nvs.tries == Tries::kHeld : h.en && h.nvs.tries == 0);
    }
    // A planned restart or a crash right after the ports came on isn't counted, however often.
    Board12 p(t0);
    p.nvs.v12 = v12;
    p.boot();
    for (int i = 0; i < 20; i++) {
      p.run(2000);
      assert(p.en && p.hold == Tries::kNone);
      p.boot(false);
    }
  }
}

static void test_tries_wait(uint32_t t0) {
  // One dip while switching to 12 V: the ports stay off until the supply had 20 s, then 12 V.
  for (uint32_t after : {100u, 1500u, 4500u}) {
    Board12 b(t0);
    b.on_12v = true;
    b.weak = 1, b.after = after;
    b.boot();
    b.run(after + 1000);
    assert(b.resets == 1 && b.nvs.tries == 1 && b.nvs.v12 && !b.en && b.hold == Tries::kWaiting);
    b.run(Tries::kSettleMs - 1500);
    assert(!b.en && !b.r.sel_12v());
    b.run(9000);
    assert(b.en && b.r.held_12v() && b.resets == 1 && b.nvs.v12 && b.nvs.ok);
  }
  // Later than 5 s, or at 5 V: nothing to wait for.
  Board12 c(t0);
  c.weak = 1, c.after = 8000;
  c.boot();
  c.run(10000);
  assert(c.resets == 1 && c.en && c.r.sel_12v());
  Board12 d(t0);
  d.nvs.v12 = false;
  d.weak = 1;
  d.boot();
  d.run(2000);
  assert(d.resets == 1 && d.en);
  // A 12 V that is new and never held is the user's setting just the same.
  Board12 h(t0);
  h.nvs.v12 = false, h.nvs.ok = false;
  h.boot();
  h.run(2000);
  h.on_12v = true, h.weak = 1;
  h.choose(true);
  h.run(3000);
  assert(h.resets == 1 && h.nvs.v12 && !h.nvs.ok && !h.en);
  h.run(30000);
  assert(h.en && h.r.held_12v() && h.nvs.ok);
}

// A new 12 V with a port that reads as on although it is off: something else may feed that strip.
static void test_refused_12v(uint32_t t0) {
  Board12 a(t0);
  a.nvs.v12 = a.nvs.ok = false;
  a.boot();
  a.run(70000);
  assert(a.en && a.nvs.tries == 0);
  const int w = a.writes;
  a.wires = false;
  a.choose(true);
  a.run(3600000);
  // The setting stays 12 V; no 12 V, no port on (run() checks that in every round), no write.
  assert(a.r.refused_12v() && a.nvs.v12 && !a.nvs.ok && !a.en && !a.r.sel_12v() && a.writes == w);
  // The same after a restart, however often: it is no broken start.
  for (int i = 0; i < 5; i++) {
    a.boot();
    a.run(20000);
    assert(a.r.refused_12v() && !a.en && !a.r.sel_12v() && a.nvs.v12 && a.nvs.tries == 0);
  }
  // Chosen again, still not off: refused again.
  a.choose(true);
  a.run(20000);
  assert(a.r.refused_12v() && !a.en && !a.r.sel_12v());
  // 5 V instead: the port comes on at 5 V.
  a.choose(false);
  a.run(2000);
  assert(!a.r.refused_12v() && a.en && !a.r.sel_12v() && !a.nvs.v12);
  // 12 V once more; what fed the strip goes away: 12 V by itself, and confirmed after its 5 s.
  a.choose(true);
  a.run(20000);
  assert(a.r.refused_12v() && !a.en);
  a.wires = true;
  a.run(Rail::kWiresBackMs - 200);
  assert(!a.r.sel_12v() && !a.en);
  a.run(8000);
  assert(a.en && a.r.held_12v() && a.nvs.ok && a.resets == 0);
}

static void test_tries_user(uint32_t t0) {
  // Held at 12 V, and the user chooses 12 V again: at once.
  Board12 e(t0);
  e.weak = 3;
  e.boot();
  e.run(60000);
  assert(e.hold == Tries::kOff);
  e.choose(true);
  e.run(1000);
  assert(e.en && e.r.sel_12v() && e.nvs.tries == 1 && e.nvs.ok);
  // Back to 5 V instead: the ports come on at 5 V, never 12 V again.
  Board12 f(t0);
  f.weak = 3;
  f.boot();
  f.run(60000);
  f.choose(false);
  f.run(1000);
  assert(f.en && !f.r.sel_12v() && !f.nvs.v12);
  f.boot();
  f.run(2 * Tries::kAgainMs);
  assert(f.en && !f.r.sel_12v() && f.resets == 3 && f.nvs.tries == 0);
  // The same with a short that takes the supply down at 5 V as well: three more, then ports off
  // again, not a loop.
  Board12 g(t0);
  g.weak = 1000;
  g.boot();
  g.run(60000);
  assert(g.resets == 3);
  g.choose(false);
  g.run(20000);
  assert(g.resets == 6 && !g.en && g.hold == Tries::kOff && !g.nvs.v12);
  g.run(Tries::kAgainMs - 30000);
  assert(g.resets == 6);
  // Switching the port off and on is a choice too, and as bounded.
  g.port(false);
  g.run(2 * Tries::kAgainMs);
  assert(g.resets == 6 && !g.en);
  g.port(true);
  g.run(20000);
  assert(g.resets == 9 && !g.en && g.hold == Tries::kOff);
  // A shorted port switched on hours after a good start.
  Board12 k(t0);
  k.nvs.v12 = false, k.nvs.ports = 0;
  k.boot();
  k.run(7200000);
  assert(k.writes == 0);
  k.weak = 1000;
  k.port(true);
  k.run(20000);
  assert(k.resets == 3 && !k.en && k.hold == Tries::kOff);
  // While it waits after one dip: 5 V now.
  Board12 m(t0);
  m.on_12v = true, m.weak = 1;
  m.boot();
  m.run(5000);
  assert(m.hold == Tries::kWaiting);
  m.choose(false);
  m.run(61000);
  assert(m.en && !m.r.sel_12v() && m.nvs.tries == 0 && m.resets == 1);
  // The byte: 1 from an older image, a damaged one, one left over at 5 V.
  Tries t;
  t.start(t0, true, 1, true);
  assert(t.hold(t0) == Tries::kWaiting);
  t.start(t0, true, 0x55, true);
  assert(t.hold(t0) == Tries::kOff && t.count() == 3);
  t.start(t0, false, 1, true);
  assert(t.hold(t0) == Tries::kNone && t.count() == 1);
  // The wait doesn't come back when millis() wraps.
  t.start(t0, true, 3, true);
  assert(t.hold(t0 + Tries::kAgainMs) == Tries::kNone && t.hold(t0 + 5) == Tries::kNone);
}

// Over-current on one port at 12 V: that port goes off and the rest stays as it is.
static void test_over_current_keeps_12v(uint32_t t0) {
  Rail r;
  Port p[2];
  const PortPolicy pol;
  r.start(true, true);
  uint32_t now = t0;
  double v = 5000;
  bool en[2] = {};
  bool shorted = false, was_on = false;
  int offs = 0;
  for (int i = 0; i < 2400; i++) {
    now += 50;
    if (i == 400) shorted = true;
    // The short pulls the rail down for two rounds, less than Rail::kBadMs.
    if (i > 400 && en[0] && !was_on) v = 9000;
    was_on = en[0] && shorted;
    const Rail::Out o = r.step(now, !en[0] && !en[1], (uint32_t)v);
    v = o.sel_12v ? 11900 : 5000;
    const bool bad = shorted && en[0];
    en[0] = p[0].step(now, o.ports_allowed, !en[0] || bad, bad, pol);
    en[1] = p[1].step(now, o.ports_allowed, !en[1], false, pol);
    if (i < 100) continue;
    assert(r.state() == Rail::kReady && r.sel_12v() && r.want_12v());
    assert(en[1] && p[1].trips() == 0 && p[1].state() == Port::kOn);
    offs += bad && !en[0];
  }
  assert(offs >= 1 && p[0].trips() >= 1 && p[0].tripped_over() && p[0].state() == Port::kLockout && !en[0]);
}

static void test_rail_falls_slowly(uint32_t t0) {
  // 12 -> 5 V, by a user and across a restart: the ports wait for the band, it is no fault.
  for (double tau : {50.0, 1000.0, 10500.0, 12600.0}) {
    Rig12 a(t0);
    a.r.start(true, true);
    a.run(10000, true);
    const int ons = a.ons;
    a.run(50, false, false, tau);
    for (int i = 0; i < 300 && a.r.state() != Rail::kReady; i++) {
      assert(a.r.state() != Rail::kFault && !a.en);
      a.run(50, false, false, tau);
    }
    assert(a.r.state() == Rail::kReady && a.v <= 5400 && a.ons == ons + 1);
    Rig12 b(t0, 11900);
    b.run(15000, false, false, tau);
    assert(b.r.state() == Rail::kReady && b.ons == 1);
  }
  // A dip while 12 V feeds a rail that then falls slowly: still a dip.
  Rig12 d(t0);
  d.r.start(true, true);
  d.run(10000, true);
  d.v = 10000;
  for (int i = 0; i < 8; i++) d.v = 10000, d.run(50, true, false, 10500), d.v = 10000;
  assert(d.r.state() == Rail::kFault && d.r.last_fault() == Rail::kFaultUnder);
  d.run(15000, true);
  assert(d.r.state() == Rail::kReady && d.r.sel_12v());
  // One that doesn't fall is over-voltage after kFallMs, ports off all along.
  Rig12 s(t0);
  s.r.start(true, true);
  s.run(10000, true);
  s.run(Rail::kFallMs - 200, false, false, 1e9);
  assert(!s.en && s.r.state() == Rail::kSettling);
  s.run(1000, false, false, 1e9);
  assert(!s.en && s.r.stays_off() && s.r.last_fault() == Rail::kFaultOver);
}

// millis() passes every value: waits that were never set, or long over, must not block.
static void test_uptime() {
  for (uint32_t t0 : {0u, 0x7FFFF000u, 0x80000000u, 0x90000000u, 0xC0000000u, 0xFFFFF000u}) {
    Every e;
    assert(e.due(t0, 250));
    e.mark(t0);
    assert(!e.due(t0 + 249, 250) && e.due(t0 + 250, 250) && e.due(t0 + 0x90000000u, 250));
    ComeBack c;
    assert(c.due(t0));  // the bus or the watchdog took the expander down, not a fault of its own
    c.fault(t0);
    assert(!c.due(t0 + 1999) && c.due(t0 + 2000) && c.due(t0 + 0x90000000u));
    c.over(t0 + 2500);
    assert(c.due(t0 + 2500) && c.due(t0 + 0x90000000u));
    // A monitor missing for a month is still tried.
    Monitor m;
    uint32_t t = t0;
    m.round(t, true);
    for (int i = 0; i < 30; i++) m.round(t += 50, false);
    assert(!m.here());
    for (uint32_t d : {5000u, 0x7FFFFFFFu, 0x80000000u, 0xA0000000u}) assert(m.may_try(t + d));
    BusFault b;
    for (int i = 0; i < 30; i++) b.step(t += 50, true);
    assert(b.step(t, true));
    for (int i = 0; i < 60; i++) b.step(t += 50, false);
    assert(!b.step(t, false));
    Rail r;
    uint32_t now = t0;
    auto good = [](bool) { return 5000u; };
    assert(rail_run(r, now, 1000, good) == 1);
    rail_run(r, now, 350, [](bool) { return 4000u; });
    assert(r.state() == Rail::kFault && rail_run(r, now, 3000, good) == 1);
    test_rail_12v_comes_back(t0);
    test_rail_falls_slowly(t0);
    test_rail_fault_wires(t0);
    test_tries(t0);
    test_tries_wait(t0);
    test_tries_user(t0);
    test_refused_12v(t0);
    test_over_current_keeps_12v(t0);
  }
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
    // A latched trip is found although reads get lost: only good ones count.
    const uint32_t t_low = now;
    while (en) round(5000, true);
    assert(port.state() == Port::kBackoff && now - t_low >= 2000 && now - t_low <= 2600);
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
    // A measured under-voltage is a fault, and a monitor that doesn't answer doesn't end it.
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

static void test_slow_readings() {
  Kept k;
  assert(!k.round(false) && !k.lost());  // never read yet: no value, and not lost either
  assert(k.round(true));
  for (int n = 0; n < 5; n++) {
    for (int i = 0; i < 3; i++) assert(k.round(false) && !k.lost());
    assert(k.round(true));
  }
  for (int i = 0; i < 3; i++) assert(k.round(false));
  for (int i = 0; i < 1000; i++) assert(!k.round(false) && k.lost());
  assert(k.round(true) && !k.lost());
  // The heat limit: held while the last value stands, half without one, never lifted.
  assert(temp_q8(true, false, 25000) == 256 && temp_q8(true, false, 85000) == 256);
  assert(temp_q8(true, false, 92500) == 128 && temp_q8(true, false, 100000) == 0);
  assert(temp_q8(false, true, 25000) == 128 && temp_q8(false, false, 0) == 256);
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
  test_slow_readings();
  test_heartbeat();
  test_pdo();
  test_contract();
  test_ina_tmp();
  test_port();
  test_port_dips();
  test_port_slow_start();
  test_port_over_current();
  test_rail();
  test_rail_comes_back();
  test_uptime();
  test_budget();
  std::puts("mini_power_test: ok");
  return 0;
}
