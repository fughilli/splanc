// FX peripheral bench image for the ESP32-P4 (docs/design/p4-dual-core.md). No
// radio, no C6 link: boot, price the output encoder and the cross-core wake, run
// the Rust bench once (fxpb_run: every effect on core 0 alone vs on both HP
// cores, digests + cycles), print `fxpb ...` lines, then idle (reset to rerun).
#include <Arduino.h>

#include <array>
#include <stdio.h>
#include <string.h>

#include "esp_cpu.h"
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern "C" {
void fxpb_run(void);
void fxpb_share1(void);

uint32_t fxpb_cycles(void) { return esp_cpu_get_cycle_count(); }
// stdout = the UART0 console (the CH343 on the P4 boards); Arduino `Serial` is USB CDC.
void fxpb_write(const uint8_t *p, size_t n) {
  fwrite(p, 1, n, stdout);
  fflush(stdout);
}
void fxpb_yield(void) { vTaskDelay(1); }
}

namespace {

TaskHandle_t g_main = nullptr;    // the bench task (core 0)
TaskHandle_t g_worker = nullptr;  // the core-1 worker
volatile bool g_noop = false;     // the wake-latency probe: worker does nothing

void worker_task(void *) {
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    if (!g_noop) fxpb_share1();
    xTaskNotifyGive(g_main);
  }
}

// --- the output stage, as firmware/player_app/ws2812_parlio.cpp encodes it -------
// One wire byte -> 24 PARLIO samples (3 per WS2812 bit), LSB-first.
constexpr std::array<uint32_t, 256> kSamples = [] {
  std::array<uint32_t, 256> t{};
  for (uint32_t b = 0; b < 256; b++) {
    uint32_t w = 0;
    for (uint32_t j = 0; j < 8; j++) {
      const uint32_t bit = (b >> (7 - j)) & 1;
      w |= (1u | (bit << 1)) << (3 * j);
    }
    t[b] = w;
  }
  return t;
}();

__attribute__((noinline)) void encode_lane(uint8_t *dst, const uint8_t *rgb, uint32_t n, const uint8_t *ord) {
  for (uint32_t i = 0; i < n; i++) {
    const uint8_t *px = &rgb[3 * i];
    for (int k = 0; k < 3; k++) {
      const uint32_t s = kSamples[px[ord[k]]];
      *dst++ = static_cast<uint8_t>(s);
      *dst++ = static_cast<uint8_t>(s >> 8);
      *dst++ = static_cast<uint8_t>(s >> 16);
    }
  }
}

// The colour-correction LUT + brightness the render loop applies per LED (main.cpp cc_apply).
__attribute__((noinline)) void cc_apply_all(uint8_t *dst, const uint8_t *src, uint32_t n, const uint8_t lut[3][256],
                                            uint8_t scale) {
  for (uint32_t i = 0; i < n; i++) {
    dst[3 * i] = (uint8_t)((lut[0][src[3 * i]] * scale) >> 8);
    dst[3 * i + 1] = (uint8_t)((lut[1][src[3 * i + 1]] * scale) >> 8);
    dst[3 * i + 2] = (uint8_t)((lut[2][src[3 * i + 2]] * scale) >> 8);
  }
}

void output_stage() {
  constexpr uint32_t kN = 1024;
  static uint8_t rgb[kN * 3], cc[kN * 3];
  static uint8_t lut[3][256];
  alignas(4) static uint8_t wire[kN * 9 + 16];  // the driver's DMA buffer (L2MEM)
  for (uint32_t i = 0; i < kN * 3; i++) rgb[i] = (uint8_t)(i * 37 + (i >> 5));
  for (int c = 0; c < 3; c++)
    for (int i = 0; i < 256; i++) lut[c][i] = (uint8_t)((i * i) / 255 + c);
  const uint8_t ord[3] = {1, 0, 2};
  cc_apply_all(cc, rgb, kN, lut, 200);  // warm
  encode_lane(wire, cc, kN, ord);
  uint32_t t0 = esp_cpu_get_cycle_count();
  cc_apply_all(cc, rgb, kN, lut, 200);
  uint32_t t1 = esp_cpu_get_cycle_count();
  encode_lane(wire, cc, kN, ord);
  uint32_t t2 = esp_cpu_get_cycle_count();
  uint32_t h = 0x811c9dc5u;
  for (uint32_t i = 0; i < kN * 9; i++) h = (h ^ wire[i]) * 0x01000193u;
  printf("fxpb output leds=%u cc_apply_cyc_per_led=%u encode_cyc_per_led=%u wire_digest=%08x\n", (unsigned)kN,
         (unsigned)((t1 - t0) / kN), (unsigned)((t2 - t1) / kN), (unsigned)h);
  fflush(stdout);
}

// Cross-core wake + join with no work: the fixed cost a frame pays to use core 1.
void wake_latency() {
  g_noop = true;
  uint32_t best = UINT32_MAX, sum = 0;
  constexpr int kReps = 200;
  for (int i = 0; i < kReps; i++) {
    uint32_t t0 = esp_cpu_get_cycle_count();
    xTaskNotifyGive(g_worker);
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    uint32_t d = esp_cpu_get_cycle_count() - t0;
    sum += d;
    if (d < best) best = d;
  }
  g_noop = false;
  printf("fxpb wake round_trip_cyc min=%u mean=%u\n", (unsigned)best, (unsigned)(sum / kReps));
  fflush(stdout);
}

// Static stacks: in L2MEM by construction. A heap stack can land in LP SRAM when
// L2MEM runs short, and PIE's vector loads fault there.
StackType_t worker_stack[12 * 1024 / sizeof(StackType_t)];
StackType_t bench_stack[32 * 1024 / sizeof(StackType_t)];

void bench_task(void *) {
  vTaskDelay(pdMS_TO_TICKS(1500));
  printf("fxpb boot core=%d cpu_hz=%u\n", xPortGetCoreID(), (unsigned)getCpuFrequencyMhz() * 1000000u);
  fflush(stdout);
  output_stage();
  wake_latency();
  fxpb_run();
  // Stack high-water after every effect ran on both cores: sizes the player's
  // core-1 render worker (it runs the same lanes + scalar-fallback path).
  printf("fxpb stack_used worker=%u main=%u\n",
         (unsigned)(sizeof worker_stack - uxTaskGetStackHighWaterMark(g_worker) * sizeof(StackType_t)),
         (unsigned)(sizeof bench_stack - uxTaskGetStackHighWaterMark(nullptr) * sizeof(StackType_t)));
  fflush(stdout);
  for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}

}  // namespace

extern "C" {
void fxpb_kick(void) { xTaskNotifyGive(g_worker); }
void fxpb_join(void) { ulTaskNotifyTake(pdTRUE, portMAX_DELAY); }
}

void setup() {
  // The bench's statics (two cores' lane scratch and VM copies, the arena and memo
  // cache) leave a small heap: modest stacks, and say so if they don't fit.
  printf("fxpb heap free=%u largest=%u\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
         (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
  fflush(stdout);
  static StaticTask_t worker_tcb, bench_tcb;
  g_worker = xTaskCreateStaticPinnedToCore(worker_task, "fxpb1", sizeof worker_stack, nullptr, 5, worker_stack,
                                           &worker_tcb, 1);
  g_main = xTaskCreateStaticPinnedToCore(bench_task, "fxpb", sizeof bench_stack, nullptr, 5, bench_stack, &bench_tcb, 0);
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }
