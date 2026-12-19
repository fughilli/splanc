// Sensor core, C++ side: see sensor_bus.h and docs/design/sensor-core.md.
#include "sensor_bus.h"

#include <Arduino.h>
#include <driver/gpio.h>
#include <driver/i2c_master.h>
#include <driver/uart.h>
#include <esp_rom_gpio.h>
#include <soc/uart_periph.h>
#include <esp_cpu.h>
#include <esp_heap_caps.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <nvs.h>
#if defined(LM_SENSOR_SIM)
#include <freertos/semphr.h>
#include <string.h>
#endif

#include "player_ffi.h"
#include "serial_log.h"

namespace {

// 400 kHz: the MPU-6050's fast mode. A FIFO drain of 2 samples is ~0.8 ms of
// bus time; the i2c_master driver is interrupt-driven, so the task blocks on a
// semaphore during the transfer and the CPU stays free.
constexpr uint32_t kI2cHz = 400000;
// Per-transaction timeout. A NACK aborts after the address byte; this only
// bounds a stuck/stretched bus.
constexpr int kXferTimeoutMs = 10;
// Below the render (10) and netstack loop (10) tasks: the FIFO buffers
// >400 ms of samples, so being preempted by a long frame costs latency, never
// data or dt accuracy (sample timing comes from the IMU clock).
constexpr UBaseType_t kSensorTaskPrio = 5;
// Static-bound-checked (stack_bound.json "sensor"); heap-allocated only when a
// sensor is present. Static bound ~2.3 KB (3,160 B with the 1.25 margin + ISR context):
// persist_cal's Log().printf runs ROM vsnprintf (~1.5 KB), which the bound counted as
// 0 B until it learned the ROM frames.
static const uint32_t kSensorTaskStack = 3328;

i2c_master_bus_handle_t g_bus = nullptr;
// Device handles per 7-bit address, created lazily: the IMU (0x68/0x69), the RTC
// (0x51/0x52/0x68) and a driver VM part. Created on the task that first talks to the
// address (setup for the IMU and the RTC), looked up read-only after that.
struct DevSlot {
  uint8_t addr;
  i2c_master_dev_handle_t dev;
};
DevSlot g_devs[4] = {{0, nullptr}, {0, nullptr}, {0, nullptr}, {0, nullptr}};
TaskHandle_t g_task = nullptr;
int g_sda = -1, g_scl = -1;
// The pins passed the enable/conflict checks (the driver VM may bring the bus
// up later on them even if no native sensor answered at boot).
bool g_pins_ok = false;

int to_ret(esp_err_t e) {
  if (e == ESP_OK) return 0;
  // i2c_master reports an address NACK as ESP_ERR_INVALID_RESPONSE (IDF 5.2+)
  // or ESP_ERR_NOT_FOUND from probe.
  if (e == ESP_ERR_INVALID_RESPONSE || e == ESP_ERR_NOT_FOUND) return 1;
  return 2;
}

i2c_master_dev_handle_t dev_for(uint8_t addr, int *ret) {
  for (auto &s : g_devs) {
    if (s.dev && s.addr == addr) return s.dev;
  }
  // First contact: probe (no allocation) before creating a device object, so
  // an absent part costs nothing but the probe.
  esp_err_t e = i2c_master_probe(g_bus, addr, kXferTimeoutMs);
  if (e != ESP_OK) {
    *ret = to_ret(e) == 2 ? 2 : 1;
    return nullptr;
  }
  for (auto &s : g_devs) {
    if (!s.dev) {
      i2c_device_config_t dc = {};
      dc.dev_addr_length = I2C_ADDR_BIT_LEN_7;
      dc.device_address = addr;
      dc.scl_speed_hz = kI2cHz;
      if (i2c_master_bus_add_device(g_bus, &dc, &s.dev) != ESP_OK) {
        s.dev = nullptr;
        *ret = 2;
        return nullptr;
      }
      s.addr = addr;
      return s.dev;
    }
  }
  *ret = 2;
  return nullptr;
}

// Hot-plug: a module plugged in (or pulled) mid-transaction can leave a client holding SDA
// low or the controller in a bad state; every later transfer then times out. A transfer
// that fails with anything but a plain NACK resets the controller and clocks the bus free
// (i2c_master_bus_reset), at most every 200 ms, so the bus heals on its own instead of
// until the next reboot.
uint32_t g_recoveries = 0;
int64_t g_last_recovery_us = -1000000;
void maybe_recover(int ret) {
  if (ret != 2 || !g_bus) return;
  const int64_t now = esp_timer_get_time();
  if (now - g_last_recovery_us < 200000) return;
  g_last_recovery_us = now;
  g_recoveries++;
  const esp_err_t e = i2c_master_bus_reset(g_bus);
  // Rate-limited log (the first, then every 64th): no printf on these stacks.
  if (g_recoveries == 1 || (g_recoveries & 63) == 0) {
    Print &log = Log();
    log.print("[sensor] i2c bus recovery #");
    log.print(g_recoveries);
    log.print(e == ESP_OK ? " ok\n" : " failed\n");
  }
}

int bus_write_read(void *, uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd, size_t rn) {
  int ret = 0;
  i2c_master_dev_handle_t d = dev_for(addr, &ret);
  if (d) ret = to_ret(i2c_master_transmit_receive(d, wr, wn, rd, rn, kXferTimeoutMs));
  maybe_recover(ret);
  return ret;
}

int bus_write(void *, uint8_t addr, const uint8_t *wr, size_t wn) {
  int ret = 0;
  i2c_master_dev_handle_t d = dev_for(addr, &ret);
  if (d) ret = to_ret(i2c_master_transmit(d, wr, wn, kXferTimeoutMs));
  maybe_recover(ret);
  return ret;
}

uint32_t cycles() { return (uint32_t)esp_cpu_get_cycle_count(); }

const LmI2cOps kOps = {nullptr, bus_write_read, bus_write, cycles};

#if defined(LM_SENSOR_SIM)
// -- Simulated IMU (bench builds only: --per_file_copt=...sensor_bus.cpp@-DLM_SENSOR_SIM)
// No HITL DUT has an IMU, so a bench build measures the sensor core's HP-core cost
// (docs/design/lp-core.md §4) against a register-file MPU-6050 at 0x68 on a fake
// bus: WHO_AM_I, DEVICE_RESET, config read-back, a 100 Hz FIFO (12-byte frames,
// 1 KB, overwrite-oldest) and the data registers, fed a deterministic slow tilt +
// noise. Each transaction BLOCKS (semaphore + esp_timer, the CPU stays free) for a
// 400 kHz bus's time — address + register + payload bytes at 9 bits/byte plus 30 us
// of driver overhead — so the driver VM's mutex hold is the real one. The task's
// poll CPU excludes those waits (`[sensor-sim]` status line).
namespace sim {
constexpr uint8_t kAddr = 0x68;
constexpr uint32_t kOdrHz = 100;
uint8_t regs[128];
uint64_t fifo_t0_us = 0;  // FIFO reset time: frames produced since = elapsed * ODR
uint64_t rd_byte = 0;     // absolute stream index of the next FIFO byte
SemaphoreHandle_t sem = nullptr;
esp_timer_handle_t timer = nullptr;
volatile uint32_t block_cyc = 0;  // cycles spent blocked in fake bus time (all tasks)
uint32_t xfers = 0;

void power_on() {
  memset(regs, 0, sizeof regs);
  regs[0x6B] = 0x40;  // PWR_MGMT_1: SLEEP
  regs[0x75] = 0x68;  // WHO_AM_I
  fifo_t0_us = esp_timer_get_time();
  rd_byte = 0;
}

int16_t sample(uint32_t i, int ch) {
  uint32_t s = (i * 2654435761u + (uint32_t)ch * 0x9E3779B9u) | 1u;
  s ^= s << 13;
  s ^= s >> 17;
  s ^= s << 5;
  const int16_t n = (int16_t)((s >> 26) & 63) - 32;
  const int16_t ph = (int16_t)(i % 400);
  const int16_t tri = (ph < 200 ? ph : 400 - ph) - 100;
  static const int16_t base[6] = {0, 0, 4096, 0, 0, 40};  // +-8 g: 4096 LSB/g
  const int16_t k[6] = {12, 0, 0, 0, 2, 0};
  return (int16_t)(base[ch] + tri * k[ch] + n);
}

uint64_t produced_bytes() {
  if (!(regs[0x6A] & 0x40) || regs[0x23] != 0x78) return rd_byte;  // FIFO off
  return (uint64_t)(esp_timer_get_time() - fifo_t0_us) * kOdrHz / 1000000u * 12u;
}

uint8_t fifo_byte() {
  uint64_t prod = produced_bytes();
  if (prod - rd_byte > 1020) rd_byte = prod - 1020;  // overwrite-oldest (frame-aligned)
  if (rd_byte >= prod) return 0;
  const uint32_t frame = (uint32_t)(rd_byte / 12), off = (uint32_t)(rd_byte % 12);
  rd_byte++;
  const int16_t v = sample(frame, off / 2);
  return (off & 1) ? (uint8_t)(v & 0xFF) : (uint8_t)((uint16_t)v >> 8);
}

void timer_cb(void *) { xSemaphoreGive(sem); }

void block(size_t bytes) {
  if (!sem) {
    sem = xSemaphoreCreateBinary();
    esp_timer_create_args_t a = {};
    a.callback = timer_cb;
    a.name = "i2csim";
    esp_timer_create(&a, &timer);
  }
  const uint32_t us = 30 + (uint32_t)(bytes + 2) * 9 * 1000000u / 400000u;
  const uint32_t c0 = (uint32_t)esp_cpu_get_cycle_count();
  esp_timer_start_once(timer, us);
  xSemaphoreTake(sem, pdMS_TO_TICKS(10));
  block_cyc += (uint32_t)esp_cpu_get_cycle_count() - c0;
  xfers++;
}

int write_read(void *, uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd, size_t rn) {
  if (addr != kAddr || wn < 1) return 1;
  block(wn + rn);
  const uint8_t r = wr[0];
  if (r == 0x74) {
    for (size_t i = 0; i < rn; i++) rd[i] = fifo_byte();
  } else if (r == 0x72) {
    uint64_t c = produced_bytes() - rd_byte;
    if (c > 1020) c = 1020;
    rd[0] = (uint8_t)(c >> 8);
    if (rn > 1) rd[1] = (uint8_t)c;
  } else {
    if (r == 0x3B) {  // data registers: the newest sample (+ a 25 C temperature)
      const uint32_t i = (uint32_t)((esp_timer_get_time() - fifo_t0_us) * kOdrHz / 1000000u);
      for (int ch = 0; ch < 6; ch++) {
        const int16_t v = sample(i, ch);
        const int o = ch < 3 ? 0x3B + 2 * ch : 0x43 + 2 * (ch - 3);
        regs[o] = (uint8_t)((uint16_t)v >> 8);
        regs[o + 1] = (uint8_t)v;
      }
      regs[0x41] = 0x0E;  // ~25 C on the 6050 scale
      regs[0x42] = 0x00;
    }
    for (size_t i = 0; i < rn; i++) rd[i] = regs[(r + i) & 0x7F];
  }
  return 0;
}

int write(void *, uint8_t addr, const uint8_t *wr, size_t wn) {
  if (addr != kAddr || wn < 1) return 1;
  block(wn);
  for (size_t i = 1; i < wn; i++) {
    const uint8_t r = (uint8_t)(wr[0] + i - 1), v = wr[i];
    if (r == 0x6B && (v & 0x80)) {
      power_on();
    } else if (r == 0x6A) {
      if (v & 0x04) {  // FIFO_RESET
        fifo_t0_us = esp_timer_get_time();
        rd_byte = 0;
      }
      regs[r] = v & ~0x04;
    } else if (r != 0x75) {
      if (r == 0x23 && v == 0x78 && regs[r] != 0x78) {
        fifo_t0_us = esp_timer_get_time();
        rd_byte = 0;
      }
      regs[r & 0x7F] = v;
    }
  }
  return 0;
}

// Poll CPU accounting (sensor task): cycles inside lm_sensor_poll minus the fake
// bus waits, over the 5 s status window.
uint32_t poll_n = 0, poll_cpu_min = UINT32_MAX;
uint64_t poll_cpu_sum = 0, window_c0 = 0;
}  // namespace sim
#endif

#if defined(LM_SENSOR_SIM)
const LmI2cOps kSimOps = {nullptr, sim::write_read, sim::write, cycles};
#define LM_SENSOR_OPS kSimOps
#else
#define LM_SENSOR_OPS kOps
#endif

// The IMU keeps power across an ESP32 reset; a reset mid-read can leave it
// holding SDA low until it sees more clocks (indoor_localization hit this on
// its MPU-6050 nodes). Standard bus clear: clock SCL until SDA releases, then
// a STOP. Only runs when SDA is actually low (<0.2 ms).
void recover_bus(int sda, int scl) {
  gpio_set_direction((gpio_num_t)sda, GPIO_MODE_INPUT);
  gpio_set_pull_mode((gpio_num_t)sda, GPIO_PULLUP_ONLY);
  delayMicroseconds(5);
  if (gpio_get_level((gpio_num_t)sda) != 0) return;
  gpio_set_direction((gpio_num_t)scl, GPIO_MODE_INPUT_OUTPUT_OD);
  gpio_set_pull_mode((gpio_num_t)scl, GPIO_PULLUP_ONLY);
  int pulses = 0;
  for (; pulses < 18 && gpio_get_level((gpio_num_t)sda) == 0; pulses++) {
    gpio_set_level((gpio_num_t)scl, 0);
    delayMicroseconds(5);
    gpio_set_level((gpio_num_t)scl, 1);
    delayMicroseconds(5);
  }
  gpio_set_direction((gpio_num_t)sda, GPIO_MODE_INPUT_OUTPUT_OD);
  gpio_set_level((gpio_num_t)sda, 0);
  delayMicroseconds(5);
  gpio_set_level((gpio_num_t)scl, 1);
  delayMicroseconds(5);
  gpio_set_level((gpio_num_t)sda, 1);
  // No printf here: this runs under the FX VM's I2C reads (render and loopTask stacks), and
  // ROM vsnprintf alone costs ~1.5 KB of stack (//firmware/player_app:stack_bound_test).
  Print &log = Log();
  log.print("[sensor] bus clear: ");
  log.print(pulses);
  log.print(" SCL pulses, sda=");
  log.print(gpio_get_level((gpio_num_t)sda));
  log.print('\n');
}

void free_bus() {
  for (auto &s : g_devs) {
    if (s.dev) i2c_master_bus_rm_device(s.dev);
    s.dev = nullptr;
  }
  if (g_bus) i2c_del_master_bus(g_bus);
  g_bus = nullptr;
}

// Persist a calibration record (atomic NVS entry write; see calib.rs).
void persist_cal(const uint8_t *rec, size_t len) {
  nvs_handle_t h;
  if (nvs_open("ledmapper", NVS_READWRITE, &h) != ESP_OK) return;
  esp_err_t e = nvs_set_blob(h, "sens_cal", rec, len);
  if (e == ESP_OK) e = nvs_commit(h);
  nvs_close(h);
  Log().printf("[sensor] calibration saved (%u B) %s\n", (unsigned)len,
               e == ESP_OK ? "ok" : "FAILED");
}

void sensor_task(void *) {
  uint8_t rec[96];
  for (;;) {
#if defined(LM_SENSOR_SIM)
    const uint32_t b0 = sim::block_cyc, c0 = cycles();
#endif
    uint32_t ms = lm_sensor_poll((uint64_t)esp_timer_get_time());
#if defined(LM_SENSOR_SIM)
    const uint32_t cpu = (cycles() - c0) - (sim::block_cyc - b0);
    sim::poll_n++;
    sim::poll_cpu_sum += cpu;
    if (cpu < sim::poll_cpu_min) sim::poll_cpu_min = cpu;
#endif
    if (ms == 0xFFFFFFFFu) {
      // The driver VM took the IMU (submit_driver feed_imu): the bus stays up
      // (shared), this task goes away.
      Log().printf("[sensor] native sampler stopped: driver VM owns the IMU\n");
      g_task = nullptr;
      vTaskDelete(nullptr);
    }
    int32_t n = lm_sensor_take_cal_record(rec, sizeof rec);
    if (n > 0) persist_cal(rec, (size_t)n);
    vTaskDelay(pdMS_TO_TICKS(ms ? ms : 1));
  }
}

const char *state_name(uint32_t st) {
  switch (st) {
    case 1: return "absent";
    case 2: return "unknown-device";
    case 3: return "starting";
    case 4: return "running";
    case 5: return "fault";
    case 6: return "disabled";
    default: return "off";
  }
}

// -- driver VM host (driver_ffi.rs) ----------------------------------------------
void *drv_alloc(size_t n) { return heap_caps_malloc(n, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT); }
void drv_free(void *p) { heap_caps_free(p); }

bool make_bus(int sda, int scl) {
  recover_bus(sda, scl);
  i2c_master_bus_config_t bc = {};
  bc.i2c_port = -1;  // any free HP I2C controller
  bc.sda_io_num = (gpio_num_t)sda;
  bc.scl_io_num = (gpio_num_t)scl;
  bc.clk_source = I2C_CLK_SRC_DEFAULT;
  bc.glitch_ignore_cnt = 7;
  // Breakouts (GY-521) carry 4.7k-10k pull-ups; the internal ~45k ones keep an
  // empty bus from floating during the probe.
  bc.flags.enable_internal_pullup = 1;
  if (i2c_new_master_bus(&bc, &g_bus) != ESP_OK) {
    g_bus = nullptr;
    return false;
  }
  return true;
}

bool drv_bus_ensure() {
#if defined(LM_SENSOR_SIM)
  lm_sensor_set_ops(&LM_SENSOR_OPS);
  return g_pins_ok;
#endif
  if (g_bus) return true;
  if (!g_pins_ok || !make_bus(g_sda, g_scl)) return false;
  lm_sensor_set_ops(&kOps);
  // No printf: this runs under the driver VM's first I2C read (DrvBus::read_reg on the
  // held_load / render / loopTask stacks), and the P4 links newlib's vsnprintf (~2 KB of
  // stack with _dtoa_r), not the C6's ROM one (//firmware/player_app:p4_stack_bound_test).
  Print &log = Log();
  log.print("[sensor] i2c bus up for the driver VM (sda=");
  log.print(g_sda);
  log.print(" scl=");
  log.print(g_scl);
  log.print(")\n");
  return true;
}

bool drv_probe(uint8_t addr) {
  if (!g_bus || addr < 0x08 || addr > 0x77) return false;
  const esp_err_t e = i2c_master_probe(g_bus, addr, 5);
  if (e != ESP_OK && e != ESP_ERR_NOT_FOUND) maybe_recover(2);
  return e == ESP_OK;
}

size_t drv_scan(uint8_t *out, size_t cap) {
  size_t n = 0;
  if (!g_bus) return 0;
  for (uint8_t a = 0x08; a < 0x78 && n < cap; a++) {
    if (i2c_master_probe(g_bus, a, 5) == ESP_OK) out[n++] = a;
  }
  return n;
}

// -- GPIO driver intrinsics (gpio_read / gpio_mode; docs/design/lamp-power.md) --
// A driver may read a GPIO input (a touch module's OUT) and set its pull. Pins
// with another duty are refused: the LED outputs, the I2C bus pins in use,
// USB-Serial-JTAG (12/13) and the flash pins (18/19 on the SuperMini, 24..30
// in-package). The mode is applied once per change (gpio_config is not free),
// and a HITL pull simulation (sensor_gpio_sim) outranks the driver's pull.
#if CONFIG_IDF_TARGET_ESP32P4
// The Waveshare ESP32-P4-WIFI6 dev kit (board_caps_p4.textproto): the 40-pin header's
// RECOMMENDED GPIOs. Never GPIO4 (the C6 IO9 BOOT wire, J2 pad 4, that the player drives to
// reflash the C6), the Ethernet RMII pins (28-31, 49-52: in use whenever Ethernet is on),
// the C6's SDIO / EN / IO2 lines, UART0 (console + link) or USB.
constexpr int kGpioMax = 55;
bool board_pin_ok(int pin) {
  switch (pin) {
    case 2: case 3: case 5: case 20: case 21: case 22: case 23: case 26: case 27:
    case 32: case 33: case 46: case 47: case 48:
      return true;
    default:
      return false;
  }
}
#else
// ESP32-C6: not USB-Serial-JTAG (12/13), not the SuperMini's flash (18/19) or the
// in-package flash (24..30).
constexpr int kGpioMax = 31;
bool board_pin_ok(int pin) { return !(pin == 12 || pin == 13 || pin == 18 || pin == 19 || pin >= 24); }
#endif
int8_t g_gpio_mode[kGpioMax];
bool g_gpio_mode_init = false;
int g_sim_pin = -1;
int g_sim_pull = 0;

bool gpio_allowed(int pin) {
  if (!g_gpio_mode_init) {
    for (auto &m : g_gpio_mode) m = -1;
    g_gpio_mode_init = true;
  }
  if (pin < 0 || pin >= kGpioMax || !board_pin_ok(pin)) return false;
  if (pin == lm_hw_gpio(0) || pin == lm_hw_gpio(1)) return false;
  if ((g_bus || g_pins_ok) && (pin == g_sda || pin == g_scl)) return false;
  return true;
}

void apply_pull(int pin, int mode) {
  gpio_pull_mode_t pm = GPIO_FLOATING;
  if (mode == 1) pm = GPIO_PULLUP_ONLY;
  if (mode == 2) pm = GPIO_PULLDOWN_ONLY;
  if (pin == g_sim_pin && g_sim_pull != 0) pm = g_sim_pull == 1 ? GPIO_PULLUP_ONLY : GPIO_PULLDOWN_ONLY;
  gpio_set_pull_mode((gpio_num_t)pin, pm);
}

bool drv_gpio_mode(uint8_t pin, uint8_t mode) {
  if (!gpio_allowed(pin) || mode > 2) return false;
  if (g_gpio_mode[pin] == (int8_t)mode) return true;
  gpio_reset_pin((gpio_num_t)pin);
  gpio_set_direction((gpio_num_t)pin, GPIO_MODE_INPUT);
  apply_pull(pin, mode);
  g_gpio_mode[pin] = (int8_t)mode;
  Log().printf("[drv] gpio %u: input, pull %s\n", (unsigned)pin,
               mode == 1 ? "up" : mode == 2 ? "down" : "none");
  return true;
}

int32_t drv_gpio_read(uint8_t pin) {
  if (!gpio_allowed(pin)) return -1;
  if (g_gpio_mode[pin] < 0 && !drv_gpio_mode(pin, 0)) return -1;
  return gpio_get_level((gpio_num_t)pin) ? 1 : 0;
}

// -- the driver UART (uart_* intrinsics; fx_compiler UART_DEV) --------------------------------
// A half-duplex 8E2 serial port for a driver that talks to a peripheral's single-wire
// bootloader, e.g. UPDI (docs/design/sensor-core.md §8.3). One GPIO (TX = RX: open-drain with the
// pull-up, both directions on the pin) or two (TX through ~1k to the target pin, RX on the
// pin). Every sent byte comes back as an echo, which uart_tx reads and checks. The last HP
// UART is used (UART1 on the C6, UART4 on the P4); UART0 is the console / player link.
constexpr uart_port_t kDrvUart = (uart_port_t)(SOC_UART_HP_NUM - 1);
int g_uart_tx = -1, g_uart_rx = -1;
uint32_t g_uart_baud = 0;     // 0: closed
uint32_t g_uart_timeout = 20;  // ms per received byte

void uart_close() {
  if (g_uart_baud == 0) return;
  uart_driver_delete(kDrvUart);
  if (g_uart_tx >= 0) gpio_reset_pin((gpio_num_t)g_uart_tx);
  if (g_uart_rx >= 0 && g_uart_rx != g_uart_tx) gpio_reset_pin((gpio_num_t)g_uart_rx);
  g_uart_baud = 0;
  Log().printf("[drv] uart closed\n");
}

bool uart_open(uint32_t baud) {
  uart_close();
  if (baud == 0) return true;
  const int rx = g_uart_rx >= 0 ? g_uart_rx : g_uart_tx;
  if (!gpio_allowed(g_uart_tx) || !gpio_allowed(rx)) return false;
  uart_config_t c = {};
  c.baud_rate = (int)baud;
  c.data_bits = UART_DATA_8_BITS;
  c.parity = UART_PARITY_EVEN;
  c.stop_bits = UART_STOP_BITS_2;
  c.flow_ctrl = UART_HW_FLOWCTRL_DISABLE;
  c.source_clk = UART_SCLK_DEFAULT;
  if (uart_driver_install(kDrvUart, 512, 0, 0, nullptr, 0) != ESP_OK) return false;
  if (uart_param_config(kDrvUart, &c) != ESP_OK) {
    uart_driver_delete(kDrvUart);
    return false;
  }
  if (rx == g_uart_tx) {
    // Single wire: route TX (open-drain) and RX through the same pad by hand, so it does
    // not depend on the SDK's uart_set_pin accepting TX == RX.
    const gpio_num_t g = (gpio_num_t)g_uart_tx;
    gpio_reset_pin(g);
    gpio_set_level(g, 1);
    gpio_set_direction(g, GPIO_MODE_INPUT_OUTPUT_OD);
    gpio_set_pull_mode(g, GPIO_PULLUP_ONLY);
    esp_rom_gpio_connect_out_signal(g_uart_tx, UART_PERIPH_SIGNAL(kDrvUart, SOC_UART_TX_PIN_IDX), false, false);
    esp_rom_gpio_connect_in_signal(g_uart_tx, UART_PERIPH_SIGNAL(kDrvUart, SOC_UART_RX_PIN_IDX), false);
  } else if (uart_set_pin(kDrvUart, g_uart_tx, rx, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) != ESP_OK) {
    uart_driver_delete(kDrvUart);
    return false;
  } else {
    gpio_set_pull_mode((gpio_num_t)rx, GPIO_PULLUP_ONLY);
  }
  g_uart_baud = baud;
  uart_flush_input(kDrvUart);
  Log().printf("[drv] uart open: tx=%d rx=%d %u 8E2\n", g_uart_tx, rx, (unsigned)baud);
  return true;
}

int32_t uart_get(uint32_t timeout_ms) {
  uint8_t b;
  return uart_read_bytes(kDrvUart, &b, 1, pdMS_TO_TICKS(timeout_ms ? timeout_ms : 1)) == 1 ? b : -1;
}

// A UPDI BREAK: a 0x00 at 300 baud, 8E1 (12 bit times, 40 ms low: longer than the
// 24.6 ms the slowest UPDI clock needs), as pymcuprog's send_double_break does.
bool uart_send_breaks(uint8_t n) {
  if (g_uart_baud == 0) return false;
  for (uint8_t i = 0; i < n; i++) {
    uart_wait_tx_done(kDrvUart, pdMS_TO_TICKS(50));
    uart_set_baudrate(kDrvUart, 300);
    uart_set_stop_bits(kDrvUart, UART_STOP_BITS_1);
    const uint8_t z = 0;
    uart_write_bytes(kDrvUart, &z, 1);
    uart_wait_tx_done(kDrvUart, pdMS_TO_TICKS(100));
    vTaskDelay(pdMS_TO_TICKS(5));
    uart_set_baudrate(kDrvUart, g_uart_baud);
    uart_set_stop_bits(kDrvUart, UART_STOP_BITS_2);
    uart_flush_input(kDrvUart);
  }
  return true;
}

bool drv_uart_write(uint8_t reg, uint8_t val) {
  switch (reg) {
    case 1: {  // send one byte, then read back its echo
      if (g_uart_baud == 0) return false;
      if (uart_write_bytes(kDrvUart, &val, 1) != 1) return false;
      return uart_get(g_uart_timeout) == val;
    }
    case 2: return uart_send_breaks(val);
    case 3: return uart_open((uint32_t)val * 1200u);
    case 4: uart_close(); g_uart_tx = val; return gpio_allowed(val);
    case 5: uart_close(); g_uart_rx = val; return gpio_allowed(val);
    case 6: g_uart_timeout = val; return true;
    default: return false;
  }
}

int32_t drv_uart_read(uint8_t reg) {
  if (g_uart_baud == 0) return -1;
  if (reg == 1) return uart_get(g_uart_timeout);
  if (reg == 2) {
    size_t n = 0;
    uart_get_buffered_data_len(kDrvUart, &n);
    return n > 255 ? 255 : (int32_t)n;
  }
  return -1;
}

const LmDrvHost kDrvHost = {drv_alloc,     drv_free,      drv_bus_ensure, drv_scan,      cycles,
                            drv_gpio_read, drv_gpio_mode, drv_uart_write, drv_uart_read, drv_probe};

}  // namespace

void sensor_gpio_sim(int pin, int pull) {
  if (!gpio_allowed(pin)) {
    Log().printf("[drv] gpio sim refused on gpio %d\n", pin);
    return;
  }
  g_sim_pin = pull == 0 ? -1 : pin;
  g_sim_pull = pull;
  if (g_gpio_mode[pin] < 0) drv_gpio_mode((uint8_t)pin, 0);
  apply_pull(pin, g_gpio_mode[pin] < 0 ? 0 : g_gpio_mode[pin]);
  if (pull == 0) apply_pull(pin, g_gpio_mode[pin]);
  Log().printf("[drv] gpio %d sim pull %s\n", pin, pull == 1 ? "up" : pull == 2 ? "down" : "off");
}

static void log_rtc_line() {
  char line[200];
  if (lm_rtc_status_line(reinterpret_cast<uint8_t *>(line), sizeof line) > 0) Log().printf("%s\n", line);
}

void sensor_rtc_poll() {
  // A set_clock_config re-detect with the bus down (nothing answered at boot): bring
  // it up the way the driver VM does (only when the pins passed the boot checks), and
  // release it again if no RTC answered, so a lamp without one stays as it was.
  const bool brought = lm_rtc_wants_bus() && !g_bus && drv_bus_ensure();
  if (lm_rtc_poll((int64_t)esp_timer_get_time(), g_bus != nullptr) & LM_RTC_POLL_LOG) log_rtc_line();
  if (brought && !lm_rtc_present()) {  // (a driver VM program brings its own bus up later)
    free_bus();
    gpio_reset_pin((gpio_num_t)g_sda);
    gpio_reset_pin((gpio_num_t)g_scl);
    Log().printf("[sensor] i2c bus released (no RTC)\n");
  }
}

void sensor_loop() {
  lm_drv_poll((uint64_t)esp_timer_get_time());
  // With the driver VM feeding the IMU there is no sensor task: persist a
  // calibration the loop applied.
  if (!g_task) {
    uint8_t rec[96];
    int32_t n = lm_sensor_take_cal_record(rec, sizeof rec);
    if (n > 0) persist_cal(rec, (size_t)n);
  }
}

void sensor_begin(bool enabled, int sda, int scl, int int_gpio, int led_gpio0, int led_gpio1,
                  const uint8_t *cal, size_t cal_len) {
  g_sda = sda;
  g_scl = scl;
  lm_drv_set_host(&kDrvHost);
  auto led = [&](int g) { return g >= 0 && (g == led_gpio0 || g == led_gpio1); };
  if (!enabled || sda < 0 || scl < 0 || sda == scl || led(sda) || led(scl)) {
    lm_sensor_set_disabled(sda, scl, int_gpio);
    Log().printf("[sensor] disabled (en=%d sda=%d scl=%d led=%d/%d): %s\n", enabled, sda, scl,
                 led_gpio0, led_gpio1, enabled ? "pin conflict with an LED output" : "off");
    return;
  }
  // An INT pin that collides with the bus or an LED output is dropped (the
  // core polls anyway), not fatal.
  if (int_gpio == sda || int_gpio == scl || led(int_gpio)) {
    Log().printf("[sensor] INT gpio %d conflicts; ignoring it (polling)\n", int_gpio);
    int_gpio = -1;
  }
  g_pins_ok = true;
  uint32_t t0 = micros();
#if defined(LM_SENSOR_SIM)
  sim::power_on();
  Log().printf("[sensor] SIMULATED IMU (bench build): fake MPU-6050 at 0x68, no bus\n");
  if (false) {
#else
  if (!make_bus(sda, scl)) {
#endif
    lm_sensor_set_disabled(sda, scl, int_gpio);
    Log().printf("[sensor] i2c bus init FAILED on sda=%d scl=%d\n", sda, scl);
    return;
  }
  uint8_t st = lm_sensor_begin(&LM_SENSOR_OPS, sda, scl, int_gpio, (uint64_t)esp_timer_get_time(),
                               cal, cal_len);
  // The hardware RTC on the same bus (rtc_ffi.rs): detect + one read, nothing written.
  // An absent RTC costs three address NACKs.
#if defined(LM_SENSOR_SIM)
  const uint8_t rtc = 0;  // the fake answers at 0x68, where an RTC probe would look too
#else
  const uint8_t rtc = lm_rtc_begin((int64_t)esp_timer_get_time());
#endif
  uint32_t probe_us = micros() - t0;
  log_rtc_line();
  if (st == 3) {
    // Recognized IMU, reset issued: the task configures it once the part's
    // 100 ms reset time has passed (never blocking setup()).
    if (xTaskCreate(sensor_task, "sensor", kSensorTaskStack, nullptr, kSensorTaskPrio, &g_task) !=
        pdPASS) {
      g_task = nullptr;
      if (!rtc) free_bus();
      lm_sensor_set_disabled(sda, scl, int_gpio);
      Log().printf("[sensor] task create FAILED (heap)\n");
      return;
    }
    Log().printf("[sensor] IMU found, starting (sda=%d scl=%d probe %u us, cal %s)\n", sda, scl,
                 (unsigned)probe_us, cal_len ? "loaded" : "none");
    return;
  }
  if (rtc) {
    // No IMU, but an RTC answered: keep the bus for it (its hourly read runs on the
    // loop task; no sensor task is started).
    Log().printf("[sensor] %s on sda=%d scl=%d (probe %u us); bus kept for the RTC\n",
                 state_name(st), sda, scl, (unsigned)probe_us);
    return;
  }
  // Absent / unknown device / fault at boot and no RTC: release everything — zero
  // residual cost (no task, no bus objects). Hot-plug isn't supported.
  free_bus();
  gpio_reset_pin((gpio_num_t)sda);
  gpio_reset_pin((gpio_num_t)scl);
  Log().printf("[sensor] %s on sda=%d scl=%d (probe %u us)\n", state_name(st), sda, scl,
               (unsigned)probe_us);
}

void sensor_log_status() {
#if defined(LM_SENSOR_SIM)
  {
    const int64_t t = esp_timer_get_time();
    static int64_t t_last = 0;
    static uint32_t blk_last = 0;
    const uint32_t blk = sim::block_cyc;
    if (t_last && sim::xfers) {
      const double el_cyc = (double)(t - t_last) * 160.0;
      const unsigned n = sim::poll_n ? (unsigned)sim::poll_n : 1;
      Log().printf("[sensor-sim] task polls=%u cpu/poll mean=%u min=%u busy=%.3f%% | xfers=%u "
                   "bus-wait/xfer=%u cyc\n",
                   (unsigned)sim::poll_n, (unsigned)(sim::poll_cpu_sum / n),
                   (unsigned)(sim::poll_n ? sim::poll_cpu_min : 0),
                   100.0 * (double)sim::poll_cpu_sum / el_cyc, (unsigned)sim::xfers,
                   (unsigned)((blk - blk_last) / sim::xfers));
    }
    t_last = t;
    blk_last = blk;
    sim::poll_n = 0;
    sim::poll_cpu_sum = 0;
    sim::poll_cpu_min = UINT32_MAX;
    sim::xfers = 0;
  }
#endif
  if (!g_task) return;
  uint32_t u[6];
  float f[5];
  lm_sensor_status(u, f);
  Log().printf("[sensor] %s addr=0x%02x who=0x%02x %s n=%u %.1fHz q=%.3f,%.3f,%.3f,%.3f "
               "cyc=%u/%u err=%u ovf=%u\n",
               state_name(u[0] & 0xFF), (unsigned)((u[0] >> 8) & 0xFF),
               (unsigned)((u[0] >> 16) & 0xFF), (u[0] >> 24) ? "fifo" : "poll", (unsigned)u[1],
               f[0], f[1], f[2], f[3], f[4], (unsigned)u[3], (unsigned)u[4], (unsigned)u[2],
               (unsigned)u[5]);
}
