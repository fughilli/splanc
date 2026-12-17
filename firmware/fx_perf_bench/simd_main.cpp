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

// ---- PPA blend formula probe (docs/design/p4-pie-simd.md §5) -------------
// For each alpha config, blends every (fg, bg) byte pair (a 256 x 256 grid in
// 256 x 64 blocks) and counts mismatches against candidate integer formulas
// and against blend_rgb8's float lerp. Prints `fxsb ppa_fit ...` lines.
namespace {
using Fn = int (*)(int f, int b, int a);
int c_float(int f, int b, int a) {
  float t = (float)a / 255.0f;
  return (int)((float)b + t * ((float)f - (float)b) + 0.5f);
}
int c_div(int f, int b, int a) { return (f * a + b * (255 - a)) / 255; }
int c_divr(int f, int b, int a) { return (f * a + b * (255 - a) + 127) / 255; }
int c_sh(int f, int b, int a) { return (f * a + b * (255 - a)) >> 8; }
int c_shr(int f, int b, int a) { return (f * a + b * (255 - a) + 128) >> 8; }
int c_sh256(int f, int b, int a) { return (f * a + b * (256 - a)) >> 8; }
int c_sh256r(int f, int b, int a) { return (f * a + b * (256 - a) + 128) >> 8; }
int c_x257(int f, int b, int a) { int x = f * a + b * (255 - a) + 128; return (x + (x >> 8)) >> 8; }
int c_x257t(int f, int b, int a) { int x = f * a + b * (255 - a); return (x + (x >> 8)) >> 8; }
int c_d(int f, int b, int a) { return b + (((f - b) * a) >> 8); }
int c_dr(int f, int b, int a) { return b + (((f - b) * a + 128) >> 8); }
int c_dd(int f, int b, int a) { return b + ((f - b) * a) / 255; }
int c_ddr(int f, int b, int a) { int d = (f - b) * a; return b + (d >= 0 ? (d + 127) / 255 : -((-d + 127) / 255)); }
int c_tt(int f, int b, int a) { return (f * a) / 255 + (b * (255 - a)) / 255; }
int c_tr(int f, int b, int a) { return (f * a + 127) / 255 + (b * (255 - a) + 127) / 255; }
int c_ts(int f, int b, int a) { return ((f * a) >> 8) + ((b * (255 - a)) >> 8); }
int c_tsr(int f, int b, int a) { return ((f * a + 128) >> 8) + ((b * (255 - a) + 128) >> 8); }
int c_a1(int f, int b, int a) { int q = a + (a >> 7); return (f * q + b * (256 - q)) >> 8; }
int c_a1r(int f, int b, int a) { int q = a + (a >> 7); return (f * q + b * (256 - q) + 128) >> 8; }
// Porter-Duff "over" with an 8-bit intermediate: bg*(255-a)/255 then the sum.
int c_pd(int f, int b, int a) { int ba = (255 * (255 - a)) / 255; return (f * a + b * ba) / 255; }
int c_pd8(int f, int b, int a) { int ba = (255 * (255 - a)) >> 8; return (f * a + b * ba) >> 8; }
struct Cand { const char *name; Fn fn; };
const Cand kCands[] = {
    {"float", c_float}, {"div", c_div},     {"divr", c_divr},   {"sh", c_sh},     {"shr", c_shr},
    {"sh256", c_sh256}, {"sh256r", c_sh256r}, {"x257", c_x257}, {"x257t", c_x257t}, {"d", c_d},
    {"dr", c_dr},       {"dd", c_dd},       {"ddr", c_ddr},     {"tt", c_tt},     {"tr", c_tr},
    {"ts", c_ts},       {"tsr", c_tsr},     {"a1", c_a1},       {"a1r", c_a1r},   {"pd", c_pd},
    {"pd8", c_pd8},
};
constexpr int kNC = sizeof(kCands) / sizeof(kCands[0]);

// One config. fg_mode: 0 = RGB888 + FIX a, 1 = ARGB8888 per-pixel a (NO_CHANGE),
// 2 = RGB888 + SCALE a (A' = 255*a >> 8), 3 = RGB888 + FIX a, bg NO_CHANGE.
// `eff` (out) = the alpha the candidates should use.
int probe_block(int fg_mode, int a, int y0, uint8_t *fg, uint8_t *bg, uint8_t *o, size_t ocap, size_t fcap) {
  constexpr int W = 256, H = 16;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x, b = y0 + y;
      uint8_t *p = bg + 3 * i;
      p[0] = b; p[1] = x; p[2] = 255 - b;  // PPA RGB888 in memory = B,G,R
      if (fg_mode == 1) {
        uint8_t *q = fg + 4 * i;
        q[0] = x; q[1] = b; q[2] = x; q[3] = a;  // B,G,R,A
      } else {
        uint8_t *q = fg + 3 * i;
        q[0] = x; q[1] = b; q[2] = x;
      }
    }
  ppa_blend_oper_config_t cfg = {};
  cfg.in_bg.buffer = bg;
  cfg.in_bg.pic_w = W; cfg.in_bg.pic_h = H; cfg.in_bg.block_w = W; cfg.in_bg.block_h = H;
  cfg.in_bg.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.in_fg = cfg.in_bg;
  cfg.in_fg.buffer = fg;
  cfg.in_fg.blend_cm = fg_mode == 1 ? PPA_BLEND_COLOR_MODE_ARGB8888 : PPA_BLEND_COLOR_MODE_RGB888;
  cfg.out.buffer = o; cfg.out.buffer_size = ocap; cfg.out.pic_w = W; cfg.out.pic_h = H;
  cfg.out.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
  cfg.bg_alpha_update_mode = fg_mode == 3 ? PPA_ALPHA_NO_CHANGE : PPA_ALPHA_FIX_VALUE;
  cfg.bg_alpha_fix_val = 255;
  if (fg_mode == 1) {
    cfg.fg_alpha_update_mode = PPA_ALPHA_NO_CHANGE;
  } else if (fg_mode == 2) {
    cfg.fg_alpha_update_mode = PPA_ALPHA_SCALE;
    cfg.fg_alpha_scale_ratio = (float)a / 256.0f;
  } else {
    cfg.fg_alpha_update_mode = PPA_ALPHA_FIX_VALUE;
    cfg.fg_alpha_fix_val = a;
  }
  cfg.mode = PPA_TRANS_MODE_BLOCKING;
  (void)fcap;
  return (int)ppa_do_blend(client(PPA_OPERATION_BLEND), &cfg);
}

void ppa_probe() {
  constexpr int W = 256, H = 16, N = W * H;
  // PSRAM (the PPA's AXI-DMA reaches it; internal RAM is the bench's).
  auto ps = [](size_t n, size_t *cap) {
    *cap = (n + kLine - 1) & ~(kLine - 1);
    return static_cast<uint8_t *>(heap_caps_aligned_calloc(kLine, 1, *cap, MALLOC_CAP_SPIRAM));
  };
  size_t ocap, bcap, fcap;
  uint8_t *o = ps(N * 3, &ocap), *bg = ps(N * 3, &bcap), *fg = ps(N * 4, &fcap);
  if (!o || !bg || !fg) {
    printf("fxsb ppa_fit alloc_failed psram_free=%u\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    return;
  }
  const int alphas[] = {1, 2, 3, 64, 100, 127, 128, 129, 200, 253, 254};
  const char *modes[] = {"fix", "argb", "scale", "fix_bgkeep"};
  for (int m = 0; m < 4; m++) {
    for (int a : alphas) {
      // eff alpha for SCALE: (255 * ratio*256) >> 8 per the HAL docs.
      int ea = m == 2 ? (255 * a) >> 8 : a;
      uint32_t miss[kNC] = {};
      int hist[5] = {};  // hw - float: <=-2, -1, 0, +1, >=2
      int rc = 0;

      for (int y0 = 0; y0 < 256; y0 += H) {
        rc |= probe_block(m, a, y0, fg, bg, o, ocap, fcap);
        for (int y = 0; y < H; y++)
          for (int x = 0; x < W; x++) {
            int i = y * W + x, b = y0 + y;
            const uint8_t *p = o + 3 * i;
            int fs[3] = {x, b, x}, bs[3] = {b, x, 255 - b};
            for (int k = 0; k < 3; k++) {
              int hw = p[k];
              for (int c = 0; c < kNC; c++)
                if (kCands[c].fn(fs[k], bs[k], ea) != hw) miss[c]++;
              int d = hw - c_float(fs[k], bs[k], ea);
              hist[d <= -2 ? 0 : d == -1 ? 1 : d == 0 ? 2 : d == 1 ? 3 : 4]++;
            }

          }
      }
      printf("fxsb ppa_fit mode=%s alpha=%d eff=%d rc=%d hw_minus_float=[%d,%d,%d,%d,%d]", modes[m], a, ea, rc,
             hist[0], hist[1], hist[2], hist[3], hist[4]);
      for (int c = 0; c < kNC; c++) printf(" %s=%u", kCands[c].name, (unsigned)miss[c]);
      printf("\n");
      fflush(stdout);

      vTaskDelay(1);
    }
  }
  // Raw samples for offline fitting: fg = x (ch0), bg = 0 and bg = 255, alpha 128 and 64.
  for (int a : {64, 128}) {
    for (int bgv : {0, 255, 100}) {
      probe_block(0, a, bgv - (bgv % H), fg, bg, o, ocap, fcap);
      int y = bgv % H;
      printf("fxsb ppa_raw alpha=%d bg=%d out=", a, bgv);
      for (int x = 0; x < 256; x++) printf("%02x", o[3 * (y * W + x)]);
      printf("\n");
      fflush(stdout);
    }
  }
  heap_caps_free(o); heap_caps_free(bg); heap_caps_free(fg);
  printf("fxsb ppa_fit done\n");
  fflush(stdout);
}

// Probe 2: uniform fg/bg over a 256 x 16 block; does the output depend on position?
void ppa_probe2() {
  constexpr int W = 256, H = 16, N = W * H;
  auto ps = [](size_t n, size_t *cap) {
    *cap = (n + kLine - 1) & ~(kLine - 1);
    return static_cast<uint8_t *>(heap_caps_aligned_calloc(kLine, 1, *cap, MALLOC_CAP_SPIRAM));
  };
  size_t ocap, bcap, fcap;
  uint8_t *o = ps(N * 3, &ocap), *bg = ps(N * 3, &bcap), *fg = ps(N * 3, &fcap);
  if (!o || !bg || !fg) { printf("fxsb ppa_pos alloc_failed\n"); return; }
  struct C { int f, b, a; } cs[] = {{100, 0, 64}, {100, 0, 128}, {3, 0, 128}, {200, 50, 100}, {255, 0, 200}, {7, 9, 77}};
  for (auto c : cs) {
    memset(fg, c.f, N * 3);
    memset(bg, c.b, N * 3);
    ppa_blend_oper_config_t cfg = {};
    cfg.in_bg.buffer = bg;
    cfg.in_bg.pic_w = W; cfg.in_bg.pic_h = H; cfg.in_bg.block_w = W; cfg.in_bg.block_h = H;
    cfg.in_bg.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
    cfg.in_fg = cfg.in_bg;
    cfg.in_fg.buffer = fg;
    cfg.out.buffer = o; cfg.out.buffer_size = ocap; cfg.out.pic_w = W; cfg.out.pic_h = H;
    cfg.out.blend_cm = PPA_BLEND_COLOR_MODE_RGB888;
    cfg.bg_alpha_update_mode = PPA_ALPHA_FIX_VALUE; cfg.bg_alpha_fix_val = 255;
    cfg.fg_alpha_update_mode = PPA_ALPHA_FIX_VALUE; cfg.fg_alpha_fix_val = c.a;
    cfg.mode = PPA_TRANS_MODE_BLOCKING;
    int rc = (int)ppa_do_blend(client(PPA_OPERATION_BLEND), &cfg);
    int hist[256] = {};
    for (int i = 0; i < N * 3; i++) hist[o[i]]++;
    printf("fxsb ppa_pos f=%d b=%d a=%d rc=%d exact=%.3f values:", c.f, c.b, c.a, rc, (c.f * c.a + c.b * (255 - c.a)) / 255.0);
    for (int v = 0; v < 256; v++) if (hist[v]) printf(" %d:%d", v, hist[v]);
    printf(" | row0:");
    for (int x = 0; x < 24; x++) printf(" %d", o[3 * x]);
    printf(" | row1:");
    for (int x = 0; x < 24; x++) printf(" %d", o[3 * (W + x)]);
    printf(" | ch012 px0: %d %d %d\n", o[0], o[1], o[2]);
    fflush(stdout);
  }
  heap_caps_free(o); heap_caps_free(bg); heap_caps_free(fg);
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
#ifdef FXSB_PPA_PROBE
  // The PPA blend probes (docs/design/p4-pie-simd.md §5). Opt-in: afterwards the
  // internal DMA heap can't give the bench's own ppa_* lines their buffers.
  ppa_probe2();
  ppa_probe();
#endif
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
