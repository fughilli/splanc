// vendor_l2.h — the ESP32-C3 link layer for the netstack transport (LM_VENDOR_L2).
//
// The C6 netstack owns the Wi-Fi MAC outright: it hijacks the C6 MAC's RX ring and TX
// queues (firmware/netstack regs.rs / lmac.rs, all at 0x600A_xxxx) and does auth, assoc,
// the WPA2 4-way and CCMP itself. None of that register map exists on the C3, whose
// MAC is a different block at a different base, and reversing it is its own project.
// So on the C3 the vendor driver keeps the link: esp_wifi associates, runs WPA2 and
// encrypts/decrypts, and hands us plain 802.3 frames (esp_wifi_internal_reg_rxcb /
// esp_wifi_internal_tx: the same seam lwIP's esp_netif driver sits on, but no lwIP).
// Everything from ARP/IP up (DHCP, TCP, TLS, WS, mDNS, SNTP) is the netstack, unchanged.
//
// To keep netstack_transport.cpp's frame handling untouched, received 802.3 frames are
// presented to it as already-decrypted FromDS data MPDUs (FC 08 02: a1 = DA, a2 = BSSID,
// a3 = SA, then LLC/SNAP + the payload) — the shape the C6's hardware-decrypt path
// delivers (the g_hwkey RX branch). On TX the g_hwkey branch of tx_l2_ hands its
// [802.11 header][LLC/SNAP][L3] to vl2_tx, which sends [a3][our MAC][ethertype][L3].
//
// Included once, by netstack_transport.cpp, inside its anonymous namespace context.
#pragma once

#if defined(LM_VENDOR_L2)

#include <esp_wifi.h>
#include <esp_event.h>
#include <freertos/FreeRTOS.h>

extern "C" {
// esp_private/wifi.h (not on the Arduino include path): the driver's 802.3 data seam.
typedef esp_err_t (*vl2_rxcb_t)(void *buffer, uint16_t len, void *eb);
esp_err_t esp_wifi_internal_reg_rxcb(wifi_interface_t ifx, vl2_rxcb_t fn);
void esp_wifi_internal_free_rx_buffer(void *buffer);
int esp_wifi_internal_tx(wifi_interface_t wifi_if, void *buffer, uint16_t len);
}

namespace vl2 {

// RX: a single-producer (the Wi-Fi task's rx callback) / single-consumer (loopTask) ring
// of whole 802.3 frames. A full ring drops the newest frame, as a full MAC ring would.
constexpr uint32_t kSlots = 8;
constexpr uint32_t kSlotCap = 1600;
struct Slot {
  uint16_t len;
  uint8_t data[kSlotCap];
};
Slot g_ring[kSlots];
volatile uint32_t g_head = 0;  // next slot the producer fills
volatile uint32_t g_tail = 0;  // next slot the consumer reads
volatile uint32_t g_dropped = 0;
volatile uint32_t g_rx_frames = 0;
volatile uint32_t g_tx_frames = 0;
volatile uint32_t g_tx_fail = 0;

// Link events from the default event loop (sys_evt task) to loopTask.
volatile bool g_connected = false;      // the driver is associated + keyed
volatile uint32_t g_connect_gen = 0;    // bumps on every STA_CONNECTED
volatile uint32_t g_disconnect_gen = 0; // bumps on every STA_DISCONNECTED
volatile uint8_t g_disc_reason = 0;
uint8_t g_ap_bssid[6];
volatile uint8_t g_ap_chan = 0;
bool g_want_link = false;               // loopTask: we have creds and are not silent
uint32_t g_next_connect_ms = 0;         // loopTask: the next esp_wifi_connect attempt

esp_err_t rx_cb(void *buffer, uint16_t len, void *eb) {
  if (buffer && len >= 14 && len <= kSlotCap) {
    const uint32_t h = g_head;
    if (h - g_tail < kSlots) {
      Slot &s = g_ring[h % kSlots];
      memcpy(s.data, buffer, len);
      s.len = len;
      __atomic_store_n(&g_head, h + 1, __ATOMIC_RELEASE);
      g_rx_frames = g_rx_frames + 1;
    } else {
      g_dropped = g_dropped + 1;
    }
  }
  if (eb) esp_wifi_internal_free_rx_buffer(eb);
  return ESP_OK;
}

void on_event(void *, esp_event_base_t base, int32_t id, void *data) {
  if (base != WIFI_EVENT) return;
  if (id == WIFI_EVENT_STA_CONNECTED) {
    const wifi_event_sta_connected_t *e = static_cast<const wifi_event_sta_connected_t *>(data);
    memcpy(g_ap_bssid, e->bssid, 6);
    g_ap_chan = e->channel;
    // (Re-)register the data path on every association: the driver clears it on stop.
    esp_wifi_internal_reg_rxcb(WIFI_IF_STA, &rx_cb);
    g_connected = true;
    g_connect_gen = g_connect_gen + 1;
  } else if (id == WIFI_EVENT_STA_DISCONNECTED) {
    const wifi_event_sta_disconnected_t *e =
        static_cast<const wifi_event_sta_disconnected_t *>(data);
    g_disc_reason = e->reason;
    g_connected = false;
    g_disconnect_gen = g_disconnect_gen + 1;
  }
}

// Bring the vendor driver up as a plain station (no netif, no lwIP).
esp_err_t start() {
  esp_event_loop_create_default();
  wifi_init_config_t wcfg = WIFI_INIT_CONFIG_DEFAULT();
  wcfg.nvs_enable = 0;           // credentials live in our own store
  wcfg.static_rx_buf_num = 4;    // the driver owns RX here: a few static, the rest dynamic
  wcfg.dynamic_rx_buf_num = 12;
  wcfg.ampdu_rx_enable = 0;      // no block-ack reorder buffers
  wcfg.ampdu_tx_enable = 0;
  wcfg.rx_ba_win = 0;
  wcfg.cache_tx_buf_num = 0;
  esp_err_t err = esp_wifi_init(&wcfg);
  if (err != ESP_OK) return err;
  esp_wifi_set_storage(WIFI_STORAGE_RAM);
  esp_wifi_set_mode(WIFI_MODE_STA);
  esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, &on_event, nullptr);
  err = esp_wifi_start();
  esp_wifi_set_ps(WIFI_PS_NONE);  // the netstack expects continuous RX (no TIM handling)
  return err;
}

// Point the driver at `ssid`/`pass` and start (or restart) association.
void configure(const char *ssid, const char *pass) {
  wifi_config_t c = {};
  strncpy(reinterpret_cast<char *>(c.sta.ssid), ssid, sizeof c.sta.ssid);
  strncpy(reinterpret_cast<char *>(c.sta.password), pass, sizeof c.sta.password);
  c.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
  c.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
  c.sta.pmf_cfg.capable = true;
  c.sta.pmf_cfg.required = false;
  esp_wifi_disconnect();
  esp_wifi_set_config(WIFI_IF_STA, &c);
  g_want_link = true;
  g_next_connect_ms = 0;
}

// Drop the association and stop reconnecting (offline / silent), or allow it again.
void set_wanted(bool want) {
  g_want_link = want;
  g_next_connect_ms = 0;
  if (!want) esp_wifi_disconnect();
}

// loopTask: (re)connect while a link is wanted and down. An attempt (scan + auth + 4-way)
// ends in STA_CONNECTED or STA_DISCONNECTED; the next one goes 2 s after a failure, or
// after 20 s if the driver never reported back.
void service(uint32_t now_ms) {
  static uint32_t attempt_disc_gen = 0, attempt_ms = 0;
  static bool attempting = false;
  if (!g_want_link || g_connected) {
    attempting = false;
    return;
  }
  if (g_next_connect_ms != 0 && (int32_t)(now_ms - g_next_connect_ms) < 0) return;
  if (attempting) {
    const bool failed = g_disconnect_gen != attempt_disc_gen;
    if (!(failed && now_ms - attempt_ms >= 2000) && now_ms - attempt_ms < 20000) return;
  }
  attempting = true;
  attempt_ms = now_ms;
  attempt_disc_gen = g_disconnect_gen;
  g_next_connect_ms = 0;
  esp_wifi_connect();
}

// Pop one received 802.3 frame as a decrypted FromDS data MPDU (see the file comment).
uint32_t recv_as_mpdu(uint8_t *out, uint32_t cap, const uint8_t *own, const uint8_t *bssid) {
  const uint32_t t = g_tail;
  if (__atomic_load_n(&g_head, __ATOMIC_ACQUIRE) == t) return 0;
  const Slot &s = g_ring[t % kSlots];
  uint32_t n = 0;
  const uint32_t body = s.len - 14u;
  if (24u + 8u + body <= cap) {
    out[0] = 0x08;  // data
    out[1] = 0x02;  // FromDS, not protected (already decrypted)
    out[2] = out[3] = 0;
    memcpy(out + 4, s.data, 6);        // a1 = DA (us, or a group address)
    memcpy(out + 10, bssid, 6);        // a2 = BSSID
    memcpy(out + 16, s.data + 6, 6);   // a3 = SA
    out[22] = out[23] = 0;
    const uint8_t llc[6] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00};
    memcpy(out + 24, llc, 6);
    out[30] = s.data[12];              // ethertype
    out[31] = s.data[13];
    memcpy(out + 32, s.data + 14, body);
    n = 32u + body;
  }
  (void)own;
  __atomic_store_n(&g_tail, t + 1, __ATOMIC_RELEASE);
  return n;
}

// Send [802.11 hdr (a3 = DA)][LLC/SNAP (ethertype at +6)][L3] as an 802.3 frame.
uint32_t tx(const uint8_t *hdr, const uint8_t *llc_payload, int plen, const uint8_t *own) {
  if (!g_connected || plen < 8) return 0;
  static uint8_t eth[1600];
  const int body = plen - 8;
  if (14 + body > (int)sizeof eth) return 0;
  memcpy(eth, hdr + 16, 6);            // DA
  memcpy(eth + 6, own, 6);             // SA
  eth[12] = llc_payload[6];            // ethertype
  eth[13] = llc_payload[7];
  memcpy(eth + 14, llc_payload + 8, body);
  const int r = esp_wifi_internal_tx(WIFI_IF_STA, eth, (uint16_t)(14 + body));
  if (r == 0) {
    g_tx_frames = g_tx_frames + 1;
    return (uint32_t)(14 + body);
  }
  g_tx_fail = g_tx_fail + 1;
  return 0;
}

}  // namespace vl2

#endif  // LM_VENDOR_L2
