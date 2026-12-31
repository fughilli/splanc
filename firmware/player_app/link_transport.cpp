// The P4 player's transport (the LM_LINK build of main.cpp; docs/design/p4-c6-split.md §3.3,
// §4.1): the player protocol as link frames (firmware/p4/link), one per packet, over SDIO to
// the board's C6 front end, the P4 being the host (ESSL). The C6 serves wss:// and forwards
// each WebSocket message as a PLAYER frame, and each REPLY / PUSH back to the client whose
// session it names.
//
// It implements netstack_transport.h, so main.cpp's LM_NETSTACK paths (dispatch, pushes,
// the loop's service calls) run unchanged. The Wi-Fi half of that API reports "no
// network": on the P4 the radio is the front end's business.
//
// At boot the P4 checks that the C6 runs the front-end image it carries, by the ELF
// SHA-256 in the C6's HELLO, and updates it through the C6's flasher app when it doesn't
// (docs/design/c6-sdio-dfu.md §2; //firmware/p4/c6flash:c6dfu_client). It never touches a C6
// that hasn't been migrated onto the flasher layout (a factory ESP-Hosted C6, an old front
// end): that is c6migrate's job, by hand, until the migration is proven on hardware.
#include <driver/sdmmc_host.h>
#include <esp_serial_slave_link/essl.h>
#include <esp_serial_slave_link/essl_sdio.h>
#include <freertos/task.h>
#include <sdmmc_cmd.h>

#include "carried_bundle.h"
#include "firmware/p4/c6flash/c6_flasher.h"
#include "firmware/p4/c6flash/c6_sdio_ready.h"
#include "firmware/p4/c6flash/c6dfu_client.h"
#include <nvs.h>
#include <esp_expression_with_stack.h>  // a staged shared effect loads on a stack of its own
#include <esp_heap_caps.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <stdio.h>
#include <string.h>
// The P4's USB console on UART0 (poll_console). Kept apart from the UART-link includes
// above, which go with the UART bridge player (#664).
#include <driver/uart.h>
#include <soc/uart_pins.h>

#include "firmware/p4/link/link_codec.h"
#include "firmware/p4/link/link_mesh.h"
#include "netstack_transport.h"
#include "firmware/player_app/incident.h"
#include "firmware/player_app/net_arena.h"
#include "p4_health.h"
#include "player_ffi.h"

// ota_p4.cpp: this image is confirmed and nothing is being installed; it is on trial.
bool ota_app_idle();
bool ota_app_pending();
// main.cpp: no schedule rule fires within the next `ms` (the loop stands still that long).
extern "C" bool lm_link_schedule_quiet(uint32_t ms);
// main.cpp: an older front end is going to be updated ("fe_update" in the Welcome).
extern "C" void lm_link_frontend_update_due(bool due);

extern "C" void lm_link_identity(const char *mac, const char *name);  // main.cpp
extern "C" void lm_link_waiting(void);                                // main.cpp
// main.cpp: the front end's LK_FE_* features (its HELLO), for the Welcome's features.
extern "C" void lm_link_frontend_features(uint32_t bits);
extern "C" void lm_mesh_way_out_used(uint8_t how) __attribute__((weak));  // main.cpp: stop showing it
// main.cpp: the front end's image (the first 4 bytes of its ELF SHA-256) and whether it is
// the one this P4 carries, for the Welcome's features ("fe:<hex>", "fe_stale"): the app says
// when a lamp's C6 front end is out of date instead of failing quietly.
extern "C" void lm_link_frontend_image(const uint8_t *sha4, int current);
// It is out of date and this board has no way in for the P4 ("fe_usb"): only USB updates it.
extern "C" void lm_link_frontend_usb_only(bool usb_only);
static bool c6_usb_only(const uint8_t *want);
// main.cpp (mesh_glue.h's contract): a control the mesh relayed to this fixture, dispatched
// as the member's (0 ok, else *code), and the status a member broadcasts.
extern "C" int32_t lm_mesh_member_dispatch(const uint8_t *in, uint32_t len, uint32_t *code);
extern "C" void lm_mesh_status_fill(uint32_t *fps, uint32_t *brightness, uint32_t *firmware);
// main.cpp (mesh_blob.rs's contract on a C6 player; here the front end's mesh asks over the
// link, LK_MESH_REQ): stage a shared effect for the render task, its outcome, forget it, the
// persisted deck-A frame, and the time base (op 0: get, try-lock).
extern "C" int32_t lm_mesh_stage(const uint8_t *frame, uint32_t len, uint32_t apply_at_ms, int64_t since_us,
                                 const uint8_t **replaced);
extern "C" uint32_t lm_mesh_staged_take(const uint8_t **frame);
extern "C" void lm_mesh_staged_cancel();
extern "C" uint32_t lm_mesh_effect_file(uint8_t *buf, uint32_t cap);
extern "C" uint32_t lm_mesh_effect_unread();
extern "C" int32_t lm_mesh_tb(int32_t op, int64_t *epoch_ms, int64_t shift_ms);
// main.cpp (LM_LINK): one player message from a front-end session, gated as connection
// `src` (the P4's kiosk unlock is per session); the mesh's time base applied in one go
// under the player mutex; a counter of /lfs/fx.pb writes.
extern "C" int lm_link_dispatch(uint32_t src, const uint8_t *in, size_t len, const uint8_t **reply);
extern "C" void lm_link_timebase(bool set, int64_t epoch_ms, int32_t shift_ms, bool align);
extern "C" uint32_t lm_link_fx_gen();
// main.cpp: the P4's telemetry record for a HEARTBEAT (#1424): its length (0: none).
extern "C" uint32_t lm_link_telemetry(uint8_t *out, uint32_t cap) __attribute__((weak));
// safe_start.cpp: true in the P4's bare start (#2435). Weak: the host link sim has no safe start.
bool safe_start_bare(void) __attribute__((weak));
static bool in_bare_start() { return safe_start_bare && safe_start_bare(); }

namespace {

// The largest message a client may send in one piece. Clients chunk uploads to a few KB
// (the C6's WS buffer); a whole 1024-LED map is ~45 KB. PSRAM, so it costs no L2MEM.
constexpr size_t kMsgCap = 64 * 1024;
constexpr int64_t kHeartbeatUs = 100 * 1000;
// A HEARTBEAT carries the telemetry record this often (#1424).
constexpr int64_t kTelemetryUs = 1000 * 1000;
int64_t g_tm_sent_us = 0;
// Three missed host heartbeats and the link counts as down (§4.1).
constexpr int64_t kLinkTimeoutUs = 350 * 1000;
// Silent this long and the SDIO link is reopened (netstack_loop), when the bus says the
// front end went away (SDIO errors: the C6 restarted, its slave stopped answering).
constexpr int64_t kLinkLostUs = 2 * 1000 * 1000;
// Silent with no SDIO errors, the C6's slave still answers: the front end runs but says
// nothing (its loop blocked). Reopening the link then would desynchronise it for good (the
// host's ESSL counters restart at 0, the slave's don't), so the link is kept that long, then
// the C6 is reset (when it is ours) and the link reopened from scratch on both sides.
constexpr int64_t kWedgedUs = 10 * 1000 * 1000;
// A lost link again this soon after the last reopen: that reopen didn't take (the slave had
// kept running). The next one resets the C6 first.
constexpr int64_t kFlapUs = 30 * 1000 * 1000;
// Our own loop away this long (a long dispatch, Ethernet coming up): the front end's
// silence is counted from when it was back, not from its last frame.
constexpr int64_t kSelfStallUs = 500 * 1000;

bool g_up = false;  // the SDIO link is open
SemaphoreHandle_t g_tx_mux = nullptr;
// The link's two DMA buffers: one frame out, and the stream the host reads (kStreamCap, up to
// five frames ESSL joined). Static, so no LED count, effect or later allocation can take them
// (docs/design/ram-budget.md, "Reserves"); p4_internal_ram_budget_test counts them with the
// image's static RAM. Cache-line aligned for the SDMMC DMA.
constexpr size_t kStreamCap = 5 * (LK_HEADER + LK_MTU);
alignas(64) uint8_t g_tx_wire[LK_HEADER + LK_MTU];
uint16_t g_tx_seq[2] = {0, 0};

alignas(64) uint8_t g_rx_wire[kStreamCap];
uint8_t *g_msg = nullptr;  // PLAYER / MESH reassembly (kMsgCap)
size_t g_msg_len = 0;
bool g_msg_overflow = false;
uint8_t g_msg_type = 0;  // the frame type being reassembled
uint16_t g_msg_session = 0;  // ...and the session it came from

uint16_t g_session = 0;  // the session the newest PLAYER message came from (0 = none)
// The C6 front end can hold several sessions (docs/design/p4-c6-split.md §4.3.1), but the
// player core has one sharded upload in flight (main.cpp process_upload_chunk): a window 0
// from another session would restart it under the owner. So the session whose upload is
// running owns it until its last window, its session ends, or it goes quiet for
// kUploadIdleUs; another session's window meanwhile drops that session (LK_OP_RESET), and
// its client retries. With one session this never fires.
uint16_t g_upload_owner = 0;
int64_t g_upload_seen_us = 0;
constexpr int64_t kUploadIdleUs = 3 * 1000 * 1000;
int64_t g_host_seen_us = 0;
int64_t g_hb_sent_us = 0;
int64_t g_back_us = 0;          // our loop came back from a stall (kSelfStallUs)
uint32_t g_err_at_seen = 0;     // g_stats.bus_err at the front end's last frame
int64_t g_relinked_us = 0;      // the last time the link was torn down
bool g_quiet_logged = false;    // "front end quiet" said for this silence

// The front end's sessions as kiosk connections (kiosk_ffi.rs: unlock is per connection): wss
// session 1, the BLE central, wss sessions 2 and 3. Any other id (the host bridge's) counts
// as session 1's connection, as every session did before. Open from a session's first
// message until its LK_OP_RESET (or the link going down).
uint8_t kiosk_src(uint16_t session) {
  switch (session) {
    case LK_SESSION_BLE:
      return LM_KIOSK_SRC_BLE;
    case 2:
      return LM_KIOSK_SRC_LINK2;
    case 3:
      return LM_KIOSK_SRC_LINK3;
    default:
      return LM_KIOSK_SRC_WSS;
  }
}
constexpr int kSrcs = 5;
uint32_t g_open_srcs = 0;           // bit src: that connection is open
uint16_t g_src_session[kSrcs] = {};  // the session it is (its pushes go there)
uint32_t g_hb_unlock = 0;            // the LK_ST_UNLOCKED_* bits the last HEARTBEAT carried

// The mesh's time base as the front end last sent it (LK_OP_TIMEBASE), applied in the loop.
lk_timebase g_tb_pending;
bool g_tb_have_pending = false;
lk_tb_applied g_tb_applied = {0, 0};
bool g_tb_set = false, g_tb_align = false;  // what the HEARTBEAT reports (last read / applied)
int64_t g_tb_epoch = 0;

// Shared effects staged for the render task (LK_MQ_STAGE): this chip's own copies (PSRAM),
// by the front end's id, until the loop takes the outcome back (LK_OP_STAGED).
struct Staged {
  uint32_t id;
  uint8_t *copy;
};
constexpr int kStagedMax = 3;
Staged g_staged[kStagedMax] = {};
int g_n_staged = 0;
// The load runs at the frame's start on the render task, on a stack deep enough for a load
// (the render task's 5 KB is not; the C6 players use the mesh's tick stack): allocated on
// a staged share, given back when none is left (load_stack_drop). Sized like the held load's (main.cpp kHeldLoadStack), which
// runs the same lm_fx_staged_apply: stack_bound_p4.json "mesh_load" bounds it. Internal RAM:
// a load can read flash (a due schedule frame's set_effect bakes a map source from littlefs,
// gm_read), which a PSRAM stack must not.
constexpr size_t kLoadStack = 7168;
// Taken only while this much of the internal heap is free, so it never takes what has to
// succeed beside it (p4_internal_ram_budget.json "running_needs"). Without it a share loads
// when it arrives instead of at its time (logged once).
constexpr size_t kLoadStackFree = 16 * 1024;
bool g_load_stack_logged = false;
uint8_t *g_load_stack = nullptr;
SemaphoreHandle_t g_load_lock = nullptr;
uint32_t (*g_load_fn)(void) = nullptr;
uint32_t g_load_ret = 0;
void load_trampoline() { g_load_ret = g_load_fn(); }

portMUX_TYPE g_load_mux = portMUX_INITIALIZER_UNLOCKED;  // g_load_stack against the render task
bool g_load_busy = false;                                // it is on that stack

// Nothing is staged any more: the stack goes back (loop task, every pass; the next one if the
// render task hasn't left it yet). Kept, it was 7 KB the Vive tracker lacked to start beside
// Ethernet on a large lamp.
void load_stack_drop() {
  if (!g_load_stack) return;
  taskENTER_CRITICAL(&g_load_mux);
  uint8_t *s = g_load_busy ? nullptr : g_load_stack;
  if (s) g_load_stack = nullptr;
  taskEXIT_CRITICAL(&g_load_mux);
  heap_caps_free(s);
}

struct {
  uint32_t rx_frames, rx_noise, rx_bytes, tx_frames, tx_bytes, too_big, dispatched;
  uint32_t sdio_err, relinks;  // failed ESSL calls; links torn down + reopened (SDIO)
  // Failed reads of the slave's registers (essl_get_rx_data_size): the card itself not
  // answering. A send that finds the C6's receive buffers full is not one (a busy front end).
  uint32_t bus_err;
  uint32_t c6_resets;          // C6 resets the lost link took (kWedgedUs, kFlapUs)
  uint32_t staged, stage_late, stage_refused, tb_applied, time_pings;
  uint32_t torn;  // partial messages thrown away (the next one's fragments didn't continue it)
} g_stats;

bool host_alive(int64_t now) { return g_host_seen_us != 0 && now - g_host_seen_us < kLinkTimeoutUs; }

// The C6 front end over SDIO: the frontend_link.cpp receive buffer size (both sides must
// agree), the card, and the stream the host reads (ESSL joins queued packets; frames carry
// their own length, so they are split back out here).
constexpr size_t kC6RxBuf = 512;
sdmmc_card_t g_card;
essl_handle_t g_essl = nullptr;
size_t g_stream_len = 0;
uint8_t g_c6_sha[32];
bool g_c6_sha_valid = false;
uint8_t g_c6_features = 0;  // LK_FE_* from its HELLO (LK_FE_DFU: it obeys LK_OP_DFU)
uint8_t g_c6_link_ver = 0;  // the link protocol version in the front end's HELLO
int64_t g_polled_us = 0;
volatile bool g_force_c6_reset = false;  // link_force_c6_reset

void sdio_close() {
  if (g_essl) essl_sdio_deinit_dev(g_essl);
  g_essl = nullptr;
  sdmmc_host_deinit();
  // sdmmc_card_init (SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF) allocates the card's aligned DMA
  // buffer and nothing in IDF frees it; the next open's memset of g_card would lose it. Every
  // relink, and every open retry that got past card init, leaked one (the link reserve ran
  // dry after a C6 update's four retries).
  heap_caps_free(g_card.host.dma_aligned_buffer);
  g_card.host.dma_aligned_buffer = nullptr;
}

// Card init, then ESSL. The C6's SDIO hardware answers card init before its firmware
// starts the slave, and starting it re-initialises the function, so a card brought up
// too early never gets ready: redo the whole sequence until ESSL answers, for up to
// `timeout_ms` (a first boot generates its TLS key first).
bool sdio_open_once() {
  // What the SDIO host and ESSL allocate (and free again in sdio_close) comes out of the
  // link's reserve, never the shared heap the LED buffers left (net_arena.h).
  NetArenaScope reserve(lm_arena::kLink);
  sdmmc_host_t host = SDMMC_HOST_DEFAULT();
  host.slot = SDMMC_HOST_SLOT_1;
  host.max_freq_khz = SDMMC_FREQ_DEFAULT;
  host.flags = SDMMC_HOST_FLAG_4BIT | SDMMC_HOST_FLAG_ALLOC_ALIGNED_BUF;
  sdmmc_slot_config_t slot = SDMMC_SLOT_CONFIG_DEFAULT();
  slot.clk = (gpio_num_t)kWaveshareP4Wifi6.clk;
  slot.cmd = (gpio_num_t)kWaveshareP4Wifi6.cmd;
  slot.d0 = (gpio_num_t)kWaveshareP4Wifi6.d0;
  slot.d1 = (gpio_num_t)kWaveshareP4Wifi6.d1;
  slot.d2 = (gpio_num_t)kWaveshareP4Wifi6.d2;
  slot.d3 = (gpio_num_t)kWaveshareP4Wifi6.d3;
  slot.d4 = slot.d5 = slot.d6 = slot.d7 = GPIO_NUM_NC;
  slot.width = 4;
  slot.flags = SDMMC_SLOT_FLAG_INTERNAL_PULLUP;
  if (sdmmc_host_init() != ESP_OK || sdmmc_host_init_slot(SDMMC_HOST_SLOT_1, &slot) != ESP_OK) {
    sdmmc_host_deinit();
    return false;
  }
  memset(&g_card, 0, sizeof g_card);
  essl_sdio_config_t cfg = {&g_card, (int)kC6RxBuf};
  // c6_sdio_fn1_ready first: essl_init alone never returns on a C6 that doesn't start its
  // SDIO slave (a hung front end), and the player could then never recover it (§2.2).
  if (sdmmc_card_init(&host, &g_card) == ESP_OK && c6_sdio_fn1_ready(&g_card, 300) &&
      essl_sdio_init_dev(&g_essl, &cfg) == ESP_OK && essl_init(g_essl, 300) == ESP_OK) {
    return true;
  }
  sdio_close();
  return false;
}

bool sdio_open(int timeout_ms = 8000) {
  const int64_t t0 = esp_timer_get_time(), end = t0 + timeout_ms * 1000LL;
  int tries = 0;
  do {
    tries++;
    if (sdio_open_once()) {
      printf("[link] SDIO: front end ready after %u ms (%d tries)\n",
             (unsigned)((esp_timer_get_time() - t0) / 1000), tries);
      return true;
    }
    vTaskDelay(pdMS_TO_TICKS(200));
  } while (esp_timer_get_time() < end);
  printf("[link] SDIO: no front end after %d tries\n", tries);
  return false;
}


void on_frame(const lk_header &h, const uint8_t *p);

// Read what the front end has queued and dispatch the whole frames in it.
// The SDIO bus takes one transaction at a time: reads here and sends (send_msg, on any
// task: the log drain, the tracker's OSC out) share g_tx_mux. Held around the bus calls
// only, never around on_frame (which may send). Unlocked, a send landing in the middle of
// a read corrupted the receive stream for good (rx noise, host=down until a reset).
void sdio_rx() {
  if (!g_essl) return;
  uint32_t avail = 0;
  xSemaphoreTake(g_tx_mux, portMAX_DELAY);
  const esp_err_t se = essl_get_rx_data_size(g_essl, &avail, 10);
  xSemaphoreGive(g_tx_mux);
  if (se != ESP_OK) {
    g_stats.sdio_err++;
    g_stats.bus_err++;
  }
  if (se != ESP_OK || avail == 0) return;
  for (;;) {
    size_t got = 0;
    xSemaphoreTake(g_tx_mux, portMAX_DELAY);
    const esp_err_t e = essl_get_packet(g_essl, g_rx_wire + g_stream_len, kStreamCap - g_stream_len, &got, 10);
    xSemaphoreGive(g_tx_mux);
    if (e != ESP_OK && e != ESP_ERR_NOT_FINISHED) break;
    g_stream_len += got;
    g_stats.rx_bytes += got;
    size_t off = 0;
    while (g_stream_len - off >= LK_HEADER) {
      const uint8_t *f = g_rx_wire + off;
      const size_t len = f[8] | f[9] << 8;
      if (f[0] != LK_VERSION || len > LK_MTU) {
        off++;
        g_stats.rx_noise++;
        continue;
      }
      if (g_stream_len - off < LK_HEADER + len) break;
      lk_header h;
      const uint8_t *pl;
      if (lk_parse(f, LK_HEADER + len, &h, &pl)) {
        on_frame(h, pl);
        off += LK_HEADER + len;
      } else {
        off++;
        g_stats.rx_noise++;
      }
    }
    memmove(g_rx_wire, g_rx_wire + off, g_stream_len - off);
    g_stream_len -= off;
    if (e != ESP_ERR_NOT_FINISHED || g_stream_len == kStreamCap) break;
  }
}

// Send one message as frames (MORE-fragmented past the MTU). Callers may be on any task.
void send_msg(uint8_t type, uint16_t session, const uint8_t *data, size_t len) {
  if (!g_up) return;
  xSemaphoreTake(g_tx_mux, portMAX_DELAY);
  size_t off = 0;
  do {
    const size_t n = len - off > LK_MTU ? LK_MTU : len - off;
    lk_header h = {};
    h.ver = LK_VERSION;
    h.type = type;
    h.flags = off + n < len ? LK_MORE : 0;
    h.session = session;
    h.seq = g_tx_seq[0]++;
    h.len = (uint16_t)n;
    lk_header_pack(&h, data + off, g_tx_wire);
    if (n) memcpy(g_tx_wire + LK_HEADER, data + off, n);
    const size_t w = LK_HEADER + n;
    // The C6's receive buffers are the credits (§4.1); a stalled front end drops the frame.
    if (!g_essl || essl_send_packet(g_essl, g_tx_wire, w, 100) != ESP_OK) {
      g_stats.too_big++;
      g_stats.sdio_err++;
    }
    g_stats.tx_frames++;
    g_stats.tx_bytes += w;
    off += n;
  } while (off < len);
  xSemaphoreGive(g_tx_mux);
}

void send_link(uint8_t op, const uint8_t *body, size_t n) {
  uint8_t p[1 + LK_STATUS_EXT_LEN + 1 + LK_TM_MAX];  // the longest: a HEARTBEAT with its telemetry
  p[0] = op;
  if (n > sizeof p - 1) n = sizeof p - 1;
  if (n) memcpy(p + 1, body, n);
  send_msg(LK_LINK, 0, p, 1 + n);
}

void send_hello() {
  // ver major, ver minor, MTU (LE).
  const uint8_t b[] = {LK_VERSION, 0, (uint8_t)(LK_MTU & 0xff), (uint8_t)(LK_MTU >> 8)};
  send_link(LK_OP_HELLO, b, sizeof b);
}

void heartbeat_if_unlock_changed();

void on_player_message(uint16_t session, const uint8_t *msg, size_t len) {
  LmUploadChunk ch;
  if (lm_parse_upload_chunk(msg, len, &ch) == 1) {
    const int64_t now = esp_timer_get_time();
    if (g_upload_owner != 0 && g_upload_owner != session && now - g_upload_seen_us < kUploadIdleUs) {
      const uint8_t b[] = {(uint8_t)session, (uint8_t)(session >> 8)};
      send_link(LK_OP_RESET, b, sizeof b);
      return;
    }
    g_upload_owner = ch.last ? 0 : session;
    g_upload_seen_us = now;
  }
  g_session = session;
  const uint8_t src = kiosk_src(session);
  if (!(g_open_srcs & (1u << src)) || g_src_session[src] != session) {
    lm_kiosk_drop(src);  // a session that (re)opens starts locked
    g_open_srcs |= 1u << src;
    g_src_session[src] = session;
  }
  const uint8_t *reply = nullptr;
  const int n = lm_link_dispatch(src, msg, len, &reply);
  g_stats.dispatched++;
  // A kiosk_unlock (or anything that changed who is unlocked) reaches the front end before
  // its reply: the client's next get_mesh / mesh_admin there finds the session unlocked.
  heartbeat_if_unlock_changed();
  if (n > 0 && reply) {
    send_msg(LK_REPLY, session, reply, (size_t)n);
  } else if (n == 0) {
    // Every PLAYER message gets a REPLY, empty when there is nothing to say, so a front
    // end waiting on it never has to time out.
    send_msg(LK_REPLY, session, nullptr, 0);
  } else {
    // The app wants the connection dropped (fs error, out-of-order upload window).
    const uint8_t b[] = {(uint8_t)session, (uint8_t)(session >> 8)};
    send_link(LK_OP_RESET, b, sizeof b);
  }
}

// A control the mesh relayed to this fixture (LK_MESH, from the front end's mesh layer):
// dispatched as main.cpp dispatches a member's relayed control on a C6 player, then the
// result goes back on the same session. Not an app session: no push target, no upload owner.
void on_mesh_message(uint16_t session, const uint8_t *msg, size_t len) {
  uint32_t code = 0;
  const int32_t st = lm_mesh_member_dispatch(msg, (uint32_t)len, &code);
  g_stats.dispatched++;
  uint8_t r[LK_MESH_RESULT_LEN];
  lk_mesh_result_pack(st == 0 ? 0 : 1, code, r);
  send_msg(LK_REPLY, session, r, sizeof r);
}

void drop_all_srcs() {
  for (int src = 1; src < kSrcs; src++) {
    if (g_open_srcs & (1u << src)) lm_kiosk_drop((uint8_t)src);
  }
  g_open_srcs = 0;
}

// The LK_ST_UNLOCKED_* bits now: the open sessions the owner has unlocked.
uint32_t unlock_bits() {
  uint32_t bits = 0;
  for (int src = 1; src < kSrcs; src++) {
    if ((g_open_srcs & (1u << src)) && lm_kiosk_unlocked((uint8_t)src)) bits |= lk_unlock_bit(g_src_session[src]);
  }
  return bits;
}

void send_heartbeat() {
  // The player status the front end's mesh layer broadcasts for this fixture, the kiosk and
  // which sessions are unlocked, the time base (and the TIMEBASE it came from), fx.pb's counter.
  lk_status s = {};
  lm_mesh_status_fill(&s.fps, &s.brightness, &s.firmware);
  if (in_bare_start()) {
    // The bare start read no kiosk.cfg (#2435): the front end must treat the lamp as locked,
    // whatever it remembered, and no session as unlocked.
    s.flags |= LK_ST_KIOSK | LK_ST_LOCK_UNREAD;
    g_hb_unlock = 0;
  } else {
    if (lm_kiosk_enabled()) s.flags |= LK_ST_KIOSK;
    g_hb_unlock = unlock_bits();
  }
  s.flags |= g_hb_unlock;
  int64_t e = 0;
  const int32_t r = lm_mesh_tb(0, &e, 0);  // try-lock: busy keeps the last one read
  if (r >= 0) {
    g_tb_set = r == 1;
    g_tb_epoch = g_tb_set ? e : 0;
  }
  s.tb_epoch_ms = g_tb_epoch;
  s.tb_flags = (uint16_t)((g_tb_set ? LK_TB_SET : 0) | (g_tb_align ? LK_TB_ALIGN : 0));
  s.tb_seq = g_tb_applied.seq;
  s.tb_shift_total = g_tb_applied.shift_total;
  s.fx_gen = lm_link_fx_gen();
  s.has_ext = true;
  uint8_t b[LK_STATUS_EXT_LEN + 1 + LK_TM_MAX];
  lk_status_pack(&s, b);
  size_t n = LK_STATUS_EXT_LEN;
  // The telemetry record, once a second (#1424): the front end answers its mesh's reads of it.
  const int64_t now = esp_timer_get_time();
  if (lm_link_telemetry && now - g_tm_sent_us >= kTelemetryUs) {
    const uint32_t tn = lm_link_telemetry(b + LK_TM_OFF + 1, LK_TM_MAX);
    if (tn) {
      g_tm_sent_us = now;
      b[LK_TM_OFF] = 1;  // telemetry_record.h kRecordLayout
      n = LK_TM_OFF + 1 + tn;
    }
  }
  send_link(LK_OP_HEARTBEAT, b, n);
}

void heartbeat_if_unlock_changed() {
  if (unlock_bits() != g_hb_unlock) send_heartbeat();
}

// The mesh's time base (LK_OP_TIMEBASE), in this chip's clock: applied once per seq, its
// shift moving the queued apply_at changes with it. Loop task.
void apply_timebase() {
  if (!g_tb_have_pending) return;
  g_tb_have_pending = false;
  int32_t shift = 0;
  if (!lk_tb_apply_shift(&g_tb_applied, &g_tb_pending, &shift)) return;
  const bool set = g_tb_pending.flags & LK_TB_SET, align = g_tb_pending.flags & LK_TB_ALIGN;
  lm_link_timebase(set, g_tb_pending.epoch_ms, shift, align);
  g_tb_set = set;
  g_tb_epoch = set ? g_tb_pending.epoch_ms : 0;
  g_tb_align = align;
  g_stats.tb_applied++;
}

// A request of the front end's mesh layer (LK_MESH_REQ): effect sharing (mesh M6).
void on_mesh_req(uint16_t session, const uint8_t *msg, size_t len) {
  g_stats.dispatched++;
  if (len < 1) return;
  switch (msg[0]) {
    case LK_MQ_STAGE: {
      int8_t r = -1;
      uint32_t replaced_id = 0;
      // (A bare start shows nothing and stages nothing, #2435: refused, -1.)
      if (len > LK_STAGE_HDR && g_n_staged < kStagedMax && !in_bare_start()) {
        if (!g_load_stack) {
          const size_t free_now = heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL);
          if (free_now >= kLoadStackFree) {
            g_load_stack = static_cast<uint8_t *>(heap_caps_malloc(kLoadStack, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
          }
          if (g_load_stack && !g_load_lock) g_load_lock = xSemaphoreCreateMutex();
          if (g_load_stack && !g_load_lock) {
            free(g_load_stack);
            g_load_stack = nullptr;
          }
          if (!g_load_stack && !g_load_stack_logged) {
            g_load_stack_logged = true;
            printf("[mesh] no room for the %u B load stack (%u B internal RAM free, needs %u): shared effects "
                   "load when they arrive, not at their time\n",
                   (unsigned)kLoadStack, (unsigned)free_now, (unsigned)kLoadStackFree);
          }
        }
        const uint32_t id = lk_get32(msg + 1), at = lk_get32(msg + 5);
        const size_t n = len - LK_STAGE_HDR;
        uint8_t *copy = g_load_stack ? static_cast<uint8_t *>(heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT))
                                     : nullptr;
        if (!copy) {
          r = 0;  // no room to stage it: the mesh loads it now (the relayed control path)
        } else {
          memcpy(copy, msg + LK_STAGE_HDR, n);
          const uint8_t *replaced = nullptr;
          r = (int8_t)lm_mesh_stage(copy, (uint32_t)n, at, esp_timer_get_time(), &replaced);
          if (r == 1) {
            for (int i = 0; i < g_n_staged; i++) {
              if (replaced && g_staged[i].copy == replaced) {
                replaced_id = g_staged[i].id;
                free(g_staged[i].copy);
                g_staged[i] = g_staged[--g_n_staged];
                break;
              }
            }
            g_staged[g_n_staged++] = {id, copy};
            g_stats.staged++;
          } else {
            free(copy);
            if (r == 0) g_stats.stage_late++;
          }
        }
      }
      if (r < 0) g_stats.stage_refused++;
      uint8_t b[LK_STAGE_RESULT_LEN];
      lk_stage_result_pack(r, replaced_id, b);
      send_msg(LK_REPLY, session, b, sizeof b);
      return;
    }
    case LK_MQ_CANCEL:
      lm_mesh_staged_cancel();
      for (int i = 0; i < g_n_staged; i++) free(g_staged[i].copy);
      g_n_staged = 0;
      send_msg(LK_REPLY, session, nullptr, 0);
      return;
    case LK_MQ_EFFECT_FILE: {
      const uint32_t n = lm_mesh_effect_file(nullptr, 0);
      uint8_t *b = n ? static_cast<uint8_t *>(heap_caps_malloc(n, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)) : nullptr;
      const uint32_t got = b ? lm_mesh_effect_file(b, n) : 0;
      // fx.pb there but not readable now (no heap): one byte, never an effect frame (an
      // envelope is longer), so the C6 asks again instead of taking it as "no effect".
      static const uint8_t kUnread = 0;
      if ((n == 0 && lm_mesh_effect_unread()) || got != n) {
        send_msg(LK_REPLY, session, &kUnread, 1);
      } else {
        send_msg(LK_REPLY, session, b, got);
      }
      free(b);
      return;
    }
    default:
      send_msg(LK_REPLY, session, nullptr, 0);
      return;
  }
}

// A staged load the render task did (or refused): this chip's copy goes, the front end
// hears which. Loop task; lm_mesh_staged_take is a try-lock (asked again next pass).
void poll_staged() {
  if (g_n_staged == 0) {
    load_stack_drop();
    return;
  }
  const uint8_t *f = nullptr;
  const uint32_t r = lm_mesh_staged_take(&f);
  if (r == 0) return;
  for (int i = 0; i < g_n_staged; i++) {
    if (g_staged[i].copy != f) continue;
    uint8_t b[LK_STAGED_LEN - 1];
    lk_put32(b, g_staged[i].id);
    b[4] = (uint8_t)r;
    send_link(LK_OP_STAGED, b, sizeof b);
    free(g_staged[i].copy);
    g_staged[i] = g_staged[--g_n_staged];
    return;
  }
}

void on_frame(const lk_header &h, const uint8_t *p) {
  g_stats.rx_frames++;
  g_host_seen_us = esp_timer_get_time();
  g_err_at_seen = g_stats.bus_err;
  g_quiet_logged = false;
  switch (h.type) {
    case LK_PLAYER:
    case LK_MESH:
    case LK_MESH_REQ:
      // A message's fragments arrive back to back (the front end sends one at a time); a
      // different type or session mid-message starts over. (A front end that gave up on a
      // message after its first fragment, then forwarded a new session's request, had that
      // request decoded with the stale fragment in front of it: an OTA resume answered
      // "bad_message".)
      if (g_msg_len && (h.type != g_msg_type || h.session != g_msg_session)) {
        g_stats.torn++;
        g_msg_len = 0;
        g_msg_overflow = false;
      }
      g_msg_type = h.type;
      g_msg_session = h.session;
      if (g_msg_len + h.len > kMsgCap) {
        g_msg_overflow = true;
      } else {
        memcpy(g_msg + g_msg_len, p, h.len);
        g_msg_len += h.len;
      }
      if (h.flags & LK_MORE) return;
      if (g_msg_overflow) {
        g_stats.too_big++;
        const uint8_t b[] = {(uint8_t)h.session, (uint8_t)(h.session >> 8)};
        send_link(LK_OP_RESET, b, sizeof b);
      } else if (h.type == LK_MESH) {
        on_mesh_message(h.session, g_msg, g_msg_len);
      } else if (h.type == LK_MESH_REQ) {
        on_mesh_req(h.session, g_msg, g_msg_len);
      } else {
        on_player_message(h.session, g_msg, g_msg_len);
      }
      g_msg_len = 0;
      g_msg_overflow = false;
      return;
    case LK_OSC:
      if (in_bare_start()) return;  // nothing renders in a bare start (#2435)
      lm_netstack_osc_rx(p, h.len);  // as if it had arrived on udp/9000 here
      return;
    case LK_LOG: {
      // The front end's own lines, batched (frontend_link.cpp log_queue): "[c6] " on each.
      const char *s = reinterpret_cast<const char *>(p);
      size_t at = 0;
      while (at < h.len) {
        const char *nl = static_cast<const char *>(memchr(s + at, '\n', h.len - at));
        const size_t n = nl ? (size_t)(nl - (s + at)) + 1 : h.len - at;
        printf("[c6] %.*s", (int)n, s + at);
        at += n;
      }
      return;
    }
    case LK_LINK:
      if (h.len == 0) return;
      if (p[0] == LK_OP_HELLO) {
        // The front end's HELLO: version, MTU, then its image's ELF SHA-256.
        if (h.len >= LK_HELLO_FEATURES_AT) {
          memcpy(g_c6_sha, p + LK_HELLO_SHA_AT, 32);
          g_c6_link_ver = p[1];
          g_c6_sha_valid = true;
          g_c6_features = h.len > LK_HELLO_FEATURES_AT ? p[LK_HELLO_FEATURES_AT] : 0;
          // Its features (older front ends send none): the Welcome names them.
          lm_link_frontend_features(h.len > LK_HELLO_FEATURES_AT ? p[LK_HELLO_FEATURES_AT] : 0);
          if (!(g_c6_features & LK_FE_FLASHER)) {  // the flasher isn't a front end: not reported
            const uint8_t *want =
                c6_bundle_app_sha(carried_bundle());
            lm_link_frontend_usb_only(want && memcmp(g_c6_sha, want, 32) != 0 && c6_usb_only(want));
            lm_link_frontend_image(g_c6_sha, want && memcmp(g_c6_sha, want, 32) == 0);
          }
        }
        // Answer it: the front end counts the P4 as up only while it hears from it
        // (frontend_p4_up, 350 ms), and answers player messages itself otherwise. A
        // quiet P4 had the C6 take an upload's first windows and the P4 the rest.
        send_hello();
      } else if (p[0] == LK_OP_NAME && h.len >= 3 && h.len <= 1 + 18 + 33) {
        // "<mac>\0<name>" from the front end.
        char b[1 + 18 + 33 + 1];
        memcpy(b, p + 1, h.len - 1);
        b[h.len - 1] = 0;
        const size_t m = strnlen(b, h.len - 1);
        if (m < h.len - 1) lm_link_identity(b, b + m + 1);
      } else if (p[0] == LK_OP_RESET && h.len >= 3) {
        // The host closed a session: stop pushing to it. Its kiosk connection ends (an
        // unlock ends with it), and the front end hears that at once.
        const uint16_t s = (uint16_t)(p[1] | p[2] << 8);
        if (s == g_session) g_session = 0;
        if (s == g_upload_owner) g_upload_owner = 0;
        const uint8_t src = kiosk_src(s);
        if (g_src_session[src] == s && (g_open_srcs & (1u << src))) {
          g_open_srcs &= ~(1u << src);
          lm_kiosk_drop(src);
        }
        heartbeat_if_unlock_changed();
        g_msg_len = 0;
        g_msg_overflow = false;
      } else if (p[0] == LK_OP_TIME && h.len >= LK_TIME_PING_LEN) {
        // A clock ping: answered at once with this chip's clock (the front end keeps the
        // offset from the fastest round trips).
        uint8_t b[LK_TIME_PONG_LEN - 1];
        memcpy(b, p + 1, 8);
        lk_put64(b + 8, esp_timer_get_time());
        send_link(LK_OP_TIME, b, sizeof b);
        g_stats.time_pings++;
      } else if (p[0] == LK_OP_TIMEBASE && lk_timebase_parse(p + 1, h.len - 1, &g_tb_pending)) {
        g_tb_have_pending = true;  // applied in the loop, under the player mutex
      } else if (p[0] == LK_OP_WAY_OUT_USED && h.len >= 2 && lm_mesh_way_out_used) {
        lm_mesh_way_out_used(p[1]);
      }
      return;
    default:
      return;
  }
}

}  // namespace

NsRxStamps g_ns_rx_stamps;
std::atomic<bool> g_lm_change_close{false};
void (*g_ns_reply_hook)(int outcome) = nullptr;

extern "C" size_t link_log_write(const uint8_t *data, size_t len) {
  // The UART is the console's alone; the lines also go to the C6 as LOG frames, which it
  // sends on to a subscriber on udp/9001 (netstack_log_send): the console over Wi-Fi.
  const size_t n = fwrite(data, 1, len, stdout);
  if (g_up) {
    for (size_t off = 0; off < n; off += LK_MTU) send_msg(LK_LOG, 0, data + off, n - off < LK_MTU ? n - off : LK_MTU);
  }
  return n;
}

// Binary telemetry (the tracker's raw recording) on the console channel: one LOG frame,
// which the C6 sends to the log subscriber as one datagram. Not on the UART.
extern "C" bool lm_dump_send(const uint8_t *data, size_t len) {
  if (!g_up || len > LK_MTU) return false;
  send_msg(LK_LOG, 0, data, len);
  return true;
}

// The P4 has no network of its own: OSC out goes to the front end,
// which sends it to whoever last sent OSC in.
bool netstack_osc_send(const uint8_t *data, size_t len) {
  if (!g_up || len > LK_MTU) return false;
  send_msg(LK_OSC, 0, data, len);
  return true;
}

// Whether this board's C6 is ours (it has said HELLO as the flasher, or as a front end
// that takes LK_OP_DFU): only then may the P4 reset it again after boot, strap it or write
// it (one plain reset at boot is for any C6). Kept in NVS, so a C6 that hangs after a P4
// reboot is still recovered. A factory ESP-Hosted C6 never sets it: the P4 leaves it alone
// (c6migrate migrates it). An older front end (no LK_FE_DFU) is updated the way its board
// allows (c6_update_older); after that its HELLO sets it, or c6_is_bodged() covers it.
// Read once from NVS; c6_mark_ours() updates it, so a C6 learned during this boot gets the
// recovery below (resets, the strap) without waiting for the next one.
static int g_c6_ours = -1;
static bool c6_is_ours() {
  int &cached = g_c6_ours;
  if (cached >= 0) return cached != 0;
  nvs_handle_t h;
  uint8_t v = 0;
  if (nvs_open("c6dfu", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u8(h, "ours", &v);
    nvs_close(h);
  }
  cached = v;
  return v != 0;
}

static uint8_t c6dfu_nvs_get_u8(const char *key) {
  nvs_handle_t h;
  uint8_t v = 0;
  if (nvs_open("c6dfu", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u8(h, key, &v);
    nvs_close(h);
  }
  return v;
}

static void c6dfu_nvs_set_u8(const char *key, uint8_t v) {
  nvs_handle_t h;
  if (nvs_open("c6dfu", NVS_READWRITE, &h) == ESP_OK) {
    nvs_set_u8(h, key, v);
    nvs_commit(h);
    nvs_close(h);
  }
}

static uint32_t c6dfu_nvs_get_u32(const char *key) {
  nvs_handle_t h;
  uint32_t v = 0;
  if (nvs_open("c6dfu", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u32(h, key, &v);
    nvs_close(h);
  }
  return v;
}

static void c6dfu_nvs_set_u32(const char *key, uint32_t v) {
  if (c6dfu_nvs_get_u32(key) == v) return;
  nvs_handle_t h;
  if (nvs_open("c6dfu", NVS_READWRITE, &h) == ESP_OK) {
    nvs_set_u32(h, key, v);
    nvs_commit(h);
    nvs_close(h);
  }
}

static void c6_mark_ours() {
  if (c6_is_ours()) return;
  g_c6_ours = 1;
  c6dfu_nvs_set_u8("ours", 1);
  printf("[link] this C6 runs our flasher layout: the P4 may update and recover it from now on\n");
}

// Whether this board has the IO9 wire to its C6 (the bodge: C6 IO9 -> P4 GPIO4), learned when
// the C6's ROM downloader answered through it. Firmware 1.18/1.19 updated the C6 only that
// way, so every P4 lamp in the field that ran our front end has the wire, on Arduino's
// huge_app layout (no flasher). Kept in NVS from before the first write, so a C6 whose app0
// a power cut tore is written again through the ROM at the next boot (c6_flash_huge_app).
static int g_c6_bodged = -1;
static bool c6_is_bodged() {
  if (g_c6_bodged >= 0) return g_c6_bodged != 0;
  nvs_handle_t h;
  uint8_t v = 0;
  if (nvs_open("c6dfu", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u8(h, "bodged", &v);
    nvs_close(h);
  }
  g_c6_bodged = v;
  return v != 0;
}

static void c6_mark_bodged() {
  if (c6_is_bodged()) return;
  g_c6_bodged = 1;
  c6dfu_nvs_set_u8("bodged", 1);
  printf("[link] this board has the C6's IO9 wire: the P4 may update and recover its C6 through the ROM\n");
}

// An older front end (no LK_FE_DFU) that this P4 already tried to update and couldn't, by
// its image and the one this P4 carries ("older") with the number of tries ("older_n").
// kOlderTries per pair, so a board with no way in (no flasher, no IO9 wire) isn't strapped
// and reset at every boot, but one cut off while it looked for the wire looks again
// (#2302). Another P4 image, or an update the user starts (link_c6_try_again), counts anew.
constexpr uint8_t kOlderTries = 3;
constexpr uint8_t kOlderNoWayIn = kOlderTries + 1;  // searched to the end: no flasher, no wire
static uint32_t sha4(const uint8_t *sha) {
  return (uint32_t)sha[0] << 24 | (uint32_t)sha[1] << 16 | (uint32_t)sha[2] << 8 | sha[3];
}
static uint32_t pair_key(uint32_t running4, const uint8_t *want) { return (running4 & 0xffff0000u) | sha4(want) >> 16; }
static uint8_t older_tries(uint32_t key) {
  nvs_handle_t h;
  uint32_t v = 0;
  uint8_t n = 0;
  if (nvs_open("c6dfu", NVS_READONLY, &h) == ESP_OK) {
    nvs_get_u32(h, "older", &v);
    nvs_get_u8(h, "older_n", &n);
    nvs_close(h);
  }
  return v == key ? n : 0;
}
static void older_mark_try(uint32_t key, uint8_t n) {
  nvs_handle_t h;
  if (nvs_open("c6dfu", NVS_READWRITE, &h) == ESP_OK) {
    // The count first: a cut between the two never leaves this pair with the last one's count.
    nvs_set_u8(h, "older_n", n);
    nvs_set_u32(h, "older", key);
    nvs_commit(h);
    nvs_close(h);
  }
}
void link_c6_try_again() {
  c6dfu_nvs_set_u8("older_n", 0);
  c6dfu_nvs_set_u32("gaveup", 0);
}
// What each entry into the ROM of the last search came to, 4 bits each, the last one lowest
// (0 none, 1 it answered, 2 no card, 3 no link, 4 no SIP, 5 no stub, 6 other): in the log and
// the [net] line (c6rom=), kept in NVS, so field logs show how often the wire misses.
static uint32_t g_rom_entries = 0;
static void rom_entries_keep() { c6dfu_nvs_set_u32("rom", g_rom_entries); }

// A new front end that is written whole and then doesn't run must not leave the lamp without
// a radio. What ran before is remembered ("prev", its first 4 bytes) and the new one's
// completed installs are counted ("inst") until it has carried the link for kProvenUs. After
// kInstallTries the P4 puts the previous front end back, from its other app slot
// (previous_bundle), keeps it for this pair of images ("gaveup") and says it is out of date.
// Never by rolling the P4 back: a release before 1.19.4 can't reach a C6 in its flasher.
constexpr uint8_t kInstallTries = 3;
constexpr int64_t kProvenUs = 60LL * 1000 * 1000;
// Without a previous front end to put back, or after kFailsInARow installs that broke off:
// one try an hour, for as long as it takes. No end state, and no flash worn out by it.
constexpr int kFailsInARow = 6;
constexpr int64_t kSlowRetryUs = 3600LL * 1000 * 1000;
constexpr int C6_UPDATE_LATER = -31;
static int g_install_fails = 0;
static int64_t g_slow_until_us = 0;
static bool g_slow_install = false;  // the install under way is one of those

// This front end was put back because the one this P4 carries didn't run.
static bool gave_up_on(const uint8_t *running, const uint8_t *want) {
  return c6dfu_nvs_get_u32("gaveup") == pair_key(sha4(running), want);
}
// Before a front end that works is replaced.
static void remember_front_end() {
  if (!g_c6_sha_valid || (g_c6_features & LK_FE_FLASHER)) return;
  c6dfu_nvs_set_u32("prev", sha4(g_c6_sha));
  if (c6dfu_nvs_get_u8("inst")) c6dfu_nvs_set_u8("inst", 0);
}
// The bundle to install now; {nullptr, 0}: not yet.
static C6Bundle bundle_to_install(bool *previous) {
  *previous = false;
  const C6Bundle carried = carried_bundle();
  const bool failed_new = c6dfu_nvs_get_u8("inst") >= kInstallTries;
  g_slow_install = failed_new || g_install_fails >= kFailsInARow;
  if (!g_slow_install) return carried;
  const int64_t now = esp_timer_get_time();
  if (g_slow_until_us != 0 && now < g_slow_until_us) return {nullptr, 0};
  const uint32_t prev = c6dfu_nvs_get_u32("prev");
  const uint8_t *want = c6_bundle_app_sha(carried);
  if (!failed_new || prev == 0 || !want || prev == sha4(want)) return carried;
  const C6Bundle old = previous_bundle(prev);
  if (!old.data) {
    printf("[link] the new front end doesn't run, and the previous one isn't in the other slot: trying again\n");
    return carried;
  }
  printf("[link] the new front end didn't run after %u installs: putting %08x back\n", (unsigned)kInstallTries,
         (unsigned)prev);
  c6dfu_nvs_set_u32("gaveup", pair_key(prev, want));
  *previous = true;
  return old;
}
// After an install that got as far as the C6's flash.
static void note_install(int rc, bool previous) {
  if (g_slow_install) g_slow_until_us = esp_timer_get_time() + kSlowRetryUs;
  if (rc != 0) {
    g_install_fails++;
    return;
  }
  g_install_fails = 0;
  const uint8_t n = c6dfu_nvs_get_u8("inst");
  if (!previous && n < kInstallTries) c6dfu_nvs_set_u8("inst", n + 1);
}
// A new front end was installed and hasn't answered: the next install, or putting the previous
// one back, comes at every third miss with no growing pause, so that a lamp isn't off the
// network for long. Over once the slow tries have begun.
static bool installs_in_a_row() { return c6dfu_nvs_get_u8("inst") != 0 && g_slow_until_us == 0; }
// The link has been up without a break since then (0: down). Proven: the count starts anew.
static int64_t g_up_since_us = 0;
static bool g_proven = false;
static void front_end_proven(int64_t now) {
  if (!g_up) {
    g_up_since_us = 0;
    g_proven = false;
    return;
  }
  if (g_up_since_us == 0) g_up_since_us = now;
  if (g_proven || now - g_up_since_us < kProvenUs) return;
  g_proven = true;
  g_install_fails = 0;
  g_slow_until_us = 0;
  if (c6dfu_nvs_get_u8("inst")) c6dfu_nvs_set_u8("inst", 0);
}

// -- The block a front end is unpacked into (about 1.8 MB of PSRAM), held while the C6 is
// written. Taken before anything is done to the C6: without it the C6 keeps what it runs.
//
// From the first moment a C6 may be left without a front end until one is in place, NVS
// "cut" holds the block's size. A start that finds it (the power went in between: this lamp
// has no radio) takes the block first of all, before maps, effects and textures
// (link_reserve_buffers), and keeps it until the front end is back.
static uint8_t *g_unpack = nullptr;
static size_t g_unpack_cap = 0;
constexpr size_t kUnpackSpare = 64 * 1024;  // for the bundle of another P4 image, at the next start
constexpr int64_t kUnpackRetryUs = 30LL * 1000 * 1000;
constexpr int C6_UPDATE_NO_ROOM = -32;  // no such block right now: nothing touched

static bool unpack_block_take(size_t need) {
  static bool told = false;
  if (g_unpack && g_unpack_cap >= need) return true;
  c6_unpack_lend(nullptr, 0);
  heap_caps_free(g_unpack);
  g_unpack = nullptr;
  g_unpack_cap = 0;
  const size_t largest = heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  uint8_t *p = static_cast<uint8_t *>(heap_caps_malloc(need, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  printf("[link] %u B of PSRAM to unpack the C6's front end: %s (largest free block %u B)\n", (unsigned)need,
         p ? "taken" : "NOT there, trying again in 30 s", (unsigned)largest);
  if (!p) {
    // Once until it works: the event list is short.
    if (!told && lm_incident_capture) lm_incident_capture(lm_incident::kAllocFail, "c6_unpack", (int32_t)need, 0);
    told = true;
    return false;
  }
  told = false;
  g_unpack = p;
  g_unpack_cap = need;
  c6_unpack_lend(p, need);
  return true;
}
static void unpack_block_drop() {
  c6_unpack_lend(nullptr, 0);
  heap_caps_free(g_unpack);
  g_unpack = nullptr;
  g_unpack_cap = 0;
}
// The C6 may be without a front end from here on.
static void c6_write_begins() { c6dfu_nvs_set_u32("cut", (uint32_t)g_unpack_cap); }
static void c6_rom_write_begins() {
  c6_mark_bodged();
  c6_write_begins();
}
// Its HELLO: it has one. Not at the end of the write: one that doesn't start is written again.
static void c6_has_front_end() {
  c6dfu_nvs_set_u32("cut", 0);
  unpack_block_drop();
}

// Bring a C6 of ours onto the front end this P4 carries, through its flasher app (§2):
//   C6_VIA_FLASHER   the flasher already runs (its HELLO);
//   C6_VIA_COMMAND   the front end (LK_FE_DFU) is told to restart into it, on the open link;
//   C6_VIA_STRAP     no front end answers: SDIO D2 held across an EN pulse (a stuck app).
// Or, on a bodged board on the 1.18/1.19 layout (c6_is_bodged), without the flasher:
//   C6_VIA_ROM       the IO9 strap into the C6's ROM downloader; the front end into
//                    huge_app's app0 (c6_flash_huge_app), as firmware 1.18/1.19 did.
// The link is closed on return; 0 once the new front end has been booted.
constexpr int kRomEntries = 4;
enum C6Via { C6_VIA_FLASHER, C6_VIA_COMMAND, C6_VIA_STRAP, C6_VIA_ROM };
static int c6_update_with_block(C6Via via);
static int c6_update(C6Via via) {
  const int rc = c6_update_with_block(via);
  if (c6dfu_nvs_get_u32("cut") == 0) unpack_block_drop();  // the C6 was left as it was
  return rc;
}
static int c6_update_with_block(C6Via via) {
  if (!c6_bundle_app_sha(carried_bundle())) {
    printf("[link] no C6 front end on this P4: not updating the C6\n");
    return C6DFU_R_BUNDLE;
  }
  remember_front_end();
  bool previous = false;
  const C6Bundle bundle = bundle_to_install(&previous);
  if (!bundle.data) return C6_UPDATE_LATER;
  if (!unpack_block_take(c6_unpack_need(bundle) + kUnpackSpare)) return C6_UPDATE_NO_ROOM;
  if (via == C6_VIA_ROM) {
    g_up = false;
    sdio_close();
    const size_t free0 = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    // The link's idle receive buffer is the bounce buffer (no internal allocation mid-boot).
    // The wire is remembered as soon as the ROM answers, before anything is written, so a
    // write a power cut tears is done again at the next boot.
    // One entry into the ROM isn't proof: a rig board with the wire got in 9 times out of 13
    // (#2302). Nothing is written before it answers, so a miss only costs its 4 s.
    int rc = C6_FLASH_NO_CARD;
    g_rom_entries = 0;
    for (int entry = 1; entry <= kRomEntries && c6_flash_no_downloader(rc); entry++) {
      rc = c6_flash_huge_app(kWaveshareP4Wifi6Bodged, bundle, printf, g_rx_wire, kStreamCap,
                             c6_rom_write_begins);
      const uint32_t what = !c6_flash_no_downloader(rc) ? (rc == -1 || rc == -2 ? 6 : 1) : (uint32_t)(C6_FLASH_NO_CARD - rc) + 2;
      g_rom_entries = g_rom_entries << 4 | what;
      printf("[link] C6 ROM through IO9, entry %d of %d: %s (%d)\n", entry, kRomEntries,
             what == 1 ? "it answered" : "no answer", rc);
    }
    rom_entries_keep();
    if (rc == C6_FLASH_WRONG_LAYOUT) c6dfu_nvs_set_u32("cut", 0);  // nothing was written
    // Nothing was written before the ROM answered: a miss isn't a failed install.
    if (!c6_flash_no_downloader(rc) && rc != C6_FLASH_WRONG_LAYOUT) note_install(rc, previous);
    g_stream_len = 0;
    if (c6_flash_no_downloader(rc)) printf("[link] no ROM downloader through IO9: this board has no wire\n");
    printf("[link] C6 update through the ROM %s (%d); internal RAM free %u -> %u\n", rc == 0 ? "done" : "failed", rc,
           (unsigned)free0, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    return rc;
  }
  // Told to restart into its flasher, or strapped into it, the C6 stays there until a front end
  // is written: a cut from here on leaves the lamp without its radio.
  c6_write_begins();
  if (via == C6_VIA_COMMAND && g_essl) {
    // send_msg sends nothing on a link that isn't up, and a front end about to be replaced
    // never got that far (rig-5 board B: the command was silently dropped).
    g_up = true;
    send_link(LK_OP_DFU, nullptr, 0);
    vTaskDelay(pdMS_TO_TICKS(300));  // the front end erases otadata and restarts
  }
  g_up = false;
  sdio_close();
  if (via == C6_VIA_STRAP) {
    printf("[link] no front end: holding the SDIO D2 strap across a C6 reset (its flasher)\n");
    c6dfu_strap_reset(kWaveshareP4Wifi6);
  }
  // The link's buffers (internal DMA, idle while the link is down) are the update's SDIO
  // buffers: no internal allocation in the middle of boot, which fragmented internal RAM on
  // big fixtures (firmware-v1.19.0: a 1620-LED lamp's first boot after the update could not
  // create the tracker's queue).
  const size_t free0 = heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
               big0 = heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  c6dfu_lend_buffers(g_tx_wire, LK_HEADER + LK_MTU, g_rx_wire, kStreamCap);
  C6DfuInfo info = {};
  int rc = c6dfu_open(kWaveshareP4Wifi6, 10000, &info, printf);
  if (rc == 0) {
    rc = c6dfu_install(bundle, printf);
    note_install(rc, previous);
  }
  if (rc) {
    c6dfu_close();
    printf("[link] C6 update failed (%d)\n", rc);
  }
  c6dfu_lend_buffers(nullptr, 0, nullptr, 0);
  g_stream_len = 0;  // the update used the receive buffer
  printf("[link] internal RAM around the C6 update: free %u -> %u, largest block %u -> %u\n", (unsigned)free0,
         (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)big0,
         (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
  return rc;
}

// An older front end (no LK_FE_DFU) runs another image than this P4 carries: update it the
// way this board allows, from the running lamp (front_end_update_poll): the search alone takes
// up to about 30 s, and in setup() the lamp would stay dark for it. The link is down on return.
static bool c6_older_has_a_try(const uint8_t *want) {
  return c6_is_bodged() || older_tries(pair_key(sha4(g_c6_sha), want)) < kOlderTries;
}
static void c6_update_older(const uint8_t *want) {
  if (c6_is_bodged()) {
    // Every release, as 1.18/1.19 did: the ROM path is always there on these boards.
    if (c6_update(C6_VIA_ROM) != C6_FLASH_WRONG_LAYOUT) return;
    // The wire, but not huge_app (a bodged board c6migrate moved onto ours): its flasher.
  }
  const uint32_t key = pair_key(sha4(g_c6_sha), want);
  const uint8_t tries = older_tries(key);
  if (tries >= kOlderTries) return;
  older_mark_try(key, tries + 1);  // before trying: resets in the middle can't make an endless loop
  printf("[link] C6 runs an older front end %02x%02x%02x%02x (no LK_FE_DFU), this P4 carries %02x%02x%02x%02x:\n"
         "[link] looking for a way to update it (its flasher, then the IO9 wire)\n",
         g_c6_sha[0], g_c6_sha[1], g_c6_sha[2], g_c6_sha[3], want[0], want[1], want[2], want[3]);
  // Our layout, with a front end from before the flasher's command (its boot hook still
  // takes the SDIO D2 strap): the flasher, as for a stuck front end.
  if (c6_update(C6_VIA_STRAP) == 0) return;
  // 1.18/1.19's layout (huge_app): only the C6's ROM downloader, through the IO9 wire.
  if (c6_is_bodged()) return;
  // Searched to the end and no wire: done with this pair. Entries missed on a board with the
  // wire look the same, but four in a row are rare. A search cut off keeps its other tries.
  if (c6_flash_no_downloader(c6_update(C6_VIA_ROM))) older_mark_try(key, kOlderNoWayIn);
}
static bool c6_usb_only(const uint8_t *want) {
  return !(g_c6_features & (LK_FE_DFU | LK_FE_FLASHER)) && !c6_is_ours() && !c6_is_bodged() &&
         older_tries(pair_key(sha4(g_c6_sha), want)) == kOlderNoWayIn;
}
// The front end that runs carries the lamp until this moment (0: nothing to update).
static int64_t g_fe_due_us = 0;
// From then on it still waits: for this P4 image's confirmation, for people and for rules.
static bool g_fe_waits = false;
constexpr int64_t kOlderDelayUs = 45 * 1000 * 1000;  // its Wi-Fi has joined or given up by then
// The search had to wait for a user at the last start ("older_w"): at this one it doesn't.
static bool g_older_waited = false;
constexpr uint32_t kOlderQuietMs = 90 * 1000;  // no schedule rule in this time: it would be late
// The C6 was in its flasher at the start, or silent on a board this P4 may recover.
static bool g_recover_now = false, g_in_flasher_at_start = false;

// A front end other than the carried one answers: use it, and plan its update. The C6 is
// written from netstack_loop, never from setup(): the lamp shows its effect meanwhile.
static void plan_front_end_update(const uint8_t *want, bool dfu_capable) {
  const int64_t now = esp_timer_get_time();
  const char *how = nullptr;
  if (gave_up_on(g_c6_sha, want)) {
    printf("[link] this P4's front end didn't run on this C6: staying on the previous one until the next update\n");
  } else if (dfu_capable && (!ota_app_pending() || rollback_knows_flasher())) {
    // At once, also on trial: the new image proves itself with its own front end, and the
    // one a rollback brings back finds the flasher and writes its own again.
    g_fe_due_us = now;
    g_fe_waits = false;
    how = "updating it now";
  } else if (dfu_capable || c6_older_has_a_try(want)) {
    // On trial, over a release from before the flasher (1.19.3 or older): power lost while the
    // C6 is written would bring that one back, and it takes the flasher for a front end: no
    // radio until someone comes with a cable. So this image is confirmed first.
    g_fe_due_us = now + kOlderDelayUs;
    g_fe_waits = true;
    g_older_waited = c6dfu_nvs_get_u8("older_w") != 0;
    lm_link_frontend_update_due(true);
    how = "updating it once this image is confirmed and nobody is connected";
  }
  if (how) {
    printf("[link] C6 runs image %02x%02x%02x%02x, this P4 carries %02x%02x%02x%02x: using it, and %s\n", g_c6_sha[0],
           g_c6_sha[1], g_c6_sha[2], g_c6_sha[3], want[0], want[1], want[2], want[3], how);
    return;
  }
  printf("[link] C6 runs an older front end %02x%02x%02x%02x, this P4 carries %02x%02x%02x%02x, and it can't be\n"
         "[link] updated from here (no flasher on its layout, no IO9 wire): using it as is. The app says so;\n"
         "[link] c6migrate updates it once over USB (docs/design/c6-sdio-dfu.md §5)\n",
         g_c6_sha[0], g_c6_sha[1], g_c6_sha[2], g_c6_sha[3], want[0], want[1], want[2], want[3]);
}

void netstack_prepare_restart(void) {}

// What the link still allocates at run time: its reassembly buffer (PSRAM) and its mutex. Its
// DMA buffers are static and its drivers allocate from the link's reserve (net_arena.h), so
// no LED count can take them. (Up to firmware 1.19.4 the buffers were taken after the LED
// buffers: 1024+1024 LEDs with Ethernet saved on left them nothing, and only a USB erase got
// such a lamp back; #1638 took them first.) What is missing is taken again on a later call.
bool link_reserve_buffers(void) {
  const auto take = [](uint8_t *&p, size_t n, uint32_t caps) {
    if (!p) p = static_cast<uint8_t *>(heap_caps_malloc(n, caps));
    return p != nullptr;
  };
  if (!g_tx_mux) g_tx_mux = xSemaphoreCreateMutex();
  const bool msg = take(g_msg, kMsgCap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  static bool looked = false;
  if (!looked) {
    looked = true;
    if (const uint32_t need = c6dfu_nvs_get_u32("cut")) {
      printf("[link] the last C6 update was cut off: its memory first\n");
      unpack_block_take(need);
    }
  }
  return g_tx_mux && msg;
}

void netstack_setup(void) {
  if (!link_reserve_buffers()) {
    printf("[link] out of memory: the C6 can't be reached; trying again\n");
    if (lm_incident_capture) lm_incident_capture(lm_incident::kAllocFail, "c6_link", (int32_t)kStreamCap, 0);
    return;
  }
  // The front end this P4 carries lives outside the app image (carried_bundle.h): find it
  // once, here, before anything compares or flashes the C6.
  carried_bundle_init();
  const uint8_t *want = c6_bundle_app_sha(carried_bundle());
  // Every boot, any C6 (as main did): a front end that a previous P4 run (another image,
  // a crash, a reflash) left mid-stream holds a full send queue and stale frames, and goes
  // silent once read (rig-5 board A); a reset is harmless to ESP-Hosted.
  c6_reset_normal(kWaveshareP4Wifi6);
  g_c6_sha_valid = false;
  if (sdio_open()) {
    // Its HELLO starts with its loop(), after its whole setup (BLE, the TLS key, the
    // netstack): give it time before deciding it runs something else.
    const int64_t t0 = esp_timer_get_time(), end = t0 + 15000 * 1000LL;
    while (!g_c6_sha_valid && esp_timer_get_time() < end) {
      sdio_rx();
      lm_link_waiting();
      vTaskDelay(pdMS_TO_TICKS(10));
    }
    if (g_c6_sha_valid) printf("[link] C6 HELLO after %u ms\n", (unsigned)((esp_timer_get_time() - t0) / 1000));
  }
  if (g_essl && !g_c6_sha_valid) {
    printf("[link] SDIO up but no HELLO from the C6 (rx %u B, %u frames, %u noise)\n", (unsigned)g_stats.rx_bytes,
           (unsigned)g_stats.rx_frames, (unsigned)g_stats.rx_noise);
  }
  const bool flasher = g_c6_sha_valid && (g_c6_features & LK_FE_FLASHER);
  const bool dfu_capable = g_c6_sha_valid && (g_c6_features & LK_FE_DFU);
  if (flasher || dfu_capable) c6_mark_ours();
  if (g_c6_sha_valid && !flasher) {
    g_up = true;
    c6_has_front_end();
    if (!want) {
      // No front end to install (carried_bundle logged why): use whatever answers.
      printf("[link] C6 front end up over SDIO, image %02x%02x%02x%02x; this P4 holds no front end to compare\n",
             g_c6_sha[0], g_c6_sha[1], g_c6_sha[2], g_c6_sha[3]);
    } else if (memcmp(g_c6_sha, want, 32) == 0) {
      printf("[link] C6 front end up over SDIO, image %02x%02x%02x%02x (matches)\n", want[0], want[1], want[2],
             want[3]);
    } else {
      plan_front_end_update(want, dfu_capable);
    }
    send_hello();
    return;
  }
  // In its flasher (a write a power cut tore, or one whose front end didn't start), or silent:
  // netstack_loop's first pass brings it back, with the effect running.
  sdio_close();
  g_in_flasher_at_start = flasher;
  g_recover_now = want && (c6_is_ours() || c6_is_bodged());
  if (!c6_is_ours() && !c6_is_bodged()) {
    printf("[link] no front end on SDIO, and this C6 was never ours (a factory ESP-Hosted C6?): leaving it\n"
           "[link] alone. Migrate it once with c6migrate's C6 MIGRATE (docs/design/c6-sdio-dfu.md §5)\n");
  }
  printf("[link] the C6 front end isn't answering yet: retrying with backoff\n");
}

// The front end can come up late (its first boot generates its TLS key), or come back
// after the link was lost: keep looking. Misses back off (5 s, 10 s, 20 s ... 5 min). On a
// C6 of ours every third one resets it first (a wedged SDIO slave comes back) and every
// sixth one recovers it through the flasher (the D2 strap: a front end that hangs in boot),
// never more often than the backoff allows. A C6 that isn't ours is only ever looked at.
static bool g_after_update = false;
static void sdio_retry() {
  static int64_t next = 0;
  static int misses = 0;
  static int64_t backoff_us = 5 * 1000 * 1000;
  const int64_t now = esp_timer_get_time();
  if (now < next) return;
  next = now + backoff_us;
  g_c6_sha_valid = false;
  ++misses;
  // No room to unpack the front end: the same again in 30 s, whatever the backoff has grown to.
  // The lights run on meanwhile (the render task).
  const auto no_room = [&](int rc) {
    if (rc != C6_UPDATE_NO_ROOM) return false;
    g_recover_now = true;
    next = esp_timer_get_time() + kUnpackRetryUs;
    return true;
  };
  const bool in_a_row = installs_in_a_row();
  const int recover_every = in_a_row ? 3 : 6;
  if (g_recover_now) {
    // Once, right after the start: what the start found.
    g_recover_now = false;
    printf("[link] %s: bringing the front end back\n",
           g_in_flasher_at_start ? "the C6 is in its flasher" : "no front end on SDIO");
    const int rc = c6_update(g_in_flasher_at_start ? C6_VIA_FLASHER : c6_is_ours() ? C6_VIA_STRAP : C6_VIA_ROM);
    if (no_room(rc)) return;
    g_after_update |= rc == 0;
  } else if (c6_is_ours() && misses % recover_every == 0) {
    printf("[link] front end still not answering: recovering the C6 through its flasher\n");
    const int rc = c6_update(C6_VIA_STRAP);
    if (no_room(rc)) return;
    g_after_update |= rc == 0;
  } else if (!c6_is_ours() && c6_is_bodged() && misses % recover_every == 0) {
    printf("[link] front end still not answering: writing it again through the ROM (IO9)\n");
    const int rc = c6_update(C6_VIA_ROM);
    if (no_room(rc)) return;
    g_after_update |= rc == 0;
  } else if ((c6_is_ours() || c6_is_bodged()) && misses % 3 == 0) {
    printf("[link] front end still not answering: resetting the C6\n");
    c6_reset_normal(kWaveshareP4Wifi6);
  }
  if (!in_a_row && misses % 3 == 0 && backoff_us < 300LL * 1000 * 1000) backoff_us *= 2;
  // After an older front end's update, as at boot: a new one takes seconds to say HELLO, and
  // a reset before it has proved itself would send it back to the flasher.
  const bool patient = g_after_update;
  g_after_update = false;
  if (!(patient ? sdio_open() : sdio_open(500))) return;
  const int64_t end = esp_timer_get_time() + (patient ? 15000 : 1000) * 1000LL;
  while (!g_c6_sha_valid && esp_timer_get_time() < end) {
    sdio_rx();
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  if (g_c6_sha_valid && (g_c6_features & LK_FE_FLASHER)) {
    c6_mark_ours();
    // rollback_knows_flasher() (carried_bundle.cpp) looks for this line's text in an app slot.
    printf("[link] the C6 is in its flasher: installing the front end\n");
    const int rc = c6_update(C6_VIA_FLASHER);
    if (rc == 0) {
      g_after_update = true;
      next = esp_timer_get_time();  // look for the new front end's HELLO right away
    } else {
      if (no_room(rc)) g_in_flasher_at_start = true;
      sdio_close();
    }
  } else if (g_c6_sha_valid) {
    g_up = true;
    c6_has_front_end();
    misses = 0;
    backoff_us = 5 * 1000 * 1000;
    printf("[link] C6 front end up over SDIO (image %02x%02x%02x%02x)\n", g_c6_sha[0], g_c6_sha[1], g_c6_sha[2],
           g_c6_sha[3]);
    send_hello();
  } else {
    printf("[link] SDIO up but no HELLO from the C6 (rx %u B)\n", (unsigned)g_stats.rx_bytes);
    sdio_close();
  }
}

bool netstack_service_due(void) {
  if (!g_up) return true;  // the retry below
  const int64_t now = esp_timer_get_time();
  return now - g_polled_us >= 1000 || now - g_hb_sent_us >= kHeartbeatUs;
}

// The P4's USB console (the SDIO build; the UART build's UART0 carries the link). Lines
// for what the front end owns go there (LK_OP_CONSOLE): "MESH …" (the mesh runs on the C6:
// MESH LEAVE is how a P4 lamp leaves a mesh without the admin key) and "WIFI …". The rest
// ("kiosk off", "POWER …") are the player's own (main.cpp netstack_console_hook).
static void poll_console() {
  static char line[128];
  static uint8_t n = 0;
  static bool ready = false;
  if (!ready) {
    // UART0 is the console behind the board's USB serial chip. Read it through the UART
    // driver (installed RX-only here if nothing installed it: TX stays the console's).
    ready = true;
    const bool had = uart_is_driver_installed(UART_NUM_0);
    const bool ok = had || uart_driver_install(UART_NUM_0, 512, 0, 0, nullptr, 0) == ESP_OK;
    // The ROM console only routes TX: give UART0 its RX pin (the one esptool talks to).
    const bool pin = uart_set_pin(UART_NUM_0, UART_PIN_NO_CHANGE, U0RXD_GPIO_NUM, UART_PIN_NO_CHANGE,
                                  UART_PIN_NO_CHANGE) == ESP_OK;
    printf("[link] console input on UART0 (rx gpio %d): %s%s\n", (int)U0RXD_GPIO_NUM,
           had ? "driver already installed" : ok ? "driver installed" : "driver FAILED", pin ? "" : ", rx pin FAILED");
  }
  uint8_t buf[64];
  for (;;) {
    const int got = uart_read_bytes(UART_NUM_0, buf, sizeof buf, 0);
    if (got <= 0) break;
    for (int k = 0; k < got; k++) {
      const int c = buf[k];
      // A reset glitches the line (a stray byte at boot): control bytes never start a command.
      if (c < 0x20 && c != '\n' && c != '\r') continue;
      if (c != '\n' && c != '\r') {
        if (n < sizeof line - 1) {
          line[n++] = (char)c;
        } else {
          n = 0;  // an oversized line: dropped
        }
        continue;
      }
      if (n == 0) continue;
      line[n] = '\0';
      if (strncmp(line, "MESH ", 5) == 0 || strncmp(line, "WIFI ", 5) == 0) {
        if (g_up) {
          uint8_t p[1 + sizeof line];
          p[0] = LK_OP_CONSOLE;
          memcpy(p + 1, line, n);
          send_msg(LK_LINK, 0, p, 1 + n);
          printf("[link] console -> front end: %s\n", line);
        } else {
          printf("[link] console: the front end is down; '%s' not sent\n", line);
        }
      } else {
        netstack_console_hook(line, n);
      }
      n = 0;
    }
  }
}

// Replace the front end that runs, from the running lamp: its effect stays on. One that takes
// LK_OP_DFU usually goes at the first pass. Otherwise it waits until this P4 image is confirmed
// (so a power cut in the update can't roll the P4 back too), no firmware upload is under way,
// nobody is connected and no schedule rule is about to fire. If it never came to that, the
// next start doesn't wait for people to leave: a kiosk's phone may never disconnect. The lamp
// is off the network until the new front end has joined. True when it ran: the link is down,
// and sdio_retry looks for what answers now.
static bool front_end_update_poll(int64_t now) {
  if (g_fe_due_us == 0 || now < g_fe_due_us) return false;
  if (g_fe_waits && !ota_app_idle()) return false;
  if (g_fe_waits && !g_older_waited) {
    if (g_open_srcs != 0) {
      static bool noted = false;
      if (!noted) c6dfu_nvs_set_u8("older_w", 1);
      noted = true;
      return false;
    }
    if (!lm_link_schedule_quiet(kOlderQuietMs)) return false;
  }
  if (!g_c6_sha_valid) return false;  // the link is being opened again: what runs now?
  if (!unpack_block_take(c6_unpack_need(carried_bundle()) + kUnpackSpare)) {
    g_fe_due_us = now + kUnpackRetryUs;  // the front end that runs keeps the link
    return false;
  }
  g_fe_due_us = 0;
  lm_link_frontend_update_due(false);
  if (c6dfu_nvs_get_u8("older_w")) c6dfu_nvs_set_u8("older_w", 0);
  uint8_t want[32];
  const uint8_t *sha = c6_bundle_app_sha(carried_bundle());
  if (!sha) {
    unpack_block_drop();
    return false;
  }
  memcpy(want, sha, sizeof want);
  const int64_t t0 = esp_timer_get_time();
  const bool command = (g_c6_features & LK_FE_DFU) != 0;
  if (command) {
    g_after_update = c6_update(C6_VIA_COMMAND) == 0;
  } else {
    xSemaphoreTake(g_tx_mux, portMAX_DELAY);
    g_up = false;
    sdio_close();
    xSemaphoreGive(g_tx_mux);
    c6_update_older(want);
    g_after_update = true;
  }
  if (c6dfu_nvs_get_u32("cut") == 0) unpack_block_drop();
  g_host_seen_us = 0;
  g_session = 0;
  drop_all_srcs();
  g_stream_len = 0;
  printf("[link] updating the front end took %u ms\n", (unsigned)((esp_timer_get_time() - t0) / 1000));
  return true;
}

// HITL: the next netstack_loop pass tears the link down and resets the C6, the path a lost
// link takes (console "LINK RESET").
void link_force_c6_reset(void) { g_force_c6_reset = true; }

void netstack_loop(void) {
  poll_console();
  if (!g_up) {
    if (link_reserve_buffers()) sdio_retry();
    return;
  }
  const int64_t now = esp_timer_get_time();
  // Back from a stall of our own: what the front end queued meanwhile is read before its
  // silence is judged, and the silence counts from now.
  if (g_polled_us != 0 && now - g_polled_us > kSelfStallUs) g_back_us = now;
  g_polled_us = now;
  if (front_end_update_poll(now)) return;
  front_end_proven(now);
  sdio_rx();
  if (now - g_hb_sent_us >= kHeartbeatUs) {
    g_hb_sent_us = now;
    send_heartbeat();
  }
  if (!host_alive(now)) {
    g_session = 0;
    drop_all_srcs();  // every session is gone with the front end
  }
  apply_timebase();
  poll_staged();
  heartbeat_if_unlock_changed();
  // The front end heartbeats every 100 ms. Silent this long, the link is gone: the C6
  // restarted, or its SDIO slave stopped answering (sdmmc timeouts). Say so, tear it down
  // and let sdio_retry bring it back, instead of polling a dead card forever. Silent while
  // the bus still answers is a front end that runs but is blocked: kWedgedUs.
  const int64_t heard = g_host_seen_us > g_back_us ? g_host_seen_us : g_back_us;
  const bool forced = g_force_c6_reset;
  g_force_c6_reset = false;
  if (g_host_seen_us != 0 && (forced || now - heard > kLinkLostUs)) {
    const bool bus_errors = g_stats.bus_err != g_err_at_seen;
    if (!forced && !bus_errors && now - heard < kWedgedUs) {
      if (!g_quiet_logged) {
        g_quiet_logged = true;
        printf("[link] front end quiet for %lld ms, its SDIO slave still answers: keeping the link\n",
               (long long)((now - heard) / 1000));
      }
      return;
    }
    // Reopening against a slave that kept running desynchronises the link (kWedgedUs): reset
    // the C6 first when it never left the bus, or when the last reopen didn't take.
    const bool flapping = g_relinked_us != 0 && now - g_relinked_us < kFlapUs;
    const bool reset = forced || (c6_is_ours() && (!bus_errors || flapping));
    printf("[link] front end silent for %lld ms (%u SDIO errors, %u bus): reopening the link%s\n",
           (long long)((now - heard) / 1000), (unsigned)g_stats.sdio_err, (unsigned)(g_stats.bus_err - g_err_at_seen),
           reset ? ", resetting the C6" : "");
    xSemaphoreTake(g_tx_mux, portMAX_DELAY);
    g_up = false;
    sdio_close();
    xSemaphoreGive(g_tx_mux);
    g_host_seen_us = 0;
    g_session = 0;
    g_stream_len = 0;
    g_quiet_logged = false;
    g_stats.relinks++;
    g_relinked_us = now;
    if (reset) {
      g_stats.c6_resets++;
      c6_reset_normal(kWaveshareP4Wifi6);
    }
    return;
  }
}

bool netstack_ws_send(uint8_t *data, size_t len) {
  if (!netstack_ws_open()) return false;
  send_msg(LK_PUSH, g_session, data, len);
  return true;
}

bool netstack_ws_open(void) { return g_up && g_session != 0 && host_alive(esp_timer_get_time()); }

// main.cpp's kiosk poll (LM_LINK): the open front-end sessions as kiosk connections (bit
// src), and a kiosk status push to the session that is connection `src`.
extern "C" uint32_t link_kiosk_conns(void) { return host_alive(esp_timer_get_time()) ? g_open_srcs : 0; }
extern "C" bool link_push_src(uint8_t src, const uint8_t *data, size_t len) {
  if (!g_up || src >= kSrcs || !(link_kiosk_conns() & (1u << src))) return false;
  send_msg(LK_PUSH, g_src_session[src], data, len);
  return true;
}

// The mesh is the C6's, which may still be starting: count until it says it knows no way out.
extern "C" bool lm_mesh_way_out_wanted() { return !g_c6_sha_valid || (g_c6_features & LK_FE_WAY_OUT); }
// The mesh runs on the C6: it gets the open way out as a console line (false: link down, ask
// again).
extern "C" bool lm_mesh_way_out(uint32_t ms) {
  if (!g_up) return false;
  char p[32];
  p[0] = LK_OP_CONSOLE;
  const int n = snprintf(p + 1, sizeof p - 1, "MESH WAYOUT %lu", (unsigned long)ms);
  send_msg(LK_LINK, 0, reinterpret_cast<uint8_t *>(p), 1 + n);
  return true;
}

// The render task loads a staged shared effect (main.cpp, SCHED_STAGED_DUE) through this, on
// a stack deep enough for a load. Without one (nothing was ever staged) it runs in place.
extern "C" uint32_t lm_mesh_on_tick_stack(uint32_t (*fn)(void)) {
  taskENTER_CRITICAL(&g_load_mux);
  uint8_t *s = g_load_stack;
  g_load_busy = s != nullptr;
  taskEXIT_CRITICAL(&g_load_mux);
  if (!s) return fn();  // (dropped only with nothing staged: nothing to load)
  g_load_fn = fn;
  esp_execute_shared_stack_function(g_load_lock, s, kLoadStack, load_trampoline);
  const uint32_t ret = g_load_ret;
  taskENTER_CRITICAL(&g_load_mux);
  g_load_busy = false;
  taskEXIT_CRITICAL(&g_load_mux);
  return ret;
}

bool link_had_front_end(void) { return c6_is_ours() || c6_is_bodged(); }
bool link_front_end_up(void) { return g_up && host_alive(esp_timer_get_time()); }

// The OTA health check (ota_p4.cpp): the link is up to a front end running the image this
// P4 carries: the ELF SHA-256 in the C6's HELLO.
bool link_c6_current() {
  const uint8_t *want = c6_bundle_app_sha(carried_bundle());
  return g_up && g_c6_sha_valid && want && memcmp(g_c6_sha, want, 32) == 0;
}

// The link to the front end for the OTA health check (p4_health.h): a fresh image is
// healthy with the link up to any front end that speaks this link protocol, so a C6 that
// didn't take the reflash (it is retried every boot) no longer rolls the P4 back.
p4h::LinkView link_c6_view() {
  return {g_up, host_alive(esp_timer_get_time()), g_up && g_c6_sha_valid && g_c6_link_ver == LK_VERSION,
          link_c6_current()};
}

// The C6 is known to be on 1.18/1.19's layout, without the flasher: the board has the IO9 wire
// and the front end answering now has no flasher to restart into. Anything else, a silent C6
// too, counts as the new layout (ota_p4.cpp: which firmware this lamp may go back to).
bool link_c6_layout_old() {
  return !c6_is_ours() && c6_is_bodged() && g_c6_sha_valid && !(g_c6_features & (LK_FE_DFU | LK_FE_FLASHER));
}

// The front end's image (the first 4 bytes of its ELF SHA-256) and this P4's, for the logs
// and the stats line. Zeros when it hasn't said.
void link_c6_images(uint8_t running[4], uint8_t carried[4]) {
  const uint8_t *want = c6_bundle_app_sha(carried_bundle());
  memset(running, 0, 4);
  memset(carried, 0, 4);
  if (g_c6_sha_valid) memcpy(running, g_c6_sha, 4);
  if (want) memcpy(carried, want, 4);
}

// The link is this player's network: "leased" while the host side is there.
bool netstack_creds_ready(void) { return true; }
bool netstack_leased(void) { return g_up && host_alive(esp_timer_get_time()); }
void netstack_restore_credentials(const char *, const char *) {}
uint32_t netstack_rekey_count(void) { return 0; }
void netstack_console_rx(uint32_t *bytes, uint32_t *lines) { *bytes = *lines = 0; }

// The last search's ROM entries, this start's or the last one's (read from NVS once).
static uint32_t c6dfu_rom_seen() {
  static bool read = false;
  if (!read && g_rom_entries == 0) g_rom_entries = c6dfu_nvs_get_u32("rom");
  read = true;
  return g_rom_entries;
}

int netstack_net_stats(char *buf, size_t cap) {
  return snprintf(buf, cap,
                  "link rx=%u/%uB noise=%u tx=%u/%uB msgs=%u big=%u host=%s session=%u open=%02x sdio_err=%u relinks=%u "
                  "c6resets=%u staged=%u late=%u refused=%u tb=%u/%u pings=%u torn=%u c6=%s c6rom=%x",
                  (unsigned)g_stats.rx_frames, (unsigned)g_stats.rx_bytes, (unsigned)g_stats.rx_noise,
                  (unsigned)g_stats.tx_frames, (unsigned)g_stats.tx_bytes, (unsigned)g_stats.dispatched,
                  (unsigned)g_stats.too_big, host_alive(esp_timer_get_time()) ? "up" : "down",
                  (unsigned)g_session, (unsigned)g_open_srcs, (unsigned)g_stats.sdio_err, (unsigned)g_stats.relinks,
                  (unsigned)g_stats.c6_resets, (unsigned)g_stats.staged, (unsigned)g_stats.stage_late, (unsigned)g_stats.stage_refused,
                  (unsigned)g_stats.tb_applied, (unsigned)g_tb_applied.seq, (unsigned)g_stats.time_pings,
                  (unsigned)g_stats.torn,
                  // The front end's image vs the one this P4 carries (stale: the reflash is
                  // retried at the next boot).
                  !g_c6_sha_valid ? "-" : link_c6_current() ? "current" : "stale", (unsigned)c6dfu_rom_seen());
}

void netstack_set_wifi_policy(const NetstackWifiPolicy *) {}
void netstack_wifi_rejoin(void) {}
void netstack_mdns_renamed(void) {}  // the C6 front end advertises the name
bool netstack_take_policy_change(NetstackWifiPolicy *) { return false; }
bool netstack_wifi_wants_network(void) { return false; }
// Live sessions get the loop at render's priority, as on the C6 (main.cpp loop()).
bool netstack_data_plane_active(void) { return netstack_ws_open(); }
void netstack_set_unseen_base(uint32_t) {}
void netstack_wifi_status(NetstackWifiStatus *out) {
  memset(out, 0, sizeof *out);
  out->state = 0;
}
__attribute__((weak)) void netstack_console_hook(const char *, size_t) {}
