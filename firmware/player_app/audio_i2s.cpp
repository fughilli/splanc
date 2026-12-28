// The on-board microphone's capture: see audio_i2s.h and docs/design/audio.md.
//
// The hardware side only: an ESP-IDF i2s_std RX channel (standard Philips I2S, master,
// mono left slot, 32-bit slots), a task that reads one DMA buffer (5 ms) at a time and
// hands the raw slots, with the esp_timer µs the read returned, to the audio core
// (audio_ffi.rs lm_audio_feed: decimation, features, the capture clock, the hop ring). The
// loop task drains the hops in sensor_loop. All of it is UNVERIFIED on hardware until the
// bench checklist in the design doc has been run.
#include <utility>
#include "audio_i2s.h"

#include "firmware/player_app/player_ffi.h"
#include "firmware/player_app/serial_log.h"

#include <Arduino.h>
#include <esp_timer.h>
#include <string.h>
#include <strings.h>

#if defined(LM_BOARD_SPLANC_MINI)
#define LM_AUDIO_MIC 1
#endif

#if defined(LM_AUDIO_MIC)

#include <driver/i2s_std.h>
#include <esp_cpu.h>
#include <esp_heap_caps.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>

namespace audio_i2s {
namespace {

struct MicConfig {
  int sck, ws, sd;
  // I2S frame rate. The T5848 picks its power mode from SCK (= 64 x the frame rate):
  // high-quality mode needs SCK 2.0-3.7 MHz, so it runs at 32 kHz (2.048 MHz) and the
  // core decimates 2:1; low-power mode (600-800 kHz SCK, ~9.4-12.5 kHz) would hold
  // the analysis rate's 8 kHz band only partly. (Datasheet DS-000479 figures as
  // excerpted, not read in full: UNVERIFIED.)
  uint32_t capture_hz;
  // The mic's own latency (its decimation filter), µs, removed from every stamp.
  // UNVERIFIED: 0 until measured (docs/design/audio.md, bench checklist).
  int32_t mic_delay_us;
  const char *part;
};

#if defined(LM_BOARD_SPLANC_MINI)
// hardware/splanc.mini/bringup/notes.md §1: IO18 mic_sck, IO19 mic_ws, IO20 mic_sd, all
// through 3.0 V <-> 1.8 V translators; L/R = GND (data in the WS-low slot = left).
constexpr MicConfig kMic = {18, 19, 20, 32000, 0, "T5848"};
#endif
// The ESP32-C3 LED badge (branch kevin/c3-badge-native-mac, board_caps_badge.textproto):
// an ICS-43434 on GPIO0 SCK, GPIO3 WS, GPIO1 SD. When that board lands here:
//   #elif defined(LM_BOARD_LED_BADGE)
//   constexpr MicConfig kMic = {0, 3, 1, 16000, 0, "ICS-43434"};
// (its SCK range 0.46-3.38 MHz takes 16 kHz directly) and define LM_AUDIO_MIC for it.

// One DMA buffer = 5 ms of frames; 4 of them = 20 ms of slack before the queue overflows.
constexpr uint32_t kBufFrames = kMic.capture_hz / 200;
constexpr uint32_t kDmaBufs = 4;
constexpr uint32_t kTaskStack = 4096;
// Above loopTask (9), which runs 50-90 ms passes (TLS, netstack, effect updates): below it
// the mic task waited those out and the 20 ms of DMA buffers were overwritten, silently
// (no queue overflow is reported for it), losing 40-75 % of the audio (MIC TASKS / MIC RATE
// on splanc.mini, 2026-12-27). It works in short bursts every 5 ms (~25 % of the CPU at
// 32 kHz), level with render (10), below xmit (11).
constexpr UBaseType_t kTaskPrio = 10;

i2s_chan_handle_t g_rx = nullptr;
int32_t g_buf[kBufFrames];
volatile int32_t g_raw[4];
volatile uint32_t g_reads = 0, g_read_errors = 0;
// Frames received, and the first read's time: the measured capture rate (MIC RATE).
volatile uint64_t g_frames = 0;
volatile int64_t g_first_us = 0, g_last_us = 0;
volatile bool g_up = false;

uint32_t cycles() { return (uint32_t)esp_cpu_get_cycle_count(); }

bool on_overflow(i2s_chan_handle_t, i2s_event_data_t *, void *) {
  lm_audio_overflow();
  return false;
}

void task(void *) {
  for (;;) {
    size_t got = 0;
    const esp_err_t e = i2s_channel_read(g_rx, g_buf, sizeof g_buf, &got, pdMS_TO_TICKS(100));
    const int64_t t = esp_timer_get_time();
    if (e != ESP_OK || got == 0) {
      g_read_errors++;
      continue;
    }
    const size_t n = got / sizeof(int32_t);
    for (int i = 0; i < 4 && i < (int)n; i++) g_raw[i] = g_buf[i];
    if (g_frames == 0) g_first_us = t;
    g_frames += n;
    g_last_us = t;
    lm_audio_feed(g_buf, n, t);
    g_reads++;
  }
}

bool start_i2s() {
  i2s_chan_config_t chan = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  chan.dma_desc_num = kDmaBufs;
  chan.dma_frame_num = kBufFrames;
  if (i2s_new_channel(&chan, nullptr, &g_rx) != ESP_OK) return false;
  i2s_std_config_t cfg = {};
  cfg.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(kMic.capture_hz);
  // Philips I2S: MSB one SCK after the WS edge, 24 data bits in a 32-bit slot (the T5848
  // and the ICS-43434 both), so read 32-bit slots; the core takes the top 24 bits.
  cfg.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
  cfg.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;  // L/R = GND: the WS-low slot
  cfg.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  cfg.gpio_cfg.bclk = (gpio_num_t)kMic.sck;
  cfg.gpio_cfg.ws = (gpio_num_t)kMic.ws;
  cfg.gpio_cfg.dout = I2S_GPIO_UNUSED;
  cfg.gpio_cfg.din = (gpio_num_t)kMic.sd;
  if (i2s_channel_init_std_mode(g_rx, &cfg) != ESP_OK) return false;
  i2s_event_callbacks_t cbs = {};
  cbs.on_recv_q_ovf = on_overflow;
  i2s_channel_register_event_callback(g_rx, &cbs, nullptr);
  return i2s_channel_enable(g_rx) == ESP_OK;
}

}  // namespace

void begin() {
  const size_t size = lm_audio_block_size(), align = lm_audio_block_align();
  void *mem = heap_caps_aligned_alloc(align < 4 ? 4 : align, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (!mem || !lm_audio_begin((uint8_t *)mem, size, kMic.capture_hz, kMic.mic_delay_us, kMic.part, cycles)) {
    Log().printf("[mic] audio core init FAILED (%u B)\n", (unsigned)size);
    if (mem) heap_caps_free(mem);
    return;
  }
  if (!start_i2s()) {
    Log().printf("[mic] I2S init FAILED (SCK %d WS %d SD %d)\n", kMic.sck, kMic.ws, kMic.sd);
    return;
  }
  if (xTaskCreate(task, "mic", kTaskStack, nullptr, kTaskPrio, nullptr) != pdPASS) {
    Log().printf("[mic] task create FAILED\n");
    return;
  }
  g_up = true;
  Log().printf("[mic] %s on SCK %d WS %d SD %d: %lu Hz capture, %lu B core + %lu B DMA\n", kMic.part, kMic.sck,
               kMic.ws, kMic.sd, (unsigned long)kMic.capture_hz, (unsigned long)size,
               (unsigned long)(kDmaBufs * kBufFrames * sizeof(int32_t)));
}

void drain() { lm_audio_drain(esp_timer_get_time()); }

bool console(const char *line, size_t len) {
  if (len < 3 || strncasecmp(line, "MIC", 3) != 0) return false;
  const char *rest = line + 3;
  while (*rest == ' ') rest++;
  if (!strncasecmp(rest, "TASKS", 5)) {
    // CPU share per task since the previous MIC TASKS (FreeRTOS run-time stats): who
    // starves the mic task. One line, busiest first.
    static TaskStatus_t prev[32];
    static UBaseType_t prev_n = 0;
    static uint32_t prev_total = 0;
    static TaskStatus_t cur[32];
    uint32_t total = 0;
    const UBaseType_t n = uxTaskGetSystemState(cur, 32, &total);
    const uint32_t dt = total - prev_total;
    struct Row { const char *name; uint32_t d; UBaseType_t prio; };
    Row rows[32];
    for (UBaseType_t i = 0; i < n; i++) {
      uint32_t before = 0;
      for (UBaseType_t j = 0; j < prev_n; j++)
        if (prev[j].xHandle == cur[i].xHandle) before = prev[j].ulRunTimeCounter;
      rows[i] = {cur[i].pcTaskName, cur[i].ulRunTimeCounter - before, cur[i].uxCurrentPriority};
    }
    for (UBaseType_t i = 1; i < n; i++)
      for (UBaseType_t j = i; j > 0 && rows[j].d > rows[j - 1].d; j--) std::swap(rows[j], rows[j - 1]);
    char line[400];
    int at = snprintf(line, sizeof line, "[mic] tasks over %.1f s:", dt / 1e6);
    for (UBaseType_t i = 0; i < n && i < 12 && at < (int)sizeof line - 40; i++)
      at += snprintf(line + at, sizeof line - at, " %s/%u %.0f%%", rows[i].name, (unsigned)rows[i].prio,
                     dt ? 100.0 * rows[i].d / dt : 0.0);
    Serial.printf("%s\n", line);  // direct: the log ring drops under load
    memcpy(prev, cur, sizeof(TaskStatus_t) * n);
    prev_n = n;
    prev_total = total;
    return true;
  }
  if (!strncasecmp(rest, "RATE", 4)) {
    // Frames per second of esp_timer since the first read (vs the configured rate): a
    // wrong I2S clock shows here (the core trusts capture_hz for every hop's length).
    const double dt = (double)(g_last_us - g_first_us) / 1e6;
    const double hz = dt > 0 ? (double)g_frames / dt : 0;
    Log().printf("[mic] rate %.1f Hz measured over %.1f s (configured %lu; %llu frames, %lu reads)\n", hz, dt,
                 (unsigned long)kMic.capture_hz, (unsigned long long)g_frames, (unsigned long)g_reads);
    return true;
  }
  if (!strncasecmp(rest, "RAW", 3)) {
    // The raw slots: a 24-bit sample left-justified in the slot has a zero low byte.
    Log().printf("[mic] raw slots %08lx %08lx %08lx %08lx (reads %lu, errors %lu)\n", (unsigned long)g_raw[0],
                 (unsigned long)g_raw[1], (unsigned long)g_raw[2], (unsigned long)g_raw[3],
                 (unsigned long)g_reads, (unsigned long)g_read_errors);
    return true;
  }
  uint32_t u[8];
  float f[7];
  if (!lm_audio_status(u, f, esp_timer_get_time())) {
    Log().printf("[mic] not running (%s)\n", g_up ? "no core" : "init failed");
    return true;
  }
  Log().printf(
      "[mic] %s %s: level %.1f dBFS (floor %.1f) peak %.1f | flux %.2f low %.2f | out %.2f onset %.2f | "
      "hops %lu ingested %lu ovf %lu clip %lu drop %lu | %lu cyc/hop | %s time | reads %lu err %lu\n",
      kMic.part, u[6] ? "running" : "STALLED", f[0], f[2], f[1], f[3], f[4], f[5], f[6], (unsigned long)u[0],
      (unsigned long)u[1], (unsigned long)u[2], (unsigned long)u[3], (unsigned long)u[4], (unsigned long)u[5],
      u[7] ? "mesh" : "local", (unsigned long)g_reads, (unsigned long)g_read_errors);
  float b[4] = {0, 0, 0, 0};
  uint32_t dropped = 0;
  const int32_t k = lm_beat_peek(b, &dropped);
  if (k == 2) {
    Log().printf("[mic] beat %.1f BPM phase %.2f conf %.2f count %lu | dropped %lu\n", b[0], b[1], b[2],
                 (unsigned long)b[3], (unsigned long)dropped);
  } else {
    Log().printf("[mic] beat: %s | dropped %lu\n", k == 1 ? "listening, none yet" : "no node", (unsigned long)dropped);
  }
  return true;
}

}  // namespace audio_i2s

#else  // no mic on this board

namespace audio_i2s {
void begin() {}
void drain() {}
bool console(const char *, size_t) { return false; }
}  // namespace audio_i2s

#endif
