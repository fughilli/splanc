// LP-core study bench (docs/design/lp-core.md). A radio-less C6 image that
// loads lp_main.rs onto the LP core and measures, on both cores, the same
// Rust kernels (kernels.rs): the LP core's clock, the sensor core's fusion
// cost and bit-exactness, and an FX shading split across HP + LP. Logs
// `fxpb lp ...` lines (so //tools/fx_perf:run_bench captures them) and re-dumps
// them every few seconds for a late serial attach.
#include <Arduino.h>
#include <string.h>

#include "esp_cpu.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/lp_core_ll.h"

extern "C" {
uint32_t lpb_spin(uint32_t n);
uint32_t lpb_fusion(uint32_t n);
void lpb_plasma(uint8_t *out, uint32_t from, uint32_t to, float time);
// The start of the HP image's own LP SRAM use (RTC text/data/noinit, then the RTC
// heap): above the LP image only when linked with //firmware/lpcore:bench_ld.
extern char _rtc_text_start;
extern const uint8_t lp_image_fusion[];
extern const uint32_t lp_image_fusion_len;
extern const uint8_t lp_image_plasma[];
extern const uint32_t lp_image_plasma_len;
}

#ifndef LP_RESERVE
#error "LP_RESERVE (bytes of LP SRAM the LP image owns) must match lp.ld and memory.ld"
#endif

namespace {

struct Mailbox {
  uint32_t magic, seq, done, cmd, arg0, arg1, arg2, ptr, result, cycles, heartbeat;
};
constexpr uint32_t kMagic = 0x4C504231;
constexpr uintptr_t kLpBase = 0x50000000;
volatile Mailbox *const mb = reinterpret_cast<volatile Mailbox *>(kLpBase + LP_RESERVE - 0x40);

String g_log;
uint32_t g_seq = 0;
void out(const char *fmt, ...) {
  char line[200];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  Serial.printf("fxpb lp %s\n", line);
  g_log += "fxpb lp ";
  g_log += line;
  g_log += "\n";
}

uint32_t cyc() { return (uint32_t)esp_cpu_get_cycle_count(); }

bool lp_start(const uint8_t *img, uint32_t len) {
  if ((uintptr_t)&_rtc_text_start < kLpBase + LP_RESERVE) return false;  // would clobber RTC data
  lp_core_ll_set_wakeup_source(0);
  lp_core_ll_request_sleep();
  delay(2);
  volatile uint32_t *base = reinterpret_cast<volatile uint32_t *>(kLpBase);
  for (uint32_t i = 0; i < LP_RESERVE / 4; i++) base[i] = 0;
  memcpy(reinterpret_cast<void *>(kLpBase), img, len);
  g_seq = 0;
  lp_core_ll_fast_lp_mem_enable(false);
  lp_core_ll_stall_at_sleep_request(true);
  lp_core_ll_rst_at_sleep_enable(true);
  lp_core_ll_set_wakeup_source(LP_CORE_LL_WAKEUP_SOURCE_HP_CPU);
  lp_core_ll_debug_module_enable(true);
  lp_core_ll_hp_wake_lp();
  int64_t t0 = esp_timer_get_time();
  while (mb->magic != kMagic) {
    if (esp_timer_get_time() - t0 > 200000) return false;
  }
  return true;
}

// Start a command on the LP core (non-blocking).
void lp_post(uint32_t cmd, uint32_t a0, uint32_t a1 = 0, uint32_t a2 = 0, uint32_t ptr = 0) {
  mb->cmd = cmd;
  mb->arg0 = a0;
  mb->arg1 = a1;
  mb->arg2 = a2;
  mb->ptr = ptr;
  __asm__ volatile("fence" ::: "memory");
  mb->seq = ++g_seq;
}
// Wait for it; returns the wall time in us since `t0` (or -1 on timeout).
int64_t lp_wait(int64_t t0, int64_t timeout_us = 5000000) {
  while (mb->done != g_seq) {
    if (esp_timer_get_time() - t0 > timeout_us) return -1;
  }
  __asm__ volatile("fence" ::: "memory");
  return esp_timer_get_time() - t0;
}

uint32_t fnv(const uint8_t *p, size_t n) {
  uint32_t h = 0x811c9dc5u;
  for (size_t i = 0; i < n; i++) h = (h ^ p[i]) * 16777619u;
  return h;
}

constexpr uint32_t kSpin = 2000000;
constexpr uint32_t kSamples = 400;
constexpr uint32_t kLeds = 512;

void run() {
  if ((uintptr_t)&_rtc_text_start < kLpBase + LP_RESERVE) {
    out("FAIL linked without --@embedded//ld:esp32c6_sections_override=//firmware/lpcore:bench_ld "
        "(RTC data at %p overlaps the LP image)", &_rtc_text_start);
    return;
  }
  out("images fusion %u B plasma %u B, LP_RESERVE %u B, rtc heap total %u free %u, internal free %u largest %u",
      (unsigned)lp_image_fusion_len, (unsigned)lp_image_plasma_len, (unsigned)LP_RESERVE,
      (unsigned)heap_caps_get_total_size(MALLOC_CAP_RTCRAM),
      (unsigned)heap_caps_get_free_size(MALLOC_CAP_RTCRAM),
      (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
      (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
  if (!lp_start(lp_image_fusion, lp_image_fusion_len)) {
    out("FAIL lp core did not start (magic %08x)", (unsigned)mb->magic);
    return;
  }
  out("lp core up, heartbeat %u", (unsigned)mb->heartbeat);

  // 1. Raw clock: the same integer loop on both cores.
  {
    uint32_t c0 = cyc();
    int64_t t0 = esp_timer_get_time();
    uint32_t r_hp = lpb_spin(kSpin);
    uint32_t hp_cyc = cyc() - c0;
    int64_t hp_us = esp_timer_get_time() - t0;
    t0 = esp_timer_get_time();
    lp_post(1, kSpin);
    int64_t lp_us = lp_wait(t0);
    out("spin n=%u hp %u cyc %lld us | lp %u cyc %lld us -> lp %.2f MHz, hp/lp speed %.2fx, %s",
        (unsigned)kSpin, (unsigned)hp_cyc, hp_us, (unsigned)mb->cycles, lp_us,
        lp_us > 0 ? mb->cycles / (double)lp_us : 0.0, lp_us / (double)hp_us,
        r_hp == mb->result ? "match" : "MISMATCH");
  }

  // 2. Sensor fusion: Hub::ingest x400 + snapshot, the sensor core's per-sample path.
  for (int rep = 0; rep < 3; rep++) {
    uint32_t c0 = cyc();
    uint32_t h_hp = lpb_fusion(kSamples);
    uint32_t hp_cyc = cyc() - c0;
    int64_t t0 = esp_timer_get_time();
    lp_post(2, kSamples);
    int64_t lp_us = lp_wait(t0);
    out("fusion n=%u hp %u cyc/sample (%.1f us) | lp %u cyc/sample (%.1f us) | hash hp %08x lp %08x %s",
        (unsigned)kSamples, (unsigned)(hp_cyc / kSamples), hp_cyc / 160.0 / kSamples,
        (unsigned)(mb->cycles / kSamples), lp_us / (double)kSamples, (unsigned)h_hp,
        (unsigned)mb->result, h_hp == mb->result ? "BITEXACT" : "MISMATCH");
  }

  // 3. FX split: plasma.fx's native f32 shade over kLeds (the plasma LP image).
  if (!lp_start(lp_image_plasma, lp_image_plasma_len)) {
    out("FAIL lp core did not restart with the plasma image (magic %08x)", (unsigned)mb->magic);
    return;
  }
  uint8_t *a = (uint8_t *)heap_caps_malloc(3 * kLeds, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  uint8_t *b = (uint8_t *)heap_caps_malloc(3 * kLeds, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  if (!a || !b) {
    out("FAIL no heap for LED buffers");
    return;
  }
  const float t = 1.234f;
  uint32_t tb;
  memcpy(&tb, &t, 4);
  for (int rep = 0; rep < 3; rep++) {
    memset(a, 0, 3 * kLeds);
    memset(b, 0, 3 * kLeds);
    // HP alone (LP idle in its mailbox poll loop).
    int64_t t0 = esp_timer_get_time();
    lpb_plasma(a, 0, kLeds, t);
    int64_t hp_us = esp_timer_get_time() - t0;
    // LP alone, writing into HP SRAM.
    t0 = esp_timer_get_time();
    lp_post(3, 0, kLeds, tb, (uint32_t)b);
    int64_t lp_us = lp_wait(t0);
    bool lp_exact = memcmp(a, b, 3 * kLeds) == 0;
    // Split: LP gets the share that should finish together with the HP's.
    double r = hp_us / (double)lp_us;  // LP throughput relative to HP
    uint32_t k = (uint32_t)(kLeds * r / (1.0 + r));
    memset(b, 0, 3 * kLeds);
    t0 = esp_timer_get_time();
    lp_post(3, 0, k, tb, (uint32_t)b);
    int64_t h0 = esp_timer_get_time();
    lpb_plasma(b, k, kLeds, t);
    int64_t hp_part_us = esp_timer_get_time() - h0;
    int64_t split_us = lp_wait(t0);
    bool split_exact = memcmp(a, b, 3 * kLeds) == 0;
    // HP alone again while the LP spins (does LP activity slow the HP?).
    lp_post(1, 40000000);
    t0 = esp_timer_get_time();
    lpb_plasma(b, 0, kLeds, t);
    int64_t hp_busy_us = esp_timer_get_time() - t0;
    lp_wait(t0, 30000000);
    out("plasma leds=%u hp %lld us (%.2f us/led) | lp %lld us (%.2f us/led, %.2fx slower) %s",
        (unsigned)kLeds, hp_us, hp_us / (double)kLeds, lp_us, lp_us / (double)kLeds,
        lp_us / (double)hp_us, lp_exact ? "BITEXACT" : "MISMATCH");
    out("plasma split lp %u + hp %u leds: frame %lld us (hp part %lld us) vs hp-only %lld us -> %.1f%% faster %s; "
        "hp-only while lp busy %lld us",
        (unsigned)k, (unsigned)(kLeds - k), split_us, hp_part_us, hp_us,
        100.0 * (hp_us - split_us) / hp_us, split_exact ? "BITEXACT" : "MISMATCH", hp_busy_us);
  }
  heap_caps_free(a);
  heap_caps_free(b);
  out("done");
}

}  // namespace

void setup() {
  Serial.begin(115200);
  delay(1500);
  // run_bench.py's markers: "fxpb boot" (the image ran) and "fxpb done".
  Serial.printf("fxpb boot lp_bench\n");
  g_log += "fxpb boot lp_bench\n";
  run();
  g_log += "fxpb done\n";
  Serial.printf("fxpb done\n");
}

void loop() {
  delay(6000);
  Serial.printf("fxpb-dump BEGIN\n%sfxpb-dump END\n", g_log.c_str());
}
