// splanc.mini power path, host-tested core (mini_power_test.cc): the register formats and
// the policies of the native board driver (mini_board.cpp), kept free of I2C and GPIO so they
// can be tested on the host. Hardware facts are from hardware/splanc.mini/bringup/notes.md
// (sections 2, 3, 3a, 6) and the part datasheets cited inline.
//
//   PD sink  TPS25730D @0x20   contract fixed by its ADCIN straps (5-20 V, 1.5 A op / 5 A max);
//                              the host can only READ it (TI SLVUCJ7: 0x34 ACTIVE_CONTRACT_PDO,
//                              0x35 ACTIVE_CONTRACT_RDO, 0x30 RX_SOURCE_CAPS after 'GSrC').
//   LED rail TPS552882          5.0 V, or 11.9 V with GPIO15 high (feedback-divider switch).
//   Ports    TPS259474L x2      latch-off eFuses, EN = AW9523B P1_0/P1_1, PG||INA ALERT on P0_4/5.
//   Sense    INA226 x4          0x40 port 0, 0x41 port 1, 0x45 rail, 0x4F Qwiic.
//   Temp     TMP117 @0x48       next to the converter's FET.
#pragma once

#include <cstddef>
#include <cstdint>

namespace lm_mini {

// ---------------------------------------------------------------- I2C addresses / pins
constexpr uint8_t kAddrPd = 0x20;
constexpr uint8_t kAddrCompass = 0x30;
constexpr uint8_t kAddrInaPort0 = 0x40;
constexpr uint8_t kAddrInaPort1 = 0x41;
constexpr uint8_t kAddrInaRail = 0x45;
constexpr uint8_t kAddrInaQwiic = 0x4F;
constexpr uint8_t kAddrBaro = 0x46;
constexpr uint8_t kAddrTemp = 0x48;
constexpr uint8_t kAddrExpander = 0x5A;
constexpr uint8_t kAddrImu = 0x68;

constexpr int kGpioExpInt = 4;     // AW9523B INTN, active low, 10k pull-up
constexpr int kGpioExpReset = 5;   // AW9523B RSTN, 10k pull-down: drive high to run it
constexpr int kGpioQwiicEnN = 8;   // Qwiic power switch, active low (also a strap)
constexpr int kGpioStatusLed = 10; // orange, active low
constexpr int kGpioPowerLed = 11;  // green, active low
constexpr int kGpioRail12V = 15;   // high = 11.9 V LED rail (100k pull-down: 5 V in reset)

// ---------------------------------------------------------------- USB PD (TPS25730)
// TI SLVUCJ7 1.3.1: a register read is [reg] Sr [count][data...], a write [reg][count][data...];
// multi-byte fields are little endian.
constexpr uint8_t kPdRegRxSourceCaps = 0x30;  // header byte (2:0 = count) + 7 PDOs
constexpr uint8_t kPdRegActivePdo = 0x34;     // 6 bytes: PDO (4) + first-PDO bits 29:20 (2)
constexpr uint8_t kPdRegActiveRdo = 0x35;     // 4 bytes

inline uint32_t le32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

// A USB PD power data object (USB PD r3.1 6.4.1). Voltages in mV, current in mA, power in mW.
struct Pdo {
  enum Kind : uint8_t { kNone, kFixed, kBattery, kVariable, kPps } kind = kNone;
  uint32_t mv_min = 0, mv_max = 0;
  uint32_t ma = 0;  // max current (fixed, variable, PPS)
  uint32_t mw = 0;  // max power (battery)
};

inline Pdo decode_pdo(uint32_t raw) {
  Pdo p;
  if (raw == 0) return p;
  switch (raw >> 30) {
    case 0:  // fixed
      p.kind = Pdo::kFixed;
      p.mv_min = p.mv_max = ((raw >> 10) & 0x3FF) * 50;
      p.ma = (raw & 0x3FF) * 10;
      break;
    case 1:  // battery
      p.kind = Pdo::kBattery;
      p.mv_max = ((raw >> 20) & 0x3FF) * 50;
      p.mv_min = ((raw >> 10) & 0x3FF) * 50;
      p.mw = (raw & 0x3FF) * 250;
      break;
    case 2:  // variable
      p.kind = Pdo::kVariable;
      p.mv_max = ((raw >> 20) & 0x3FF) * 50;
      p.mv_min = ((raw >> 10) & 0x3FF) * 50;
      p.ma = (raw & 0x3FF) * 10;
      break;
    default:  // augmented: only SPR PPS (bits 29:28 = 00) is decoded
      if (((raw >> 28) & 3) != 0) return p;
      p.kind = Pdo::kPps;
      p.mv_max = ((raw >> 17) & 0xFF) * 100;
      p.mv_min = ((raw >> 8) & 0xFF) * 100;
      p.ma = (raw & 0x7F) * 50;
      break;
  }
  return p;
}

inline uint32_t pdo_max_mw(const Pdo &p) {
  if (p.kind == Pdo::kBattery) return p.mw;
  return (uint32_t)((uint64_t)p.mv_max * p.ma / 1000);
}

// The request data object of the active contract (fixed/variable form).
struct Rdo {
  uint8_t object_position = 0;  // 1-based index into the source caps; 0 = no contract
  bool capability_mismatch = false;
  uint32_t op_ma = 0, max_ma = 0;
};

inline Rdo decode_rdo(uint32_t raw) {
  Rdo r;
  r.object_position = (raw >> 28) & 7;
  r.capability_mismatch = (raw >> 26) & 1;
  r.op_ma = ((raw >> 10) & 0x3FF) * 10;
  r.max_ma = (raw & 0x3FF) * 10;
  return r;
}

// What the board may draw from its input.
struct Contract {
  bool pd = false;     // a PD contract is in place (else: Type-C/USB default power)
  uint32_t mv = 5000;  // VBUS
  uint32_t ma = 900;   // current the sink may draw (kNoPdMa without a contract)
  bool mismatch = false;
  uint32_t mw() const { return (uint32_t)((uint64_t)mv * ma / 1000); }
};

// The contract from the 0x34/0x35 register payloads (count byte already stripped). No PD
// contract (registers cleared: a plain 5 V source) = 5 V at kNoPdMa: Type-C current
// advertisement is not readable on this part; 900 mA is USB 3's default and what a powered
// hub port gives (the bench's), and the limiter backs off on the rail current anyway.
constexpr uint32_t kNoPdMa = 900;
inline Contract contract_from(const uint8_t *pdo6, const uint8_t *rdo4) {
  Contract c;
  const Pdo p = decode_pdo(pdo6 ? le32(pdo6) : 0);
  const Rdo r = decode_rdo(rdo4 ? le32(rdo4) : 0);
  // The active PDO alone says a contract is in place (0x34 is cleared on detach / hard reset).
  // The RDO is only trusted for its current limits when it names an object: this part's 0x35
  // reports 12 bytes against the TRM's 4, so its layout is not certain.
  if (p.kind == Pdo::kNone || p.mv_max == 0) {
    c.ma = kNoPdMa;
    return c;
  }
  c.pd = true;
  c.mv = p.kind == Pdo::kPps ? p.mv_max : p.mv_max;
  // The sink may draw up to what it asked for (its max) and the source offered.
  c.ma = p.ma ? p.ma : (p.mw && c.mv ? p.mw * 1000 / c.mv : 0);
  if (r.object_position) {
    if (r.max_ma && r.max_ma < c.ma) c.ma = r.max_ma;
    c.mismatch = r.capability_mismatch;
  }
  return c;
}

// ---------------------------------------------------------------- INA226
// TI INA226 datasheet: shunt LSB 2.5 uV, bus LSB 1.25 mV, ID 0xFE = 0x5449 / 0xFF = 0x2260.
constexpr uint8_t kInaRegConfig = 0x00, kInaRegShunt = 0x01, kInaRegBus = 0x02,
                  kInaRegCal = 0x05, kInaRegMask = 0x06, kInaRegLimit = 0x07,
                  kInaRegMfr = 0xFE, kInaRegDie = 0xFF;
constexpr uint16_t kInaMfrId = 0x5449, kInaDieId = 0x2260;
// Continuous shunt + bus, 1.1 ms each, 4 averages (AVG code 1; code 4 would be 128): a fresh
// value every 8.8 ms, fast enough for the 20 Hz limiter and the rail-switch trace.
constexpr uint16_t kInaConfig = 0x4000 | (1u << 9) | (4u << 6) | (4u << 3) | 7u;
constexpr uint16_t kInaMaskSol = 1u << 15;  // alert on shunt over-voltage (APOL 0: active low)

struct InaShunt {
  uint8_t addr;
  uint32_t shunt_uohm;  // 10 mOhm ports/rail, 50 mOhm Qwiic
};
constexpr InaShunt kInas[4] = {
    {kAddrInaPort0, 10000}, {kAddrInaPort1, 10000}, {kAddrInaRail, 10000}, {kAddrInaQwiic, 50000}};

// CAL for a 100 uA (10 mOhm) / 50 uA (50 mOhm) current LSB: 0.00512 / (LSB * R).
inline uint16_t ina_cal(uint32_t shunt_uohm) { return shunt_uohm >= 50000 ? 2048 : 5120; }

inline int32_t ina_current_ma(int16_t shunt_raw, uint32_t shunt_uohm) {
  // I = V / R = raw * 2.5 uV / R; in mA: raw * 2500 / R_uohm.
  return (int32_t)((int64_t)shunt_raw * 2500 / (int64_t)shunt_uohm);
}
// The bus register's top bit is always 0: a set one is a line that was let go mid-read (0xFFFF
// would be 81.9 V).
inline bool ina_bus_ok(uint16_t bus_raw) { return !(bus_raw & 0x8000); }
inline uint32_t ina_bus_mv(uint16_t bus_raw) { return (uint32_t)bus_raw * 5 / 4; }
// The alert limit register for a shunt over-voltage at `ma` (2.5 uV units).
inline uint16_t ina_sol_limit(uint32_t ma, uint32_t shunt_uohm) {
  const uint64_t nv = (uint64_t)ma * shunt_uohm;  // mA x uOhm = nV
  const uint64_t raw = nv / 2500;                 // 2.5 uV LSB
  return raw > 0x7FFF ? 0x7FFF : (uint16_t)raw;
}

// ---------------------------------------------------------------- TMP117
constexpr uint8_t kTmpRegTemp = 0x00, kTmpRegId = 0x0F;
inline bool tmp117_id_ok(uint16_t id) { return (id & 0x0FFF) == 0x117; }
inline int32_t tmp117_mdeg(int16_t raw) { return (int32_t)raw * 78125 / 10000; }  // 7.8125 m°C

// ---------------------------------------------------------------- AW9523B
constexpr uint8_t kExpRegIn0 = 0x00, kExpRegIn1 = 0x01, kExpRegOut0 = 0x02, kExpRegOut1 = 0x03,
                  kExpRegCfg0 = 0x04, kExpRegCfg1 = 0x05, kExpRegIntEn0 = 0x06,
                  kExpRegIntEn1 = 0x07, kExpRegId = 0x10, kExpRegGcr = 0x11;
constexpr uint8_t kExpId = 0x23;
// Port 0: bits 4/5 = port 0/1 fault (low = fault OR off OR ramping), 6 = Qwiic FAULT_N,
// 7 = Qwiic ALERT_N. Port 1: bits 0/1 = port 0/1 EN (high = on); 4-7 NC, reset level 1.
constexpr uint8_t kExpFault0 = 1u << 4, kExpFault1 = 1u << 5, kExpQwiicFault = 1u << 6,
                  kExpQwiicAlert = 1u << 7;
// Init (notes 3a): P0_4..7 inputs (P0 stays open drain: never set GCR bit 4), P1 outputs with
// both ENs low, interrupts only on the four inputs (06H/07H bits: 1 = masked).
struct RegWrite {
  uint8_t reg, val;
};
constexpr RegWrite kExpInit[] = {
    {kExpRegOut1, 0xF0}, {kExpRegCfg1, 0x00}, {kExpRegCfg0, 0xF0},
    {kExpRegIntEn0, 0x0F}, {kExpRegIntEn1, 0xFF},
};
inline uint8_t exp_out1(bool en0, bool en1) { return 0xF0 | (en0 ? 1 : 0) | (en1 ? 2 : 0); }

// ---------------------------------------------------------------- port enable / fault policy
// One eFuse port. The fault line is low while the port is off or still ramping (PG below
// 4.04 V), so it only means a fault once the port has been on for the ramp time.
//
// One low read is no trip. The eFuse also pulls PG low while it blocks reverse current (TI
// SLVSFC9C, Table 7-5), and it does that on a port without a strip: its output keeps its charge
// (4.7 uF into 142k) while the other port's load pulls the rail down for a moment. That ends by
// itself; a tripped TPS259474L stays off until EN goes low (Table 7-3). So a trip is a line that
// reads low throughout confirm_ms, and one high read proves there is none. Waiting costs nothing:
// the eFuse has switched off or limits the current without us. A low line at kPortTripMa or more
// (the monitor's alert pulls it) switches the port off at once.
//
// After a trip: drive EN low, back off (doubling), retry; after max_tries trips in a row the
// port locks out until the user turns it off and on again.
constexpr int32_t kPortTripMa = 1700;  // below the eFuse's 1.80 A minimum trip
struct PortPolicy {
  uint32_t ramp_ms = 100;        // dV/dt 0.2 V/ms: 12 V in ~60 ms (a slow part: ~160 ms)
  uint32_t confirm_ms = 2000;    // the line reads low throughout: a trip
  uint8_t confirm_reads = 10;    // and at least this many times
  uint32_t backoff_ms = 1000;    // first retry
  uint32_t max_backoff_ms = 30000;
  uint8_t max_tries = 5;
  uint32_t healthy_ms = 10000;   // on this long without a fault: the try count resets
};

class Port {
 public:
  enum State : uint8_t { kOff, kRamping, kOn, kBackoff, kLockout };
  static const char *name(State s) {
    switch (s) {
      case kOff: return "off";
      case kRamping: return "ramping";
      case kOn: return "on";
      case kBackoff: return "backoff";
      default: return "lockout";
    }
  }
  // want: the user/effect wants the port on AND the rail allows it. fault_low: the fault line
  // reads low. over: its monitor reads kPortTripMa or more; without a low
  // line that is a garbled read. Returns EN.
  bool step(uint32_t now, bool want, bool fault_low, bool over = false, const PortPolicy &p = PortPolicy()) {
    if (!want) {
      st_ = kOff;
      tries_ = 0;
      reads_ = 0;
      return false;
    }
    over = over && fault_low;
    switch (st_) {
      case kOff:
        start_ramp(now, p);
        break;
      case kRamping:
        if ((int32_t)(now - t_) >= 0) {
          if (over || latched(now, fault_low, p)) {
            trip(now, over, p);
          } else if (!fault_low) {
            st_ = kOn;
            t_ = now;
            reads_ = 0;
          }
        }
        break;
      case kOn:
        if (!fault_low && reads_) dipped(now - low_at_);
        if (over || latched(now, fault_low, p)) {
          trip(now, over, p);
        } else if (!fault_low && tries_ && (int32_t)(now - t_) >= (int32_t)p.healthy_ms) {
          tries_ = 0;
        }
        break;
      case kBackoff:
        if ((int32_t)(now - t_) >= 0) start_ramp(now, p);
        break;
      case kLockout:
        break;
    }
    return st_ == kRamping || st_ == kOn;
  }
  State state() const { return st_; }
  uint8_t tries() const { return tries_; }
  uint32_t trips() const { return trips_; }
  bool tripped_over() const { return over_; }  // the last trip was an over-current
  // The caller saw the line low and high again within one round.
  void glimpsed() {
    if (st_ == kOn && reads_ == 0) dipped(0);  // else step() counts the one it ends
  }
  // The dips since the last call, and the longest one (0: shorter than a round).
  uint32_t take_dips(uint32_t *longest_ms) {
    const uint32_t n = dips_;
    *longest_ms = longest_ms_;
    dips_ = longest_ms_ = 0;
    return n;
  }
  uint32_t dips() const { return dips_; }

 private:
  void dipped(uint32_t ms) {
    dips_++;
    if (ms > longest_ms_) longest_ms_ = ms;
  }
  // The line has read low every time for confirm_ms.
  bool latched(uint32_t now, bool fault_low, const PortPolicy &p) {
    if (!fault_low) {
      reads_ = 0;
      return false;
    }
    if (reads_ == 0) low_at_ = now;
    if (reads_ < 255) reads_++;
    return reads_ >= p.confirm_reads && now - low_at_ >= p.confirm_ms;
  }
  void start_ramp(uint32_t now, const PortPolicy &p) {
    st_ = kRamping;
    t_ = now + p.ramp_ms;
    reads_ = 0;
  }
  void trip(uint32_t now, bool over, const PortPolicy &p) {
    trips_++;
    over_ = over;
    reads_ = 0;
    if (++tries_ > p.max_tries) {
      st_ = kLockout;
      return;
    }
    uint32_t b = p.backoff_ms << (tries_ - 1);
    if (b > p.max_backoff_ms || b < p.backoff_ms) b = p.max_backoff_ms;
    st_ = kBackoff;
    t_ = now + b;
  }
  State st_ = kOff;
  uint8_t tries_ = 0;
  uint32_t trips_ = 0;
  uint32_t t_ = 0;
  bool over_ = false;
  uint8_t reads_ = 0;  // low reads in a row since low_at_
  uint32_t low_at_ = 0, dips_ = 0, longest_ms_ = 0;
};

// ---------------------------------------------------------------- LED rail 5 / 12 V
// "Change the setpoint only with both LED eFuses OFF and the strips unloaded" (design rule):
// a change request holds the ports off, waits for them to drain, switches GPIO15, waits for the
// converter to settle and checks the rail INA before the ports may come back. Any rail reading
// outside its band while settled is a fault: GPIO15 low (5 V never harms a 12 V strip; 12 V
// destroys a 5 V one), ports off. Too low a voltage comes back by itself (ComeBack), too high a
// one only by a user's action.
constexpr uint32_t kRail5Mv = 5000, kRail12Mv = 11900;
// How long a fault must stay away before the ports come back: 2 s, doubled each time it
// returns within a minute, so a loose contact can't make them flap.
class ComeBack {
 public:
  static constexpr uint32_t kFirstMs = 2000, kMaxMs = 32000, kCalmMs = 60000;
  void fault(uint32_t now) {
    const bool again = ended_ && now - ended_at_ < kCalmMs;
    ms_ = !again ? kFirstMs : ms_ * 2 > kMaxMs ? kMaxMs : ms_ * 2;
    waiting_ = true;
    fault_at_ = now;
  }
  // The wait since the last fault is up. True without one: a time never set must not count as
  // one, `now` passes every value (half its range after 25 days).
  bool due(uint32_t now) const { return !waiting_ || now - fault_at_ >= ms_; }
  void over(uint32_t now) {
    ended_ = true;
    waiting_ = false;
    ended_at_ = now;
  }
  uint32_t ms() const { return ms_; }

 private:
  bool ended_ = false, waiting_ = false;
  uint32_t ended_at_ = 0, fault_at_ = 0, ms_ = kFirstMs;
};

// At most once per `ms`, the first time at once, at any uptime.
class Every {
 public:
  bool due(uint32_t now, uint32_t ms) const { return !any_ || now - at_ >= ms; }
  void mark(uint32_t now) {
    any_ = true;
    at_ = now;
  }

 private:
  bool any_ = false;
  uint32_t at_ = 0;
};

inline uint32_t rail_nominal_mv(bool v12) { return v12 ? kRail12Mv : kRail5Mv; }

// Starts that broke off: the supply went away less than kGoodMs after the lamp switched to 12 V or
// switched a port on, at either voltage. The settings are the user's and stay as they are; after
// kMax in a row the ports are off, so that a short can't keep the lamp from being reached. Kept as
// one byte in flash, written before each try. A power-on counts: a short can pull the supply down
// so far that it looks like one. A planned restart and a crash of the firmware don't (safe_start.h
// looks after crashes).
class Tries {
 public:
  enum Hold : uint8_t { kNone, kWaiting, kOff };
  static constexpr uint8_t kMax = 3;
  // Up this long with the ports on: a good start, as in safe_start_core.h. A supply that gives up
  // later than that leaves at least this much time to reach the lamp in every start.
  static constexpr uint32_t kGoodMs = 60000;
  // A charger that shares its power may drop its output for a few seconds and offer it anew when
  // something else is plugged in. A 12 V that broke off within kEarlyMs is tried again after
  // kSettleMs; 5 V, or a break later than that, has nothing to wait for.
  static constexpr uint32_t kEarlyMs = 5000;
  static constexpr uint32_t kSettleMs = 20000;
  // After kMax in a row: one more try each time the lamp has run this long. A short that is still
  // there then costs one restart in ten minutes, which leaves time to connect, change a setting or
  // install an update in between.
  static constexpr uint32_t kAgainMs = 600000;
  // The byte: the count, or kHeld while the ports are held off; kLate = got past kEarlyMs.
  static constexpr uint8_t kHeld = 4, kLate = 0x80;

  // Once. `power`: this start followed a loss of power, not a planned restart or a crash.
  void start(uint32_t now, bool v12, uint8_t stored, bool power) {
    *this = Tries();
    stored_ = stored;
    t0_ = now;
    count_ = stored & ~kLate;
    bool wait = v12 && !(stored & kLate);
    if (count_ == kHeld) {  // switched off by hand while the ports were off: one try, at once
      count_ = kMax - 1;
      wait = false;
    } else if (count_ > kMax) {
      count_ = kMax;
    } else if (count_ && !power) {
      count_--;
      wait = false;
    }
    held_back_ = count_ >= kMax || (count_ > 0 && wait);
  }
  Hold hold(uint32_t now) {
    if (held_back_ && now - t0_ >= (count_ < kMax ? kSettleMs : kAgainMs)) held_back_ = false;
    return !held_back_ ? kNone : count_ < kMax ? kWaiting : kOff;
  }
  // This try is counted: a port may be switched on.
  bool counted() const { return raised_; }
  // Before 12 V or a port is switched on: true = write stored() first. Once per start, or per user's
  // action: a return after a dip must not wear the flash.
  bool raise(uint32_t now, bool v12) {
    if (raised_) return false;
    raised_ = true;
    v12_ = v12;
    t_ = now;
    if (count_ < kMax) count_++;
    return keep(count_);
  }
  // Every round: true = write stored().
  bool tick(uint32_t now) {
    if (hold(now) == kOff) return keep(kHeld);
    if (!raised_ || good_) return false;
    if (now - t_ >= kGoodMs) {
      good_ = true;
      count_ = 0;
      return keep(0);
    }
    return v12_ && now - t_ >= kEarlyMs && keep(count_ | kLate);
  }
  // The user chose a voltage, switched a port on or cleared the faults: true = write stored().
  bool clear() {
    count_ = 0;
    raised_ = held_back_ = good_ = false;
    return keep(0);
  }
  uint8_t count() const { return count_; }
  uint8_t stored() const { return stored_; }

 private:
  bool keep(uint8_t v) {
    const bool changed = v != stored_;
    stored_ = v;
    return changed;
  }
  uint8_t count_ = 0, stored_ = 0;
  bool raised_ = false, held_back_ = false, good_ = false, v12_ = false;
  uint32_t t0_ = 0, t_ = 0;
};

class Rail {
 public:
  enum State : uint8_t { kBoot, kDraining, kSettling, kReady, kFault };
  static const char *name(State s) {
    switch (s) {
      case kBoot: return "boot";
      case kDraining: return "draining";
      case kSettling: return "settling";
      case kReady: return "ready";
      default: return "fault";
    }
  }
  struct Out {
    bool sel_12v;      // GPIO15
    bool ports_allowed;
  };
  static constexpr uint32_t kDrainMs = 50;
  static constexpr uint32_t kSettleMs = 250;
  static constexpr uint32_t kBadMs = 300;  // out of band this long while ready = fault
  static constexpr uint32_t kHeldMs = 5000;  // 12 V for this long: it works on this supply
  // From 12 V down with the ports off, only the feedback divider surely loads the rail (the
  // converter skips pulses at light load): 80 uF into 131.6k reaches the 5 V band after 8 s,
  // 10 s with +20 % capacitance. Calculated, not measured.
  static constexpr uint32_t kFallMs = 20000;
  // A new 12 V waits this long for the eFuses to report "off" too, then it is refused: ports off,
  // no 12 V, until they have reported "off" for kWiresBackMs in one piece.
  static constexpr uint32_t kWiresMs = 5000;
  static constexpr uint32_t kWiresBackMs = 5000;

  // Once, before the first step: the stored setting, and whether 12 V has held since it was made.
  void start(bool v12, bool held_before) {
    want_12v_ = v12;
    ok_12v_ = v12 && held_before;
  }

  // Called every round, so only a changed wish does anything: it must not clear a fault.
  void request(bool v12) {
    if (v12 == want_12v_) return;
    want_12v_ = v12;
    ok_12v_ = held_12v_ = have_w_ = refused_ = false;
    st_ = kDraining;
    have_t_ = false;
  }
  // 12 V has to wait (Tries): the ports stay off, the rail at 5 V.
  void hold_12v(bool on) { hold_ = on; }
  // Clear a fault (user action): re-run the switch sequence to the wanted setpoint.
  void clear_fault() {
    refused_ = have_w_ = false;
    if (st_ == kFault) {
      st_ = kDraining;
      have_t_ = false;
    }
  }
  // The rail's monitor doesn't answer: that is no under-voltage. Ports off, and the sequence
  // runs again once it does.
  Out blind() {
    if (st_ != kFault) {
      st_ = kDraining;
      have_t_ = have_w_ = false;
    }
    good_ms_ = 0;
    have_good_ = false;
    return {sel_12v_, false};
  }
  // ports_off: both ENs are low, read back from the expander. rail_mv: the rail INA's bus voltage; fresh: read this round.
  // wires_off: both eFuses report "off" as well. Only a 12 V that has yet to hold needs it: the
  // strips may be 5 V ones. At a confirmed 12 V they are 12 V strips, and nobody has measured
  // what that line does on every board, so it must not keep the lamp dark.
  // Only a fresh reading is judged, so an under-voltage takes two that lie kBadMs apart.
  Out step(uint32_t now, bool ports_off, uint32_t rail_mv, bool fresh = true, bool wires_off = true) {
    if (!started_) {  // a restart may have left the rail at 12 V
      started_ = falling_ = true;
      fall_t_ = now;
    }
    if (falling_ && (now - fall_t_ >= kFallMs || (fresh && in_band(rail_mv)))) falling_ = false;
    switch (st_) {
      case kBoot:
        st_ = kDraining;
        have_t_ = false;
        [[fallthrough]];
      case kDraining:
        if (!ports_off || (want_12v_ && hold_)) {
          have_t_ = have_w_ = have_off_ = false;
          break;
        }
        if (want_12v_ && !ok_12v_ && !wires_off) {
          have_t_ = have_off_ = false;
          if (!have_w_) {
            w_t_ = now;
            have_w_ = true;
          }
          if (now - w_t_ >= kWiresMs) refused_ = true;
          break;
        }
        if (refused_) {
          if (!have_off_) {
            off_t_ = now;
            have_off_ = true;
          }
          if (now - off_t_ < kWiresBackMs) break;
          refused_ = false;
        }
        if (!have_t_) {
          t_ = now;
          have_t_ = true;
        }
        if ((int32_t)(now - t_) >= (int32_t)kDrainMs) {
          select(now, want_12v_);
          have_w_ = false;
          st_ = kSettling;
          t_ = now;
        }
        break;
      case kSettling:
        if (fresh && (int32_t)(now - t_) >= (int32_t)kSettleMs) {
          if (in_band(rail_mv)) {
            st_ = kReady;
            ready_t_ = now;
            have_bad_ = false;
          } else if (!(falling_ && rail_mv > kRail5Mv)) {
            fault(now, rail_mv > rail_nominal_mv(sel_12v_) + rail_nominal_mv(sel_12v_) / 5 ? kFaultOver
                                                                                     : kFaultNoSettle);
          }
        }
        break;
      case kReady:
        if (!fresh) break;
        if (in_band(rail_mv)) {
          have_bad_ = false;
          if (sel_12v_ && now - ready_t_ >= kHeldMs) held_12v_ = ok_12v_ = true;
        } else if (rail_mv > rail_nominal_mv(sel_12v_) + rail_nominal_mv(sel_12v_) / 5) {
          fault(now, kFaultOver);  // over-voltage: at once
        } else {
          if (!have_bad_) {
            bad_t_ = now;
            have_bad_ = true;
          }
          if ((int32_t)(now - bad_t_) >= (int32_t)kBadMs) fault(now, kFaultUnder);
        }
        break;
      case kFault:
        // GPIO15 is low, so this is about the 5 V band. Too much voltage stays off until someone
        // clears it: no part of the board protects a 5 V strip. So does 12 V that never worked.
        // Everything else comes back, to the voltage it had, once the rail was in band for the
        // whole wait. Only time between two good readings counts for that.
        if (!fresh || stays_off()) {
          have_good_ = false;
        } else if (!falling_ && rail_mv > kRail5Mv + kRail5Mv / 5) {
          fault_ = kFaultOver;
        } else if (!in_band(rail_mv)) {
          have_good_ = false;
          good_ms_ = 0;
        } else {
          if (have_good_) good_ms_ += now - good_at_;
          have_good_ = true;
          good_at_ = now;
          if (good_ms_ >= back_.ms()) {
            back_.over(now);
            st_ = kDraining;
            have_t_ = false;
          }
        }
        break;
    }
    return {sel_12v_, st_ == kReady};
  }
  enum Fault : uint8_t { kFaultNone, kFaultNoSettle, kFaultUnder, kFaultOver };
  State state() const { return st_; }
  // Only clear_fault() or another setting ends this fault.
  bool stays_off() const { return st_ == kFault && (fault_ == kFaultOver || (want_12v_ && !ok_12v_)); }
  bool held_12v() const { return held_12v_; }  // since the wish or the start
  bool ok_12v() const { return ok_12v_; }
  bool refused_12v() const { return refused_; }  // no 12 V: a port that is off doesn't read as off
  Fault last_fault() const { return fault_; }
  uint32_t back_ms() const { return back_.ms(); }
  bool want_12v() const { return want_12v_; }
  bool sel_12v() const { return sel_12v_; }
  // ±8 % at the setpoint (the design's ±5 % plus INA and load-side shunt drop).
  bool in_band(uint32_t mv) const {
    const uint32_t n = rail_nominal_mv(sel_12v_);
    return mv >= n - n * 8 / 100 && mv <= n + n * 8 / 100;
  }

 private:
  void select(uint32_t now, bool v12) {
    if (v12) {
      falling_ = false;
    } else if (sel_12v_) {
      falling_ = true;
      fall_t_ = now;
    }
    sel_12v_ = v12;
  }
  void fault(uint32_t now, Fault f) {
    fault_ = f;
    back_.fault(now);
    good_ms_ = 0;
    have_good_ = false;
    st_ = kFault;
    select(now, false);
  }
  State st_ = kBoot;
  Fault fault_ = kFaultNone;
  bool want_12v_ = false, sel_12v_ = false, ok_12v_ = false, held_12v_ = false;
  bool started_ = false, falling_ = false, have_w_ = false, refused_ = false;
  bool hold_ = false, have_off_ = false;
  uint32_t ready_t_ = 0, fall_t_ = 0, w_t_ = 0, off_t_ = 0;
  bool have_t_ = false, have_bad_ = false, have_good_ = false;
  uint32_t t_ = 0, bad_t_ = 0, good_at_ = 0, good_ms_ = 0;
  ComeBack back_;
};

// ---------------------------------------------------------------- power budget
// Notes 2: cap each port below the eFuse's minimum trip (1.80 A) and the total by the input:
// P_strips <= 0.96 x P_contract - P_logic. P_logic: the design's worst case is 5.4 W (every
// rail at its limit); the board itself draws about 1 W, so the default reserve is 1.5 W.
struct Budget {
  uint32_t port_ma[2];
  uint32_t total_ma;  // at the rail voltage, both ports together
  uint32_t strip_mw;
};
constexpr uint32_t kPortMaxMa = 1600;
constexpr uint32_t kLogicReserveMw = 1500;  // measured idle ~1 W (Wi-Fi on) + margin
// The LED rail is always the TPS552882's output (5 V or 12 V setpoint): strip power reaches
// the input through it, at ~90 % across the bench's load range (datasheet curves, 5-20 V in).
constexpr uint32_t kConverterEffPct = 90;
inline Budget budget(const Contract &c, uint32_t rail_mv, uint32_t logic_mw = kLogicReserveMw) {
  Budget b{};
  const uint32_t avail = c.mw() * 96 / 100;
  b.strip_mw = avail > logic_mw ? (avail - logic_mw) * kConverterEffPct / 100 : 0;
  b.total_ma = rail_mv ? (uint32_t)((uint64_t)b.strip_mw * 1000 / rail_mv) : 0;
  for (auto &p : b.port_ma) p = b.total_ma < kPortMaxMa ? b.total_ma : kPortMaxMa;
  return b;
}

// ---------------------------------------------------------------- the power task's own supervision
// Whether a chip still counts as there. Single lost reads are normal on a loaded board, so it
// takes kLostMs without one good read (a round tries twice). By the clock and not by rounds:
// transfers that time out make a round several times as long. One miss after a long round is
// still only one, so at least two.
class Answers {
 public:
  static constexpr uint32_t kLostMs = 500;
  bool round(uint32_t now, bool ok) {
    if (ok) {
      here_ = true;
      missed_ = 0;
      good_at_ = now;
    } else if (here_ && ++missed_ >= 2 && now - good_at_ >= kLostMs) {
      here_ = false;
    }
    return here_;
  }
  bool here() const { return here_; }

 private:
  bool here_ = false;
  uint32_t missed_ = 0, good_at_ = 0;
};

// A slow reading (USB contract every 2 s, temperature every second): its last value stands for
// kMisses - 1 failed reads in a row, then the caller takes the safe assumption.
class Kept {
 public:
  static constexpr uint8_t kMisses = 4;
  bool round(bool ok) {
    if (ok) {
      ever_ = true;
      missed_ = 0;
    } else if (missed_ < kMisses) {
      missed_++;
    }
    return ever_ && missed_ < kMisses;
  }
  bool lost() const { return missed_ >= kMisses; }

 private:
  bool ever_ = false;
  uint8_t missed_ = 0;
};

// Overtemp scale (Q8) from the board's thermometer: full output to 85 C, linear derate to dark
// at 100 C. Without a thermometer half output, what it allows at 92.5 C: never no limit.
constexpr int32_t kTempDerateMdeg = 85000, kTempDarkMdeg = 100000;
constexpr uint16_t kTempLostQ8 = 128;
inline uint16_t temp_q8(bool have, bool lost, int32_t mdeg) {
  if (!have) return lost ? kTempLostQ8 : 256;
  if (mdeg <= kTempDerateMdeg) return 256;
  if (mdeg >= kTempDarkMdeg) return 0;
  return (uint16_t)(256 * (kTempDarkMdeg - mdeg) / (kTempDarkMdeg - kTempDerateMdeg));
}

// One current monitor: whether it answers and, once lost, when it may be tried again.
class Monitor {
 public:
  bool may_try(uint32_t now) const { return !lost_ || back_.due(now); }
  // Its set-up or a round of reads. Returns whether its last reading still stands.
  bool round(uint32_t now, bool ok) {
    const bool was = answers_.here(), is = answers_.round(now, ok);
    if (was && !is) {
      back_.fault(now);
      lost_ = true;
    } else if (is && lost_) {
      back_.over(now);
      lost_ = false;
    }
    return is;
  }
  bool here() const { return answers_.here(); }
  uint32_t back_ms() const { return back_.ms(); }

 private:
  Answers answers_;
  ComeBack back_;
  bool lost_ = false;
};

// The current limiter's scale (Q8): fast attack, slow release. `fresh`: every monitor that
// counts was read this round; without that the scale may fall but not rise.
class Limiter {
 public:
  static uint32_t over_q8(int32_t ma, uint32_t lim) {
    if (lim == 0) return ma > 50 ? 0 : 256;
    return ma > 0 && (uint32_t)ma > lim ? lim * 256u / (uint32_t)ma : 256;
  }
  uint16_t step(uint32_t worst_q8, bool fresh) {
    if (worst_q8 < 256) {
      q8_ = (uint16_t)((uint32_t)q8_ * worst_q8 / 256);
      if (q8_ < 8) q8_ = 8;
    } else if (q8_ < 256 && fresh) {
      q8_ = q8_ + 2 > 256 ? 256 : q8_ + 2;  // ~6 s from floor to full
    }
    return q8_;
  }
  void at_most(uint16_t q8) {
    if (q8 < q8_) q8_ = q8;
  }
  uint16_t q8() const { return q8_; }

 private:
  uint16_t q8_ = 256;
};

// The bus lines are held low and a bus clear doesn't free them: no chip can be reached, so the
// port enables can't be either, and the caller drops them by wire. That state starts after
// kDeadMs and ends only when the bus has worked without a break for ComeBack's time.
class BusFault {
 public:
  static constexpr uint32_t kDeadMs = 1000;
  // Once a round. Returns true while the ports must stay off by wire.
  bool step(uint32_t now, bool held) {
    if (held != held_) {
      held_ = held;
      since_ = now;
    }
    const uint32_t t = now - since_;
    if (!dead_ && held_ && t >= kDeadMs) {
      back_.fault(now);
      dead_ = true;
    } else if (dead_ && !held_ && t >= back_.ms()) {
      back_.over(now);
      dead_ = false;
    }
    return dead_;
  }
  uint32_t back_ms() const { return back_.ms(); }

 private:
  ComeBack back_;
  bool held_ = false, dead_ = false;
  uint32_t since_ = 0;
};

// When the power task last FINISHED a round. Taken at the round's end: its start would count
// a round's own length, and the one before it, as silence.
class Heartbeat {
 public:
  static constexpr uint32_t kStaleMs = 1500;
  // Returns the gap since the round before (0 for the first one).
  uint32_t beat(uint32_t now) {
    const uint32_t gap = at_ ? now - at_ : 0;
    at_ = now ? now : 1;
    return gap;
  }
  uint32_t silent_ms(uint32_t now) const { return at_ && (int32_t)(now - at_) > 0 ? now - at_ : 0; }
  bool stale(uint32_t now) const { return silent_ms(now) > kStaleMs; }

 private:
  volatile uint32_t at_ = 0;
};

}  // namespace lm_mini
