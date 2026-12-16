// The C6 flasher app (docs/design/c6-sdio-dfu.md §3): the SDIO downloader we own, because
// the C6 ROM's is reachable only through the GPIO9 strap. It lives in the factory slot
// ("flasher") of the P4 board's C6 table, and the bootloader runs it when:
//
// - the front end asked for it (LK_OP_DFU from the P4, or the SDIO D2 strap at reset):
//   it erased otadata;
// - ota_0 holds no valid front end (a torn write, an erased slot).
//
// During the one-time migration it also runs from an ESP-Hosted OTA slot (layout
// "foreign"), installed by the factory firmware's own OTA.
//
// It speaks the link's framing over the same SDIO slave setup as the front end
// (frontend_link.cpp): a HELLO with LK_FE_FLASHER, then LK_OP_FLASH requests
// (c6dfu_proto.h). It never writes over its own image, and never leaves the C6 anywhere
// the P4 can't reach: with no P4 talking to it for kIdleMs it boots the front end (or,
// installed over ESP-Hosted, hands the board back to it).
#include <Arduino.h>
#include <driver/sdio_slave.h>
#include <esp_app_desc.h>
#include <esp_flash.h>
#include <esp_heap_caps.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <esp_rom_md5.h>
#include <esp_timer.h>
#include <stdio.h>
#include <string.h>

#include "firmware/c6dfu/c6dfu_proto.h"
#include "firmware/p4/link/link_codec.h"

namespace {

// As frontend_link.cpp: the P4's ESSL is set up for 512-byte receive buffers.
constexpr size_t kRxBuf = 512;
constexpr int kRxBufs = 24;
constexpr int kTxBufs = 2;
constexpr size_t kFrameMax = LK_HEADER + LK_MTU;
constexpr int64_t kHelloUs = 100 * 1000;
// No request from the P4 this long after boot: it isn't coming (an old P4 image, a P4
// that is busy elsewhere). Leave for an app that works rather than sit dark.
constexpr int64_t kIdleUs = 60LL * 1000 * 1000;
// Spoken to, then quiet this long: say HELLO again (once a second), so a P4 that lost its
// session (a rebooted P4, a C6 MIGRATE run again to resume) finds this flasher without a
// reset. The P4 skips HELLOs while it waits for a reply.
constexpr int64_t kQuietHelloUs = 2LL * 1000 * 1000;

uint8_t *g_rx_bufs[kRxBufs];
uint8_t *g_tx_bufs[kTxBufs];
bool g_tx_busy[kTxBufs];
uint8_t g_frame[kFrameMax];
size_t g_frame_len = 0;
uint16_t g_tx_seq = 0;
uint8_t g_out[64];
uint8_t g_buf[C6DFU_SECTOR];

const esp_partition_t *g_running = nullptr;
uint8_t g_layout = C6DFU_LAYOUT_FOREIGN;
uint32_t g_flash_size = 0;
bool g_spoken_to = false;  // a request came: from now on only the P4 decides
int64_t g_last_req_us = 0;

void reclaim() {
  void *arg;
  while (sdio_slave_send_get_finished(&arg, 0) == ESP_OK) g_tx_busy[(intptr_t)arg] = false;
}

bool send_frame(const uint8_t *p, size_t n) {
  reclaim();
  int slot = -1;
  for (int i = 0; i < kTxBufs; i++) {
    if (!g_tx_busy[i]) {
      slot = i;
      break;
    }
  }
  if (slot < 0) return false;  // the P4 isn't reading
  lk_header h = {LK_VERSION, LK_LINK, 0, 0, 0, g_tx_seq++, (uint16_t)n};
  lk_header_pack(&h, p, g_tx_bufs[slot]);
  memcpy(g_tx_bufs[slot] + LK_HEADER, p, n);
  g_tx_busy[slot] = true;
  if (sdio_slave_send_queue(g_tx_bufs[slot], LK_HEADER + n, (void *)(intptr_t)slot, 0) != ESP_OK) {
    g_tx_busy[slot] = false;
    return false;
  }
  return true;
}

// Until every send has been read by the P4, for up to `ms` (a reply before a restart).
void drain(int ms) {
  const int64_t end = esp_timer_get_time() + ms * 1000LL;
  while (esp_timer_get_time() < end) {
    reclaim();
    bool busy = false;
    for (int i = 0; i < kTxBufs; i++) busy |= g_tx_busy[i];
    if (!busy) return;
    delay(5);
  }
}

void send_hello() {
  uint8_t p[LK_HELLO_FEATURES_AT + 1] = {LK_OP_HELLO, LK_VERSION, 0, (uint8_t)(LK_MTU & 0xff), (uint8_t)(LK_MTU >> 8)};
  memcpy(p + LK_HELLO_SHA_AT, esp_app_get_description()->app_elf_sha256, 32);
  p[LK_HELLO_FEATURES_AT] = LK_FE_FLASHER;
  send_frame(p, sizeof p);
}

void reply(const c6dfu_req &r, uint8_t status, const uint8_t *data = nullptr, size_t n = 0) {
  const size_t len = c6dfu_reply_encode(r.cmd, r.tag, status, data, n, g_out, sizeof g_out);
  // The P4 waits for each reply: retry while its receive side catches up.
  for (int i = 0; i < 200 && !send_frame(g_out, len); i++) delay(5);
}

// The app partition to go back to when installed over someone else's firmware: another app
// slot holding a valid image, OTA slots first (ESP-Hosted runs from one), then factory.
const esp_partition_t *previous_app() {
  const esp_partition_t *pick = nullptr;
  esp_partition_iterator_t it = esp_partition_find(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, nullptr);
  for (; it != nullptr; it = esp_partition_next(it)) {
    const esp_partition_t *p = esp_partition_get(it);
    if (p->address == g_running->address || p->subtype == ESP_PARTITION_SUBTYPE_APP_TEST) continue;
    esp_app_desc_t d;
    if (esp_ota_get_partition_description(p, &d) != ESP_OK) continue;
    if (!pick || (pick->subtype == ESP_PARTITION_SUBTYPE_APP_FACTORY && p->subtype != ESP_PARTITION_SUBTYPE_APP_FACTORY))
      pick = p;
  }
  esp_partition_iterator_release(it);
  return pick;
}

// Make `mode` the next boot. C6DFU_OK, or why not (nothing changed then).
uint8_t select_boot(uint8_t mode) {
  switch (mode) {
    case C6DFU_BOOT_OTA0: {
      if (g_layout != C6DFU_LAYOUT_OURS) return C6DFU_NO_TARGET;
      const esp_partition_t *p =
          esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_APP_OTA_0, nullptr);
      // esp_ota_set_boot_partition checks the image first.
      return p && esp_ota_set_boot_partition(p) == ESP_OK ? C6DFU_OK : C6DFU_NO_TARGET;
    }
    case C6DFU_BOOT_FLASHER: {
      if (g_layout != C6DFU_LAYOUT_OURS) return C6DFU_NO_TARGET;
      const esp_partition_t *od =
          esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_OTA, nullptr);
      return od && esp_partition_erase_range(od, 0, od->size) == ESP_OK ? C6DFU_OK : C6DFU_FLASH_ERR;
    }
    case C6DFU_BOOT_BACK: {
      const esp_partition_t *p = g_layout == C6DFU_LAYOUT_FOREIGN ? previous_app() : nullptr;
      return p && esp_ota_set_boot_partition(p) == ESP_OK ? C6DFU_OK : C6DFU_NO_TARGET;
    }
    case C6DFU_BOOT_RESTART: return C6DFU_OK;
    default: return C6DFU_BAD_ARGS;
  }
}

// esp_flash_write/erase on the default chip abort below the end of the partition table
// (CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS): the migration writes our table at 0x8000, and the
// P4 decides what goes where (c6dfu_check_range still keeps the flasher's own image). Run
// `op` with the guard off for ranges that start below 0x9000.
template <typename F>
esp_err_t unguarded(uint32_t off, F op) {
  if (off >= 0x9000) return op();
  static esp_flash_os_functions_t open_funcs;
  const esp_flash_os_functions_t *saved = esp_flash_default_chip->os_func;
  open_funcs = *saved;
  open_funcs.region_protected = nullptr;
  esp_flash_default_chip->os_func = &open_funcs;
  const esp_err_t e = op();
  esp_flash_default_chip->os_func = saved;
  return e;
}

void handle(const c6dfu_req &r) {
  if (!g_spoken_to) {
    // The P4 reaches this image over SDIO: only now is it safe to keep. Installed through
    // ESP-Hosted's OTA, a bootloader with rollback brings ESP-Hosted back if this image
    // crashes or never hears from the P4 before a reset (verifyRollbackLater below).
    esp_ota_mark_app_valid_cancel_rollback();
    g_spoken_to = true;
  }
  switch (r.cmd) {
    case C6DFU_INFO: {
      uint8_t d[C6DFU_INFO_LEN];
      c6dfu_put32(d, g_running->address);
      c6dfu_put32(d + 4, g_running->size);
      c6dfu_put32(d + 8, g_flash_size);
      d[12] = g_layout;
      reply(r, C6DFU_OK, d, sizeof d);
      return;
    }
    case C6DFU_ERASE:
    case C6DFU_WRITE:
    case C6DFU_MD5: {
      uint8_t st = c6dfu_check_range(r.cmd, r.off, r.len, g_flash_size, g_running->address, g_running->size);
      // Never the second-stage bootloader (below the table): the factory one stays (§5.1).
      if (st == C6DFU_OK && r.cmd != C6DFU_MD5 && r.off < 0x8000) st = C6DFU_BAD_ARGS;
      if (st != C6DFU_OK) return reply(r, st);
      if (r.cmd == C6DFU_ERASE) {
        st = unguarded(r.off, [&] { return esp_flash_erase_region(nullptr, r.off, r.len); }) == ESP_OK ? C6DFU_OK
                                                                                                 : C6DFU_FLASH_ERR;
        return reply(r, st);
      }
      if (r.cmd == C6DFU_WRITE) {
        st = unguarded(r.off, [&] { return esp_flash_write(nullptr, r.data, r.off, r.len); }) == ESP_OK ? C6DFU_OK
                                                                                                   : C6DFU_FLASH_ERR;
        return reply(r, st);
      }
      md5_context_t ctx;
      esp_rom_md5_init(&ctx);
      for (uint32_t at = 0; at < r.len;) {
        const uint32_t n = r.len - at < sizeof g_buf ? r.len - at : sizeof g_buf;
        if (esp_flash_read(nullptr, g_buf, r.off + at, n) != ESP_OK) return reply(r, C6DFU_FLASH_ERR);
        esp_rom_md5_update(&ctx, g_buf, n);
        at += n;
      }
      uint8_t digest[ESP_ROM_MD5_DIGEST_LEN];
      esp_rom_md5_final(digest, &ctx);
      return reply(r, C6DFU_OK, digest, sizeof digest);
    }
    case C6DFU_BOOT: {
      const uint8_t st = select_boot(r.mode);
      reply(r, st);
      if (st != C6DFU_OK) return;
      drain(500);
      printf("[flasher] restarting (boot mode %u)\n", r.mode);
      delay(20);
      esp_restart();
    }
    default: reply(r, C6DFU_UNKNOWN); return;
  }
}

void on_frame(const lk_header &h, const uint8_t *p) {
  c6dfu_req r;
  if (h.type != LK_LINK || h.len == 0) return;
  if (p[0] == LK_OP_FLASH && c6dfu_req_decode(p, h.len, &r)) {
    handle(r);
    g_last_req_us = esp_timer_get_time();  // after it: an erase holds the loop for seconds
  }
  // Anything else (the P4 player's HELLO and heartbeats): not for us.
}

void pump(TickType_t wait) {
  sdio_slave_buf_handle_t hd;
  for (;;) {
    const esp_err_t e = sdio_slave_recv_packet(&hd, wait);
    if (e != ESP_OK && e != ESP_ERR_NOT_FINISHED) return;
    wait = 0;
    size_t n = 0;
    uint8_t *b = sdio_slave_recv_get_buf(hd, &n);
    if (g_frame_len + n <= sizeof g_frame) memcpy(g_frame + g_frame_len, b, n);
    g_frame_len += n;
    sdio_slave_recv_load_buf(hd);
    if (e == ESP_ERR_NOT_FINISHED) continue;
    lk_header h;
    const uint8_t *pl;
    if (g_frame_len <= sizeof g_frame && lk_parse(g_frame, g_frame_len, &h, &pl)) on_frame(h, pl);
    g_frame_len = 0;
  }
}

bool sdio_up() {
  sdio_slave_config_t cfg = {};
  cfg.sending_mode = SDIO_SLAVE_SEND_PACKET;
  cfg.send_queue_size = kTxBufs;
  cfg.recv_buffer_size = kRxBuf;
  cfg.flags = SDIO_SLAVE_FLAG_INTERNAL_PULLUP;
  if (sdio_slave_initialize(&cfg) != ESP_OK) return false;
  for (int i = 0; i < kRxBufs; i++) {
    g_rx_bufs[i] = static_cast<uint8_t *>(heap_caps_malloc(kRxBuf, MALLOC_CAP_DMA));
    if (!g_rx_bufs[i]) return false;
    sdio_slave_recv_load_buf(sdio_slave_recv_register_buf(g_rx_bufs[i]));
  }
  for (int i = 0; i < kTxBufs; i++) {
    g_tx_bufs[i] = static_cast<uint8_t *>(heap_caps_malloc(kFrameMax, MALLOC_CAP_DMA));
    if (!g_tx_bufs[i]) return false;
  }
  return sdio_slave_start() == ESP_OK;
}

}  // namespace

// Arduino's init would mark this image valid before anything has reached it. It is marked
// valid on the P4's first request instead (handle()): until then, a bootloader with rollback
// (ESP-Hosted's, if it has it) still rolls a crashing or unreachable flasher back.
extern "C" bool verifyRollbackLater() { return true; }

void setup() {
  g_running = esp_ota_get_running_partition();
  g_layout = g_running && g_running->subtype == ESP_PARTITION_SUBTYPE_APP_FACTORY &&
                     strcmp(g_running->label, C6DFU_FLASHER_LABEL) == 0
                 ? C6DFU_LAYOUT_OURS
                 : C6DFU_LAYOUT_FOREIGN;
  esp_flash_get_size(nullptr, &g_flash_size);
  printf("[flasher] running from %s at 0x%x (%s layout), flash %u KB\n", g_running ? g_running->label : "?",
         g_running ? (unsigned)g_running->address : 0, g_layout == C6DFU_LAYOUT_OURS ? "our" : "foreign",
         (unsigned)(g_flash_size / 1024));
  if (!g_running || !sdio_up()) {
    printf("[flasher] SDIO slave failed to start\n");
    // Without SDIO nothing can reach this app: give the board back to what can run.
    if (select_boot(g_layout == C6DFU_LAYOUT_OURS ? C6DFU_BOOT_OTA0 : C6DFU_BOOT_BACK) == C6DFU_OK) esp_restart();
  }
}

void loop() {
  static int64_t next_hello = 0;
  const int64_t now = esp_timer_get_time();
  if (now >= next_hello && (!g_spoken_to || now - g_last_req_us > kQuietHelloUs)) {
    send_hello();
    next_hello = now + (g_spoken_to ? 10 * kHelloUs : kHelloUs);
  }
  if (!g_spoken_to && now > kIdleUs) {
    const uint8_t mode = g_layout == C6DFU_LAYOUT_OURS ? C6DFU_BOOT_OTA0 : C6DFU_BOOT_BACK;
    if (select_boot(mode) == C6DFU_OK) {
      printf("[flasher] no P4 for %lld s: leaving (boot mode %u)\n", (long long)(kIdleUs / 1000000), mode);
      delay(20);
      esp_restart();
    }
    g_spoken_to = true;  // nothing to go to: stay here for good (the P4 will come)
  }
  pump(pdMS_TO_TICKS(10));
}
