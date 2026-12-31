// splanc.mini native board driver: see mini_board.h. Compiled into every C6 player, active
// only in LM_BOARD_SPLANC_MINI builds (elsewhere the functions are no-ops).
#include "firmware/player_app/mini_board.h"

#if defined(LM_BOARD_SPLANC_MINI)

#include <Arduino.h>
#include <Preferences.h>
#include "esp_private/esp_clk.h"  // esp_clk_rtc_time: us since power-on
#include <driver/gpio.h>
#include <esp_attr.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <math.h>

#include <driver/i2c_master.h>
#include <driver/rtc_io.h>
#include <esp_random.h>
#include <esp_rom_sys.h>
#include <freertos/semphr.h>
#if defined(LM_MINI_BUS_TEST)
#include "firmware/player_app/planned_restart.h"
#endif
#include "firmware/player_app/incident.h"  // why 12 V is held back: a record for Events (weak)
#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"

using namespace lm_mini;

namespace mini_board {
namespace {

constexpr uint32_t kPeriodMs = 50;
constexpr uint32_t kPdPeriodMs = 2000;
constexpr uint32_t kTempPeriodMs = 1000;
// Fault lines are only trusted with the expander answering; without it the ports stay off.
constexpr uint16_t kSoftStartQ8 = 26;  // ~1/10
constexpr uint32_t kDipLogMs = 60000;

portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;
Snapshot g_snap;                       // published under g_mux
volatile uint16_t g_limit_q8 = 256;    // read by the render task
// TMP117 sits by Q3 and reads copper (bring-up notes §5.4): derate from 85 C, dark at 100 C.
Heartbeat g_beat;                      // the power task's last completed round (watchdog)
volatile bool g_bus_held = false;      // the bus lines are held low: transfers fail at once
volatile bool g_bus_dead = false, g_wdog_held = false;  // either one holds the expander in reset
// Since the last status line: the longest gap between rounds, and the longest round itself.
volatile uint32_t g_gap_max_ms = 0, g_round_max_us = 0;
volatile bool g_want_12v = false, g_sel_12v = false;
bool g_boot_12v = false;     // the stored setting
bool g_boot_12v_ok = false;  // 12 V has held since that setting was made
volatile uint8_t g_port_want = 0x3;    // bit n = port n enabled by the user
volatile bool g_clear = false;
bool g_qwiic_on = true;
uint8_t g_boot_tries = 0;              // mini_r12try: starts in a row that broke off (Tries)
volatile bool g_chosen = false;        // the user acted: a voltage, a port switched on, faults cleared
TaskHandle_t g_task = nullptr;
uint32_t g_i2c_errors = 0;

// Rail-switch trace: the rail monitor every ~5 ms for 600 ms after GPIO15 changes, kept in
// RTC memory that survives a reset, so a switch that takes the board down is still
// readable on the next boot.
constexpr uint32_t kTraceMagic = 0x4d52544bu;  // "MRTK"
constexpr int kTraceN = 120;
struct RailTrace {
  uint32_t magic;
  uint8_t to_12v;
  uint8_t done;  // 1 = the window finished without a reset
  uint16_t n;
  uint16_t dt_ms[kTraceN];
  uint16_t mv[kTraceN];
  int16_t ma[kTraceN];
};
RTC_NOINIT_ATTR RailTrace g_trace;

void trace_print(const char *why) {
  if (g_trace.magic != kTraceMagic || g_trace.n == 0 || g_trace.n > kTraceN) return;
  Log().printf("[mini] rail trace (%s): switch to %s, %u samples, %s\n", why,
               g_trace.to_12v ? "12 V" : "5 V", g_trace.n,
               g_trace.done ? "completed" : "INTERRUPTED BY A RESET");
  char line[200];
  size_t o = 0;
  for (int i = 0; i < g_trace.n; i++) {
    o += snprintf(line + o, sizeof line - o, " %u:%u/%d", g_trace.dt_ms[i], g_trace.mv[i],
                  g_trace.ma[i]);
    if (o > sizeof line - 24 || i == g_trace.n - 1) {
      Log().printf("[mini]  t:mV/mA%s\n", line);
      o = 0;
    }
  }
}

void nvs_put(const char *key, uint8_t v) {
  Preferences p;
  if (p.begin("ledmapper", false)) {
    p.putUChar(key, v);
    p.end();
  }
}

// The on-board bus (PD controller, INA226 x4, expander, thermometer, and the compass / baro /
// IMU) on the LP I2C controller: its pins are fixed at IO6 SDA / IO7 SCL, which is where the
// board routes it, leaving the HP controller to the sensor bus on the Qwiic port. Pull-ups
// are on the board (3V3A).
constexpr uint32_t kBusHz = 400000;
constexpr int kXferMs = 20;
i2c_master_bus_handle_t g_bus = nullptr;
SemaphoreHandle_t g_bus_mtx = nullptr;
struct Dev {
  uint8_t addr;
  i2c_master_dev_handle_t h;
};
Dev g_devs[12] = {};

bool bus_up() {
  if (g_bus) return true;
  i2c_master_bus_config_t bc = {};
  bc.i2c_port = LP_I2C_NUM_0;
  bc.sda_io_num = GPIO_NUM_6;
  bc.scl_io_num = GPIO_NUM_7;
  bc.lp_source_clk = LP_I2C_SCLK_DEFAULT;
  bc.glitch_ignore_cnt = 7;
  bc.flags.enable_internal_pullup = false;
  const esp_err_t e = i2c_new_master_bus(&bc, &g_bus);
  if (e != ESP_OK) {
    g_bus = nullptr;
    Log().printf("[mini] LP I2C bus create failed: %d\n", e);
    return false;
  }
  return true;
}

i2c_master_dev_handle_t dev(uint8_t addr) {
  for (auto &d : g_devs)
    if (d.h && d.addr == addr) return d.h;
  for (auto &d : g_devs) {
    if (!d.h) {
      i2c_device_config_t dc = {};
      dc.dev_addr_length = I2C_ADDR_BIT_LEN_7;
      dc.device_address = addr;
      dc.scl_speed_hz = kBusHz;
      if (i2c_master_bus_add_device(g_bus, &dc, &d.h) != ESP_OK) {
        d.h = nullptr;
        return nullptr;
      }
      d.addr = addr;
      return d.h;
    }
  }
  return nullptr;
}

#if defined(LM_MINI_BUS_TEST)
#include "mini_bus_test.h"
#endif

// Both lines idle high. Every caller holds g_bus_mtx, so a low line is not our own transfer.
bool lines_free() {
  for (int i = 0; i < 5; i++) {
    if (rtc_gpio_get_level(GPIO_NUM_6) && rtc_gpio_get_level(GPIO_NUM_7)) return true;
    esp_rom_delay_us(10);
  }
  return false;
}

// Clearing a held bus: the driver SPINS for up to 50 ms (s_i2c_master_clear_bus), so this runs
// only in the IMU task, below the renderer and the network loop. While g_bus_held is set nobody
// else takes the mutex, so the wait can't be inherited by a higher task either.
void bus_recover() {
  static Every tried;
  if (!g_bus_held || !tried.due(millis(), 250)) return;
  xSemaphoreTake(g_bus_mtx, portMAX_DELAY);
  const bool ok = i2c_master_bus_reset(g_bus) == ESP_OK && lines_free();
  xSemaphoreGive(g_bus_mtx);
  if (ok) g_bus_held = false;
  tried.mark(millis());
}

int xfer(uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd, size_t rn) {
  if (!g_bus_mtx || g_bus_held) return -1;
  xSemaphoreTake(g_bus_mtx, portMAX_DELAY);
  int r = -1;
  if (bus_up()) {
    i2c_master_dev_handle_t h = nullptr;
    if (!lines_free()) {
      g_bus_held = true;
    } else if ((h = dev(addr)) != nullptr) {
#if defined(LM_MINI_BUS_TEST)
      const esp_err_t e = mini_bus_test::active() ? mini_bus_test::xfer(addr, wr, wn, rd, rn)
                          : rn ? i2c_master_transmit_receive(h, wr, wn, rd, rn, kXferMs)
                               : i2c_master_transmit(h, wr, wn, kXferMs);
#else
      const esp_err_t e = rn ? i2c_master_transmit_receive(h, wr, wn, rd, rn, kXferMs)
                             : i2c_master_transmit(h, wr, wn, kXferMs);
#endif
      r = e == ESP_OK ? 0 : -1;
      // A timeout leaves the driver's state machine stuck (every later transfer then fails
      // with ESP_ERR_INVALID_STATE until a reset), which turns one glitch into a run. With the
      // lines free the reset takes microseconds; held ones are left to bus_recover.
      if (e == ESP_ERR_TIMEOUT || e == ESP_ERR_INVALID_STATE) {
        g_bus_held = !lines_free() || i2c_master_bus_reset(g_bus) != ESP_OK;
      }
    }
  }
  xSemaphoreGive(g_bus_mtx);
  if (r != 0) g_i2c_errors++;
  return r;
}
bool wr8(uint8_t addr, uint8_t reg, uint8_t v) {
  const uint8_t b[2] = {reg, v};
  return xfer(addr, b, 2, nullptr, 0) == 0;
}
bool rd8(uint8_t addr, uint8_t reg, uint8_t *v) { return xfer(addr, &reg, 1, v, 1) == 0; }
bool wr16be(uint8_t addr, uint8_t reg, uint16_t v) {
  const uint8_t b[3] = {reg, (uint8_t)(v >> 8), (uint8_t)v};
  return xfer(addr, b, 3, nullptr, 0) == 0;
}
bool rd16be(uint8_t addr, uint8_t reg, uint16_t *v) {
  uint8_t b[2];
  if (xfer(addr, &reg, 1, b, 2) != 0) return false;
  *v = (uint16_t)((b[0] << 8) | b[1]);
  return true;
}
// TPS25730 register read: [reg] Sr [count][data...] (TI SLVUCJ7 1.3.1). Returns the count the
// part reported (may exceed n: the rest is not read), or -1.
int pd_read(uint8_t reg, uint8_t *data, size_t n) {
  uint8_t buf[66];
  if (n > sizeof buf - 1) n = sizeof buf - 1;
  if (xfer(kAddrPd, &reg, 1, buf, n + 1) != 0) return -1;
  memcpy(data, buf + 1, n);
  return buf[0];
}

// The TPS25730's default Discover Identity answer (TX Identity, 0x47) claims a USB host that
// cannot be a USB device and is not a UFP (ID Header 0x81000451). A Mac asks right after the
// contract and, told that, takes USB data off the port: the console drops about 2 s after a
// direct USB-C plug-in, CC stays attached, and data never returns (a USB-A path has no PD, so
// it never asks). Rewrite it as what the board is, a USB 2.0 device (PDUSB peripheral), and
// add the UFP VDO that PD 3.0 requires for that product type. The register is volatile: this
// runs every boot, ahead of the source's Discover Identity.
constexpr uint8_t kPdRegTxIdentity = 0x47;
constexpr uint32_t kIdHdrHost = 1u << 31, kIdHdrDevice = 1u << 30, kIdHdrUfpTypeMask = 7u << 27,
                   kIdHdrUfpPeripheral = 2u << 27;
constexpr uint32_t kUfpVdoUsb2Device = (3u << 29) | (1u << 24);  // UFP VDO v1.3, USB 2.0 device
bool g_pd_id_done = false;
uint32_t rd_le32(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
void wr_le32(uint8_t *p, uint32_t v) {
  for (int i = 0; i < 4; i++) p[i] = (uint8_t)(v >> (8 * i));
}
bool pd_identity_fix() {
  uint8_t d[25];
  const int n = pd_read(kPdRegTxIdentity, d, sizeof d);
  if (n < (int)sizeof d) return false;  // not answering yet (dead-battery boot): retry
  const uint32_t hdr = rd_le32(d + 1);
  const uint32_t want = (hdr & ~(kIdHdrHost | kIdHdrUfpTypeMask)) | kIdHdrDevice | kIdHdrUfpPeripheral;
  if (hdr == want && (d[0] & 7) >= 4) return true;
  uint8_t w[2 + sizeof d];
  w[0] = kPdRegTxIdentity;
  w[1] = sizeof d;
  memcpy(w + 2, d, sizeof d);
  uint8_t *v = w + 2;
  wr_le32(v + 1, want);
  if ((v[0] & 7) < 4) {
    // VDO 4 (after ID Header, Cert Stat, Product) is the UFP VDO.
    wr_le32(v + 13, kUfpVdoUsb2Device);
    v[0] = (uint8_t)((v[0] & ~7) | 4);
  }
  if (xfer(kAddrPd, w, sizeof w, nullptr, 0) != 0) return false;
  uint8_t r[25];
  const bool ok = pd_read(kPdRegTxIdentity, r, sizeof r) == (int)sizeof r && memcmp(r, v, sizeof r) == 0;
  Log().printf("[mini] pd identity: id header %08lx -> %08lx, ufp vdo %08lx: %s\n", (unsigned long)hdr,
               (unsigned long)want, (unsigned long)rd_le32(r + 13), ok ? "ok" : "readback differs");
  return true;  // written (a part that ignores the write is logged, not retried forever)
}

// One more try, for transfers of a set-up: single ones get lost on a loaded board.
template <class F>
bool twice(F f) {
  return f() || f();
}
// *_check: a read was lost, so the chip may have reset (a brown-out): look at its setup again.
bool g_ina_up[4] = {}, g_ina_check[4] = {};
bool ina_setup(int i, bool log = true) {
  uint16_t mfr = 0, die = 0;
  const uint8_t a = kInas[i].addr;
  auto rd = [a](uint8_t reg, uint16_t *v) { return twice([&] { return rd16be(a, reg, v); }); };
  auto wr = [a](uint8_t reg, uint16_t v) { return twice([&] { return wr16be(a, reg, v); }); };
  if (!rd(kInaRegMfr, &mfr) || !rd(kInaRegDie, &die) || mfr != kInaMfrId || die != kInaDieId) {
    if (log) {
      Log().printf("[mini] INA226 0x%02x: id %04x/%04x (want %04x/%04x)\n", a, mfr, die, kInaMfrId,
                   kInaDieId);
    }
    return false;
  }
  bool ok = wr(kInaRegConfig, kInaConfig) && wr(kInaRegCal, ina_cal(kInas[i].shunt_uohm));
  if (ok && i < 2) {
    // Port monitors: a soft over-current alert onto the port's fault line (active low, the
    // wire-OR with the eFuse PG), below the eFuse's trip.
    ok = wr(kInaRegLimit, ina_sol_limit(kPortTripMa, kInas[i].shunt_uohm)) && wr(kInaRegMask, kInaMaskSol);
  }
  return ok;
}

bool g_exp_up = false, g_exp_check = false;
// Not set up: held in reset, so that both ports are off whatever its registers say.
volatile bool g_exp_gone = true;
bool exp_setup() {
  uint8_t id = 0;
  if (!twice([&] { return rd8(kAddrExpander, kExpRegId, &id); }) || id != kExpId) {
    Log().printf("[mini] AW9523B: id %02x (want %02x)\n", id, kExpId);
    return false;
  }
  for (const RegWrite &w : kExpInit) {
    if (!twice([&] { return wr8(kAddrExpander, w.reg, w.val); })) return false;
  }
  uint8_t in0;
  return twice([&] { return rd8(kAddrExpander, kExpRegIn0, &in0); });  // clears INTN
}

// Level first, then output with both internal pulls off. Not gpio_reset_pin(): it turns the
// internal pull-up on (~45k), which beats IO15's 100k pull-down and briefly selects the 12 V
// rail, and the converter's inrush then browns the board out on every boot.
void pin_out(int gpio, int level) {
  gpio_set_level((gpio_num_t)gpio, level);
  gpio_config_t c = {};
  c.pin_bit_mask = 1ULL << gpio;
  c.mode = GPIO_MODE_OUTPUT;
  c.pull_up_en = GPIO_PULLUP_DISABLE;
  c.pull_down_en = GPIO_PULLDOWN_DISABLE;
  c.intr_type = GPIO_INTR_DISABLE;
  gpio_config(&c);
  gpio_set_level((gpio_num_t)gpio, level);
}

// The 5 -> 12 V step, ramped. GPIO15 switches Q1, which parallels 17.4k onto the converter's
// feedback divider; stepping it moves the setpoint at once, and the TPS552882 (no soft start
// on a setpoint change) slews at its ~10 A inductor limit into 80 uF of output caps, which
// pulls a 5 V USB input down and resets the board. PWM on GPIO15 well above the converter's
// loop bandwidth averages the divider's bottom-leg conductance (linear in the duty, so the
// output is too): sweeping 0 -> 100 % over kRampMs charges the caps at ~C x 7 V / kRampMs
// (~2 mA) instead. Then GPIO15 is held high, no PWM. Ports are off throughout (the sequencer
// drains them first). Samples the rail into the trace as it goes.
constexpr uint32_t kRampHz = 40000, kRampMs = 300, kRampSteps = 60;
void trace_sample(uint32_t t0) {
  uint16_t sh = 0, bus = 0;
  if (g_trace.n < kTraceN && rd16be(kInas[2].addr, kInaRegShunt, &sh) &&
      rd16be(kInas[2].addr, kInaRegBus, &bus)) {
    g_trace.dt_ms[g_trace.n] = (uint16_t)(millis() - t0);
    g_trace.mv[g_trace.n] = (uint16_t)ina_bus_mv(bus);
    g_trace.ma[g_trace.n] = (int16_t)ina_current_ma((int16_t)sh, kInas[2].shunt_uohm);
    g_trace.n++;
  }
}
void rail_soft_ramp(uint32_t t0) {
  // 8-bit: the C6's LEDC runs from the 40 MHz XTAL here, so 40 kHz leaves 1000 counts (10-bit
  // attach fails); 256 steps is plenty for a 60-step ramp.
  if (!ledcAttach(kGpioRail12V, kRampHz, 8)) {
    Log().printf("[mini] rail ramp: PWM attach failed, stepping\n");
    gpio_set_level((gpio_num_t)kGpioRail12V, 1);
    return;
  }
  for (uint32_t i = 1; i <= kRampSteps; i++) {
    ledcWrite(kGpioRail12V, (255u * i) / kRampSteps);
    vTaskDelay(pdMS_TO_TICKS(kRampMs / kRampSteps));
    trace_sample(t0);
  }
  ledcDetach(kGpioRail12V);
  pin_out(kGpioRail12V, 1);
}

void ceiling_note() {
#if defined(LM_MINI_12V_CEILING_PCT)
  Log().printf("[mini] 12 V: output capped at %d %%\n", LM_MINI_12V_CEILING_PCT);
#endif
}

// The expander's reset line: held low drops both eFuse enables to their pull-downs.
void exp_reset_apply() { gpio_set_level((gpio_num_t)kGpioExpReset, !(g_bus_dead || g_wdog_held || g_exp_gone)); }

// Not for a planned restart or a crash of the firmware.
bool power_loss() {
  switch (esp_reset_reason()) {
    case ESP_RST_SW:
    case ESP_RST_USB:  // a reset from the computer
    case ESP_RST_JTAG:
    case ESP_RST_PANIC:
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT:
      return false;
    default:
      return true;
  }
}

// Why the ports are held off: the log, and a record for the app's Events.
void hold_note(Hold12 h, uint8_t tries, uint8_t in0) {
  const char *tag = nullptr;
  if (h == kHold12Again) {
    tag = "led12_again";
    Log().printf("[mini] 12 V: the supply went away while switching to it, %u in a row: ports off, next try in %lu s\n",
                 tries, (unsigned long)(Tries::kSettleMs / 1000));
  } else if (h == kHold12Off) {
    tag = "led12_off";
    Log().printf("[mini] 12 V: the supply went away %u times in a row: PORTS OFF, one more try "
                 "in %lu min, or at once with MINI CLEAR\n", tries, (unsigned long)(Tries::kAgainMs / 60000));
  } else if (h == kHold5Off) {
    tag = "led_off";
    Log().printf("[mini] LED ports: the supply went away %u times in a row after they came on: PORTS OFF, one more try "
                 "in %lu min, or at once with MINI CLEAR\n", tries, (unsigned long)(Tries::kAgainMs / 60000));
  } else if (h == kHold12Wires) {
    tag = "led12_port";
    Log().printf("[mini] 12 V REFUSED: a port that is switched off doesn't read as off (faults %02x): PORTS OFF until "
                 "it does. Is a strip powered from elsewhere?\n", in0);
  } else {
    Log().printf("[mini] ports: no longer held off\n");
  }
  if (tag && lm_incident_led_power) lm_incident_led_power(tag, h == kHold12Again ? tries : 0);
}

void task(void *) {
  BusFault fault;
  Monitor ina[4];
  Answers expander, exp_writes;
  Kept temp, pd;
  ComeBack exp_back;
  uint8_t out1 = 0xFF;  // what the expander was last told
  bool exp_was_up = false;
  // The expander can't be told to switch the ports off: by wire, and a pause before the next try.
  auto exp_lost = [&](uint32_t now, const char *why) {
    g_exp_up = false;
    g_exp_gone = true;
    exp_reset_apply();
    exp_back.fault(now);
    Log().printf("[mini] AW9523B: %s: ports off (expander held in reset), next try in %lu ms\n", why,
                 (unsigned long)exp_back.ms());
  };
  Rail rail;
  rail.start(g_boot_12v, g_boot_12v_ok);
  bool r12_ok = g_boot_12v_ok;  // mini_r12ok is set
  Every draining;  // marked: waiting for the ports before 12 V
  bool drain_wait = false, drain_said = false, stayed = false;
  Tries tries;
  tries.start(millis(), g_boot_12v, g_boot_tries, power_loss());
  auto keep_tries = [&] { nvs_put("mini_r12try", tries.stored()); };
  Hold12 held = kHold12None;
  Port ports[2];
  Every dip_log[2];
  PortPolicy pol;
  Snapshot s;
  bool en_out[2] = {false, false};
  bool exp_written = false;
  uint32_t t_pd = 0, t_temp = 0, t_retry = 0;
  uint32_t blink = 0;
  Limiter limiter;
  bool first = true;
  bool sel_out = false, tracing = false;
  uint32_t trace_t0 = 0;
  for (;;) {
    const uint32_t now = millis();
    const int64_t round_t0 = esp_timer_get_time();
    // (Re)bring-up of anything that is not answering, at most every 2 s.
    if (first || (int32_t)(now - t_retry) >= 2000) {
      t_retry = now;
      if (!g_pd_id_done) g_pd_id_done = pd_identity_fix();
      for (int i = 0; i < 4; i++) {
        if (!g_ina_up[i] && ina[i].may_try(now)) g_ina_up[i] = ina[i].round(now, ina_setup(i));
      }
      if (!g_exp_up && exp_back.due(now)) {
        g_exp_gone = false;
        exp_reset_apply();
        vTaskDelay(1);
        const bool up = exp_setup();
        g_exp_check = exp_written = false;
        g_exp_gone = !up;
        exp_reset_apply();
        if (up) {
          expander = exp_writes = Answers();
          expander.round(now, true);
          exp_writes.round(now, true);
          if (exp_was_up) {
            exp_back.over(now);
            Log().printf("[mini] AW9523B: back: expander released\n");
          }
          exp_was_up = true;
        }
        g_exp_up = up;
      }
      if (first) {
        uint16_t id = 0;
        const bool tmp = rd16be(kAddrTemp, kTmpRegId, &id) && tmp117_id_ok(id);
        Log().printf("[mini] up: ina %d%d%d%d expander %d tmp117 %d (id %04x)\n", g_ina_up[0],
                     g_ina_up[1], g_ina_up[2], g_ina_up[3], g_exp_up, tmp, id);
      }
    }
    // Monitors.
    bool fresh[4] = {};
    for (int i = 0; i < 4; i++) {
      s.ina_ok[i] = false;
      if (!g_ina_up[i]) continue;
      uint16_t sh = 0, bus = 0;
      for (int k = 0; k < 2 && !fresh[i]; k++) {
        fresh[i] = rd16be(kInas[i].addr, kInaRegShunt, &sh) && rd16be(kInas[i].addr, kInaRegBus, &bus) &&
                   ina_bus_ok(bus);
      }
      if (fresh[i]) {
        s.ma[i] = ina_current_ma((int16_t)sh, kInas[i].shunt_uohm);
        s.mv[i] = ina_bus_mv(bus);
        if (g_ina_check[i]) g_ina_check[i] = !ina_setup(i, false);
      } else {
        g_ina_check[i] = true;
      }
      s.ina_ok[i] = g_ina_up[i] = ina[i].round(now, fresh[i]);  // the last reading stands until then
      if (!g_ina_up[i]) {
        Log().printf("[mini] INA226 0x%02x: no answer: %s off, next try in %lu ms\n", kInas[i].addr,
                     i == 0 ? "port 0" : i == 1 ? "port 1" : i == 2 ? "ports" : "nothing",
                     (unsigned long)ina[i].back_ms());
      }
    }
    if (first || (int32_t)(now - t_temp) >= (int32_t)kTempPeriodMs) {
      t_temp = now;
      uint16_t raw = 0;
      const bool ok = twice([&] { return rd16be(kAddrTemp, kTmpRegTemp, &raw); });
      if (ok) s.temp_mdeg = tmp117_mdeg((int16_t)raw);
      const bool lost = temp.lost();
      s.temp_ok = temp.round(ok);
      if (temp.lost() != lost) {
        Log().printf(lost ? "[mini] thermometer: back\n" : "[mini] thermometer: no answer: at most half output\n");
      }
    }
    if (first || (int32_t)(now - t_pd) >= (int32_t)kPdPeriodMs) {
      t_pd = now;
      uint8_t pdo[6] = {}, rdo[4] = {};
      int np = -1, nr = -1;
      const bool ok = twice([&] { return (np = pd_read(kPdRegActivePdo, pdo, sizeof pdo)) >= 0; }) &&
                      twice([&] { return (nr = pd_read(kPdRegActiveRdo, rdo, sizeof rdo)) >= 0; });
      s.pd_ok = pd.round(ok);
      static uint8_t last_raw[10] = {0xFF};
      uint8_t raw[10];
      memcpy(raw, pdo, 6);
      memcpy(raw + 6, rdo, 4);
      if (ok && memcmp(raw, last_raw, sizeof raw) != 0) {
        memcpy(last_raw, raw, sizeof raw);
        Log().printf("[mini] pd raw: 0x34[%d]=%02x%02x%02x%02x%02x%02x 0x35[%d]=%02x%02x%02x%02x\n", np,
                     pdo[0], pdo[1], pdo[2], pdo[3], pdo[4], pdo[5], nr, rdo[0], rdo[1], rdo[2], rdo[3]);
      }
      // Unread for a while: a weak supply (USB default) until it answers again.
      const Contract c = ok ? contract_from(pdo, rdo) : s.pd_ok ? s.contract : Contract{};
      if (ok && (first || c.pd != s.contract.pd || c.mv != s.contract.mv ||
                      c.ma != s.contract.ma)) {
        Log().printf("[mini] pd contract: %s %lu mV %lu mA%s\n", c.pd ? "PD" : "none (USB default)",
                     (unsigned long)c.mv, (unsigned long)c.ma, c.mismatch ? " MISMATCH" : "");
      }
      s.contract = c;
    }
    // The bus is held: the ports can't be switched off over it, so by wire.
    const bool dead = fault.step(millis(), g_bus_held);
    if (dead != g_bus_dead) {
      g_bus_dead = dead;
      g_exp_up = false;
      exp_reset_apply();
      if (dead) {
        Log().printf("[mini] BUS: lines held: ports off (expander held in reset), back after %lu ms without a fault\n",
                     (unsigned long)fault.back_ms());
      } else {
        t_retry = now - 2000;  // set the expander up in the next round
        Log().printf("[mini] BUS: back: expander released\n");
      }
    }
    // Faults (expander inputs).
    bool exp_fresh = false;
    if (g_exp_up) {
      uint8_t in0 = 0, o = 0, c = 0;
      exp_fresh = rd8(kAddrExpander, kExpRegIn0, &in0) || rd8(kAddrExpander, kExpRegIn0, &in0);
      // Low on a port that is on: a second look 5 ms later. High then: no trip (Port, mini_power.h).
      const uint8_t on = (en_out[0] ? kExpFault0 : 0) | (en_out[1] ? kExpFault1 : 0);
      if (exp_fresh && (on & ~in0)) {
        vTaskDelay(pdMS_TO_TICKS(5));
        uint8_t again = 0;
        if (rd8(kAddrExpander, kExpRegIn0, &again)) {
          for (int i = 0; i < 2; i++) {
            if (on & ~in0 & again & (i ? kExpFault1 : kExpFault0)) ports[i].glimpsed();
          }
          in0 |= again & on;
        }
      }
      if (exp_fresh) s.exp_in0 = in0;
      // A port that is on and reads as tripped: the expander may have reset between two reads
      // and switched it off. No trip is counted before its setup was read.
      const bool tripped = exp_fresh && ((en_out[0] && !(in0 & kExpFault0)) || (en_out[1] && !(in0 & kExpFault1)));
      if (!exp_fresh || tripped) g_exp_check = true;
      if (!exp_fresh) {
      } else if (g_exp_check && (!rd8(kAddrExpander, kExpRegOut1, &o) || !rd8(kAddrExpander, kExpRegCfg1, &c))) {
        if (tripped) exp_fresh = false;
      } else if (g_exp_check) {
        g_exp_check = false;
        // Twice the same, so that one garbled read isn't taken for a reset.
        uint8_t o2 = 0, c2 = 0;
        if ((c != 0 || (exp_written && o != out1)) && rd8(kAddrExpander, kExpRegOut1, &o2) &&
            rd8(kAddrExpander, kExpRegCfg1, &c2) && o2 == o && c2 == c) {
          exp_fresh = false;
          exp_lost(now, "lost its setup");
        }
      }
      if (g_exp_up && !expander.round(now, exp_fresh)) exp_lost(now, "no answer");
    }
    s.exp_ok = g_exp_up;
    // Rail.
    if (g_clear) {
      g_clear = false;
      rail.clear_fault();
      for (auto &p : ports) p.step(now, false, false, false, pol);  // off clears a lockout
    }
    // Any supply: the ramped switch (rail_soft_ramp) keeps the converter's inrush off the input,
    // so 12 V from a plain 5 V USB source works too (the budget then caps the strips at ~0.2 A).
    taskENTER_CRITICAL(&g_mux);
    const bool wish = g_want_12v, chosen = g_chosen;
    g_chosen = false;
    taskEXIT_CRITICAL(&g_mux);
    if (wish != rail.want_12v()) r12_ok = false;  // set_rail_12v cleared it
    if (chosen) {
      r12_ok = false;
      if (tries.clear()) keep_tries();
    }
    rail.request(wish);
    const Tries::Hold back = tries.hold(now);
    rail.hold_12v(back != Tries::kNone);
    // What the expander says, not what it was told: a write can get lost, and 12 V on a port
    // that is still on destroys a 5 V strip. For a new 12 V both eFuses must report "off" too.
    bool ports_off = false, wires_off = false;
    if (g_exp_up && !en_out[0] && !en_out[1] && rail.state() <= Rail::kDraining) {
      uint8_t o = 0, c = 0xFF, in0 = 0xFF;
      ports_off = twice([&] { return rd8(kAddrExpander, kExpRegOut1, &o); }) &&
                  twice([&] { return rd8(kAddrExpander, kExpRegCfg1, &c); }) &&
                  o == exp_out1(false, false) && c == 0;
      if (ports_off && rail.want_12v() && !rail.ok_12v()) {
        wires_off = twice([&] { return rd8(kAddrExpander, kExpRegIn0, &in0); }) &&
                    !(in0 & (kExpFault0 | kExpFault1));
      }
    }
    const bool waits = rail.state() == Rail::kDraining && rail.want_12v() && !ports_off;
    if (waits && !drain_wait) {
      draining.mark(now);
      drain_said = false;
    }
    drain_wait = waits;
    if (waits && !drain_said && draining.due(now, 5000)) {
      drain_said = true;
      Log().printf("[mini] rail: 12 V waits: the expander doesn't confirm that both ports are off\n");
    }
    const Rail::State was = rail.state();
    const Rail::Out ro = s.ina_ok[2] ? rail.step(now, ports_off, s.mv[2], fresh[2], wires_off) : rail.blind();
    const Hold12 hold = back == Tries::kOff       ? (rail.want_12v() ? kHold12Off : kHold5Off)
                        : !rail.want_12v()         ? kHold12None
                        : back == Tries::kWaiting  ? kHold12Again
                        : rail.refused_12v()        ? kHold12Wires
                                                    : kHold12None;
    if (hold != held) hold_note(held = hold, tries.count(), s.exp_in0);
    if (was != Rail::kFault && rail.state() == Rail::kFault) {
      const bool stays = stayed = rail.stays_off();
      Log().printf("[mini] rail fault at %lu mV: ports off, %s\n", (unsigned long)s.mv[2],
                   stays ? "until MINI CLEAR or a restart" : "back by themselves");
      if (!stays) Log().printf("[mini] rail: back after %lu ms in band\n", (unsigned long)rail.back_ms());
    }
    if (rail.stays_off() && !stayed) {
      Log().printf("[mini] rail at %lu mV: stays off until MINI CLEAR or a restart\n", (unsigned long)s.mv[2]);
    }
    stayed = rail.stays_off();
    if (ro.sel_12v != sel_out) {
      if (ro.sel_12v && tries.raise(now, true)) keep_tries();  // counted before the switch
      // Only the way up is traced. A fault at 12 V comes through here too: nothing may take time
      // between it and "ports off" below (tests/test_never_pins.py).
      if (ro.sel_12v) {
        g_trace.magic = kTraceMagic;
        g_trace.to_12v = 1;
        g_trace.done = 0;
        g_trace.n = 0;
        trace_t0 = now;
        tracing = true;
      }
      if (ro.sel_12v) {
        g_sel_12v = true;
        ceiling_note();
        rail_soft_ramp(trace_t0);
      } else {
        gpio_set_level((gpio_num_t)kGpioRail12V, 0);
      }
      sel_out = ro.sel_12v;
      Log().printf("[mini] rail switch -> %s (GPIO15=%d)\n", sel_out ? "12 V" : "5 V", sel_out);
    }
    // The ceiling at 12 V stays until the rail has really come down.
    if (!ro.sel_12v && rail.state() == Rail::kReady) g_sel_12v = false;
    if (rail.held_12v() && !r12_ok) {
      nvs_put("mini_r12ok", 1);
      r12_ok = true;
      Log().printf("[mini] 12 V rail held 5 s: confirmed\n");
    }
    // Ports.
    pol.ramp_ms = ro.sel_12v ? 100 : 60;
    const uint8_t fault_bits[2] = {kExpFault0, kExpFault1};
    bool count_it = false;
    for (int i = 0; i < 2; i++) {
      // Without its own current monitor a port has no limiter: off, the other one stays.
      const bool may = ((g_port_want >> i) & 1) && ro.ports_allowed && back == Tries::kNone && s.exp_ok && s.ina_ok[i];
      const bool want = may && (en_out[i] || tries.counted());  // counted first, below
      count_it |= may && !want;
      const bool fault_low = !(s.exp_in0 & fault_bits[i]);
      // Only a fresh read may move a port that is wanted: after a ramp, an old one still says "off".
      const bool over = fresh[i] && s.ma[i] >= kPortTripMa;
      const uint32_t trips = ports[i].trips();
      if (exp_fresh || !want) en_out[i] = ports[i].step(now, want, fault_low, over, pol);
      if (ports[i].trips() != trips) {
        Log().printf("[mini] port %d TRIPPED (%s) at %ld mA: off, %s\n", i,
                     ports[i].tripped_over() ? "over-current" : "fault line low for 2 s", (long)s.ma[i],
                     ports[i].state() == Port::kLockout ? "LOCKOUT until it is switched off and on" : "retries by itself");
      }
      if (ports[i].dips() && dip_log[i].due(now, kDipLogMs)) {
        dip_log[i].mark(now);
        uint32_t ms = 0;
        const uint32_t n = ports[i].take_dips(&ms);
        Log().printf("[mini] port %d: fault line low for a moment, %lu times, longest %lu ms, %ld mA: no trip\n", i,
                     (unsigned long)n, (unsigned long)ms, (long)s.ma[i]);
      }
      s.port_want[i] = (g_port_want >> i) & 1;
      s.port[i] = ports[i].state();
      s.port_tries[i] = ports[i].tries();
      s.port_trips[i] = ports[i].trips();
    }
    if (g_exp_up) {
      const uint8_t o = exp_out1(en_out[0], en_out[1]);
      if (!exp_written || o != out1) {
        // A write reported as failed may have taken effect, so it is repeated until one isn't.
        exp_written = twice([&] { return wr8(kAddrExpander, kExpRegOut1, o); });
        if (exp_written) out1 = o;
      }
      if (!exp_writes.round(now, exp_written)) exp_lost(now, "takes no writes");
    }
    // After the ports, because writing takes time: a port that wants to come on does so next round.
    if (count_it ? tries.raise(now, rail.want_12v()) : tries.tick(now)) keep_tries();
    // After the ports: this takes 0.6 s.
    while (tracing) {
      uint16_t sh = 0, bus = 0;
      const uint32_t t = millis();
      if (rd16be(kInas[2].addr, kInaRegShunt, &sh) && rd16be(kInas[2].addr, kInaRegBus, &bus) &&
          g_trace.n < kTraceN) {
        g_trace.dt_ms[g_trace.n] = (uint16_t)(t - trace_t0);
        g_trace.mv[g_trace.n] = (uint16_t)ina_bus_mv(bus);
        g_trace.ma[g_trace.n] = (int16_t)ina_current_ma((int16_t)sh, kInas[2].shunt_uohm);
        g_trace.n++;
      }
      if (t - trace_t0 >= 600 || g_trace.n >= kTraceN) {
        g_trace.done = 1;
        tracing = false;
        trace_print("live");
        break;
      }
      vTaskDelay(pdMS_TO_TICKS(5));
    }
    // Soft start: a port that just came on starts at 1/10 scale and the limiter releases from
    // there, so a full-white frame on a newly powered strip can't brown out the input before
    // the first current sample.
    for (int i = 0; i < 2; i++) {
      if (en_out[i] && !s.port_en[i]) limiter.at_most(kSoftStartQ8);
    }
    // Budget and current limiter: fast attack, slow release.
    s.budget = budget(s.contract, rail.sel_12v() ? kRail12Mv : kRail5Mv);
    {
      uint32_t worst_q8 = 256;
      bool all_fresh = true;
      const uint32_t lims[3] = {s.budget.port_ma[0], s.budget.port_ma[1], s.budget.total_ma};
      for (int i = 0; i < 3; i++) {
        // An old reading neither limits again nor lets the limit go.
        const uint32_t q = fresh[i] ? Limiter::over_q8(s.ma[i], lims[i]) : 256;
        if (q < worst_q8) worst_q8 = q;
        if (s.ina_ok[i] && !fresh[i]) all_fresh = false;
      }
      limiter.step(worst_q8, all_fresh);
      limiter.at_most(temp_q8(s.temp_ok, temp.lost(), s.temp_mdeg));
      g_limit_q8 = limiter.q8();
#if defined(LM_MINI_BUS_TEST)
      mini_bus_test::limit_now(g_limit_q8);
#endif
    }
    s.limit_q8 = limiter.q8();
    for (int i = 0; i < 2; i++) s.port_en[i] = en_out[i];
    s.rail = rail.state();
    s.rail_fault = rail.last_fault();
    s.rail_want_12v = rail.want_12v();
    s.rail_sel_12v = rail.sel_12v();
    s.hold_12v = held;
    s.i2c_errors = g_i2c_errors;
    s.t_ms = now;
    // Indicators: green = powered; orange = 12 V rail (steady), blinking on any fault.
    const bool faulted = held != kHold12None || rail.state() == Rail::kFault || ports[0].state() >= Port::kBackoff ||
                         ports[1].state() >= Port::kBackoff;
    blink++;
    gpio_set_level((gpio_num_t)kGpioPowerLed, 0);
    gpio_set_level((gpio_num_t)kGpioStatusLed,
                   faulted ? ((blink / 5) & 1) : (rail.sel_12v() ? 0 : 1));
    taskENTER_CRITICAL(&g_mux);
    g_snap = s;
    taskEXIT_CRITICAL(&g_mux);
    first = false;
    const uint32_t gap = g_beat.beat(millis()), us = (uint32_t)(esp_timer_get_time() - round_t0);
    if (gap > g_gap_max_ms) g_gap_max_ms = gap;
    if (us > g_round_max_us) g_round_max_us = us;
    vTaskDelay(pdMS_TO_TICKS(kPeriodMs));
  }
}

// ------------------------------------------------------------ ICM-42670-P IMU (0x68)
// Register map (TDK ICM-42670-P datasheet DS-000451, bank 0; verified on the bench against
// gravity: ~4096 counts = 1 g at rest). Configured at ±8 g / ±1000 dps, the counts the
// sensor core's fusion takes (its native MPU-6050 config), 200 Hz, low-noise mode.
constexpr uint8_t kImuAddr = 0x68, kImuWho = 0x67;
constexpr uint8_t kImuRegSignalPathReset = 0x02, kImuRegTemp1 = 0x09, kImuRegAccelX1 = 0x0B,
                  kImuRegPwrMgmt0 = 0x1F, kImuRegGyroConfig0 = 0x20, kImuRegAccelConfig0 = 0x21,
                  kImuRegWhoAmI = 0x75, kImuRegDriveConfig2 = 0x04, kImuRegIntfConfig1 = 0x36;
constexpr uint8_t kImuOdr200 = 0x08;  // ODR code 8 = 200 Hz
constexpr uint32_t kImuPeriodMs = 5;
// 0.48 s at 200 Hz: the loop task drains it between renders (its passes take up to ~90 ms).
// 16 bytes a sample: the time is the low 32 bits of esp_timer, which imu_feed widens again.
constexpr int kImuRing = 96;
struct ImuSample {
  int16_t a[3], g[3];
  uint32_t t_us;
};
ImuSample g_imu_ring[kImuRing];
volatile uint32_t g_imu_head = 0, g_imu_tail = 0;
volatile bool g_imu_up = false;
bool g_imu_started = false;
volatile int16_t g_imu_last[7] = {};  // accel xyz, gyro xyz, temp raw
volatile uint32_t g_imu_samples = 0, g_imu_errors = 0, g_imu_drops = 0;

bool imu_setup() {
  uint8_t who = 0;
  if (!rd8(kImuAddr, kImuRegWhoAmI, &who) || who != kImuWho) {
    Log().printf("[mini] ICM-42670: WHO_AM_I %02x (want %02x)\n", who, kImuWho);
    return false;
  }
  wr8(kImuAddr, kImuRegSignalPathReset, 0x10);  // SOFT_RESET_DEVICE_CONFIG
  vTaskDelay(pdMS_TO_TICKS(2));
  // Bus robustness under converter load (rev 1 fails ~15 % of reads at full LED power):
  // I3C off (INTF_CONFIG1 I3C_SDR_EN/I3C_DDR_EN), slowest I2C and pin edges (DRIVE_CONFIG2
  // code 0). Register map from memory of DS-000451: UNVERIFIED, so read back and log.
  uint8_t intf = 0, drv = 0, intf2 = 0, drv2 = 0;
  if (rd8(kImuAddr, kImuRegIntfConfig1, &intf)) wr8(kImuAddr, kImuRegIntfConfig1, intf & ~0x0Cu);
  if (rd8(kImuAddr, kImuRegDriveConfig2, &drv)) wr8(kImuAddr, kImuRegDriveConfig2, drv & ~0x3Fu);
  rd8(kImuAddr, kImuRegIntfConfig1, &intf2);
  rd8(kImuAddr, kImuRegDriveConfig2, &drv2);
  Log().printf("[mini] ICM-42670 intf_config1 %02x->%02x drive_config2 %02x->%02x\n", intf, intf2, drv, drv2);
  bool ok = wr8(kImuAddr, kImuRegGyroConfig0, (1u << 5) | kImuOdr200) &&  // ±1000 dps
            wr8(kImuAddr, kImuRegAccelConfig0, (1u << 5) | kImuOdr200) &&  // ±8 g
            wr8(kImuAddr, kImuRegPwrMgmt0, 0x0F);  // gyro + accel low-noise
  vTaskDelay(pdMS_TO_TICKS(50));  // gyro start-up
  Log().printf("[mini] ICM-42670 up (who %02x): ±8 g, ±1000 dps, 200 Hz%s\n", who, ok ? "" : " CONFIG FAILED");
  return ok;
}

void imu_task(void *) {
  Every tried;
  uint32_t imu_run = 0;
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    bus_recover();
    // Never catch up: an overrun (slow or failing transfers) would otherwise loop back to back
    // at this priority and starve the power task of the bus.
    if (xTaskDelayUntil(&wake, pdMS_TO_TICKS(kImuPeriodMs)) == pdFALSE) {
      vTaskDelay(1);
      wake = xTaskGetTickCount();
    }
    if (!g_imu_up) {
      const uint32_t now = millis();
      if (!tried.due(now, 2000)) continue;
      tried.mark(now);
      g_imu_up = imu_setup();
      continue;
    }
    uint8_t reg = kImuRegTemp1, d[14];
    if (xfer(kImuAddr, &reg, 1, d, sizeof d) != 0) {
      g_imu_errors++;
      if (++imu_run >= 50) {  // re-set up only after 50 consecutive failures; else skip it
        imu_run = 0;
        g_imu_up = false;
      }
      vTaskDelay(pdMS_TO_TICKS(20));  // back off: leave the bus to the power task
      wake = xTaskGetTickCount();
      continue;
    }
    imu_run = 0;
    auto be = [&](int i) { return (int16_t)((d[i] << 8) | d[i + 1]); };
    ImuSample s;
    for (int i = 0; i < 3; i++) {
      s.a[i] = be(2 + 2 * i);
      s.g[i] = be(8 + 2 * i);
      g_imu_last[i] = s.a[i];
      g_imu_last[3 + i] = s.g[i];
    }
    g_imu_last[6] = be(0);
    s.t_us = (uint32_t)esp_timer_get_time();
    const uint32_t h = g_imu_head;
    if (h - g_imu_tail >= (uint32_t)kImuRing) {
      g_imu_drops++;  // the loop task fell behind: drop the newest
    } else {
      g_imu_ring[h % kImuRing] = s;
      g_imu_head = h + 1;
    }
    g_imu_samples++;
  }
}

const char *contract_str(const Contract &c, char *b, size_t n) {
  snprintf(b, n, "%s%lu.%02luV/%lu.%02luA", c.pd ? "PD " : "usb ", (unsigned long)(c.mv / 1000),
           (unsigned long)(c.mv % 1000 / 10), (unsigned long)(c.ma / 1000),
           (unsigned long)(c.ma % 1000 / 10));
  return b;
}

}  // namespace

// TX Sink Capabilities (0x33): the factory PDO1 claims Dual-Role Data (b25), and on some
// boots Dual-Role Power (b29) without USB Communications Capable (b26). A Mac reads these
// once per attach, right after the contract, and takes USB data off the port ~2.5 s later
// with no reset or swap on either side. Present a plain USB device: USB comm capable, not
// dual-role. True when it reads right.
bool pd_sinkcaps_fix() {
  uint8_t b[2 + 53];
  const int cnt = pd_read(0x33, b + 2, sizeof b - 2);
  if (cnt < 5) return false;
  const uint32_t v = rd_le32(b + 3);
  const uint32_t want = (v | (1u << 26)) & ~((1u << 29) | (1u << 25));
  if ((v >> 30) != 0 || v == want) return true;  // PDO1 not a fixed supply: leave it
  b[0] = 0x33;
  b[1] = (uint8_t)cnt;
  wr_le32(b + 3, want);
  xfer(kAddrPd, b, 2 + cnt, nullptr, 0);
  return false;  // the next pass reads it back
}
// The controller boots from VBUS on its own and answers the source's questions with its
// factory values unless they are rewritten first. It also rebuilds 0x33 from its ROM config
// when it forms the contract (~43 ms), discarding an earlier write. So both are kept right
// for the first 4 s of power-on, whenever the source asks.
void pd_early_task(void *) {
  while (esp_clk_rtc_time() < 4000000ull) {
    if (!g_pd_id_done) g_pd_id_done = pd_identity_fix();
    pd_sinkcaps_fix();
    vTaskDelay(1);
  }
  vTaskDelete(nullptr);
}
// If the power task stops cycling for 1.5 s (starved or stuck), nothing enforces the port limits: hold the
// expander in reset, which drops both eFuse enables to their pull-downs (ports off), until it
// runs again; it then re-initializes the expander.
void power_watchdog_task(void *) {
  bool held = false;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(100));
    const uint32_t silent = g_beat.silent_ms(millis());
    const bool stale = silent > Heartbeat::kStaleMs;  // > the 12 V switch trace (600 ms) + ramp
    if (stale && !held) {
      g_wdog_held = true;
      exp_reset_apply();
      g_limit_q8 = 0;
      held = true;
      Log().printf("[mini] WATCHDOG: power task silent %lu ms: ports off (expander held in reset)\n",
                   (unsigned long)silent);
    } else if (!stale && held) {
      g_exp_up = false;  // the power task re-initializes it on its next cycle
      g_wdog_held = false;
      exp_reset_apply();
      held = false;
      Log().printf("[mini] WATCHDOG: power task back: expander released\n");
    }
  }
}
void early() {
  // Ports off before anything else: a restart (a crash too) leaves them on, and the LED output
  // may still send leftovers of the frame it cut (#2459). ws2812_init ends those with the pause
  // that makes the strip show them, at any brightness. Before 12 V goes, too (begin()).
  pin_out(kGpioExpReset, 0);
  if (!g_bus_mtx) g_bus_mtx = xSemaphoreCreateMutex();
  if (xTaskCreate(pd_early_task, "mini_pdid", 3072, nullptr, configMAX_PRIORITIES - 2, nullptr) != pdPASS) {
    Log().printf("[mini] pd task create FAILED\n");
  }
}

void begin() {
  // Safe states first: 5 V rail, expander in reset (both ENs low, also after a warm restart that
  // left them on; the power task releases it), Qwiic port off (IO8 high; it is also a strap, so
  // only after boot).
  pin_out(kGpioRail12V, 0);
  pin_out(kGpioExpReset, 0);
  pin_out(kGpioQwiicEnN, 1);  // off until the persisted setting below
  pin_out(kGpioStatusLed, 1);
  pin_out(kGpioPowerLed, 0);
  delayMicroseconds(10);
#if defined(LM_MINI_BUS_TEST)
  mini_bus_test::boot();
#endif
  Preferences p;
  if (p.begin("ledmapper", true)) {
    g_want_12v = p.getUChar("mini_rail", 0) != 0;
    g_port_want = p.getUChar("mini_pen", 0x3) & 0x3;
    g_qwiic_on = p.getUChar("mini_qwiic", 1) != 0;
    // An older image has no mini_r12ok, but it cleared mini_r12try once 12 V had held 5 s.
    g_boot_12v_ok = p.getUChar("mini_r12ok", p.getUChar("mini_r12try", 1) == 0) != 0;
    // The count is about to change, so what was derived from it is kept as its own setting.
    const bool keep_ok = g_want_12v && !p.isKey("mini_r12ok");
    // Starts in a row that broke off: Tries. The settings are the user's: nothing here changes them.
    g_boot_tries = p.getUChar("mini_r12try", 0);
    p.end();
    if (keep_ok) nvs_put("mini_r12ok", g_boot_12v_ok);
  }
  g_boot_12v = g_want_12v;
  if (g_trace.magic == kTraceMagic && !g_trace.done) trace_print("previous boot");
  else if (g_trace.magic != kTraceMagic) g_trace.n = 0;
  Log().printf("[mini] board driver: rail %s requested, ports %s%s\n", g_want_12v ? "12 V" : "5 V",
               (g_port_want & 1) ? "0" : "-", (g_port_want & 2) ? "1" : "-");
  if (g_want_12v) ceiling_note();
  // Qwiic port power (TPS2552 switch, IO8 active low): on by default, so a module on the port
  // is on the sensor bus when sensor_begin probes it (begin runs right after; the driver VM
  // and scan_i2c bring the bus up on demand either way).
  gpio_set_level((gpio_num_t)kGpioQwiicEnN, g_qwiic_on ? 0 : 1);
  if (g_qwiic_on) delay(5);  // the switch's soft start + a module's power-on
  if (!g_bus_mtx) g_bus_mtx = xSemaphoreCreateMutex();
  if (xTaskCreate(imu_task, "mini_imu", 3072, nullptr, 5, nullptr) != pdPASS) {
    Log().printf("[mini] imu task create FAILED\n");
  }
  // Above the renderer (10), the network loop (up to 10) and the driver VM (11): a TLS handshake
  // alone holds a lower task back 0.4 s. A round is short CPU work and sleeps in its transfers;
  // the one long spin, clearing a held bus, is bus_recover's.
  if (xTaskCreate(task, "mini", 4096, nullptr, 12, &g_task) != pdPASS) {
    g_task = nullptr;
    Log().printf("[mini] task create FAILED\n");
  }
  if (xTaskCreate(power_watchdog_task, "mini_wdog", 2560, nullptr, configMAX_PRIORITIES - 3, nullptr) != pdPASS) {
    Log().printf("[mini] watchdog task create FAILED\n");
  }
}

uint16_t limit_q8() { return g_limit_q8; }

#if defined(LM_MINI_12V_CEILING_PCT)
static_assert(LM_MINI_12V_CEILING_PCT > 0 && LM_MINI_12V_CEILING_PCT <= 100);
uint32_t out_ceiling() { return g_want_12v || g_sel_12v ? 255u * LM_MINI_12V_CEILING_PCT / 100 : 255u; }
#endif

void snapshot(Snapshot *out) {
  taskENTER_CRITICAL(&g_mux);
  *out = g_snap;
  taskEXIT_CRITICAL(&g_mux);
}

// What the user did, for the power task, which alone holds 12 V back and lets it go. The voltage
// goes with it, so that the task never sees one without the other.
static void user_acted(int rail_12v = -1) {
  taskENTER_CRITICAL(&g_mux);
  if (rail_12v >= 0) g_want_12v = rail_12v != 0;
  g_chosen = true;
  taskEXIT_CRITICAL(&g_mux);
}

void set_rail_12v(bool v12) {
  Preferences p;
  if (p.begin("ledmapper", false)) {
    if (v12 != g_want_12v) p.putUChar("mini_r12ok", 0);  // before the setting: it has yet to hold
    p.putUChar("mini_rail", v12 ? 1 : 0);
    p.end();
  }
  user_acted(v12);
}

void set_port(int port, bool on) {
  if (port < 0 || port > 1) return;
  uint8_t w = g_port_want;
  w = on ? (w | (1u << port)) : (w & ~(1u << port));
  if (w & ~g_port_want) user_acted();  // switched on
  g_port_want = w;
  Preferences p;
  if (p.begin("ledmapper", false)) {
    p.putUChar("mini_pen", w);
    p.end();
  }
}

void clear_faults() {
  g_clear = true;
  user_acted();
}

void imu_feed() {
  uint32_t t = g_imu_tail;
  const uint32_t h = g_imu_head;
  if (t == h) return;
  if (!g_imu_started) {
    lm_sensor_board_imu_start();
    g_imu_started = true;
    Log().printf("[mini] on-board IMU feeding the sensor fusion\n");
  }
  // Every sample waiting is at most the ring's length old, so far under 2^31 us.
  const uint64_t now = (uint64_t)esp_timer_get_time();
  for (; t != h; t++) {
    const ImuSample &s = g_imu_ring[t % kImuRing];
    lm_sensor_board_imu_ingest(s.a, s.g, now - (uint32_t)((uint32_t)now - s.t_us));
  }
  g_imu_tail = t;
}

void set_qwiic(bool on) {
  g_qwiic_on = on;
  gpio_set_level((gpio_num_t)kGpioQwiicEnN, on ? 0 : 1);
  nvs_put("mini_qwiic", on ? 1 : 0);
}

void log_status() {
  Snapshot s;
  snapshot(&s);
  char c[40];
  Log().printf(
      "[mini] rail %s %s%s %lumV %ldmA | p0 %s %ldmA p1 %s %ldmA | qwiic %lumV %ldmA | in %s | "
      "%ld.%01ldC | budget %lumA/%lumA lim %u/256 | faults %02x i2c_err %lu | round max %lu us gap max %lu ms%s%s\n",
      s.rail_sel_12v ? "12V" : "5V", Rail::name(s.rail),
      s.rail == Rail::kFault ? (s.rail_fault == Rail::kFaultOver    ? "(over)"
                                : s.rail_fault == Rail::kFaultUnder ? "(under)"
                                                                    : "(no settle)")
                             : "",
      (unsigned long)s.mv[2], (long)s.ma[2], Port::name(s.port[0]), (long)s.ma[0],
      Port::name(s.port[1]), (long)s.ma[1], (unsigned long)s.mv[3], (long)s.ma[3],
      contract_str(s.contract, c, sizeof c), (long)(s.temp_mdeg / 1000),
      (long)(labs(s.temp_mdeg) % 1000 / 100), (unsigned long)s.budget.port_ma[0],
      (unsigned long)s.budget.total_ma, (unsigned)s.limit_q8, s.exp_in0, (unsigned long)s.i2c_errors,
      (unsigned long)g_round_max_us, (unsigned long)g_gap_max_ms,
      s.hold_12v == kHold12None    ? (s.rail_want_12v && !s.rail_sel_12v ? " | 12 V STORED, NOT DRIVEN" : "")
      : s.hold_12v == kHold12Again ? " | 12 V STORED, NOT DRIVEN: tries again shortly, PORTS OFF"
      : s.hold_12v == kHold12Off   ? " | 12 V STORED, NOT DRIVEN: 3 starts broke off, PORTS OFF"
      : s.hold_12v == kHold5Off    ? " | 3 STARTS BROKE OFF, PORTS OFF"
                                   : " | 12 V STORED, NOT DRIVEN: a port doesn't read as off, PORTS OFF",
      s.port[0] == Port::kLockout || s.port[1] == Port::kLockout ? " | LOCKOUT" : "");
  g_round_max_us = g_gap_max_ms = 0;
}

bool console(const char *line, size_t len) {
  if (len < 4 || strncasecmp(line, "MINI", 4) != 0) return false;
  char buf[96];
  const size_t n = len - 4 < sizeof buf - 1 ? len - 4 : sizeof buf - 1;
  memcpy(buf, line + 4, n);
  buf[n] = 0;
  char *save = nullptr;
  const char *cmd = strtok_r(buf, " \t\r\n", &save);
  if (!cmd || !strcasecmp(cmd, "STATUS")) {
    log_status();
    return true;
  }
#if defined(LM_MINI_BUS_TEST)
  if (!strcasecmp(cmd, "SIM")) {
    mini_bus_test::console(&save);
    return true;
  }
#endif
  if (!strcasecmp(cmd, "RAIL")) {
    const char *v = strtok_r(nullptr, " \t\r\n", &save);
    if (v && (!strcmp(v, "12") || !strcmp(v, "5"))) {
      lm_board_power_set(!strcmp(v, "12") ? 12000 : 5000, -1, -1, 0);
      Log().printf("[mini] rail -> %s V saved (ports drain, ramp, settle, verify)\n", v);
    } else {
      Log().printf("[mini] usage: MINI RAIL 5|12\n");
    }
    return true;
  }
  if (!strcasecmp(cmd, "PORT")) {
    const char *pn = strtok_r(nullptr, " \t\r\n", &save);
    const char *v = strtok_r(nullptr, " \t\r\n", &save);
    if (pn && v && (pn[0] == '0' || pn[0] == '1')) {
      const bool on = !strcasecmp(v, "ON") || !strcmp(v, "1");
      set_port(pn[0] - '0', on);
      Log().printf("[mini] port %c -> %s\n", pn[0], on ? "on" : "off");
    } else {
      Log().printf("[mini] usage: MINI PORT 0|1 ON|OFF\n");
    }
    return true;
  }
  if (!strcasecmp(cmd, "QWIIC")) {
    const char *v = strtok_r(nullptr, " \t\r\n", &save);
    if (v) {
      set_qwiic(!strcasecmp(v, "ON") || !strcmp(v, "1"));
    }
    Log().printf("[mini] qwiic power %s\n", g_qwiic_on ? "on" : "off");
    return true;
  }
  if (!strcasecmp(cmd, "IMU")) {
    const int16_t ax = g_imu_last[0], ay = g_imu_last[1], az = g_imu_last[2];
    const float g = sqrtf((float)ax * ax + (float)ay * ay + (float)az * az) / 4096.0f;
    Log().printf("[mini] imu %s: a %d %d %d (|a| %.3f g) g %d %d %d temp %.2f C | samples %lu err %lu drop %lu\n",
                 g_imu_up ? "up" : "DOWN", ax, ay, az, g, g_imu_last[3], g_imu_last[4], g_imu_last[5],
                 g_imu_last[6] / 128.0f + 25.0f, (unsigned long)g_imu_samples,
                 (unsigned long)g_imu_errors, (unsigned long)g_imu_drops);
    return true;
  }
  if (!strcasecmp(cmd, "TRACE")) {
    trace_print("last");
    return true;
  }
  if (!strcasecmp(cmd, "CLEAR")) {
    clear_faults();
    Log().printf("[mini] faults cleared (rail re-sequences, locked-out ports retry)\n");
    return true;
  }
  if (!strcasecmp(cmd, "PD")) {
    // Read-only survey of the PD controller's host interface: every register's byte count,
    // and the contract and source caps decoded. Reads only.
    uint8_t d[64];
    char line_out[200];
    size_t o = 0;
    for (int r = 0; r < 0x80; r++) {
      const int cnt = pd_read((uint8_t)r, d, 0);
      if (cnt > 0 && o + 12 < sizeof line_out) o += snprintf(line_out + o, sizeof line_out - o, " %02x:%d", r, cnt);
      if (o + 12 >= sizeof line_out || r == 0x7F) {
        if (o) Log().printf("[mini] pd regs (addr:count)%s\n", line_out);
        o = 0;
      }
    }
    const uint8_t dump[] = {0x01, 0x03, 0x0F, 0x1A, 0x30, 0x31, 0x33, 0x34, 0x35, 0x37, 0x3F, 0x40};
    for (uint8_t r : dump) {
      const int cnt = pd_read(r, d, sizeof d);
      if (cnt <= 0) continue;
      o = 0;
      for (int i = 0; i < cnt && i < (int)sizeof d && o + 4 < sizeof line_out; i++) {
        o += snprintf(line_out + o, sizeof line_out - o, "%02x", d[i]);
      }
      Log().printf("[mini] pd 0x%02x [%d] %s\n", r, cnt, line_out);
    }
    const int nc = pd_read(0x30, d, 29);
    if (nc > 0) {
      const int k = d[0] & 7;
      for (int i = 0; i < k; i++) {
        const Pdo p = decode_pdo(rd_le32(d + 1 + 4 * i));
        Log().printf("[mini] source pdo %d: kind %d %lu-%lu mV %lu mA %lu mW\n", i + 1, (int)p.kind,
                     (unsigned long)p.mv_min, (unsigned long)p.mv_max, (unsigned long)p.ma,
                     (unsigned long)pdo_max_mw(p));
      }
    }
    return true;
  }
  if (!strcasecmp(cmd, "I2C")) {
    // MINI I2C <addr> <reg> <n>: raw register read (hex addr/reg).
    const char *a = strtok_r(nullptr, " \t\r\n", &save);
    const char *r = strtok_r(nullptr, " \t\r\n", &save);
    const char *c = strtok_r(nullptr, " \t\r\n", &save);
    if (a && r) {
      uint8_t reg = (uint8_t)strtoul(r, nullptr, 16);
      int cnt = c ? atoi(c) : 1;
      if (cnt < 1) cnt = 1;
      if (cnt > 32) cnt = 32;
      uint8_t d[32];
      const int e = xfer((uint8_t)strtoul(a, nullptr, 16), &reg, 1, d, cnt);
      char out[100];
      size_t o = 0;
      for (int i = 0; i < cnt && e == 0; i++) o += snprintf(out + o, sizeof out - o, " %02x", d[i]);
      out[o] = 0;
      Log().printf("[mini] i2c %s reg %02x: %s%s\n", a, reg, e ? "error" : "", out);
    }
    return true;
  }
  Log().printf("[mini] commands: STATUS | RAIL 5|12 | PORT 0|1 ON|OFF | QWIIC ON|OFF | CLEAR | TRACE | IMU | PD | I2C addr reg n\n");
  return true;
}

}  // namespace mini_board

extern "C" void lm_board_power_get(LmBoardPower *o) {
  using namespace mini_board;
  if (!o) return;
  Snapshot s;
  snapshot(&s);
  *o = LmBoardPower{};
  o->supported = 1;
  o->rail_want_12v = g_want_12v;
  o->rail_sel_12v = s.rail_sel_12v;
  o->rail_state = (uint8_t)s.rail;
  o->rail_fault = (uint8_t)s.rail_fault;
  o->pd = s.contract.pd;
  o->port_want = g_port_want;
  o->qwiic_on = g_qwiic_on;
  o->failsafe = s.hold_12v != kHold12None && s.hold_12v != kHold12Wires;
  for (int i = 0; i < 2; i++) {
    o->port_state[i] = (uint8_t)s.port[i];
    o->port_en[i] = s.port_en[i];
    o->port_mv[i] = s.mv[i];
    o->port_ma[i] = s.ma[i];
    o->port_trips[i] = s.port_trips[i];
  }
  o->hold_12v = s.hold_12v;
  for (int i = 0; i < 4; i++) o->ina_ok |= s.ina_ok[i] ? (1u << i) : 0;
  o->limit_q8 = s.limit_q8;
  o->contract_mv = s.contract.mv;
  o->contract_ma = s.contract.ma;
  o->rail_mv = s.mv[2];
  o->rail_ma = s.ma[2];
  o->budget_total_ma = s.budget.total_ma;
  o->budget_port_ma = s.budget.port_ma[0];
  o->qwiic_mv = s.mv[3];
  o->qwiic_ma = s.ma[3];
  o->temp_mdeg = s.temp_mdeg;
  o->i2c_errors = s.i2c_errors;
  o->t_ms = s.t_ms;
}

extern "C" int32_t lm_board_power_set(int32_t rail_mv, int32_t port_mask, int32_t qwiic,
                                      int32_t clear) {
  using namespace mini_board;
  if (rail_mv != -1 && rail_mv != 5000 && rail_mv != 12000) return LM_BP_BAD_VALUE;
  if (port_mask != -1 && (port_mask & ~3)) return LM_BP_BAD_VALUE;
  if (clear > 0) clear_faults();
  if (port_mask != -1) {
    set_port(0, port_mask & 1);
    set_port(1, (port_mask >> 1) & 1);
  }
  if (qwiic != -1) set_qwiic(qwiic != 0);
  if (rail_mv != -1) set_rail_12v(rail_mv == 12000);
  Log().printf("[mini] board power set (network): rail %ld ports %ld qwiic %ld clear %ld\n",
               (long)rail_mv, (long)port_mask, (long)qwiic, (long)clear);
  return LM_BP_OK;
}

#else  // !LM_BOARD_SPLANC_MINI

namespace mini_board {
void early() {}
void begin() {}
uint16_t limit_q8() { return 256; }
void snapshot(Snapshot *out) { *out = Snapshot(); }
void set_rail_12v(bool) {}
void set_port(int, bool) {}
void clear_faults() {}
void set_qwiic(bool) {}
void imu_feed() {}
void log_status() {}
bool console(const char *, size_t) { return false; }
}  // namespace mini_board
extern "C" void lm_board_power_get(LmBoardPower *out) {
  if (out) *out = LmBoardPower{};
}
extern "C" int32_t lm_board_power_set(int32_t, int32_t, int32_t, int32_t) {
  return LM_BP_UNSUPPORTED;
}

#endif
