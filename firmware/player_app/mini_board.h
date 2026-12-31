// splanc.mini native board driver (LM_BOARD_SPLANC_MINI builds): the LED power path
// (PD contract readout, 5/12 V rail select, the two eFuse ports with fault retry, the four
// INA226 monitors, the board thermometer) and a current limiter that keeps the strips inside
// the input's budget. Policies and formats: mini_power.h (host-tested). Hardware:
// hardware/splanc.mini/bringup/notes.md.
//
// Runs on its own low-priority task (20 Hz) over the sensor bus (sensor_bus_xfer). Settings
// persist in NVS ("ledmapper": mini_rail = 0/1 for 5/12 V, mini_pen = port enable bits).
#pragma once

#include <stddef.h>
#include <stdint.h>

#include "firmware/player_app/mini_power.h"

namespace mini_board {

// Why the ports are held off, and a stored 12 V isn't driven.
enum Hold12 : uint8_t {
  kHold12None = 0,
  kHold12Again = 1,  // a start broke off: tries again shortly
  kHold12Off = 2,    // three in a row: ports off, one more try every 10 minutes
  kHold12Wires = 3,  // a port that is off doesn't read as off
  kHold5Off = 4,     // as kHold12Off, at 5 V
};

struct Snapshot {
  uint32_t t_ms = 0;
  // INA226: 0 port 0, 1 port 1, 2 rail, 3 Qwiic.
  bool ina_ok[4] = {};
  int32_t ma[4] = {};
  uint32_t mv[4] = {};
  bool temp_ok = false;
  int32_t temp_mdeg = 0;
  bool pd_ok = false;
  lm_mini::Contract contract;
  bool exp_ok = false;
  uint8_t exp_in0 = 0;
  bool port_want[2] = {};
  lm_mini::Port::State port[2] = {};
  uint8_t port_tries[2] = {};
  uint32_t port_trips[2] = {};
  bool port_en[2] = {};
  lm_mini::Rail::State rail = lm_mini::Rail::kBoot;
  lm_mini::Rail::Fault rail_fault = lm_mini::Rail::kFaultNone;
  bool rail_want_12v = false, rail_sel_12v = false;
  Hold12 hold_12v = kHold12None;
  lm_mini::Budget budget{};
  uint16_t limit_q8 = 256;  // the current limiter's output scale (256 = none)
  uint32_t i2c_errors = 0;
};

// First thing in setup(): the USB-C controller's identity must be right before a host asks.
void early();
// After sensor_begin (the bus pins are known). Starts the task.
void begin();
// The brightest the mapping pattern and the counting probe get (25 %): they are full-scale
// colours on every LED, for minutes, and the app chooses their level.
constexpr uint32_t kMappingMax = 63;
#if defined(LM_MINI_12V_CEILING_PCT)
// DEMO ONLY: the brightest an LED gets while the rail is at 12 V or is to go there, 255 = no
// ceiling. The LED driver applies it to all light data (any task; lock-free).
uint32_t out_ceiling();
#endif
// The current limiter's scale for this frame, 256 = unlimited (render task; lock-free).
uint16_t limit_q8();
// Copy the latest state (any task).
void snapshot(Snapshot *out);
// Settings (loop task; persisted).
void set_rail_12v(bool v12);
void set_port(int port, bool on);
void clear_faults();
void set_qwiic(bool on);
// The on-board IMU (ICM-42670-P) into the sensor core's fusion: drains the samples the IMU
// task queued (loop task, player mutex held; sensor_bus.cpp's sensor_loop). No-op elsewhere.
void imu_feed();
// "[mini] ..." status line for the periodic report.
void log_status();
// Console: "MINI ..." lines (true = handled).
bool console(const char *line, size_t len);

}  // namespace mini_board

// The network side (board_power_ffi.rs: set_board_power / get_board_power) reaches the driver
// through these C entry points. On boards without the driver, supported = 0 and every set is
// refused.
extern "C" {
struct LmBoardPower {
  uint8_t supported;       // 1 on splanc.mini
  uint8_t rail_want_12v;   // requested setpoint (persisted)
  uint8_t rail_sel_12v;    // GPIO15 as driven
  uint8_t rail_state;      // lm_mini::Rail::State
  uint8_t rail_fault;      // lm_mini::Rail::Fault
  uint8_t pd;              // a USB PD contract is in place
  uint8_t port_want;       // bit n = port n enabled by the user (persisted)
  uint8_t qwiic_on;
  uint8_t port_state[2];   // lm_mini::Port::State
  uint8_t port_en[2];      // EN as driven
  uint8_t failsafe;        // ports held off: starts in a row broke off when they came on
  uint8_t ina_ok;          // bit i = INA226 i answered (0 port0, 1 port1, 2 rail, 3 qwiic)
  uint8_t hold_12v;        // why the ports are held off: mini_board::Hold12
  uint16_t limit_q8;       // the current limiter's scale, 256 = none
  uint32_t contract_mv, contract_ma;
  uint32_t rail_mv;
  int32_t rail_ma;
  uint32_t port_mv[2];
  int32_t port_ma[2];
  uint32_t port_trips[2];
  uint32_t budget_total_ma, budget_port_ma;
  uint32_t qwiic_mv;
  int32_t qwiic_ma;
  int32_t temp_mdeg;
  uint32_t i2c_errors;
  uint32_t t_ms;
};
static_assert(sizeof(LmBoardPower) == 88, "board_power_ffi.rs has the same layout");
// Refusal codes of lm_board_power_set.
enum {
  LM_BP_OK = 0,
  LM_BP_UNSUPPORTED = -1,
  LM_BP_BAD_VALUE = -2,  // a rail setpoint other than 5000 / 12000
};
void lm_board_power_get(LmBoardPower *out);
// -1 = leave unchanged. rail_mv: 5000 | 12000. port_mask: bits 0/1. qwiic: 0/1. clear: 1 =
// clear rail faults and port lockouts.
int32_t lm_board_power_set(int32_t rail_mv, int32_t port_mask, int32_t qwiic, int32_t clear);
}
