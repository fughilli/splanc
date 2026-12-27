// The host link simulation's bus, clock and scheduler (link_sim.h), and stand-ins for the
// rest of each chip: the P4 player behind link_transport.cpp, and the C6's network
// behind frontend_link.cpp (whose netstack_* calls the build renames to c6_netstack_*,
// since link_transport.cpp defines the P4's own netstack_* in the same binary).
#include "link_sim.h"

#include <string.h>

#include <algorithm>
#include <deque>
#include <map>
#include <set>
#include <string>

#include "fake_idf.h"
#include "firmware/p4/c6flash/c6_bundle_frontend_res.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/p4/c6flash/c6dfu_client.h"
#include "nvs.h"
#include "frontend_link.h"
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
bool g_c6_dead = false;  // set_c6_dead: no reset brings it back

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
bool g_c6_torn = false;     // its front end is torn (a cut write): nothing answers on SDIO
bool g_in_flasher = false;  // the strap put it into its flasher (c6dfu_open answers)
bool g_cut_next_rom_write = false;
std::map<std::string, uint32_t> g_nvs;

void run_c6_once() {
  if (!g_c6_dead && !g_c6_started && g_c6_off_until != 0 && g_now >= g_c6_off_until) {
    g_c6_off_until = 0;
    g_c6_started = true;  // its SDIO slave up again, counters from 0
  }
  if (g_in_c6 || g_c6_torn || g_c6_off_until != 0 || g_now < g_c6_stall_until) return;
  g_in_c6 = true;
  frontend_link_poll();
  g_in_c6 = false;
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
uint8_t g_reply[16];

const uint8_t kSha[32] = {0x5a, 0x5a, 0x5a, 0x5a, 1, 2, 3, 4};
// The C6 runs another front end than the P4 carries (set_c6_runs_other_image), and the
// P4's reflash of it fails (c6_flash below): the C6 keeps it.
const uint8_t kOtherSha[32] = {0xa5, 0xa5, 0xa5, 0xa5, 4, 3, 2, 1};
bool g_c6_other = false;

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

// The driver holds memory from init to deinit, as in IDF. With the heap used up (g_no_dma_heap)
// only what it gave back is there for the next init, unless something else took it first.
static bool g_host_on = false, g_host_had = false, g_freed_is_taken = false;
static bool driver_memory() { return !g_no_dma_heap || (g_host_had && !g_freed_is_taken); }
static int g_host_inits = 0, g_host_resets = 0, g_fail_resets = 0;
esp_err_t sdmmc_host_init(void) {
  if (g_host_on) return ESP_OK;
  if (!driver_memory()) return ESP_ERR_NO_MEM;
  g_host_on = g_host_had = true;
  g_host_inits++;
  return ESP_OK;
}
extern "C" esp_err_t sdmmc_host_reset(void) {
  g_host_resets++;
  return g_fail_resets > 0 && g_fail_resets-- ? ESP_ERR_TIMEOUT : ESP_OK;
}
esp_err_t sdmmc_host_init_slot(int, const sdmmc_slot_config_t *) { return g_host_on ? ESP_OK : ESP_FAIL; }
esp_err_t sdmmc_host_deinit(void) {
  g_host_on = false;
  return ESP_OK;
}
// Like IDF: the card keeps a copy of the host config and, with ALLOC_ALIGNED_BUF, gets a
// freshly allocated aligned DMA buffer before anything is asked of the card; the caller frees it.
std::set<void *> g_card_bufs;
esp_err_t sdmmc_card_init(const sdmmc_host_t *host, sdmmc_card_t *card) {
  card->host = *host;
  if (host->flags & SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF) {
    card->host.dma_aligned_buffer = malloc(512);
    g_card_bufs.insert(card->host.dma_aligned_buffer);
  }
  if (!card->host.dma_aligned_buffer) return ESP_FAIL;  // IDF: small transfers need it
  if (g_c6_started) g_handle_gen = g_slave_gen;  // (this slave's card, opened)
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
  if (!driver_memory()) return ESP_ERR_NO_MEM;
  *out = &g_essl_dev;
  g_host_got = 0;
  g_host_sent = 0;
  return ESP_OK;
}
esp_err_t essl_sdio_deinit_dev(essl_handle_t) { return ESP_OK; }
esp_err_t essl_init(essl_handle_t, uint32_t) { return g_c6_started ? ESP_OK : ESP_ERR_TIMEOUT; }

// A handle opened before the slave restarted talks to a card that must be opened again.
static bool bus_ok() { return g_c6_started && g_handle_gen == g_slave_gen; }

esp_err_t essl_reset_cnt(essl_handle_t) {
  g_host_got = 0;
  g_host_sent = 0;
  return ESP_OK;
}
esp_err_t essl_get_tx_buffer_num(essl_handle_t, uint32_t *out, uint32_t) {
  if (!bus_ok()) return ESP_ERR_TIMEOUT;
  *out = (uint32_t)(g_slave_tokens - g_host_sent);
  return ESP_OK;
}

// netout_app.cpp: the link's last resort.
static std::string g_last_resort;
extern "C" void lm_link_drop_ethernet(void) { g_last_resort += "ethernet "; }
extern "C" void lm_link_restart(void) { g_last_resort += "restart "; }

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
const size_t c6_bundle_bin_len = sizeof c6_bundle_bin;
const uint8_t *c6_bundle_app_sha(const C6Bundle &) { return kSha; }
int c6_flash(const C6Pins &, const C6Bundle &, int (*)(const char *, ...), uint8_t *, size_t) { return -1; }
int c6_migrate_hosted(const C6Pins &, const C6Bundle &, int (*)(const char *, ...)) { return C6_MIGRATE_NOT_HOSTED; }
int c6_flash_huge_app(const C6Pins &pins, const C6Bundle &, int (*)(const char *, ...), uint8_t *, size_t,
                      void (*rom_answered)()) {
  g_updates.rom_tries++;
  if (pins.boot < 0 || !g_board.io9_wire) return C6_FLASH_NO_CARD;
  if (rom_answered) rom_answered();
  if (!g_board.huge_app) return C6_FLASH_WRONG_LAYOUT;
  if (g_cut_next_rom_write) {
    // The power goes in the middle of writing app0: the C6 has no front end left.
    g_cut_next_rom_write = false;
    g_c6_torn = true;
    return -120;
  }
  g_updates.rom_writes++;
  g_c6_other = false;
  g_c6_torn = false;
  return 0;
}
void c6_reset_normal(const C6Pins &) {
  g_in_flasher = false;
  g_c6_resets++;
  restart_c6(300);
}
bool c6_card_answers(const C6Pins &) { return true; }
// c6dfu_client.h: the flasher answers after the strap on our layout with a strap hook.
void c6dfu_strap_reset(const C6Pins &) {
  g_updates.straps++;
  g_in_flasher = g_board.flasher_layout && (g_board.strap_hook || g_c6_torn);
}
int c6dfu_open(const C6Pins &, int, C6DfuInfo *, C6Log) { return g_in_flasher ? C6DFU_R_OK : C6DFU_R_NO_FLASHER; }
void c6dfu_close() { g_in_flasher = false; }
void c6dfu_lend_buffers(uint8_t *, size_t, uint8_t *, size_t) {}
int c6dfu_install(const C6Bundle &, C6Log) {
  if (!g_in_flasher) return C6DFU_R_NO_FLASHER;
  g_updates.flasher_installs++;
  g_in_flasher = false;
  g_c6_other = false;
  g_c6_torn = false;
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
// The front end's LK_OP_DFU hook (relay_main.cpp on the chip): the P4 never sends it here,
// because the simulated C6 always runs the carried image.
void frontend_dfu_requested(void) {}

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
extern "C" void lm_link_frontend_features(uint32_t) {}
extern "C" void lm_link_frontend_image(const uint8_t *, int) {}
extern "C" void lm_link_timebase(bool, int64_t, int32_t, bool) {}
extern "C" uint32_t lm_link_fx_gen() { return 0; }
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
extern "C" int32_t lm_mesh_tb(int32_t, int64_t *, int64_t) { return 0; }
int32_t lm_parse_upload_chunk(const uint8_t *, size_t, LmUploadChunk *) { return 0; }
bool lm_kiosk_enabled(void) { return false; }
bool lm_kiosk_unlocked(uint8_t) { return false; }
void lm_kiosk_drop(uint8_t) {}

// -- link_sim.h -------------------------------------------------------------------------

namespace linksim {

bool boot() {
  g_last_resort.clear();
  if (!frontend_link_begin()) return false;
  netstack_setup();  // waits (vTaskDelay, running the C6) for the C6's HELLO
  const bool up = netstack_leased();
  // netstack_setup has returned: the P4's loop runs from here whether or not the link came
  // up (its 5 s retry brings a late front end up, as on the board).
  g_p4_up = true;
  run_ms(50);
  return up && frontend_p4_up();
}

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

void set_p4_out_of_dma(bool out) { g_no_dma_heap = out; }
void set_c6_runs_other_image(bool other) { g_c6_other = other; }
void set_c6_board(const C6Board &b) { g_board = b; }
void cut_power_in_next_rom_write() { g_cut_next_rom_write = true; }
bool c6_runs_carried_image() { return !g_c6_other && !g_c6_torn; }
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
void set_c6_dead(bool dead) {
  g_c6_dead = dead;
  restart_c6(300);
}
int c6_resets() { return g_c6_resets; }
int card_buffers() { return (int)g_card_bufs.size(); }
int host_inits() { return g_host_inits; }
int host_resets() { return g_host_resets; }
void fail_host_resets(int n) { g_fail_resets = n; }
void set_freed_memory_is_taken(bool taken) { g_freed_is_taken = taken; }
std::string last_resort() { return g_last_resort; }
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
