// splanc.mini native board driver: see mini_board.h. Compiled into every C6 player, active
// only in LM_BOARD_SPLANC_MINI builds (elsewhere the functions are no-ops).
#include "firmware/player_app/mini_board.h"

#if defined(LM_BOARD_SPLANC_MINI)

#include <Arduino.h>
#include <Preferences.h>
#include "esp_timer.h"
#include "esp_app_desc.h"  // esp_app_get_elf_sha256 (DEBUG vreplug)
#include "esp_private/esp_clk.h"  // esp_clk_rtc_time: us since power-on (DEBUG timing)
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
#include <freertos/semphr.h>
#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"

using namespace lm_mini;

namespace mini_board {
namespace {

constexpr uint32_t kPeriodMs = 50;
constexpr uint32_t kPdPeriodMs = 2000;
constexpr uint32_t kTempPeriodMs = 1000;
// Fault lines are only trusted with the expander answering; without it the ports stay off.
constexpr uint16_t kAlertMa = 1700;
constexpr uint16_t kSoftStartQ8 = 26;  // ~1/10  // INA soft alert per port, below the eFuse's 1.80 A min trip

portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;
Snapshot g_snap;                       // published under g_mux
volatile uint16_t g_limit_q8 = 256;    // read by the render task
// TMP117 sits by Q3 and reads copper (bring-up notes §5.4): derate from 85 C, dark at 100 C.
constexpr int32_t kTempDerateMdeg = 85000, kTempDarkMdeg = 100000;
volatile uint32_t g_task_alive_ms = 0;  // the power task's last completed cycle (watchdog)
volatile bool g_want_12v = false;
volatile uint8_t g_port_want = 0x3;    // bit n = port n enabled by the user
volatile bool g_clear = false;
bool g_qwiic_on = true;
bool g_failsafe = false;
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

// DEBUG (I2C error hunt): per-address transfer / error counts, the last error code, and the
// slowest transfer, logged every 5 s (i2c_stats_task).
struct I2cStat {
  uint32_t n, err, max_us;
  int16_t last;
};
I2cStat g_i2c_stat[128];
uint32_t g_bus_wait_max_us = 0;
int xfer(uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd, size_t rn) {
  if (!g_bus_mtx) return -1;
  const int64_t tw = esp_timer_get_time();
  xSemaphoreTake(g_bus_mtx, portMAX_DELAY);
  const int64_t t0 = esp_timer_get_time();
  if ((uint32_t)(t0 - tw) > g_bus_wait_max_us) g_bus_wait_max_us = (uint32_t)(t0 - tw);
  int r = -1;
  esp_err_t e = ESP_FAIL;
  if (bus_up()) {
    i2c_master_dev_handle_t h = dev(addr);
    if (h) {
      e = rn ? i2c_master_transmit_receive(h, wr, wn, rd, rn, kXferMs) : i2c_master_transmit(h, wr, wn, kXferMs);
      r = e == ESP_OK ? 0 : -1;
      // A timeout leaves the driver's state machine stuck (every later transfer then fails
      // with ESP_ERR_INVALID_STATE until a reset), which turns one glitch into a run.
      if (e == ESP_ERR_TIMEOUT || e == ESP_ERR_INVALID_STATE) i2c_master_bus_reset(g_bus);
    } else {
      e = ESP_ERR_NO_MEM;
    }
  }
  I2cStat &st = g_i2c_stat[addr & 0x7F];
  st.n++;
  const uint32_t us = (uint32_t)(esp_timer_get_time() - t0);
  if (us > st.max_us) st.max_us = us;
  if (r != 0) {
    st.err++;
    st.last = (int16_t)e;
  }
  xSemaphoreGive(g_bus_mtx);
  if (r != 0) g_i2c_errors++;
  return r;
}
void i2c_stats_task(void *) {
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(5000));
    char line[400];
    size_t o = snprintf(line, sizeof line, "[mini] i2c t=%lus wait_max %luus |", (unsigned long)(millis() / 1000),
                        (unsigned long)g_bus_wait_max_us);
    g_bus_wait_max_us = 0;
    for (int a = 0; a < 128 && o < sizeof line - 40; a++) {
      I2cStat &st = g_i2c_stat[a];
      if (!st.n) continue;
      o += snprintf(line + o, sizeof line - o, " %02x:%lu/%lu e%d %luus", a, (unsigned long)st.err,
                    (unsigned long)st.n, st.last, (unsigned long)st.max_us);
      st = I2cStat{};
    }
    Log().printf("%s\n", line);
  }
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
uint32_t g_pd_id_ms = 0, g_pd_id_first_ms = 0;  // DEBUG: power-on ms of the write / of the first answer
uint32_t g_pd_snk_before = 0, g_pd_snk_after = 0, g_pd_snk_ms = 0;
uint32_t g_pd_snk_rewrites = 0, g_pd_snk_last_ms = 0, g_pd_snk_first_rebuild_ms = 0;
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
  if (!g_pd_id_first_ms) g_pd_id_first_ms = (uint32_t)(esp_clk_rtc_time() / 1000);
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
  g_pd_id_ms = (uint32_t)(esp_clk_rtc_time() / 1000);
  uint8_t r[25];
  const bool ok = pd_read(kPdRegTxIdentity, r, sizeof r) == (int)sizeof r && memcmp(r, v, sizeof r) == 0;
  Log().printf("[mini] pd identity: id header %08lx -> %08lx, ufp vdo %08lx: %s\n", (unsigned long)hdr,
               (unsigned long)want, (unsigned long)rd_le32(r + 13), ok ? "ok" : "readback differs");
  return true;  // written (a part that ignores the write is logged, not retried forever)
}

// DEBUG (USB-C drop hunt): the PD controller's status over the first 8 s after power-up,
// one entry per change, kept in NVS so it survives the move back to a console.
struct PdTlEntry {
  uint16_t ms;
  uint8_t st[4];  // 0x1A Status
  uint8_t pp[2];  // 0x3F Power Path Status
  uint8_t pd[4];  // 0x40 PD Status
};
constexpr int kPdTlN = 40;
void pdtl_task(void *) {
  PdTlEntry tl[kPdTlN] = {};
  int n = 0;
  uint8_t last[10] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
  uint16_t fails = 0;
  while (esp_clk_rtc_time() < 8000000ull && n < kPdTlN) {
    PdTlEntry e = {};
    e.ms = (uint16_t)(esp_clk_rtc_time() / 1000);  // power-on time, not app time
    uint8_t b[8];
    bool ok = pd_read(0x1A, b, 4) >= 4;
    if (ok) memcpy(e.st, b, 4);
    ok = ok && pd_read(0x3F, b, 2) >= 2;
    if (ok) memcpy(e.pp, b, 2);
    ok = ok && pd_read(0x40, b, 4) >= 4;
    if (ok) memcpy(e.pd, b, 4);
    if (!ok) {
      fails++;
    } else if (memcmp(last, e.st, 10) != 0) {
      memcpy(last, e.st, 10);
      tl[n++] = e;
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  // Keep the previous boot's recording too: on a PD source a boot looks different from the
  // console's USB-A boot that reads it back. A soft boot (OTA, reset) records nothing: keep
  // the last power-on's.
  Preferences p;
  if (n > 0 && p.begin("ledmapper", false)) {
    {
      PdTlEntry prev[kPdTlN];
      const size_t got = p.isKey("mini_pdtl") ? p.getBytes("mini_pdtl", prev, sizeof prev) : 0;
      if (got) p.putBytes("mini_pdtl0", prev, got);
      p.putULong("mini_id1ms0", p.getULong("mini_id1ms", 0));
      p.putULong("mini_idms0", p.getULong("mini_idms", 0));
    }
    p.putBytes("mini_pdtl", tl, sizeof(PdTlEntry) * n);
    p.putUShort("mini_pdtlf", fails);
    p.putULong("mini_idms", g_pd_id_ms);
    p.putULong("mini_id1ms", g_pd_id_first_ms);
    p.end();
  }
  vTaskDelete(nullptr);
}
// DEBUG: re-run the contract ('GSrC': the source resends its caps, the sink re-requests; VBUS
// stays up) once the identity is fixed, so a Mac that read the factory identity at attach
// reads ours. Result kept in NVS.
void pd_gsrc_task(void *) {
  vTaskDelay(pdMS_TO_TICKS(4000));
  uint8_t pdo[6] = {};
  char res[48];
  if (!g_pd_id_done || pd_read(kPdRegActivePdo, pdo, sizeof pdo) < 4 || !(pdo[0] | pdo[1] | pdo[2] | pdo[3])) {
    snprintf(res, sizeof res, "skip id=%d", g_pd_id_done);
  } else {
    const uint8_t cmd[6] = {0x08, 4, 'G', 'S', 'r', 'C'};
    const bool sent = xfer(kAddrPd, cmd, sizeof cmd, nullptr, 0) == 0;
    uint8_t c[4] = {0xFF, 0xFF, 0xFF, 0xFF}, d[4] = {};
    uint32_t t = 0;
    for (; sent && t < 3000; t += 20) {
      vTaskDelay(pdMS_TO_TICKS(20));
      if (pd_read(0x08, c, 4) >= 4 && !(c[0] | c[1] | c[2] | c[3])) break;
    }
    pd_read(0x09, d, 4);
    snprintf(res, sizeof res, "sent=%d t=%lu cmd=%02x%02x%02x%02x data=%02x", sent, (unsigned long)t,
             c[0], c[1], c[2], c[3], d[0]);
  }
  Preferences p;
  if (p.begin("ledmapper", false)) {
    p.putString("mini_gsrc", res);
    p.end();
  }
  Log().printf("[mini] pd GSrC: %s\n", res);
  vTaskDelete(nullptr);
}
// DEBUG (bench, hands-free OTA rounds): on the first boot of each new image, once it has been
// marked valid and a PD contract is up, reset the PD controller once ('GAID') so the source
// sees a fresh attach, then rewrite the identity as fast as the controller answers. Records
// the controller's status from the reset (ms since the reset) under mini_pdtlR.
void pd_vreplug_task(void *) {
  vTaskDelay(pdMS_TO_TICKS(30000));  // past the OTA probation (marked valid at 20 s)
  char sha[17] = {};
  esp_app_get_elf_sha256(sha, sizeof sha);
  uint8_t pdo[6] = {};
  Preferences p;
  if (!p.begin("ledmapper", false)) {
    vTaskDelete(nullptr);
    return;
  }
  const bool fresh = p.getString("mini_vrph", "") != String(sha);
  const bool pd = pd_read(kPdRegActivePdo, pdo, sizeof pdo) >= 4 && (pdo[0] | pdo[1] | pdo[2] | pdo[3]);
  if (!fresh || !pd) {
    p.end();
    vTaskDelete(nullptr);
    return;
  }
  p.putString("mini_vrph", sha);  // one shot per image, before the reset
  p.end();
  // Round 2 (capability mismatch): lower 0x37's max current (bits 21:12, 10 mA) to 1.5 A and
  // its probable min-power field (bits 31:22) to 60, then re-request ('GSrC': no controller
  // reset, so the write survives). Readback and the new RDO go to NVS.
  {
    uint8_t a[24];
    char res[120];
    if (pd_read(0x37, a, sizeof a) >= (int)sizeof a) {
      uint8_t rdo0[12] = {};
      pd_read(kPdRegActiveRdo, rdo0, sizeof rdo0);
      Log().printf("[mini] mismatch round: rdo before %08lx\n", (unsigned long)rd_le32(rdo0));
      const uint32_t w0 = rd_le32(a);
      const uint32_t n0 = (w0 & ~((0x3FFu << 12) | (0x3FFu << 22))) | (150u << 12) | (60u << 22);
      uint8_t w[2 + sizeof a];
      w[0] = 0x37;
      w[1] = sizeof a;
      memcpy(w + 2, a, sizeof a);
      wr_le32(w + 2, n0);
      const bool wok = xfer(kAddrPd, w, sizeof w, nullptr, 0) == 0;
      uint8_t r[24] = {};
      pd_read(0x37, r, sizeof r);
      const uint8_t cmd[6] = {0x08, 4, 'G', 'S', 'r', 'C'};
      const bool sent = xfer(kAddrPd, cmd, sizeof cmd, nullptr, 0) == 0;
      uint8_t c[4] = {0xFF, 0xFF, 0xFF, 0xFF};
      for (int t = 0; sent && t < 150; t++) {
        vTaskDelay(pdMS_TO_TICKS(20));
        if (pd_read(0x08, c, 4) >= 4 && !(c[0] | c[1] | c[2] | c[3])) break;
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      uint8_t rdo[12] = {};
      pd_read(kPdRegActiveRdo, rdo, sizeof rdo);
      snprintf(res, sizeof res, "37 %08lx->%08lx wr=%d rb=%08lx gsrc=%d cmd=%02x%02x%02x%02x rdo=%08lx",
               (unsigned long)w0, (unsigned long)n0, wok, (unsigned long)rd_le32(r), sent, c[0], c[1], c[2],
               c[3], (unsigned long)rd_le32(rdo));
    } else {
      snprintf(res, sizeof res, "37 read failed");
    }
    if (p.begin("ledmapper", false)) {
      p.putString("mini_gsrc", res);
      p.end();
    }
    for (;;) {  // keep the result in the device log's short tail (read_device_log)
      uint8_t rdo2[12] = {}, st[4] = {};
      pd_read(kPdRegActiveRdo, rdo2, sizeof rdo2);
      pd_read(0x1A, st, sizeof st);
      Log().printf("[mini] mismatch round: %s | now rdo=%08lx st=%08lx\n", res, (unsigned long)rd_le32(rdo2),
                   (unsigned long)rd_le32(st));
      vTaskDelay(pdMS_TO_TICKS(15000));
    }
  }
  Log().printf("[mini] vreplug: GAID\n");
  const uint8_t cmd[6] = {0x08, 4, 'G', 'A', 'I', 'D'};
  const uint32_t t0 = (uint32_t)(esp_clk_rtc_time() / 1000);
  const bool sent = xfer(kAddrPd, cmd, sizeof cmd, nullptr, 0) == 0;
  g_pd_id_done = false;
  g_pd_id_first_ms = g_pd_id_ms = 0;
  PdTlEntry tl[kPdTlN] = {};
  int n = 0;
  uint8_t last[10];
  memset(last, 0xFF, sizeof last);
  uint16_t fails = 0;
  for (uint32_t now = t0; now - t0 < 8000 && n < kPdTlN; now = (uint32_t)(esp_clk_rtc_time() / 1000)) {
    if (!g_pd_id_done) g_pd_id_done = pd_identity_fix();
    PdTlEntry e = {};
    e.ms = (uint16_t)(now - t0);
    uint8_t b[8];
    bool ok = pd_read(0x1A, b, 4) >= 4;
    if (ok) memcpy(e.st, b, 4);
    ok = ok && pd_read(0x3F, b, 2) >= 2;
    if (ok) memcpy(e.pp, b, 2);
    ok = ok && pd_read(0x40, b, 4) >= 4;
    if (ok) memcpy(e.pd, b, 4);
    if (!ok) fails++;
    else if (memcmp(last, e.st, 10) != 0) {
      memcpy(last, e.st, 10);
      tl[n++] = e;
    }
    vTaskDelay(1);
  }
  if (p.begin("ledmapper", false)) {
    p.putBytes("mini_pdtlR", tl, sizeof(PdTlEntry) * n);
    p.putULong("mini_vrp_id1", g_pd_id_first_ms ? g_pd_id_first_ms - t0 : 0);
    p.putULong("mini_vrp_idw", g_pd_id_ms ? g_pd_id_ms - t0 : 0);
    p.putUShort("mini_vrp_f", fails);
    p.putUChar("mini_vrp_s", sent);
    p.end();
  }
  Log().printf("[mini] vreplug: sent %d, identity answered +%lu ms, written +%lu ms, %d entries, %u fails\n",
               sent, (unsigned long)(g_pd_id_first_ms ? g_pd_id_first_ms - t0 : 0),
               (unsigned long)(g_pd_id_ms ? g_pd_id_ms - t0 : 0), n, fails);
  vTaskDelete(nullptr);
}
void vreplug_print() {
  Preferences p;
  if (!p.begin("ledmapper", true)) return;
  PdTlEntry tl[kPdTlN];
  const size_t got = p.isKey("mini_pdtlR") ? p.getBytes("mini_pdtlR", tl, sizeof tl) : 0;
  Log().printf("[mini] vreplug last: sent %d, identity answered +%lu ms, written +%lu ms, %u fails\n",
               p.getUChar("mini_vrp_s", 0), (unsigned long)p.getULong("mini_vrp_id1", 0),
               (unsigned long)p.getULong("mini_vrp_idw", 0), p.getUShort("mini_vrp_f", 0));
  p.end();
  for (size_t i = 0; i < got / sizeof(PdTlEntry); i++) {
    const PdTlEntry &e = tl[i];
    Log().printf("[mini] vrp %5u ms st %02x%02x%02x%02x pp %02x%02x pd %02x%02x%02x%02x\n", e.ms, e.st[0],
                 e.st[1], e.st[2], e.st[3], e.pp[0], e.pp[1], e.pd[0], e.pd[1], e.pd[2], e.pd[3]);
  }
}
volatile bool g_log_slow = false;  // DEBUG: pace pdtl_print (the device log holds ~3 KB)
void snk_print() {
  struct SnkEv { uint16_t ms; uint8_t what; uint8_t pad; uint32_t v; };
  Preferences p;
  if (!p.begin("ledmapper", true)) return;
  for (int k = 0; k < 2; k++) {
    SnkEv ev[24];
    const char *key = k ? "mini_snk" : "mini_snk0";
    const size_t got = p.isKey(key) ? p.getBytes(key, ev, sizeof ev) : 0;
    Log().printf("[mini] snklog %s: %d events, %lu rewrites\n", k ? "last power-on" : "previous power-on",
                 (int)(got / sizeof(SnkEv)), (unsigned long)p.getULong(k ? "mini_snkn" : "mini_snkn0", 0));
    for (size_t i = 0; i < got / sizeof(SnkEv); i++) {
      if (g_log_slow) vTaskDelay(pdMS_TO_TICKS(300));
      Log().printf("[mini] snklog%s %5u ms %s pdo1 %08lx\n", k ? "" : "-prev", ev[i].ms,
                   ev[i].what ? "WROTE" : "seen ", (unsigned long)ev[i].v);
    }
  }
  p.end();
}
void pdtl_print() {
  snk_print();
  PdTlEntry tl[kPdTlN];
  Preferences p;
  if (!p.begin("ledmapper", true)) return;
  PdTlEntry t0[kPdTlN];
  const size_t got0 = p.isKey("mini_pdtl0") ? p.getBytes("mini_pdtl0", t0, sizeof t0) : 0;
  const size_t got = p.isKey("mini_pdtl") ? p.getBytes("mini_pdtl", tl, sizeof tl) : 0;
  const uint32_t boots = p.getULong("mini_boots", 0);
  const uint16_t fails = p.getUShort("mini_pdtlf", 0);
  const uint32_t id1 = p.getULong("mini_id1ms", 0), idw = p.getULong("mini_idms", 0);
  const uint32_t id1p = p.getULong("mini_id1ms0", 0), idwp = p.getULong("mini_idms0", 0);
  p.end();
  Log().printf("[mini] pdtl-prev identity (power-on ms): first answered %lu, written %lu\n",
               (unsigned long)id1p, (unsigned long)idwp);
  {
    Preferences g;
    if (g.begin("ledmapper", true)) {
      Log().printf("[mini] last GSrC: %s\n", g.isKey("mini_gsrc") ? g.getString("mini_gsrc").c_str() : "-");
      g.end();
    }
  }
  Log().printf("[mini] sink caps pdo1 %08lx -> %08lx at %lu ms (power-on)\n", (unsigned long)g_pd_snk_before,
               (unsigned long)g_pd_snk_after, (unsigned long)g_pd_snk_ms);
  Log().printf("[mini] sink caps: %lu rewrites, first rebuild by the controller at %lu ms, last rewrite %lu ms\n",
               (unsigned long)g_pd_snk_rewrites, (unsigned long)g_pd_snk_first_rebuild_ms,
               (unsigned long)g_pd_snk_last_ms);
  Log().printf("[mini] pdtl identity (power-on ms): first answered %lu, written %lu (0 = already right)\n",
               (unsigned long)id1, (unsigned long)idw);
  Log().printf("[mini] pdtl: boots %lu, %d entries, %u failed polls\n", (unsigned long)boots,
               (int)(got / sizeof(PdTlEntry)), fails);
  for (size_t i = 0; i < got0 / sizeof(PdTlEntry); i++) {
    const PdTlEntry &e = t0[i];
    if (g_log_slow) vTaskDelay(pdMS_TO_TICKS(700));
    Log().printf("[mini] pdtl-prev %5u ms st %02x%02x%02x%02x pp %02x%02x pd %02x%02x%02x%02x\n", e.ms,
                 e.st[0], e.st[1], e.st[2], e.st[3], e.pp[0], e.pp[1], e.pd[0], e.pd[1], e.pd[2], e.pd[3]);
  }
  for (size_t i = 0; i < got / sizeof(PdTlEntry); i++) {
    const PdTlEntry &e = tl[i];
    if (g_log_slow) vTaskDelay(pdMS_TO_TICKS(700));
    Log().printf("[mini] pdtl %5u ms st %02x%02x%02x%02x pp %02x%02x pd %02x%02x%02x%02x\n", e.ms,
                 e.st[0], e.st[1], e.st[2], e.st[3], e.pp[0], e.pp[1], e.pd[0], e.pd[1], e.pd[2], e.pd[3]);
  }
}

bool g_ina_up[4] = {};
bool ina_setup(int i) {
  uint16_t mfr = 0, die = 0;
  const uint8_t a = kInas[i].addr;
  if (!rd16be(a, kInaRegMfr, &mfr) || !rd16be(a, kInaRegDie, &die) || mfr != kInaMfrId ||
      die != kInaDieId) {
    Log().printf("[mini] INA226 0x%02x: id %04x/%04x (want %04x/%04x)\n", a, mfr, die, kInaMfrId,
                 kInaDieId);
    return false;
  }
  bool ok = wr16be(a, kInaRegConfig, kInaConfig) && wr16be(a, kInaRegCal, ina_cal(kInas[i].shunt_uohm));
  if (ok && i < 2) {
    // Port monitors: a soft over-current alert onto the port's fault line (active low, the
    // wire-OR with the eFuse PG), below the eFuse's trip.
    ok = wr16be(a, kInaRegLimit, ina_sol_limit(kAlertMa, kInas[i].shunt_uohm)) &&
         wr16be(a, kInaRegMask, kInaMaskSol);
  }
  return ok;
}

bool g_exp_up = false;
bool exp_setup() {
  uint8_t id = 0;
  if (!rd8(kAddrExpander, kExpRegId, &id) || id != kExpId) {
    Log().printf("[mini] AW9523B: id %02x (want %02x)\n", id, kExpId);
    return false;
  }
  for (const RegWrite &w : kExpInit) {
    if (!wr8(kAddrExpander, w.reg, w.val)) return false;
  }
  uint8_t in0;
  return rd8(kAddrExpander, kExpRegIn0, &in0);  // clears INTN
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

// The magnetometer calibration record: read from NVS at begin, handed to the sensor core
// once its IMU feed starts; new records come back through imu_feed for the task to save.
uint8_t g_magcal_boot[32];
size_t g_magcal_boot_len = 0;
uint8_t g_magcal_save[32];
volatile size_t g_magcal_save_len = 0;  // > 0: the task writes it to NVS
volatile bool g_magcal_reset = false;    // MINI MAG RESET: imu_feed forgets, the task erases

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

void task(void *) {
  Rail rail;
  Port ports[2];
  PortPolicy pol;
  Snapshot s;
  bool en_out[2] = {false, false};
  bool exp_written = false;
  uint32_t t_pd = 0, t_temp = 0, t_retry = 0;
  uint32_t blink = 0;
  uint16_t limit = 256;
  bool first = true;
  bool sel_out = false, tracing = false;
  uint32_t trace_t0 = 0, r12_since = 0;
  for (;;) {
    const uint32_t now = millis();
    // (Re)bring-up of anything that is not answering, at most every 2 s.
    if (first || (int32_t)(now - t_retry) >= 2000) {
      t_retry = now;
      if (!g_pd_id_done) g_pd_id_done = pd_identity_fix();
      for (int i = 0; i < 4; i++) {
        if (!g_ina_up[i]) g_ina_up[i] = ina_setup(i);
      }
      if (!g_exp_up) {
        g_exp_up = exp_setup();
        exp_written = false;
      }
      if (first) {
        uint16_t id = 0;
        const bool tmp = rd16be(kAddrTemp, kTmpRegId, &id) && tmp117_id_ok(id);
        Log().printf("[mini] up: ina %d%d%d%d expander %d tmp117 %d (id %04x)\n", g_ina_up[0],
                     g_ina_up[1], g_ina_up[2], g_ina_up[3], g_exp_up, tmp, id);
      }
    }
    // Monitors.
    for (int i = 0; i < 4; i++) {
      uint16_t sh = 0, bus = 0;
      s.ina_ok[i] = g_ina_up[i] && rd16be(kInas[i].addr, kInaRegShunt, &sh) &&
                    rd16be(kInas[i].addr, kInaRegBus, &bus);
      if (s.ina_ok[i]) {
        s.ma[i] = ina_current_ma((int16_t)sh, kInas[i].shunt_uohm);
        s.mv[i] = ina_bus_mv(bus);
      } else if (g_ina_up[i]) {
        g_ina_up[i] = false;  // re-set up next round (a brown-out resets its CAL)
      }
    }
    if (first || (int32_t)(now - t_temp) >= (int32_t)kTempPeriodMs) {
      t_temp = now;
      uint16_t raw = 0;
      s.temp_ok = rd16be(kAddrTemp, kTmpRegTemp, &raw);
      if (s.temp_ok) s.temp_mdeg = tmp117_mdeg((int16_t)raw);
    }
    // The compass calibration (imu_feed hands it over; NVS writes stay off the loop task).
    if (const size_t n = g_magcal_save_len) {
      Preferences p;
      if (p.begin("ledmapper", false)) {
        p.putBytes("mini_magcal", g_magcal_save, n);
        p.end();
      }
      g_magcal_save_len = 0;
    }
    if (first || (int32_t)(now - t_pd) >= (int32_t)kPdPeriodMs) {
      t_pd = now;
      uint8_t pdo[6] = {}, rdo[4] = {};
      const int np = pd_read(kPdRegActivePdo, pdo, sizeof pdo);
      const int nr = pd_read(kPdRegActiveRdo, rdo, sizeof rdo);
      s.pd_ok = np >= 0 && nr >= 0;
      static uint8_t last_raw[10] = {0xFF};
      uint8_t raw[10];
      memcpy(raw, pdo, 6);
      memcpy(raw + 6, rdo, 4);
      if (s.pd_ok && memcmp(raw, last_raw, sizeof raw) != 0) {
        memcpy(last_raw, raw, sizeof raw);
        Log().printf("[mini] pd raw: 0x34[%d]=%02x%02x%02x%02x%02x%02x 0x35[%d]=%02x%02x%02x%02x\n", np,
                     pdo[0], pdo[1], pdo[2], pdo[3], pdo[4], pdo[5], nr, rdo[0], rdo[1], rdo[2], rdo[3]);
      }
      const Contract c = s.pd_ok ? contract_from(pdo, rdo) : Contract{};
      if (s.pd_ok && (first || c.pd != s.contract.pd || c.mv != s.contract.mv ||
                      c.ma != s.contract.ma)) {
        Log().printf("[mini] pd contract: %s %lu mV %lu mA%s\n", c.pd ? "PD" : "none (USB default)",
                     (unsigned long)c.mv, (unsigned long)c.ma, c.mismatch ? " MISMATCH" : "");
      }
      s.contract = c;
    }
    // Faults (expander inputs).
    s.exp_ok = g_exp_up && rd8(kAddrExpander, kExpRegIn0, &s.exp_in0);
    if (g_exp_up && !s.exp_ok) g_exp_up = false;
    // Rail.
    if (g_clear) {
      g_clear = false;
      rail.clear_fault();
      for (auto &p : ports) p.step(now, false, false, pol);  // off clears a lockout
    }
    // Any supply: the ramped switch (rail_soft_ramp) keeps the converter's inrush off the input,
    // so 12 V from a plain 5 V USB source works too (the budget then caps the strips at ~0.2 A).
    rail.request(g_want_12v);
    const bool ports_off = !en_out[0] && !en_out[1];
    const Rail::Out ro = rail.step(now, ports_off, s.ina_ok[2] ? s.mv[2] : 0);
    if (ro.sel_12v != sel_out) {
      if (ro.sel_12v) {
        nvs_put("mini_r12try", 1);  // cleared once 12 V has held; a reset first = fail-safe
        r12_since = now;
      }
      g_trace.magic = kTraceMagic;
      g_trace.to_12v = ro.sel_12v;
      g_trace.done = 0;
      g_trace.n = 0;
      trace_t0 = now;
      tracing = true;
      if (ro.sel_12v) {
        rail_soft_ramp(trace_t0);
      } else {
        gpio_set_level((gpio_num_t)kGpioRail12V, 0);
      }
      sel_out = ro.sel_12v;
      Log().printf("[mini] rail switch -> %s (GPIO15=%d)\n", sel_out ? "12 V" : "5 V", sel_out);
    }
    if (r12_since && sel_out && rail.state() == Rail::kReady && now - r12_since > 5000) {
      nvs_put("mini_r12try", 0);
      r12_since = 0;
      Log().printf("[mini] 12 V rail held 5 s: confirmed\n");
    }
    if (!sel_out) r12_since = 0;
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
    // Ports.
    pol.ramp_ms = ro.sel_12v ? 100 : 60;
    const uint8_t fault_bits[2] = {kExpFault0, kExpFault1};
    for (int i = 0; i < 2; i++) {
      const bool want = ((g_port_want >> i) & 1) && ro.ports_allowed && s.exp_ok;
      const bool fault_low = !(s.exp_in0 & fault_bits[i]);
      en_out[i] = ports[i].step(now, want, fault_low, pol);
      s.port_want[i] = (g_port_want >> i) & 1;
      s.port[i] = ports[i].state();
      s.port_tries[i] = ports[i].tries();
      s.port_trips[i] = ports[i].trips();
    }
    if (g_exp_up) {
      static uint8_t last = 0xFF;
      const uint8_t o = exp_out1(en_out[0], en_out[1]);
      if (!exp_written || o != last) {
        if (wr8(kAddrExpander, kExpRegOut1, o)) {
          last = o;
          exp_written = true;
        }
      }
    }
    // Soft start: a port that just came on starts at 1/10 scale and the limiter releases from
    // there, so a full-white frame on a newly powered strip can't brown out the input before
    // the first current sample.
    for (int i = 0; i < 2; i++) {
      if (en_out[i] && !s.port_en[i] && limit > kSoftStartQ8) limit = kSoftStartQ8;
    }
    // Budget and current limiter: fast attack, slow release.
    s.budget = budget(s.contract, rail.sel_12v() ? kRail12Mv : kRail5Mv);
    {
      uint32_t worst_q8 = 256;
      auto clamp = [&](int32_t ma, uint32_t lim) {
        if (ma > 0 && lim && (uint32_t)ma > lim) {
          const uint32_t q = lim * 256u / (uint32_t)ma;
          if (q < worst_q8) worst_q8 = q;
        }
        if (lim == 0 && ma > 50) worst_q8 = 0;
      };
      if (s.ina_ok[0]) clamp(s.ma[0], s.budget.port_ma[0]);
      if (s.ina_ok[1]) clamp(s.ma[1], s.budget.port_ma[1]);
      if (s.ina_ok[2]) clamp(s.ma[2], s.budget.total_ma);
      if (worst_q8 < 256) {
        limit = (uint16_t)((uint32_t)limit * worst_q8 / 256);
        if (limit < 8) limit = 8;
      } else if (limit < 256) {
        limit = limit + 2 > 256 ? 256 : limit + 2;  // ~6 s from floor to full
      }
      // Overtemp (TMP117): full output to 85 C, linear derate to dark at 100 C.
      uint16_t therm = 256;
      if (s.temp_ok && s.temp_mdeg > kTempDerateMdeg) {
        therm = s.temp_mdeg >= kTempDarkMdeg
                    ? 0
                    : (uint16_t)(256 * (kTempDarkMdeg - s.temp_mdeg) / (kTempDarkMdeg - kTempDerateMdeg));
      }
      if (therm < limit) limit = therm;
      g_limit_q8 = limit;
    }
    g_task_alive_ms = now;
    s.limit_q8 = limit;
    for (int i = 0; i < 2; i++) s.port_en[i] = en_out[i];
    s.rail = rail.state();
    s.rail_fault = rail.last_fault();
    s.rail_want_12v = rail.want_12v();
    s.rail_sel_12v = rail.sel_12v();
    s.i2c_errors = g_i2c_errors;
    s.t_ms = now;
    // Indicators: green = powered; orange = 12 V rail (steady), blinking on any fault.
    const bool faulted = rail.state() == Rail::kFault || ports[0].state() >= Port::kBackoff ||
                         ports[1].state() >= Port::kBackoff;
    blink++;
    gpio_set_level((gpio_num_t)kGpioPowerLed, 0);
    gpio_set_level((gpio_num_t)kGpioStatusLed,
                   faulted ? ((blink / 5) & 1) : (rail.sel_12v() ? 0 : 1));
    taskENTER_CRITICAL(&g_mux);
    g_snap = s;
    taskEXIT_CRITICAL(&g_mux);
    first = false;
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
constexpr int kImuRing = 256;  // 1.3 s at 200 Hz: the loop task drains it between renders
struct ImuSample {
  int16_t a[3], g[3];
  uint64_t t_us;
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

// ------------------------------------------------- MMC5603NJ magnetometer (0x30) and
// BMP580 barometer (0x46), on the IMU task so their timestamps share the gyro's clock (the
// sensor core pairs each magnetometer reading with the rotation the gyro saw since the last).
// Register maps from the MEMSIC MMC5603NJ and Bosch BMP580 datasheets: UNVERIFIED on the
// bench (the product/chip IDs are checked at setup, so a wrong address or map fails loudly).
constexpr uint8_t kMagAddr = 0x30, kMagProductId = 0x10;
constexpr uint8_t kMagRegXout0 = 0x00, kMagRegStatus1 = 0x18, kMagRegCtrl0 = 0x1B,
                  kMagRegCtrl1 = 0x1C, kMagRegProductId = 0x39;
constexpr uint8_t kMagCtrl0TakeMeasM = 0x01, kMagCtrl0DoSet = 0x08, kMagCtrl0DoReset = 0x10,
                  kMagCtrl0AutoSr = 0x20, kMagCtrl1SwReset = 0x80, kMagStatus1MeasMDone = 0x40;
// 20-bit output, offset binary around 2^19, 16384 counts per gauss (= 100 µT).
constexpr float kMagUtPerCount = 100.0f / 16384.0f;
constexpr uint8_t kBaroAddr = 0x46;
constexpr uint8_t kBaroRegChipId = 0x01, kBaroRegTemp = 0x1D, kBaroRegIntStatus = 0x27,
                  kBaroRegOsr = 0x36, kBaroRegOdr = 0x37, kBaroRegCmd = 0x7E;
constexpr uint8_t kBaroCmdSoftReset = 0xB6;
// OSR: press_en, osr_p x4 (code 2), osr_t x1. ODR_CONFIG: deep_dis | forced mode (2).
constexpr uint8_t kBaroOsr = 0x40 | (2u << 3), kBaroForced = 0x80 | 0x02;
constexpr int kAuxEvery = 10;  // IMU periods per magnetometer step: 20 Hz; the barometer 10 Hz

struct MagSample {
  float ut[3];
  uint64_t t_us;
};
constexpr int kMagRing = 16;
MagSample g_mag_ring[kMagRing];
volatile uint32_t g_mag_head = 0, g_mag_tail = 0;
volatile bool g_mag_up = false, g_baro_up = false;
volatile float g_mag_last[3] = {}, g_baro_pa = 0, g_baro_c = 0;
volatile uint32_t g_mag_samples = 0, g_baro_samples = 0, g_baro_seq = 0, g_aux_errors = 0;

bool mag_setup() {
  uint8_t id = 0;
  wr8(kMagAddr, kMagRegCtrl1, kMagCtrl1SwReset);
  vTaskDelay(pdMS_TO_TICKS(20));
  if (!rd8(kMagAddr, kMagRegProductId, &id) || id != kMagProductId) {
    Log().printf("[mini] MMC5603: product id %02x (want %02x)\n", id, kMagProductId);
    return false;
  }
  // One SET then RESET pulse re-magnetizes the bridge; Auto_SR on every measurement then
  // cancels the bridge offset and its drift.
  bool ok = wr8(kMagAddr, kMagRegCtrl0, kMagCtrl0DoSet);
  vTaskDelay(pdMS_TO_TICKS(1));
  ok = ok && wr8(kMagAddr, kMagRegCtrl0, kMagCtrl0DoReset);
  vTaskDelay(pdMS_TO_TICKS(1));
  ok = ok && wr8(kMagAddr, kMagRegCtrl0, kMagCtrl0TakeMeasM | kMagCtrl0AutoSr);
  Log().printf("[mini] MMC5603 up: 20 Hz, auto set/reset%s\n", ok ? "" : " CONFIG FAILED");
  return ok;
}

// Read the measurement triggered one step ago, then trigger the next (6.6 ms at BW 00).
bool mag_step(uint64_t t_us) {
  uint8_t st = 0;
  if (!rd8(kMagAddr, kMagRegStatus1, &st)) return false;
  if (st & kMagStatus1MeasMDone) {
    uint8_t reg = kMagRegXout0, d[9];
    if (xfer(kMagAddr, &reg, 1, d, sizeof d) != 0) return false;
    MagSample m;
    for (int i = 0; i < 3; i++) {
      const uint32_t raw = ((uint32_t)d[2 * i] << 12) | ((uint32_t)d[2 * i + 1] << 4) | (d[6 + i] >> 4);
      m.ut[i] = ((int32_t)raw - (1 << 19)) * kMagUtPerCount;
      g_mag_last[i] = m.ut[i];
    }
    m.t_us = t_us;
    const uint32_t h = g_mag_head;
    if (h - g_mag_tail < (uint32_t)kMagRing) {
      g_mag_ring[h % kMagRing] = m;
      g_mag_head = h + 1;
    }
    g_mag_samples++;
  }
  return wr8(kMagAddr, kMagRegCtrl0, kMagCtrl0TakeMeasM | kMagCtrl0AutoSr);
}

bool baro_setup() {
  uint8_t id = 0;
  wr8(kBaroAddr, kBaroRegCmd, kBaroCmdSoftReset);
  vTaskDelay(pdMS_TO_TICKS(3));
  // 0x50 / 0x51: the BMP580/581 family's chip ids.
  if (!rd8(kBaroAddr, kBaroRegChipId, &id) || (id != 0x50 && id != 0x51)) {
    Log().printf("[mini] BMP580: chip id %02x (want 50/51)\n", id);
    return false;
  }
  uint8_t por;
  rd8(kBaroAddr, kBaroRegIntStatus, &por);  // clears the power-on-reset flag
  const bool ok = wr8(kBaroAddr, kBaroRegOsr, kBaroOsr) && wr8(kBaroAddr, kBaroRegOdr, kBaroForced);
  Log().printf("[mini] BMP580 up (id %02x): forced mode, 10 Hz, osr_p x4%s\n", id, ok ? "" : " CONFIG FAILED");
  return ok;
}

// Read the conversion forced one step ago (100 ms), then force the next.
bool baro_step() {
  uint8_t reg = kBaroRegTemp, d[6];
  if (xfer(kBaroAddr, &reg, 1, d, sizeof d) != 0) return false;
  const int32_t t = (int32_t)(((uint32_t)d[2] << 24) | ((uint32_t)d[1] << 16) | ((uint32_t)d[0] << 8)) >> 8;
  const uint32_t pr = ((uint32_t)d[5] << 16) | ((uint32_t)d[4] << 8) | d[3];
  if (pr != 0) {
    g_baro_c = t / 65536.0f;
    g_baro_pa = pr / 64.0f;
    g_baro_seq = g_baro_seq + 1;
    g_baro_samples++;
  }
  return wr8(kBaroAddr, kBaroRegOdr, kBaroForced);
}

void aux_step(uint32_t n, uint64_t t_us) {
  const uint32_t now = millis();
  static uint32_t mag_retry = 0, baro_retry = 0;
  static uint8_t mag_err = 0, baro_err = 0;
  if (n % kAuxEvery == 0) {
    if (!g_mag_up) {
      if ((int32_t)(now - mag_retry) >= 0) {
        mag_retry = now + 5000;
        g_mag_up = mag_setup();
      }
    } else if (!mag_step(t_us)) {
      g_aux_errors++;
      if (++mag_err >= 20) g_mag_up = false, mag_err = 0;
    } else {
      mag_err = 0;
    }
  } else if (n % (2 * kAuxEvery) == kAuxEvery / 2) {
    if (!g_baro_up) {
      if ((int32_t)(now - baro_retry) >= 0) {
        baro_retry = now + 5000;
        g_baro_up = baro_setup();
      }
    } else if (!baro_step()) {
      g_aux_errors++;
      if (++baro_err >= 20) g_baro_up = false, baro_err = 0;
    } else {
      baro_err = 0;
    }
  }
}

void imu_task(void *) {
  uint32_t retry_at = 0, n = 0, imu_run = 0;
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    // Never catch up: an overrun (slow or failing transfers) would otherwise loop back to back
    // at this priority and starve the power task of the bus.
    if (xTaskDelayUntil(&wake, pdMS_TO_TICKS(kImuPeriodMs)) == pdFALSE) {
      vTaskDelay(1);
      wake = xTaskGetTickCount();
    }
    aux_step(n++, (uint64_t)esp_timer_get_time());
    if (!g_imu_up) {
      const uint32_t now = millis();
      if ((int32_t)(now - retry_at) < 0) continue;
      retry_at = now + 2000;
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
    s.t_us = (uint64_t)esp_timer_get_time();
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

// DEBUG timing: the first thing setup() runs. The PD controller boots from VBUS on its own and
// answers the source's Discover Identity with its factory identity unless 0x47 is rewritten
// first, so this polls for it as early as the app can.
// TX Sink Capabilities (0x33): the factory PDO1 claims Dual-Role Data (b25), and on some
// boots Dual-Role Power (b29) without USB Communications Capable (b26). A Mac reads these
// once per attach, right after the contract, and takes USB data off the port ~2.5 s later
// with no reset or swap on either side. Present a plain USB device: USB comm capable, not
// dual-role. Volatile like 0x47: rewritten every boot, ahead of the source's Get_Sink_Cap.
bool pd_sinkcaps_fix() {
  uint8_t d[53];
  const int cnt = pd_read(0x33, d, sizeof d);
  if (cnt < 5) return false;
  const uint32_t v = rd_le32(d + 1);
  g_pd_snk_before = v;
  if ((v >> 30) != 0) return true;  // PDO1 not fixed: leave it
  const uint32_t want = (v | (1u << 26)) & ~((1u << 29) | (1u << 25));
  if (want != v) {
    uint8_t b[2 + 53];
    b[0] = 0x33;
    b[1] = (uint8_t)cnt;
    memcpy(b + 2, d, cnt);
    wr_le32(b + 3, want);
    if (xfer(kAddrPd, b, 2 + cnt, nullptr, 0) != 0) return false;
  }
  uint8_t r[8];
  if (pd_read(0x33, r, 5) < 5) return false;
  g_pd_snk_after = rd_le32(r + 1);
  g_pd_snk_ms = (uint32_t)(esp_clk_rtc_time() / 1000);
  return g_pd_snk_after == want;
}
void pd_early_task(void *) {
  // The controller rebuilds 0x33 from its ROM config when it forms the contract (~43 ms),
  // discarding an earlier write. Keep it right for the first 4 s of power-on, whenever the
  // source's single Get_Sink_Cap lands: rewrite whenever PDO1 differs.
  bool first = true;
  struct SnkEv { uint16_t ms; uint8_t what; uint8_t pad; uint32_t v; };  // what: 0 seen, 1 rewritten
  SnkEv ev[24] = {};
  int nev = 0;
  uint32_t last_seen = 0xFFFFFFFF;
  const bool power_on = esp_clk_rtc_time() < 1000000ull;
  while (esp_clk_rtc_time() < 4000000ull) {
    if (!g_pd_id_done) g_pd_id_done = pd_identity_fix();
    uint8_t r[8];
    if (pd_read(0x33, r, 5) >= 5) {
      const uint32_t v = rd_le32(r + 1);
      const uint32_t want = (v | (1u << 26)) & ~((1u << 29) | (1u << 25));
      if (v != last_seen && nev < 24) {
        ev[nev++] = {(uint16_t)(esp_clk_rtc_time() / 1000), 0, 0, v};
        last_seen = v;
      }
      if ((v >> 30) == 0 && v != want) {
        if (!first && !g_pd_snk_first_rebuild_ms) g_pd_snk_first_rebuild_ms = (uint32_t)(esp_clk_rtc_time() / 1000);
        if (pd_sinkcaps_fix()) {
          g_pd_snk_rewrites++;
          g_pd_snk_last_ms = (uint32_t)(esp_clk_rtc_time() / 1000);
          if (nev < 24) ev[nev++] = {(uint16_t)g_pd_snk_last_ms, 1, 0, g_pd_snk_after};
          last_seen = g_pd_snk_after;
        }
        first = false;
      }
    }
    vTaskDelay(1);
  }
  if (power_on) {
    Preferences p;
    if (p.begin("ledmapper", false)) {
      uint8_t prev[sizeof ev];
      const size_t got = p.isKey("mini_snk") ? p.getBytes("mini_snk", prev, sizeof prev) : 0;
      if (got) p.putBytes("mini_snk0", prev, got);
      p.putULong("mini_snkn0", p.getULong("mini_snkn", 0));
      p.putBytes("mini_snk", ev, sizeof(SnkEv) * nev);
      p.putULong("mini_snkn", g_pd_snk_rewrites);
      p.end();
    }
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
    const uint32_t alive = g_task_alive_ms;
    if (!alive) continue;  // not started yet
    const bool stale = (int32_t)(millis() - alive) > 1500;  // > the 12 V switch trace (600 ms) + ramp
    if (stale && !held) {
      gpio_set_level((gpio_num_t)kGpioExpReset, 0);
      g_limit_q8 = 0;
      held = true;
      Log().printf("[mini] WATCHDOG: power task silent %lu ms: ports off (expander held in reset)\n",
                   (unsigned long)(millis() - alive));
    } else if (!stale && held) {
      g_exp_up = false;  // the power task re-initializes it on its next cycle
      gpio_set_level((gpio_num_t)kGpioExpReset, 1);
      held = false;
      Log().printf("[mini] WATCHDOG: power task back: expander released\n");
    }
  }
}
void early() {
  if (!g_bus_mtx) g_bus_mtx = xSemaphoreCreateMutex();
  xTaskCreate(pd_early_task, "mini_pdid", 3072, nullptr, configMAX_PRIORITIES - 2, nullptr);
  xTaskCreate(pdtl_task, "mini_pdtl", 3072, nullptr, 3, nullptr);
  xTaskCreate(i2c_stats_task, "mini_i2cst", 3072, nullptr, 2, nullptr);
  xTaskCreate(power_watchdog_task, "mini_wdog", 2560, nullptr, configMAX_PRIORITIES - 3, nullptr);
}

void begin() {
  // Safe states first: 5 V rail, expander out of reset (its outputs come up with both ENs
  // low), Qwiic port off (IO8 high; it is also a strap, so only after boot).
  pin_out(kGpioRail12V, 0);
  pin_out(kGpioExpReset, 1);
  pin_out(kGpioQwiicEnN, 1);  // off until the persisted setting below
  pin_out(kGpioStatusLed, 1);
  pin_out(kGpioPowerLed, 0);
  delayMicroseconds(10);
  Preferences p;
  if (p.begin("ledmapper", true)) {
    g_want_12v = p.getUChar("mini_rail", 0) != 0;
    g_port_want = p.getUChar("mini_pen", 0x3) & 0x3;
    g_qwiic_on = p.getUChar("mini_qwiic", 1) != 0;
    const bool r12_failed = p.getUChar("mini_r12try", 0) != 0;
    g_magcal_boot_len = p.isKey("mini_magcal") ? p.getBytes("mini_magcal", g_magcal_boot, sizeof g_magcal_boot) : 0;
    p.end();
    if (r12_failed) {
      // The last 12 V switch was followed by a reset before the rail held 5 s: stay at 5 V
      // until asked again (MINI RAIL 12), instead of looping.
      g_want_12v = false;
      nvs_put("mini_rail", 0);
      nvs_put("mini_r12try", 0);
      g_failsafe = true;
      Log().printf("[mini] FAIL-SAFE: the last switch to 12 V reset the board; rail held at 5 V\n");
    }
  }
  if (g_trace.magic == kTraceMagic && !g_trace.done) trace_print("previous boot");
  else if (g_trace.magic != kTraceMagic) g_trace.n = 0;
  Log().printf("[mini] board driver: rail %s requested, ports %s%s\n", g_want_12v ? "12 V" : "5 V",
               (g_port_want & 1) ? "0" : "-", (g_port_want & 2) ? "1" : "-");
  // Qwiic port power (TPS2552 switch, IO8 active low): on by default, so a module on the port
  // is on the sensor bus when sensor_begin probes it (begin runs right after; the driver VM
  // and scan_i2c bring the bus up on demand either way).
  gpio_set_level((gpio_num_t)kGpioQwiicEnN, g_qwiic_on ? 0 : 1);
  if (g_qwiic_on) delay(5);  // the switch's soft start + a module's power-on
  if (!g_bus_mtx) g_bus_mtx = xSemaphoreCreateMutex();
  {
    Preferences bp;
    if (bp.begin("ledmapper", false)) {
      bp.putULong("mini_boots", bp.getULong("mini_boots", 0) + 1);
      bp.end();
    }
  }
  if (xTaskCreate(imu_task, "mini_imu", 3072, nullptr, 5, nullptr) != pdPASS) {
    Log().printf("[mini] imu task create FAILED\n");
  }
  if (xTaskCreate(task, "mini", 4096, nullptr, 6, &g_task) != pdPASS) {
    g_task = nullptr;
    Log().printf("[mini] task create FAILED\n");
  }
}

uint16_t limit_q8() { return g_limit_q8; }

void snapshot(Snapshot *out) {
  taskENTER_CRITICAL(&g_mux);
  *out = g_snap;
  taskEXIT_CRITICAL(&g_mux);
}

void set_rail_12v(bool v12) {
  g_want_12v = v12;
  Preferences p;
  if (p.begin("ledmapper", false)) {
    p.putUChar("mini_rail", v12 ? 1 : 0);
    p.end();
  }
}

void set_port(int port, bool on) {
  if (port < 0 || port > 1) return;
  uint8_t w = g_port_want;
  w = on ? (w | (1u << port)) : (w & ~(1u << port));
  g_port_want = w;
  Preferences p;
  if (p.begin("ledmapper", false)) {
    p.putUChar("mini_pen", w);
    p.end();
  }
}

void clear_faults() { g_clear = true; }

void imu_feed() {
  uint32_t t = g_imu_tail, mt = g_mag_tail;
  const uint32_t h = g_imu_head, mh = g_mag_head;
  if (t == h && mt == mh) return;
  if (!g_imu_started) {
    if (t == h) return;  // the magnetometer needs the IMU feed first
    lm_sensor_board_imu_start();
    const bool cal = lm_sensor_board_mag_cal_load(g_magcal_boot_len ? g_magcal_boot : nullptr, g_magcal_boot_len);
    g_imu_started = true;
    Log().printf("[mini] on-board IMU feeding the sensor fusion; compass %s\n",
                 cal ? "calibration loaded" : "uncalibrated (turn the board about two axes)");
  }
  if (g_magcal_reset) {
    g_magcal_reset = false;
    lm_sensor_board_mag_cal_load(nullptr, 0);
  }
  // In time order: each magnetometer reading after the gyro samples up to its timestamp, so
  // the sensor core pairs it with the rotation since the previous one.
  while (t != h || mt != mh) {
    const bool take_mag = mt != mh && (t == h || g_mag_ring[mt % kMagRing].t_us <= g_imu_ring[t % kImuRing].t_us);
    if (take_mag) {
      const MagSample &m = g_mag_ring[mt % kMagRing];
      lm_sensor_board_mag_ingest(m.ut, m.t_us);
      mt++;
    } else {
      const ImuSample &s = g_imu_ring[t % kImuRing];
      lm_sensor_board_imu_ingest(s.a, s.g, s.t_us);
      t++;
    }
  }
  g_imu_tail = t;
  g_mag_tail = mt;
  static uint32_t baro_seq = 0;
  if (g_baro_seq != baro_seq) {
    baro_seq = g_baro_seq;
    lm_sensor_board_baro_ingest(g_baro_pa, g_baro_c);
  }
  if (g_magcal_save_len == 0) {
    const size_t n = lm_sensor_board_mag_cal_take(g_magcal_save, sizeof g_magcal_save);
    if (n) {
      g_magcal_save_len = n;
      Log().printf("[mini] compass calibrated (saving)\n");
    }
  }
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
      "%ld.%01ldC | budget %lumA/%lumA lim %u/256 | faults %02x i2c_err %lu\n",
      s.rail_sel_12v ? "12V" : "5V", Rail::name(s.rail),
      s.rail == Rail::kFault ? (s.rail_fault == Rail::kFaultOver    ? "(over)"
                                : s.rail_fault == Rail::kFaultUnder ? "(under)"
                                                                    : "(no settle)")
                             : "",
      (unsigned long)s.mv[2], (long)s.ma[2], Port::name(s.port[0]), (long)s.ma[0],
      Port::name(s.port[1]), (long)s.ma[1], (unsigned long)s.mv[3], (long)s.ma[3],
      contract_str(s.contract, c, sizeof c), (long)(s.temp_mdeg / 1000),
      (long)(labs(s.temp_mdeg) % 1000 / 100), (unsigned long)s.budget.port_ma[0],
      (unsigned long)s.budget.total_ma, (unsigned)s.limit_q8, s.exp_in0, (unsigned long)s.i2c_errors);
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
  if (!strcasecmp(cmd, "MAG")) {
    const char *v = strtok_r(nullptr, " \t\r\n", &save);
    if (v && !strcasecmp(v, "RESET")) {
      Preferences p;
      if (p.begin("ledmapper", false)) {
        p.remove("mini_magcal");
        p.end();
      }
      g_magcal_boot_len = 0;
      g_magcal_reset = true;
      Log().printf("[mini] compass calibration erased: turn the board about two axes to recalibrate\n");
      return true;
    }
    const float x = g_mag_last[0], y = g_mag_last[1], z = g_mag_last[2];
    Log().printf("[mini] mag %s: %.2f %.2f %.2f uT (|m| %.1f) | samples %lu aux_err %lu (MINI MAG RESET to recalibrate)\n",
                 g_mag_up ? "up" : "DOWN", x, y, z, sqrtf(x * x + y * y + z * z),
                 (unsigned long)g_mag_samples, (unsigned long)g_aux_errors);
    return true;
  }
  if (!strcasecmp(cmd, "BARO")) {
    Log().printf("[mini] baro %s: %.1f Pa, %.2f C | samples %lu\n", g_baro_up ? "up" : "DOWN", g_baro_pa,
                 g_baro_c, (unsigned long)g_baro_samples);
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
  if (!strcasecmp(cmd, "PDTL")) {
    xTaskCreate([](void *) {
      g_log_slow = true;
      pdtl_print();
      g_log_slow = false;
      vTaskDelete(nullptr);
    }, "mini_pdtlp", 4096, nullptr, 1, nullptr);
    return true;
  }
  // DEBUG PD lab (USB-C data drop): raw TPS25730 host-interface access.
  //   MINI PDR <reg> [n]             read (logs count byte + up to 64 data bytes)
  //   MINI PDW <reg> <hexbytes>      write (the count byte is added)
  //   MINI PDC <4CC> [hexbytes]      4CC command: data to 0x09, cmd to 0x08, wait, log result
  //   MINI PDTL                      slow-print the last power-on PD timeline (below)
  if (!strcasecmp(cmd, "PDX")) {
    // Named PD experiments (too long for a 32-char command):
    //   SNK   TX sink caps (0x33): clear Dual-Role Power (b29) and Dual-Role Data (b25) in
    //         every sink PDO; keeps USB Communications Capable (b26)
    //   ID    rewrite TX Identity as a USB device (pd_identity_fix)
    //   NOMM  autonegotiate sink (0x37): operating current 0 (no Capability Mismatch)
    const char *x = strtok_r(nullptr, " \t\r\n", &save);
    uint8_t d[64];
    if (x && !strcasecmp(x, "SNK")) {
      const int cnt = pd_read(0x33, d, 53);
      if (cnt >= 5) {
        const int k = d[0] & 7;
        for (int i = 0; i < k && 1 + 4 * i + 4 <= cnt; i++) {
          uint32_t v = rd_le32(d + 1 + 4 * i);
          if ((v >> 30) == 0) v &= ~((1u << 29) | (1u << 25));  // fixed PDO bits only on PDO1 matter
          d[1 + 4 * i] = v & 0xFF; d[2 + 4 * i] = (v >> 8) & 0xFF; d[3 + 4 * i] = (v >> 16) & 0xFF; d[4 + 4 * i] = v >> 24;
        }
        uint8_t b[2 + 53];
        b[0] = 0x33; b[1] = (uint8_t)cnt;
        memcpy(b + 2, d, cnt);
        const int e = xfer(kAddrPd, b, 2 + cnt, nullptr, 0);
        uint8_t r[64];
        pd_read(0x33, r, 21);
        Log().printf("[mini] pdx snk: write %s, readback pdo1 %08lx pdo2 %08lx\n", e ? "ERROR" : "ok",
                     (unsigned long)rd_le32(r + 1), (unsigned long)rd_le32(r + 5));
      }
    } else if (x && !strcasecmp(x, "ID")) {
      g_pd_id_done = pd_identity_fix();
      Log().printf("[mini] pdx id: %s\n", g_pd_id_done ? "ok" : "FAILED");
    } else if (x && !strcasecmp(x, "NOMM")) {
      const int cnt = pd_read(0x37, d, 24);
      if (cnt >= 8) {
        uint32_t w0 = rd_le32(d);
        w0 &= ~0x3FFu;  // bits 9:0: operating current (10 mA units), by the 0x37 decode so far
        d[0] = w0 & 0xFF; d[1] = (w0 >> 8) & 0xFF; d[2] = (w0 >> 16) & 0xFF; d[3] = w0 >> 24;
        uint8_t b[2 + 24];
        b[0] = 0x37; b[1] = (uint8_t)cnt;
        memcpy(b + 2, d, cnt);
        const int e = xfer(kAddrPd, b, 2 + cnt, nullptr, 0);
        uint8_t r[24];
        pd_read(0x37, r, 8);
        Log().printf("[mini] pdx nomm: write %s, readback %08lx %08lx\n", e ? "ERROR" : "ok",
                     (unsigned long)rd_le32(r), (unsigned long)rd_le32(r + 4));
      }
    } else {
      Log().printf("[mini] usage: MINI PDX SNK|ID|NOMM\n");
    }
    return true;
  }
  if (!strcasecmp(cmd, "PDR") || !strcasecmp(cmd, "PDW") || !strcasecmp(cmd, "PDC")) {
    const char *a1 = strtok_r(nullptr, " \t\r\n", &save);
    const char *a2 = strtok_r(nullptr, " \t\r\n", &save);
    auto hexbytes = [](const char *h, uint8_t *out, int cap) {
      int k = 0;
      for (; h && h[0] && h[1] && k < cap; h += 2) {
        char t[3] = {h[0], h[1], 0};
        out[k++] = (uint8_t)strtoul(t, nullptr, 16);
      }
      return k;
    };
    auto dump = [](const char *what, uint8_t reg, const uint8_t *d, int cnt) {
      char o[140];
      size_t k = 0;
      for (int i = 0; i < cnt && k + 3 < sizeof o; i++) k += snprintf(o + k, sizeof o - k, "%02x", d[i]);
      o[k] = 0;
      Log().printf("[mini] %s 0x%02x [%d] %s\n", what, reg, cnt, o);
    };
    if (!a1) return true;
    if (!strcasecmp(cmd, "PDR")) {
      const uint8_t reg = (uint8_t)strtoul(a1, nullptr, 16);
      int n = a2 ? atoi(a2) : 64;
      uint8_t d[64];
      const int cnt = pd_read(reg, d, n > 64 ? 64 : n);
      dump("pdr", reg, d, cnt < 0 ? 0 : (cnt > 64 ? 64 : cnt));
      return true;
    }
    if (!strcasecmp(cmd, "PDW")) {
      const uint8_t reg = (uint8_t)strtoul(a1, nullptr, 16);
      uint8_t b[66];
      const int n = hexbytes(a2, b + 2, 64);
      b[0] = reg;
      b[1] = (uint8_t)n;
      const int e = xfer(kAddrPd, b, 2 + n, nullptr, 0);
      uint8_t d[64];
      const int cnt = pd_read(reg, d, 64);
      Log().printf("[mini] pdw 0x%02x %d bytes: %s\n", reg, n, e ? "ERROR" : "ok");
      dump("pdw readback", reg, d, cnt < 0 ? 0 : (cnt > 64 ? 64 : cnt));
      return true;
    }
    // PDC
    if (strlen(a1) != 4) return true;
    uint8_t b[66];
    const int n = hexbytes(a2, b + 2, 64);
    if (n) {
      b[0] = 0x09;
      b[1] = (uint8_t)n;
      xfer(kAddrPd, b, 2 + n, nullptr, 0);
    }
    const uint8_t c[6] = {0x08, 4, (uint8_t)a1[0], (uint8_t)a1[1], (uint8_t)a1[2], (uint8_t)a1[3]};
    const int e = xfer(kAddrPd, c, sizeof c, nullptr, 0);
    uint8_t st[4] = {0xFF, 0xFF, 0xFF, 0xFF}, d[64] = {};
    uint32_t t = 0;
    for (; !e && t < 3000; t += 10) {
      vTaskDelay(pdMS_TO_TICKS(10));
      if (pd_read(0x08, st, 4) >= 4 && (!(st[0] | st[1] | st[2] | st[3]) || !memcmp(st, "!CMD", 4))) break;
    }
    const int cnt = pd_read(0x09, d, 64);
    Log().printf("[mini] pdc %s: send %s, %lu ms, cmd reg '%c%c%c%c' (%02x%02x%02x%02x)\n", a1, e ? "ERROR" : "ok",
                 (unsigned long)t, st[0] >= 32 ? st[0] : '.', st[1] >= 32 ? st[1] : '.', st[2] >= 32 ? st[2] : '.',
                 st[3] >= 32 ? st[3] : '.', st[0], st[1], st[2], st[3]);
    dump("pdc data", 0x09, d, cnt < 0 ? 0 : (cnt > 16 ? 16 : cnt));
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
  Log().printf("[mini] commands: STATUS | RAIL 5|12 | PORT 0|1 ON|OFF | QWIIC ON|OFF | CLEAR | TRACE | IMU | MAG [RESET] | BARO | PD | I2C addr reg n\n");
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
  o->failsafe = g_failsafe;
  for (int i = 0; i < 2; i++) {
    o->port_state[i] = (uint8_t)s.port[i];
    o->port_en[i] = s.port_en[i];
    o->port_mv[i] = s.mv[i];
    o->port_ma[i] = s.ma[i];
    o->port_trips[i] = s.port_trips[i];
  }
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
