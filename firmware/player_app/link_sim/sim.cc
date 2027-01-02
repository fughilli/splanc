// The host link simulation's bus, clock and scheduler (link_sim.h), and stand-ins for the
// rest of each chip: the P4 player behind link_transport.cpp, and the C6's network
// behind frontend_link.cpp (whose netstack_* calls the build renames to c6_netstack_*,
// since link_transport.cpp defines the P4's own netstack_* in the same binary).
#include "link_sim.h"

#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <deque>
#include <functional>
#include <map>
#include <set>
#include <sstream>
#include <string>

#include "fake_idf.h"
#include "firmware/p4/c6flash/c6_bundle_frontend_res.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/player_app/carried_bundle.h"
#include "firmware/p4/c6flash/c6dfu_client.h"
#include "nvs.h"
#include "frontend_link.h"
#include "incident.h"
#include "netstack_transport.h"
#include "player_ffi.h"

bool g_no_dma_heap = false;  // fake_idf.h

namespace {

int64_t g_now = 1000 * 1000;  // starts past 0: the link code treats a 0 stamp as "never"

// -- the bus ----------------------------------------------------------------------------

// C6 -> P4: the packets the C6 queued (sdio_slave_send_queue), read by the P4 as one byte
// stream (essl_get_packet). A packet's send slot comes back to the C6 (send_get_finished)
// once the P4 has read all of it.
struct ToP4 {
  std::vector<uint8_t> bytes;
  size_t read = 0;
  void *arg;
  bool slot;  // false: injected (inject_to_p4), no C6 slot behind it
};
std::deque<ToP4> g_to_p4;
std::deque<void *> g_finished;
int g_send_queue_size = 0;  // the C6's sdio_slave_config_t.send_queue_size
bool g_c6_started = false;

// The counters behind the bus, as the hardware keeps them. The slave's are cumulative from
// its sdio_slave_start (bytes it queued; receive buffers it loaded); the host's ESSL ones
// (bytes read; buffers sent) start at 0 with each essl_sdio_init_dev, and the host works
// out what is pending from the difference. A host that reopens against a slave that kept
// running believes the bytes an earlier handle already read are still pending (it reads
// zeros for them: rx noise) and that the buffers it already filled are free again (what it
// sends into them is lost). The slave's restart (a C6 reset) puts both back at 0.
uint32_t g_slave_gen = 1;     // bumped by each C6 restart: the card must be opened again
uint32_t g_handle_gen = 0;    // the slave generation the host's handle was opened against
uint64_t g_slave_cum = 0;     // bytes the slave queued since its start
uint64_t g_host_got = 0;      // bytes the host's handle has read
uint64_t g_slave_tokens = 0;  // receive buffers the slave loaded since its start
uint64_t g_host_sent = 0;     // buffers the host's handle has sent into
uint32_t g_lost_to_c6 = 0;    // P4 -> C6 packets sent into buffers that weren't there
int64_t g_c6_off_until = 0;   // a restarting C6: off the bus, its loop not running
int64_t g_c6_stall_until = 0;  // a C6 whose loop is blocked: the bus still answers
int g_c6_resets = 0;          // c6_reset_normal calls (the P4 resetting its C6)

// P4 -> C6: whole packets (essl_send_packet), handed to the C6 in receive-buffer-sized
// pieces (sdio_slave_recv_packet: ESP_ERR_NOT_FINISHED until a packet's last piece). The
// C6's loaded receive buffers bound what can be queued.
std::deque<std::vector<uint8_t>> g_to_c6;
size_t g_to_c6_read = 0;  // into g_to_c6.front()
size_t g_rx_buf_size = 0;
std::vector<uint8_t *> g_rx_bufs;  // registered by the C6
size_t g_rx_next = 0;
size_t g_rx_piece_len = 0;
int g_rx_bufs_total = 0;

int bufs_for(size_t n) { return g_rx_buf_size ? (int)((n + g_rx_buf_size - 1) / g_rx_buf_size) : 1; }
int to_c6_bufs_queued() {
  int b = 0;
  for (size_t i = 0; i < g_to_c6.size(); i++) {
    const size_t left = g_to_c6[i].size() - (i == 0 ? g_to_c6_read : 0);
    b += bufs_for(left);
  }
  return b;
}

size_t to_p4_unread() {
  size_t n = 0;
  for (const ToP4 &p : g_to_p4) n += p.bytes.size() - p.read;
  return n;
}

int c6_slots_queued() {
  int n = 0;
  for (const ToP4 &p : g_to_p4) n += p.slot ? 1 : 0;
  return n;
}

// -- scheduling -------------------------------------------------------------------------

bool g_p4_up = false;  // netstack_setup has returned
bool g_in_c6 = false, g_in_p4 = false;
int64_t g_p4_stall_until = 0;

// The C6 board behind the bus (set_c6_board) and what the P4 did to it (c6_updates).
linksim::C6Board g_board;
linksim::C6Updates g_updates;
// The C6 has another front end than kSha's (set_c6_runs_other_image).
bool g_c6_other = false;
bool g_c6_torn = false;     // its front end is torn (a cut write): nothing answers on SDIO
bool g_in_flasher = false;  // its flasher runs instead of a front end (c6dfu_open answers)
bool g_spoken_to = false;   // ...and a P4 has talked to it since it started
int64_t g_flasher_since = 0, g_flasher_hello = 0;
bool g_boot_flasher = false;  // otadata is blank: the C6 starts its flasher
bool g_new_wont_run = false;  // the carried front end starts, and never says HELLO
linksim::Cut g_cut = linksim::Cut::kNone;
bool g_p4_is_other = false;  // the P4 carries the other image: the release a rollback brought back
bool g_trial = false, g_target_knows = true, g_have_previous = false;
bool g_cut_next_rom_write = false;
bool g_ota_busy = false;
int g_rom_misses = 0;
bool g_usb_only = false;    // ...and "fe_usb"
bool g_update_due = false;  // what the Welcome says ("fe_update")
bool g_rule_due = false;
std::map<std::string, uint32_t> g_nvs;

void c6_starts(int off_ms);

void run_c6_once() {
  if (!g_c6_started && g_c6_off_until != 0 && g_now >= g_c6_off_until) {
    g_c6_off_until = 0;
    g_c6_started = true;  // its SDIO slave up again, counters from 0
  }
  if (g_in_flasher && g_c6_started && !g_in_c6) {
    // flasher_main.cpp: HELLO until spoken to; after 60 s alone, the front end if it is whole.
    if (!g_spoken_to && g_now - g_flasher_hello >= 100 * 1000 && g_to_p4.size() < 4) {
      g_flasher_hello = g_now;
      uint8_t p[LK_HELLO_FEATURES_AT + 1] = {LK_OP_HELLO, LK_VERSION};
      p[LK_HELLO_FEATURES_AT] = LK_FE_FLASHER;
      lk_header h = {};
      h.ver = LK_VERSION;
      h.type = LK_LINK;
      h.len = sizeof p;
      linksim::inject_to_p4(h, p);
    }
    if (!g_spoken_to && !g_c6_torn && g_now - g_flasher_since > 60 * 1000 * 1000) {
      g_boot_flasher = false;
      c6_starts(300);
    }
    return;
  }
  if (g_in_c6 || g_c6_torn || g_c6_off_until != 0 || g_now < g_c6_stall_until) return;
  if (g_new_wont_run && !g_c6_other) return;
  g_in_c6 = true;
  frontend_link_poll();
  g_in_c6 = false;
  if (g_c6_off_until == -1) c6_starts(300);
}

extern "C" bool lm_dump_send(const uint8_t *data, size_t len);
bool g_p4_stall_chatty = false;
int64_t g_p4_chat_us = 0;

void run_p4_once() {
  // A busy loop task with the P4's other tasks still sending (render stats, the tracker's
  // telemetry): the front end keeps hearing it, so it counts the P4 as up.
  if (g_p4_up && g_p4_stall_chatty && g_now < g_p4_stall_until && g_now - g_p4_chat_us >= 50 * 1000) {
    g_p4_chat_us = g_now;
    const uint8_t line[] = {'.'};
    lm_dump_send(line, sizeof line);
  }
  if (g_in_p4 || !g_p4_up || g_now < g_p4_stall_until) return;
  g_in_p4 = true;
  netstack_loop();
  g_in_p4 = false;
}

// -- the stand-in player ----------------------------------------------------------------

std::vector<linksim::Delivered> g_delivered;
std::vector<std::vector<uint8_t>> g_osc;
std::vector<linksim::Incident> g_incidents;
uint8_t g_reply[16];

const uint8_t kSha[32] = {0x5a, 0x5a, 0x5a, 0x5a, 1, 2, 3, 4};
const uint8_t kOtherSha[32] = {0xa5, 0xa5, 0xa5, 0xa5, 4, 3, 2, 1};

}  // namespace

// -- fake_idf.h -------------------------------------------------------------------------

int64_t esp_timer_get_time(void) { return g_now; }

void vTaskDelay(TickType_t ticks) {
  for (TickType_t i = 0; i < (ticks ? ticks : 1); i++) {
    g_now += 1000;
    run_c6_once();
  }
}

const esp_app_desc_t *esp_app_get_description(void) {
  static esp_app_desc_t d;
  memcpy(d.app_elf_sha256, g_c6_other ? kOtherSha : kSha, 32);
  return &d;
}

esp_err_t sdio_slave_initialize(sdio_slave_config_t *cfg) {
  g_send_queue_size = cfg->send_queue_size;
  g_rx_buf_size = cfg->recv_buffer_size;
  return ESP_OK;
}

esp_err_t sdio_slave_start(void) {
  g_c6_started = true;
  return ESP_OK;
}

sdio_slave_buf_handle_t sdio_slave_recv_register_buf(uint8_t *start) {
  g_rx_bufs.push_back(start);
  g_rx_bufs_total++;
  g_slave_tokens++;
  return start;
}

esp_err_t sdio_slave_recv_load_buf(sdio_slave_buf_handle_t) { return ESP_OK; }

esp_err_t sdio_slave_recv_packet(sdio_slave_buf_handle_t *h, TickType_t wait) {
  // Waiting is the C6 blocked on the bus (a forward's REPLY): the P4 runs meanwhile.
  for (TickType_t t = 0; g_to_c6.empty() && t < wait; t++) {
    g_now += 1000;
    run_p4_once();
  }
  if (g_to_c6.empty() || g_rx_bufs.empty()) return ESP_ERR_TIMEOUT;
  std::vector<uint8_t> &p = g_to_c6.front();
  const size_t n = std::min(g_rx_buf_size, p.size() - g_to_c6_read);
  uint8_t *buf = g_rx_bufs[g_rx_next];
  g_rx_next = (g_rx_next + 1) % g_rx_bufs.size();
  memcpy(buf, p.data() + g_to_c6_read, n);
  g_slave_tokens++;  // the buffer is reloaded (sdio_slave_recv_load_buf) once read
  g_rx_piece_len = n;
  g_to_c6_read += n;
  *h = buf;
  if (g_to_c6_read < p.size()) return ESP_ERR_NOT_FINISHED;
  g_to_c6.pop_front();
  g_to_c6_read = 0;
  return ESP_OK;
}

uint8_t *sdio_slave_recv_get_buf(sdio_slave_buf_handle_t h, size_t *len) {
  *len = g_rx_piece_len;
  return static_cast<uint8_t *>(h);
}

esp_err_t sdio_slave_send_queue(uint8_t *addr, size_t len, void *arg, TickType_t) {
  if (!g_c6_started || c6_slots_queued() >= g_send_queue_size) return ESP_ERR_TIMEOUT;
  g_to_p4.push_back(ToP4{std::vector<uint8_t>(addr, addr + len), 0, arg, true});
  g_slave_cum += len;
  return ESP_OK;
}

esp_err_t sdio_slave_send_get_finished(void **arg, TickType_t) {
  if (g_finished.empty()) return ESP_ERR_TIMEOUT;
  *arg = g_finished.front();
  g_finished.pop_front();
  return ESP_OK;
}

esp_err_t sdmmc_host_init(void) { return ESP_OK; }
esp_err_t sdmmc_host_init_slot(int, const sdmmc_slot_config_t *) { return ESP_OK; }
esp_err_t sdmmc_host_deinit(void) { return ESP_OK; }
// Like IDF: the card keeps a copy of the host config and, with ALLOC_ALIGNED_BUF, gets a
// freshly allocated aligned DMA buffer before anything is asked of the card; the caller frees it.
std::set<void *> g_card_bufs;
esp_err_t sdmmc_card_init(const sdmmc_host_t *host, sdmmc_card_t *card) {
  card->host = *host;
  if (host->flags & SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF) {
    card->host.dma_aligned_buffer = malloc(512);
    g_card_bufs.insert(card->host.dma_aligned_buffer);
  }
  return g_c6_started ? ESP_OK : ESP_FAIL;
}
void heap_caps_free(void *p) {
  g_card_bufs.erase(p);
  free(p);
}
// Function 1 reads ready once the C6 "runs" (its slave started).
esp_err_t sdmmc_io_read_byte(sdmmc_card_t *, uint32_t, uint32_t reg, uint8_t *out) {
  *out = reg == SD_IO_CCCR_FN_READY && g_c6_started ? 0x02 : 0x00;
  return g_c6_started ? ESP_OK : ESP_FAIL;
}
esp_err_t sdmmc_io_write_byte(sdmmc_card_t *, uint32_t, uint32_t, uint8_t in, uint8_t *out) {
  if (out) *out = in;
  return g_c6_started ? ESP_OK : ESP_FAIL;
}

struct essl_dev_t {
  int unused;
};
static essl_dev_t g_essl_dev;
esp_err_t essl_sdio_init_dev(essl_handle_t *out, const essl_sdio_config_t *) {
  *out = &g_essl_dev;
  g_handle_gen = g_slave_gen;
  g_host_got = 0;
  g_host_sent = 0;
  return ESP_OK;
}
esp_err_t essl_sdio_deinit_dev(essl_handle_t) { return ESP_OK; }
esp_err_t essl_init(essl_handle_t, uint32_t) { return g_c6_started ? ESP_OK : ESP_ERR_TIMEOUT; }

// A handle opened before the slave restarted talks to a card that must be opened again.
static bool bus_ok() { return g_c6_started && g_handle_gen == g_slave_gen; }

esp_err_t essl_get_rx_data_size(essl_handle_t, uint32_t *out, uint32_t) {
  if (!bus_ok()) return ESP_ERR_TIMEOUT;
  *out = (uint32_t)(g_slave_cum - g_host_got);
  return ESP_OK;
}

esp_err_t essl_get_packet(essl_handle_t, void *out, size_t size, size_t *got, uint32_t) {
  if (!bus_ok()) return ESP_ERR_TIMEOUT;
  const uint64_t pending = g_slave_cum - g_host_got;  // what the host believes is there
  if (size > pending) size = (size_t)pending;
  uint8_t *o = static_cast<uint8_t *>(out);
  size_t n = 0;
  while (n < size && !g_to_p4.empty()) {
    ToP4 &p = g_to_p4.front();
    const size_t k = std::min(size - n, p.bytes.size() - p.read);
    memcpy(o + n, p.bytes.data() + p.read, k);
    p.read += k;
    n += k;
    if (p.read == p.bytes.size()) {
      if (p.slot) g_finished.push_back(p.arg);
      g_to_p4.pop_front();
    }
  }
  // Bytes an earlier handle already read: nothing behind them.
  if (n < size) {
    memset(o + n, 0, size - n);
    n = size;
  }
  g_host_got += n;
  *got = n;
  if (n == 0) return ESP_ERR_TIMEOUT;
  return g_slave_cum == g_host_got ? ESP_OK : ESP_ERR_NOT_FINISHED;
}

esp_err_t essl_send_packet(essl_handle_t, const void *start, size_t len, uint32_t) {
  if (!bus_ok()) return ESP_ERR_TIMEOUT;
  const int need = bufs_for(len);
  if (to_c6_bufs_queued() + need > g_rx_bufs_total) {
    // The host waits for buffers only when its counters say none are free.
    if (g_slave_tokens - g_host_sent < (uint64_t)need) return ESP_ERR_TIMEOUT;
    g_host_sent += need;
    g_lost_to_c6++;
    return ESP_OK;
  }
  g_host_sent += need;
  const uint8_t *s = static_cast<const uint8_t *>(start);
  g_to_c6.emplace_back(s, s + len);
  return ESP_OK;
}

// The C6 restarts: off the bus for `off_ms`, what was on it gone (its send slots come back
// to the front end, which in the simulation keeps its state), its counters back at 0.
static void restart_c6(int off_ms) {
  for (const ToP4 &p : g_to_p4) {
    if (p.slot) g_finished.push_back(p.arg);
  }
  g_to_p4.clear();
  g_to_c6.clear();
  g_to_c6_read = 0;
  g_slave_gen++;
  g_slave_cum = 0;
  g_slave_tokens = (uint64_t)g_rx_bufs_total;
  g_c6_started = false;
  g_c6_off_until = g_now + off_ms * 1000LL;
}

// -- c6_flasher.h / the bundle: the simulated C6 runs the image the P4 carries, unless a
// test says otherwise (set_c6_runs_other_image). Its ways in follow set_c6_board: the
// flasher (our layout, its strap hook) and the ROM through the IO9 wire (huge_app or not);
// none by default, so a reflash fails --------------------------------------------------

const unsigned char c6_bundle_bin[] = {0};
static const uint8_t kPreviousBundle[] = {1};  // in the P4's other slot
const size_t c6_bundle_bin_len = sizeof c6_bundle_bin;
const uint8_t *c6_bundle_app_sha(const C6Bundle &b) {
  const bool other = b.data == kPreviousBundle ? !g_p4_is_other : g_p4_is_other;
  return other ? kOtherSha : kSha;
}
// Unpacking takes one block, as the real one does; the stand-in only checks it was lent.
static size_t g_lent_block = 0;
size_t c6_unpack_need(const C6Bundle &) { return 1800 * 1024; }
void c6_unpack_lend(uint8_t *block, size_t cap) { g_lent_block = block ? cap : 0; }
void c6_unpack_free(uint8_t *) {}
static int g_big_fails = 0;
static bool g_full_once_started = false;
bool no_big_psram(size_t n, uint32_t caps) {
  if (!(caps & MALLOC_CAP_SPIRAM) || n < 1024 * 1024) return false;
  if (g_full_once_started && g_p4_up) return true;
  if (g_big_fails > 0) return g_big_fails-- > 0;
  return false;
}
// carried_bundle.h: on the lamp, found in flash; here, the stand-in above.
void carried_bundle_init() {}
C6Bundle carried_bundle() { return {c6_bundle_bin, c6_bundle_bin_len}; }
bool rollback_knows_flasher() { return g_target_knows; }
C6Bundle previous_bundle(uint32_t sha4) {
  const uint8_t *s = g_p4_is_other ? kSha : kOtherSha;
  const uint32_t have = (uint32_t)s[0] << 24 | (uint32_t)s[1] << 16 | (uint32_t)s[2] << 8 | s[3];
  return g_have_previous && have == sha4 ? C6Bundle{kPreviousBundle, 1} : C6Bundle{nullptr, 0};
}
static bool is_other(const C6Bundle &b) { return c6_bundle_app_sha(b) == kOtherSha; }

// The bootloader's choice after a reset: the flasher with otadata blank or a torn front end
// (our layout only), else the front end.
namespace {
void c6_starts(int off_ms) {
  restart_c6(off_ms);
  g_in_flasher = g_board.flasher_layout && (g_boot_flasher || g_c6_torn);
  g_spoken_to = false;
  g_flasher_since = g_flasher_hello = g_now;
}
}  // namespace
static void cut_here(linksim::Cut at);
int c6_flash(const C6Pins &, const C6Bundle &, int (*)(const char *, ...), uint8_t *, size_t) { return -1; }
int c6_migrate_hosted(const C6Pins &, const C6Bundle &, int (*)(const char *, ...)) { return C6_MIGRATE_NOT_HOSTED; }
// ota_p4.cpp: the image confirmed, no upload under way.
bool ota_app_idle() { return !g_ota_busy && !g_trial; }
bool ota_app_pending() { return g_trial; }
int c6_flash_huge_app(const C6Pins &pins, const C6Bundle &b, int (*)(const char *, ...), uint8_t *, size_t,
                      void (*rom_answered)()) {
  g_updates.rom_tries++;
  if (pins.boot < 0 || !g_board.io9_wire) return C6_FLASH_NO_CARD;
  if (g_rom_misses > 0) {
    g_rom_misses--;
    return C6_FLASH_NO_STUB;
  }
  if (rom_answered) rom_answered();
  if (!g_board.huge_app) return C6_FLASH_WRONG_LAYOUT;
  if (g_lent_block < c6_unpack_need(b)) return -2;
  if (g_cut_next_rom_write) {
    // The power goes in the middle of writing app0: the C6 has no front end left.
    g_cut_next_rom_write = false;
    g_c6_torn = true;
    return -120;
  }
  g_c6_torn = true;
  cut_here(linksim::Cut::kErase);
  cut_here(linksim::Cut::kWrite);
  g_updates.rom_writes++;
  g_c6_other = is_other(b);
  g_c6_torn = false;
  c6_starts(300);
  return 0;
}
void c6_reset_normal(const C6Pins &) {
  g_c6_resets++;
  c6_starts(300);
}
bool c6_card_answers(const C6Pins &) { return true; }
// c6dfu_client.h. The strap reaches the flasher through the front end's boot hook, or because
// the front end is torn.
void c6dfu_strap_reset(const C6Pins &) {
  g_updates.straps++;
  if (g_board.flasher_layout && g_board.strap_hook && !g_c6_torn) g_boot_flasher = true;
  c6_starts(300);
}
int c6dfu_open(const C6Pins &, int timeout_ms, C6DfuInfo *, C6Log) {
  for (int ms = 0; ms < timeout_ms && !(g_in_flasher && g_c6_started); ms += 10) vTaskDelay(10);
  if (!g_in_flasher || !g_c6_started) return C6DFU_R_NO_FLASHER;
  g_spoken_to = true;
  return C6DFU_R_OK;
}
void c6dfu_close() { g_spoken_to = false; }
void c6dfu_lend_buffers(uint8_t *, size_t, uint8_t *, size_t) {}
// c6dfu_install, step by step: erase, write, compare, choose the front end, restart. The
// bench's writes took 8 to 11 s in all.
int c6dfu_install(const C6Bundle &b, C6Log) {
  if (!g_in_flasher) return C6DFU_R_NO_FLASHER;
  if (g_lent_block < c6_unpack_need(b)) return C6DFU_R_BUNDLE;
  g_updates.flasher_installs++;
  if (g_c6_torn || g_c6_other != is_other(b)) {
    g_updates.app_writes++;
    g_c6_torn = true;
    vTaskDelay(1000);
    cut_here(linksim::Cut::kErase);
    vTaskDelay(9000);
    cut_here(linksim::Cut::kWrite);
    g_c6_torn = false;
    g_c6_other = is_other(b);
  }
  cut_here(linksim::Cut::kBeforeCheck);
  cut_here(linksim::Cut::kBeforeChoice);
  g_boot_flasher = false;
  cut_here(linksim::Cut::kAfterChoice);
  c6_starts(300);
  return C6DFU_R_OK;
}
// nvs.h: in memory, by key (one namespace: link_transport.cpp uses "c6dfu" only).
esp_err_t nvs_open(const char *, nvs_open_mode_t, nvs_handle_t *out) {
  *out = 1;
  return ESP_OK;
}
esp_err_t nvs_get_u8(nvs_handle_t, const char *key, uint8_t *out) {
  const auto it = g_nvs.find(key);
  if (it == g_nvs.end()) return ESP_ERR_NOT_FOUND;
  *out = (uint8_t)it->second;
  return ESP_OK;
}
esp_err_t nvs_set_u8(nvs_handle_t, const char *key, uint8_t v) {
  g_nvs[key] = v;
  return ESP_OK;
}
esp_err_t nvs_get_u32(nvs_handle_t, const char *key, uint32_t *out) {
  const auto it = g_nvs.find(key);
  if (it == g_nvs.end()) return ESP_ERR_NOT_FOUND;
  *out = it->second;
  return ESP_OK;
}
esp_err_t nvs_set_u32(nvs_handle_t, const char *key, uint32_t v) {
  g_nvs[key] = v;
  return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t) { return ESP_OK; }
void nvs_close(nvs_handle_t) {}
// The front end's LK_OP_DFU hook (relay_main.cpp on the chip): otadata blank, then a restart.
void frontend_dfu_requested(void) {
  if (!g_board.flasher_layout) return;
  cut_here(linksim::Cut::kBeforeBlank);
  g_boot_flasher = true;
  cut_here(linksim::Cut::kAfterBlank);
  g_c6_off_until = -1;  // restarts once this poll returns
}

// -- the C6's network (frontend_link.cpp's netstack_* calls, renamed) -------------------

void (*c6_netstack_session_closed)(uint16_t session) = nullptr;
static std::vector<linksim::WsSend> g_ws_sends;
bool c6_netstack_ws_send_to(uint16_t session, uint8_t *data, size_t len) {
  g_ws_sends.push_back(linksim::WsSend{session, std::vector<uint8_t>(data, data + len)});
  return true;
}
const std::vector<linksim::WsSend> &linksim::ws_sends() { return g_ws_sends; }
void linksim::clear_ws_sends() { g_ws_sends.clear(); }
bool c6_netstack_osc_send(const uint8_t *, size_t) { return true; }
int c6_netstack_log_send(const uint8_t *, size_t len) { return (int)len; }
int c6_netstack_osc_stats(char *, size_t, bool *) { return 0; }
bool c6_netstack_console_inject(const char *, size_t) { return true; }

// -- the P4 player behind link_transport.cpp --------------------------------------------

static int g_dispatch_ms = 0;
static size_t g_refuse_len = 0;
extern "C" int lm_link_dispatch(uint32_t src, const uint8_t *in, size_t len, const uint8_t **reply) {
  g_delivered.push_back(linksim::Delivered{src, std::vector<uint8_t>(in, in + len)});
  g_now += g_dispatch_ms * 1000LL;  // the P4's loop is busy with it: nothing else runs
  if (g_refuse_len != 0 && len == g_refuse_len) return -1;
  const std::vector<uint8_t> r = linksim::reply_for(len);
  memcpy(g_reply, r.data(), r.size());
  *reply = g_reply;
  return (int)r.size();
}
void lm_netstack_osc_rx(const uint8_t *data, size_t len) { g_osc.emplace_back(data, data + len); }
void netstack_console_hook(const char *, size_t) {}
extern "C" void lm_link_identity(const char *, const char *) {}
static uint32_t g_waiting_calls = 0;
extern "C" void lm_link_waiting(void) { g_waiting_calls++; }
extern "C" void lm_link_frontend_features(uint32_t) {}
extern "C" void lm_link_frontend_image(const uint8_t *, int) {}
extern "C" void lm_link_frontend_update_due(bool due) { g_update_due = due; }
extern "C" void lm_link_frontend_usb_only(bool usb_only) { g_usb_only = usb_only; }
extern "C" bool lm_link_schedule_quiet(uint32_t) { return !g_rule_due; }
extern "C" void lm_link_timebase(bool, int64_t, int32_t, bool) {}
extern "C" uint32_t lm_link_fx_gen() { return 0; }
// Weak in the link code (an image may leave them out). Defined here: Apple's linker rejects a
// weak reference nothing defines, and without them neither path runs.
extern "C" uint32_t lm_link_telemetry(uint8_t *out, uint32_t cap) {
  const std::vector<uint8_t> t = linksim::p4_telemetry();
  if (t.size() > cap) return 0;
  memcpy(out, t.data(), t.size());
  return (uint32_t)t.size();
}
bool lm_incident_capture(uint8_t kind, const char *tag, int32_t arg, uint8_t) {
  g_incidents.push_back({kind, tag, arg});
  return true;
}
extern "C" int32_t lm_mesh_member_dispatch(const uint8_t *, uint32_t, uint32_t *code) {
  *code = 0;
  return 0;
}
extern "C" void lm_mesh_status_fill(uint32_t *fps, uint32_t *brightness, uint32_t *firmware) {
  *fps = 120;
  *brightness = 255;
  *firmware = 1;
}
extern "C" int32_t lm_mesh_stage(const uint8_t *, uint32_t, uint32_t, const uint8_t **replaced) {
  *replaced = nullptr;
  return 1;
}
extern "C" uint32_t lm_mesh_staged_take(const uint8_t **) { return 0; }
extern "C" void lm_mesh_staged_cancel() {}
extern "C" uint32_t lm_mesh_effect_file(uint8_t *, uint32_t) { return 0; }
extern "C" uint32_t lm_mesh_effect_unread() { return 0; }
extern "C" int32_t lm_mesh_tb(int32_t, int64_t *, int64_t) { return 0; }
int32_t lm_parse_upload_chunk(const uint8_t *, size_t, LmUploadChunk *) { return 0; }
static bool g_p4_kiosk = false;
static bool g_p4_bare = false;
bool lm_kiosk_enabled(void) { return g_p4_kiosk; }
bool lm_kiosk_unlocked(uint8_t) { return false; }
void lm_kiosk_drop(uint8_t) {}

// -- link_sim.h -------------------------------------------------------------------------

static int g_cut_pipe = -1;
static void cut_here(linksim::Cut at) {
  if (g_cut == at) linksim::cut_power();
}

namespace linksim {

bool boot() {
  if (!frontend_link_begin()) return false;
  netstack_setup();  // waits (vTaskDelay, running the C6) for the C6's HELLO
  const bool up = netstack_leased();
  // netstack_setup has returned: the P4's loop runs from here whether or not the link came
  // up (its 5 s retry brings a late front end up, as on the board).
  g_p4_up = true;
  run_ms(50);
  return up && frontend_p4_up();
}

void fail_big_psram(int n) { g_big_fails = n; }
void set_psram_full_once_started(bool full) { g_full_once_started = full; }

bool boot_p4_out_of_dma() {
  if (!frontend_link_begin()) return false;
  g_no_dma_heap = true;
  netstack_setup();
  g_p4_up = true;
  run_ms(50);
  return true;
}

void run_ms(int ms) {
  for (int i = 0; i < ms; i++) {
    g_now += 1000;
    run_c6_once();
    run_p4_once();
  }
}

bool until_power_cut(const std::function<void()> &life) {
  int fd[2];
  if (pipe(fd) != 0) return false;
  fflush(nullptr);
  const pid_t pid = fork();
  if (pid == 0) {
    close(fd[0]);
    g_cut_pipe = fd[1];
    life();
    _exit(1);  // the power never went
  }
  close(fd[1]);
  std::string in;
  char buf[256];
  for (ssize_t n; (n = read(fd[0], buf, sizeof buf)) > 0;) in.append(buf, (size_t)n);
  close(fd[0]);
  int st = 0;
  if (waitpid(pid, &st, 0) != pid || !WIFEXITED(st) || WEXITSTATUS(st) != 0) return false;
  std::istringstream is(in);
  is >> g_c6_other >> g_c6_torn >> g_boot_flasher >> g_updates.straps >> g_updates.flasher_installs >>
      g_updates.app_writes >> g_updates.rom_tries >> g_updates.rom_writes;
  std::string k;
  uint32_t v;
  g_nvs.clear();
  while (is >> k >> v) g_nvs[k] = v;
  g_cut = Cut::kNone;
  return true;
}
void cut_power() {
  std::ostringstream os;
  os << g_c6_other << ' ' << g_c6_torn << ' ' << g_boot_flasher << ' ' << g_updates.straps << ' '
     << g_updates.flasher_installs << ' ' << g_updates.app_writes << ' ' << g_updates.rom_tries << ' '
     << g_updates.rom_writes;
  for (const auto &e : g_nvs) os << ' ' << e.first << ' ' << e.second;
  const std::string t = os.str();
  const bool ok = g_cut_pipe >= 0 && write(g_cut_pipe, t.data(), t.size()) == (ssize_t)t.size();
  fflush(nullptr);
  _exit(ok ? 0 : 1);
}
void cut_power_at(Cut at) { g_cut = at; }
void set_trial(bool on_trial, bool target_knows_flasher) {
  g_trial = on_trial;
  g_target_knows = target_knows_flasher;
}
void set_p4_rolled_back() {
  g_p4_is_other = true;
  g_trial = false;
}
void set_new_front_end_wont_run(bool wont) { g_new_wont_run = wont; }
void set_previous_in_other_slot(bool have) { g_have_previous = have; }
bool c6_in_flasher() { return g_in_flasher; }
void set_p4_out_of_dma(bool out) { g_no_dma_heap = out; }
void miss_next_rom_entries(int n) { g_rom_misses = n; }
bool update_announced() { return g_update_due; }
bool usb_only_reported() { return g_usb_only; }
void set_rule_due(bool due) { g_rule_due = due; }
void set_ota_busy(bool busy) { g_ota_busy = busy; }
void set_c6_runs_other_image(bool other) { g_c6_other = other; }
void set_c6_board(const C6Board &b) { g_board = b; }
void cut_power_in_next_rom_write() { g_cut_next_rom_write = true; }
bool c6_runs_carried_image() { return g_c6_other == g_p4_is_other && !g_c6_torn && !g_in_flasher; }
const C6Updates &c6_updates() { return g_updates; }
bool nvs_has(const char *key, uint32_t *v) {
  const auto it = g_nvs.find(key);
  if (it == g_nvs.end()) return false;
  if (v) *v = it->second;
  return true;
}
void nvs_put(const char *key, uint32_t v) { g_nvs[key] = v; }

void p4_stall_ms(int ms) {
  g_p4_stall_until = g_now + ms * 1000LL;
  g_p4_stall_chatty = false;
}
void p4_busy_ms(int ms) {
  g_p4_stall_until = g_now + ms * 1000LL;
  g_p4_stall_chatty = true;
}
void p4_dispatch_ms(int ms) { g_dispatch_ms = ms; }
void p4_refuse_len(size_t len) { g_refuse_len = len; }
int64_t now_us() { return g_now; }
const std::vector<Delivered> &delivered() { return g_delivered; }
const std::vector<std::vector<uint8_t>> &osc_received() { return g_osc; }
const std::vector<Incident> &incidents() { return g_incidents; }
void p4_kiosk(bool on) { g_p4_kiosk = on; }
void p4_bare_start(bool on) { g_p4_bare = on; }
uint32_t p4_waiting_calls() { return g_waiting_calls; }

std::vector<uint8_t> p4_telemetry() {
  std::vector<uint8_t> t(40);
  for (size_t i = 0; i < t.size(); i++) t[i] = (uint8_t)(i * 5 + 3);
  return t;
}

std::vector<uint8_t> reply_for(size_t len) {
  return {'O', 'K', (uint8_t)len, (uint8_t)(len >> 8), (uint8_t)(len >> 16), (uint8_t)(len >> 24)};
}

void inject_to_p4(const lk_header &h, const uint8_t *payload) {
  std::vector<uint8_t> f(LK_HEADER + h.len);
  lk_header_pack(&h, payload, f.data());
  if (h.len) memcpy(f.data() + LK_HEADER, payload, h.len);
  g_to_p4.push_back(ToP4{f, 0, nullptr, false});
  g_slave_cum += f.size();
}

void c6_stall_ms(int ms) { g_c6_stall_until = g_now + ms * 1000LL; }
void c6_restart_ms(int ms) { restart_c6(ms); }
int c6_resets() { return g_c6_resets; }
int card_buffers() { return (int)g_card_bufs.size(); }
uint32_t lost_to_c6() { return g_lost_to_c6; }

int c6_slots_busy() { return c6_slots_queued(); }

std::string p4_stats() {
  char b[400];
  const int n = netstack_net_stats(b, sizeof b);
  return n > 0 ? std::string(b, std::min((size_t)n, sizeof b - 1)) : std::string();
}

std::string c6_stats() {
  char b[400];
  const int n = frontend_link_stats(b, sizeof b);
  return n > 0 ? std::string(b, std::min((size_t)n, sizeof b - 1)) : std::string();
}

}  // namespace linksim

bool safe_start_bare(void) { return g_p4_bare; }  // link_transport.cpp
