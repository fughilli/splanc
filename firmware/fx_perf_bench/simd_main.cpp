// FX SIMD bench image for the ESP32-P4 (docs/design/p4-pie-simd.md). No radio,
// no C6 link: boot, run the Rust bench once (fxsb_run: scalar VM vs the lane
// executor vs its PIE kernels, digests + cycles, the output stage), print
// `fxsb ...` lines, then idle (reset to run again).
// Also the PPA (2-D blend / fill / scale) prototypes the bench calls.
#include <Arduino.h>

#include <stdio.h>
#include <string.h>

#include "driver/ppa.h"
#include "esp_cpu.h"
#include "esp_heap_caps.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

extern "C" {
void fxsb_run(void);

uint32_t fxsb_cycles(void) { return esp_cpu_get_cycle_count(); }
// stdout = the UART0 console (the CH343 on the P4 boards); Arduino `Serial` is USB CDC.
void fxsb_write(const uint8_t *p, size_t n) {
  fwrite(p, 1, n, stdout);
  fflush(stdout);
}
void fxsb_yield(void) { vTaskDelay(1); }
}

namespace {

ppa_client_handle_t client(ppa_operation_t op) {
  static ppa_client_handle_t c[PPA_OPERATION_INVALID] = {};
  if (c[op] == nullptr) {
    ppa_client_config_t cfg = {};
    cfg.oper_type = op;
    cfg.max_pending_trans_num = 1;
    if (ppa_register_client(&cfg, &c[op]) != ESP_OK) c[op] = nullptr;
  }
  return c[op];
}

// PPA buffers must be aligned and sized to the L1 *and* L2 cache line (128 B
// covers both on the P4).
constexpr size_t kLine = 128;
uint8_t *dma_buf(size_t n, size_t *cap) {
  *cap = (n + kLine - 1) & ~(kLine - 1);
  return static_cast<uint8_t *>(heap_caps_aligned_calloc(kLine, 1, *cap, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA));
}

}  // namespace

extern "C" {

// out = PPA blend of fg `a` over bg `b` (w x h RGB888) with a fixed fg alpha.
// Cycles of the blocking transaction (driver cache sync included) in *cyc.
int fxsb_ppa_blend(uint32_t w, uint32_t h, uint32_t alpha, const uint8_t *a, const uint8_t *b, uint8_t *out,
                   uint32_t *cyc) {
  ppa_client_handle_t c = client(PPA_OPERATION_BLEND);
  if (c == nullptr) return -1;
  size_t n = w * h * 3, cap = 0;
  uint8_t *o = dma_buf(n, &cap);
  if (o == nullptr) return -2;
  size_t icap = 0;
  uint8_t *ia = dma_buf(n, &icap), *ib = dma_buf(n, &icap);
  if (ia == nullptr || ib == nullptr) return -3;
  memcpy(ia, a, n);
  memcpy(ib, b, n);
  ppa_blend_oper_config_t cfg = {};
  cfg.in_bg.buffer = ib;
  cfg.in_bg.pic_w = w;
  cfg.in_bg.pic_h = h;
  cfg.in_bg.block_w = w;
  cfg.in_bg.block_h = h;
  cfg.in_bg.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.in_fg = cfg.in_bg;
  cfg.in_fg.buffer = ia;
  cfg.out.buffer = o;
  cfg.out.buffer_size = cap;
  cfg.out.pic_w = w;
  cfg.out.pic_h = h;
  cfg.out.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.bg_alpha_update_mode = PPA_ALPHA_FIX_VALUE;
  cfg.bg_alpha_fix_val = 255;
  cfg.fg_alpha_update_mode = PPA_ALPHA_FIX_VALUE;
  cfg.fg_alpha_fix_val = alpha;
  cfg.mode = PPA_TRANS_MODE_BLOCKING;
  ppa_do_blend(c, &cfg);  // warm (first transaction allocates)
  uint32_t t0 = esp_cpu_get_cycle_count();
  esp_err_t e = ppa_do_blend(c, &cfg);
  *cyc = esp_cpu_get_cycle_count() - t0;
  memcpy(out, o, n);
  heap_caps_free(o);
  heap_caps_free(ia);
  heap_caps_free(ib);
  return e == ESP_OK ? 0 : (int)e;
}

int fxsb_ppa_fill(uint32_t w, uint32_t h, uint32_t rgb, uint8_t *out, uint32_t *cyc) {
  ppa_client_handle_t c = client(PPA_OPERATION_FILL);
  if (c == nullptr) return -1;
  size_t n = w * h * 3, cap = 0;
  uint8_t *o = dma_buf(n, &cap);
  if (o == nullptr) return -2;
  ppa_fill_oper_config_t cfg = {};
  cfg.out.buffer = o;
  cfg.out.buffer_size = cap;
  cfg.out.pic_w = w;
  cfg.out.pic_h = h;
  cfg.out.fill_cm = PPA_FILL_COLOR_MODE_RGB888;
  cfg.fill_block_w = w;
  cfg.fill_block_h = h;
  cfg.fill_color_val = rgb;
  cfg.mode = PPA_TRANS_MODE_BLOCKING;
  ppa_do_fill(c, &cfg);
  uint32_t t0 = esp_cpu_get_cycle_count();
  esp_err_t e = ppa_do_fill(c, &cfg);
  *cyc = esp_cpu_get_cycle_count() - t0;
  memcpy(out, o, n);
  heap_caps_free(o);
  return e == ESP_OK ? 0 : (int)e;
}

// Scale a sw x sh RGB888 picture to dw x dh (the texture/video resize path).
int fxsb_ppa_scale(uint32_t sw, uint32_t sh, uint32_t dw, uint32_t dh, uint32_t *cyc) {
  ppa_client_handle_t c = client(PPA_OPERATION_SRM);
  if (c == nullptr) return -1;
  size_t ncap = 0, ocap = 0;
  uint8_t *in = static_cast<uint8_t *>(heap_caps_aligned_calloc(kLine, 1, (sw * sh * 3 + kLine - 1) & ~(kLine - 1), MALLOC_CAP_SPIRAM));
  uint8_t *o = dma_buf(dw * dh * 3, &ocap);
  (void)ncap;
  if (in == nullptr || o == nullptr) {
    heap_caps_free(in);
    heap_caps_free(o);
    return -2;
  }
  for (size_t i = 0; i < sw * sh * 3; i++) in[i] = (uint8_t)(i * 7);
  ppa_srm_oper_config_t cfg = {};
  cfg.in.buffer = in;
  cfg.in.pic_w = sw;
  cfg.in.pic_h = sh;
  cfg.in.block_w = sw;
  cfg.in.block_h = sh;
  cfg.in.srm_cm = PPA_SRM_COLOR_MODE_RGB888;
  cfg.out.buffer = o;
  cfg.out.buffer_size = ocap;
  cfg.out.pic_w = dw;
  cfg.out.pic_h = dh;
  cfg.out.srm_cm = PPA_SRM_COLOR_MODE_RGB888;
  cfg.rotation_angle = PPA_SRM_ROTATION_ANGLE_0;
  cfg.scale_x = (float)dw / (float)sw;
  cfg.scale_y = (float)dh / (float)sh;
  cfg.mode = PPA_TRANS_MODE_BLOCKING;
  ppa_do_scale_rotate_mirror(c, &cfg);
  uint32_t t0 = esp_cpu_get_cycle_count();
  esp_err_t e = ppa_do_scale_rotate_mirror(c, &cfg);
  *cyc = esp_cpu_get_cycle_count() - t0;
  heap_caps_free(in);
  heap_caps_free(o);
  return e == ESP_OK ? 0 : (int)e;
}

}  // extern "C"

namespace {
void bench_task(void *) {
  vTaskDelay(pdMS_TO_TICKS(1500));
  fxsb_run();
  for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}
}  // namespace

void setup() {
  // A big stack: the VM's scratch and the bench's frames live on it.
  if (xTaskCreatePinnedToCore(bench_task, "fxsb", 32 * 1024, nullptr, 5, nullptr, 0) != pdPASS) {
    printf("fxsb task_create_failed free=%u largest=%u\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
  }
}

void loop() { vTaskDelay(pdMS_TO_TICKS(1000)); }
