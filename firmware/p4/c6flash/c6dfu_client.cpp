#include "firmware/p4/c6flash/c6dfu_client.h"

#include <driver/gpio.h>
#include <driver/sdmmc_host.h>
#include <esp_heap_caps.h>
#include <esp_serial_slave_link/essl.h>
#include <esp_serial_slave_link/essl_sdio.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <miniz.h>
#include <sdmmc_cmd.h>
#include <stdlib.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"
#include "firmware/p4/c6flash/c6_sdio_ready.h"
#include "firmware/p4/link/link_codec.h"

#define CLOG(...)                 \
  do {                            \
    if (log) log(__VA_ARGS__);    \
  } while (0)

bool c6dfu_trace = false;
#define TRACE(...)                              \
  do {                                          \
    if (c6dfu_trace) printf("[c6dfu] " __VA_ARGS__); \
  } while (0)

namespace {

// The flasher's (and the front end's) SDIO receive buffer size: ESSL must agree.
constexpr int kC6RxBuf = 512;
constexpr size_t kWire = LK_HEADER + LK_MTU;
constexpr size_t kStreamCap = 3 * kWire;
// Long ones: an erase of the whole front-end slot takes seconds on the C6's flash.
constexpr int kEraseTimeoutMs = 90 * 1000;
constexpr int kReplyTimeoutMs = 5 * 1000;
constexpr int kMd5TimeoutMs = 20 * 1000;

sdmmc_card_t g_card;
essl_handle_t g_essl = nullptr;
uint8_t* g_tx = nullptr;      // DMA: one frame
uint8_t* g_stream = nullptr;  // DMA: what ESSL hands over, split back into frames
// Buffers lent by the caller (c6dfu_lend_buffers: the player's idle link buffers), else
// allocated here once (c6migrate, a tool on its own) and kept.
uint8_t* g_lent_tx = nullptr;
uint8_t* g_lent_rx = nullptr;
uint8_t* g_own_tx = nullptr;
uint8_t* g_own_stream = nullptr;
size_t g_stream_len = 0;
uint16_t g_seq = 0;
uint8_t g_tag = 0;
// The last link frame read (LK_LINK payloads only).
uint8_t g_last[64];
size_t g_last_len = 0;
uint8_t g_last_features = 0;

// g_tx / g_stream for this session: the lent ones, else our own (allocated once).
bool session_buffers() {
  if (g_lent_tx && g_lent_rx) {
    g_tx = g_lent_tx;
    g_stream = g_lent_rx;
    return true;
  }
  if (!g_own_tx) g_own_tx = static_cast<uint8_t*>(heap_caps_malloc(kWire, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
  if (!g_own_stream)
    g_own_stream = static_cast<uint8_t*>(heap_caps_malloc(kStreamCap, MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
  g_tx = g_own_tx;
  g_stream = g_own_stream;
  return g_tx && g_stream;
}

void host_close() {
  if (g_essl) essl_sdio_deinit_dev(g_essl);
  g_essl = nullptr;
  sdmmc_host_deinit();
}

bool host_open_once(const C6Pins& p) {
  sdmmc_host_t host = SDMMC_HOST_DEFAULT();
  host.slot = SDMMC_HOST_SLOT_1;
  host.max_freq_khz = SDMMC_FREQ_DEFAULT;
  host.flags = SDMMC_HOST_FLAG_4BIT;
  host.dma_aligned_buffer = c6_card_buf;
  sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
  slot.clk = (gpio_num_t)p.clk;
  slot.cmd = (gpio_num_t)p.cmd;
  slot.d0 = (gpio_num_t)p.d0;
  slot.d1 = (gpio_num_t)p.d1;
  slot.d2 = (gpio_num_t)p.d2;
  slot.d3 = (gpio_num_t)p.d3;
  slot.d4 = slot.d5 = slot.d6 = slot.d7 = GPIO_NUM_NC;
  slot.width = 4;
  slot.flags = SDMMC_SLOT_FLAG_INTERNAL_PULLUP;
  sdmmc_host_deinit();  // whoever had it before (the link, ESP-Hosted)
  if (sdmmc_host_init() != ESP_OK || sdmmc_host_init_slot(SDMMC_HOST_SLOT_1, &slot) != ESP_OK) {
    sdmmc_host_deinit();
    return false;
  }
  memset(&g_card, 0, sizeof g_card);
  essl_sdio_config_t cfg = {&g_card, kC6RxBuf};
  TRACE("card init\n");
  const esp_err_t ci = sdmmc_card_init(&host, &g_card);
  TRACE("card init: 0x%x\n", ci);
  const bool ready = ci == ESP_OK && c6_sdio_fn1_ready(&g_card, 300);
  TRACE("function 1 ready: %d\n", ready);
  if (ready && essl_sdio_init_dev(&g_essl, &cfg) == ESP_OK) {
    const esp_err_t ei = essl_init(g_essl, 300);
    TRACE("essl_init: 0x%x\n", ei);
    if (ei == ESP_OK) return true;
  }
  host_close();
  return false;
}

// The next LK_LINK frame from the C6 into g_last, within `timeout_ms`. False on timeout.
bool read_link(int timeout_ms) {
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  for (;;) {
    // Whole frames already in the stream first.
    size_t off = 0;
    bool got = false;
    while (!got && g_stream_len - off >= LK_HEADER) {
      const uint8_t* f = g_stream + off;
      const size_t len = f[8] | f[9] << 8;
      if (f[0] != LK_VERSION || len > LK_MTU) {
        off++;
        continue;
      }
      if (g_stream_len - off < LK_HEADER + len) break;
      lk_header h;
      const uint8_t* pl;
      if (!lk_parse(f, LK_HEADER + len, &h, &pl)) {
        off++;
        continue;
      }
      off += LK_HEADER + len;
      if (h.type == LK_LINK && h.len > 0 && h.len <= sizeof g_last) {
        memcpy(g_last, pl, h.len);
        g_last_len = h.len;
        got = true;
      }
    }
    memmove(g_stream, g_stream + off, g_stream_len - off);
    g_stream_len -= off;
    if (got) return true;
    if (esp_timer_get_time() >= end) return false;
    uint32_t avail = 0;
    const esp_err_t ae = essl_get_rx_data_size(g_essl, &avail, 10);
    if (avail) TRACE("rx avail %u (0x%x)\n", (unsigned)avail, ae);
    if (ae != ESP_OK || avail == 0) {
      vTaskDelay(pdMS_TO_TICKS(2));
      continue;
    }
    if (g_stream_len == kStreamCap) g_stream_len = 0;  // garbage that never parsed
    size_t n = 0;
    TRACE("get_packet\n");
    const esp_err_t e = essl_get_packet(g_essl, g_stream + g_stream_len, kStreamCap - g_stream_len, &n, 10);
    TRACE("get_packet: 0x%x n=%u\n", e, (unsigned)n);
    if (e == ESP_OK || e == ESP_ERR_NOT_FINISHED) g_stream_len += n;
  }
}

bool send_link_payload(const uint8_t* p, size_t n) {
  lk_header h = {};
  h.ver = LK_VERSION;
  h.type = LK_LINK;
  h.seq = g_seq++;
  h.len = (uint16_t)n;
  lk_header_pack(&h, p, g_tx);
  memcpy(g_tx + LK_HEADER, p, n);
  return essl_send_packet(g_essl, g_tx, LK_HEADER + n, 2000) == ESP_OK;
}

const char* status_name(uint8_t st) {
  switch (st) {
    case C6DFU_BAD_ARGS: return "bad arguments";
    case C6DFU_OVERLAPS_RUNNING: return "overlaps the flasher's own image";
    case C6DFU_FLASH_ERR: return "flash error";
    case C6DFU_NO_TARGET: return "nothing valid to boot";
    case C6DFU_UNKNOWN: return "unknown command";
    default: return "?";
  }
}

// One request, its reply. C6DFU_R_OK with *data / *data_len pointing into g_last.
int request(c6dfu_req& r, int timeout_ms, const uint8_t** data, size_t* data_len, uint8_t* status_out, C6Log log) {
  // In PSRAM, kept: send_link_payload copies it into the DMA frame. Not internal RAM, which a
  // big fixture's boot needs whole (firmware-v1.19.0).
  static uint8_t* buf = nullptr;
  if (!buf) buf = static_cast<uint8_t*>(heap_caps_malloc(C6DFU_REQ_HDR + 4 + C6DFU_WRITE_MAX, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!buf) buf = static_cast<uint8_t*>(malloc(C6DFU_REQ_HDR + 4 + C6DFU_WRITE_MAX));
  if (!buf || !g_essl) return C6DFU_R_NO_MEM;
  r.tag = ++g_tag;
  const size_t n = c6dfu_req_encode(&r, buf, C6DFU_REQ_HDR + 4 + C6DFU_WRITE_MAX);
  if (n == 0 || !send_link_payload(buf, n)) {
    CLOG("c6dfu: send of command %u failed\n", r.cmd);
    return C6DFU_R_NO_REPLY;
  }
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  while (esp_timer_get_time() < end) {
    if (!read_link(100)) continue;
    uint8_t cmd, tag, st;
    const uint8_t* d;
    size_t dl;
    if (!c6dfu_reply_decode(g_last, g_last_len, &cmd, &tag, &st, &d, &dl) || tag != r.tag) continue;  // HELLOs
    if (status_out) *status_out = st;
    if (st != C6DFU_OK) {
      CLOG("c6dfu: command %u at 0x%x refused: %s\n", r.cmd, (unsigned)r.off, status_name(st));
      return C6DFU_R_REFUSED;
    }
    if (data) *data = d;
    if (data_len) *data_len = dl;
    return C6DFU_R_OK;
  }
  CLOG("c6dfu: no reply to command %u\n", r.cmd);
  return C6DFU_R_NO_REPLY;
}

int md5_at(uint32_t off, uint32_t len, uint8_t out[16], C6Log log) {
  c6dfu_req r = {};
  r.cmd = C6DFU_MD5;
  r.off = off;
  r.len = len;
  const uint8_t* d;
  size_t dl = 0;
  const int rc = request(r, kMd5TimeoutMs, &d, &dl, nullptr, log);
  if (rc != C6DFU_R_OK) return rc;
  if (dl != 16) return C6DFU_R_NO_REPLY;
  memcpy(out, d, 16);
  return C6DFU_R_OK;
}

}  // namespace

void c6dfu_strap_reset(const C6Pins& p) {
  gpio_reset_pin((gpio_num_t)p.d2);
  gpio_set_direction((gpio_num_t)p.d2, GPIO_MODE_OUTPUT);
  gpio_set_level((gpio_num_t)p.d2, 0);
  gpio_reset_pin((gpio_num_t)p.en);
  gpio_set_direction((gpio_num_t)p.en, GPIO_MODE_OUTPUT);
  gpio_set_level((gpio_num_t)p.en, 0);
  vTaskDelay(pdMS_TO_TICKS(50));
  gpio_set_level((gpio_num_t)p.en, 1);
  // The bootloader checks the app image (a power-on reset hashes all of it: ~2 MB), then
  // the app's SECONDARY init stage reads the strap. Generous: holding costs nothing.
  vTaskDelay(pdMS_TO_TICKS(3000));
  gpio_set_direction((gpio_num_t)p.d2, GPIO_MODE_INPUT);
  gpio_pulldown_dis((gpio_num_t)p.d2);
  gpio_pullup_en((gpio_num_t)p.d2);
}

int c6dfu_open(const C6Pins& pins, int timeout_ms, C6DfuInfo* info, C6Log log) {
  if (!session_buffers()) return C6DFU_R_NO_MEM;
  const int64_t t0 = esp_timer_get_time(), end = t0 + timeout_ms * 1000LL;
  int tries = 0;
  bool said_other = false;
  while (esp_timer_get_time() < end) {
    tries++;
    g_stream_len = 0;
    if (!host_open_once(pins)) {
      vTaskDelay(pdMS_TO_TICKS(200));
      continue;
    }
    // The flasher says HELLO every 100 ms until spoken to.
    const int64_t hello_end = esp_timer_get_time() + 1500 * 1000LL;
    bool flasher = false, other = false;
    while (!flasher && esp_timer_get_time() < hello_end && read_link(100)) {
      if (g_last[0] != LK_OP_HELLO || g_last_len <= LK_HELLO_FEATURES_AT) continue;
      g_last_features = g_last[LK_HELLO_FEATURES_AT];
      flasher = (g_last_features & LK_FE_FLASHER) != 0;
      other = !flasher;
    }
    if (!flasher) {
      host_close();
      // Something else said HELLO (a front end on its way into the flasher, or one that
      // isn't going): keep looking until the timeout.
      if (other && !said_other) CLOG("c6dfu: HELLO from a non-flasher image (features 0x%02x)\n", g_last_features);
      said_other |= other;
      vTaskDelay(pdMS_TO_TICKS(300));
      continue;
    }
    CLOG("c6dfu: flasher HELLO after %u ms (%d tries)\n", (unsigned)((esp_timer_get_time() - t0) / 1000), tries);
    c6dfu_req r = {};
    r.cmd = C6DFU_INFO;
    const uint8_t* d;
    size_t dl = 0;
    const int rc = request(r, kReplyTimeoutMs, &d, &dl, nullptr, log);
    if (rc != C6DFU_R_OK || dl < C6DFU_INFO_LEN) {
      host_close();
      return rc != C6DFU_R_OK ? rc : C6DFU_R_NO_REPLY;
    }
    C6DfuInfo i = {c6dfu_get32(d), c6dfu_get32(d + 4), c6dfu_get32(d + 8), d[12]};
    CLOG("c6dfu: flasher runs at 0x%x (+0x%x) on the %s layout, flash %u KB\n", (unsigned)i.run_off,
         (unsigned)i.run_len, i.layout == C6DFU_LAYOUT_OURS ? "our" : "foreign", (unsigned)(i.flash_size / 1024));
    if (info) *info = i;
    return C6DFU_R_OK;
  }
  CLOG("c6dfu: no flasher on SDIO after %d tries\n", tries);
  return C6DFU_R_NO_FLASHER;
}

void c6dfu_close() { host_close(); }

void c6dfu_lend_buffers(uint8_t* tx, size_t tx_cap, uint8_t* rx, size_t rx_cap) {
  const bool ok = tx && rx && tx_cap >= kWire && rx_cap >= kStreamCap;
  g_lent_tx = ok ? tx : nullptr;
  g_lent_rx = ok ? rx : nullptr;
  g_stream_len = 0;
  // Never keep pointing at a buffer that was handed back.
  if (g_tx != g_own_tx) g_tx = nullptr;
  if (g_stream != g_own_stream) g_stream = nullptr;
}

int c6dfu_hello(const C6Pins& pins, int timeout_ms, uint8_t* features, uint8_t sha[32], C6Log log) {
  if (!session_buffers()) return C6DFU_R_NO_MEM;
  const int64_t end = esp_timer_get_time() + timeout_ms * 1000LL;
  while (esp_timer_get_time() < end) {
    g_stream_len = 0;
    if (!host_open_once(pins)) {
      vTaskDelay(pdMS_TO_TICKS(200));
      continue;
    }
    while (esp_timer_get_time() < end && read_link(100)) {
      if (g_last[0] != LK_OP_HELLO || g_last_len < LK_HELLO_FEATURES_AT) continue;
      if (features) *features = g_last_len > LK_HELLO_FEATURES_AT ? g_last[LK_HELLO_FEATURES_AT] : 0;
      if (sha) memcpy(sha, g_last + LK_HELLO_SHA_AT, 32);
      return C6DFU_R_OK;  // the host stays open: c6dfu_ask_frontend sends on it
    }
    host_close();
    vTaskDelay(pdMS_TO_TICKS(200));
  }
  CLOG("c6dfu: no HELLO from the C6\n");
  return C6DFU_R_NO_FLASHER;
}

int c6dfu_ask_frontend(const C6Pins& pins, int timeout_ms, C6Log log) {
  uint8_t features = 0;
  const int rc = c6dfu_hello(pins, timeout_ms, &features, nullptr, log);
  if (rc) return rc;
  if (features & LK_FE_FLASHER) {
    CLOG("c6dfu: the C6 is in the flasher already\n");
    host_close();
    return C6DFU_R_OK;
  }
  if (!(features & LK_FE_DFU)) {
    CLOG("c6dfu: this front end doesn't take LK_OP_DFU (features 0x%02x)\n", features);
    host_close();
    return C6DFU_R_NO_FLASHER;
  }
  const uint8_t op = LK_OP_DFU;
  const bool sent = send_link_payload(&op, 1);
  CLOG("c6dfu: %s\n", sent ? "asked the front end for the flasher" : "couldn't send LK_OP_DFU");
  vTaskDelay(pdMS_TO_TICKS(300));  // its otadata erase and restart
  host_close();
  return sent ? C6DFU_R_OK : C6DFU_R_NO_REPLY;
}

int c6dfu_enter(const C6Pins& pins, C6DfuInfo* info, C6Log log) {
  if (c6dfu_ask_frontend(pins, 3000, log) == C6DFU_R_OK && c6dfu_open(pins, 10000, info, log) == C6DFU_R_OK)
    return C6DFU_R_OK;
  CLOG("c6dfu: holding the SDIO D2 strap across a reset\n");
  c6dfu_strap_reset(pins);
  return c6dfu_open(pins, 10000, info, log);
}

int c6dfu_erase(uint32_t off, uint32_t len, C6Log log) {
  c6dfu_req r = {};
  r.cmd = C6DFU_ERASE;
  r.off = off;
  r.len = (len + C6DFU_SECTOR - 1) / C6DFU_SECTOR * C6DFU_SECTOR;
  return request(r, kEraseTimeoutMs, nullptr, nullptr, nullptr, log);
}

int c6dfu_md5(uint32_t off, uint32_t len, uint8_t out[16], C6Log log) { return md5_at(off, len, out, log); }

int c6dfu_write(uint32_t off, const uint8_t* data, uint32_t len, C6Log log) {
  c6dfu_req r = {};
  r.cmd = C6DFU_WRITE;
  r.off = off;
  r.len = len;
  r.data = data;
  return request(r, kReplyTimeoutMs, nullptr, nullptr, nullptr, log);
}

int c6dfu_write_image(uint32_t off, const uint8_t* data, uint32_t size, const uint8_t md5[16], bool* skipped,
                      C6Log log) {
  if (skipped) *skipped = false;
  uint8_t have[16];
  int rc = md5_at(off, size, have, log);
  if (rc == C6DFU_R_OK && memcmp(have, md5, 16) == 0) {
    CLOG("c6dfu: 0x%x: already in place (%u B)\n", (unsigned)off, (unsigned)size);
    if (skipped) *skipped = true;
    return C6DFU_R_OK;
  }
  const int64_t t0 = esp_timer_get_time();
  rc = c6dfu_erase(off, size, log);
  if (rc != C6DFU_R_OK) return rc;
  c6dfu_req r = {};
  r.cmd = C6DFU_WRITE;
  for (uint32_t at = 0; at < size; at += C6DFU_WRITE_MAX) {
    r.off = off + at;
    r.len = size - at < C6DFU_WRITE_MAX ? size - at : C6DFU_WRITE_MAX;
    r.data = data + at;
    rc = request(r, kReplyTimeoutMs, nullptr, nullptr, nullptr, log);
    if (rc != C6DFU_R_OK) return rc;
  }
  rc = md5_at(off, size, have, log);
  if (rc != C6DFU_R_OK) return rc;
  if (memcmp(have, md5, 16) != 0) {
    CLOG("c6dfu: 0x%x: MD5 differs after the write\n", (unsigned)off);
    return C6DFU_R_VERIFY;
  }
  CLOG("c6dfu: 0x%x: wrote %u B in %u ms\n", (unsigned)off, (unsigned)size,
       (unsigned)((esp_timer_get_time() - t0) / 1000));
  return C6DFU_R_OK;
}

int c6dfu_boot(uint8_t mode, C6Log log) {
  c6dfu_req r = {};
  r.cmd = C6DFU_BOOT;
  r.mode = mode;
  const int rc = request(r, kReplyTimeoutMs, nullptr, nullptr, nullptr, log);
  host_close();
  return rc;
}

uint8_t* c6_bundle_inflate(const C6Bundle& b, uint32_t offset, uint32_t* size, const uint8_t** md5) {
  uint32_t zsize = 0;
  const uint8_t* z = nullptr;
  if (!c6_bundle_image(b, offset, size, &z, &zsize) || !c6_bundle_md5(b, offset, md5)) return nullptr;
  uint8_t* img = static_cast<uint8_t*>(heap_caps_malloc(*size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!img) img = static_cast<uint8_t*>(malloc(*size));
  if (!img) return nullptr;
  // miniz's inflater with its ~11 KB state on the heap (tinfl_decompress_mem_to_mem keeps it
  // on the stack: more than a loop task has).
  // In PSRAM: not a ~11 KB internal alloc/free per image in the middle of boot.
  tinfl_decompressor* inf =
      static_cast<tinfl_decompressor*>(heap_caps_malloc(sizeof(tinfl_decompressor), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  if (!inf) inf = static_cast<tinfl_decompressor*>(malloc(sizeof(tinfl_decompressor)));
  size_t got = 0;
  if (inf) {
    tinfl_init(inf);
    size_t in_n = zsize, out_n = *size;
    const tinfl_status st = tinfl_decompress(inf, z, &in_n, img, img, &out_n,
                                             TINFL_FLAG_PARSE_ZLIB_HEADER | TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF);
    got = st == TINFL_STATUS_DONE ? out_n : 0;
    free(inf);
  }
  if (got != *size) {
    free(img);
    return nullptr;
  }
  return img;
}

int c6dfu_install(const C6Bundle& bundle, C6Log log) {
  C6DfuInfo info = {};
  // Our caller opened the session; ask again what it runs on (cheap, and keeps this
  // function honest about the layout it needs).
  c6dfu_req r = {};
  r.cmd = C6DFU_INFO;
  const uint8_t* d;
  size_t dl = 0;
  int rc = request(r, kReplyTimeoutMs, &d, &dl, nullptr, log);
  if (rc != C6DFU_R_OK || dl < C6DFU_INFO_LEN) return rc != C6DFU_R_OK ? rc : C6DFU_R_NO_REPLY;
  info = {c6dfu_get32(d), c6dfu_get32(d + 4), c6dfu_get32(d + 8), d[12]};
  if (info.layout != C6DFU_LAYOUT_OURS) {
    CLOG("c6dfu: the flasher runs on a foreign layout: that's the migration's job\n");
    return C6DFU_R_LAYOUT;
  }
  const uint32_t count = c6_bundle_count(bundle);
  const int64_t t0 = esp_timer_get_time();
  for (uint32_t i = 0; i < count; i++) {
    const uint32_t off = c6_bundle_offset(bundle, i);
    // The bootloader, the table and otadata are the migration's and the bodge path's: the
    // flasher boots the front end with C6DFU_BOOT_OTA0, which writes otadata itself.
    if (off < info.run_off) continue;
    uint32_t size = 0;
    const uint8_t* md5 = nullptr;
    uint8_t* img = c6_bundle_inflate(bundle, off, &size, &md5);
    if (!img) return C6DFU_R_BUNDLE;
    if (off < info.run_off + info.run_len && off + size > info.run_off) {
      // The flasher's own slot: it can't rewrite itself. Only the migration (from a
      // foreign slot) or the bodge path writes it; say so when it is out of date.
      uint8_t have[16];
      if (md5_at(off, size, have, log) == C6DFU_R_OK && memcmp(have, md5, 16) != 0)
        CLOG("c6dfu: the flasher in 0x%x is not the one this bundle carries (kept)\n", (unsigned)off);
      free(img);
      continue;
    }
    rc = c6dfu_write_image(off, img, size, md5, nullptr, log);
    free(img);
    if (rc != C6DFU_R_OK) return rc;
  }
  CLOG("c6dfu: images in place after %u ms: booting the front end\n",
       (unsigned)((esp_timer_get_time() - t0) / 1000));
  return c6dfu_boot(C6DFU_BOOT_OTA0, log);
}
