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
#include "esp_err.h"
#include "esp_heap_caps.h"
#include "esp_system.h"
#include "esp_mac.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "firmware/player_app/serial_log.h"
#include "firmware/blehost/ble_frame.h"

// Arduino's startup (initArduino) gives the BLE controller's memory to the heap unless this
// says BLE is in use. Its own default only knows Arduino's BLE library, which we don't link.
// On the ESP32-C3 that memory includes the controller variables in ROM RAM: the heap wrote
// over them and every boot crashed in esp_bt_controller_init.
extern "C" bool bleInUse(void) { return true; }

extern "C" {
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
// The mesh's BLE link (blehost ble_ffi.rs; mesh_glue.h drives the rest).
uint32_t ns_ble_mesh_poll(uint8_t *out, uint32_t cap);
uint32_t ns_ble_mesh_link();
uint32_t ns_ble_player_activity();
uint32_t ns_ble_conn_interval_req(uint32_t mode, uint8_t *out, uint32_t cap);
uint32_t ns_ble_take_conn_param_result();
void ns_ble_request_2m();
uint32_t ns_ble_poll_notify(uint8_t *out, uint32_t cap);
// Player-protocol transport (the second GATT service): take a reassembled
// inbound frame, notify a reply back (chunked), flush queued TX chunks.
uint32_t ns_ble_player_take_frame(uint8_t *out, uint32_t cap);
uint32_t ns_ble_player_rx_room(void);
uint32_t ns_ble_player_frame_peek(const uint8_t **out);
void ns_ble_player_frame_done(uint32_t len);
uint32_t ns_ble_player_oversize(uint32_t *len);  // too-long frames skipped (ever), the last one's length
void ns_ble_player_notify(const uint8_t *data, uint32_t len);
uint32_t ns_ble_player_poll_notify(uint8_t *out, uint32_t cap);
void ns_ble_player_notify_end();  // the reply is no longer referenced (sent from it, no copy)
uint32_t ns_ble_take_wifi(uint8_t *ssid, uint32_t ssid_cap, uint8_t *pass, uint32_t pass_cap);
uint32_t ns_ble_take_identify();
uint32_t ns_ble_improv_used();
void ns_ble_provision_result(uint32_t ok, const uint8_t *url, uint32_t url_len);
void ns_ble_provision_refuse(void);
void ns_ble_provision_fail(uint32_t reason);
void ns_ble_report_delivered();
void ns_ble_set_name(const uint8_t *name, uint32_t len);
void ns_ble_set_kiosk(uint8_t flags);
void ns_ble_set_addr(const uint8_t *mac);
// Mesh discovery (docs/design/mesh-discovery-invite.md §5): the presence beacon in the
// advert, controller-duty-cycled scanning, and the beacon of an advertising report.
void ns_ble_set_beacon(const uint8_t *b);
void ns_ble_scan(uint32_t permille);
void ns_ble_scan_tick(uint32_t now_ms, uint32_t rnd, uint32_t beacon_ms, uint32_t beacon_tu);
// Our access point's last beacon (millis) and the interval it states (0: none heard).
uint32_t netstack_ap_beacon(uint32_t *tu) __attribute__((weak));
uint32_t ns_ble_scanning();
uint32_t ns_ble_beacon_of_report(const uint8_t *params, uint32_t len, uint8_t *out);

// Vendor controller low-level HCI transport. The controller owns only the radio link. It
// differs per SoC:
//   ESP32-C6: the controller lives in ROM and exports the NimBLE ble_hci_trans API under
//             r_-prefixed names (r_ble_hci_trans_* / r_os_mbuf_*) from libble_app.a.
//   ESP32-C3: the controller's host interface is VHCI (esp_bt.h esp_vhci_host_*), flat H4
//             packets. libbt.a also has un-prefixed ble_hci_trans_* symbols, but those are
//             the NimBLE HOST's side: they need its memory pools, which only nimble_port_init
//             makes, and their cfg_hs does nothing.
// The state machine below is written against the r_-prefixed C6 names; the C3 gets the few
// it uses on top of VHCI. LM_CHIP_ESP32C3 is defined by the BUILD for the esp32c3 target.
typedef int ble_hci_trans_rx_cmd_fn(uint8_t *cmd, void *arg);
typedef int ble_hci_trans_rx_acl_fn(void *om, void *arg);
#if defined(LM_CHIP_ESP32C3)
}  // extern "C"

namespace vhci {
// An HCI packet without its H4 type byte: what the code below knows as an "mbuf".
struct Pkt {
  uint8_t *data;
  uint32_t len, cap;
};
// One packet to the controller at a time, [H4 type][packet]. Only the app loop sends.
constexpr uint32_t kTxCap = 268;  // the largest packet hci_send is given
uint8_t tx_buf[1 + kTxCap];
Pkt tx_acl = {tx_buf + 1, 0, kTxCap};
ble_hci_trans_rx_cmd_fn *evt_cb = nullptr;
ble_hci_trans_rx_acl_fn *acl_cb = nullptr;

// The controller takes the next packet once it has read the last one (well under a
// millisecond). Nonzero: it never did, the packet is dropped.
int send(uint8_t type, uint32_t len) {
  for (int i = 0; !esp_vhci_host_check_send_available(); i++) {
    if (i == 50) return -1;
    delay(1);
  }
  tx_buf[0] = type;
  esp_vhci_host_send_packet(tx_buf, (uint16_t)(len + 1));
  return 0;
}
void on_send_available() {}
// From the controller's task. `d` is the controller's own buffer, good until this returns.
int on_recv(uint8_t *d, uint16_t len) {
  if (len >= 3 && d[0] == 0x04 && len >= 3 + d[2]) return evt_cb(d + 1, nullptr);
  if (len >= 5 && d[0] == 0x02) {
    Pkt p = {d + 1, len - 1u, len - 1u};
    return acl_cb(&p, nullptr);
  }
  return 0;
}
const esp_vhci_host_callback_t kCallbacks = {on_send_available, on_recv};
}  // namespace vhci

static inline void r_ble_hci_trans_cfg_hs(ble_hci_trans_rx_cmd_fn *cmd_cb, void *,
                                          ble_hci_trans_rx_acl_fn *acl_cb, void *) {
  vhci::evt_cb = cmd_cb;
  vhci::acl_cb = acl_cb;
  esp_vhci_host_register_callback(&vhci::kCallbacks);
}
static inline uint8_t *r_ble_hci_trans_buf_alloc(int /*type*/) { return vhci::tx_buf + 1; }
static inline void r_ble_hci_trans_buf_free(uint8_t *) {}
static inline int r_ble_hci_trans_hs_cmd_tx(uint8_t *cmd) { return vhci::send(0x01, 3u + cmd[2]); }
static inline int r_ble_hci_trans_hs_acl_tx(void *om) {
  return vhci::send(0x02, static_cast<vhci::Pkt *>(om)->len);
}
static inline void *r_os_msys_get_pkthdr(uint16_t, uint16_t) {
  vhci::tx_acl.len = 0;
  return &vhci::tx_acl;
}
static inline int r_os_mbuf_append(void *om, const void *data, uint16_t len) {
  auto *p = static_cast<vhci::Pkt *>(om);
  if (len > p->cap - p->len) return -1;
  memcpy(p->data + p->len, data, len);
  p->len += len;
  return 0;
}
static inline int r_os_mbuf_copydata(const void *om, int off, int len, void *dst) {
  auto *p = static_cast<const vhci::Pkt *>(om);
  if ((uint32_t)(off + len) > p->len) return -1;
  memcpy(dst, p->data + off, len);
  return 0;
}
static inline void r_os_mbuf_free_chain(void *) {}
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
constexpr uint32_t kPlayerWriteMax = 244;  // ble_ffi.rs PLAYER_WRITE_MAX (gatt ATT_MTU 247 - 3)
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
// esp_bt_controller_init + enable both succeeded: the HCI transport may be used.
bool g_ctrl_up = false;
uint8_t g_ble_addr[6] = {0};  // the advertising address (LE order), for mesh discovery

// Controller -> host EVENT: raw [code][len][params...]; prepend the H4 EVT type and
// queue a copy, then hand the controller's buffer back.
// Outbound ACL accounting: packets handed to the controller vs packets it reports
// completed (Number Of Completed Packets = the central LL-acked them, i.e. received them).
// An Improv notification burst is "delivered" once the completed count passes the count
// at its send (the controller completes a link's packets in order).
volatile uint32_t g_acl_sent = 0, g_acl_done = 0;
uint32_t g_acl_flushed = 0;  // sent on links that dropped before acking them (no NOCP)
// The mesh link's last time beacon: the count that says it arrived, and when it did.
volatile uint32_t g_time_mark = 0;
volatile bool g_time_waits = false;
volatile int64_t g_time_arrived_us = 0;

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
#endif

// Mesh presence beacons heard while scanning (docs/design/mesh-discovery-invite.md §5):
// {advertiser address 6, rssi 1, beacon 5}. Advertising reports never enter s_ring above:
// a busy hall would otherwise crowd out the events and ACL the links and Improv need. Every
// report is filtered here, in the controller callback; only Splanc beacons are kept, in
// this separate 4-slot ring (single producer: the controller context; single consumer: the
// mesh pass on loopTask). Full: the newest beacon is dropped (the next window repeats it).
struct BeaconRec {
  uint8_t b[12];
};
BeaconRec s_beacons[4];
volatile uint8_t s_bhead = 0, s_btail = 0;
volatile uint32_t g_reports = 0, g_beacons = 0, g_beacons_dropped = 0;

int on_evt(uint8_t *evt, void *) {
  if (evt[0] == 0x3e && evt[1] >= 1 && evt[2] == 0x02) {  // LE Advertising Report
    g_reports++;
    BeaconRec r;
    if (ns_ble_beacon_of_report(evt + 2, evt[1], r.b) == sizeof r.b) {
      uint8_t next = (s_bhead + 1) & 3;
      if (next != s_btail) {
        s_beacons[s_bhead] = r;
        s_bhead = next;
        g_beacons++;
      } else {
        g_beacons_dropped++;
      }
    }
    r_ble_hci_trans_buf_free(evt);
    return 0;
  }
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
    if (g_time_waits && (int32_t)(g_acl_done + g_acl_flushed - g_time_mark) >= 0) {
      g_time_arrived_us = esp_timer_get_time();
      g_time_waits = false;
    }
  }
  uint16_t n = (uint16_t)evt[1] + 2;
  uint32_t at;
  if (uint8_t *d = ring_reserve(n + 1, &at)) {
    d[0] = 0x04;  // H4 EVT
    memcpy(d + 1, evt, n);
    ring_commit(at, n + 1);
  } else {
    g_ring_drops++;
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
// When the last connection event that brought data began: the start of its first packet
// (mesh time's stamps, docs/design/mesh.md §6.3). The packets of one event follow each other
// within a few ms; the shortest interval is 7.5 ms.
volatile int64_t g_ble_event_us = 0;
constexpr int64_t kSameEventUs = 5000;

// Controller -> host ACL (connection data, e.g. an ATT request): copy the packet out
// of the mbuf chain, prepend the H4 ACL type, queue it, free the mbuf.
int on_acl(void *om, void *) {
  g_ble_last_acl_ms = millis();  // connection-event phase anchor for the coex arbiter
  const int64_t now = esp_timer_get_time();
  const bool same_event = now - g_ble_last_acl_us < kSameEventUs;
  g_ble_last_acl_us = now;
  uint8_t hdr[4];
  if (r_os_mbuf_copydata(om, 0, 4, hdr) != 0) {
    r_os_mbuf_free_chain(om);
    return 0;
  }
  uint16_t total = 4 + (uint16_t)(hdr[2] | (hdr[3] << 8));
  // Its air time on the 1M PHY: preamble, access address, header and CRC are 10 bytes more.
  if (!same_event) g_ble_event_us = now - (total - 4 + 10) * 8;
  uint32_t at;
  uint8_t *d = total <= 268 ? ring_reserve((uint32_t)total + 1, &at) : nullptr;
  if (d != nullptr && r_os_mbuf_copydata(om, 0, total, d + 1) == 0) {
    d[0] = 0x02;  // H4 ACL
    ring_commit(at, (uint32_t)total + 1);
  } else {
    g_ring_drops++;
  }
  r_os_mbuf_free_chain(om);
  return 0;
}

// Send a netstack HCI packet ([H4 type][payload]) to the controller.
void hci_send(const uint8_t *pkt, uint32_t n) {
  // Never hand the controller transport a packet when the controller is not up: a failed
  // esp_bt_controller_init/enable leaves its HCI pools uninitialised.
  if (!g_ctrl_up || n < 2) return;
  if (pkt[0] == 0x01) {  // command
    uint8_t *buf = r_ble_hci_trans_buf_alloc(BLE_HCI_TRANS_BUF_CMD);
    if (!buf) return;
    memcpy(buf, pkt + 1, n - 1);
    r_ble_hci_trans_hs_cmd_tx(buf);
  } else if (pkt[0] == 0x02) {  // ACL (GATT response)
    // 16-byte user header: the controller's ACL-TX path reads/writes that ble_mbuf_hdr,
    // exactly as ble_hs_mbuf_gen_pkt allocates it — 0 corrupts the transmitted packet.
    void *om = r_os_msys_get_pkthdr(n - 1, 16);
    if (!om) return;
    if (r_os_mbuf_append(om, pkt + 1, n - 1) != 0) {
      r_os_mbuf_free_chain(om);
      return;
    }
    if (r_ble_hci_trans_hs_acl_tx(om) == 0) g_acl_sent++;
  }
}

}  // namespace

void improv_ble_begin(const char *device_name, uint8_t /*initial_state*/) {
  // Bring up the vendor BLE *controller* (radio link only) and bind our receive
  // callbacks to its host-side transport, exactly as NimBLE would, then drive it.
  esp_bt_controller_mem_release(ESP_BT_MODE_CLASSIC_BT);
  esp_bt_controller_config_t cfg = BT_CONTROLLER_INIT_CONFIG_DEFAULT();
  esp_err_t e = esp_bt_controller_init(&cfg);
  if (e == ESP_OK) e = esp_bt_controller_enable(ESP_BT_MODE_BLE);
  if (e != ESP_OK) {
    // Stay down rather than drive a controller that is not running: no HCI transport
    // binding, no HCI traffic (hci_send checks g_ctrl_up), and g_up stays false, so
    // every improv_ble_* entry point is a no-op. Wi-Fi and the player keep working.
    Log().printf("[ble] controller bring-up FAILED: %s (0x%x), heap free=%u largest=%u; BLE off\n",
                 esp_err_to_name(e), (unsigned)e, (unsigned)esp_get_free_heap_size(),
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
    return;
  }
  g_ctrl_up = true;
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
  memcpy(g_ble_addr, mac, sizeof g_ble_addr);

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

bool improv_ble_up() { return g_up; }
bool improv_ble_rx_pending() { return g_up && s_head != s_tail; }

static void mesh_link_pump(uint8_t *out, uint32_t cap) {
  for (int i = 0; i < 4; i++) {
    const uint32_t k = ns_ble_mesh_poll(out, cap);
    if (!k) break;
    hci_send(out, k);
  }
}

// A frame the mesh pass just queued goes to the controller now, not at the next loop pass (a
// render later): it leaves at the connection event its time stamp names.
extern "C" void lm_ble_mesh_pump() {
  if (!g_up) return;
  uint8_t out[268];
  mesh_link_pump(out, sizeof out);
}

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
  uint8_t out[268];
  while (s_tail != s_head) {
    uint32_t t = s_tail;
    uint16_t len = kRingBytes - t < 2 ? kRingWrap : (uint16_t)(s_rbuf[t] | (s_rbuf[t + 1] << 8));
    if (len == kRingWrap) {
      s_tail = 0;
      continue;
    }
    // The reassembler is set aside at its fixed size (ble_ffi.rs PLAYER_RX_CAP): a packet
    // that wouldn't fit waits in the ring until the player loop has taken a frame. The
    // ring is what the write credits size, so nothing is lost.
    // Only ACL data (H4 0x02) waits: controller events always go through. The check is
    // for a whole write (ATT MTU 247 - 3), as a fragment can complete a longer PDU.
    if (len > 1 && s_rbuf[t + 2] == 0x02 && ns_ble_player_rx_room() < kPlayerWriteMax) break;
    uint32_t n = ns_ble_on_hci(s_rbuf + t + 2, len, out, sizeof out);
    if (n) hci_send(out, n);
    __atomic_signal_fence(__ATOMIC_SEQ_CST);
    s_tail = (t + 2 + len) % kRingBytes;
  }
  // Writes just moved out of the ring: tell a streaming central it may send more.
  if (uint32_t cn = ns_ble_player_credit_poll(out, sizeof out)) hci_send(out, cn);
  // The mesh link (another lamp): a close, the central's GATT setup, or a frame's chunks
  // (within the peer's credit), a few per pass.
  mesh_link_pump(out, sizeof out);
  player_link_tune();
  // A host-initiated command the state machine has queued: a live rename's scan-response
  // refresh that had to wait for the previous one to complete (ns_ble_poll_cmd is idle
  // otherwise — it never emits mid-bring-up or while a central is connected).
  uint32_t beacon_tu = 0;
  const uint32_t beacon_ms = netstack_ap_beacon ? netstack_ap_beacon(&beacon_tu) : 0;
  ns_ble_scan_tick(millis(), esp_random(), beacon_ms, beacon_tu);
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

bool improv_ble_phone_used() {
  return improv_ble_central_connected() && (g_player_used || ns_ble_improv_used() != 0);
}

// A request that can't be served gets this, never silence (D-962): ServerMessage{error:
// Error{code}}, field 9 / field 1, pre-encoded so it needs no memory at all.
// Error{code "busy", message "busy, try again"} / Error{"too_large", "request too large for
// Bluetooth"}; web/tests/bleBusyReply.test.ts decodes these exact bytes.
static const uint8_t kBleBusy[] = {0x4A, 0x17, 0x0A, 0x04, 0x62, 0x75, 0x73, 0x79, 0x12, 0x0F, 0x62, 0x75, 0x73, 0x79, 0x2C, 0x20, 0x74, 0x72, 0x79, 0x20, 0x61, 0x67, 0x61, 0x69, 0x6E};
static const uint8_t kBleTooLarge[] = {0x4A, 0x2C, 0x0A, 0x09, 0x74, 0x6F, 0x6F, 0x5F, 0x6C, 0x61, 0x72, 0x67, 0x65, 0x12, 0x1F, 0x72, 0x65, 0x71, 0x75, 0x65, 0x73, 0x74, 0x20, 0x74, 0x6F, 0x6F, 0x20, 0x6C, 0x61, 0x72, 0x67, 0x65, 0x20, 0x66, 0x6F, 0x72, 0x20, 0x42, 0x6C, 0x75, 0x65, 0x74, 0x6F, 0x6F, 0x74, 0x68};
static volatile bool g_ble_force_busy = false;  // the console's BLE BUSY: the next request

extern "C" void lm_ble_force_busy_once(void) { g_ble_force_busy = true; }

extern "C" bool lm_ws_dispatch_later(const uint8_t *in, size_t len);  // main.cpp (#2142)

static void player_reply(const uint8_t *reply, uint32_t len) {
  uint8_t out[256];
  ns_ble_player_notify(reply, len);
  uint32_t m;
  while ((m = ns_ble_player_poll_notify(out, sizeof out)) > 0) hci_send(out, m);
  ns_ble_player_notify_end();  // `reply` may be the player's buffer: drained before it changes
  player_notify_sent();
}

void player_ble_poll() {
  player_notify_track();
  if (!improv_ble_central_connected()) return;
  // Frames are handled in place in the reassembler (ble_ffi.rs), whose memory is set aside
  // at build time: no per-session buffer to be refused.
  const uint8_t *frame = nullptr;
  uint32_t n;
  while ((n = ns_ble_player_frame_peek(&frame)) > 0) {
    g_player_used = true;
    if (n == UINT32_MAX) {  // longer than any request: skipped whole (ble_ffi.rs), say so
      static uint32_t s_seen = 0;
      uint32_t len = 0;
      const uint32_t seen = ns_ble_player_oversize(&len);
      if (seen != s_seen) {  // a skipped frame (a bad length is only resynced, not counted)
        s_seen = seen;
        Log().printf("[ble] player frame of %u B skipped: over the %u B limit (%u so far)\n", (unsigned)len,
                     (unsigned)BLE_PLAYER_FRAME_MAX, (unsigned)seen);
      }
      player_reply(kBleTooLarge, sizeof kBleTooLarge);
      continue;
    }
    if (g_ble_force_busy) {
      g_ble_force_busy = false;
      ns_ble_player_frame_done(n);
      player_reply(kBleBusy, sizeof kBleBusy);
      continue;
    }
    // The fs writer holds the flash this frame needs (#2142): it stays in the reassembler
    // and is offered again next pass; the loop runs on.
    if (lm_ws_dispatch_later(frame, (size_t)n)) break;
    const uint8_t *reply = nullptr;
    int r = lm_player_ble_reply(frame, (size_t)n, &reply);
    ns_ble_player_frame_done(n);  // the reply is in the shared tx, the frame isn't needed
    if (r > 0 && reply) player_reply(reply, (uint32_t)r);
    // r == 0: fire-and-forget (no reply). r < 0: bad frame.
  }
}

void player_ble_push(const uint8_t *data, size_t len) {
  if (!improv_ble_central_connected() || data == nullptr || len == 0) return;
  ns_ble_player_notify(data, (uint32_t)len);
  uint8_t out[256];
  uint32_t m;
  while ((m = ns_ble_player_poll_notify(out, sizeof out)) > 0) hci_send(out, m);
  ns_ble_player_notify_end();
  player_notify_sent();
}

extern "C" bool lm_kiosk_enabled(void);  // kiosk_ffi.rs
// Only the loader has it: it answers a refusal as Improv's "not authorized" (0x04), which
// the app tells apart from a failed join. The player keeps its answer: apps up to 1.23 show
// 0x04 as "press the device's authorize button".
extern "C" void lm_is_loader(void) __attribute__((weak));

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
    if (lm_is_loader) {
      ns_ble_provision_refuse();
    } else {
      ns_ble_provision_result(0, nullptr, 0);
    }
    Log().printf("[kiosk] Improv provisioning refused (kiosk enabled)\n");
    return false;
  }
  return got;
}

// A phone's (or a tool's) link, not another lamp's mesh link: the sessions, the kiosk, the
// link tuning and the post-provision teardown are all about the app.
bool improv_ble_central_connected() { return ns_ble_state() == 7 && !ns_ble_mesh_link(); }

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
extern "C" int64_t lm_ble_mesh_event_us() { return g_ble_event_us; }
// Report when everything handed to the controller so far has arrived: it was just handed the
// time beacon, which leaves at a connection event more than a millisecond from now.
extern "C" void lm_ble_mesh_watch() {
  g_time_waits = false;
  g_time_arrived_us = 0;
  g_time_mark = g_acl_sent;
  g_time_waits = true;
}
// That time, once (0: not yet). The callback writes it only while g_time_waits is set.
extern "C" int64_t lm_ble_mesh_arrived_us() {
  if (g_time_waits) return 0;
  const int64_t t = g_time_arrived_us;
  g_time_arrived_us = 0;
  return t;
}
uint32_t improv_ble_conn_interval() { return ns_ble_conn_interval(); }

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

// ---- Mesh discovery (docs/design/mesh-discovery-invite.md §5), for mesh_glue.h ----

// The presence beacon (5 bytes) in the advert, or none (null). Sent live if advertising.
extern "C" void lm_ble_mesh_beacon(const uint8_t *b) {
  ns_ble_set_beacon(b);
  if (!g_up) return;
  uint8_t buf[64];
  uint32_t n = ns_ble_poll_cmd(buf, sizeof buf);
  if (n) hci_send(buf, n);
}

// Scan at `permille` of the time (0 = stop): the controller duty-cycles 30 ms windows.
extern "C" void lm_ble_mesh_scan(uint32_t permille) {
  ns_ble_scan(permille);
  if (!g_up) return;
  uint8_t buf[64];
  uint32_t n = ns_ble_poll_cmd(buf, sizeof buf);
  if (n) hci_send(buf, n);
}

extern "C" uint32_t lm_ble_mesh_scanning() { return g_up ? ns_ble_scanning() : 0; }

// The next beacon heard {addr 6, rssi 1, beacon 5} into `out` (12 bytes): 12, or 0 if none.
extern "C" uint32_t lm_ble_mesh_take_beacon(uint8_t *out) {
  if (s_btail == s_bhead) return 0;
  memcpy(out, s_beacons[s_btail].b, sizeof s_beacons[0].b);
  s_btail = (s_btail + 1) & 3;
  return sizeof s_beacons[0].b;
}

extern "C" void lm_ble_mesh_stats(uint32_t *reports, uint32_t *beacons, uint32_t *dropped) {
  *reports = g_reports;
  *beacons = g_beacons;
  *dropped = g_beacons_dropped;
}

// This lamp's BLE advertising address (LE byte order; zeros before improv_ble_begin).
extern "C" void lm_ble_mesh_addr(uint8_t *out) { memcpy(out, g_ble_addr, sizeof g_ble_addr); }
