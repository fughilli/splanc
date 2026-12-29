// TEST ONLY (LM_MINI_BUS_TEST, never in an image for a lamp): splanc.mini's power chips,
// simulated below mini_board.cpp's xfer(), for a rig board that has none. Console:
//   MINI SIM ON | OFF            chips answer | the real bus, with nothing on it
//   MINI SIM HOLD 0|1            pull both lines low (inside the pins; the driver's real path)
//   MINI SIM LOSE <chip> <%>     lose single reads and writes at random
//   MINI SIM BURST <chip> <ms> <ms>  lose all for the first time, none for the second, repeat
//   MINI SIM GONE <chip> 0|1     the chip doesn't answer
//   MINI SIM SLOW 0|1            lost transfers time out after 20 ms, instead of a missing ACK
//   MINI SIM MA <port> <mA>      the port's current at full scale; it follows the limiter
//   MINI SIM MV <mV>             what the rail's monitor reads
//   MINI SIM FAULT <port> 0|1    the port's fault line
// <chip>: p0 p1 rail exp pd temp all. Included by mini_board.cpp only, inside its anonymous namespace.
#pragma once

namespace mini_bus_test {

struct Chip {
  const char *name;
  uint8_t addr;
  uint32_t percent, burst_ms, gap_ms;
  bool gone;
};
Chip g_chips[] = {{"p0", kAddrInaPort0, 0, 0, 0, false},
                  {"p1", kAddrInaPort1, 0, 0, 0, false},
                  {"rail", kAddrInaRail, 0, 0, 0, false},
                  {"exp", kAddrExpander, 0, 0, 0, false},
                  {"pd", kAddrPd, 0, 0, 0, false},
                  {"temp", kAddrTemp, 0, 0, 0, false}};
volatile bool g_on = false, g_slow = false;
volatile uint32_t g_mv = 5000, g_ma[2] = {}, g_ma_t0 = 0, g_lost = 0;
volatile bool g_fault[2] = {};
uint8_t g_out1 = 0, g_cfg1 = 0xFF;

bool active() { return g_on; }

bool lost(uint8_t addr) {
  for (const Chip &c : g_chips) {
    if (c.addr != addr) continue;
    return c.gone || esp_random() % 100 < c.percent ||
           (c.burst_ms && millis() % (c.burst_ms + c.gap_ms) < c.burst_ms);
  }
  return false;
}

// The limiter's reaction time: from the console line that raised the current to the first lower scale.
void limit_now(uint16_t q8) {
  static uint16_t last = 256;
  if (g_ma_t0 && q8 < last) {
    Log().printf("[mini-test] limiter: %u -> %u after %lu ms\n", last, q8, (unsigned long)(millis() - g_ma_t0));
    g_ma_t0 = 0;
  }
  last = q8;
}

// The ports as the eFuses see them: enabled by the expander, off while it is held in reset.
void ports_now(bool exp_in_reset) {
  static uint8_t last = 0xFF;
  if (exp_in_reset) g_out1 = 0, g_cfg1 = 0xFF;
  const uint8_t en = g_cfg1 == 0 ? g_out1 & 3 : 0;
  if (en != last) {
    Log().printf("[mini-test] t=%lu port power: p0 %s p1 %s\n", (unsigned long)millis(),
                 en & 1 ? "on" : "off", en & 2 ? "on" : "off");
    last = en;
  }
}

esp_err_t xfer(uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd, size_t rn) {
  const bool in_reset = !gpio_get_level((gpio_num_t)kGpioExpReset);
  ports_now(in_reset);
  if (lost(addr)) {
    g_lost = g_lost + 1;
    if (!g_slow) return ESP_ERR_INVALID_STATE;  // what the driver returns for a missing ACK
    vTaskDelay(pdMS_TO_TICKS(20));
    return ESP_ERR_TIMEOUT;
  }
  const uint8_t reg = wr[0];
  if (addr == kAddrExpander) {
    if (in_reset) return ESP_ERR_INVALID_STATE;
    if (wn == 2) {
      if (reg == kExpRegOut1) g_out1 = wr[1];
      if (reg == kExpRegCfg1) g_cfg1 = wr[1];
      ports_now(false);
      return ESP_OK;
    }
    const uint8_t en = g_cfg1 == 0 ? g_out1 & 3 : 0;
    uint8_t in0 = 0xFF;
    if (!(en & 1) || g_fault[0]) in0 &= (uint8_t)~kExpFault0;
    if (!(en & 2) || g_fault[1]) in0 &= (uint8_t)~kExpFault1;
    rd[0] = reg == kExpRegId ? kExpId : reg == kExpRegIn0 ? in0 : reg == kExpRegOut1 ? g_out1
            : reg == kExpRegCfg1 ? g_cfg1 : 0;
    return ESP_OK;
  }
  for (int i = 0; i < 4; i++) {
    if (addr != kInas[i].addr) continue;
    if (!rn) return ESP_OK;
    uint32_t ma = 0;
    for (int p = 0; p < 2; p++) {
      if ((i == p || i == 2) && g_cfg1 == 0 && ((g_out1 >> p) & 1)) ma += g_ma[p] * g_limit_q8 / 256;
    }
    const uint16_t v = reg == kInaRegMfr ? kInaMfrId : reg == kInaRegDie ? kInaDieId
                       : reg == kInaRegBus ? (uint16_t)(g_mv * 4 / 5)
                       : reg == kInaRegShunt ? (uint16_t)((uint64_t)ma * kInas[i].shunt_uohm / 2500)
                       : 0;
    rd[0] = (uint8_t)(v >> 8);
    rd[1] = (uint8_t)v;
    return ESP_OK;
  }
  if (addr == kAddrTemp && rn == 2) {
    const uint16_t v = reg == kTmpRegId ? 0x0117 : 3200;  // 25 C in 1/128 C
    rd[0] = (uint8_t)(v >> 8);
    rd[1] = (uint8_t)v;
    return ESP_OK;
  }
  if (addr == kAddrPd && rn && (reg == kPdRegActivePdo || reg == kPdRegActiveRdo)) {
    const uint32_t v = reg == kPdRegActivePdo ? (300u << 10) | 300u : (1u << 28) | (300u << 10) | 300u;
    memset(rd, 0, rn);
    rd[0] = (uint8_t)(rn - 1);
    for (size_t i = 0; i < 4 && i + 1 < rn; i++) rd[i + 1] = (uint8_t)(v >> (8 * i));
    return ESP_OK;
  }
  return ESP_ERR_INVALID_STATE;  // no IMU
}

void console(char **save) {
  const char *a[4] = {};
  for (auto &x : a) x = strtok_r(nullptr, " \t\r\n", save);
  const char *cmd = a[0] ? a[0] : "";
  const uint32_t n2 = a[2] ? strtoul(a[2], nullptr, 10) : 0, n3 = a[3] ? strtoul(a[3], nullptr, 10) : 0;
  const int port = a[1] && a[1][0] == '1' ? 1 : 0;
  if (!strcasecmp(cmd, "ON") || !strcasecmp(cmd, "OFF")) {
    for (Chip &c : g_chips) c.percent = c.burst_ms = c.gap_ms = 0, c.gone = false;
    g_ma[0] = g_ma[1] = 0;
    g_mv = 5000;
    g_fault[0] = g_fault[1] = g_slow = false;
    rtc_gpio_pulldown_dis(GPIO_NUM_6);
    rtc_gpio_pulldown_dis(GPIO_NUM_7);
    rtc_gpio_pullup_en(GPIO_NUM_6);
    rtc_gpio_pullup_en(GPIO_NUM_7);
    g_on = !strcasecmp(cmd, "ON");
  } else if (!strcasecmp(cmd, "HOLD")) {
    for (gpio_num_t g : {GPIO_NUM_6, GPIO_NUM_7}) {
      port ? rtc_gpio_pullup_dis(g) : rtc_gpio_pulldown_dis(g);
      port ? rtc_gpio_pulldown_en(g) : rtc_gpio_pullup_en(g);
    }
  } else if (!strcasecmp(cmd, "SLOW")) {
    g_slow = port;
  } else if (!strcasecmp(cmd, "MA")) {
    g_ma[port] = n2;
    g_ma_t0 = millis();
  } else if (!strcasecmp(cmd, "MV")) {
    g_mv = a[1] ? strtoul(a[1], nullptr, 10) : 5000;
  } else if (!strcasecmp(cmd, "FAULT")) {
    g_fault[port] = n2 != 0;
  } else {
    for (Chip &c : g_chips) {
      if (!a[1] || (strcasecmp(a[1], c.name) && strcasecmp(a[1], "all"))) continue;
      if (!strcasecmp(cmd, "LOSE")) c.percent = n2;
      if (!strcasecmp(cmd, "BURST")) c.burst_ms = n2, c.gap_ms = n3;
      if (!strcasecmp(cmd, "GONE")) c.gone = n2 != 0;
    }
  }
  Log().printf("[mini-test] t=%lu sim %s: %s %s %lu %lu | lost %lu | lines %d%d\n", (unsigned long)millis(),
               g_on ? "on" : "off", cmd, a[1] ? a[1] : "", (unsigned long)n2, (unsigned long)n3,
               (unsigned long)g_lost, rtc_gpio_get_level(GPIO_NUM_6), rtc_gpio_get_level(GPIO_NUM_7));
}

}  // namespace mini_bus_test
