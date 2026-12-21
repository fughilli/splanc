// improv_ble_netstack — the improv_ble.h interface backed by the HEAPLESS BLE host
// (firmware/blehost ns_ble_* + firmware/netstack ble/gatt/hci/improv), driving only
// the vendor radio *controller* over its native ble_hci_trans HCI transport. No
// Bluedroid host stack: the GAP/GATT/ATT/Improv state machine is all in the
// no_std netstack, so BLE onboarding costs no heap churn — the RAM (and freedom
// from fragmentation) that lets the heapless TLS server accept many connections
// instead of wedging after the first. Compiled into the LM_NETSTACK build in place
// of improv_ble.cpp (the Bluedroid backend the vendor build keeps).
//
// Threading: the controller's on_evt/on_acl callbacks fill a byte ring from the
// controller task; every ns_ble_* call runs on the app/transport loop via
// improv_ble_poll(), so the heapless host state is single-threaded (no locks).

#include "firmware/player_app/improv_ble.h"
#include "firmware/player_app/ble_address.h"
#include "firmware/player_app/ble_retire.h"

#include <Arduino.h>

#include <cstdlib>
#include <cstring>

#include "esp_bt.h"
#include "esp_mac.h"
#include "esp_timer.h"
#include "firmware/player_app/serial_log.h"

extern "C" {
#if !defined(LM_CHIP_ESP32C3)
// The controller's coex config (DPC): +20 = the connection PTI table, indexed
// [role(1 = peripheral) * 2 + level(connsm+485: 1 while an LLCP is running)]
// (r_ble_lll_conn_coex_dpc_process); the event's PTI goes to the hardware sched item.
extern const uint8_t *bt_rf_coex_cfg_p;
#endif
// Heapless BLE host FFI (firmware/blehost/ble_ffi.rs).
void ns_ble_setup();
uint32_t ns_ble_poll_cmd(uint8_t *out, uint32_t cap);
uint32_t ns_ble_on_hci(const uint8_t *pkt, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns_ble_disconnect(uint8_t *out, uint32_t cap);
uint32_t ns_ble_supervision_timeout_req(uint32_t timeout_10ms, uint8_t *out, uint32_t cap);
uint32_t ns_ble_state();
uint32_t ns_ble_conn_interval();
void ns_ble_link_info(uint16_t *out);  // 8 values (see ble_ffi.rs)
uint32_t ns_ble_player_credit_poll(uint8_t *out, uint32_t cap);
uint32_t ns_ble_player_activity();
uint32_t ns_ble_conn_interval_req(uint32_t mode, uint8_t *out, uint32_t cap);
uint32_t ns_ble_take_conn_param_result();
void ns_ble_request_2m();
uint32_t ns_ble_poll_notify(uint8_t *out, uint32_t cap);
// Player-protocol transport (the second GATT service): take a reassembled
// inbound frame, notify a reply back (chunked), flush queued TX chunks.
uint32_t ns_ble_player_take_frame(uint8_t *out, uint32_t cap);
void ns_ble_player_notify(const uint8_t *data, uint32_t len);
uint32_t ns_ble_player_poll_notify(uint8_t *out, uint32_t cap);
uint32_t ns_ble_take_wifi(uint8_t *ssid, uint32_t ssid_cap, uint8_t *pass, uint32_t pass_cap);
uint32_t ns_ble_take_identify();
void ns_ble_provision_result(uint32_t ok, const uint8_t *url, uint32_t url_len);
void ns_ble_provision_fail(uint32_t reason);
void ns_ble_report_delivered();
void ns_ble_set_name(const uint8_t *name, uint32_t len);
void ns_ble_set_kiosk(uint8_t flags);
void ns_ble_set_addr(const uint8_t *mac);

// Vendor controller low-level HCI transport (the NimBLE ble_hci_trans API). The
// controller owns only the radio link. The exact symbol names differ per SoC:
//   ESP32-C6: the controller lives in ROM and exports the transport UNDER r_-prefixed
//             names (r_ble_hci_trans_* / r_os_mbuf_*) from libble_app.a.
//   ESP32-C3: the controller ships in libbt.a and exports the SAME NimBLE transport
//             ABI UN-prefixed (ble_hci_trans_* / os_mbuf_*), and replaces the flat
//             per-type buf_alloc/free with the newer ble_transport_alloc_cmd/free pool.
// The state machine below is written against the r_-prefixed C6 names; for the C3 we
// declare the un-prefixed controller symbols and present them under the r_ names via
// thin inline shims, so the call sites are chip-agnostic. LM_CHIP_ESP32C3 is defined
// by the BUILD for the esp32c3 firmware target.
typedef int ble_hci_trans_rx_cmd_fn(uint8_t *cmd, void *arg);
typedef int ble_hci_trans_rx_acl_fn(void *om, void *arg);
#if defined(LM_CHIP_ESP32C3)
// C3 controller (libbt.a): stock NimBLE transport ABI, un-prefixed.
void ble_hci_trans_cfg_hs(ble_hci_trans_rx_cmd_fn *cmd_cb, void *cmd_arg,
                          ble_hci_trans_rx_acl_fn *acl_cb, void *acl_arg);
int ble_hci_trans_hs_cmd_tx(uint8_t *cmd);
int ble_hci_trans_hs_acl_tx(void *om);
void *ble_transport_alloc_cmd(void);  // returns a command flat-buffer from the pool
void ble_transport_free(void *buf);   // MP_RUNTIME_ALLOC=0 -> single-arg free
void *os_msys_get_pkthdr(uint16_t dlen, uint16_t user_hdr_len);
int os_mbuf_append(void *om, const void *data, uint16_t len);
int os_mbuf_copydata(const void *om, int off, int len, void *dst);
void os_mbuf_free_chain(void *om);
}  // extern "C"

// r_-prefixed facade over the C3 transport so the code below stays chip-agnostic.
static inline void r_ble_hci_trans_cfg_hs(ble_hci_trans_rx_cmd_fn *cmd_cb, void *cmd_arg,
                                          ble_hci_trans_rx_acl_fn *acl_cb, void *acl_arg) {
  ble_hci_trans_cfg_hs(cmd_cb, cmd_arg, acl_cb, acl_arg);
}
static inline int r_ble_hci_trans_hs_cmd_tx(uint8_t *cmd) { return ble_hci_trans_hs_cmd_tx(cmd); }
static inline int r_ble_hci_trans_hs_acl_tx(void *om) { return ble_hci_trans_hs_acl_tx(om); }
static inline uint8_t *r_ble_hci_trans_buf_alloc(int /*type*/) {
  return static_cast<uint8_t *>(ble_transport_alloc_cmd());
}
static inline void r_ble_hci_trans_buf_free(uint8_t *buf) { ble_transport_free(buf); }
static inline void *r_os_msys_get_pkthdr(uint16_t dlen, uint16_t user_hdr_len) {
  return os_msys_get_pkthdr(dlen, user_hdr_len);
}
static inline int r_os_mbuf_append(void *om, const void *data, uint16_t len) {
  return os_mbuf_append(om, data, len);
}
static inline int r_os_mbuf_copydata(const void *om, int off, int len, void *dst) {
  return os_mbuf_copydata(om, off, len, dst);
}
static inline void r_os_mbuf_free_chain(void *om) { os_mbuf_free_chain(om); }
#else
// C6 ROM controller (libble_app.a): r_-prefixed native HCI transport.
void r_ble_hci_trans_cfg_hs(ble_hci_trans_rx_cmd_fn *cmd_cb, void *cmd_arg,
                            ble_hci_trans_rx_acl_fn *acl_cb, void *acl_arg);
int r_ble_hci_trans_hs_cmd_tx(uint8_t *cmd);
int r_ble_hci_trans_hs_acl_tx(void *om);
uint8_t *r_ble_hci_trans_buf_alloc(int type);
void r_ble_hci_trans_buf_free(uint8_t *buf);
void *r_os_msys_get_pkthdr(uint16_t dlen, uint16_t user_hdr_len);
int r_os_mbuf_append(void *om, const void *data, uint16_t len);
int r_os_mbuf_copydata(const void *om, int off, int len, void *dst);
void r_os_mbuf_free_chain(void *om);
// The controller's connection state for a handle (struct ble_ll_conn_sm), or null.
void *r_ble_ll_conn_find_active_conn(uint8_t handle);
}  // extern "C"
#endif  // LM_CHIP_ESP32C3

#define BLE_HCI_TRANS_BUF_CMD 3  // NimBLE ble_hci_trans buffer type: command

namespace {

// Controller -> host HCI ring (filled in the controller callback context, drained
// by improv_ble_poll on the app loop — single-producer/single-consumer). Packed
// records [u16 len][H4 packet], not fixed slots: on a link at 27-octet LL PDUs one
// full-MTU ATT write arrives as ten small ACL fragments, which overflowed the old
// eight 268-byte slots (about the same RAM) whenever the loop was mid-frame. A len of
// kRingWrap (or fewer than 2 bytes left) sends the reader back to offset 0. Keep
// kRingBytes in step with ble_ffi.rs RING_BYTES (the upload credit window).
constexpr uint32_t kRingBytes = 2304;
constexpr uint16_t kRingWrap = 0xFFFF;
alignas(4) uint8_t s_rbuf[kRingBytes];
volatile uint32_t s_head = 0, s_tail = 0;  // byte offsets

// Producer: room for a record of `n` packet bytes; returns where the packet goes, or
// null (full). Commit with ring_commit.
uint8_t *ring_reserve(uint32_t n, uint32_t *at) {
  const uint32_t need = 2 + n;
  const uint32_t h = s_head, t = s_tail;
  if (h >= t) {
    if (kRingBytes - h >= need && (h + need) % kRingBytes != t) {
      *at = h;
      return s_rbuf + h + 2;
    }
    if (t > need) {  // wrap: the record goes at 0 (the head then stays short of the tail)
      if (kRingBytes - h >= 2) {
        s_rbuf[h] = kRingWrap & 0xff;
        s_rbuf[h + 1] = kRingWrap >> 8;
      }
      *at = 0;
      return s_rbuf + 2;
    }
    return nullptr;
  }
  if (t - h > need) {
    *at = h;
    return s_rbuf + h + 2;
  }
  return nullptr;
}

void ring_commit(uint32_t at, uint32_t n) {
  s_rbuf[at] = n & 0xff;
  s_rbuf[at + 1] = n >> 8;
  __atomic_signal_fence(__ATOMIC_SEQ_CST);
  s_head = (at + 2 + n) % kRingBytes;
}
// Controller -> host packets lost because the ring was full (telemetry: an inbound ATT
// write lost here is a corrupt upload stream).
volatile uint32_t g_ring_drops = 0;
bool g_up = false;
// Packets the host path dropped without a trace before (D-907 follow-up: a phone's GATT
// discovery stalled 7 s on a live link): controller->host events / ACL that found the
// ring full, and host->controller ACL (ATT responses, notifications) that got no mbuf or
// was refused. Logged by improv_ble_poll when they change.
volatile uint32_t g_drop_evt = 0, g_drop_acl_rx = 0;
uint32_t g_drop_acl_tx = 0;

// Controller -> host EVENT: raw [code][len][params...]; prepend the H4 EVT type and
// queue a copy, then hand the controller's buffer back.
// Outbound ACL accounting: packets handed to the controller vs packets it reports
// completed (Number Of Completed Packets = the central LL-acked them, i.e. received them).
// An Improv notification burst is "delivered" once the completed count passes the count
// at its send (the controller completes a link's packets in order).
volatile uint32_t g_acl_sent = 0, g_acl_done = 0;
uint32_t g_acl_flushed = 0;  // sent on links that dropped before acking them (no NOCP)

#if !defined(LM_CHIP_ESP32C3)
// ESP32-C6 controller bug (libble_app.a, r_ble_ll_ctrl_rx_chanmap_req): on an
// LL_CHANNEL_MAP_IND it counts the used channels of the connection's PENDING map
// (ble_ll_conn_sm +56) instead of the map it just received, and answers
// LL_REJECT_EXT_IND(0x01, 0x20 Unsupported LL Parameter Value) without applying
// the update when that count is < 2. A peripheral's pending map is never set (connection
// start fills only the in-use map at +51; the struct is zeroed), so every central's
// channel-map update is rejected and the C6 keeps hopping on the old map while
// the central switches. Phones re-map around Wi-Fi interference (AFH), so once a
// phone's map drops enough channels the two stop meeting and the link dies with a
// supervision timeout (0x08), the C6 still answering nothing for 6+ s while the
// phone transmits (captured over the air on the amd-rig SDR bench).
// Seed the pending map with the in-use one when the link comes up: the check then
// passes and the controller applies the central's map at its instant, as the spec
// requires. Offsets are this blob's (ble_ll_conn_hci_rd_chan_map reads +51; the
// update path copies +56 -> +51 at the instant; flag 0x800 = update scheduled).
constexpr uint32_t kConnSmChanMap = 51, kConnSmReqChanMap = 56, kConnSmChanMapSched = 0x800;

int used_chans(const uint8_t *m) {
  int n = 0;
  for (int i = 0; i < 5; i++) n += __builtin_popcount(i == 4 ? (m[i] & 0x1F) : m[i]);
  return n;
}

void seed_pending_chan_map(uint16_t handle) {
  uint8_t *sm = static_cast<uint8_t *>(r_ble_ll_conn_find_active_conn((uint8_t)handle));
  if (!sm) return;
  uint32_t flags;
  memcpy(&flags, sm, sizeof flags);
  if (flags & kConnSmChanMapSched) return;  // an update is already pending: leave it
  if (used_chans(sm + kConnSmReqChanMap) >= 2) return;
  if (used_chans(sm + kConnSmChanMap) < 2) return;  // not the layout we expect: don't touch
  memcpy(sm + kConnSmReqChanMap, sm + kConnSmChanMap, 5);
}
volatile uint16_t g_conn_handle = 0xFFFF;  // the live connection (for the map log)

// CONNECT_IND accounting (link-establishment diagnosis, D-907 first-connect 0x3E). The
// controller's LL task hands every advertising-channel PDU its radio ISR accepted to
// r_ble_ll_adv_rx_pkt_in (type 5 = CONNECT_IND addressed to us), which starts the
// peripheral side in r_ble_ll_conn_slave_start (non-zero = connection created). Both are
// cross-object calls in libble_app.a, wrapped at link time (BUILD: --wrap). A phone that
// reports 0x3E with no CONNECT_IND counted here never reached our LL; one counted but not
// started was rejected by the controller (its LLData is kept for the log).
volatile uint32_t g_ci_rx = 0, g_ci_started = 0;
volatile int64_t g_ci_started_us = 0;  // esp_timer time the last link started (LL task)
uint8_t g_ci_last[34];  // CONNECT_IND payload of the last one (InitA..Hop/SCA)
uint8_t g_ci_last_hdr = 0;  // its PDU header byte (bit 5 = ChSel: CSA #2)
volatile uint8_t g_ci_last_ok = 0;

#if defined(LM_BLE_TRACE)
// Per-connection-event RX accounting (D-907 residual: after Android's 7.5 ms update the
// C6 kept hearing the phone while the phone heard nothing from the C6). At every
// connection event's end the LLL reads the event's RX descriptor
// (r_ble_lll_conn_recycle_sch_item -> r_ble_lll_current_rx_info_get, a cross-object call
// wrapped at link time). Classes, from the event's RX descriptor (status word +12,
// header byte +28); the status bits are inferred, not documented:
//   '-' status 0xFFFFFF: no RX result for the event (the event did not run),
//   'x' status bit 0 (mask 0x17): the RX window closed without a good packet. A link
//       that never synced or lost the central shows only 'x' until its timeout.
//   '.' received, the central's SN advanced since our last good RX,
//   'r' received, the central's SN repeated: it is retransmitting (it did not take
//       our previous response).
// At 7.5 ms intervals every link shows alternating '-'/'r' (also with the DUT's Wi-Fi
// offline), so read the classes at short intervals with care.
// Kept as a run-length ring per link (plus interval changes) and dumped when it ends.
struct EvRun {
  uint8_t cls;     // '-', 'x', '.', 'r', or 'I' (interval change: n = new interval units)
  uint16_t n;
};
constexpr int kEvRuns = 48;
EvRun g_ev_runs[kEvRuns];
volatile uint32_t g_ev_head = 0;  // runs written (ring index = head % kEvRuns)
volatile uint32_t g_ev_cnt[4];    // per link: none, err, ok, rep
volatile uint32_t g_ev_link = 0;  // g_ci_started of the link being counted
uint8_t g_ev_last_sn = 0xFF;
volatile uint32_t g_ev_errbits = 0;  // OR of the 'x' events' RX status words (low byte)
// The last central connection update's transmit window (see __wrap_r_ble_ll_ctrl_rx_pdu).
volatile uint8_t g_upd_seen_ws = 0;
volatile uint16_t g_upd_seen_wo = 0, g_upd_itvl = 0, g_upd_inst = 0;
volatile uint32_t g_upd_count = 0;
uint32_t g_ev_last_iv = 0;
#endif  // LM_BLE_TRACE
#endif

int on_evt(uint8_t *evt, void *) {
#if !defined(LM_CHIP_ESP32C3)
  // LE Connection Complete (0x01) / Enhanced Connection Complete (0x0A / v2 0x29),
  // status 0: [0x3e][len][sub][status][handle lo][handle hi]...
  if (evt[0] == 0x3e && evt[1] >= 4 && (evt[2] == 0x01 || evt[2] == 0x0A || evt[2] == 0x29) &&
      evt[3] == 0) {
    const uint16_t h = (uint16_t)(evt[4] | (evt[5] << 8)) & 0x0FFF;
    seed_pending_chan_map(h);
    g_conn_handle = h;
  } else if (evt[0] == 0x05 && evt[1] >= 4) {  // Disconnection Complete
    g_conn_handle = 0xFFFF;
  }
#endif
  if (evt[0] == 0x13 && evt[1] >= 1) {  // Number Of Completed Packets
    uint8_t nh = evt[2];
    for (uint8_t i = 0; i < nh && 3 + 4 * i + 3 < (uint32_t)evt[1] + 2; i++)
      g_acl_done += (uint32_t)(evt[3 + 4 * i + 2] | (evt[3 + 4 * i + 3] << 8));
  }
  uint16_t n = (uint16_t)evt[1] + 2;
  uint32_t at;
  if (uint8_t *d = ring_reserve(n + 1, &at)) {
    d[0] = 0x04;  // H4 EVT
    memcpy(d + 1, evt, n);
    ring_commit(at, n + 1);
  } else {
    g_ring_drops++;
    g_drop_evt = g_drop_evt + 1;
  }
  r_ble_hci_trans_buf_free(evt);
  return 0;
}

// millis() of the last inbound ACL from the central. Each inbound ACL rides a connection
// event, so this is a hard phase anchor: the coex arbiter predicts future connection-event
// anchors as g_ble_last_acl_ms + n*interval and yields the radio to BLE only around them.
volatile uint32_t g_ble_last_acl_ms = 0;
// The same anchor in esp_timer microseconds: the arbiter's phase math needs sub-ms precision
// (a 48.75 ms interval rounded to 48 ms walks 0.75 ms per event off the real anchors).
volatile int64_t g_ble_last_acl_us = 0;

// Controller -> host ACL (connection data, e.g. an ATT request): copy the packet out
// of the mbuf chain, prepend the H4 ACL type, queue it, free the mbuf.
int on_acl(void *om, void *) {
  g_ble_last_acl_ms = millis();  // connection-event phase anchor for the coex arbiter
  g_ble_last_acl_us = esp_timer_get_time();
  uint8_t hdr[4];
  if (r_os_mbuf_copydata(om, 0, 4, hdr) != 0) {
    r_os_mbuf_free_chain(om);
    return 0;
  }
  uint16_t total = 4 + (uint16_t)(hdr[2] | (hdr[3] << 8));
  uint32_t at;
  uint8_t *d = total <= 268 ? ring_reserve((uint32_t)total + 1, &at) : nullptr;
  if (d != nullptr && r_os_mbuf_copydata(om, 0, total, d + 1) == 0) {
    d[0] = 0x02;  // H4 ACL
    ring_commit(at, (uint32_t)total + 1);
  } else {
    g_ring_drops++;
    g_drop_acl_rx = g_drop_acl_rx + 1;
  }
  r_os_mbuf_free_chain(om);
  return 0;
}

// Send a netstack HCI packet ([H4 type][payload]) to the controller.
void hci_send(const uint8_t *pkt, uint32_t n) {
  if (n < 2) return;
  if (pkt[0] == 0x01) {  // command
    uint8_t *buf = r_ble_hci_trans_buf_alloc(BLE_HCI_TRANS_BUF_CMD);
    if (!buf) return;
    memcpy(buf, pkt + 1, n - 1);
    r_ble_hci_trans_hs_cmd_tx(buf);
  } else if (pkt[0] == 0x02) {  // ACL (GATT response)
    // 16-byte user header: the controller's ACL-TX path reads/writes that ble_mbuf_hdr,
    // exactly as ble_hs_mbuf_gen_pkt allocates it — 0 corrupts the transmitted packet.
    void *om = r_os_msys_get_pkthdr(n - 1, 16);
    if (!om) {
      g_drop_acl_tx++;
      return;
    }
    if (r_os_mbuf_append(om, pkt + 1, n - 1) != 0) {
      r_os_mbuf_free_chain(om);
      g_drop_acl_tx++;
      return;
    }
    if (r_ble_hci_trans_hs_acl_tx(om) == 0) g_acl_sent++;
    else g_drop_acl_tx++;
  }
}

}  // namespace

void improv_ble_begin(const char *device_name, uint8_t /*initial_state*/) {
  // Bring up the vendor BLE *controller* (radio link only) and bind our receive
  // callbacks to its host-side transport, exactly as NimBLE would, then drive it.
  esp_bt_controller_mem_release(ESP_BT_MODE_CLASSIC_BT);
  esp_bt_controller_config_t cfg = BT_CONTROLLER_INIT_CONFIG_DEFAULT();
  esp_err_t e = esp_bt_controller_init(&cfg);
  e |= esp_bt_controller_enable(ESP_BT_MODE_BLE);
  r_ble_hci_trans_cfg_hs(on_evt, nullptr, on_acl, nullptr);

  ns_ble_setup();
  // Advertise the player's device name (so the provisioner's name scan + humans see
  // it) and a stable static-random address (top two bits set) so boards retain
  // distinct identities across provisioning retries.
  if (device_name && device_name[0]) {
    ns_ble_set_name(reinterpret_cast<const uint8_t *>(device_name), strlen(device_name));
  }
  // Derive a STABLE static-random address from the chip's factory MAC (efuse) so it's
  // identical across reboots — the provisioner resets the DUT between retries and
  // rescans for the same address, so a per-boot random one makes retries fail
  // ("no Improv device found"). Force the top two bits (static random) on the MSB.
  // The C6's raw default efuse MAC is EUI-64: reading it into six bytes
  // overruns the stack and truncates the unique suffix behind the inserted
  // FF:FE bytes. Request the six-byte BT interface address explicitly.
  uint8_t factory_mac[6];
  ESP_ERROR_CHECK(esp_read_mac(factory_mac, ESP_MAC_BT));
  uint8_t mac[6];
  ble_static_random_address(factory_mac, mac);
  ns_ble_set_addr(mac);

  uint8_t buf[64];
  uint32_t n = ns_ble_poll_cmd(buf, sizeof buf);  // kick off: HCI Reset
  hci_send(buf, n);
  g_up = true;

  // provision.py pins the scan to the MAC it reads off this exact line, so match its
  // format: `advertising "<name>" as AA:BB:CC:DD:EE:FF (Improv service ...)`.
  Log().printf(
      "[ble] advertising \"%s\" as %02x:%02x:%02x:%02x:%02x:%02x (Improv service, heapless "
      "controller=%d)\n",
      device_name ? device_name : "", mac[5], mac[4], mac[3], mac[2], mac[1], mac[0], (int)e);
}

// The Improv notifications in flight (improv_ble.h improv_ble_notify_hold).
volatile bool g_ntf_pending = false;
// Ends the link provisioning left behind if its central vanished (ble_retire.h).
ble_retire::Retire g_retire;
volatile uint32_t g_ntf_t0 = 0;
uint32_t g_ntf_mark = 0, g_ntf_ack_ms = 0;
bool g_ntf_ack_ready = false;

// The link's speed follows the player service (an upload, a visitor's taps): on the first
// RX write ask the central for a 7.5-15 ms interval (15-30 ms if it rejects that, as iOS
// does) and the 2M PHY; after kLinkIdleMs without writes go back to the 30-50 ms the link
// started with, which leaves Wi-Fi more of the shared radio. Provisioning never writes the
// player service, so the Wi-Fi join keeps the slow interval it needs.
static constexpr uint32_t kLinkIdleMs = 4000;
static void player_link_tune() {
  static int mode = 0;  // 0 slow, 1 fast, 2 fast (iOS rules)
  static bool asked_2m = false;
  static uint32_t seen = 0, seen_ms = 0;
  uint8_t buf[32];
  if (!improv_ble_central_connected()) {
    mode = 0;
    asked_2m = false;
    seen = ns_ble_player_activity();
    return;
  }
  const uint32_t now = millis();
  const uint32_t act = ns_ble_player_activity();
  const uint32_t res = ns_ble_take_conn_param_result();
  if (act != seen) {
    seen = act;
    seen_ms = now;
    if (mode == 0) {
      mode = 1;
      if (uint32_t n = ns_ble_conn_interval_req(1, buf, sizeof buf)) hci_send(buf, n);
      Log().printf("[t=%lu] [ble] player active: asking for a 7.5-15 ms interval\n", (unsigned long)now);
    }
    if (!asked_2m) {
      asked_2m = true;
      ns_ble_request_2m();
    }
  } else if (mode != 0 && now - seen_ms > kLinkIdleMs) {
    mode = 0;
    if (uint32_t n = ns_ble_conn_interval_req(0, buf, sizeof buf)) hci_send(buf, n);
    Log().printf("[t=%lu] [ble] player idle: back to a 30-50 ms interval\n", (unsigned long)now);
    return;
  }
  if (res == 2 && mode == 1) {
    mode = 2;
    if (uint32_t n = ns_ble_conn_interval_req(2, buf, sizeof buf)) hci_send(buf, n);
    Log().printf("[t=%lu] [ble] central rejected 7.5-15 ms: asking for 15-30 ms\n", (unsigned long)now);
  }
}

bool improv_ble_rx_pending() { return g_up && s_head != s_tail; }

void improv_ble_poll() {
  if (!g_up) return;
#if !defined(LM_CHIP_ESP32C3)
  {  // The link's data-channel map as the controller hops it: logged on change, so a
     // central's channel-map update shows up applied (or not) next to the drops.
    static uint8_t last[5];
    static uint16_t last_h = 0xFFFF;
    const uint16_t h = g_conn_handle;
    const uint8_t *sm =
        h != 0xFFFF ? static_cast<const uint8_t *>(r_ble_ll_conn_find_active_conn((uint8_t)h))
                    : nullptr;
    if (sm && (h != last_h || memcmp(last, sm + kConnSmChanMap, 5) != 0)) {
      memcpy(last, sm + kConnSmChanMap, 5);
      Log().printf("[t=%lu] [ble] chan map %02x%02x%02x%02x%02x (%d used)\n",
                   (unsigned long)millis(), last[0], last[1], last[2], last[3], last[4],
                   used_chans(last));
    }
    last_h = sm ? h : 0xFFFF;
#if defined(LM_BLE_TRACE)
    // The link's per-event RX record (see __wrap_r_ble_lll_current_rx_info_get), once it
    // has ended.
    static uint32_t dumped = 0;
    const uint32_t link = g_ev_link;
    if (!sm && link && link != dumped) {
      dumped = link;
      char runs[kEvRuns * 8 + 1];
      int w = 0;
      const uint32_t head = g_ev_head;
      for (uint32_t i = head > kEvRuns ? head - kEvRuns : 0; i < head && w < (int)sizeof runs - 9; i++) {
        const EvRun r = g_ev_runs[i % kEvRuns];
        w += snprintf(runs + w, sizeof runs - w, r.cls == 'I' ? " I%u" : " %c%u",
                      r.cls == 'I' ? (unsigned)r.n : (unsigned)r.cls, (unsigned)r.n);
      }
      runs[w] = 0;
      const uint8_t *pti = nullptr;
      if (bt_rf_coex_cfg_p) memcpy(&pti, bt_rf_coex_cfg_p + 20, sizeof pti);
      Log().printf("[t=%lu] [ble] link events pti=%u/%u/%u/%u: none=%lu err=%lu(%02lx) ok=%lu rep=%lu "
                   "runs(%lu):%s\n",
                   (unsigned long)millis(), pti ? pti[0] : 255, pti ? pti[1] : 255,
                   pti ? pti[2] : 255, pti ? pti[3] : 255, (unsigned long)g_ev_cnt[0],
                   (unsigned long)g_ev_cnt[1], (unsigned long)g_ev_errbits, (unsigned long)g_ev_cnt[2],
                   (unsigned long)g_ev_cnt[3], (unsigned long)head, runs);
    }
#endif  // LM_BLE_TRACE
  }
#if defined(LM_BLE_TRACE)
  {  // Each central connection update's transmit window, as the controller stored it.
    static uint32_t seen = 0;
    const uint32_t n = g_upd_count;
    if (n != seen) {
      seen = n;
      Log().printf("[t=%lu] [ble] conn update itvl=%u instant=%u win=%u off=%u\n",
                   (unsigned long)millis(), (unsigned)g_upd_itvl, (unsigned)g_upd_inst,
                   (unsigned)g_upd_seen_ws, (unsigned)g_upd_seen_wo);
    }
  }
#endif  // LM_BLE_TRACE
  {  // Every CONNECT_IND the LL saw, and whether it started a link (see __wrap_ above).
    static uint32_t seen = 0;
    const uint32_t rx = g_ci_rx;
    if (rx != seen) {
      seen = rx;
      const uint8_t *c = g_ci_last;  // InitA[6] AdvA[6] AA[4] CRC[3] WinSize WinOffset[2]
                                     // Interval[2] Latency[2] Timeout[2] ChM[5] Hop/SCA
      Log().printf("[t=%lu] [ble] connect_ind rx=%lu started=%lu last: init=%02x:%02x:%02x:%02x:%02x:%02x "
                   "aa=%02x%02x%02x%02x crc=%02x%02x%02x csa2=%u "
                   "win=%u off=%u itvl=%u lat=%u to=%u chm=%02x%02x%02x%02x%02x hop=%u ok=%u\n",
                   (unsigned long)millis(), (unsigned long)rx, (unsigned long)g_ci_started,
                   c[5], c[4], c[3], c[2], c[1], c[0], c[15], c[14], c[13], c[12], c[18],
                   c[17], c[16], (g_ci_last_hdr >> 5) & 1, c[19], c[20] | (c[21] << 8),
                   c[22] | (c[23] << 8), c[24] | (c[25] << 8), c[26] | (c[27] << 8), c[28],
                   c[29], c[30], c[31], c[32], c[33] & 0x1f, g_ci_last_ok);
    }
  }
#endif
  {  // What the link negotiated (interval, MTU, DLE, PHY), logged on change: the
     // inputs to the BLE upload throughput.
    static uint16_t last[8];
    static uint32_t last_drops = 0;
    uint16_t li[8];
    ns_ble_link_info(li);
    if (memcmp(li, last, sizeof li) != 0 || g_ring_drops != last_drops) {
      memcpy(last, li, sizeof li);
      last_drops = g_ring_drops;
      if (li[0] != 0)
        Log().printf("[t=%lu] [ble] link interval %u.%02u ms supervision %u ms mtu %u dle tx %u rx %u "
                     "phy tx %u rx %u ring drops %lu cmd %u/0x%02x\n",
                     (unsigned long)millis(), (unsigned)(li[0] * 125 / 100), (unsigned)(li[0] * 125 % 100),
                     (unsigned)li[1] * 10, (unsigned)li[2], (unsigned)li[3], (unsigned)li[4], (unsigned)li[5],
                     (unsigned)li[6], (unsigned long)g_ring_drops, (unsigned)(li[7] >> 8), (unsigned)(li[7] & 0xff));
    }
  }
  {
    static uint32_t seen = 0;
    const uint32_t sum = g_drop_evt + g_drop_acl_rx + g_drop_acl_tx;
    if (sum != seen) {
      seen = sum;
      Log().printf("[t=%lu] [ble] host drops: evt_ring=%lu acl_rx_ring=%lu acl_tx=%lu\n",
                   (unsigned long)millis(), (unsigned long)g_drop_evt,
                   (unsigned long)g_drop_acl_rx, (unsigned long)g_drop_acl_tx);
    }
  }
  uint8_t out[268];
  while (s_tail != s_head) {
    uint32_t t = s_tail;
    uint16_t len = kRingBytes - t < 2 ? kRingWrap : (uint16_t)(s_rbuf[t] | (s_rbuf[t + 1] << 8));
    if (len == kRingWrap) {
      s_tail = 0;
      continue;
    }
    uint32_t n = ns_ble_on_hci(s_rbuf + t + 2, len, out, sizeof out);
    if (n) hci_send(out, n);
    __atomic_signal_fence(__ATOMIC_SEQ_CST);
    s_tail = (t + 2 + len) % kRingBytes;
  }
  // Writes just moved out of the ring: tell a streaming central it may send more.
  if (uint32_t cn = ns_ble_player_credit_poll(out, sizeof out)) hci_send(out, cn);
  player_link_tune();
  // A host-initiated command the state machine has queued: a live rename's scan-response
  // refresh that had to wait for the previous one to complete (ns_ble_poll_cmd is idle
  // otherwise — it never emits mid-bring-up or while a central is connected).
  uint32_t c = ns_ble_poll_cmd(out, sizeof out);
  if (c) hci_send(out, c);
  // Flush queued characteristic notifications on EVERY poll, not only when an HCI packet
  // just arrived. The Improv redirect (current-state -> Provisioned + the RPC-result URL) is
  // queued by ns_ble_provision_result from the Wi-Fi service loop once the DHCP lease lands —
  // there is no inbound HCI packet to ride out on, and the central is idle awaiting the join.
  // Draining inside the RX loop stranded those notifications in NOTIFY_Q, so the provisioner
  // saw the join complete on-device yet timed out waiting for the redirect ("state 3, no URL").
  uint32_t m;
  bool sent = false;
  while ((m = ns_ble_poll_notify(out, sizeof out)) > 0) {
    hci_send(out, m);
    sent = true;
  }
  if (sent) {
    if (!g_ntf_pending) g_ntf_t0 = millis();
    g_ntf_mark = g_acl_sent;
    g_ntf_pending = true;
  }
  if (!improv_ble_central_connected()) {
    // The link is gone: nothing more will be acked, and the controller flushes the link's
    // unacked packets WITHOUT a completed-packets event. Count them as done, or every later
    // mark would sit behind them forever (no ack, no metric, the hold stuck to its cap).
    g_ntf_pending = false;
    g_acl_flushed = g_acl_sent - g_acl_done;
  } else if (g_ntf_pending && (int32_t)(g_acl_done + g_acl_flushed - g_ntf_mark) >= 0) {
    g_ntf_pending = false;
    g_ntf_ack_ms = millis() - g_ntf_t0;
    g_ntf_ack_ready = true;
    ns_ble_report_delivered();  // a failed join's report, if any, has been heard
  }
  if (g_retire.poll(millis(), improv_ble_central_connected(), improv_ble_player_used(), g_ntf_pending)) {
    Log().printf("[t=%lu] [ble] provisioned central still connected but idle: ending the link "
                 "(frees its heap before the lamp's Wi-Fi work)\n",
                 (unsigned long)millis());
    improv_ble_request_disconnect();
  }
}

bool improv_ble_notify_hold(uint32_t now_ms, uint32_t cap_ms) {
  return g_ntf_pending && now_ms - g_ntf_t0 < cap_ms;
}

bool improv_ble_take_notify_ack_ms(uint32_t *ms) {
  if (!g_ntf_ack_ready) return false;
  g_ntf_ack_ready = false;
  *ms = g_ntf_ack_ms;
  return true;
}

// Player-protocol transport (the second GATT service): drain each inbound frame
// the RX-write reassembler has completed (fed by improv_ble_poll's HCI pump),
// compute its reply through the shared handler, and flush the reply as chunked
// TX notifications before taking the next frame (one reply is in flight at a
// time). Call every loop() after improv_ble_poll.
// Player replies/pushes sent but not yet LL-acked by the central (the Improv notify hold's
// twin, separate state so a player reply never clears an Improv report's delivery): the coex
// arbiter gives BLE the radio meanwhile, so a reply goes out at the next connection event
// instead of waiting for one that happens to fall inside a phase window.
volatile bool g_pntf_pending = false;
volatile uint32_t g_pntf_t0 = 0;
uint32_t g_pntf_mark = 0;
// The connected central has used the player service (a kiosk visitor, the app's offline
// link): it is a live session, not the vestigial provisioning link a wss client may retire.
volatile bool g_player_used = false;

static void player_notify_sent() {
  if (!g_pntf_pending) g_pntf_t0 = millis();
  g_pntf_mark = g_acl_sent;
  g_pntf_pending = true;
}

static void player_notify_track() {
  if (!improv_ble_central_connected()) {
    g_pntf_pending = false;  // the link is gone: nothing more will be acked
    g_player_used = false;
  } else if (g_pntf_pending && (int32_t)(g_acl_done + g_acl_flushed - g_pntf_mark) >= 0) {
    g_pntf_pending = false;
  }
}

bool player_ble_notify_hold(uint32_t now_ms, uint32_t cap_ms) {
  return g_pntf_pending && now_ms - g_pntf_t0 < cap_ms;
}

bool improv_ble_player_used() { return g_player_used; }

void player_ble_poll() {
  player_notify_track();
  // The 1536-B reassembly scratch is heap-backed and held ONLY while a central is
  // connected — mirroring the Rust-side player buffers (ble_ffi.rs HeapBuf). During
  // a heavy wss streaming session no central is connected, so this frees ~1.5 KB of
  // DMA-capable SRAM back to the TLS server (see the "board unreachable" root cause).
  static uint8_t *frame = nullptr;
  if (!improv_ble_central_connected()) {
    if (frame) {
      free(frame);
      frame = nullptr;
    }
    return;
  }
  if (!frame) {
    frame = static_cast<uint8_t *>(malloc(1536));  // >= PLAYER_FRAME_MAX (ble_ffi.rs)
    if (!frame) return;
  }
  uint8_t out[256];
  uint32_t n;
  while ((n = ns_ble_player_take_frame(frame, 1536)) > 0) {
    const uint8_t *reply = nullptr;
    g_player_used = true;
    int r = lm_player_ble_reply(frame, (size_t)n, &reply);
    if (r > 0 && reply) {
      ns_ble_player_notify(reply, (uint32_t)r);
      uint32_t m;
      while ((m = ns_ble_player_poll_notify(out, sizeof out)) > 0) hci_send(out, m);
      player_notify_sent();
    }
    // r == 0: fire-and-forget (no reply). r < 0: bad frame — already consumed.
  }
}

void player_ble_push(const uint8_t *data, size_t len) {
  if (!improv_ble_central_connected() || data == nullptr || len == 0) return;
  ns_ble_player_notify(data, (uint32_t)len);
  uint8_t out[256];
  uint32_t m;
  while ((m = ns_ble_player_poll_notify(out, sizeof out)) > 0) hci_send(out, m);
  player_notify_sent();
}

extern "C" bool lm_kiosk_enabled(void);  // kiosk_ffi.rs

bool improv_ble_take_identify() { return ns_ble_take_identify() != 0; }

bool improv_ble_take_credentials(char *ssid, size_t ssid_cap, char *pass, size_t pass_cap) {
  bool got = ns_ble_take_wifi(reinterpret_cast<uint8_t *>(ssid), (uint32_t)ssid_cap,
                              reinterpret_cast<uint8_t *>(pass), (uint32_t)pass_cap) != 0;
  if (got && lm_kiosk_enabled()) {
    // Kiosk mode (docs/design/kiosk-mode.md): a public install never takes Wi-Fi
    // credentials over Improv. Drop them and fail the RPC (the owner disables the
    // kiosk first, or uses the console "kiosk off").
    memset(pass, 0, pass_cap);
    memset(ssid, 0, ssid_cap);
    ns_ble_provision_result(0, nullptr, 0);
    Log().printf("[kiosk] Improv provisioning refused (kiosk enabled)\n");
    return false;
  }
  return got;
}

bool improv_ble_central_connected() { return ns_ble_state() == 7; }

// Gracefully tear down the current BLE link (peripheral-initiated HCI_Disconnect).
// Called when a wss client appears so coex stops yielding airtime to the vestigial
// post-provision link during the TLS handshake. No-op if not connected. The host
// re-advertises on the resulting EV_DISCONN, so the device stays connectable.
void improv_ble_request_disconnect() {
  uint8_t buf[16];
  uint32_t n = ns_ble_disconnect(buf, sizeof buf);
  if (n) hci_send(buf, n);
}

void improv_ble_request_supervision_timeout(uint32_t ms) {
  uint8_t buf[32];
  uint32_t n = ns_ble_supervision_timeout_req(ms / 10, buf, sizeof buf);
  if (n) hci_send(buf, n);
}

// Coex phase inputs: the last connection-event anchor (ms) and the negotiated connection
// interval (1.25 ms units, 0 if unknown). Used by the coex arbiter to yield the radio to
// BLE only in a tight window around each predicted connection event.
uint32_t improv_ble_last_acl_ms() { return g_ble_last_acl_ms; }
int64_t improv_ble_last_acl_us() { return g_ble_last_acl_us; }
uint32_t improv_ble_conn_interval() { return ns_ble_conn_interval(); }
#if !defined(LM_CHIP_ESP32C3)
// connsm word 0 flags (this blob): 0x80 = connection update scheduled
// (r_ble_ll_ctrl_rx_conn_update sets it on an LL_CONNECTION_UPDATE_IND), 0x800 = channel
// map update scheduled. Both clear at the instant.
bool improv_ble_llcp_pending() {
  const uint16_t h = g_conn_handle;
  if (h == 0xFFFF) return false;
  const uint8_t *sm = static_cast<const uint8_t *>(r_ble_ll_conn_find_active_conn((uint8_t)h));
  if (!sm) return false;
  uint32_t flags;
  memcpy(&flags, sm, sizeof flags);
  return (flags & (0x80u | kConnSmChanMapSched)) != 0;
}
bool improv_ble_link_young(int64_t now_us, int64_t window_us) {
  const int64_t t = g_ci_started_us;
  return t != 0 && now_us - t < window_us;
}
#else
bool improv_ble_llcp_pending() { return false; }
bool improv_ble_link_young(int64_t, int64_t) { return false; }
#endif

// The heapless Improv service drives its own current-state/error characteristics
// from the RPC (Provisioning latches on the SendWifi write; Provisioned/Authorized
// via improv_ble_send_redirect/improv_ble_set_error below), so these are no-ops.
void improv_ble_set_state(uint8_t) {}
void improv_ble_set_error(uint8_t) { ns_ble_provision_result(0, nullptr, 0); }
void improv_ble_set_join_error(uint8_t reason) { ns_ble_provision_fail(reason); }

// Report success + the redirect URL the provisioner reads to reach the joined board.
void improv_ble_send_redirect(const char *url) {
  ns_ble_provision_result(1, reinterpret_cast<const uint8_t *>(url), url ? strlen(url) : 0);
  g_retire.on_provisioned(millis());
}

// Live rename (after set_device_name): update the scan-response name and the GAP Device
// Name, and push the new scan response to the controller now if advertising (advertising
// stays on — no undiscoverable gap). With a central connected nothing is sent; the host
// loads the new name when advertising resumes on disconnect, so the link is never dropped.
// Before improv_ble_begin (or on a build where it never runs) only the name is stored.
void improv_ble_set_kiosk(uint8_t flags) {
  ns_ble_set_kiosk(flags);
  if (!g_up) return;
  uint8_t buf[64];
  uint32_t n = ns_ble_poll_cmd(buf, sizeof buf);
  if (n) hci_send(buf, n);
  Log().printf("[ble] kiosk marker 0x%02x\n", flags);
}

void improv_ble_set_name(const char *device_name) {
  if (!device_name || !device_name[0]) return;
  ns_ble_set_name(reinterpret_cast<const uint8_t *>(device_name), strlen(device_name));
  if (!g_up) return;
  uint8_t buf[64];
  uint32_t n = ns_ble_poll_cmd(buf, sizeof buf);
  if (n) hci_send(buf, n);
  Log().printf("[ble] renamed advertisement to \"%s\"%s\n", device_name,
               improv_ble_central_connected() ? " (applies when the central disconnects)" : "");
}

#if !defined(LM_CHIP_ESP32C3)
extern "C" {
void __real_r_ble_ll_adv_rx_pkt_in(uint8_t ptype, uint8_t *rxbuf, void *hdr);
int __real_r_ble_ll_conn_slave_start(uint8_t *rxbuf, uint8_t pat, void *advsm, int flag);

void __wrap_r_ble_ll_adv_rx_pkt_in(uint8_t ptype, uint8_t *rxbuf, void *hdr) {
  if (ptype == 5 && rxbuf) {
    g_ci_rx = g_ci_rx + 1;
    memcpy(g_ci_last, rxbuf + 2, sizeof g_ci_last);
    g_ci_last_hdr = rxbuf[0];
    g_ci_last_ok = 0;
  }
  __real_r_ble_ll_adv_rx_pkt_in(ptype, rxbuf, hdr);
}

#if defined(LM_BLE_TRACE)
void r_ble_lll_conn_recycle_sch_item(void *, void *, uint16_t);
void __real_r_ble_lll_current_rx_info_get(void *ev, void **info, uint8_t *cnt);

static void ev_push(uint8_t cls, uint16_t n) {
  uint32_t h = g_ev_head;
  if (cls != 'I' && h && g_ev_runs[(h - 1) % kEvRuns].cls == cls &&
      g_ev_runs[(h - 1) % kEvRuns].n < 0xFFFF) {
    g_ev_runs[(h - 1) % kEvRuns].n++;
    return;
  }
  g_ev_runs[h % kEvRuns] = EvRun{cls, n};
  g_ev_head = h + 1;
}

void __wrap_r_ble_lll_current_rx_info_get(void *ev, void **info, uint8_t *cnt) {
  __real_r_ble_lll_current_rx_info_get(ev, info, cnt);
  // Only the connection-event-end read (recycle_sch_item); the size is from the blob.
  const uintptr_t ra = (uintptr_t)__builtin_return_address(0);
  const uintptr_t fn = (uintptr_t)&r_ble_lll_conn_recycle_sch_item;
  if (ra - fn >= 0x668 || !info) return;
  const uint32_t link = g_ci_started;
  if (link != g_ev_link) {  // a new link: reset its counters
    g_ev_link = link;
    g_ev_head = 0;
    for (auto &c : g_ev_cnt) c = 0;
    g_ev_last_sn = 0xFF;
    g_ev_last_iv = 0;
    g_ev_errbits = 0;
  }
  const uint32_t iv = ns_ble_conn_interval();
  if (iv != g_ev_last_iv) {
    g_ev_last_iv = iv;
    ev_push('I', (uint16_t)iv);
  }
  uint8_t cls = '-';
  const uint8_t *in = static_cast<const uint8_t *>(*info);
  uint32_t off = 0;
  if (in) memcpy(&off, in + 8, 4);
  off &= 0xFFFFF;
  if (off) {
    const uint8_t *d = reinterpret_cast<const uint8_t *>(0x40800000u | off);
    uint32_t st;
    memcpy(&st, d + 12, 4);
    if ((st & 0xFFFFFFu) == 0xFFFFFFu) {
      cls = '-';
    } else if (st & 0x17u) {
      cls = 'x';
      g_ev_errbits = g_ev_errbits | (st & 0xFFu);
    } else {
      const uint8_t sn = (d[28] >> 3) & 1;
      cls = (sn == g_ev_last_sn) ? 'r' : '.';
      g_ev_last_sn = sn;
    }
  }
  g_ev_cnt[cls == '-' ? 0 : cls == 'x' ? 1 : cls == '.' ? 2 : 3]++;
  ev_push(cls, 1);
}

// Each central LL_CONNECTION_UPDATE_IND as the controller stored it (D-907: the
// 0x28/0x08 drops follow a connection update; the log pairs each with its parameters).
// r_ble_ll_ctrl_rx_conn_update stores the PDU in the connsm (+374 WinSize, +376
// WinOffset, +378 Interval, +384 Instant; flag 0x80 = scheduled); its caller
// r_ble_ll_ctrl_rx_pdu (connsm, mbuf) is called cross-object from
// r_ble_ll_conn_rx_data_pdu, wrapped at link time.
constexpr uint32_t kSmUpdWinSize = 374, kSmUpdWinOffset = 376, kSmUpdItvl = 378,
                   kSmUpdInstant = 384, kSmUpdSched = 0x80;
int __real_r_ble_ll_ctrl_rx_pdu(uint8_t *sm, void *om);
int __wrap_r_ble_ll_ctrl_rx_pdu(uint8_t *sm, void *om) {
  static const uint8_t *last_sm = nullptr;
  static uint16_t last_inst = 0xFFFF;
  const int r = __real_r_ble_ll_ctrl_rx_pdu(sm, om);
  if (!sm) return r;
  uint32_t flags;
  memcpy(&flags, sm, sizeof flags);
  if (!(flags & kSmUpdSched)) return r;
  uint16_t inst, wo, itvl;
  memcpy(&inst, sm + kSmUpdInstant, 2);
  if (sm == last_sm && inst == last_inst) return r;  // this update is already logged
  last_sm = sm;
  last_inst = inst;
  memcpy(&wo, sm + kSmUpdWinOffset, 2);
  memcpy(&itvl, sm + kSmUpdItvl, 2);
  g_upd_seen_ws = sm[kSmUpdWinSize];
  g_upd_seen_wo = wo;
  g_upd_itvl = itvl;
  g_upd_inst = inst;
  g_upd_count = g_upd_count + 1;
  return r;
}

#endif  // LM_BLE_TRACE

int __wrap_r_ble_ll_conn_slave_start(uint8_t *rxbuf, uint8_t pat, void *advsm, int flag) {
  const int r = __real_r_ble_ll_conn_slave_start(rxbuf, pat, advsm, flag);
  if (r) {
    g_ci_started_us = esp_timer_get_time();
    g_ci_started = g_ci_started + 1;
    g_ci_last_ok = 1;
  }
  return r;
}
}  // extern "C"
#endif
