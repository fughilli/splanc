// main_netstack — the LED Mapper player over the fully HEAPLESS WiFi netstack (the
// esp32c6_netstack build variant). Same session core / BLE Improv / board caps as the
// vendor-WiFi player_app, but the entire transport is ours from the PHY blob up:
// BLE Improv provisioning -> heapless MAC (own RX ring, no promiscuous) -> WPA2 4-way
// (HW-AES CCMP) -> DHCP -> TCP -> mbedtls TLS 1.2 -> RFC6455 WebSocket -> lm_player_handle.
// Proven end to end against the full //pi/hitl/harness:e2e_netstack (BLE provisioning incl.).
//
// STA RX bring-up (reversed vendor path): via the ieee80211_ioctl marshal in the WiFi-task
// context we run wifi_hw_stop -> wifi_hw_start -> ic_set_vif(STA) -> pm_disconnected_stop ->
// pm_go_to_wake (force the MAC awake so RX is continuous), then install our own RX ring and
// pull frames directly. Real STA vif (crypto-capable), deterministic 4-way, HW auto-ACK via
// the own-MAC/g_bssid registers. TX + auth/assoc + WPA2 4-way + CCMP are all ours. Software
// CCMP drives the data plane; the standalone AES-128 accelerator does the block cipher.

#include <Arduino.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_timer.h>  // high-frequency coex tick (coex_timer_cb) — finer than the netstack loop
#include <esp_event.h>
#include <esp_heap_caps.h>
#include <esp_random.h>
#include <stdlib.h>  // strtoul (console WIFI SCANMISS)
#include <string.h>
#include <strings.h>  // strncasecmp (the console "kiosk" command)
#include <mbedtls/ssl.h>
#include <mbedtls/x509_crt.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>
#include "ws_codec.h"        // RFC6455 server codec
#include "improv_ble.h"      // BLE Improv onboarding (advertise + creds)
#include "improv_codec.h"    // IMPROV_STATE_* constants
#include "netstack_transport.h"
#if defined(CONFIG_IDF_TARGET_ESP32C6)
#include "clock_watch.h"
#endif  // our public API + the shared lm_ws_dispatch seam
#include "session_takeover.h"    // #444: when a newcomer may take over the idle session
#include "tls_region.h"         // mbedtls's own memory region
#include "incident.h"           // the incident ring's triggers + snapshot (weak: not in the loader)
#include "device_cert.h"        // this device's own TLS key + cert (first-boot generated)
#include "dhcp_reply.h"
#include "icmp_echo.h"
#include "tls_bio_rx.h"      // TLS BIO: never split a record header (dynamic-buffer port bug)
#include "wifi_creds.h"     // persisted WiFi credentials: restore / persist decisions
#include "wifi_scan.h"      // in-place background rescan (never a reboot)
#include "esp_system.h"     // esp_get_free_heap_size
#include "esp_log.h"        // esp_log_level_set: silence the vendor "wifi" tag after the hijack
#include "esp_mac.h"        // esp_read_mac: the factory STA MAC
#include "esp_attr.h"       // RTC_NOINIT_ATTR: the sequence-number carry across a soft reset
#include "sta_mac.h"        // stable (factory) vs opt-in random station MAC
#include "join_guard.h"     // rejoin after a reset: seq carry/jumps, goodbye, MAC ladder, assoc retries
#include "psk_reject.h"     // Improv: report a password the AP rejects (4-way M2 refused)
#include "mdns_schedule.h"  // when to announce our mDNS records (a burst on every re-join)
#include "ap_drop.h"        // a deauth / disassoc from our AP: a reserved reason is a damaged frame (#1793)
#include "rate_ctl.h"       // adaptive data TX rate (Minstrel-like, legacy rates)
#include "serial_log.h"     // Console(): the ordered, lossless log ring (identity lines)
#include "devlog_keep.h"    // the device log's session-close records (docs/design/device-log.md)

// Network time (sntp_ffi.rs in the player, D-561). Weak: the OTA loader and the P4's front
// end (relay_main.cpp) link no SNTP client, and then none of this runs.
extern "C" {
void lm_sntp_seed(uint32_t seed) __attribute__((weak));
void lm_sntp_net(const uint8_t *ip, const uint8_t *mask, const uint8_t *router, const uint8_t *dns,
                 size_t n_dns, const uint8_t *ntp, size_t n_ntp, int64_t now_us) __attribute__((weak));
void lm_sntp_net_down(void) __attribute__((weak));
size_t lm_sntp_poll(int64_t now_us, uint8_t *out, size_t cap, uint8_t *dst, uint16_t *dport,
                    uint16_t *sport) __attribute__((weak));
uint16_t lm_sntp_port(void) __attribute__((weak));
bool lm_sntp_stamping(void) __attribute__((weak));
void lm_sntp_note_frame(int64_t reap_us, uint32_t hw_us) __attribute__((weak));
bool lm_sntp_rx(int64_t reap_us, uint32_t hw_us, bool has_hw, const uint8_t *src, uint16_t sport,
                uint16_t dport, const uint8_t *data, size_t len) __attribute__((weak));
bool lm_sntp_take_round(void) __attribute__((weak));
size_t lm_sntp_status_line(int64_t now_us, uint8_t *out, size_t cap) __attribute__((weak));
}

extern "C" {
void ns_mac_rx_install();
void ns_mac_rx_stats(uint32_t *out);  // [ring high-water, full-ring polls] (high-water resets)
void ns_tcp_stats(uint32_t *out);     // [segs, ooo, dup, trunc, zero_wnd, rto, fast_rexmit, bad_csum, ack_deferred, ack_flushed]
uint32_t ns_aes_selftest(uint8_t *out); // FIPS-197 AES-128: bit0=enc ok, bit1=dec ok; out=ciphertext
uint32_t ns_mac_recv(uint8_t *out, uint32_t cap);
uint32_t ns_mac_rx_pending(void);
uint32_t ns_mac_rx_shed(const uint8_t *own, const uint8_t *bssid, uint32_t keep_ap_beacons,
                        uint32_t stalled);  // esp_timer task only
bool ns_mac_ap_heard(void);  // the shed met a frame of our AP since the last call
uint32_t ns_mac_ap_tsf(void);  // its last beacon's timestamp >> 16, once (0: none)
uint32_t ns_mac_rx_shed_count(uint32_t *side);  // side: [moved aside, side queue full]
void ns_mac_rx_head_kept(uint32_t *out);  // [data to us, AP group data, mgmt to us, action, other]
void ns_mac_tx_unsticks(uint32_t *out);  // hung TX queue recoveries: [TX-timeout bit, arm never taken,
                                         // recovery -> ACK last/max us, arm wait -> ACK last/max us]
uint32_t ns_mac_send(const uint8_t *frame, uint32_t len, uint32_t queue);
uint32_t ns_mac_send_sec(const uint8_t *frame, uint32_t len, uint32_t queue); // HW CCMP encrypt
// ACK-expecting submit (mesh M3a's path; flags bit0 = expect ACK, bit1 = keep the sequence
// number) + its completion poll and PMD status decode (0 OK, 5 ACK timeout).
uint32_t ns_mac_send_p2p(const uint8_t *frame, uint32_t len, uint32_t queue, uint32_t rate,
                         uint32_t pwr, uint32_t flags);
uint32_t ns_mac_tx_done(uint32_t queue, uint32_t *pmd);
uint32_t ns_p2p_tx_status(uint32_t pmd);
// The radio's 802.11 sequence counter: every mgmt/data frame is stamped from it (a number
// written into a header here never reaches the air). join_guard.h owns its position.
uint32_t ns_mac_tx_seq(void);
void ns_mac_set_tx_seq(uint32_t seq);
uint32_t ns_tx_desc_word0(uint32_t idx); // read back TX descriptor word0 (secure-TX diagnostic)
void ns_wpa_init(const uint8_t *ssid, uint32_t ssid_len, const uint8_t *pass, uint32_t pass_len,
                 const uint8_t *ap, const uint8_t *self_mac, const uint8_t *snonce);
uint32_t ns_wpa_on_eapol(const uint8_t *eapol, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns_wpa_on_m3_again(const uint8_t *eapol, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns_wpa_diag(const uint8_t *eapol, uint32_t len);
// Incremental PMK derivation (PBKDF2 c=4096 ~1.8s) — spread off the hot path so the BLE link
// survives the join. begin when creds are known, step() each loop, then ns_wpa_init uses it.
void ns_pmk_begin(const uint8_t *ssid, uint32_t ssid_len, const uint8_t *pass, uint32_t pass_len);
uint32_t ns_pmk_step(uint32_t chunk);
uint32_t ns_pmk_ready(void);
uint32_t ns_sta_encrypt_in_place(const uint8_t *hdr, uint32_t hdr_len, uint8_t *frame,
                                 uint32_t payload_len, uint32_t cap);
uint32_t ns_sta_decrypt(const uint8_t *frame, uint32_t frame_len, uint8_t *out, uint32_t cap);
uint32_t ns_sta_get_tk(uint8_t *out);
// Vendor HAL (libpp): program a hardware crypto key slot. Reversed signature:
// (cipher, enable, flag, peer_mac[6], slot, key, key_len, mgmt). cipher 4 = CCMP.
void wDev_Insert_KeyEntry(uint32_t cipher, uint32_t enable, uint32_t flag,
                          const uint8_t *mac, uint32_t slot, const uint8_t *key,
                          uint32_t key_len, uint32_t mgmt);
// Vendor crypto-engine enable (hal_crypto.o). Reversed args: (iface, cipher, arg2, flag).
// cipher 4 = CCMP. Sets up the per-iface + global CCMP engine state (0x4800/0x4804/0x4810)
// as an atomic sequence — may leave internal state our raw register pokes don't reproduce.
void hal_crypto_enable(uint32_t iface, uint32_t cipher, uint32_t arg2, uint32_t flag);
// Vendor TX submitter path (libpp) — bridge our heaplessly-built protected frame through
// the vendor esf_buf/ppTxPkt so the MAC's inline CCMP engine encrypts it (the engine only
// runs for frames on this path). ic_get_trc(0,0) returns the default TRC (no association
// needed). See firmware/netstack/hw-crypto-tx-seam.md for the full reversed ABI.
void *esf_buf_alloc(const void *src, int type, uint32_t len);
int ppTxPkt(void *eb, int do_arm);
void *ic_get_trc(uint32_t iface, uint32_t index);
uint32_t ns_tcp_connect(const uint8_t *src, const uint8_t *dst, uint16_t sport, uint16_t dport,
                        uint32_t iss, uint8_t *out, uint32_t cap);
uint32_t ns_tcp_on_ip(uint32_t now_ms, const uint8_t *ip, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns_tcp_enqueue(const uint8_t *data, uint32_t len);          // buffer into the send window
uint32_t ns_tcp_pump_tx(uint32_t now_ms, uint8_t *out, uint32_t cap); // emit next windowed segment
uint32_t ns_tcp_tx_room(void);                                       // free send-window bytes
uint32_t ns_tcp_tick(uint32_t now_ms, uint8_t *out, uint32_t cap); // stack RTO: emits a retransmit when it fires
uint32_t ns_tcp_tx_pending(void);  // send side holds queued/unacked data (RTO + window live)
uint32_t ns_tcp_window_ack(uint8_t *out, uint32_t cap); // window-update ACK after draining rx
void ns_tcp_set_delay_ack(uint32_t on);                  // delayed ACKs (flush every pass)
uint32_t ns_tcp_ack_flush(uint8_t *out, uint32_t cap);   // the selected slot's deferred ACK
uint32_t ns_tcp_recv(uint8_t *out, uint32_t cap);
uint32_t ns_tcp_rx_avail(void);  // received in-order bytes not yet read (ns_tcp_recv)
void ns_tcp_listen(const uint8_t *src, uint16_t sport, uint32_t iss); // passive open (server)
uint32_t ns_tcp_abort(uint8_t *out, uint32_t cap); // RST|ACK to the current peer (0 = none)
uint32_t ns_tcp_seq_diag(uint32_t *out);           // bytes (acked, snd_nxt, high-water)
uint32_t ns_tcp_state();
uint32_t ns_tcp_done_why();  // why the selected connection went Done (tcp::DoneWhy)
uint32_t ns_tcp_snd_una(); // oldest unacked seq — advances on peer ACK (TX forward progress)
uint32_t ns_tcp_rcv_nxt(); // next expected seq — advances on peer data (RX forward progress)
void ns_tcp_set_serving_live(uint32_t live); // arm graceful RST load-shedding (live WS session)
void ns_tcp_set_takeover_ok(uint32_t ok);    // the live session is idle: a newcomer may take it
uint32_t ns_tcp_take_takeover_request();     // 1 = a newcomer asked for the slot (read+clear)
// Server slots (concurrent wss sessions; tcp_slots.rs): every ns_tcp_* call above acts on
// the selected slot, except ns_tcp_on_ip, which demuxes a datagram to its own slot.
uint32_t ns_tcp_slots(void);
void ns_tcp_select(uint32_t slot);
uint32_t ns_tcp_tx_pending_any(void);       // ns_tcp_tx_pending over every slot
uint32_t ns_tcp_slot_state(uint32_t slot);  // ns_tcp_state of a slot, leaving the selection
uint32_t ns_tcp_slot_inflight(uint32_t slot);  // a slot's unacked bytes, leaving the selection
// Vendor lower-MAC RX filter surface (libpp) — set a real STA accept policy so the
// hardware crypto engine does per-address CCMP decrypt instead of promiscuous accept-all.
void ic_set_rx_policy(uint32_t vif, uint32_t a1, uint32_t a2, uint32_t a3);
void ic_rx_enable_bssid_check(uint32_t vif);
void ic_set_mac(uint32_t slot, const uint8_t *mac);
void ic_set_bssid(uint32_t slot, const uint8_t *bssid);
// Continuous STA RX bring-up (no promiscuous), so HW crypto stays inline. Run via the
// ieee80211_ioctl marshal in the WiFi-task context.
void wifi_hw_start(uint32_t vif);
void wifi_hw_stop(uint32_t vif);
uint32_t ic_set_vif(uint32_t vif, uint32_t mode, const uint8_t *mac, uint32_t a3, uint32_t a4);
void pm_disconnected_stop();
void pm_go_to_wake();
int ieee80211_ioctl(void *req);
}
// NB: the on-device effects JIT trampoline (lm_jit_region_ptr/words/arm/sync_icache) is
// provided by main.cpp — building this transport INTO the player gives us the REAL JIT
// (no stub), so fx_bench_jit / jit_soak / led_capture_jit exercise it for real.

// ioctl handler: bring up continuous STA RX in the WiFi-task context.
const uint8_t *g_our_mac_ptr = nullptr;
extern "C" void sta_rx_start_handler(void *req) {
  (void)req;
  wifi_hw_stop(0);
  wifi_hw_start(0);
  ic_set_vif(0, 0, g_our_mac_ptr, 0, 0);
  pm_disconnected_stop();
  pm_go_to_wake();  // force the MAC awake so RX is continuous (not duty-cycled)
}

// No-op promiscuous sink: keeps the RX hardware + all-frames filter enabled but
// stops the vendor from processing/delivering packets, so our ring owns RX.
void IRAM_ATTR sink(void *, wifi_promiscuous_pkt_type_t) {}

NsRxStamps g_ns_rx_stamps = {};
void (*g_ns_reply_hook)(int outcome) = nullptr;
// The stamps are written only by the LM_CTRL_TRACE measurement build (the
// :netstack_transport_ctrltrace library): the shipping image runs none of these timer
// reads on the loop task's RX path.
#if defined(LM_CTRL_TRACE)
#define NS_TRACE(stmt) \
  do {                 \
    stmt;              \
  } while (0)
static inline uint32_t ns_now_us() { return (uint32_t)esp_timer_get_time(); }
#else
#define NS_TRACE(stmt) \
  do {                 \
  } while (0)
#endif

namespace {
constexpr uintptr_t WIFI_MAC_INTR_MAP = 0x60010000;
// No WiFi credentials are baked into the image: they arrive at runtime, over either BLE
// Improv or the wired serial console (the "PROV <ssid> <pass>" command in netstack_loop).
// A WiFi scan (scan_latch_ap) fills the real BSSID/channel once the provisioned SSID is
// known — these are just pre-scan placeholders (a Pi-OUI BSSID), overwritten before auth.
uint8_t g_bssid[6] = {0xb8, 0x27, 0xeb, 0xbb, 0x8d, 0xf8};
uint8_t g_chan = 6;
// Mesh-only member (docs/design/mesh-discovery-invite.md §18): the mesh channel the radio
// camps on, 0 when not camping. While set the board never scans for or joins an AP
// (autonomous() is false) and g_chan is the mesh's. The mesh sets it (wifi_camp).
uint8_t g_camp_ch = 0;
void wifi_camp(uint8_t ch);
uint8_t OUR_MAC[6];
// Rejoin with a stable MAC after a reset (join_guard.h): the unanswered-auth and
// association watches, the MAC ladder (factory -> alternate -> random) and the goodbye.
lm_join::AuthWatch g_authw;
lm_join::ApWatch g_apw;      // an AP that vanishes without a deauth
lm_join::ReturnWatch g_apback;  // ... and is heard again while we look for it
bool g_ap_frame = false;     // the RX path saw a frame of our AP since g_apw's last poll
lm_join::TsfWatch g_tsfw;    // an AP that restarted ...
lm_join::LinkProof g_proof;  // ... or forgot us without saying so
bool g_prov_check = false;   // a wired PROV for the network we are on waits for its verdict
lm_join::AssocWatch g_assocw;
lm_join::MacStep g_mac_step = lm_join::MacStep::kFactory;
uint8_t g_factory_mac[6];
bool g_goodbye_sent = false;  // this MAC's first disassoc + deauth of the boot went out
uint32_t g_seq_jumps = 0;     // sequence-counter jumps while auth goes unanswered (this MAC)
// The radio's next sequence number, carried across a soft reset (crash, watchdog, our own
// restart) so the next boot continues past it (lm_join::carry_pack; garbage after a power
// cut reads invalid). g_seq_cold: console WIFI COLD, the bench's power-cut stand-in.
RTC_NOINIT_ATTR uint32_t s_seq_carry;
bool g_seq_cold = false;
// Console WIFI DEAF (HITL fast_rejoin's fault injection): the NEXT boot ignores the AP's
// Authentication answers while on its factory MAC, as an AP still holding a stale station
// for that MAC behaves (join_guard.h), so the MAC ladder can be timed on a bench AP that
// lets go at once. One boot only (the record is cleared at bring-up).
constexpr uint32_t kDeafMagic = 0xdeaf0c6u;
RTC_NOINIT_ATTR uint32_t s_deaf_next_boot;
bool g_deaf_factory = false;
// Console WIFI M4LOSS, the same for the key handshake: the next boot's first message 4 "is
// lost on the air" (every copy), so the AP repeats message 3.
constexpr uint32_t kM4LossMagic = 0x4a4105u;  // in s_deaf_next_boot: one fault per boot
bool g_m4_loss = false;
// A new AP to join (other credentials, another BSSID): its own unanswered-auth clock,
// and its own goodbye first (it may hold a stale station for this MAC too).
static void join_target_changed() {
  g_authw.new_ap();
  g_goodbye_sent = false;
  g_seq_jumps = 0;
}
// The Sequence Control field: written as 0, the radio FFI stamps the real number.
static inline void put_seq(uint8_t *hdr) {
  hdr[22] = 0;
  hdr[23] = 0;
}
// Active WiFi credentials for the WPA2 PMK, committed at runtime from BLE Improv, the
// wired serial "PROV" command, or — at boot — the NVS store (netstack_restore_credentials,
// written by main.cpp once a provision has leased: see wifi_creds.h). Never baked into the
// image. We only START associating once these are "committed" — see g_creds_ready.
char g_ssid[33];
char g_pass[65];
bool g_creds_ready = false;  // creds committed (BLE Improv, wired PROV, or restored at boot)
bool g_restore_pending = false;  // restored at boot; the PMK derivation starts on the first loop
bool g_using_stored = false;     // the active creds are the stored ones (not a fresh provision)
bool g_scan_matched = false;     // the last scan (boot or background) saw the active SSID
bool g_latch_known = false;      // g_bssid/g_chan are THIS SSID's (scan cache or a sweep),
                                 // even if the last sweep missed it
lm_wifi::Persist g_persist;      // whether/when the active creds still need writing to NVS
lm_wifi::ImprovJoin g_improv_join;  // the last Improv fresh join (re-send coalescing)

// DHCP lease state (DORA).
uint8_t g_offer_ip[4] = {0}, g_server_id[4] = {0};
bool g_have_offer = false, g_leased = false;
// Lease lifetime (option 51) + when it was (re)acquired, for T1 renewal. A commercial
// AP hands short leases and DROPS a client whose lease lapses without renewing — the
// heapless netstack acquired the lease once and never renewed, so it went unreachable
// a lease-time after provisioning (the CoolerKids "works briefly, then dead" symptom).
uint32_t g_lease_secs = 0, g_lease_ms = 0, g_last_renew_ms = 0;
// The lease's subnet mask, router (option 3) and the router's MAC once a one-shot ARP
// who-has (or the router's own ARP traffic) told us. Off-subnet traffic to a peer we have
// never heard from goes to the router's MAC instead of the BSSID: on a mesh or commercial
// AP the AP is not the router (wall-clock.md R2). Unknown -> the BSSID, as before.
uint8_t g_mask[4] = {0}, g_router_ip[4] = {0}, g_router_mac[6] = {0};
bool g_router_known = false, g_router_mac_ok = false;
uint8_t g_arp_tries = 0;
uint32_t g_arp_next_ms = 0;
// The frame being handled: when link_recv reaped it (esp_timer us) and its RX-vector
// stamp (g_rx_hw_ok: the reap kept the vector: the mesh's reap, or while an NTP request is
// out). The SNTP client maps the stamp to the radio's arrival (firmware/sntp stamp.rs).
int64_t g_rx_reap_us = 0;
uint32_t g_rx_hw_us = 0;
bool g_rx_hw_ok = false;
int8_t g_rx_rssi = 0;  // that vector's RSSI
// The incident ring's link view: when a frame from our AP (and its last beacon) arrived, and
// the last RSSI an RX vector gave for one (only kept while the mesh is on or NTP is out).
uint32_t g_inc_rx_ms = 0, g_inc_beacon_ms = 0;
int8_t g_inc_rssi = 0;
bool g_sntp_stamp = false;  // an NTP request is out: reap with the RX vector
uint8_t g_sntp_rxv[92];     // that vector (p2p::RXV_LEN)
const uint8_t GATEWAY[4] = {10, 42, 0, 1};
bool g_pinged = false;
bool g_hwkey = false;
uint32_t g_rekey_serviced = 0; // count of AP group-key rekeys we ACKed (see handle_l3)
void *g_trc = nullptr; // default TRC (ic_get_trc(0,0)) for the ppTxPkt HW-encrypt bridge
bool g_tcp_started = false, g_tcp_requested = false;
// Set by the DHCP handler when our IP changes under a live listener; consumed at the bind
// site to clear the stale TLS/WS session on the re-arm (see the drift-fork note at both sites).
bool g_relisten_new_ip = false;
// A DHCP renewal ACK arrived: re-announce mDNS once (an IP change already restarts the
// full 3-announcement burst), so a browser's cache never outlives our lease.
bool g_mdns_renewed = false;
// The IP the TCP listener is currently bound to (frozen at the ns_tcp_listen bind site). The
// drift-fork check compares the committed lease IP against THIS, not g_offer_ip (which the
// OFFER handler advances to the new IP before the ACK).
uint8_t g_listen_ip[4] = {0};
// De-risk the WSS server path: after the lease, LISTEN on :4433 and echo, instead of the
// outbound TCP-client test. Validates the inbound TCP path (SYN->SYN-ACK->data->ACK) on
// silicon before layering mbedtls TLS on top.
constexpr bool TCP_SERVER = true;
constexpr uint16_t SERVER_PORT = 443;  // the LED Mapper wss:443 the HITL e2e connects to

inline void wreg(uintptr_t a, uint32_t v) { *reinterpret_cast<volatile uint32_t *>(a) = v; }

// Dump the queue-0 TX status block so we can compare a SUCCESSFUL non-secure send with a
// dropped secure send and find the real error-code word/bit (the RE says completion status
// is 0x600A_54E8+qid*0x74, dispatch on (s>>12)&0xf, low byte 0xC0 = TxSecKidErr).
inline void dump_txstat(const char *tag) {
  auto rd = [](uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); };
  Console().printf("TXSTAT[%s] E0=%08x E4=%08x E8=%08x EC=%08x F0=%08x F4=%08x B8=%08x BC=%08x\n",
                tag, rd(0x600A54E0), rd(0x600A54E4), rd(0x600A54E8), rd(0x600A54EC),
                rd(0x600A54F0), rd(0x600A54F4), rd(0x600A54B8), rd(0x600A54BC));
}

// Own-address slot 0 (0x600a405c/60, valid 0x10000) enables hardware auto-ACK for
// our MAC; g_bssid slot 0 (0x600a4000/04, valid 0x80000000) marks our BSS.
void mac_own_bssid() {
  uint32_t lo = OUR_MAC[0] | (OUR_MAC[1] << 8) | (OUR_MAC[2] << 16) | ((uint32_t)OUR_MAC[3] << 24);
  wreg(0x600A405C, lo);
  wreg(0x600A4060, (uint32_t)(OUR_MAC[4] | (OUR_MAC[5] << 8)) | 0x10000);
  uint32_t blo = g_bssid[0] | (g_bssid[1] << 8) | (g_bssid[2] << 16) | ((uint32_t)g_bssid[3] << 24);
  wreg(0x600A4000, blo);
  volatile uint32_t *b = reinterpret_cast<volatile uint32_t *>(0x600A4004);
  *b = (*b & 0xffff0000) | (g_bssid[4] | (g_bssid[5] << 8)) | 0x80000000;
}

// --- WiFi scan: discover the provisioned AP's BSSID + channel (rig-agnostic) ---------
// The baked g_bssid/g_chan only match rig-3. To run on ANY rig, cache every AP the vendor
// scan sees at setup (while its RX path is still intact, before we hijack the MAC), then
// once the provisioner tells us the SSID, latch that AP's real BSSID + channel.
struct ApRec {
  char ssid[33];
  uint8_t bssid[6];
  uint8_t chan;
  int8_t rssi;  // dBm, for the log: a marginal link shows here first
};
ApRec g_scan[24];
uint8_t g_scan_n = 0;
bool g_ap_latched = false;

// Run one blocking vendor scan and cache the results. Called once in setup() before the
// MAC hijack — the vendor WiFi RX is still live there, so its scan machinery works; after
// the hijack we own the ring and the vendor can't scan.
void wifi_scan_cache() {
  wifi_scan_config_t cfg = {};
  cfg.scan_type = WIFI_SCAN_TYPE_ACTIVE;
  esp_err_t e = esp_wifi_scan_start(&cfg, true);  // blocking
  uint16_t n = 0;
  esp_wifi_scan_get_ap_num(&n);
  if (n > 24) n = 24;
  // The full vendor records (~2.2KB for 24) are needed only for this copy-out, so
  // borrow them from the heap at setup instead of pinning them in BSS — all C6
  // SRAM is DMA-capable and the running netstack is short of it (see Session::ws_rx).
  auto *recs = static_cast<wifi_ap_record_t *>(calloc(n ? n : 1, sizeof(wifi_ap_record_t)));
  if (recs) {
    esp_wifi_scan_get_ap_records(&n, recs);
  } else {
    esp_wifi_clear_ap_list();  // still release the driver's scan list
    n = 0;
  }
  g_scan_n = 0;
  for (uint16_t i = 0; i < n && g_scan_n < 24; i++) {
    memcpy(g_scan[g_scan_n].ssid, recs[i].ssid, 32);
    g_scan[g_scan_n].ssid[32] = 0;
    memcpy(g_scan[g_scan_n].bssid, recs[i].bssid, 6);
    g_scan[g_scan_n].chan = recs[i].primary;
    g_scan[g_scan_n].rssi = recs[i].rssi;
    g_scan_n++;
  }
  free(recs);
  esp_wifi_clear_ap_list();  // and any list the driver still holds (a no-op if none)
  Console().printf("[scan] err=%d found=%u AP(s)\n", (int)e, (unsigned)g_scan_n);
  for (uint8_t i = 0; i < g_scan_n; i++)
    Console().printf("[scan]   ssid=\"%s\" bssid=%02x:%02x:%02x:%02x:%02x:%02x ch=%u rssi=%d\n",
                  g_scan[i].ssid, g_scan[i].bssid[0], g_scan[i].bssid[1], g_scan[i].bssid[2],
                  g_scan[i].bssid[3], g_scan[i].bssid[4], g_scan[i].bssid[5], g_scan[i].chan,
                  (int)g_scan[i].rssi);
}

// Once g_ssid is known, find its cached AP and latch the real BSSID + channel + reprogram
// the hardware. Without a match nothing is latched and the join waits for the background
// rescan (below) to find the AP. Returns whether a scan match was applied.
void mark_seen();  // the rejoin-policy clock (below): the network was just seen

// Set when scan_latch_ap() finds no match for the committed SSID in the boot scan's
// cache: the first background sweep then starts at once (first_scan_gap_ms) instead of
// after the policy's first gap. Cleared when a sweep starts or the need goes away.
bool g_boot_scan_missed = false;

bool scan_latch_ap() {
  for (uint8_t i = 0; i < g_scan_n; i++) {
    if (strncmp(g_scan[i].ssid, g_ssid, 32) == 0) {
      memcpy(g_bssid, g_scan[i].bssid, 6);
      g_chan = g_scan[i].chan;
      esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
      mac_own_bssid();  // re-program the hardware BSSID register for the scanned AP
      Console().printf("[t=%lu] [scan] latched \"%s\" -> bssid=%02x:%02x:%02x:%02x:%02x:%02x ch=%u\n", (unsigned long)millis(), g_ssid,
                    g_bssid[0], g_bssid[1], g_bssid[2], g_bssid[3], g_bssid[4], g_bssid[5], g_chan);
      g_scan_matched = true;
      g_latch_known = true;
      mark_seen();
      return true;
    }
  }
  Console().printf("[scan] no scan match for \"%s\" — not joining until the background rescan "
                "finds it\n", g_ssid);
  g_boot_scan_missed = true;
  g_scan_matched = false;
  g_latch_known = false;  // g_bssid is whatever the previous network left there
  return false;
}

// --- Background rescan: find the AP again IN PLACE, never by rebooting (wifi_scan.h) ----
// The vendor scan above only works before the MAC hijack, so it used to be repeated by
// esp_restart() — killing the running effect every 20 s while a stored network was absent.
// Now the netstack sweeps the channels itself from the loop (we already receive every
// frame in all-frames mode), one non-blocking hop per pass, while render keeps going.
lm_wifi_scan::ScanSchedule g_scan_sched;
lm_wifi_scan::ImprovScanReport g_improv_scan;  // Improv: report an SSID no sweep can see
lm_join::PskRejectWatch g_psk_watch;  // Improv: report a password the AP rejects in seconds
lm_join::LastGoodNetwork g_last_good;  // where a rejected password falls back to (D-74)
bool g_fallback_pending = false;       // set by the report; netstack_loop does the switch
lm_wifi_scan::ChannelHop g_hop;
// BLE supervision timeouts asked of the central: the connect-time one (ble_ffi.rs) and
// the longer one for an Improv fresh join, asked when the credentials arrive and put back
// by a failure report or the redirect. The join's Wi-Fi-active stretches (a wrong password's 4-way
// retries, ~5.6 s to the verdict; the sweeps of an SSID no sweep has seen, ~33 s) can
// leave connection events unserviced for more than 6 s on rig-2, and the link then dies
// (0x08) before the report that it was waiting for goes out (improv_wrong_password,
// improv_fresh_join). A central that declines (iOS caps it at 6 s) keeps its parameters.
constexpr uint32_t kBleSupervisionMs = 6000;
constexpr uint32_t kImprovWaitSupervisionMs = 20000;
// Ask the central for `ms` unless the link already has it (each request is one more LL
// connection update, whose instant a starved link can miss).
static void improv_supervision(uint32_t ms) {
  if (improv_ble_central_connected() && ns_ble_supervision_10ms() != ms / 10)
    improv_ble_request_supervision_timeout(ms);
}
// A wrong password reported on a board with no network to fall back to: the join holds
// its next auth until the central has the report (LL-acked) or leaves, for at most this
// long. Re-driving the join at once kept the AP's 4-way retransmits and our M2s on the air
// right while the error notify waited for a serviced connection event (rig-2: never acked,
// link lost 0x08). millis() of the report, 0 when not holding.
constexpr uint32_t kRejectReportHoldMs = 4000;
uint32_t g_reject_report_ms = 0;
bool g_force_sweep = false;   // console WIFI SCAN: one sweep now
bool g_sweep_forced = false;  // the running sweep was forced (not scheduled)
bool g_force_giveup = false;  // console WIFI GIVEUP: take the next MAC-ladder step now
uint32_t g_scan_blind = 0;    // console WIFI SCANMISS n: the next n sweeps hear nothing (HITL)

// --- Rejoin policy (wifi_scan.h Policy; set by the app via netstack_set_wifi_policy) ----
lm_wifi_scan::Policy g_policy;
bool g_radio_up = false;         // esp_wifi started + MAC hijacked (never, in offline mode)
bool g_silent = false;           // offline at runtime: radio initialised but no TX, MAC asleep
uint32_t g_window_until = 0;     // manual mode: a commanded / provisioned join window (ms)
bool g_policy_changed = false;   // a provision changed the mode itself (the app persists it)
bool g_scan_decayed = false;     // auto: the sparse period is in force
bool g_link_reset_pending = false;  // going offline: drop the join state on the next loop
bool g_authenticating = true;    // mirror of the loop's join state (st == AUTH), for status
#if defined(LM_MESH_SPIKE)
bool g_mspike_hold = false;      // mesh spike (M3a): radio up, never scan or join (MESH IDLE)
#endif
// Network last seen (a scan match or a lease), as seconds of uptime; unseen time carried
// over from previous boots (main.cpp persists it, so a nightly power cycle doesn't reset
// the decay clock).
uint32_t g_seen_at_s = 0;
uint32_t g_unseen_base_s = 0;

uint32_t uptime_s() { return (uint32_t)(millis() / 1000u); }
uint32_t unseen_s() { return g_unseen_base_s + (uptime_s() - g_seen_at_s); }
bool g_seen_this_boot = false;   // a scan matched / a lease came this boot
void mark_seen() {
  g_seen_this_boot = true;
  g_unseen_base_s = 0;
  g_seen_at_s = uptime_s();
}
// Whether the board may scan / join on its own right now.
bool autonomous(uint32_t now_ms) {
  if (!g_radio_up || g_silent) return false;
  if (g_camp_ch) return false;  // a mesh-only member never joins an AP (§18)
#if defined(LM_MESH_SPIKE)
  if (g_mspike_hold) return false;
#endif
  switch (g_policy.mode) {
    case lm_wifi_scan::kModeAuto:
    case lm_wifi_scan::kModeFixed:
      return true;
    case lm_wifi_scan::kModeManual:
      return g_window_until != 0 && lm_wifi_scan::at_or_after(g_window_until, now_ms);
    default:
      return false;
  }
}

// Tune to `ch` and ask for the wanted SSID there (a hidden AP answers a directed probe).
void bgscan_tune(uint8_t ch) {
  esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
  uint8_t f[80];
  size_t n = lm_wifi_scan::build_probe_req(f, sizeof f, OUR_MAC, g_ssid, 0);  // seq: the FFI's
  if (n) ns_mac_send(f, (uint32_t)n, 0);
}

// A frame from the RX drain: while a sweep runs, note a beacon / probe response for our SSID.
void bgscan_on_frame(const uint8_t *rx, uint32_t n) {
  if (!g_hop.active() || n < 36 || (rx[0] != 0x80 && rx[0] != 0x50)) return;
  if (g_scan_blind) return;  // HITL: simulate a sweep that can't hear the AP (coex, range)
  uint8_t bssid[6], ch = 0;
  if (lm_wifi_scan::bss_for_ssid(rx, n, g_ssid, g_hop.channel(), bssid, &ch)) g_hop.on_match(bssid, ch);
}

// Remember a background-scan result in the scan cache (so a later re-latch of the same
// SSID — a repeated PROV / Improv — finds it too).
void scan_cache_put(const char *ssid, const uint8_t bssid[6], uint8_t ch) {
  uint8_t i = 0;
  while (i < g_scan_n && strncmp(g_scan[i].ssid, ssid, 32) != 0) i++;
  if (i == g_scan_n) {
    if (g_scan_n < sizeof g_scan / sizeof g_scan[0]) {
      g_scan_n++;
    } else {
      i = g_scan_n - 1;  // full: the newest result replaces the last entry
    }
  }
  strncpy(g_scan[i].ssid, ssid, 32);
  g_scan[i].ssid[32] = 0;
  memcpy(g_scan[i].bssid, bssid, 6);
  g_scan[i].chan = ch;
}

// Stop a sweep (new credentials, or it finished without a match): back on the join channel.
void bgscan_cancel() {
  if (!g_hop.active()) return;
  g_hop.cancel();
  esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
}

int mgmt_hdr(uint8_t *f, uint8_t fc) {
  int n = 0;
  f[n++] = fc; f[n++] = 0x00;
  f[n++] = 0x00; f[n++] = 0x00;
  memcpy(f + n, g_bssid, 6); n += 6;
  memcpy(f + n, OUR_MAC, 6); n += 6;
  memcpy(f + n, g_bssid, 6); n += 6;
  put_seq(f); n += 2;
  return n;
}
#if defined(LM_WPA3)
// WPA3 (//firmware/sae, wpa3_ffi.rs): the join sequence and the link live there; this file
// carries the frames. The state is on the heap, from the first try to join until a WPA2 lease
// or, on WPA3, for the link's life.
extern "C" {
uint32_t ns_wpa3_size(void);
void ns_wpa3_target(uint8_t *mem, const uint8_t *ap, const uint8_t *own, const char *ssid, uint32_t ssid_len,
                    const char *pass, uint32_t pass_len);
uint8_t *ns_wpa3_end(void);
void ns_wpa3_beacon(const uint8_t *ies, uint32_t len);
uint32_t ns_wpa3_poll(uint32_t now_ms, uint8_t *out);
uint32_t ns_wpa3_on_auth(uint32_t now_ms, const uint8_t *body, uint32_t len, uint8_t *out);
uint32_t ns_wpa3_mode(void);
void ns_wpa3_ended(uint32_t now_ms);
void ns_wpa3_leased(void);
uint32_t ns_wpa3_elements(uint8_t *out);
uint32_t ns_wpa3_on_eapol(const uint8_t *f, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns_wpa3_on_mgmt(uint32_t now_ms, const uint8_t *f, uint32_t len, uint8_t *out);
uint32_t ns_wpa3_goodbye(uint32_t reason, uint8_t *out);
uint32_t ns_wpa3_verdict(void);
uint32_t ns_wpa3_have(void);
uint32_t ns_wpa3_deriving(void);

// The chip's elliptic curve unit (the IDF's ecc_impl.h; not on this file's include path).
typedef struct {
  uint8_t x[32], y[32];  // little-endian
  unsigned len;
} LmEccPoint;
int esp_ecc_point_multiply(const LmEccPoint *point, const uint8_t *scalar, LmEccPoint *result, bool verify_first);

struct NsWpa3Part {
  const uint8_t *p;
  uint32_t n;
};
void ns_wpa3_sha256(const NsWpa3Part *parts, uint32_t n, uint8_t *out) {
  mbedtls_sha256_context h;
  mbedtls_sha256_init(&h);
  mbedtls_sha256_starts(&h, 0);
  for (uint32_t i = 0; i < n; i++) mbedtls_sha256_update(&h, parts[i].p, parts[i].n);
  mbedtls_sha256_finish(&h, out);
  mbedtls_sha256_free(&h);
}
int32_t ns_wpa3_ecc_mul(const uint32_t *k, const uint32_t *px, const uint32_t *py, uint32_t *ox, uint32_t *oy) {
  LmEccPoint p, r = {};
  memcpy(p.x, px, 32);
  memcpy(p.y, py, 32);
  p.len = 32;
  if (esp_ecc_point_multiply(&p, (const uint8_t *)k, &r, true) != 0) return -1;
  uint8_t any = 0;
  for (int i = 0; i < 32; i++) any |= r.x[i] | r.y[i];
  memcpy(ox, r.x, 32);
  memcpy(oy, r.y, 32);
  return any ? 0 : -1;
}
void ns_wpa3_random(uint8_t *out, uint32_t n) { esp_fill_random(out, n); }
}
#endif

int build_auth(uint8_t *f) {
  int n = mgmt_hdr(f, 0xb0);
  f[n++] = 0x00; f[n++] = 0x00; f[n++] = 0x01; f[n++] = 0x00; f[n++] = 0x00; f[n++] = 0x00;
  return n;
}
// Deauthentication (reason 3: STA leaving). Sent before a planned restart, and before the
// first auth of a boot: with a stable (factory) MAC the AP may still hold the previous
// boot's association for us; an explicit deauth clears it so the fresh auth/assoc/4-way
// starts clean (we never negotiate PMF, so the AP takes this unprotected frame; see
// join_guard.h for when an AP still ignores it).
int build_deauth(uint8_t *f) {
  int n = mgmt_hdr(f, 0xc0);
  f[n++] = 0x03; f[n++] = 0x00;
  return n;
}
// Disassociation (reason 8: STA leaving the BSS) — sent with the deauth, since some APs
// tear a station down on one but not the other.
int build_disassoc(uint8_t *f) {
  int n = mgmt_hdr(f, 0xa0);
  f[n++] = 0x08; f[n++] = 0x00;
  return n;
}
int build_assoc(uint8_t *f) {
  int n = mgmt_hdr(f, 0x00);
  f[n++] = 0x31; f[n++] = 0x04; f[n++] = 0x0a; f[n++] = 0x00;
  // SSID element MUST be the ACTIVE (provisioned) SSID, not the baked default: the AP
  // rejects an Association Request whose SSID element doesn't match its own with status 38
  // (INVALID_PARAMETERS). Using the baked SSID silently "worked" only on the rig whose name
  // happened to equal the default (rig-3); on any other rig assoc was declined. g_ssid is
  // committed (fallback or BLE) before we ever reach ASSOC, so it's always populated here.
  int sl = strlen(g_ssid); f[n++] = 0x00; f[n++] = (uint8_t)sl;
  memcpy(f + n, g_ssid, sl); n += sl;
  // Supported Rates + Extended Supported Rates: the full 802.11g set (1, 2, 5.5, 11, 6,
  // 9, 12, 18 | 24, 36, 48, 54 Mb/s). An AP refuses a STA that lacks any rate in its
  // BSSBasicRateSet with status 18 (ASSOC_DENIED_RATES), and an AP with 802.11b off
  // makes 6/12/24 basic: macOS's host-AP mode (hitl-rig-mac-2's bench AP) did exactly
  // that, "assoc status=18" on every try, while the old set (11b + 9/18/36/54) still
  // passed on APs whose basic set is the 11b rates.
  const uint8_t r[] = {0x01, 0x08, 0x82, 0x84, 0x8b, 0x96, 0x0c, 0x12, 0x18, 0x24,
                       0x32, 0x04, 0x30, 0x48, 0x60, 0x6c};
  memcpy(f + n, r, sizeof(r)); n += sizeof(r);
  // RSN IE: group=CCMP, pairwise=CCMP, AKM=PSK, caps=0 (no PMF). The group cipher
  // (bytes 00-0f-ac-04) MUST be one this stack actually implements — it is CCMP-only,
  // no TKIP — and match a modern WPA2/WPA3 AP, which uses CCMP/AES for the group key.
  // It was 00-0f-ac-02 (TKIP): the rig AP tolerated that, but a real home AP rejects
  // the Association Request with status 41 (INVALID_GROUP_CIPHER) — exactly the
  // "assoc status=41" seen against a home network.
  const uint8_t rsn[] = {0x30, 0x14, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00, 0x00,
                         0x0f, 0xac, 0x04, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x02, 0x00, 0x00};
#if defined(LM_WPA3)
  if (ns_wpa3_mode() == 2) n += ns_wpa3_elements(f + n);
  else
#endif
  { memcpy(f + n, rsn, sizeof(rsn)); n += sizeof(rsn); }
  // WMM Information Element (WFA OUI 00-50-f2, OUI-type 2, subtype 0, version 1, QoS
  // Info 0). Without it the AP admits us as a legacy non-QoS STA; with it we're a QoS
  // STA, which is what lets us send QoS Data frames the AP will bridge (real clients
  // are all QoS — confirmed over-the-air; our non-QoS uplink was silently dropped).
  const uint8_t wmm[] = {0xdd, 0x07, 0x00, 0x50, 0xf2, 0x02, 0x00, 0x01, 0x00};
  memcpy(f + n, wmm, sizeof(wmm)); n += sizeof(wmm);
  return n;
}
int build_eapol_data(uint8_t *f, const uint8_t *e, int el) {
  int n = 0;
  f[n++] = 0x08; f[n++] = 0x01; f[n++] = 0x00; f[n++] = 0x00;
  memcpy(f + n, g_bssid, 6); n += 6;
  memcpy(f + n, OUR_MAC, 6); n += 6;
  memcpy(f + n, g_bssid, 6); n += 6;
  f[n++] = 0x00; f[n++] = 0x00;
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x88, 0x8e};
  memcpy(f + n, llc, sizeof(llc)); n += sizeof(llc);
  memcpy(f + n, e, el); n += el;
  return n;
}

uint16_t ip_csum(const uint8_t *d, int len) {
  uint32_t s = 0;
  for (int i = 0; i + 1 < len; i += 2) s += (d[i] << 8) | d[i + 1];
  if (len & 1) s += d[len - 1] << 8;
  while (s >> 16) s = (s & 0xffff) + (s >> 16);
  return ~s & 0xffff;
}

// Build a DHCP message (DISCOVER=1 or REQUEST=3) as an L2 payload: LLC/SNAP + IPv4 +
// UDP + BOOTP/DHCP. For REQUEST, `req_ip`/`server_id` (4 bytes each, else nullptr)
// add the Requested-IP (50) and Server-Id (54) options. Returns the payload length.
int build_dhcp(uint8_t *p, const uint8_t *mac, uint32_t xid, uint8_t msg_type,
               const uint8_t *req_ip, const uint8_t *server_id, uint16_t flags) {
  int n = 0;
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x00};
  memcpy(p + n, llc, 8); n += 8;           // LLC/SNAP, EtherType IPv4
  int ip_off = n;
  // DHCP body: 236 fixed + magic(4) + options
  uint8_t dhcp[300]; int d = 0;
  dhcp[d++] = 1; dhcp[d++] = 1; dhcp[d++] = 6; dhcp[d++] = 0; // op/htype/hlen/hops
  dhcp[d++] = xid >> 24; dhcp[d++] = xid >> 16; dhcp[d++] = xid >> 8; dhcp[d++] = xid;
  dhcp[d++] = 0; dhcp[d++] = 0;             // secs
  // flags (dhcp_request_flags): 0x8000 asks for a BROADCAST reply. Unleased, we have no
  // configured IP; a server that honors a unicast-reply request (RFC 2131 §4.1) sends it
  // to chaddr + yiaddr (dnsmasq injects the ARP entry), but one that ARPs for yiaddr first
  // never gets an answer (our ARP responder only knows g_offer_ip, 0 at DISCOVER), so the
  // broadcast request stays on every other try. A broadcast reply comes back
  // group-addressed (GTK path, no MAC retries); a unicast one is ACKed and retried.
  dhcp[d++] = flags >> 8; dhcp[d++] = flags & 0xff;
  memset(dhcp + d, 0, 16); d += 16;         // ciaddr/yiaddr/siaddr/giaddr
  memcpy(dhcp + d, mac, 6); memset(dhcp + d + 6, 0, 10); d += 16; // chaddr
  memset(dhcp + d, 0, 64 + 128); d += 192;  // sname + file
  dhcp[d++] = 0x63; dhcp[d++] = 0x82; dhcp[d++] = 0x53; dhcp[d++] = 0x63; // magic cookie
  dhcp[d++] = 53; dhcp[d++] = 1; dhcp[d++] = msg_type; // DHCP message type
  if (req_ip) { dhcp[d++] = 50; dhcp[d++] = 4; memcpy(dhcp + d, req_ip, 4); d += 4; } // requested IP
  if (server_id) { dhcp[d++] = 54; dhcp[d++] = 4; memcpy(dhcp + d, server_id, 4); d += 4; } // server id
  // param req: mask, router, DNS, NTP servers (the SNTP client, D-561), lease time
  dhcp[d++] = 55; dhcp[d++] = 5; dhcp[d++] = 1; dhcp[d++] = 3; dhcp[d++] = 6; dhcp[d++] = 42;
  dhcp[d++] = 51;
  dhcp[d++] = 255;                          // end
  int udp_len = 8 + d;
  int ip_len = 20 + udp_len;
  // IPv4 header
  uint8_t *ip = p + ip_off;
  ip[0] = 0x45; ip[1] = 0x00; ip[2] = ip_len >> 8; ip[3] = ip_len & 0xff;
  ip[4] = 0; ip[5] = 0; ip[6] = 0x00; ip[7] = 0x00; // id, flags/frag
  ip[8] = 64; ip[9] = 17;                    // TTL, proto=UDP
  ip[10] = 0; ip[11] = 0;                    // checksum (fill below)
  memset(ip + 12, 0, 4);                     // src 0.0.0.0
  memset(ip + 16, 0xff, 4);                  // dst 255.255.255.255
  uint16_t c = ip_csum(ip, 20); ip[10] = c >> 8; ip[11] = c & 0xff;
  n += 20;
  // UDP header + DHCP body (UDP checksum 0 = disabled for IPv4)
  uint8_t *udp = p + n;
  udp[0] = 0; udp[1] = 68; udp[2] = 0; udp[3] = 67; // src 68 -> dst 67
  udp[4] = udp_len >> 8; udp[5] = udp_len & 0xff; udp[6] = 0; udp[7] = 0;
  n += 8;
  memcpy(p + n, dhcp, d); n += d;
  return n;
}

// Build an ICMP echo-request as an L2 payload: LLC/SNAP + IPv4 + ICMP.
// src/dst are 4-byte IPv4 addresses. Returns the payload length.
int build_ping(uint8_t *p, const uint8_t *src, const uint8_t *dst, uint16_t seq) {
  int n = 0;
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x00};
  memcpy(p + n, llc, 8); n += 8;
  uint8_t icmp[16];
  icmp[0] = 8; icmp[1] = 0; icmp[2] = 0; icmp[3] = 0; // echo request, csum later
  icmp[4] = 0x12; icmp[5] = 0x34;                     // id
  icmp[6] = seq >> 8; icmp[7] = seq & 0xff;           // seq
  const char *pl = "heapless"; memcpy(icmp + 8, pl, 8); // 8 bytes payload
  uint16_t ic = ip_csum(icmp, 16); icmp[2] = ic >> 8; icmp[3] = ic & 0xff;
  int ip_len = 20 + 16;
  uint8_t *ip = p + n;
  ip[0] = 0x45; ip[1] = 0; ip[2] = ip_len >> 8; ip[3] = ip_len & 0xff;
  ip[4] = 0x56; ip[5] = 0x78; ip[6] = 0x40; ip[7] = 0x00; // id, DF
  ip[8] = 64; ip[9] = 1;                                   // TTL, proto=ICMP
  ip[10] = 0; ip[11] = 0;
  memcpy(ip + 12, src, 4); memcpy(ip + 16, dst, 4);
  uint16_t c = ip_csum(ip, 20); ip[10] = c >> 8; ip[11] = c & 0xff;
  n += 20;
  memcpy(p + n, icmp, 16); n += 16;
  return n;
}

// HARDWARE CCMP encrypt via the vendor ppTxPkt bridge. `frame` is a bare protected QoS
// data MPDU: [26-byte 802.11 QoS header, FC Protected bit set, addr1=g_bssid][LLC/SNAP + L3
// CLEARTEXT] — NO CCMP header (the HW inserts the 8-byte IV after the header, encrypts the
// payload, and appends the 8-byte MIC). All magic numbers are decomp-verified; the two
// hang risks (txdesc.word4[11:8]=cipher, word4[7:4]=qclass) are set to CCMP=3 / TID0=2.
// See hw-crypto-tx-seam.md.
// TX refusals (no TRC yet, or the vendor's esf buffer pool full), counted for
// netstack_osc_stats: the HW path gives no other sign a frame never went out.
uint32_t g_tx_refused = 0;
uint32_t g_tx_pp_err = 0;           // ppTxPkt returned nonzero
uint32_t g_coex_yields = 0;         // radio handed to BLE (coex_timer_cb)
uint32_t g_tx_refused_run = 0;      // in the current run of refusals
int64_t g_tx_refused_run_us = 0;    // when it started

bool tx_hw_encrypt(const uint8_t *frame, int frame_len) {
  if (!g_trc) {
    g_tx_refused++;
    return false;
  }
  // `frame` is [8-byte HW-TX-header pad][26-byte QoS 802.11 hdr][LLC + L3 cleartext]; the
  // 8-byte pad is where ppProcTxSecFrame's secure branch writes the HW header (it does NOT
  // do its own reservation when the 0x2000 flag is pre-set). +16 room for CCMP IV(8)+MIC(8).
  void *eb = esf_buf_alloc(frame, 1, frame_len + 16);
  if (!eb) {               // pool full -> bounded back-pressure
    g_tx_refused++;
    if (g_tx_refused_run++ == 0) g_tx_refused_run_us = esp_timer_get_time();
    return false;
  }
  uint8_t *e = static_cast<uint8_t *>(eb);
  *reinterpret_cast<uint16_t *>(e + 0x14) = 0x1a + 8; // hdrlen incl the pre-reserved 8-byte HW hdr
  *reinterpret_cast<uint16_t *>(e + 0x24) |= 0x2000;  // "8-byte HW hdr already reserved" -> secure
                                                       // branch uses frame_ptr+8 as the 802.11 hdr
  *reinterpret_cast<void **>(e + 0x2c) = g_trc;     // default TRC (rate sched + gate byte +0x86=1)
  uint8_t *td = *reinterpret_cast<uint8_t **>(e + 0x34); // txdesc (= eb+0x48)
  td[4] = 0x20;                                      // word1 byte0: (qclass 2 << 4) | tid 0
  // word0: bit18 (0x40000) -> ppProcTxSecFrame SECURE branch (sets the 0x20000000 HW-encrypt
  // flag); bit0 HW-crypto request; bit3 QoS-data.
  *reinterpret_cast<uint32_t *>(td + 0x00) |= 0x40000u | 0x1u | 0x8u;
  *reinterpret_cast<uint32_t *>(td + 0x10) = 0x320; // word4: cipher(CCMP)=3, qclass=2, if0, queue=0
  td[0x2a] = 1; td[0x2e] = 1;                        // descriptor valid/ready bytes
  uint32_t w0_before = *reinterpret_cast<uint32_t *>(td + 0x00);
  int ret = ppTxPkt(eb, 1);                          // 1 = arm/transmit now
  if (ret != 0) g_tx_pp_err++;
  static int dbg = 0;
  if (dbg++ < 3) {
    // After ppTxPkt: word0 bit29(0x20000000)=secure-branch-encrypt, bit30(0x40000000)=else
    // branch; word4[23:20]=HW queue (set by ppMapTxQueue, nonzero = mapped).
    auto rd = [](uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); };
    Console().printf("PPTX ret=%d w0 %08x->%08x w4=%08x hdrlen=%u qos24=%04x | hdrdesc0=%08x 54E8=%08x plcp[0..2]=%08x %08x %08x\n",
                  ret, w0_before, *reinterpret_cast<uint32_t *>(td + 0x00),
                  *reinterpret_cast<uint32_t *>(td + 0x10), *reinterpret_cast<uint16_t *>(e + 0x14),
                  *reinterpret_cast<uint16_t *>(e + 0x24), *reinterpret_cast<uint32_t *>(e + 0x3c),
                  rd(0x600A54E8), rd(0x600A4D6C), rd(0x600A4D5C), rd(0x600A4D4C));
  }
  return true;
}

// The ONE outbound frame, built in place down the stack (zero-copy): TCP writes its
// segment straight into the IP slot (tx_ip_slot), send_ip prepends the LLC/SNAP header in
// front of it, and tx_l2 the QoS 802.11 header + the 8-byte HW-TX pad in front of that.
// Replaces a 1.6-1.7 KB buffer per layer (two on the stack of every TLS write, five static
// per-call-site segment buffers). loopTask-only, and every fill is transmitted before the
// next one can start (the vendor TX path copies the frame), so one buffer suffices.
constexpr int kTxPad = 8;                     // HW-TX header pad (ppTxPkt's secure branch)
constexpr int kTxL2 = kTxPad + 26;            // payload offset: after the QoS 802.11 header
constexpr int kTxIp = kTxL2 + 8;              // IP packet offset: after LLC/SNAP
constexpr uint32_t kTxIpCap = 1600;
// Room after the largest payload for the CCMP MIC: the software-encrypt fallback (no
// hardware key yet) protects the frame in place in g_txf, with no second buffer.
constexpr int kTxMic = 8;
uint8_t g_txf[kTxIp + kTxIpCap + kTxMic];
uint8_t *tx_ip_slot() { return g_txf + kTxIp; }

// Build + CCMP-encrypt + transmit a DHCP message (DISCOVER/REQUEST) to the AP.
// Transmit an L2 frame: `hdr` is the 24-byte 802.11 header (Protected bit set), `payload`
// is LLC/SNAP + L3 — ideally already in place at g_txf + kTxL2 (send_ip's path); any other
// buffer is copied there first. With HW crypto active (g_hwkey) hand a plaintext QoS MPDU to
// the vendor ppTxPkt bridge and let the MAC insert the CCMP header + encrypt; otherwise
// software-encrypt. Returns the enc'd length or the plaintext length. `label` is logged.
// TX pacing. The direct-submission MAC path gives no completion we can read (the
// descriptor OWN bit never clears, PLCP0's enable bit never clears, and the queue status
// block does not reliably change for a large frame), and arming queue 0 while its previous
// frame is still on air loses that frame: a 1400 + 177 B TCP reply lost its first segment
// nearly every time, and the RTO's resend of the same pair lost it again (the #358
// "DEVICE SILENT" trace-dump stall). So never arm before the previous frame's worst-case
// airtime has passed: 6 Mb/s legacy OFDM (4/3 us per byte) plus preamble, SIFS and the
// AP's ACK. A frame sent after an idle gap pays nothing.
//
// Paced on the rate the frame actually goes out at (mesh M3a, docs/design/mesh-m3a.md):
// this path's PLCP1 rate field is 0, so every frame is 1 Mb/s DSSS (long preamble), not
// the 6 Mb/s OFDM the old formula assumed: a 1400-byte segment is ~11.4 ms on air, not
// ~2 ms. 192 us PLCP + 8 us/byte (incl. FCS) + SIFS + a 1 Mb/s ACK (304 us) + margin;
// bounded at 16 ms (a 1700-byte frame).
//
// The mesh (mesh_glue.h, while on) shares queue 0: tx_pace_before first lets an in-flight
// mesh frame complete (its ACK or timeout; never arming another), and the mesh never arms
// before this path's frame is off the air (lm_mesh_tx_idle).
static uint32_t g_tx_busy_until_us = 0;
static void *g_mesh = nullptr;  // the mesh (mesh_ffi.rs), while on: the only static it costs
extern "C" uint32_t ns_mesh_settle(void *m, int64_t now_us) __attribute__((weak));
// The mesh's IP leg (splanc_mesh::ip_leg): datagrams to kMeshIpPort from host members.
extern "C" uint32_t ns_mesh_ip_rx(void *m, const uint8_t *ip, uint16_t port, const uint8_t *l2, const uint8_t *data,
                                  uint32_t len, int64_t now_us) __attribute__((weak));
extern "C" uint32_t ns_mesh_ip_flush(void *m, int64_t now_us) __attribute__((weak));
constexpr uint32_t kTxPaceCapUs = 16000;
static void tx_pace_before() {
  if (g_mesh) {
    const int64_t t0 = esp_timer_get_time();
    while (ns_mesh_settle(g_mesh, esp_timer_get_time()) && esp_timer_get_time() - t0 < kTxPaceCapUs) {
    }
  }
  const uint32_t now = (uint32_t)esp_timer_get_time();
  int32_t left = (int32_t)(g_tx_busy_until_us - now);
  if (left <= 0) return;
  if (left > (int32_t)kTxPaceCapUs) left = kTxPaceCapUs;
  const uint32_t end = now + (uint32_t)left;
  while ((int32_t)(end - (uint32_t)esp_timer_get_time()) > 0) {
  }
}
// Airtime of a `frame_len`-byte (no FCS) frame at 1 Mb/s plus SIFS and the AP's ACK, us.
static uint32_t tx_airtime_1m_us(uint32_t frame_len) { return 192 + (frame_len + 4) * 8 + 10 + 304; }
// The mesh backhaul's view of the shared pacing (mesh_ffi.rs's Radio).
extern "C" uint32_t lm_mesh_tx_idle() {
  return (int32_t)(g_tx_busy_until_us - (uint32_t)esp_timer_get_time()) <= 0;
}
extern "C" void lm_mesh_tx_hold(uint32_t us) { g_tx_busy_until_us = (uint32_t)esp_timer_get_time() + us; }

// Unicast data to the AP with an ACK and software MAC retries. The plain ns_mac_send path
// arms with "no ACK expected" (PLCP0 ack-type 0), so the MAC never learns a frame was lost
// and nothing re-sends it below TCP. On a marginal uplink that is fatal for long frames: at
// 1 Mb/s a 1.3 KB segment is ~11 ms on air, and on SilviasLamp (Nov 2026) echo replies were
// lost 10 % at 84 B, 50 % at 428 B, 85 % at 1 KB and 100 % at 1.4 KB, so a 1247 B wss reply
// and every TCP resend of it vanished and the app hung at "syncing clock". Every real STA
// retries up to ~7 times at the MAC; the C6 does that in software (lmacProcessTxComplete),
// and mesh M3a validated the recipe on this path (docs/design/mesh-m3a.md): ack-type 1,
// poll completion, re-arm with the Retry bit and the SAME sequence number after a growing
// backoff (2, 4, 6 ms + jitter) so the attempts don't all land in one BLE event. The Retry
// bit is masked out of the CCMP AAD, so the already-encrypted frame is re-sent as is; a
// duplicate from a lost ACK is dropped by the AP's sequence/replay check. The ACK wait and
// the no-completion hold use the 1 Mb/s airtime: an upper bound at every rate.
uint8_t g_tx_tries = 7;  // console WIFI TXTRIES n
// Data TX rate: adaptive by default (rate_ctl.h: per-rate ACK success, best expected
// throughput first, probes, a retry chain down to the most reliable rate and 1 Mb/s last).
// The path used to send everything at 1 Mb/s, the bring-up template's rate field 0, and on
// a marginal uplink the loss is per unit of airtime: SilviasLamp, 20 pings per cell, loss at
// 56/700/1400 B with retries: 1 Mb/s 0/0/85 %, 2 Mb/s 0/5/10 %, 5.5-24 Mb/s ~0/0/0 %.
// Console WIFI TXRATE <code> pins a rate (wifi_phy_rate_t: 0/1/2/3 = 1/2/5.5/11 Mb/s,
// 0xB/0xA/0xE/0x9/0xD/0x8/0xC = 6-54 Mb/s; the last attempt still drops to 1 Mb/s);
// WIFI TXRATE auto resumes adaptation; WIFI TXRC prints the table.
lm_rate::RateCtl g_rc;
bool g_tx_rate_fixed = false;
uint8_t g_tx_rate = 0x0B;      // the pinned rate (g_tx_rate_fixed)
uint8_t g_rc_bssid[6] = {0};   // the AP the controller's statistics belong to
uint32_t g_txr_frames = 0;     // frames sent on the ACKed path
uint32_t g_txr_first = 0;      // ACKed on the first attempt
uint32_t g_txr_retried = 0;    // ACKed after one or more retries
uint32_t g_txr_failed = 0;     // every attempt went unACKed
uint32_t g_txr_nocompl = 0;    // attempts with no completion reported in time
uint32_t g_txr_max_us = 0;     // longest time spent on one frame, all attempts (since last stats)
uint32_t g_txr_late = 0;       // completions first seen after the ACK wait's deadline (preempted poll)
extern "C" uint32_t lm_prio_below_render() __attribute__((weak));
extern "C" void lm_prio_restore(uint32_t prio) __attribute__((weak));
// The first part of a frame's ACK wait that spins (see tx_send_acked): longer than an
// attempt's airtime + ACK at 6 Mb/s and up.
constexpr uint32_t kTxFastPollUs = 2000;
// Poll queue 0 for the frame armed at `t0` until `limit_us` after it, spinning, or with
// `nap` sleeping a tick between looks. The completion is checked BEFORE the deadline, every
// pass: a poll that got the CPU back past its deadline still sees a frame that completed
// meanwhile, instead of calling it lost and re-sending an MPDU the AP already ACKed.
static bool tx_poll_done(uint32_t t0, uint32_t limit_us, uint32_t *pmd, bool nap = false) {
  for (;;) {
    if (ns_mac_tx_done(0, pmd)) return true;
    if ((uint32_t)esp_timer_get_time() - t0 >= limit_us) return false;
    if (nap) vTaskDelay(1);
  }
}
// Sleep (ticks, rounded up) for a wait of `us`: the backoff between attempts.
static void tx_nap_us(uint32_t us) {
  const uint32_t until = (uint32_t)esp_timer_get_time() + us;
  while ((int32_t)(until - (uint32_t)esp_timer_get_time()) > 0) vTaskDelay(1);
}
// tx_pace_before would wait longer than the fast window (or the mesh has a frame in flight).
static bool tx_pace_long() {
  if (g_mesh && ns_mesh_settle(g_mesh, esp_timer_get_time())) return true;
  return (int32_t)(g_tx_busy_until_us - (uint32_t)esp_timer_get_time()) > (int32_t)kTxFastPollUs;
}
// The uplink's longest blip: the first attempt with no completion -> the next ACKed frame
// (a hung queue, or the MAC holding frames back while BLE has the radio), last / max us.
static uint32_t g_stall_since_us = 0;
static uint32_t g_stall_us[2] = {0, 0};
static void tx_send_acked(uint8_t *frame, uint32_t flen) {
  const uint32_t air = tx_airtime_1m_us(flen);
  // + ACK timeout, + up to ~10 ms the MAC can hold a frame back while BLE has the radio
  // (M3a r1: TX-to-air jitter up to 9.9 ms with BLE advertising every 200 ms).
  const uint32_t wait = air + 12000u;
  const uint32_t start = (uint32_t)esp_timer_get_time();
  uint32_t flags = 1u;  // expect the AP's ACK
  g_txr_frames++;
  // Statistics are per link: a different AP (a rejoin, a new network) starts over.
  if (memcmp(g_rc_bssid, g_bssid, 6) != 0) {
    memcpy(g_rc_bssid, g_bssid, 6);
    g_rc.reset();
  }
  uint8_t chain[15];
  const int n = g_tx_tries > 15 ? 15 : g_tx_tries;
  if (g_tx_rate_fixed) {
    for (int i = 0; i < n; i++) chain[i] = (i == n - 1 && n > 1) ? 0 : g_tx_rate;
  } else {
    g_rc.plan(flen, chain, n);
  }
  // CPU. The frame's first attempt (pacing, arm, and the first kTxFastPollUs of the ACK
  // wait) spins at the caller's priority: an ACKed frame completes well inside it (sub-ms
  // at the controller's rates), so render loses at most that much. Anything longer (a hold
  // past the fast window: BLE has the radio, a slow rate; the retry backoffs; the retries'
  // waits) SLEEPS a tick between looks, still at the caller's priority, so render keeps the
  // CPU (#897: those waits spun at render's priority and made a heavy effect's frames late)
  // and the frame's completion is seen within a tick. #897 had instead put the whole frame
  // below render: under a heavy effect render (~75 % of the CPU) preempted the poll right
  // after the arm, so each reply waited out a frame's compute (up to ~45 ms), often past
  // the poll's deadline, and the ACKed frame was then counted lost and re-sent: the p99 of
  // live_latency_netstack.
  uint32_t prio = 0;
  bool below = false;
  bool acked = false;
  for (int a = 1; a <= n && !acked; a++) {
    if (a > 1) {
      tx_nap_us(2000u * (a - 1) + (esp_random() % 1000u));
      frame[1] |= 0x08;  // Retry bit
      flags |= 2u;       // keep the sequence number: the same MPDU
    }
    if (!below && tx_pace_long() && lm_prio_below_render) prio = lm_prio_below_render(), below = true;
    tx_pace_before();
    const uint32_t t0 = (uint32_t)esp_timer_get_time();
    const uint8_t rate = chain[a - 1];
    if (!ns_mac_send_p2p(frame, flen, 0, rate, 0x14 /* set_rate's power */, flags)) break;
    uint32_t pmd = 0;
    bool done = tx_poll_done(t0, a == 1 && wait > kTxFastPollUs ? kTxFastPollUs : wait, &pmd, a > 1);
    if (!done && a == 1 && wait > kTxFastPollUs) done = tx_poll_done(t0, wait, &pmd, true);
    if (done && (uint32_t)esp_timer_get_time() - t0 > wait) g_txr_late++;
    g_tx_busy_until_us = (uint32_t)esp_timer_get_time() + (done ? 50u : air);
    if (!done) {
      // No completion in time: the MAC held the frame (BLE had the radio), which says
      // nothing about the rate, so it is not reported to the controller.
      g_txr_nocompl++;
      if (g_stall_since_us == 0) g_stall_since_us = t0 | 1u;
      continue;
    }
    const bool ok = ns_p2p_tx_status(pmd) == 0;
    if (!g_tx_rate_fixed) g_rc.report(rate, ok);
    if (ok) {
      if (g_stall_since_us != 0) {
        const uint32_t blip = (uint32_t)esp_timer_get_time() - g_stall_since_us;
        g_stall_us[0] = blip;
        if (blip > g_stall_us[1]) g_stall_us[1] = blip;
        g_stall_since_us = 0;
      }
      acked = true;
      if (a == 1) g_txr_first++;
      else g_txr_retried++;
    }
  }
  if (below && lm_prio_restore) lm_prio_restore(prio);
  if (!acked) g_txr_failed++;
  const uint32_t took = (uint32_t)esp_timer_get_time() - start;
  if (took > g_txr_max_us) g_txr_max_us = took;
}

// A management frame to the AP with an ACK expected, at 1 Mb/s, up to `tries` attempts
// (the same MPDU: Retry bit, sequence number kept). True once the AP ACKed it. The plain
// ns_mac_send is fire-and-forget: one lost Association Request cost the join a second,
// and nothing said whether a frame the AP never answered had even reached it. Busy-waits
// at most tries * (airtime + 12 ms).
static bool mgmt_send_acked(uint8_t *f, uint32_t n, int tries) {
  const uint32_t wait = tx_airtime_1m_us(n) + 12000u;
  uint32_t flags = 1u;  // expect the AP's ACK
  for (int a = 1; a <= tries; a++) {
    if (a > 1) {
      f[1] |= 0x08;  // Retry bit
      flags |= 2u;   // keep the sequence number: the same MPDU
    }
    const uint32_t t0 = (uint32_t)esp_timer_get_time();
    if (!ns_mac_send_p2p(f, n, 0, 0x00 /* 1 Mb/s */, 0x14 /* set_rate's power */, flags)) return false;
    uint32_t pmd = 0;
    if (tx_poll_done(t0, wait, &pmd) && ns_p2p_tx_status(pmd) == 0) return true;
  }
  return false;
}

// Goodbye to the AP for OUR_MAC's association: disassoc (reason 8) + deauth (reason 3),
// each until ACKed (up to 3 attempts). Returns how many of the two the AP ACKed.
static int send_goodbye() {
#if defined(LM_WPA3)
  uint8_t pf[64];  // the AP believes only a protected one
  if (const uint32_t pn = ns_wpa3_goodbye(3, pf)) return mgmt_send_acked(pf, pn, 3) ? 2 : 0;
#endif
  uint8_t f[32];
  int n = build_disassoc(f);
  int acked = mgmt_send_acked(f, (uint32_t)n, 3) ? 1 : 0;
  n = build_deauth(f);
  acked += mgmt_send_acked(f, (uint32_t)n, 3) ? 1 : 0;
  return acked;
}

// Transmit one frame, at the caller's priority: the encryption and a frame's first attempt
// spin, the longer waits sleep (tx_send_acked).
uint32_t tx_l2(const uint8_t *hdr, const uint8_t *payload, int plen, const char *label) {
  if (plen < 0 || plen > (int)(sizeof g_txf - kTxL2 - kTxMic)) return 0;
  if (payload != g_txf + kTxL2) memmove(g_txf + kTxL2, payload, plen);
  payload = g_txf + kTxL2;
  if (g_hwkey) {
    // Bare protected QoS data MPDU: [26B QoS 802.11 hdr, FC 0x88 0x41 = QoS + ToDS +
    // Protected][LLC/SNAP + L3 CLEARTEXT]. No CCMP header — the vendor ppTxPkt path + MAC
    // engine insert the IV, encrypt, and append the MIC. addr1=g_bssid (hdr already carries it).
    uint8_t *frame = g_txf;
    memset(frame, 0, kTxPad);            // 8-byte HW-TX-header pad (secure branch fills it)
    memcpy(frame + 8, hdr, 24);
    frame[8] = 0x88;                     // QoS data subtype (override the 0x08 the caller set)
    frame[9] = 0x41;                     // ToDS + Protected
    frame[8 + 24] = 0x00; frame[8 + 25] = 0x00; // QoS control: TID 0, normal ack
    bool ok = tx_hw_encrypt(frame, 8 + 26 + plen);
    if (label) Console().printf("%s (HW-enc ppTxPkt %d B, ok=%d)\n", label, 8 + 26 + plen, ok);
    return 8 + 26 + plen;
  }
  // Send as a QoS Data MPDU (subtype 0x88, 26-byte header + 2-byte QoS Control) so we
  // look like an ordinary client. Confirmed over-the-air: real clients on these networks
  // send QoS Data (fc=8841); our legacy non-QoS Data (fc=0841) was ACKed but never
  // bridged — commercial APs serve QoS STAs and drop a non-QoS STA's encrypted uplink.
  // ccmp_encap keys the header length + QoS AAD off the subtype; TID 0, normal ack.
  uint8_t qhdr[26];
  memcpy(qhdr, hdr, 24);
  qhdr[0] = 0x88;                     // QoS Data subtype (caller set 0x08)
  qhdr[24] = 0x00; qhdr[25] = 0x00;   // QoS Control: TID 0, normal ack
  // CCMP in place: the payload already sits at g_txf + kTxL2, which is exactly where the
  // protected MPDU's body goes (26 B QoS header + 8 B CCMP header = kTxL2), so the header and
  // CCMP header are written in front of it and the MIC into the kTxMic tail. The 8-byte
  // HW-TX pad isn't used on this path; the MPDU starts at g_txf.
  static_assert(kTxL2 == 26 + 8, "the CCMP body offset of a QoS Data frame");
  uint8_t *enc = g_txf;
  uint32_t el = ns_sta_encrypt_in_place(qhdr, 26, enc, plen, sizeof g_txf);
  if (el > 0) {
    tx_send_acked(enc, el);  // unicast to the AP (a1 = BSSID): ACK + MAC retries
    static int dbg = 0;
    if (dbg++ < 4) {
      auto rd = [](uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); };
      delayMicroseconds(400);
      Console().printf("NSDBG(good-tx) desc.w0=%08x status(54E0)=%08x plcp0(4D6C)=%08x\n",
                    ns_tx_desc_word0(0), rd(0x600A54E0), rd(0x600A4D6C));
    }
    if (label) Console().printf("%s (SW-enc %u B)\n", label, el);
  }
  return el;
}

uint32_t g_dhcp_xid = 0;  // per-DORA transaction id (random; reused DISCOVER->REQUEST)
// DHCP client messages sent since the last lease: picks each one's flags
// (dhcp_request_flags: broadcast, then unicast, alternating). Reset on a lease.
uint32_t g_dhcp_attempt = 0;
void send_dhcp(uint8_t msg_type, const uint8_t *req_ip, const uint8_t *server_id, const char *what) {
  // One transaction id for the whole DORA so the REQUEST correlates to the OFFER. It
  // MUST be random (RFC 2131 §4.4.1): a fixed constant, identical on every boot and
  // across sibling DUTs, collides in a server's binding/dedup table so a strict server
  // can suppress the OFFER. Draw a fresh one when the DISCOVER opens a new transaction.
  if (msg_type == 1 || g_dhcp_xid == 0) esp_fill_random(&g_dhcp_xid, 4);
  const uint32_t xid = g_dhcp_xid;
  uint8_t payload[400];
  // A RENEW (leased) keeps the broadcast request; an unleased DISCOVER/REQUEST alternates.
  const uint16_t flags = g_leased ? 0x8000 : dhcp_request_flags(g_dhcp_attempt++);
  int pn = build_dhcp(payload, OUR_MAC, xid, msg_type, req_ip, server_id, flags);
  uint8_t hdr[24]; // 802.11 data: ToDS=1 + Protected=1; a1=g_bssid a2=us a3=broadcast
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0x00; hdr[3] = 0x00;
  // a3 (the L2 destination in a ToDS frame) MUST be the real broadcast address for a DHCP
  // DISCOVER/REQUEST — the L3 destination is 255.255.255.255. With a3 = g_bssid the AP saw
  // the frame as destined to *itself* and never flooded/bridged it to the DHCP server; on a
  // mesh, if we associated to a satellite node rather than the gateway, the DISCOVER died
  // inside the wrong node. TX still encrypts with the PAIRWISE key regardless of a3 (uplink
  // is always pairwise — see sta.rs encrypt_data), so a broadcast a3 is safe here.
  const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, bcast, 6);
  put_seq(hdr);
  char lbl[40];
  snprintf(lbl, sizeof(lbl), "DHCP %s sent%s", what, flags ? "" : " (unicast reply)");
  tx_l2(hdr, payload, pn, lbl);
}

// CCMP-encrypt + transmit an ICMP echo request from `src` to the gateway (which is
// the AP itself, so the L2 destination is the g_bssid).
void send_ping(const uint8_t *src, uint16_t seq) {
  uint8_t payload[64];
  int pn = build_ping(payload, src, GATEWAY, seq);
  uint8_t hdr[24]; // ToDS=1 + Protected=1; a1=g_bssid a2=us a3=g_bssid (gateway == AP)
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0x00; hdr[3] = 0x00;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, g_bssid, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, pn, "PING sent");
}

// CCMP-encrypt + transmit an IPv4 packet to the gateway (the AP), wrapping it in
// LLC/SNAP. Used for the TCP segments the tcp module produces.
// IPv4 -> L2 source address of the frames that carried it, learned from inbound FromDS
// data frames (A3 = SA). Replies MUST be addressed (A3 = DA) to the peer's own MAC: an AP
// that is also a host (the Mac's Internet Sharing AP) takes a DA=BSSID frame for ITSELF
// and never forwards it to the phone, so the C6's SYN-ACKs went nowhere (the iOS bench
// connect wedge). The Linux rig APs only worked by hairpin-routing those frames back out.
// An off-subnet peer's packets arrive with SA = the gateway's MAC, which is exactly the
// right next hop, so no netmask check is needed. Unknown -> BSSID (the old behaviour).
struct Neighbor { uint8_t ip[4]; uint8_t mac[6]; };
static Neighbor g_neigh[4];
static uint8_t g_neigh_next = 0;
static uint8_t g_rx_sa[6];
static bool g_rx_sa_ok = false;
static bool g_rx_l2_group = false;  // A1 (RA) was broadcast/multicast: never answer ICMP

// Record the SA of the frame about to be handed to handle_l3 (FromDS: A3 = SA).
static void note_rx_sa(const uint8_t *frame) {
  g_rx_l2_group = frame[4] & 0x01;
  g_rx_sa_ok = (frame[1] & 0x03) == 0x02 && memcmp(frame + 16, OUR_MAC, 6) != 0;
  if (g_rx_sa_ok) memcpy(g_rx_sa, frame + 16, 6);
}

static void learn_neighbor(const uint8_t *src_ip) {
  if (!g_rx_sa_ok) return;
  for (Neighbor &n : g_neigh)
    if (memcmp(n.ip, src_ip, 4) == 0) { memcpy(n.mac, g_rx_sa, 6); return; }
  Neighbor &n = g_neigh[g_neigh_next++ % (sizeof g_neigh / sizeof g_neigh[0])];
  memcpy(n.ip, src_ip, 4);
  memcpy(n.mac, g_rx_sa, 6);
}

// Whether `ip` is off our subnet (needs the router): unicast only, with a known mask.
static bool off_subnet(const uint8_t *ip) {
  if (ip[0] >= 224 || !(g_mask[0] | g_mask[1] | g_mask[2] | g_mask[3])) return false;
  for (int i = 0; i < 4; i++)
    if ((ip[i] & g_mask[i]) != (g_offer_ip[i] & g_mask[i])) return true;
  return false;
}

static const uint8_t *neighbor_mac(const uint8_t *dst_ip) {
  for (const Neighbor &n : g_neigh)
    if (memcmp(n.ip, dst_ip, 4) == 0) return n.mac;
  if (g_router_mac_ok && off_subnet(dst_ip)) return g_router_mac;
  return g_bssid;
}

// Transmit an IP packet. Zero-copy when `ip` is already tx_ip_slot() (the TCP pump sites
// write there); any other buffer is copied into the slot.
// Transmit an IP packet to L2 destination `da` (a3; the AP relays it there).
static void send_ip_l2(const uint8_t *ip, int iplen, const uint8_t *da) {
  if (iplen < 0 || iplen > (int)kTxIpCap) return;
  if (ip != tx_ip_slot()) memmove(tx_ip_slot(), ip, iplen);
  uint8_t *payload = g_txf + kTxL2;
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x00};
  memcpy(payload, llc, 8);
  uint8_t hdr[24]; // ToDS=1 + Protected=1; a1=g_bssid a2=us a3=DA
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0x00; hdr[3] = 0x00;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, da, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, 8 + iplen, nullptr);
}

// Transmit an IP packet to its destination: the peer's MAC, else the BSSID (gateway).
void send_ip(const uint8_t *ip, int iplen) { send_ip_l2(ip, iplen, neighbor_mac(ip + 16)); }

// ---- mDNS (_splanc._tcp) ------------------------------------------------------------
// The responder itself is the Rust firmware/mdns crate (via lm_mdns_reply in main.cpp,
// under the player mutex); this is the UDP/IGMP plumbing. Group-addressed TX (the
// 224.0.0.251 replies, the announcement, the IGMP report) only while no wss is live —
// a broadcast/multicast frame interleaved with an established wss drops the peer's
// session (the same rule as the gratuitous ARP). Unicast replies are always safe.
bool any_ws_up();  // a WS session is live (defined with the TLS server below)
static const uint8_t kMdnsGroup[4] = {224, 0, 0, 251};
static const uint8_t kMdnsMac[6] = {0x01, 0x00, 0x5e, 0x00, 0x00, 0xfb};
// Native OSC input (TouchDesigner, Ableton, TouchOSC, …): the same port the vendor
// build's osc_task binds. Datagrams go to the app's latest-wins mailbox.
constexpr uint16_t kOscUdpPort = 9000;
constexpr int kUdpPayloadOff = 20 + 8;  // IPv4 (no options) + UDP, in tx_ip_slot()
// Console over the network: any datagram to udp/9001 subscribes its sender (address and
// source port) to the log for kLogLeaseMs; it re-sends to stay subscribed. Log text goes
// out as plain UDP datagrams from udp/9001 (netstack_log_send).
constexpr uint16_t kLogUdpPort = 9001;
// The mesh's IP leg (docs/design/mesh-pi-transport.md §2.6): a host member (a Mac's player,
// which cannot send 802.11 action frames) reaches the mesh through this fixture with the
// Splanc frames in UDP. Only while the mesh is on; only unicast replies (to its peers).
constexpr uint16_t kMeshIpPort = 47811;
constexpr uint32_t kLogLeaseMs = 120000;
static uint8_t g_log_peer_ip[4];
static uint16_t g_log_peer_port = 0;
static uint8_t g_log_peer_mac[6];
static bool g_log_peer_mac_ok = false;
static uint32_t g_log_until_ms = 0;
// The last OSC sender (netstack_osc_send replies there); port 0 = none yet.
static uint8_t g_osc_peer_ip[4];
static uint16_t g_osc_peer_port = 0;
static uint8_t g_osc_peer_mac[6];
static bool g_osc_peer_mac_ok = false;

// Wrap the `len` bytes already at tx_ip_slot()+kUdpPayloadOff in IPv4+UDP (from our
// leased IP) and send them to dst:dport (L2 `da`, or the neighbor/gateway when null).
static void send_udp_slot(const uint8_t *dst, uint16_t sport, uint16_t dport, int len,
                          uint8_t ttl, const uint8_t *da) {
  uint8_t *ip = tx_ip_slot();
  const int udp_len = 8 + len, ip_len = 20 + udp_len;
  ip[0] = 0x45; ip[1] = 0; ip[2] = ip_len >> 8; ip[3] = ip_len & 0xff;
  ip[4] = 0; ip[5] = 0; ip[6] = 0x40; ip[7] = 0;  // id, DF
  ip[8] = ttl; ip[9] = 17; ip[10] = 0; ip[11] = 0;
  memcpy(ip + 12, g_offer_ip, 4); memcpy(ip + 16, dst, 4);
  uint16_t c = ip_csum(ip, 20); ip[10] = c >> 8; ip[11] = c & 0xff;
  uint8_t *u = ip + 20;
  u[0] = sport >> 8; u[1] = sport & 0xff; u[2] = dport >> 8; u[3] = dport & 0xff;
  u[4] = udp_len >> 8; u[5] = udp_len & 0xff; u[6] = 0; u[7] = 0;
  // UDP checksum over the pseudo-header + datagram (0 would mean "none"; send a real one).
  uint32_t sum = 0;
  for (int i = 12; i < 20; i += 2) sum += (ip[i] << 8) | ip[i + 1];
  sum += 17 + udp_len;
  for (int i = 0; i + 1 < udp_len; i += 2) sum += (u[i] << 8) | u[i + 1];
  if (udp_len & 1) sum += u[udp_len - 1] << 8;
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  uint16_t uc = ~sum & 0xffff;
  if (uc == 0) uc = 0xffff;
  u[6] = uc >> 8; u[7] = uc & 0xff;
  if (da) send_ip_l2(ip, ip_len, da); else send_ip(ip, ip_len);
}

}  // namespace

static uint32_t g_osc_out = 0, g_osc_unsent = 0;
static uint32_t g_tx_runs = 0, g_tx_run_longest = 0, g_tx_run_last_ms = 0, g_tx_run_last_n = 0;

// (netstack_transport.h; outside the file's anonymous namespace.)
bool netstack_osc_send(const uint8_t *data, size_t len) {
  if (!g_leased || g_osc_peer_port == 0 || len > (size_t)(kTxIpCap - kUdpPayloadOff)) {
    g_osc_unsent++;
    return false;
  }
  g_osc_out++;
  memcpy(tx_ip_slot() + kUdpPayloadOff, data, len);
  send_udp_slot(g_osc_peer_ip, kOscUdpPort, g_osc_peer_port, (int)len, 64,
                g_osc_peer_mac_ok ? g_osc_peer_mac : nullptr);
  return true;
}

int netstack_log_send(const uint8_t *data, size_t len) {
  if (!g_leased || g_log_peer_port == 0 || (int32_t)(millis() - g_log_until_ms) > 0) return 0;
  if (len > (size_t)(kTxIpCap - kUdpPayloadOff)) len = (size_t)(kTxIpCap - kUdpPayloadOff);
  const uint32_t refused = g_tx_refused;
  memcpy(tx_ip_slot() + kUdpPayloadOff, data, len);
  send_udp_slot(g_log_peer_ip, kLogUdpPort, g_log_peer_port, (int)len, 64,
                g_log_peer_mac_ok ? g_log_peer_mac : nullptr);
  return g_tx_refused == refused ? 1 : -1;  // -1: the radio's buffer pool was full
}

// The mesh's IP leg (mesh_ffi.rs NetIp): one datagram from kMeshIpPort to ip:port. 1 if the
// radio's buffer pool took it.
extern "C" uint32_t lm_mesh_ip_send(const uint8_t *ip, uint16_t port, const uint8_t *l2, const uint8_t *data,
                                    uint32_t len) {
  if (!g_leased || port == 0 || len > (uint32_t)(kTxIpCap - kUdpPayloadOff)) return 0;
  const uint32_t refused = g_tx_refused;
  memcpy(tx_ip_slot() + kUdpPayloadOff, data, len);
  send_udp_slot(ip, kMeshIpPort, port, (int)len, 64, l2);
  return g_tx_refused == refused ? 1 : 0;
}

int netstack_osc_stats(char *buf, size_t cap, bool *run_ended) {
  // A run of TX refusals ends at the next frame the pool takes.
  *run_ended = false;
  static uint32_t seen_refused = 0;
  if (g_tx_refused_run && g_tx_refused == seen_refused) {
    g_tx_runs++;
    g_tx_run_last_n = g_tx_refused_run;
    g_tx_run_last_ms = (uint32_t)((esp_timer_get_time() - g_tx_refused_run_us) / 1000);
    if (g_tx_run_last_ms > g_tx_run_longest) g_tx_run_longest = g_tx_run_last_ms;
    g_tx_refused_run = 0;
    *run_ended = g_tx_run_last_ms >= 200;
  }
  seen_refused = g_tx_refused;
  return snprintf(buf, cap, "osc_out=%u unsent=%u tx_refused=%u pp_err=%u runs=%u longest=%ums last=%u/%ums "
                  "ble_central=%d coex_yields=%u",
                  (unsigned)g_osc_out, (unsigned)g_osc_unsent, (unsigned)g_tx_refused, (unsigned)g_tx_pp_err,
                  (unsigned)g_tx_runs, (unsigned)g_tx_run_longest, (unsigned)g_tx_run_last_n,
                  (unsigned)g_tx_run_last_ms, improv_ble_central_connected() ? 1 : 0, (unsigned)g_coex_yields);
}

// Set by a rename (netstack_mdns_renamed, loop task); taken by the netstack loop.
static volatile bool g_mdns_rename_pending = false;
void netstack_mdns_renamed(void) { g_mdns_rename_pending = true; }

namespace {

// IGMPv2 Membership Report for 224.0.0.251 (TTL 1, Router Alert), so an IGMP-snooping
// AP forwards the mDNS group to us. Group-addressed: callers gate it like the announce.
static void send_igmp_mdns_report() {
  uint8_t *ip = tx_ip_slot();
  const int ip_len = 24 + 8;
  ip[0] = 0x46; ip[1] = 0xc0; ip[2] = 0; ip[3] = ip_len;  // IHL=6 (Router Alert), CS6
  ip[4] = 0; ip[5] = 0; ip[6] = 0; ip[7] = 0;
  ip[8] = 1; ip[9] = 2; ip[10] = 0; ip[11] = 0;          // TTL 1, proto IGMP
  memcpy(ip + 12, g_offer_ip, 4); memcpy(ip + 16, kMdnsGroup, 4);
  ip[20] = 0x94; ip[21] = 0x04; ip[22] = 0; ip[23] = 0;  // Router Alert (RFC 2113)
  uint16_t c = ip_csum(ip, 24); ip[10] = c >> 8; ip[11] = c & 0xff;
  uint8_t *g = ip + 24;
  g[0] = 0x16; g[1] = 0; g[2] = 0; g[3] = 0; memcpy(g + 4, kMdnsGroup, 4);
  uint16_t gc = ip_csum(g, 8); g[2] = gc >> 8; g[3] = gc & 0xff;
  send_ip_l2(ip, ip_len, kMdnsMac);
}

static uint32_t g_mdns_replies = 0, g_mdns_announces = 0;

// Withdraw the name the last announcement carried (RFC 6762 §10.1), after a rename.
static void send_mdns_goodbye() {
  int n = lm_mdns_goodbye_reply(g_offer_ip, tx_ip_slot() + kUdpPayloadOff, kTxIpCap - kUdpPayloadOff);
  if (n > 0) {
    send_udp_slot(kMdnsGroup, 5353, 5353, n, 255, kMdnsMac);
    Console().printf("[mdns] renamed: goodbye for the old name (%d B), re-announcing\n", n);
  }
}

// Announce every record on the group (RFC 6762 §8.3); caller gates on no live wss.
static void send_mdns_announce() {
  int n = lm_mdns_reply(nullptr, 0, 5353, g_offer_ip, tx_ip_slot() + kUdpPayloadOff,
                        kTxIpCap - kUdpPayloadOff, nullptr);
  if (n > 0) {
    send_udp_slot(kMdnsGroup, 5353, 5353, n, 255, kMdnsMac);
    g_mdns_announces++;
  }
}

// CCMP-encrypt + transmit an EAPOL-Key frame to the AP over the established link — the
// group-key rekey ACK (Group message 2). Same protected data path as send_ip, but the
// LLC/SNAP ethertype is 0x888E (EAPOL) rather than 0x0800 (IPv4).
void send_eapol_encrypted(const uint8_t *eapol, int elen) {
  uint8_t payload[256];
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x88, 0x8e};
  memcpy(payload, llc, 8);
  memcpy(payload + 8, eapol, elen);
  uint8_t hdr[24]; // ToDS=1 + Protected=1; a1=g_bssid a2=us a3=g_bssid (gateway == AP)
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0x00; hdr[3] = 0x00;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, g_bssid, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, 8 + elen, "group-m2");
}

// Program the HW CCMP key slot for our pairwise key so the MAC hardware-decrypts
// protected unicast to us (delivering plaintext) AND keeps hardware auto-ACK.
void install_hw_key() {
  uint8_t tk[16];
  if (!ns_sta_get_tk(tk)) return;
  auto wr = [](uintptr_t a, uint32_t v) { *reinterpret_cast<volatile uint32_t *>(a) = v; };
  auto rd = [](uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); };
  // Hardware inline CCMP. HW_DECRYPT (cleaner form: hal_crypto_enable + natural wDev key
  // config) makes the MAC hardware-DECRYPT protected unicast from the AP — PROVEN on
  // silicon. Gated OFF by default: MAC inline crypto also re-encrypts TX, but hardware
  // TX-ENCRYPT is UNREACHABLE from our heapless direct-submission path. Exhaustively
  // reversed + tested on silicon (4 RE agents, ~20 rig iterations): the WiFi MAC only
  // encrypts frames that flow through the vendor TX path (ppTxPkt -> ppProcTxSecFrame,
  // which requires a non-NULL station/node pointer at esf_buf+0x2c that the vendor
  // association machinery builds). Our own lldesc/PLCP0 submission never engages the
  // TX-crypto engine, so a Protected outbound frame is silently dropped pre-TX (confirmed
  // 0-on-air with an unfiltered OTA sniffer). NB: descriptor word0 bit29 is the FTM
  // timestamp bit, NOT a crypto flag — setting it made the drop worse. So the WiFi-MAC
  // inline path is decrypt-only for a heapless driver; TX-encrypt needs the standalone
  // AES peripheral driving our ccmp.rs, or the vendor ppTxPkt+node struct (vendor-coupled).
  // With HW crypto OFF, the proven all-software CCMP round-trip runs (4-way -> DHCP -> TCP).
  // HW_DECRYPT=true enables HW decrypt + the WIP vendor ppTxPkt bridge for HW TX-encrypt
  // (tx_hw_encrypt). The bridge is PLUMBED but not yet emitting: ppTxPkt accepts the frame,
  // takes the secure branch (sets the 0x20000000 encrypt bit), arms PLCP0 queue 0, and the
  // TX status reaches ack-timeout — but no valid frame reaches the air (0 on an OTA sniffer
  // that DOES capture neighbours' encrypted QoS data). The vendor lmac/PHY TX pipeline isn't
  // fully live under our RX-only bring-up. See hw-crypto-tx-seam.md "ppTxPkt bridge (WIP)".
  constexpr bool HW_DECRYPT = false;
  if (!HW_DECRYPT) {
    wr(0x600A4800, 0); // disable HW crypto engine -> protected unicast passes raw (SW CCMP)
    g_hwkey = false;
    return;
  }
  // --- HW inline decrypt (the reversed vendor recipe) ---
  constexpr uint32_t SLOT = 4; // slots 0-3 are group keys; pairwise goes in a slot >= 4
  wDev_Insert_KeyEntry(4 /*CCMP*/, 1 /*enable*/, 0, g_bssid, SLOT, tk, 16, 0);
  volatile uint32_t *slot = reinterpret_cast<volatile uint32_t *>(0x600A5800 + SLOT * 40);
  slot[6] = 0; slot[7] = 0; slot[8] = 0; slot[9] = 0;   // zero RX PN replay words
  // EXPERIMENT: use the vendor's atomic engine setup instead of raw register pokes, and
  // keep the NATURAL key config (no 0x086c overwrite). Prior raw-poke attempts matched the
  // vendor's *visible* registers but the crypto engine still refused TX — internal state
  // from the enable SEQUENCE may be the missing piece.
  wr(0x600A4004, rd(0x600A4004) | 0x00010000);          // g_bssid entry "has key" bit
  hal_crypto_enable(0 /*iface0*/, 4 /*CCMP*/, 0, 0);    // vendor engine enable sequence
  ic_set_rx_policy(0, 0, 1, 1);
  ic_rx_enable_bssid_check(0);
  g_trc = ic_get_trc(0, 0); // default TRC for the ppTxPkt HW-encrypt bridge (no assoc needed)
  g_hwkey = true;
  Console().printf("HW crypto (vendor enable): kv=%08x 4800=%08x 4810=%08x slot4w1=%08x trc=%p\n",
                rd(0x600A4814), rd(0x600A4800), rd(0x600A4810), rd(0x600A5804 + SLOT * 40), g_trc);
}

// Parse an L2 payload (LLC/SNAP + IPv4): ICMP echo (requests answered, replies to our
// gateway pings logged), TCP, mDNS and DHCP responses.
// Works for both software-decrypted and hardware-decrypted (plaintext) frames.
// Reply to an ARP request for our IP. The gateway revalidates its ARP cache with a
// UNICAST probe to our MAC (pairwise-encrypted, so we can decrypt it) — without a reply
// the entry goes FAILED and our inbound data segments get dropped. LLC/SNAP EtherType for
// ARP is 0x0806.
void handle_arp(const uint8_t *pt, int pl) {
  if (pl < 8 + 28) return;
  const uint8_t *arp = pt + 8;
  uint16_t oper = (arp[6] << 8) | arp[7];
  static uint32_t af = 0;
  if (af++ < 20)
    Console().printf("  ARP oper=%u who-has %u.%u.%u.%u (we=%u.%u.%u.%u) from %02x:%02x:%02x\n", oper,
                  arp[24], arp[25], arp[26], arp[27], g_offer_ip[0], g_offer_ip[1], g_offer_ip[2],
                  g_offer_ip[3], arp[8], arp[9], arp[10]);
  // The router's MAC, from its reply to our who-has or from its own requests (wall-clock.md
  // R2: the next hop for off-subnet peers we have not heard from, e.g. NTP and DNS).
  if (g_router_known && (oper == 1 || oper == 2) && memcmp(arp + 14, g_router_ip, 4) == 0 &&
      (arp[8] | arp[9] | arp[10] | arp[11] | arp[12] | arp[13]) != 0 && !(arp[8] & 1)) {
    if (!g_router_mac_ok || memcmp(g_router_mac, arp + 8, 6) != 0)
      Console().printf("[arp] router %u.%u.%u.%u is at %02x:%02x:%02x:%02x:%02x:%02x (bssid %s)\n",
                    g_router_ip[0], g_router_ip[1], g_router_ip[2], g_router_ip[3], arp[8], arp[9],
                    arp[10], arp[11], arp[12], arp[13],
                    memcmp(arp + 8, g_bssid, 6) == 0 ? "same" : "differs");
    memcpy(g_router_mac, arp + 8, 6);
    g_router_mac_ok = true;
    if (oper == 2 && memcmp(arp + 18, OUR_MAC, 6) == 0) {
      g_proof.on_router_answer();
      Console().println("  ARP: the router answered");
    }
  }
  if (oper != 1 || memcmp(arp + 24, g_offer_ip, 4) != 0) return; // not a request for our IP
  Console().println("  ARP -> replying");
  uint8_t payload[8 + 28];
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x06};
  memcpy(payload, llc, 8);
  uint8_t *r = payload + 8;
  r[0] = 0x00; r[1] = 0x01;      // htype: Ethernet
  r[2] = 0x08; r[3] = 0x00;      // ptype: IPv4
  r[4] = 6; r[5] = 4;            // hlen, plen
  r[6] = 0x00; r[7] = 0x02;      // oper: reply
  memcpy(r + 8, OUR_MAC, 6);     // sha = our MAC
  memcpy(r + 14, g_offer_ip, 4); // spa = our IP
  memcpy(r + 18, arp + 8, 6);    // tha = requester's MAC
  memcpy(r + 24, arp + 14, 4);   // tpa = requester's IP
  uint8_t hdr[24];               // ToDS + Protected; a3 = DA = requester's MAC
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0; hdr[3] = 0;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, arp + 8, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, 8 + 28, nullptr);
}

// Announce our IP<->MAC to the whole BSS (gratuitous ARP, RFC 5227): SPA=TPA=our IP,
// broadcast. Our ARP *responder* only helps a peer whose request reaches us AND whose
// reply gets back — on a plain AP (no proxy-ARP, unlike a commercial router that answers
// from DHCP snooping) that round-trip is unreliable for a from-scratch stack, so a peer
// (e.g. the phone joining the AP AFTER the C6 leased) can't resolve us and gets
// ERR_ADDRESS_UNREACHABLE. A proactive announcement uses only our working TX path. The
// CALLER gates this to the pre-connection window (no active wss) — a broadcast frame
// interleaved with an ESTABLISHED wss dropped the peer's session (the improv_e2e wss
// wedge), so we announce only until a client is connected, never during a live session.
// Group-addressed announcements (gratuitous ARP, mDNS) wait until this millis(). A
// reclaim's RST is a lone frame nobody retransmits, and arming the next frame while it is
// still on air (MAC retries outlast tx_pace's budget) loses it: the idle-ARP that fired
// the instant the slot went back to LISTEN killed ~1 in 25 reclaim RSTs, leaving the
// browser's preconnected socket looking alive (preconnect_netstack dead_send).
static uint32_t g_group_tx_quiet_until_ms = 0;
static bool group_tx_quiet() { return (int32_t)(millis() - g_group_tx_quiet_until_ms) < 0; }

// The last reclaim's RST and its two pending re-sends (see the reclaim gate).
static uint8_t g_stale_rst[80];
static uint32_t g_stale_rst_len = 0;
static uint32_t g_stale_rst_due[2];
static uint8_t g_stale_rst_left = 0;
static void stale_rst_resend() {
  if (g_stale_rst_left == 0 || g_stale_rst_len == 0) return;
  const uint8_t i = 2 - g_stale_rst_left;
  if ((int32_t)(millis() - g_stale_rst_due[i]) < 0) return;
  send_ip(g_stale_rst, g_stale_rst_len);
  g_stale_rst_left--;
}

// Reset the peer whose slot is being reclaimed: send the abort RST now and twice more 25 and
// 75 ms later (stale_rst_resend), with group-addressed TX held quiet behind it (see the
// pre-WS handshake-wedge reclaim in netstack_loop for why one copy is not enough).
static void reclaim_rst() {
  uint32_t sq[3] = {0, 0, 0};
  if (ns_tcp_seq_diag(sq))
    Console().printf("[reclaim] RST at sent=%lu (acked=%lu, high=%lu) bytes\n",
                  (unsigned long)sq[1], (unsigned long)sq[0], (unsigned long)sq[2]);
  g_stale_rst_len = ns_tcp_abort(g_stale_rst, sizeof g_stale_rst);
  if (g_stale_rst_len > 0) {
    send_ip(g_stale_rst, g_stale_rst_len);
    const uint32_t now = millis();
    g_stale_rst_due[0] = now + 25;
    g_stale_rst_due[1] = now + 75;
    g_stale_rst_left = 2;
    g_group_tx_quiet_until_ms = now + 250;
  }
}

// ARP who-has `tpa`: broadcast, or to `to` alone. The caller gates a broadcast like the
// gratuitous ARP: only while no wss is up and group TX isn't held quiet.
void send_arp_request(const uint8_t *tpa, const uint8_t *to = nullptr) {
  uint8_t payload[8 + 28];
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x06};
  memcpy(payload, llc, 8);
  uint8_t *r = payload + 8;
  r[0] = 0x00; r[1] = 0x01;      // htype: Ethernet
  r[2] = 0x08; r[3] = 0x00;      // ptype: IPv4
  r[4] = 6; r[5] = 4;            // hlen, plen
  r[6] = 0x00; r[7] = 0x01;      // oper: request
  memcpy(r + 8, OUR_MAC, 6);     // sha = our MAC
  memcpy(r + 14, g_offer_ip, 4); // spa = our IP
  memset(r + 18, 0, 6);          // tha = unknown
  memcpy(r + 24, tpa, 4);        // tpa = the router
  const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
  uint8_t hdr[24];
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0; hdr[3] = 0;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, to ? to : bcast, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, 8 + 28, "ARP who-has router");
}

void send_gratuitous_arp() {
  if (!g_leased) return;
  uint8_t payload[8 + 28];
  const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x06};
  memcpy(payload, llc, 8);
  uint8_t *r = payload + 8;
  r[0] = 0x00; r[1] = 0x01;      // htype: Ethernet
  r[2] = 0x08; r[3] = 0x00;      // ptype: IPv4
  r[4] = 6; r[5] = 4;            // hlen, plen
  r[6] = 0x00; r[7] = 0x01;      // oper: request (announcement)
  memcpy(r + 8, OUR_MAC, 6);     // sha = our MAC
  memcpy(r + 14, g_offer_ip, 4); // spa = our IP
  memset(r + 18, 0, 6);          // tha = 0
  memcpy(r + 24, g_offer_ip, 4); // tpa = our IP (gratuitous)
  const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
  uint8_t hdr[24]; // ToDS + Protected; a3 = broadcast so the AP floods it to the BSS
  hdr[0] = 0x08; hdr[1] = 0x41; hdr[2] = 0; hdr[3] = 0;
  memcpy(hdr + 4, g_bssid, 6); memcpy(hdr + 10, OUR_MAC, 6); memcpy(hdr + 16, bcast, 6);
  put_seq(hdr);
  tx_l2(hdr, payload, 8 + 28, "gratuitous ARP");
}

// Answer an ICMP echo request (`ping <device-ip>`). icmp_echo.h validates it (our unicast
// IP, no fragments, checksums, <= kIcmpEchoMaxData data bytes); group-addressed frames are
// dropped here (no smurf amplification). The reply is built in place in the TX IP slot and
// leaves through send_ip — the same unicast path (and neighbor-table next hop: the
// requester's own MAC, or the gateway's for an off-subnet peer) as our TCP segments.
// Unicast, so it is safe beside a live wss. Rate-limited to 10/s (burst 5) so a ping flood
// can't eat the loopTask time LED output, TLS and the watchdog need; no heap, ~24 B state.
static IcmpRateLimiter g_icmp_rl;
static uint32_t g_icmp_replied = 0, g_icmp_limited = 0, g_icmp_dropped = 0;
static void answer_icmp_echo(const uint8_t *ip, int avail) {
  const IcmpEcho v = g_rx_l2_group ? IcmpEcho::kNotForUs
                                   : icmp_echo_check(ip, (size_t)avail, g_offer_ip);
  bool sent = false;
  if (v == IcmpEcho::kOk && g_icmp_rl.take((uint32_t)millis())) {
    const size_t n = icmp_echo_build_reply(ip, g_offer_ip, tx_ip_slot(), kTxIpCap);
    if (n > 0) {
      send_ip(tx_ip_slot(), (int)n);
      sent = true;
      if (g_icmp_replied++ < 4) {
        const uint8_t *ic = ip + (ip[0] & 0x0f) * 4;
        Console().printf("[icmp] echo reply -> %u.%u.%u.%u seq=%u (%u B)\n", ip[12], ip[13],
                      ip[14], ip[15], (ic[6] << 8) | ic[7], (unsigned)n);
      }
    }
  }
  if (sent) return;
  if (v == IcmpEcho::kOk) g_icmp_limited++;
  else g_icmp_dropped++;
  // A flood never floods the console: one summary at most every 5 s, only when dropping.
  static uint32_t last_log = 0;
  if (millis() - last_log > 5000) {
    last_log = millis();
    Console().printf("[icmp] replied=%u rate_limited=%u dropped=%u (last verdict %u)\n",
                  (unsigned)g_icmp_replied, (unsigned)g_icmp_limited, (unsigned)g_icmp_dropped,
                  (unsigned)v);
  }
}

void handle_l3(const uint8_t *pt, int pl) {
  // EAPOL-Key (ethertype 0x888E) over the established, encrypted link: the AP's periodic
  // GROUP-KEY REKEY (message 1). If we ignore it, the authenticator times out the Group
  // Key Handshake and DEAUTHs us (reason 16) — which used to strand the link mid-session
  // (the fx_bench "board unreachable" wedge). Service it: the supplicant verifies the MIC,
  // installs the fresh GTK, and returns Group message 2, which we send back CCMP-encrypted.
  // (The reason-16 auto-rejoin remains as a backstop for any deauth we can't service here.)
  if (pl > 8 + 4 && pt[6] == 0x88 && pt[7] == 0x8e) {
    uint8_t reply[160];
    uint32_t r = ns_wpa_on_eapol(pt + 8, (uint32_t)(pl - 8), reply, sizeof(reply));
    uint32_t code = r >> 16, rl = r & 0xffff;
    if (code >= 1 && rl > 0) {
      send_eapol_encrypted(reply, (int)rl);
      g_rekey_serviced++;
    }
    Console().printf("[t=%lu] *** group-key rekey serviced #%u (code=%u reply=%u) ***\n",
                  (unsigned long)millis(), (unsigned)g_rekey_serviced, code, rl);
    return;
  }
  if (pl <= 8 || pt[6] != 0x08) return; // not an EtherType we route
  if (pt[7] == 0x06) { handle_arp(pt, pl); return; } // ARP
  if (pt[7] != 0x00) return;            // only IPv4 past here
  const uint8_t *ip = pt + 8;
  NS_TRACE(g_ns_rx_stamps.l3_reap_us = g_ns_rx_stamps.reap_us;
           g_ns_rx_stamps.l3_empty_us = g_ns_rx_stamps.empty_poll_us);
  if (pl >= 8 + 20) learn_neighbor(ip + 12);
  // Identify EVERY inbound IPv4 packet (proto + ports) — chasing why the client's TCP
  // data segment never arrives amid a flood of large frames.
  {
    static uint32_t ipf = 0;
    if (ipf++ < 40 && pl >= 8 + 20) {
      int ihl = (ip[0] & 0x0f) * 4;
      uint16_t sp = 0, dp = 0;
      if ((ip[9] == 6 || ip[9] == 17) && pl >= 8 + ihl + 4) {
        const uint8_t *l4 = ip + ihl;
        sp = (l4[0] << 8) | l4[1];
        dp = (l4[2] << 8) | l4[3];
      }
      Console().printf("  IP proto=%u %u.%u.%u.%u:%u -> %u.%u.%u.%u:%u len=%d(pl=%d)\n", ip[9],
                    ip[12], ip[13], ip[14], ip[15], sp, ip[16], ip[17], ip[18], ip[19], dp,
                    (ip[2] << 8) | ip[3], pl);
    }
  }
  if (pl > 8 + 20 && ip[9] == 6) { // TCP -> feed the connection
    int iplen = (ip[2] << 8) | ip[3];
    if (iplen >= 20 && 8 + iplen <= pl) {
      const uint8_t *tcp = ip + ((ip[0] & 0x0f) * 4);
      int doff = (tcp[12] >> 4) * 4;
      int dlen = iplen - ((ip[0] & 0x0f) * 4) - doff;
      static uint32_t tf = 0;
      if (tf++ < 24)
        Console().printf("  TCP %u.%u.%u.%u:%u->:%u flags=%02x seq=%08x dlen=%d st=%u\n",
                      ip[12], ip[13], ip[14], ip[15], (tcp[0] << 8) | tcp[1],
                      (tcp[2] << 8) | tcp[3], tcp[13],
                      (uint32_t)((tcp[4] << 24) | (tcp[5] << 16) | (tcp[6] << 8) | tcp[7]), dlen,
                      ns_tcp_state());
      NS_TRACE(if (dlen > 0) {
        g_ns_rx_stamps.data_reap_us = g_ns_rx_stamps.reap_us;
        g_ns_rx_stamps.data_empty_us = g_ns_rx_stamps.empty_poll_us;
      });
      uint32_t rl = ns_tcp_on_ip(millis(), ip, iplen, tx_ip_slot(), kTxIpCap);
      if (rl > 0) send_ip(tx_ip_slot(), rl);
    }
    return;
  }
  if (pl > 8 + 28 && ip[9] == 1) { // ICMP
    const uint8_t *ic = ip + ((ip[0] & 0x0f) * 4);
    if (ic[0] == 0) // echo reply
      Console().printf("*** PING REPLY from %u.%u.%u.%u seq=%u — IP round-trip over heapless WiFi ***\n",
                    ip[12], ip[13], ip[14], ip[15], (ic[6] << 8) | ic[7]);
    else if (ic[0] == 8 && g_leased) // echo request: answer it (policy + cap in icmp_echo.h)
      answer_icmp_echo(ip, pl - 8);
  } else if (pl > 8 + 28 && ip[9] == 17) { // UDP
    const int ihl = (ip[0] & 0x0f) * 4;
    const int iplen = (ip[2] << 8) | ip[3];
    if (ihl < 20 || iplen < ihl + 8 || 8 + iplen > pl) return;
    const uint8_t *udp = ip + ihl;
    const int udplen = (udp[4] << 8) | udp[5];
    if (udplen < 8 || udplen > iplen - ihl) return;
    uint16_t sport = (udp[0] << 8) | udp[1], dport = (udp[2] << 8) | udp[3];
    // Network time: the SNTP client's DNS and NTP replies (its port only while a round
    // runs), with the frame's reap time and RX stamp.
    if (g_leased && lm_sntp_rx && dport != 0 && dport == lm_sntp_port()) {
      lm_sntp_rx(g_rx_reap_us, g_rx_hw_us, g_rx_hw_ok, ip + 12, sport, dport, udp + 8,
                 (size_t)(udplen - 8));
      g_sntp_stamp = lm_sntp_stamping();
      return;
    }
    if (dport == kMeshIpPort && g_leased) { // the mesh's IP leg (host members)
      if (g_mesh && ns_mesh_ip_rx)
        ns_mesh_ip_rx(g_mesh, ip + 12, sport, g_rx_sa_ok ? g_rx_sa : nullptr, udp + 8, (uint32_t)(udplen - 8),
                      esp_timer_get_time());
      return;
    }
    if (dport == kOscUdpPort && g_leased) { // native OSC (docs/design/live-control.md)
      // The sender is where OSC we send goes (netstack_osc_send): the last one wins.
      memcpy(g_osc_peer_ip, ip + 12, 4);
      g_osc_peer_port = sport;
      // Its MAC too: the 4-entry neighbor table churns with every lamp's mDNS, and a
      // miss sends to the BSSID, which drops it (seconds-long gaps in the poses out).
      g_osc_peer_mac_ok = g_rx_sa_ok;
      if (g_rx_sa_ok) memcpy(g_osc_peer_mac, g_rx_sa, 6);
      lm_netstack_osc_rx(udp + 8, (size_t)(udplen - 8));
      return;
    }
    if (dport == kLogUdpPort && g_leased) { // log subscription (netstack_log_send)
      memcpy(g_log_peer_ip, ip + 12, 4);
      g_log_peer_port = sport;
      g_log_peer_mac_ok = g_rx_sa_ok;
      if (g_rx_sa_ok) memcpy(g_log_peer_mac, g_rx_sa, 6);
      g_log_until_ms = millis() + kLogLeaseMs;
      return;
    }
    if (dport == 5353 && g_leased) { // mDNS query (multicast group or unicast to us)
      bool unicast = false;
      int n = lm_mdns_reply(udp + 8, (size_t)(udplen - 8), sport, g_offer_ip,
                            tx_ip_slot() + kUdpPayloadOff, kTxIpCap - kUdpPayloadOff, &unicast);
      if (n > 0) {
        const uint8_t src_ip[4] = {ip[12], ip[13], ip[14], ip[15]};
        const bool group = !unicast && !any_ws_up();
        if (group) {
          send_udp_slot(kMdnsGroup, 5353, 5353, n, 255, kMdnsMac);
        } else {
          // A QU / legacy query, or a live wss (no group-addressed TX): answer the querier.
          send_udp_slot(src_ip, 5353, sport, n, 255, nullptr);
        }
        if (g_mdns_replies++ < 8)
          Console().printf("[mdns] answered %u.%u.%u.%u:%u (%s, %d B)\n", src_ip[0], src_ip[1],
                        src_ip[2], src_ip[3], sport, group ? "multicast" : "unicast", n);
      }
      return;
    }
    if (sport == 67 && dport == 68) { // DHCP server -> client
      const uint8_t *dh = udp + 8;
      // A different DUT's broadcast ACK must never replace our IP or server ID.
      if (!dhcp_reply_for_client(dh, udplen - 8, OUR_MAC, g_dhcp_xid)) return;
      uint8_t mt = 0;
      const uint8_t *o = dh + 240;
      const uint8_t *end = udp + udplen;
      while (o + 1 < end && *o != 255) {
        if (*o == 0) { ++o; continue; } // DHCP padding has no length byte
        if (*o == 53) mt = o[2];
        else if (*o == 54) memcpy(g_server_id, o + 2, 4);
        else if (*o == 51 && o[1] == 4) // lease time (seconds), for T1 renewal
          g_lease_secs = ((uint32_t)o[2] << 24) | (o[3] << 16) | (o[4] << 8) | o[5];
        o += 2 + o[1];
      }
      Console().printf("DHCP reply: type=%u yiaddr=%u.%u.%u.%u\n", mt, dh[16], dh[17], dh[18], dh[19]);
      if (mt == 2 && !g_have_offer && !g_leased) {
        memcpy(g_offer_ip, dh + 16, 4);
        g_have_offer = true;
        Console().printf("[t=%lu] *** DHCP OFFER received — L3 over heapless CCMP link ***\n", (unsigned long)millis());
        send_dhcp(3, g_offer_ip, g_server_id, "REQUEST");
      } else if (mt == 6 && !g_leased && g_have_offer) {
        // NAK for the address we REQUESTed (the stale one a deauth left in g_offer_ip, or
        // one the server gave away meanwhile): back to a fresh DISCOVER instead of
        // re-REQUESTing it forever.
        g_have_offer = false;
        Console().printf("[t=%lu] [dhcp] NAK -> re-DISCOVER\n", (unsigned long)millis());
      } else if (mt == 5) {
        bool first = !g_leased;
        g_leased = true;
        mark_seen();
        g_window_until = 0;  // manual: the join window did its job
        g_persist.on_lease((uint32_t)millis());  // proves freshly provisioned creds (wifi_creds.h)
        g_last_good.remember(g_ssid, g_pass);    // the network to fall back to (psk_reject.h)
        g_lease_ms = millis(); // (re)start the lease clock for T1 renewal
        memcpy(g_offer_ip, dh + 16, 4); // commit the leased IP
        // The network options (mask, router, DNS, NTP): the next hop + the SNTP client.
        {
          const DhcpLeaseOptions lo = dhcp_reply_options(dh, (size_t)(udplen - 8));
          static const uint8_t kMask24[4] = {255, 255, 255, 0};
          memcpy(g_mask, lo.has_mask ? lo.mask : kMask24, 4);
          if (!lo.has_router || memcmp(g_router_ip, lo.router, 4) != 0 || !g_router_known) {
            g_router_mac_ok = false;  // a new router: ARP for it again
            g_arp_tries = 0;
            g_arp_next_ms = millis();
          }
          g_router_known = lo.has_router;
          if (lo.has_router) memcpy(g_router_ip, lo.router, 4);
          if (first)
            Console().printf("[dhcp] opts mask=%u.%u.%u.%u router=%s%u.%u.%u.%u dns=%u ntp=%u%s%u.%u.%u.%u\n",
                          g_mask[0], g_mask[1], g_mask[2], g_mask[3], lo.has_router ? "" : "none/",
                          g_router_ip[0], g_router_ip[1], g_router_ip[2], g_router_ip[3], lo.n_dns,
                          lo.n_ntp, lo.n_ntp ? " first=" : " ", lo.ntp[0][0], lo.ntp[0][1],
                          lo.ntp[0][2], lo.ntp[0][3]);
          if (lm_sntp_net)
            lm_sntp_net(g_offer_ip, g_mask, lo.has_router ? lo.router : nullptr, lo.dns[0],
                        lo.n_dns, lo.ntp[0], lo.n_ntp, esp_timer_get_time());
        }
        // Drift fork: the TCP listener binds our IP exactly ONCE (g_tcp_started one-shot at
        // the bind site) and freezes it in g_listen_ip. Any mid-session IP change — a
        // lease-lapse re-DISCOVER (see "lease EXPIRED — re-DISCOVER"), or a T1/T2 renewal
        // that returns a DIFFERENT address — leaves the listener bound to the OLD IP, so
        // inbound SYNs to our current, ARP-defended IP get silently dropped by the tcp.rs
        // dst-IP gate forever (nothing re-arms a stuck LISTEN). The deauth path already
        // resets g_tcp_started for exactly this "re-listen on the fresh binding" reason;
        // re-DISCOVER/renewal needs the identical reset. Compare the committed lease IP to
        // g_listen_ip (what we actually bound) — NOT g_offer_ip, which the OFFER handler
        // above already advanced to the new IP before this ACK. Guarded so a same-IP renewal
        // never churns the listener or drops a live wss.
        if (g_tcp_started && memcmp(g_offer_ip, g_listen_ip, 4) != 0) {
          Console().printf("[dhcp] IP changed %u.%u.%u.%u -> %u.%u.%u.%u — re-arming TCP listener\n",
                        g_listen_ip[0], g_listen_ip[1], g_listen_ip[2], g_listen_ip[3],
                        g_offer_ip[0], g_offer_ip[1], g_offer_ip[2], g_offer_ip[3]);
          g_tcp_started = false;    // bind site rebinds ns_tcp_listen on the NEW g_offer_ip
          g_relisten_new_ip = true; // and clears the stale TLS/WS session (globals not in scope here)
        }
        if (first)
          Console().printf("[t=%lu] *** DHCP LEASE ACQUIRED — IP %u.%u.%u.%u over heapless WiFi ***\n",
                        (unsigned long)millis(), dh[16], dh[17], dh[18], dh[19]);
        else {
          Console().printf("[dhcp] lease RENEWED %u.%u.%u.%u (lease=%us)\n", dh[16], dh[17], dh[18],
                        dh[19], (unsigned)g_lease_secs);
          g_mdns_renewed = true;
        }
      }
    }
  }
}

// Find an EAPOL-Key body inside a received data frame; returns len or 0.
int eapol_body(const uint8_t *f, int len, const uint8_t **out) {
  for (int i = 24; i + 8 <= len && i < 40; i++) {
    if (f[i] == 0xaa && f[i + 1] == 0xaa && f[i + 6] == 0x88 && f[i + 7] == 0x8e) {
      *out = f + i + 8;
      return len - (i + 8);
    }
  }
  return 0;
}
// ---- TLS server over the heapless TCP (mbedtls with a BIO on ns_tcp) ----------------
// Layer a real TLS 1.2 server on the proven heapless TCP server: mbedtls drives the
// handshake + records through send/recv callbacks that ride ns_tcp_send/recv (our CCMP
// data path).
//
// Identity: this device's OWN EC P-256 key + self-signed cert (device_cert.h), generated
// on first boot and persisted in littlefs — NOT a key baked into the (open-source)
// image. Every netstack build before per-device certs served one shared cert (CN=heapless)
// whose private key was in this file, so anyone could impersonate any device; clients
// that pinned that hash re-pin silently (device_cert_core.h kLegacySharedCertSha256).
// The :443 listener is not opened until the identity is installed (g_tls_setup), so a
// handshake never meets a missing/partial cert.
constexpr bool TLS_SERVER = true;
// mbedTLS ABI: these are declared with the from-source mbedtls's own headers and config
// (@embedded's mbedtls_src propagates MBEDTLS_CONFIG_FILE to every consumer, and the
// prebuilt SDK's mbedtls headers are off the include path:
// @embedded nix/mbedtls_src.BUILD + nix/arduino_esp32.BUILD). Before that this file silently got
// upstream's default config: a 344 B mbedtls_ssl_context against the library's 552 B, so
// every init / setup / session reset overran g_ssl by 208 B into the next global (#444,
// found by #440; root cause #468). //firmware/player_app:tls_abi_test reads each type's
// size from the linked library's own code in the shipped ELF and requires these globals
// to match it EXACTLY, so no padding box is needed: a header/config mismatch, in either
// direction, fails the build's test instead of being absorbed.
mbedtls_ssl_config g_conf;
mbedtls_x509_crt g_srvcert;
mbedtls_pk_context g_pk;
bool g_tls_setup = false;

// Concurrent wss sessions, one per TCP server slot (tcp_slots.rs): 1 on the players, where
// RAM is tight, 2 on the P4's C6 front end (LM_WSS_SESSIONS; docs/design/p4-c6-split.md
// §4.3.1). Everything that was "the" session is per-session state (struct Session); the
// config, cert and key above are shared. The loop serves the sessions in turn, selecting
// each one's slot. One TLS context per session, in an array: at N = 1 the symbol is one
// context, exactly the library's size (tls_abi_test).
#ifndef LM_WSS_SESSIONS
#define LM_WSS_SESSIONS 1
#endif
constexpr int kSessions = LM_WSS_SESSIONS;
mbedtls_ssl_context g_ssl[kSessions];

struct Session {
  bool setup = false;   // mbedtls_ssl_setup done (bound to g_conf)
  bool tls_hs = false;  // TLS handshake complete
  bool ws_up = false;   // WS upgraded: the LED Mapper protocol is live
  uint32_t ws_up_ms = 0;  // millis() at the upgrade (netstack_data_plane_active)
  // The session is closing: ws_pump returned false (the peer's WS close / TLS
  // close_notify, a torn read, or a reply that couldn't be written) and our close_notify is
  // out, but the slot stays Established — ws_up still set — until the peer's FIN lands and
  // the s==4/0 path re-listens (or the goodbye reclaim does, kGoodbyeLingerMs on). Load-shedding (serving_live) must stay DISARMED for that whole
  // stretch: the client that just closed reconnects at once on a fresh port (the agent
  // bridge's reconnect, the post-WS cert-trust GET, a HITL driver's next session) and must
  // never be RST-refused. Set where the close starts; cleared by the next WS upgrade.
  bool ws_closing = false;
  // ws_pump returned false: the TLS read failed or the session is closing. Never read this
  // session's mbedtls context again until session_clear: after a failed read the context
  // is unusable (when Espressif's dynamic RX buffer can't be allocated, e.g. a 16 KB record
  // on a tight heap, it is left pointing at a header on a dead stack frame, and every
  // further read parsed that as a record length: allocations of garbage sizes and a log
  // line each loop until the peer's FIN). The serve loop drains and drops the TCP bytes
  // instead, so the FIN still lands.
  bool pump_done = false;
  // True once ws_pump has begun writing a RESPONSE on this slot — the WS 101 upgrade
  // OR the one-shot cert-trust-page GET. Distinguishes an actively-serving connection (which
  // must NOT be killed by the pre-WS 4s wedge gate while it finishes serving + closing) from
  // a genuinely silent pre-WS wedge (a tls_churn TLS-then-silent peer that never responded,
  // which the 4s gate must still reclaim). The post-WS 6s peer-gone gate covers a responding
  // connection instead. Cleared on every re-listen / reclaim (alongside ws_up).
  bool responding = false;
  // Why this session is closing (lm_devlog::CloseReason, docs/design/device-log.md): named by
  // the first site that decides to close it (close_note), recorded with the close
  // (close_record, from session_clear) and cleared there. close_logged: its "[wss] closing"
  // line is out already (log_ws_close, with the write details).
  uint8_t close_why = 0;
  bool close_logged = false;
  bool close_derived = false;  // read off the TCP state (close_note_tcp), not named by a site
  int32_t close_err = 0;
  // Session takeover (#444): an IDLE session is handed to a newcomer instead of refusing it
  // (policy, thresholds and rationale: session_takeover.h). One Policy per wss session.
  lm_takeover::Policy takeover;
  // Edge tracker for "a wss client just appeared on :443". When it does, we gracefully
  // disconnect the VESTIGIAL post-provision BLE link (see netstack_loop): after the central
  // drops the provisioning link, the controller otherwise only fires EV_DISCONN on the ~6s
  // supervision timeout (netstack hci.rs), and until then coex keeps yielding ~28% of WiFi to
  // the now-dead link — the exact window the wss handshake/welcome runs in, so its packets land
  // in the BLE yield slots and get dropped (RST / welcome-timeout). A wss client only appears
  // AFTER provisioning (redirect + PROVISIONED went out over BLE), so the link is expendable:
  // tearing it down gracefully frees the radio for the handshake, reclaims BLE heap, and the
  // host re-advertises so the device stays connectable. We do NOT blanket-starve BLE — a fresh
  // central reconnecting still gets normal coex priority.
  bool was_active = false;
  // TLS bytes moved each way (the pre-WS wedge gate's progress signal; the first few are
  // logged).
  uint32_t bio_tx = 0, bio_rx = 0;
  // The reclaim gates' clocks and progress marks (serve_slot), and the logged states.
  uint32_t hs_since = 0, hs_prog = 0;
  uint32_t txstuck_since = 0, last_una = 0;
  uint32_t quiet_since = 0, last_rx = 0;
  uint32_t close_since = 0, close_prog = 0;
  uint32_t bye_since = 0;  // a closing WS session's wait for the peer's FIN (goodbye_overdue)
  // When the peer last acknowledged (or nothing was outstanding): the incident ring's
  // ms-since-ACK. una_seen = snd_una at that moment.
  uint32_t una_seen = 0, una_ms = 0;
  uint32_t last_state = 99;
  int last_hstate = -1;
  // WS reassembly buffer. Clients shard anything over CHUNK_BYTES (4096) into UploadChunk
  // windows, so a single inbound frame never exceeds ~4KB + protobuf overhead — 6KB is ample.
  // Kept small on purpose: on the C6 all internal SRAM is DMA-capable, and oversized BSS here
  // starves the WiFi driver's DMA RX-buffer allocation (esp_wifi_init fails, beacons=0).
#if defined(LM_NS_BIG_WINDOWS)
  // A P4's front end (big TCP windows): several pipelined OTA chunks (4 KB each + overhead)
  // can land in one pump; a frame is still at most a TLS record (6 KB).
  uint8_t ws_rx[14336];
#else
  uint8_t ws_rx[6144];
#endif
  size_t ws_rxlen = 0;
};
Session g_sess[kSessions];
// The session being served: its TCP slot is the one selected (sess_select).
Session *g_s = &g_sess[0];
// Where the app's unsolicited pushes go (netstack_ws_send): the session whose message was
// dispatched last. With one session, always that one.
Session *g_push = &g_sess[0];
int sess_index(const Session *s) { return (int)(s - g_sess); }
mbedtls_ssl_context *ssl_of(const Session *s) { return &g_ssl[sess_index(s)]; }
// The served session's TLS context.
mbedtls_ssl_context *cur_ssl() { return ssl_of(g_s); }
static void sess_select(Session *s) {
  g_s = s;
  ns_tcp_select((uint32_t)sess_index(s));
}

static int tls_rng(void *, unsigned char *buf, size_t len) {
  esp_fill_random(buf, len);
  return 0;
}
// Enqueue `len` bytes into the TCP send window and stream out as many segments as the
// peer's window currently allows. Returns the bytes accepted into the window.
static uint32_t tcp_send_all(const uint8_t *data, uint32_t len) {
  uint32_t acc = ns_tcp_enqueue(data, len);
  uint32_t n;
  while ((n = ns_tcp_pump_tx((uint32_t)millis(), tx_ip_slot(), kTxIpCap)) > 0) send_ip(tx_ip_slot(), n);
  return acc;
}
// BIO send: hand the TLS record bytes to the TCP send window. Returns the bytes accepted
// (mbedtls advances by that), or WANT_WRITE when the window buffer is full — ACKs drain it
// and the record is retried. Unlike the old stop-and-wait path, many segments can be in
// flight at once, so replies/streams pipeline instead of blocking one RTT per segment.
// The BIO context is the Session: mbedtls only calls these from an operation on that
// session's context, which already selected its slot (selected again here regardless).
static int bio_send(void *ctx, const unsigned char *buf, size_t len) {
  Session *s = static_cast<Session *>(ctx);
  ns_tcp_select((uint32_t)sess_index(s));
  uint32_t acc = tcp_send_all(buf, (uint32_t)len);
  if (acc == 0) return MBEDTLS_ERR_SSL_WANT_WRITE;  // window full; ACKs drain it, record retried
  if (s->bio_tx++ < 24) Console().printf("  bio_send len=%u took=%u\n", (unsigned)len, (unsigned)acc);
  return (int)acc;
}
// Reads of a record header's size are all-or-nothing (tls_bio_rx.h): the ESP-IDF dynamic
// buffer port keeps a partly read header in a stack local and loses it, so a header split
// across two reads (in-order data stalled mid-header on a lossy link) corrupted the stream.
static uint32_t g_bio_hdr_hold = 0;  // reads held back that way (the [net] line's hdr_hold)
static int bio_recv(void *ctx, unsigned char *buf, size_t len) {
  Session *s = static_cast<Session *>(ctx);
  ns_tcp_select((uint32_t)sess_index(s));
  const uint32_t avail = ns_tcp_rx_avail();
  const size_t take = tls_bio_rx_take(len, avail);
  if (take == 0) {
    if (avail > 0) g_bio_hdr_hold++;  // a partial record header waits for its tail
    return MBEDTLS_ERR_SSL_WANT_READ;
  }
  uint32_t n = ns_tcp_recv(buf, (uint32_t)take);
  if (n == 0) return MBEDTLS_ERR_SSL_WANT_READ;
  if (s->bio_rx++ < 24) Console().printf("  bio_recv want=%u got=%u\n", (unsigned)len, n);
  return (int)n;
}

// Abandon the current TLS session (re-listen / reclaim / deauth paths). A no-op until the
// server is set up: before the device identity exists there is no session to reset (and
// mbedtls_ssl_session_reset on a context that was never mbedtls_ssl_setup'd dereferences
// its unset conf).
static void tls_session_reset() {
  if (g_tls_setup) mbedtls_ssl_session_reset(cur_ssl());
}

}  // namespace
// netstack_transport.h: told when a session that had a client ends (the C6 front end).
void (*netstack_session_closed)(uint16_t session) = nullptr;

// The device log's session-close store (devlog_keep.h, the app's devlog.h): the last
// kCloseRing close records and a counter per reason, in RTC no-init RAM (they survive a
// reset; a power-on clears them). Written from the netstack loop only; get_device_log reads
// it on the same task. Weak: the OTA loader links this file but keeps no device log (its RTC
// layout is not the app's), and records nothing.
extern "C" lm_devlog::CloseStore *lm_devlog_closes() __attribute__((weak));
static lm_devlog::CloseStore *closes() { return lm_devlog_closes ? lm_devlog_closes() : nullptr; }

namespace {

// Name why the served session is closing: the first site wins, until the close is recorded.
static void close_note(uint8_t why, int32_t err) {
  if (g_s->close_why != lm_devlog::kCloseNone) return;
  g_s->close_why = why;
  g_s->close_err = err;
}

// No site named it: what the TCP layer saw (the peer's FIN / RST, or the peer gone silent).
// Before a re-listen replaces the connection.
static void close_note_tcp() {
  switch (ns_tcp_done_why()) {
    case 1: close_note(lm_devlog::kClosePeerGone, 0); break;
    case 2: close_note(lm_devlog::kCloseTcpRst, 0); break;
    case 3: close_note(lm_devlog::kCloseTcpFin, 0); break;
    default: return;
  }
  g_s->close_derived = true;
}

// Record the served session's close (session_clear): counted always; its record kept in the
// ring when the session had a client (TLS up, WS up or serving a GET) or a site named the
// reason. Nothing for a slot that never held a connection. One log line per close.
// noinline: its line buffer stays off serve_slot's stack (stack_bound).
__attribute__((noinline)) static void close_record(bool existed) {
  Session *s = g_s;
  const bool had = s->tls_hs || s->ws_up || s->responding;
  const bool derived = s->close_derived;
  if (!had && !existed && s->close_why == lm_devlog::kCloseNone) return;
  lm_devlog::CloseStore *st = closes();
  const uint32_t boot = st ? st->boot_count : 0;
  lm_devlog::CloseRec r{};
  r.reason = s->close_why;
  r.session = (uint8_t)(sess_index(s) + 1);
  r.was_ws_up = s->ws_up ? 1 : 0;
  r.flags = (uint8_t)((s->tls_hs ? lm_devlog::kCloseFlagTls : 0) | (s->responding ? lm_devlog::kCloseFlagServing : 0) |
                      (s->ws_closing ? lm_devlog::kCloseFlagClosing : 0) | (derived ? lm_devlog::kCloseFlagDerived : 0) |
                      (boot & 15) << 4);
  r.err = s->close_err;
  r.uptime_ms = (uint32_t)millis();
  // A one-shot GET (the manifest, the cert page) is counted only: an agent polling the
  // manifest would otherwise flush the sessions that matter out of the ring.
  const bool keep = (had || !derived) && r.reason != lm_devlog::kCloseServed;
  if (st) lm_devlog::closes_record(st, r, keep);
  // The incident ring (incident.h) keeps a snapshot of a close the client didn't ask for.
  if (lm_incident_session_close) lm_incident_session_close(r.reason, r.err);
  if (!s->close_logged)
    Console().printf("[wss] closed: %s (%ld) session %u ws=%u tls=%u%s\n", lm_devlog::close_reason_name(r.reason),
                     (long)r.err, (unsigned)r.session, (unsigned)r.was_ws_up, s->tls_hs ? 1u : 0u,
                     keep ? "" : " (counted)");
  s->close_why = lm_devlog::kCloseNone;
  s->close_err = 0;
  s->close_logged = false;
  s->close_derived = false;
}

// Abandon the served session's TLS and WS state for a fresh listener: the reset every
// re-listen / reclaim / deauth path does. A session that had a client is reported closed
// (netstack_session_closed).
static void session_clear() {
  {
    const uint32_t ts = ns_tcp_state();
    close_record(ts == 2 || ts == 3 || ts == 4 || ts == 6);
  }
  if (netstack_session_closed && (g_s->tls_hs || g_s->ws_up || g_s->responding))
    netstack_session_closed((uint16_t)(sess_index(g_s) + 1));
  tls_session_reset();
  g_s->tls_hs = false;
  g_s->ws_up = false;
  g_s->responding = false;
  g_s->pump_done = false;
  g_s->ws_rxlen = 0;
}

// Whether any session is live (WS upgraded), and whether any slot holds a client (SynRcvd /
// Established): the "a client is connected" gates (DHCP renewal, the gratuitous ARP and
// mDNS announcements, the data-plane priority). They read the slots without selecting them.
bool any_ws_up() {
  for (const Session &ss : g_sess)
    if (ss.ws_up) return true;
  return false;
}
static bool any_client() {
  for (int i = 0; i < kSessions; i++) {
    uint32_t ts = ns_tcp_slot_state((uint32_t)i);
    if (ts == 2 || ts == 6) return true;
  }
  return false;
}

// session_clear() for every session (the link went away under all of them), leaving the
// first selected.
static void sessions_clear_all(uint8_t why, int32_t err) {
  for (int i = kSessions - 1; i >= 0; i--) {
    sess_select(&g_sess[i]);
    const uint32_t ts = ns_tcp_state();
    if (g_s->tls_hs || g_s->ws_up || g_s->responding || ts == 2 || ts == 3 || ts == 4 || ts == 6)
      close_note(why, err);  // only a slot that held a connection had a close
    session_clear();
    g_s->bio_tx = g_s->bio_rx = 0;
  }
}

// Install the device identity into the server: parse this device's DER key + cert into
// mbedtls's own copies (in the TLS region), then free the boot-time DER buffers so the
// steady state holds only the parsed structures — as it did with the baked cert. On a
// parse failure the identity is discarded and regenerated (device_cert_reject).
static bool g_identity_installed = false;
namespace lm_mesh {
void boot();  // mesh_glue.h: a fixture in a mesh turns it back on once its device key is here (M7)
}
static bool tls_install_identity() {
  size_t kl = 0, cl = 0;
  const uint8_t *key = device_cert_key_der(&kl);
  const uint8_t *crt = device_cert_cert_der(&cl);
  int r = crt ? mbedtls_x509_crt_parse_der(&g_srvcert, crt, cl) : -1;
  int r2 = key ? mbedtls_pk_parse_key(&g_pk, key, kl, nullptr, 0, tls_rng, nullptr) : -1;
  device_cert_release();
  if (r != 0 || r2 != 0) {
    Console().printf("[tls] device identity install failed: cert=%d key=%d\n", r, r2);
    mbedtls_x509_crt_free(&g_srvcert);
    mbedtls_pk_free(&g_pk);
    mbedtls_x509_crt_init(&g_srvcert);
    mbedtls_pk_init(&g_pk);
    device_cert_reject((uint32_t)millis());
    lm_publish_tls_info(device_cert_machine().state_name(), "", false);
    return false;
  }
  mbedtls_ssl_conf_own_cert(&g_conf, &g_srvcert, &g_pk);
  g_identity_installed = true;
  lm_mesh::boot();
  return true;
}

// Bind the server context to the (identity-bearing) config; :443 opens once this holds.
// Retried from netstack_loop if it fails (an allocation in the TLS region), so a
// transient failure can't strand :443 closed until reboot.
static bool tls_setup_session() {
  for (Session &ss : g_sess) {
    if (ss.setup) continue;
    int r3 = mbedtls_ssl_setup(ssl_of(&ss), &g_conf);
    if (r3 != 0) {
      Console().printf("[tls] mbedtls_ssl_setup failed -0x%04x; retrying\n", (unsigned)-r3);
      mbedtls_ssl_free(ssl_of(&ss));
      mbedtls_ssl_init(ssl_of(&ss));
      return false;
    }
    mbedtls_ssl_set_bio(ssl_of(&ss), &ss, bio_send, bio_recv, nullptr);
    ss.setup = true;
  }
  g_tls_setup = true;
  // The served cert's SHA-256 (device_cert_sha256): the manifest's tls.cert_sha256 and
  // TlsInfo's pin, so a client can pin this device's self-signed cert per device id.
  lm_publish_tls_info(device_cert_machine().state_name(), device_cert_sha256(),
                      device_cert_machine().persisted());
  Console().printf("TLS init: setup ok (per-device identity, sha256=%s, persisted=%d)\n",
                device_cert_sha256(), device_cert_machine().persisted() ? 1 : 0);
  return true;
}

void tls_init() {
  tls_region_install();  // mbedtls allocates from its own region from here on
  ns_tcp_set_delay_ack(1);  // delayed ACKs: fewer bare ACK frames on a lossy link (tcp.rs)
  for (mbedtls_ssl_context &c : g_ssl) mbedtls_ssl_init(&c);
  mbedtls_ssl_config_init(&g_conf);
  mbedtls_x509_crt_init(&g_srvcert);
  mbedtls_pk_init(&g_pk);
  mbedtls_ssl_config_defaults(&g_conf, MBEDTLS_SSL_IS_SERVER, MBEDTLS_SSL_TRANSPORT_STREAM,
                              MBEDTLS_SSL_PRESET_DEFAULT);
  mbedtls_ssl_conf_rng(&g_conf, tls_rng, nullptr);
  mbedtls_ssl_conf_authmode(&g_conf, MBEDTLS_SSL_VERIFY_NONE);
  // The identity is normally ready long before this (setup() loads or generates it before
  // the WiFi bring-up). If generation failed, :443 stays closed; netstack_loop retries
  // (device_cert_poll) and finishes the setup once it succeeds.
  if (device_cert_ready() && tls_install_identity() && tls_setup_session()) {
    // ready: :443 opens with the lease
  } else if (!device_cert_ready()) {
    lm_publish_tls_info(device_cert_machine().state_name(), "", false);
    Console().printf("TLS init: device identity not ready (%s) — :443 held closed\n",
                  device_cert_machine().state_name());
  }
}

// ---- WebSocket + player: the LED Mapper protocol over the proven TLS -----------------
// When PLAYER_MODE, once TLS is up we speak RFC6455: consume the HTTP upgrade, then feed
// each binary WS message to the player session core (lm_player_handle) and frame its
// reply back. This is the transport the HITL e2e exercises (wss:443/ws): hello/welcome,
// time_sync, set_device_name, get_hardware_config — all handled inside lm_player_handle.
constexpr bool PLAYER_MODE = true;

// Receive + decrypt one link frame and drive it through the L3/TCP handler. Called from
// the TLS write spin so the peer's ACK is processed and the stop-and-wait TCP frees its
// in-flight segment — otherwise a write that spans >1 segment (or follows an unacked one)
// deadlocks: bio_send returns WANT_WRITE forever because no RX drain runs to clear tx_data.
// loopTask's link RX scratch, shared by its two receive paths: netstack_loop's drain and
// pump_link_once (the TLS-write spin). One full MPDU (ns_mac_recv truncates to the cap, and
// a truncated frame fails CCMP's MIC) plus one software-CCMP plaintext. The paths never
// nest: pump_link_once runs only under tls_write_all (ws_pump / lm_ws_send, after the
// drain), and nothing the drain calls (handle_l3, bgscan_on_frame, the EAPOL replies)
// reaches a TLS write; g_rx_draining turns a violation into a skipped RX instead of a
// clobbered frame. Static rather than on the drain's frame: those 1.6 KB were the
// biggest frame on loopTask's deepest path (stack_bound_test). Was four 1.6 KB buffers.
constexpr uint32_t kRxFrameCap = 1600;
uint8_t g_rxf[kRxFrameCap];
uint8_t g_rx_pt[kRxFrameCap];
bool g_rx_draining = false;
// When loopTask last pulled from the RX ring (esp_timer µs). coex_timer_cb treats a gap of
// more than kRxStallUs as a stall (a TLS handshake's crypto, ~270 ms) and moves the kept
// frames pinning the ring's head into the side queue (ns_mac_rx_shed). Normal loop gaps
// run to ~33 ms.
volatile uint32_t g_rx_service_us = 0;
constexpr uint32_t kRxStallUs = 50000;

// The mesh (docs/design/mesh.md M3, mesh_glue.h): off until MESH ON, and then the only
// cost is its heap block. link_recv is ns_mac_recv while it is off; while on it reaps with
// the RX vector and offers every frame to the mesh before the STA path. (The M3a spike
// image, LM_MESH_SPIKE, keeps its own path there while the mainline mesh is off.)
#include "mesh_glue.h"

// [loop] slow ns: where a netstack pass over 50 ms went (ctrldrop loopstall). Each mark
// closes a fixed segment (a skipped mark's time falls into the next one); the destructor
// prints them, in ms, only when the whole pass ran over (main.cpp's [loop] slow netstack
// names the pass, this its parts). Its state is static, not in netstack_loop's frame: that
// frame is on loopTask's deepest path (stack_bound_test; netstack_loop runs on loopTask
// only), and the print is out of line.
enum NsSeg : uint8_t { kSegBle, kSegBlePlayer, kSegRx, kSegMesh, kSegJoin, kSegTcp, kSegImprovDhcp, kSegSntp,
                       kSegMisc, kSegServe, kSegN };
__attribute__((noinline, cold)) static void ns_pass_slow_log(uint32_t total_us, const uint8_t *ms, uint32_t tail_ms) {
  Log().printf("[loop] slow ns %lu ms: ble %u ble_player %u rx %u mesh %u join %u tcp %u improv_dhcp %u "
               "sntp %u misc %u serve %u tail %lu\n",
               (unsigned long)(total_us / 1000), ms[kSegBle], ms[kSegBlePlayer], ms[kSegRx], ms[kSegMesh],
               ms[kSegJoin], ms[kSegTcp], ms[kSegImprovDhcp], ms[kSegSntp], ms[kSegMisc], ms[kSegServe],
               (unsigned long)tail_ms);
}
struct NsPassState {
  uint32_t t0, prev;
  uint8_t ms[kSegN];  // (255: 255 ms or more)
};
static NsPassState g_ns_pass;
struct NsPassProbe {
  NsPassProbe() {
    g_ns_pass.t0 = g_ns_pass.prev = (uint32_t)esp_timer_get_time();
    memset(g_ns_pass.ms, 0, sizeof g_ns_pass.ms);
  }
  void mark(NsSeg seg) {
    const uint32_t t = (uint32_t)esp_timer_get_time(), d = (t - g_ns_pass.prev) / 1000;
    g_ns_pass.ms[seg] = (uint8_t)(d > 255 ? 255 : d);
    g_ns_pass.prev = t;
  }
  ~NsPassProbe() {
    const uint32_t end = (uint32_t)esp_timer_get_time(), t0 = g_ns_pass.t0;
    if (end - t0 >= 50000) ns_pass_slow_log(end - t0, g_ns_pass.ms, (end - g_ns_pass.prev) / 1000);
  }
};

// Stream out every slot's send window, as far as each peer's window allows; then the
// served session's slot is selected again. (One slot on the players: just that one.)
static void tcp_pump_all() {
  for (int i = 0; i < kSessions; i++) {
    ns_tcp_select((uint32_t)i);
    uint32_t tn;
    while ((tn = ns_tcp_pump_tx((uint32_t)millis(), tx_ip_slot(), kTxIpCap)) > 0)
      send_ip(tx_ip_slot(), tn);
  }
  ns_tcp_select((uint32_t)sess_index(g_s));
}

// Send every slot's deferred ACK (ns_tcp_set_delay_ack) that no reply segment carried.
// Called at the end of each serve pass and while tls_write_all spins, so an inbound
// segment is never left unacknowledged past the pass that received it.
static void tcp_ack_flush_all() {
  for (int i = 0; i < kSessions; i++) {
    ns_tcp_select((uint32_t)i);
    uint32_t an = ns_tcp_ack_flush(tx_ip_slot(), kTxIpCap);
    if (an > 0) send_ip(tx_ip_slot(), an);
  }
  ns_tcp_select((uint32_t)sess_index(g_s));
}

// Run every slot's retransmit timer (ns_tcp_tick), the same way.
static void tcp_tick_all() {
  for (int i = 0; i < kSessions; i++) {
    ns_tcp_select((uint32_t)i);
    uint32_t rn = ns_tcp_tick((uint32_t)millis(), tx_ip_slot(), kTxIpCap);
    if (rn > 0) send_ip(tx_ip_slot(), rn);
  }
  ns_tcp_select((uint32_t)sess_index(g_s));
}

// A data frame from the AP was decrypted: it still uses this session's keys.
static void note_link_proof() { g_proof.on_proof((uint32_t)millis()); }

static void pump_link_once() {
  if (!g_rx_draining) g_rx_service_us = (uint32_t)esp_timer_get_time();
  uint32_t n = g_rx_draining ? 0 : link_recv(g_rxf, sizeof(g_rxf));
  NS_TRACE(if (!g_rx_draining) {  // a skipped RX (see g_rx_draining) is not an empty ring
    if (n == 0) g_ns_rx_stamps.empty_poll_us = ns_now_us();
    else g_ns_rx_stamps.reap_us = ns_now_us();
  });
  if (n > 0 && (g_rxf[0] & 0x0c) == 0x08 && (g_rxf[1] & 0x40)) {  // protected data frame from the AP
    uint32_t pl = 0;
    for (uint32_t trim = 0; trim <= 4 && pl == 0; trim++)
      if (n > trim + 32) pl = ns_sta_decrypt(g_rxf, n - trim, g_rx_pt, sizeof(g_rx_pt));
    if (pl) { note_link_proof(); note_rx_sa(g_rxf); handle_l3(g_rx_pt, pl); }
  }
  // ALWAYS try to stream the send window out — whether or not a frame arrived. During a
  // TLS write-stall (snd_buf full) the only way it drains is ACKs freeing space + the RTO's
  // go-back-N resend; both need pump_tx to run every spin, not just when RX happens to land.
  tcp_pump_all();
  tcp_ack_flush_all();  // a write stall must not hold back the ACKs of what we received
}

// Write all `len` bytes through TLS. On WANT_WRITE the send window is full — pump the link
// so the peer's ACKs free space (and the RTO's go-back-N resend recovers a lost segment)
// until the write can proceed.
// The last tls_write_all failure (printed with the close reason): 1 = no ACK progress for
// 3 s, else the mbedtls error; with how far the write got.
static int g_tls_write_fail = 0;
static uint32_t g_tls_write_off = 0, g_tls_write_len = 0;

static bool tls_write_all(const uint8_t *buf, size_t len) {
  size_t off = 0;
  uint32_t stall_since = 0;
  while (off < len) {
    int w = mbedtls_ssl_write(cur_ssl(), buf + off, len - off);
    if (w > 0) {
      off += w;
      stall_since = 0;  // progress — reset the stall clock
    } else if (w == MBEDTLS_ERR_SSL_WANT_WRITE || w == MBEDTLS_ERR_SSL_WANT_READ) {
      pump_link_once();  // process ACKs (free send-window space) + stream out the window
      // Let the stack's RTO fire while we spin (a lost segment is retransmitted by the stack,
      // not this loop): go-back-N re-sends the window so a stall during a write recovers.
      tcp_tick_all();
      // Time-based deadline, not an iteration count: a burst of small replies can legitimately
      // back-pressure for a few RTOs (300ms, backed off), and an iteration cap could trip
      // BEFORE the first RTO even fires — dropping the connection mid-sweep. Give real loss
      // several RTO/backoff cycles to recover before giving up. The clock resets on ANY
      // progress (above), so a slow-but-alive peer never trips it — only ZERO ACKs for the
      // whole window. Bounded to 3s (was 8s): this loop runs on loopTask, so while it spins
      // only pump_link_once's RX is serviced — no main-loop work, no reconnect-accept. A
      // faster give-up caps that deafness (fx_bench saw a fast effect fill the window and a
      // reply-write spin ~8s, going deaf mid-sweep); 3s is still many RTO/backoff cycles.
      uint32_t now = (uint32_t)millis();
      if (stall_since == 0) stall_since = now == 0 ? 1 : now;
      else if (now - stall_since > 3000) {  // peer truly vanished
        g_tls_write_fail = 1, g_tls_write_off = off, g_tls_write_len = len;
        return false;
      }
    } else {
      g_tls_write_fail = w, g_tls_write_off = off, g_tls_write_len = len;
      return false;
    }
  }
  return true;
}

// Frame + send one server WS message (unmasked). Header + payload go out as ONE buffer so
// a small reply is a single TLS record / TCP segment (no mid-message stop-and-wait stall):
// the header is written into the `headroom` bytes just before `payload` (the app's tx
// buffer reserves kWsSendHeadroom; a PONG echoes in place in g_ws_rx, behind the client's
// longer masked header). Too little headroom falls back to header, then payload.
// Returns false if the write ultimately failed (tls_write_all gave up on a vanished peer) —
// the caller tears the connection down so the single server slot is freed for the next client
// instead of being held by a dead peer (a wss wedge). Best-effort callers may ignore it.
static bool ws_send(uint8_t opcode, uint8_t *payload, size_t len, size_t headroom) {
  uint8_t hdr[kWsSendHeadroom];
  size_t hn = ws_build_frame_header(opcode, len, hdr);
  if (hn <= headroom) {
    memcpy(payload - hn, hdr, hn);
    return tls_write_all(payload - hn, hn + len);
  }
  if (!tls_write_all(hdr, hn)) return false;
  return len ? tls_write_all(payload, len) : true;
}

// Drive the WS layer once: pull TLS bytes, complete the upgrade, then dispatch any
// complete frames. Returns false if the connection should be torn down.
// Why ws_pump() returned false: the session's close reason (close_note, recorded with the
// close by session_clear; lm_devlog::CloseReason). The device closing a live stream
// otherwise leaves no trace in the serial log, nor in the device log.
#define WS_CLOSE(why, err) (close_note((why), (int32_t)(err)), false)
// A write that failed (tls_write_all): no ACK for 3 s, or an mbedtls error.
#define WS_CLOSE_WRITE(len)                                                                     \
  (g_tls_write_fail == 1 ? WS_CLOSE(lm_devlog::kCloseWriteStall, (len)) \
                         : WS_CLOSE(lm_devlog::kCloseWriteError, g_tls_write_fail))

// The closing line of a live session, with the failed write's details.
// noinline: its line buffer stays off serve_slot's stack (stack_bound).
__attribute__((noinline)) static void log_ws_close() {
  Console().printf("[wss] closing: %s (%ld) session %d write_fail=%d at %u/%u tcp_tx_room=%u\n",
                   lm_devlog::close_reason_name(g_s->close_why), (long)g_s->close_err, sess_index(g_s) + 1,
                   g_tls_write_fail, (unsigned)g_tls_write_off, (unsigned)g_tls_write_len,
                   (unsigned)ns_tcp_tx_room());
  g_tls_write_fail = 0;
  g_s->close_logged = true;
}

__attribute__((noinline, cold)) static void ws_frame_slow_log(uint32_t fd0, uint32_t fd1, uint32_t fd2, uint32_t in,
                                                              int out, uint32_t prio) {
  Log().printf("[loop] slow ws %lu ms: in %u B dispatch %lu, reply %d B write %lu prio %lu\n",
               (unsigned long)((fd2 - fd0) / 1000), (unsigned)in, (unsigned long)((fd1 - fd0) / 1000), out,
               (unsigned long)((fd2 - fd1) / 1000), (unsigned long)prio);
}
static bool ws_pump() {
  // Drain EVERY TLS record available this call, not one. mbedtls_ssl_read returns one record's
  // plaintext; a single WS frame (e.g. a set_texture) is ~one record, so reading one per loop()
  // capped inbound throughput at one frame per cooperative render round-robin — well under what
  // the link sustains (the vendor's esp_https_server task processes many frames per render
  // cycle). Loop until WANT_READ (nothing buffered in mbedtls AND nothing new on ns_tcp) so a
  // burst of streamed frames is applied in one iteration and the per-loop overhead amortizes.
  for (int iter = 0; iter < 128; iter++) {
    // A frame (or an HTTP request) that outgrew the reassembly buffer: mbedtls_ssl_read of 0
    // bytes would return 0 and look like the peer's close_notify.
    if (g_s->ws_rxlen >= sizeof(g_s->ws_rx)) return WS_CLOSE(lm_devlog::kCloseTooBig, g_s->ws_rxlen);
    int r = mbedtls_ssl_read(cur_ssl(), g_s->ws_rx + g_s->ws_rxlen, sizeof(g_s->ws_rx) - g_s->ws_rxlen);
    if (r == MBEDTLS_ERR_SSL_WANT_READ || r == MBEDTLS_ERR_SSL_WANT_WRITE) return true;  // drained
    if (r <= 0)  // close_notify or error
      return WS_CLOSE(r == 0 || r == MBEDTLS_ERR_SSL_PEER_CLOSE_NOTIFY ? lm_devlog::kClosePeerCloseNotify
                      : r == MBEDTLS_ERR_SSL_ALLOC_FAILED                ? lm_devlog::kCloseAllocFail
                                                                         : lm_devlog::kCloseTlsRead,
                      r);
    g_s->ws_rxlen += r;
    NS_TRACE(g_ns_rx_stamps.decoded_us = ns_now_us());

    if (!g_s->ws_up) {
      // Wait for the full HTTP upgrade request (ends with a blank line), then 101.
      g_s->ws_rx[g_s->ws_rxlen < sizeof(g_s->ws_rx) ? g_s->ws_rxlen : sizeof(g_s->ws_rx) - 1] = 0;
      if (!strstr((char *)g_s->ws_rx, "\r\n\r\n")) return true;  // headers incomplete
      char key[80];
      // GET /.well-known/splanc.json: the agent discovery manifest (device identity,
      // firmware, protocol features, cert pin, agent bundle). One-shot like the cert page.
      static const char kManifestGet[] = "GET /.well-known/splanc.json";
      if (strncmp((char *)g_s->ws_rx, kManifestGet, sizeof kManifestGet - 1) == 0 &&
          (g_s->ws_rx[sizeof kManifestGet - 1] == ' ' || g_s->ws_rx[sizeof kManifestGet - 1] == '?')) {
        const uint8_t *body = nullptr;
        int bn = lm_agent_manifest_body(device_cert_sha256(), &body);
        char hdr[192];
        int hn = bn > 0 ? snprintf(hdr, sizeof hdr,
                                   "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                                   "Access-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n"
                                   "Content-Length: %d\r\nConnection: close\r\n\r\n", bn)
                        : snprintf(hdr, sizeof hdr,
                                   "HTTP/1.1 500 Internal Server Error\r\n"
                                   "Content-Length: 0\r\nConnection: close\r\n\r\n");
        g_s->responding = true;
        tls_write_all((const uint8_t *)hdr, hn);
        if (bn > 0) tls_write_all(body, (size_t)bn);
        return WS_CLOSE(lm_devlog::kCloseServed, bn);
      }
      if (!ws_find_key((char *)g_s->ws_rx, key, sizeof key)) {
        // Not a WebSocket upgrade — this is the browser's plain GET / for the cert-trust
        // landing (the webapp's certApprovalUrl points at https://<host>/). Serve the same
        // one-shot page the vendor's wss_page_handler serves: it postMessages
        // 'ledmapper-cert-ok' to window.opener so the app's popup trust flow closes and
        // reconnects over the now-trusted cert. Without a response the browser got
        // ERR_EMPTY_RESPONSE and the trust flow dead-ended (no postMessage, no return).
        static const char kCertPage[] =
            "<!doctype html><meta charset=utf-8>"
            "<meta name=viewport content='width=device-width,initial-scale=1'>"
            "<title>LED Mapper player</title>"
            "<body style='font-family:system-ui;background:#111;color:#eee;padding:2rem'>"
            "<h2>Certificate accepted \xE2\x9C\x93</h2>"
            "<p>You can close this and return to the LED Mapper app — it connects to "
            "this device directly.</p>"
            "<script>try{if(window.opener)window.opener.postMessage("
            "'ledmapper-cert-ok','*');}catch(e){}</script>";
        char hdr[128];
        int hn = snprintf(hdr, sizeof hdr,
                          "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n"
                          "Content-Length: %u\r\nConnection: close\r\n\r\n",
                          (unsigned)(sizeof kCertPage - 1));
        g_s->responding = true;  // serving a response now — exempt from the pre-WS 4s wedge gate
        tls_write_all((const uint8_t *)hdr, hn);
        tls_write_all((const uint8_t *)kCertPage, sizeof kCertPage - 1);
        // one-shot: close after serving so the ~28 KB TLS session frees
        return WS_CLOSE(lm_devlog::kCloseServed, 0);
      }
      char accept[29];
      ws_accept_key(key, accept);
      char resp[200];
      int n = snprintf(resp, sizeof resp,
                       "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
                       "Connection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept);
      if (!tls_write_all((const uint8_t *)resp, n)) return WS_CLOSE_WRITE(n);
      g_s->ws_up = true;
      g_s->ws_up_ms = millis();
      g_s->ws_closing = false;
      g_s->takeover.on_session_start(millis());
      g_s->ws_rxlen = 0;  // the request body ends at the blank line; nothing after it yet
      Console().println("*** WS UPGRADED — LED Mapper protocol over heapless TLS ***");
      continue;  // keep draining: streamed frames may already be buffered behind the upgrade
    }

    // Parse and dispatch every complete frame currently buffered.
    for (;;) {
      ws_frame_header h;
      int pr = ws_parse_frame_header(g_s->ws_rx, g_s->ws_rxlen, &h);
      if (pr > 0) break;       // need more bytes
      if (pr < 0) return WS_CLOSE(lm_devlog::kCloseWsProtocol, pr);  // protocol violation
      size_t total = h.header_len + (size_t)h.payload_len;
      if (g_s->ws_rxlen < total) break;  // full payload not in yet
      uint8_t *payload = g_s->ws_rx + h.header_len;
      if (h.masked) ws_unmask(payload, h.payload_len, h.mask, 0);
      if (h.opcode == WS_OP_BINARY || h.opcode == WS_OP_CONT) {
        // Client activity for the takeover idle clock, except a keepalive (a time_sync_ping
        // heartbeat): a holder that only pings is idle and hands over (session_takeover.h).
        if (h.opcode == WS_OP_CONT || lm_takeover::counts_as_activity(payload, (size_t)h.payload_len))
          g_s->takeover.on_client_message(millis());
        g_push = g_s;  // the app's pushes go to the client that spoke last
        // Hand the message to the SHARED app dispatch (main.cpp): upload-chunk streaming +
        // lm_player_handle + persistence + device-side polling, identical to the vendor ws/wss
        // paths. Returns the reply length; reply bytes are in *reply (the app's tx buffer).
        const uint8_t *reply = nullptr;
        const uint32_t fd0 = (uint32_t)esp_timer_get_time();
        const uint32_t fprio = (uint32_t)uxTaskPriorityGet(nullptr);  // the slow-ws log's
        int tn = lm_ws_dispatch(payload, (size_t)h.payload_len, &reply);
        if (lm_ws_greeting && g_leased) tn = lm_ws_greeting(payload, (size_t)h.payload_len, reply, tn, g_offer_ip);
        const uint32_t fd1 = (uint32_t)esp_timer_get_time();
        // < 0: the app asks to drop the session (netstack_transport.h): an upload window it
        // could not take, the P4's reply undelivered over the link. The client resumes.
        if (tn < 0) return WS_CLOSE(lm_devlog::kCloseAppDrop, tn);
        // A reply that can't be delivered means the peer vanished mid-write: tear the
        // connection down (return false) so the poll loop re-listens and frees the slot,
        // rather than silently dropping the reply and holding a dead ESTABLISHED slot.
        // (The reply is the app's writable tx buffer, with headroom — see lm_ws_dispatch.)
        //
        // Except a best-effort live-control reply (a ControlAck, or a legacy set_uniforms'
        // playback_state no client awaits): when the send window can't take it right now,
        // DROP it, like an unsolicited PerfReport. Blocking in tls_write_all would leave
        // every frame behind it unread for up to seconds — exactly the input backlog a
        // knob stream builds (docs/design/live-control.md). A seq'd client whose ack is
        // dropped times out and sends its next update anyway.
        int outcome = tn > 0 && reply ? 1 : 0;
        if (tn > 0 && reply && lm_ws_reply_droppable() &&
            ns_tcp_tx_room() < (size_t)tn + kWsSendHeadroom + 96) {
          tn = 0;
          outcome = 2;
        }
        if (tn > 0 && reply &&
            !ws_send(WS_OP_BINARY, const_cast<uint8_t *>(reply), (size_t)tn, kWsSendHeadroom))
          return WS_CLOSE_WRITE(tn);
        {
          // [loop] slow ws: a frame's dispatch or reply write over 50 ms (ctrldrop loopstall).
          const uint32_t fd2 = (uint32_t)esp_timer_get_time();
          if (fd2 - fd0 >= 50000) ws_frame_slow_log(fd0, fd1, fd2, (uint32_t)h.payload_len, tn, fprio);
        }
        NS_TRACE(if (g_ns_reply_hook) g_ns_reply_hook(outcome));
        (void)outcome;
      } else if (h.opcode == WS_OP_PING) {
        if (!ws_send(WS_OP_PONG, payload, h.payload_len, h.header_len))
          return WS_CLOSE(lm_devlog::kClosePongWrite, g_tls_write_fail);
      } else if (h.opcode == WS_OP_CLOSE) {
        // The peer's close code (RFC 6455 §5.5.1: the first two payload bytes), if it sent one.
        const int code = h.payload_len >= 2 ? (payload[0] << 8 | payload[1]) : 0;
        return WS_CLOSE(lm_devlog::kClosePeerWsClose, code);
      }
      size_t rest = g_s->ws_rxlen - total;
      memmove(g_s->ws_rx, g_s->ws_rx + total, rest);
      g_s->ws_rxlen = rest;
    }
  }
  return true;
}

// Push an unsolicited server frame (a PerfReport) over the active TLS/WS, if a client is
// upgraded. Called from the app's perf-report cadence. Best-effort (drops if not connected).
bool netstack_ws_send_frame(Session *to, uint8_t *data, size_t len) {
  if (!to->tls_hs || !to->ws_up) return false;
  Session *was = g_s;
  sess_select(to);
  // Best-effort: unsolicited PerfReports must NEVER starve the request/reply path. If the
  // send window doesn't comfortably hold this frame (+ TLS record overhead), drop it — a
  // full window means RPC replies are already queued, and a blocking perf write there
  // wedges tls_write_all long enough for the client to time out and reset (observed as
  // mid-sweep socket drops in fx_bench). A dropped perf sample just means one fewer report.
  bool sent = ns_tcp_tx_room() >= len + 96;
  if (sent) ws_send(WS_OP_BINARY, data, len, kWsSendHeadroom);
  sess_select(was);
  return sent;
}
bool netstack_ws_is_open(const Session *s) { return s->tls_hs && s->ws_up; }

// Session ids for the outside (netstack_transport.h): 1..kSessions, the slot + 1.
Session *session_by_id(uint16_t id) { return id >= 1 && id <= kSessions ? &g_sess[id - 1] : nullptr; }

} // namespace

bool netstack_ws_send(uint8_t *data, size_t len) { return netstack_ws_send_frame(g_push, data, len); }
bool netstack_ws_send_to(uint16_t session, uint8_t *data, size_t len) {
  Session *s = session_by_id(session);
  return s && netstack_ws_send_frame(s, data, len);
}
uint16_t netstack_ws_session() { return (uint16_t)(sess_index(g_s) + 1); }
int netstack_sessions_open() {
  int n = 0;
  for (const Session &ss : g_sess) n += ss.ws_up ? 1 : 0;
  return n;
}

// The mesh gateway (mesh M5, mesh_gw.rs) for main.cpp's lm_ws_dispatch: -2 = not a mesh arm
// (the player core answers it), >= 0 = the reply in out,
// -3 = dispatch *inner too and answer with its reply (then lm_mesh_app_done).
extern "C" int32_t lm_mesh_app(uint32_t conn, const uint8_t *in, size_t len, uint8_t *out, size_t cap,
                               const uint8_t **inner, uint32_t *inner_len) {
  // The mesh off (no block): this player still answers its own arms (get_mesh state{on: false},
  // mesh_send result{error: NO_MESH}; ns_mesh_app_off), so the app's mesh section stays hidden.
  if (!g_mesh || !ns_mesh_app) {
    lm_mesh::push_listen();  // get_mesh says why it isn't listening (MeshState.listen)
    int32_t r = ns_mesh_app_off ? ns_mesh_app_off(in, (uint32_t)len, out, (uint32_t)cap) : -2;
    // -4: mesh_admin provision / leave (M7): the mesh comes on first, then handles it (a
    // join persists the state; leave erases it and turns the mesh off again).
    if (r != -4) return r;
    lm_mesh::BelowRender below;  // building the mesh (PR-40)
    // A new join is refused under the heap floor unless the app asked to join anyway
    // (MeshProvision.force, after saying what may happen): then it warns like MESH ON force.
    lm_mesh::g_on_force = ns_mesh_admin_force && ns_mesh_admin_force(in, (uint32_t)len);
    const bool up = lm_mesh::on();
    lm_mesh::g_on_force = false;
    if (!up) {
      // Say why (NO_MEMORY with the bytes it needed, or UNSUPPORTED), as a mesh_admin
      // result: falling through to the player core answered a bare error{unsupported}.
      return ns_mesh_admin_refuse ? ns_mesh_admin_refuse(in, (uint32_t)len, out, (uint32_t)cap,
                                                         lm_mesh::g_on_fail_err, lm_mesh::g_on_fail_value)
                                  : -2;
    }
  }
  // The gateway's own work (a share's or cue's staging and blob hash, every target's session
  // seal) runs below render like the rest of the mesh's (PR-40): at loopTask's priority, which
  // is render's on a settled link (#371), a few ms of it round-robined with a frame and made it
  // late (mesh_effect deck_b, #867: one 21 ms frame as the gateway sent the crossfade's op).
  // No deadline: the app's mesh_send waits on its reply, not on a handshake timer. A mesh_send's
  // inner (-3) is dispatched by the caller after this returns, at loopTask's own priority.
  lm_mesh::push_low();  // get_mesh says when it runs under the heap floor (listen state 7)
  lm_mesh::BelowRender below;
  const uint32_t sends = ns_mesh_get(g_mesh, 19);
  const int32_t r =
      ns_mesh_app(g_mesh, conn, in, (uint32_t)len, esp_timer_get_time(), out, (uint32_t)cap, inner, inner_len);
  if (ns_mesh_get(g_mesh, 19) != sends) lm_mesh::send_now();  // the members first
  return r;
}
// The kiosk's return to the show, relayed to the group a visitor played (D-720): the device
// ms (millis()) it applies at here, `now` without a mesh.
extern "C" int64_t lm_mesh_visitor_return(uint32_t group, uint32_t lead_ms) {
  const int64_t now_us = esp_timer_get_time();
  if (!g_mesh || !ns_mesh_visitor_return) return now_us / 1000;
  return ns_mesh_visitor_return(g_mesh, group, lead_ms, now_us);
}
// Whether this fixture is in a mesh right now (the kiosk advert's mesh bit).
extern "C" bool lm_mesh_on() { return g_mesh != nullptr; }
// Our leased address (the mesh's caps broadcast: the app reaches a member it never saved).
extern "C" bool lm_lan_ipv4(uint8_t out[4]) {
  if (!g_leased) return false;
  memcpy(out, g_offer_ip, 4);
  return true;
}
extern "C" void lm_mesh_app_done(uint32_t status) {
  if (!g_mesh) return;
  lm_mesh::BelowRender below;  // completes the op: pushes its result to the members (seals)
  ns_mesh_gw_local_done(g_mesh, status);
}
// The app's set_time_base on `conn` was handled (desk #79: only the gateway's session starts
// a show epoch).
extern "C" void lm_mesh_note_time_base(uint32_t conn) {
  if (!g_mesh) return;
  lm_mesh::BelowRender below;  // may originate a show epoch (a signed mesh send)
  ns_mesh_app_time_base(g_mesh, conn);
}
// The app connections now (main.cpp, every loop pass): one that went away or was replaced
// ends whatever gateway session it held.
extern "C" void lm_mesh_sessions(uint32_t ws, uint32_t ble) {
  if (g_mesh) ns_mesh_conns(g_mesh, ws, ble);
}
bool netstack_ws_open() { return netstack_ws_is_open(g_push); }
// Mode-tracking facts (main.cpp's lm_mode_observe snapshot): credentials committed (Improv
// or the wired console) and a DHCP lease held.
bool netstack_creds_ready() { return g_creds_ready; }
bool netstack_leased() { return g_leased; }

void netstack_restore_credentials(const char *ssid, const char *pass) {
  if (!lm_wifi::valid(ssid, pass)) {
    Console().printf("[wifi] no stored credentials — waiting for Improv / wired PROV\n");
    return;
  }
  strncpy(g_ssid, ssid, sizeof g_ssid - 1);
  g_ssid[sizeof g_ssid - 1] = 0;
  strncpy(g_pass, pass, sizeof g_pass - 1);
  g_pass[sizeof g_pass - 1] = 0;
  g_creds_ready = true;  // join exactly as a wired PROV would (the loop latches the scan)
  g_restore_pending = true;
  g_using_stored = true;
  g_persist.on_restored();
  g_last_good.remember(g_ssid, g_pass);  // stored = leased once: a fallback target
  Console().printf("[wifi] restored stored credentials (ssid=%s) -> joining\n", g_ssid);
}
// External linkage (g_rekey_serviced lives in the anonymous namespace above but is visible
// in this TU): count of AP group-key rekeys serviced, surfaced in the status line.
uint32_t netstack_rekey_count() { return g_rekey_serviced; }

// Longest gap between two netstack_loop() passes (us) since the last status line: while
// loopTask is away (render holding the CPU, a long TLS write spin, a flash write) nothing
// drains the 16-slot RX ring or the TCP window.
static uint32_t g_loop_gap_max_us = 0;
static uint32_t g_loop_last_us = 0;

int netstack_net_stats(char *buf, size_t cap) {
  uint32_t r[2] = {0, 0}, t[10] = {0, 0, 0, 0, 0, 0, 0, 0, 0, 0};
  ns_mac_rx_stats(r);
  ns_tcp_stats(t);
  uint32_t gap = g_loop_gap_max_us;
  g_loop_gap_max_us = 0;
  uint32_t txr_max = g_txr_max_us;
  g_txr_max_us = 0;
  uint32_t hk[5] = {0, 0, 0, 0, 0};
  ns_mac_rx_head_kept(hk);
  uint32_t side[2] = {0, 0};
  const uint32_t shed = ns_mac_rx_shed_count(side);
  uint32_t unstick[6] = {0, 0, 0, 0, 0, 0};
  ns_mac_tx_unsticks(unstick);
  return snprintf(buf, cap,
                  "segs=%u ooo=%u dup=%u trunc=%u zwnd=%u rto=%u frx=%u csum=%u ring_hwm=%u ring_full=%u "
                  "loop_gap_max=%uus txr=%u/%u/%u/%u/%u txr_max=%uus txr_late=%u rate=%uk/%u%% shed=%u side=%u/%u head=%u/%u/%u/%u/%u hdr_hold=%u ack=%u/%u txq_unstick=%u/%u txq_rec_us=%u/%u txq_wait_us=%u/%u stall_us=%u/%u",
                  (unsigned)t[0], (unsigned)t[1], (unsigned)t[2], (unsigned)t[3], (unsigned)t[4],
                  (unsigned)t[5], (unsigned)t[6], (unsigned)t[7], (unsigned)r[0], (unsigned)r[1], (unsigned)gap,
                  (unsigned)g_txr_frames, (unsigned)g_txr_first, (unsigned)g_txr_retried,
                  (unsigned)g_txr_failed, (unsigned)g_txr_nocompl, (unsigned)txr_max, (unsigned)g_txr_late,
                  (unsigned)(g_tx_rate_fixed ? 0 : lm_rate::kRates[g_rc.last_best()].kbps),
                  (unsigned)(g_rc.prob(g_rc.last_best()) / 100), (unsigned)shed, (unsigned)side[0], (unsigned)side[1], (unsigned)hk[0], (unsigned)hk[1],
                  (unsigned)hk[2], (unsigned)hk[3], (unsigned)hk[4], (unsigned)g_bio_hdr_hold, (unsigned)t[8], (unsigned)t[9],
                  (unsigned)unstick[0], (unsigned)unstick[1], (unsigned)unstick[2], (unsigned)unstick[3],
                  (unsigned)unstick[4], (unsigned)unstick[5], (unsigned)g_stall_us[0], (unsigned)g_stall_us[1]);
}

// Bring up the heapless WiFi transport. Call from the app's setup() AFTER the shared player
// init + improv_ble_begin (BLE must init before we hijack the MAC so our radio setup wins).
// Weak default for the app's console hook (netstack_transport.h): the loader has none.
__attribute__((weak)) void netstack_console_hook(const char *, size_t) {}

// A console line queued by netstack_console_inject (a P4 lamp's front end: the P4 forwards
// MESH / WIFI lines over the link), read ahead of the serial bytes by the console below.
static char g_inject[130];
static uint8_t g_inject_len = 0, g_inject_at = 0;

bool netstack_console_inject(const char *line, size_t len) {
  if (g_inject_at < g_inject_len || len == 0 || len > sizeof g_inject - 1) return false;
  memcpy(g_inject, line, len);
  g_inject[len] = '\n';
  g_inject_len = (uint8_t)(len + 1);
  g_inject_at = 0;
  return true;
}

static bool console_available() { return g_inject_at < g_inject_len || Serial.available() > 0; }

// Bytes and lines the app has read off its USB-serial console (not injected ones), for the
// status line: a wired PROV the host wrote but the app never read shows as no change here
// (train 1226-452: the rig wrote it, the lamp never acted on it). 8 bytes of RAM.
static uint32_t g_console_rx_bytes, g_console_rx_lines;

static int console_read() {
  if (g_inject_at < g_inject_len) return (uint8_t)g_inject[g_inject_at++];
  const int c = Serial.read();
  if (c >= 0) {
    ++g_console_rx_bytes;
    if (c == '\n') ++g_console_rx_lines;
  }
  return c;
}

void netstack_console_rx(uint32_t *bytes, uint32_t *lines) {
  *bytes = g_console_rx_bytes;
  *lines = g_console_rx_lines;
}

// Leave the AP now (disassoc + deauth, each until ACKed): before a planned restart, going
// offline, or a new network. `why` is for the log.
static void leave_ap(const char *why) {
  if (!g_ap_latched || !g_radio_up) return;
  const int acked = send_goodbye();
  Console().printf("[wifi] goodbye to the AP %s (disassoc+deauth, %d/2 ACKed)\n", why, acked);
}

void netstack_prepare_restart() {
  // Before a PLANNED restart (the OTA app <-> loader handoff, booting an installed app, a
  // resize or console restart) say goodbye while still associated, so the AP has dropped
  // us when the same MAC comes back and the next boot's auth is answered at once
  // (join_guard.h has the >30 s outage this prevents). And carry the sequence counter
  // into the next boot past these frames.
  leave_ap("before restart");
  if (g_radio_up && !g_seq_cold) s_seq_carry = lm_join::carry_pack((uint16_t)ns_mac_tx_seq());
  delay(30);  // let the log line drain before the reset
}

// A member about to restart for an update (ota_app.cpp, the handoff to the loader) tells its
// gateway it is leaving, so the app's control through that gateway stops waiting for this
// fixture's answers at once (ctrldrop C11). The note goes out with the next mesh tick, well
// inside the 400 ms the handoff leaves before the restart.
void netstack_mesh_leaving() {
  if (g_mesh && ns_mesh_leaving) ns_mesh_leaving(g_mesh);
}

static void radio_bringup(bool at_boot);

namespace {  // (declared with g_camp_ch)
// Mesh-only member (§18): camp the radio on mesh channel `ch` (0: stop camping). Entering
// says goodbye to the AP and drops the link (credentials kept, as offline mode does); a
// channel change retunes at once. Leaving lets the join run again under the Wi-Fi policy.
void wifi_camp(uint8_t ch) {
  if (ch > 14) return;
  if (ch && !g_camp_ch) {
    const bool was_linked = g_ap_latched || g_leased;
    if (was_linked) netstack_prepare_restart();
    g_link_reset_pending = true;
    bgscan_cancel();
    Console().printf("[wifi] mesh-only: camping on ch %u%s (no AP; credentials kept)\n", ch,
                     was_linked ? ", left the AP" : "");
  } else if (!ch && g_camp_ch) {
    g_scan_sched.kick((uint32_t)millis());
    Console().printf("[wifi] mesh-only off: joining under the Wi-Fi policy\n");
  }
  if (ch && ch != g_chan) {
    g_chan = ch;
    esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
  }
  g_camp_ch = ch;
}
}  // namespace

void netstack_setup() {
  // The device log's close store: what the last reset left (devlog_keep.h), this boot counted.
  if (const lm_devlog::CloseStore *c = closes())
    Console().printf("[devlog] closes: %u recorded, boot %u\n", (unsigned)c->count, (unsigned)c->boot_count);
  // NON-BLOCKING serial: on the C6 USB-Serial-JTAG, Serial.write BLOCKS when the TX FIFO
  // fills with no host draining the port, which would wedge loopTask mid-association during
  // the HITL provisioning phase (the harness monitors serial only during flash). 0ms TX
  // timeout drops instead of blocks so the stack runs headless. This file's own logs go
  // through Console() (the Log() ring once the drain task runs), not straight to Serial:
  // a direct write at this 0 ms timeout is dropped whole, or spliced mid-line, whenever
  // the HWCDC ring is full or the drain task holds the tx lock. That lost the Improv
  // not-found report line that improv_fresh_join's serial check keys on (train 1219-65,
  // c6-fa0324: the app got the error, the console never showed the line), as it lost the
  // MAC identity line before #380 and the offline-mode line before #954.
  Serial.setTxTimeoutMs(0);
  uint8_t aesct[16];
  uint32_t aes = ns_aes_selftest(aesct);
  Console().printf("[netstack] AES self-test: enc=%d dec=%d ct=%02x%02x%02x%02x (want 69c4e0d8)\n",
                aes & 1, (aes >> 1) & 1, aesct[0], aesct[1], aesct[2], aesct[3]);
  if (g_policy.mode == lm_wifi_scan::kModeOffline) {
    // Offline mode (a forward-deployed unit with no AP): the Wi-Fi radio is never started
    // — no scans, no RF, no TLS server heap. BLE + the console stay up; switching the mode
    // back (or provisioning) brings the radio up in place (radio_bringup from the loop).
    // Through the Console() ring, not a direct Serial.printf (like the MAC identity line
    // below): the wifi_cadence policy gate keys on this line, and a direct write at the
    // 0 ms TX timeout set above is dropped whole while the boot log burst is draining.
    Console().printf("[wifi] offline mode: radio off (BLE + console stay up for reconfiguration)\n");
    return;
  }
  radio_bringup(true);
}

// Start the Wi-Fi radio and hijack the MAC (boot, or later when leaving offline mode).
// `at_boot`: also run the RX sanity check (a 1.2 s diagnostic that would only stall the
// loop task when the radio comes up at runtime).
static void radio_bringup(bool at_boot) {
  if (g_radio_up) return;
#if defined(LM_CHIP_ESP32C3)
  // No Wi-Fi on the ESP32-C3 yet: everything after the vendor driver's start drives the C6's
  // Wi-Fi MAC registers (firmware/netstack lmac.rs / regs.rs, 0x600A_xxxx), which sit at
  // another address on the C3. So don't start the vendor driver either: with Bluetooth up its
  // init fails, and then crashes in its own clean-up. BLE, Improv and the render loop run.
  Console().printf("[netstack] esp32c3: Wi-Fi not ported, radio off\n");
  return;
#endif
  // The BT controller is already up (the app's improv_ble_begin ran first); hijack the MAC
  // last so our heapless RX/g_bssid/force-awake setup wins the shared radio config.
  //
  // We OWN the RX ring (ns_mac_rx_install), so the vendor WiFi driver's default static/dynamic
  // RX buffers are pure waste — and they're DMA-capable, the scarce pool the RMT LED driver +
  // our ring also draw from. Under the full player runtime those allocs FAIL (beacons=0), so
  // init esp_wifi with a minimal RX/TX buffer config instead of Arduino's WiFi.mode defaults.
  //
  // No esp_netif_init(): the heapless netstack owns TCP/IP, so lwIP's tcpip task (tiT,
  // ~5.6 KB of stack + state) would only ever idle. The default event loop IS created —
  // the vendor scan below reports through it — but deleted again once the scan is done
  // (~5.8 KB: the sys_evt task + loop); nothing after the MAC hijack consumes events.
  esp_event_loop_create_default();
  wifi_init_config_t wcfg = WIFI_INIT_CONFIG_DEFAULT();
  // Credentials live in our own store and the driver runs from RAM config only
  // (esp_wifi_set_storage below), so its NVS mirror (~4.4 KB cache) is never read.
  wcfg.nvs_enable = 0;
  wcfg.static_rx_buf_num = 2;    // default 10 — we own the RX ring, minimize the vendor's DMA
  wcfg.dynamic_rx_buf_num = 6;   // default 32
  wcfg.static_tx_buf_num = 2;
  wcfg.ampdu_rx_enable = 0;      // no block-ack reorder buffers (big DMA saving)
  wcfg.ampdu_tx_enable = 0;
  wcfg.rx_ba_win = 0;
  wcfg.cache_tx_buf_num = 0;
  esp_err_t werr = esp_wifi_init(&wcfg);
  esp_wifi_set_storage(WIFI_STORAGE_RAM);
  esp_wifi_set_mode(WIFI_MODE_STA);
  esp_err_t serr = esp_wifi_start();
#if defined(CONFIG_IDF_TARGET_ESP32C6)
  cw::g_mac_ok = true;
#endif
  Console().printf("[netstack] esp_wifi_init(min-bufs)=%d start=%d free=%u dma=%u\n", (int)werr,
                (int)serr, (unsigned)esp_get_free_heap_size(),
                (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA));
  // Station MAC: the chip's factory STA MAC (efuse), stable across reboots/updates so
  // the AP's DHCP keeps our lease (sta_mac.h has why the old per-boot random MAC is now
  // only an opt-in: -DLM_NETSTACK_RANDOM_MAC).
  uint8_t factory_mac[6] = {0};
  esp_read_mac(factory_mac, ESP_MAC_WIFI_STA);
  uint8_t rnd[4]; esp_fill_random(rnd, 4);
  bool factory = lm_sta_mac::choose(factory_mac, lm_sta_mac::random_mac_is_build_default(), rnd,
                                    OUR_MAC);
  memcpy(g_factory_mac, factory_mac, 6);
  g_deaf_factory = s_deaf_next_boot == kDeafMagic;
  g_m4_loss = s_deaf_next_boot == kM4LossMagic;
  s_deaf_next_boot = 0;
  if (g_deaf_factory) Console().printf("[join] WIFI DEAF: ignoring auth answers to the factory MAC this boot\n");
  // Sequence numbers (join_guard.h): past the previous boot's after a soft reset, so an AP
  // still holding that boot's station takes our goodbye and auth as new frames; random
  // after a power cut (the radio FFI used to start every boot at 0).
  {
    uint16_t carry = 0;
    const bool carried = lm_join::carry_unpack(s_seq_carry, &carry);
    const uint16_t start = lm_join::boot_seq(carried, carry, (uint16_t)(rnd[3] | (rnd[0] << 8)));
    ns_mac_set_tx_seq(start);
    Console().printf("[join] tx seq starts at %u (%s)\n", (unsigned)start,
                     carried ? "carried from the previous boot" : "random");
  }
  // Through the Log() ring, not a direct Serial.printf: this is the board's identity line
  // (the stable_identity HITL gate keys on it), and a direct write at the 0 ms TX timeout
  // set above is dropped whole whenever the boot log burst is still draining (tx lock
  // held / HWCDC ring full) — every first boot after an erase on #353's main — or lands
  // spliced inside a half-drained log line. The ring keeps it ordered and delivered.
  Console().printf("MAC %02x:%02x:%02x:%02x:%02x:%02x (%s)\n", OUR_MAC[0], OUR_MAC[1],
                   OUR_MAC[2], OUR_MAC[3], OUR_MAC[4], OUR_MAC[5],
                   factory ? "factory" : "random per boot");
  g_our_mac_ptr = OUR_MAC;
  // Cache every AP in range NOW, while the vendor WiFi RX still works — after the MAC
  // hijack below we own the ring and the vendor scan can't run. scan_latch_ap() (in the
  // loop, once the provisioner gives us the SSID) then picks our AP's real BSSID+channel,
  // so the netstack joins ANY rig's AP, not just the baked rig-3 one.
  wifi_scan_cache();
  esp_err_t lerr = esp_event_loop_delete_default();
  Console().printf("[netstack] vendor scan done; event loop released=%d free=%u\n", (int)lerr,
                (unsigned)esp_get_free_heap_size());
  // Continuous STA RX with NO promiscuous, so the hardware crypto engine stays inline:
  // stop->start the MAC, configure the STA vif, and force it awake (pm_go_to_wake) so
  // RX is continuous instead of the disconnected duty-cycle. Runs in the WiFi task via
  // the ioctl marshal (heap request, cmd@0/handler@4; the ioctl frees it).
  esp_wifi_set_ps(WIFI_PS_NONE);
  esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
  delay(150);
  wreg(WIFI_MAC_INTR_MAP, 0); // detach vendor ISR
  ns_mac_rx_install();
  uint32_t *req = static_cast<uint32_t *>(malloc(24));
  memset(req, 0, 24);
  reinterpret_cast<uint8_t *>(req)[0] = 23;
  req[1] = reinterpret_cast<uint32_t>(&sta_rx_start_handler);
  ieee80211_ioctl(req);
  wreg(WIFI_MAC_INTR_MAP, 0); // re-detach ISR
  mac_own_bssid();            // own-MAC + g_bssid: hardware auto-ACK
  ns_mac_rx_install();        // re-own the RX ring
  esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
  // Promiscuous / all-frames RX. REQUIRED for protected UNICAST on some APs: with the HW
  // crypto engine off (HW_DECRYPT=false, the SW-CCMP round-trip path), the "real STA accept
  // policy" filter drops individually-addressed protected frames while passing group ones —
  // invisible on the Pi 5 rigs but FATAL on a Pi 3's onboard AP (brcmfmac), where the DUT
  // associated + leased (broadcast DHCP) yet never saw a single unicast frame, so it never
  // answered a TCP SYN (tcpdump: SYN storm, zero SYN-ACK). All-frames RX delivers the
  // unicast RAW to our ring; the software address filter below (A1==our MAC / group, from
  // our BSSID) still scopes it, and the SW CCMP path decrypts it (with the ccmp_nonce TID
  // fix so QoS Data validates). auto-ACK stays keyed on the own-MAC register set above, so
  // association survives. The `sink` no-op keeps the vendor from double-delivering. Verified
  // on both a Pi 3 AP (recovers the SYN) and a Pi 5 AP (no regression).
  esp_wifi_set_promiscuous_rx_cb(&sink);
  esp_wifi_set_promiscuous(true);
  // The vendor driver is a shell from here on (its event loop is gone), so every
  // esp_wifi_set_channel (the background sweeps) logs "failed to post WiFi event" at
  // ERROR — 13 lines a sweep through the console, from the WiFi task (priority 23,
  // above render). Silence the vendor tag; our own [wifi]/[scan] lines say what happens.
  esp_log_level_set("wifi", ESP_LOG_NONE);
  g_radio_up = true;
  if (!at_boot) {
    tls_init();
    Console().printf("[wifi] radio up (left offline mode)\n");
    return;
  }

  // Sanity: continuous all-frames RX into our ring (promiscuous on; see above).
  uint8_t rx[400];
  uint32_t beacons = 0;
  for (int i = 0; i < 400; i++) {
    uint32_t n = ns_mac_recv(rx, sizeof(rx));
    if (n && rx[0] == 0x80) beacons++;
    delay(3);
  }
  Console().printf("[netstack] RX sanity (STA vif, promiscuous all-frames, SW CCMP): beacons=%u\n",
                beacons);
  tls_init();
}

enum St { AUTH, ASSOC, FOURWAY, DONE };

// Vendor PM lever (libpp): the counterpart of pm_go_to_wake — releases the hardware force-awake
// so the MAC duty-cycles and the coex silicon can hand radio slots to BLE.
extern "C" void pm_go_to_sleep();

// Activity-driven WiFi/BT coexistence for the single-core C6, which shares one 2.4 GHz radio.
// The netstack force-awakes the MAC (pm_go_to_wake in sta_rx_start_handler) for continuous RX,
// because our stack does NOT implement connected-mode power-save (no TIM/PS-poll) and would miss
// buffered downlink if the MAC slept. But that force-awake pins the shared radio to WiFi and
// starves the BLE controller's connection events.
//
// The failure this fixes (root-caused on rig-2 via a BLE link-state trace): during the ~3-5s WiFi
// join (assoc + 4-way + DHCP) the force-awake MAC starves BLE so completely that the central's
// supervision timer expires and it DROPS the link ~2s in — BEFORE the DHCP lease, so the Improv
// redirect (gated on a connected central) is never even sent, and provisioning times out.
//
// The C6's native coex (enabled by the vendor BT controller) protects BLE by TIME-SLICING the WiFi
// MAC off the radio; our force-awake (for continuous RX, since we do no connected-mode power-save)
// suppresses that, so the ESP-IDF coex knobs are no-ops and BLE would be starved. So while a BLE
// central is connected we duty-cycle the radio ourselves via the vendor PM force-awake toggle
// (pm_go_to_sleep/pm_go_to_wake — the only lever that reaches the coex silicon).
//
// The amount handed to BLE is PHASE-AWARE. The provisioning join has two very different phases:
//   1. PMK derivation (PBKDF2 c=4096, ~1.8s) — this is PURE CPU; association is gated until it
//      finishes (see the ns_pmk_ready() gate on the auth send), so WiFi needs almost no radio.
//      Hand BLE the lion's share so the link is rock-solid going into the join.
//   2. Association + DHCP + session — WiFi is actively on-air; give BLE a ~20% keep-alive slice,
//      enough to service its connection events (reset the supervision timer) without stalling the
//      join. (This ~20% was reliable ONCE the 1.8s PBKDF2 freeze that used to sabotage it — a
//      synchronous derive on the loop — was moved off the hot path via ns_pmk_step.)
// With NO central connected the MAC stays fully force-awake, so a streaming session is unaffected.
//
// This runs on a high-frequency esp_timer (COEX_TICK_US, in the high-priority esp_timer TASK — task
// context, so calling the vendor PM lever is safe, unlike a raw ISR) rather than being polled once
// per netstack_loop. The loop's ~22ms period was too coarse to time the BLE yield; a 4ms tick lets
// us place a SHORT slice precisely. Decoupled from the loop, it keeps ticking through the RX drain
// and the PMK chunks.
//
// The WiFi-active join needs the slice ALIGNED to the BLE connection event: a fixed-phase duty-cycle
// (measured 0/3) misses, because the event interval (50ms) and any fixed tick period aren't harmonic
// so the event drifts through the gaps. So predict the event anchors from the negotiated interval
// (improv_ble_conn_interval) and the last inbound-ACL timestamp (improv_ble_last_acl_ms — every ACL
// rides a connection event, a hard phase anchor) and yield BLE in a window STRADDLING each predicted
// anchor, wide enough (+-7ms) to absorb the controller's delivery offset and clock drift so the
// event is always covered. During PMK derivation WiFi is idle, so just hand BLE ~80% (no alignment
// needed). Falls back to a fine fixed duty-cycle only until a phase lock exists.
//
// And when WiFi has NOTHING on the air — the join is in AUTH with no AP to authenticate to
// (the SSID wasn't in the last sweep: an absent network, a 5 GHz-only hotspot) and no sweep
// is running — BLE gets the whole radio (MAC released), not just the event windows: Wi-Fi
// has nothing to send or hear, so there is nothing to trade. Measured on rig-2 with the
// central idle (the Improv absent wait), 1-byte probe notifications timed by their LL acks:
// the windows stay phase-locked (acks +0.3-1 ms from the predicted anchor), yet connection
// events still went unserviced in 0.5-6 s stretches (~5-14% of seconds, p90 ack wait ~450 ms);
// with the radio handed over between sweeps, p90 55 ms and 1-2% of seconds. It is not the
// whole story: the stretches start around a sweep's channel switches and can outlast the
// 6 s supervision timeout even with BLE owning the radio (hence the longer timeout and the
// spread-out sweeps of the Improv absent wait, netstack_loop).
// The loop recomputes the flag every pass (g_coex_wifi_idle, below), so a sweep or an
// auth reclaims the radio at the next tick.
volatile bool g_coex_wifi_idle = false;
// RX-ring shedding (ns_mac_rx_shed) is safe and useful: associated + leased, online, and no
// sweep running (a sweep wants every beacon on the channel). Recomputed every loop pass.
volatile bool g_rx_shed_ok = false;
static const uint32_t kImprovNotifyHoldMs = 1500;  // cap on BLE's radio priority per report
// Cap on BLE's radio priority per player reply/push (a kiosk visitor, the app's offline link).
// A small reply is LL-acked one or two connection events after it goes out; the cap bounds what
// a burst (a sharded BLE upload) can take from Wi-Fi.
static const uint32_t kPlayerNotifyHoldMs = 1000;
// How often coex_timer_cb gives BLE one whole connection interval (see there).
constexpr int64_t kBleSweepEveryUs = 1000000;
static const uint32_t COEX_TICK_US = 4000;  // 4ms
static void coex_timer_cb(void *) {
  static int mode = 0;  // 0 = MAC force-awake (WiFi), 1 = MAC asleep (BLE owns the slice)
  // Keep the RX ring from filling while loopTask is busy. The MAC is in all-frames mode, so
  // the 16 slots also collect every beacon and every other station's frames on the channel;
  // a TLS handshake holds loopTask ~270 ms, long enough to fill them (ring_full rose ~1.5
  // per handshake on SilviasLamp), and our own TCP segments then found no slot. Every 4 ms
  // this frees the junk at the head of the ring, in arrival order (mac::is_junk), and while
  // loopTask is stalled moves the kept frames pinning the head into a side queue served first.
  if (g_rx_shed_ok) {
    const bool stalled = (uint32_t)esp_timer_get_time() - g_rx_service_us > kRxStallUs;
    // A member keeps AP beacons (mesh time's reference); a listener (discovery only) doesn't.
    ns_mac_rx_shed(OUR_MAC, g_bssid, g_mesh != nullptr && !lm_mesh::g_listen_only, stalled);
  }
  // Offline at runtime: the MAC was released to sleep (netstack_set_wifi_policy) — keep
  // it there (no force-awake), BLE has the radio.
  if (g_silent) {
    mode = 1;
    return;
  }
  // Normal coex: yield the radio to BLE only around a LIVE connection's events. The
  // vestigial post-provision link that used to steal airtime here is now torn down
  // gracefully the moment a wss client appears (see netstack_loop), so there's no dead
  // link to yield to — and a fresh central that reconnects still gets its slice.
  if (!improv_ble_central_connected()) {
    if (mode != 0) { pm_go_to_wake(); mode = 0; }
    return;
  }
  uint32_t now = millis();
  int want;
  if (g_coex_wifi_idle) {
    want = 1;  // nothing on the WiFi side: the radio is BLE's
  } else if (improv_ble_notify_hold(now, kImprovNotifyHoldMs)) {
    // An Improv state/error/result notification is waiting for its LL ack: BLE gets the
    // radio until the central has it (capped). Under the event windows alone, a report
    // queued mid-join (the wrong-password report during 4-way retries, the redirect right
    // after the lease) sat 0.5-3 s waiting for a serviced connection event (desk #75).
    want = 1;
  } else if (player_ble_notify_hold(now, kPlayerNotifyHoldMs)) {
    // The same for a player-service reply or push. A central waiting for a reply sends no
    // data, so nothing re-anchors the event windows meanwhile; on the windows alone a kiosk
    // visitor's replies (and the time-sync pongs) arrived later and later until the link hit
    // its supervision timeout (disc 0x08) with every request answered in under 44 ms.
    want = 1;
  } else if (g_creds_ready && !ns_pmk_ready()) {
    want = ((now % 20) < 16) ? 1 : 0;  // PMK derive (WiFi idle): ~80% to BLE, no alignment needed
  } else {
    uint32_t iv_u = improv_ble_conn_interval();  // 1.25ms units
    int64_t anchor_us = improv_ble_last_acl_us();
    // Once a second, BLE gets one whole connection interval (plus margin) whatever the
    // predicted phase. The windows below are anchored on the last INBOUND data packet;
    // an idle central sends only empty packets, which never reach the host, so nothing
    // re-anchors them and an error in the prediction is never corrected. One heard event
    // a second keeps the link inside its supervision timeout (5-6 s on Android) instead
    // of dropping an idle kiosk visitor (disc 0x08), for ~5% of the Wi-Fi airtime.
    static int64_t sweep_at = 0, sweep_until = 0;
    const int64_t now_us = esp_timer_get_time();
    if (now_us - sweep_at >= kBleSweepEveryUs) {
      sweep_at = now_us;
      sweep_until = now_us + (iv_u ? (int64_t)iv_u * 1250 : 50000) + 4000;
    }
    if (now_us < sweep_until) {
      want = 1;
    } else if (iv_u >= 12 && anchor_us) {
      // In microseconds with the EXACT interval: rounding it to whole ms (39 units = 48.75 ms
      // -> 48 ms) moved the predicted anchors 0.75 ms per event, out of the +-7 ms window
      // ~10 events (half a second) after the last inbound packet — exactly while a central
      // waits for a reply and sends nothing to re-anchor them.
      const int64_t iv = (int64_t)iv_u * 1250;
      const int64_t phase = (now_us - anchor_us) % iv;  // 0 == a predicted anchor
      want = (phase <= 7000 || (iv - phase) <= 7000) ? 1 : 0;  // +-7ms window straddling it
    } else {
      want = ((now % 16) < 4) ? 1 : 0;           // no phase lock yet: fine fixed duty-cycle
    }
  }
  if (want == mode) return;
  if (want == 1) {
    pm_go_to_sleep();  // release the force-awake so BLE gets its slice
    g_coex_yields++;
  } else {
    pm_go_to_wake();   // reclaim the radio for WiFi RX
  }
  mode = want;
}

#if defined(LM_MESH_SPIKE)
namespace {  // with mesh_spike_rx's forward declaration (pump_link_once, above)
#include "mesh_spike_impl.h"
}  // namespace
#endif

// Service the transport once per app loop(): RX drain + on_ip + DHCP + BLE-Improv join +
// TLS handshake + WS pump (dispatched via lm_ws_dispatch). Non-blocking; returns quickly.
// A provision for a DIFFERENT network (wired PROV / BLE Improv kJoin): the lease, TCP and
// TLS/WS state belonged to the old network. Without this a board that had leased once kept
// g_leased set, so on the new network it never ran DHCP (and BLE answered the redirect with
// the OLD IP) — e.g. re-provisioning a board away from a network that has gone, or from
// mistyped credentials back to the right ones. Mirrors the deauth re-join reset.
static void drop_link_for_new_network() {
  g_leased = false;
  g_rx_shed_ok = false;  // no shedding until the next lease (coex_timer_cb)
  g_have_offer = false;
  g_tcp_started = false;
  if (TLS_SERVER) sessions_clear_all(lm_devlog::kCloseLinkLost, 0);
  else g_s->bio_tx = g_s->bio_rx = 0;
}

// New credentials (wired PROV / BLE Improv) are the user's intent to join: an offline
// board brings its radio up and goes back to auto (the app persists the change); a
// manual board opens a join window. Credentials themselves are never dropped by a mode.
static void on_provisioned() {
  // New credentials end mesh-only (§18): the user wants this lamp on that network.
  if (g_camp_ch) {
    if (g_mesh) ns_mesh_set(g_mesh, 30, 0);
    g_camp_ch = 0;
    Console().printf("[wifi] provisioned while mesh-only -> joining the network\n");
  }
  if (g_policy.mode == lm_wifi_scan::kModeOffline) {
    g_policy.mode = lm_wifi_scan::kModeAuto;
    g_policy_changed = true;
    Console().printf("[wifi] provisioned while offline -> mode auto\n");
  }
  if (g_silent) {
    g_silent = false;
    pm_go_to_wake();
  }
  if (!g_radio_up) radio_bringup(false);
  if (g_policy.mode == lm_wifi_scan::kModeManual)
    g_window_until = (uint32_t)millis() + lm_wifi_scan::kJoinWindowMs;
}

void netstack_set_wifi_policy(const NetstackWifiPolicy *p) {
  if (!p) return;
  lm_wifi_scan::Policy np;
  np.mode = p->mode <= lm_wifi_scan::kModeOffline ? p->mode : lm_wifi_scan::kModeAuto;
  np.cap_s = p->scan_cap_s;
  np.interval_s = p->interval_s;
  np.decay_h = p->decay_after_h;
  np.sparse_s = p->sparse_interval_s;
  bool to_offline = np.mode == lm_wifi_scan::kModeOffline && g_policy.mode != np.mode;
  bool from_offline = g_policy.mode == lm_wifi_scan::kModeOffline && np.mode != g_policy.mode;
  g_policy = np;
  g_scan_sched.due(false, 0);  // the next need re-arms under the new rules
  if (to_offline && g_radio_up) {
    // Go silent now: say goodbye to the AP, drop the link, stop sweeping, release the
    // MAC to sleep. The radio is fully off from the next boot (offline is persisted);
    // the board never reboots for it.
    leave_ap("(offline mode)");
    g_link_reset_pending = true;
    bgscan_cancel();
    g_silent = true;
    pm_go_to_sleep();
    // Console() ring (the policy gate keys on this line too; see netstack_setup).
    Console().printf("[wifi] offline mode: Wi-Fi silent now (no scans, no TX), radio off from the "
                     "next boot; credentials kept\n");
  } else if (from_offline && g_radio_up && g_silent) {
    g_silent = false;
    pm_go_to_wake();
    Console().printf("[wifi] leaving offline mode: rejoining\n");
  } else if (from_offline && !g_radio_up) {
    // Booted offline (radio never started): bring it up in place now.
    Console().printf("[wifi] leaving offline mode: starting the radio\n");
    radio_bringup(false);
  }
  if (g_policy.mode != lm_wifi_scan::kModeManual) g_window_until = 0;
}

void netstack_wifi_rejoin() {
  if (g_policy.mode == lm_wifi_scan::kModeOffline) {
    Console().printf("[wifi] rejoin ignored: offline mode (switch the mode first)\n");
    return;
  }
  if (g_policy.mode == lm_wifi_scan::kModeManual)
    g_window_until = (uint32_t)millis() + lm_wifi_scan::kJoinWindowMs;
  if (!g_radio_up) radio_bringup(false);
  g_scan_sched.kick((uint32_t)millis());
  if (!g_scan_matched) g_force_sweep = true;
  Console().printf("[wifi] rejoin requested%s\n",
                g_policy.mode == lm_wifi_scan::kModeManual ? " (manual: 2 min join window)" : "");
}

bool netstack_take_policy_change(NetstackWifiPolicy *out) {
  if (!g_policy_changed || !out) return false;
  g_policy_changed = false;
  out->mode = g_policy.mode;
  out->scan_cap_s = g_policy.cap_s;
  out->interval_s = g_policy.interval_s;
  out->decay_after_h = g_policy.decay_h;
  out->sparse_interval_s = g_policy.sparse_s;
  return true;
}

// A network is "expected" only when the policy lets the board join on its own AND the
// network was actually seen this boot. An AP that is simply absent (a unit moved to the
// field right after an update) is no evidence against a fresh image, so the OTA health
// check must not hold the missing lease against it; an AP that IS there but can't be
// joined is, and still rolls a broken image back.
bool netstack_wifi_wants_network() { return autonomous((uint32_t)millis()) && g_seen_this_boot; }

bool netstack_service_due() {
  // BLE first (offline mode too): the HCI ring holds only a few packets, and an upload's
  // writes without response arrive every connection event (credit flow control bounds them
  // to what the ring holds, so a drain every kMidFramePollMs keeps the stream moving).
  if (improv_ble_rx_pending()) return true;
  if (!g_radio_up) return false;
  bool rx = ns_mac_rx_pending() != 0;
  // An empty poll here is an empty-ring observation like netstack_loop's own (the trace
  // attributes a frame's ring wait from the last empty poll before its reap).
  NS_TRACE(if (!rx) g_ns_rx_stamps.empty_poll_us = ns_now_us());
  // Data still in the send window: only netstack_loop streams it out and runs its RTO
  // (a lost ControlAck is resent from ns_tcp_tick), so it must not wait for the frame end.
  return rx || (g_tcp_started && ns_tcp_tx_pending_any() != 0);
}

// How long a new wss session runs below render before it may raise the loop (D-460).
static constexpr uint32_t kDataPlaneSettleMs = 1000;
bool netstack_data_plane_active() {
  if (!(g_radio_up && !g_silent && g_leased && !g_hop.active() && ns_pmk_ready())) return false;
  // A live wss session, once it has settled: a client's opening exchange (the upgrade,
  // hello / welcome, the app's first reads) also stays below render (D-460). At render's
  // priority it time-sliced with the frames that ended each handshake's reserve, and the
  // frame compute (cycle counts) took the loop's slices in: 26-33 ms gaps at every connect.
  const uint32_t now = millis();
  for (const Session &ss : g_sess)
    if (ss.tls_hs && ss.ws_up && now - ss.ws_up_ms >= kDataPlaneSettleMs) return true;
  // A client that isn't streaming yet (mid-accept, mid-TLS-handshake / WS upgrade, a
  // one-shot GET) no longer raises the loop (D-460): at render's priority its work
  // time-sliced with frames, ~22 late frames per connect under an 80 fps effect. Below
  // render it is guaranteed its time instead: every frame leaves >= 20% of the wall
  // clock, and while the handshake's crypto waits on that, render holds a reserved
  // slice (half the CPU, the effect on a lower steady rung: main.cpp lm_bg_work_begin)
  // so a NEW client still connects well inside its timeout under a near-budget effect
  // (the 1.12.3 field failure the old rule fixed; heavy_effect_reachability).
  return false;
}

void netstack_set_unseen_base(uint32_t seconds) { g_unseen_base_s = seconds; }

void netstack_wifi_status(NetstackWifiStatus *o) {
  if (!o) return;
  memset(o, 0, sizeof *o);
  uint32_t now = (uint32_t)millis();
  bool joined = g_leased && !g_authenticating;
  if (!g_radio_up || g_silent) o->state = 1;           // OFFLINE
  else if (!g_creds_ready) o->state = 2;               // UNPROVISIONED
  else if (joined) o->state = 6;                       // JOINED
  else if (!autonomous(now)) o->state = 3;             // IDLE (manual, no window)
  else if (g_scan_matched && !g_hop.active()) o->state = 5;  // JOINING
  else o->state = 4;                                   // SEARCHING
  o->radio_on = g_radio_up && !g_silent;
  o->decayed = g_scan_decayed && !joined;
  if (o->state == 4 && g_scan_sched.armed() && !g_hop.active()) {
    int32_t d = (int32_t)(g_scan_sched.next_ms() - now);
    o->next_scan_s = d > 0 ? (uint32_t)(d + 999) / 1000u : 0;
  }
  o->scans = joined ? 0 : g_scan_sched.attempt();
  o->unseen_s = joined ? 0 : unseen_s();
  if (g_creds_ready) memcpy(o->ssid, g_ssid, sizeof o->ssid);
  o->ssid[32] = 0;
}

// Session takeover glue (#444; policy in session_takeover.h): arm the tcp layer's verdict
// each scan and, when a newcomer asked for an idle session, close it with WS 4001.
static void takeover_scan(bool live) {
  uint32_t now = millis();
  bool idle = g_s->takeover.idle(live, now, [] { return lm_ws_session_busy(); });
  ns_tcp_set_takeover_ok(idle ? 1u : 0u);
  if (!ns_tcp_take_takeover_request() || !idle) return;
  Console().printf("*** SERVER session %d idle %lus — taken over by a new client ***\n",
                sess_index(g_s) + 1, (unsigned long)((now - g_s->takeover.last_msg_ms) / 1000));
  ns_tcp_set_serving_live(0u);
  ns_tcp_set_takeover_ok(0u);
  close_note(lm_devlog::kCloseTakeover, 4001);
  uint8_t cf[kWsSendHeadroom + 2 + sizeof lm_takeover::kCloseReason];
  size_t n = lm_takeover::close_payload(cf + kWsSendHeadroom, sizeof cf - kWsSendHeadroom);
  ws_send(WS_OP_CLOSE, cf + kWsSendHeadroom, n, kWsSendHeadroom);  // best-effort
  mbedtls_ssl_close_notify(cur_ssl());
  g_s->takeover.begin_close(now);
  // Its pattern or pause goes with it, unless a client on Bluetooth may be the one using it.
  if (!(improv_ble_central_connected() && improv_ble_player_used())) lm_ws_session_handover();
}

// Once the takeover close is ACKed (or lingered), re-listen for the newcomer's SYN
// retransmit; the old peer's later segments meet the listener and are RST. True if it did.
static bool takeover_finish(bool slot_open) {
  if (!g_s->takeover.should_relisten(millis(), ns_tcp_tx_room() >= 2048, slot_open)) return false;
  static uint32_t tiss = 0x8000;
  ns_tcp_listen(g_offer_ip, SERVER_PORT, tiss + 0x100000u * (uint32_t)sess_index(g_s));
  tiss += 0x1000;
  if (TLS_SERVER) session_clear();
  g_s->ws_closing = false;
  g_s->bio_tx = g_s->bio_rx = 0;
  g_s->takeover.relistened();
  Console().println("*** SERVER re-listening for the new client ***");
  return true;
}

// A deauth / disassoc that should not drop the link (ap_drop.h): a reserved reason code (a
// frame damaged on the air), or a group-addressed one while the AP still ACKs a null-data
// frame from us (it still holds our association; a real drop answers that frame with a
// unicast deauth). Counted and logged (the first 8, then every 64th); the link stays up.
// A deauth / disassoc with a reserved reason code: a frame damaged on the air, not from our
// AP (ap_drop.h). Counted and logged (the first 64, then every 64th); the link stays up.
static uint32_t g_ap_drop_ignored = 0;
static bool ap_drop_ignore(const uint8_t *rx, uint32_t n) {
  if (lm_join::ap_drop_check(rx, n) == lm_join::ApDrop::kAct) return false;
  const uint32_t k = g_ap_drop_ignored++;
  if (k < 64 || k % 64 == 0)
    Console().printf("[t=%lu] [wifi] ignored a %s (reason=%u len=%u: reserved reason, damaged on the air) n=%u\n",
                     (unsigned long)millis(), rx[0] == 0xc0 ? "deauth" : "disassoc",
                     (unsigned)((n >= 26) ? (rx[24] | (rx[25] << 8)) : 0), (unsigned)n, (unsigned)(k + 1));
  return true;
}

// These credentials won't join: tell the Improv central why. D-74: a board with a previous
// network goes back to it (netstack_loop, next pass).
static void join_failed_for_good(uint32_t now_ms, uint8_t reason, uint8_t reason_fell_back) {
  g_fallback_pending = g_last_good.fallback_for(g_ssid, g_pass);
  improv_ble_set_join_error(g_fallback_pending ? reason_fell_back : reason);
  g_improv_join.forget();  // the corrected SendWifi is a fresh join, never a ride
  improv_supervision(kBleSupervisionMs);  // queued behind the error (the wait is over)
  g_reject_report_ms = g_fallback_pending ? 0 : (now_ms | 1);
}

// Act on the Improv wrong-password watch (psk_reject.h). kAbandon: the caller re-drives
// the join from auth (this 4-way session is lost; the AP would only re-send M1 until its
// own deauth). kReportRejected: also tell the Improv central — error UNABLE_TO_CONNECT +
// the password-rejected reason (state back to AUTHORIZED, so the app can re-send). The
// creds stay committed and the join keeps retrying; a lease clears the error. The
// passphrase itself is never logged.
static void psk_reject_act(lm_join::PskRejectWatch::Action a) {
  using A = lm_join::PskRejectWatch::Action;
  if (a == A::kNone) return;
  uint32_t now_ms = (uint32_t)millis();
  if (a == A::kAbandon) {
    Console().printf("[t=%lu] [join] 4-way: M2 refused (M1 re-sent), session %lu rejected\n",
                  (unsigned long)now_ms, (unsigned long)g_psk_watch.rejected_sessions());
    return;
  }
  join_failed_for_good(now_ms, IMPROV_JOIN_FAILURE_PASSWORD_REJECTED,
                       IMPROV_JOIN_FAILURE_PASSWORD_REJECTED_FELL_BACK);
  Console().printf("[t=%lu] [ble] \"%s\": password rejected (%lu sessions, %lu ms) — Improv "
                "UNABLE_TO_CONNECT\n", (unsigned long)now_ms, g_ssid,
                (unsigned long)g_psk_watch.rejected_sessions(),
                (unsigned long)(now_ms - g_psk_watch.started_ms()));
}

// D-74 "fall back after reporting": swap the rejected credentials for the last network
// that leased and re-join it the way a fresh provision would (re-latch, forced sweep, PMK
// off the hot path). Nothing is written to NVS (that network is the stored one, or leased
// this boot), the Improv error stays (its lease is not the reported network joining), and
// the caller drops the pending redirect. Effects keep running throughout.
static void fall_back_to_last_good(uint32_t now_ms) {
  Console().printf("[t=%lu] [wifi] password for \"%s\" rejected -> back to \"%s\"\n",
                (unsigned long)now_ms, g_ssid, g_last_good.ssid());
  strncpy(g_ssid, g_last_good.ssid(), sizeof g_ssid - 1);
  strncpy(g_pass, g_last_good.pass(), sizeof g_pass - 1);
  g_ssid[sizeof g_ssid - 1] = 0;
  g_pass[sizeof g_pass - 1] = 0;
  g_using_stored = true;
  g_persist.on_restored();
  g_psk_watch.on_fell_back();
  g_ap_latched = false;
  drop_link_for_new_network();
  g_scan_sched.due(false, 0);
  g_force_sweep = true;
  join_target_changed();
  ns_pmk_begin((const uint8_t *)g_ssid, strlen(g_ssid), (const uint8_t *)g_pass, strlen(g_pass));
}

#if defined(LM_WPA3)
static uint32_t g_wpa3_up_ms = 0;
// A mixed network whose WPA3 link gets no address in this time: WPA2's turn.
constexpr uint32_t kWpa3NoLeaseMs = 20000;

static void wpa3_free() { free(ns_wpa3_end()); }

// The link is over (`why` 0: the AP doesn't answer any more): join again, as after a
// deauthentication on WPA2.
static void wpa3_lost(St &st, uint32_t &t, uint32_t reason) {
  Console().printf("[t=%lu] *** WiFi: the WPA3 link is over (reason=%u) — re-joining ***\n",
                   (unsigned long)millis(), (unsigned)reason);
  if (lm_incident_capture) lm_incident_capture(lm_incident::kWifiLost, "wpa3", 0, (uint8_t)reason);
  st = AUTH;
  t = 0;
  g_leased = false;
  g_rx_shed_ok = false;
  g_tcp_started = false;
  if (TLS_SERVER) sessions_clear_all(lm_devlog::kCloseLinkLost, (int32_t)reason);
  else g_s->bio_tx = g_s->bio_rx = 0;
}

// A wrong password goes the way of a refused 4-way message 2 (psk_reject.h).
static void wpa3_password_refused() {
  const lm_join::PskRejectWatch::Action a = g_psk_watch.on_refused();
  if (a == lm_join::PskRejectWatch::Action::kReportRejected) psk_reject_act(a);
}

// Send the Authentication frame whose body is at g_txf + 24.
static bool wpa3_send_auth(uint32_t body) {
  return mgmt_send_acked(g_txf, (uint32_t)mgmt_hdr(g_txf, 0xb0) + body, 3);
}

// Without an association, every pass: what to do now (ns_wpa3_poll). The password element
// is derived in steps, a few ms per pass and below the loop's own priority, so an effect
// keeps its frame rate. `ended`: a join or link just ended.
static uint32_t wpa3_poll(bool ended) {
  const uint32_t now = (uint32_t)millis();
  if (ended) {
    const uint32_t v = ns_wpa3_verdict();
    ns_wpa3_ended(now);
    if (v >> 28 & 1) wpa3_password_refused();
  }
  uint8_t *mem = nullptr;
  if (!ns_wpa3_have()) {
    mem = (uint8_t *)heap_caps_calloc(1, ns_wpa3_size(), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!mem) return 1;  // no room: the WPA2 way
  }
  ns_wpa3_target(mem, g_bssid, OUR_MAC, g_ssid, strlen(g_ssid), g_pass, strlen(g_pass));
  const UBaseType_t prio = uxTaskPriorityGet(nullptr);
  if (prio > tskIDLE_PRIORITY + 1) vTaskPrioritySet(nullptr, prio - 1);
  uint32_t r;
  const uint32_t t0 = (uint32_t)esp_timer_get_time();
  do r = ns_wpa3_poll(now, g_txf + 24);
  while (r == 0 && ns_wpa3_deriving() && (uint32_t)esp_timer_get_time() - t0 < 8000);
  vTaskPrioritySet(nullptr, prio);
  static uint32_t said = 1;
  const uint32_t v = ns_wpa3_verdict();
  if (r != 0 && (r == 1) != (said == 1)) {
    if (r != 1) Console().printf("[t=%lu] [join] WPA3: authenticating\n", (unsigned long)now);
    else if (v >> 29 & 1)
      Console().printf("[t=%lu] [join] WPA3 failed (why=%u status=%u) -> WPA2\n", (unsigned long)now,
                       (unsigned)(v >> 16 & 0xff), (unsigned)(v & 0xffff));
    said = r == 1 ? 1 : 2;
  }
  // The tries go on regardless: nothing that joined before may stop trying.
  static uint32_t said_kind = 0;
  const uint32_t u = v >> 24 & 15;
  if (u != said_kind && u != 0)
    Console().printf("[t=%lu] [join] \"%s\": not a network we can join (kind %u)\n", (unsigned long)now,
                     g_ssid, (unsigned)u);
  said_kind = u;
  if (u != 0 && g_psk_watch.on_unsupported()) {
    const uint8_t why = u == 1 ? IMPROV_JOIN_FAILURE_ENTERPRISE : IMPROV_JOIN_FAILURE_UNSUPPORTED;
    join_failed_for_good(now, why, why);
  }
  return r;
}

// A frame from our AP. True: it was WPA3's, nothing more to do with it.
static bool wpa3_rx(const uint8_t *rx, uint32_t n, St &st, uint32_t &t) {
  const uint8_t fc = rx[0];
  if ((fc == 0x80 || fc == 0x50) && st != DONE) {
    if (n > 36) ns_wpa3_beacon(rx + 36, n - 36);
    return false;
  }
  const uint32_t mode = ns_wpa3_mode();
  if (mode == 0) return false;
  const uint32_t now = (uint32_t)millis();
  if (mode == 1) {
    if (fc != 0xb0 || st != AUTH || (g_deaf_factory && g_mac_step == lm_join::MacStep::kFactory)) return false;
    g_authw.on_auth_response();
    g_improv_scan.on_ap_answered();
    if (g_latch_known && !g_scan_matched) {
      g_scan_matched = true;
      mark_seen();
    }
    const uint32_t r = ns_wpa3_on_auth(now, rx + 24, n - 24, g_txf + 24);
    if (r >> 16) {
      wpa3_send_auth(r & 0xffff);
    } else if (r == 2) {
      Console().printf("[t=%lu] [join] WPA3: password accepted -> assoc\n", (unsigned long)millis());
      mgmt_send_acked(g_txf, (uint32_t)build_assoc(g_txf), 3);  // (not on the stack: this runs deep)
      st = ASSOC;
      t = millis();
      g_assocw.start((uint32_t)t);
    } else if (const uint32_t v = ns_wpa3_verdict(); (v >> 16 & 0xff) == 1 && !(v >> 30 & 1) && ns_wpa3_mode() == 0) {
      Console().printf("[t=%lu] [join] WPA3: another password\n", (unsigned long)now);
      wpa3_password_refused();
    }
    return true;
  }
  if (mode == 2 && fc == 0x10 && st == ASSOC && n >= 30) {
    const uint16_t status = rx[26] | (rx[27] << 8);
    if (status == 0) return false;
    Console().printf("[t=%lu] [join] WPA3: assoc status=%u\n", (unsigned long)now, status);
    // 30: the AP still holds a protected association for us (a restart) and is asking that
    // one first. The request goes out again each second (AssocWatch).
    if (status != 30) st = AUTH;
    return true;
  }
  const bool to_us = memcmp(rx + 4, OUR_MAC, 6) == 0;
  if ((fc & 0x0c) == 0x08 && !(rx[1] & 0x40) && to_us && (st == FOURWAY || (st == DONE && mode >= 3))) {
    const uint8_t *eb;
    const int el = eapol_body(rx, n, &eb);
    if (el <= 4) return st == FOURWAY;
    uint8_t *const reply = g_txf + 256;
    const uint32_t r = ns_wpa3_on_eapol(eb, (uint32_t)el, reply, 160);
    const uint32_t code = r >> 16, rl = r & 0xffff;
    if (code == 1 || code == 2) {
      mgmt_send_acked(g_txf, (uint32_t)build_eapol_data(g_txf, reply, (int)rl), 3);
    }
    if (code == 2) {
      st = DONE;
      g_wpa3_up_ms = millis();
      g_authw.on_joined();
      g_psk_watch.on_m3();
      install_hw_key();
      Console().printf("[t=%lu] *** WPA3 LINK UP (protected management frames: %s) ***\n",
                       (unsigned long)millis(), ns_wpa3_mode() == 4 ? "yes" : "no");
    } else if (code == 3) {
      Console().printf("[t=%lu] [join] WPA3: the AP's handshake contradicts its beacon\n", (unsigned long)now);
      st = AUTH;
    }
    return true;
  }
  if (mode == 4 && st == DONE && (fc == 0xc0 || fc == 0xa0 || fc == 0xd0)) {
    uint8_t out[64];
    const uint32_t r = ns_wpa3_on_mgmt(now, rx, n, out);
    if (r >> 16 == 1) mgmt_send_acked(out, r & 0xffff, 3);
    if (r >> 16 == 2) wpa3_lost(st, t, r & 0xffff);
    return true;
  }
  return false;
}

// Every pass with a link up.
static void wpa3_tick(St &st, uint32_t &t) {
  static bool leased = false;
  const uint32_t mode = ns_wpa3_mode();
  if (st != DONE) {
    leased = false;
    return;
  }
  if (g_leased && !leased) {
    leased = true;
    ns_wpa3_leased();
    Console().printf("[t=%lu] [join] joined with %s\n", (unsigned long)millis(), mode >= 3 ? "WPA3" : "WPA2");
    if (mode == 0) wpa3_free();  // the next join starts afresh, WPA3 first
  }
  if (mode < 3) return;
  const uint32_t now = (uint32_t)millis();
  uint8_t out[64];
  const uint32_t r = ns_wpa3_on_mgmt(now, nullptr, 0, out);
  if (r >> 16 == 1) mgmt_send_acked(out, r & 0xffff, 1);
  if (r >> 16 == 2) {
    wpa3_lost(st, t, 0);
  } else if (!g_leased && !leased && (ns_wpa3_verdict() >> 30 & 1) && now - g_wpa3_up_ms > kWpa3NoLeaseMs) {
    send_goodbye();
    wpa3_lost(st, t, 0);
  }
}
#endif

// One TCP server slot, the selected one (g_s): its state edges, the load-shedding and
// takeover verdicts, the reclaim gates, then the TLS handshake / WS pump / re-listen. Every
// clock and edge here is the session's own (struct Session); netstack_loop runs it for
// each session in turn. Inlined into netstack_loop: as its own frame on top of the loop's it
// took loopTask's deepest path (a sharded upload's fxdbg snapshot) past its stack budget
// (stack_bound_test), where the inline code of before shared the loop's frame.
__attribute__((always_inline)) static inline void serve_slot() {
  uint32_t s = ns_tcp_state();
  // On the RISING edge of a wss client appearing (LISTEN -> SynRcvd=6 / Established=2),
  // gracefully tear down the vestigial post-provision BLE link so coex stops yielding
  // airtime to a dead link during the TLS handshake (the RST / welcome-timeout flake).
  // Edge-triggered so we issue exactly one HCI_Disconnect per wss session; a no-op if the
  // central already dropped. The host re-advertises on EV_DISCONN, so BLE stays connectable.
  bool wss_active = (s == 2 || s == 6);
  // Only a central that never used the player service: a kiosk visitor (or the app's offline
  // BLE link) is a live session, and tearing it down here dropped the visitor whenever the
  // owner or an app connected over Wi-Fi (disc 0x16 during the TLS handshake).
  if (wss_active && !g_s->was_active && improv_ble_central_connected() && !improv_ble_player_used()) {
    improv_ble_request_disconnect();
  }
  g_s->was_active = wss_active;
  {  // the incident ring's ms-since-ACK: the oldest unacked byte's wait (0 with none out)
    const uint32_t una = ns_tcp_snd_una();
    if (una != g_s->una_seen || ns_tcp_tx_room() >= 2048) g_s->una_seen = una, g_s->una_ms = millis();
  }
  if (s != g_s->last_state) { Console().printf("*** SERVER %d state -> %u ***\n", sess_index(g_s) + 1, s); g_s->last_state = s; }
  // Graceful load-shedding gate. Arm the tcp layer to fast-REJECT (RST|ACK) a SYN from a
  // DIFFERENT peer ONLY while this slot is a live, established, actively-serving session —
  // s==2 AND the WS/TLS session is up. Disarm otherwise (LISTEN, SynRcvd, pre-WS
  // Established, closing). This is the load-bearing guard against the reverted #199/#204
  // e2e regression: the SAME client reconnects on a fresh source port for the post-WS
  // cert-trust-page GET right after its wss session closes, arriving during the
  // close->re-LISTEN transition; if we rejected a busy-slot SYN unconditionally we'd reset
  // that legitimate reconnect. We disarm the instant the session is no longer up (and
  // explicitly before close_notify below), so the cert-GET reconnect is never rejected —
  // it either latches a fresh LISTEN or, if the old slot is still closing, is silently
  // dropped and retried (its previous behavior), never RST-refused.
  {
    // Not while closing (g_s->ws_closing): g_s->ws_up stays set until the peer's FIN, and
    // re-arming here on every scan of that wait RST-refused the closing client's own
    // reconnect whenever its FIN was late or lost (heavy_effect_reachability under
    // contention: "a silent live session was dropped" — reset at connect).
    bool live = (s == 2) && !g_s->ws_closing && !g_s->takeover.closing() &&
                (TLS_SERVER ? (PLAYER_MODE ? g_s->ws_up : g_s->tls_hs) : true);
    ns_tcp_set_serving_live(live ? 1u : 0u);
    takeover_scan(live && PLAYER_MODE && TLS_SERVER);
  }
  if (takeover_finish(s == 2)) {
    g_s->last_state = 99;
    s = ns_tcp_state();
  }
  // Reclaim a wedged half-open connection. A concurrent-handshake burst (the tls_churn
  // stress) can leave the single connection slot stuck mid-accept: the DOMINANT wedge is
  // SynRcvd (s==6) — the client that won the LISTEN race sent no final ACK (the host fired
  // several handshakes and abandoned the losers), so the slot sits in SynRcvd forever. The
  // Rust dead-peer RTO only arms when sent>0 (SynRcvd has nothing queued), and a mismatched
  // second SYN is dropped at the peer-match gate, so EVERY later client times out. The
  // less-common wedge is ESTABLISHED-but-not-up (the peer vanished mid-TLS/pre-WS). Neither
  // is covered by the s==4/0 re-listen below (no FIN) nor the tls_write_all stall guard
  // (that's the reply phase). So bound the not-yet-serving stretch — SynRcvd OR pre-WS
  // Established — and once it exceeds ~3s (a real handshake+WS completes in <3s on the LAN),
  // force a fresh listener (ns_tcp_listen swaps the conn to a clean LISTEN), abandoning the
  // dead peer and freeing the slot. This is the tls_churn anti-wedge gate.
  {
    bool up = TLS_SERVER ? (PLAYER_MODE ? g_s->ws_up : g_s->tls_hs) : true;
    // SynRcvd, or Established pre-WS — BUT never a connection that's actively serving a
    // response (g_s->responding: the one-shot cert-trust GET, which never sets g_s->ws_up). A
    // served cert-GET waiting to close under contention would otherwise trip this 4s gate
    // and get RST mid-close (the "cert-trust page GET ... Connection reset" e2e flake); it
    // is instead covered by the post-WS 6s peer-gone gate below. A genuinely silent pre-WS
    // wedge (tls_churn TLS-then-silent) never sets g_s->responding, so it's still reclaimed.
    bool handshaking = (s == 6) || (s == 2 && !up && !g_s->responding);
    if (handshaking) {
      // Reclaim on a STALLED handshake, not wall-clock. Progress = TLS bytes moving in
      // EITHER direction (g_s->bio_rx + g_s->bio_tx): a live handshake alternates — the client
      // sends ClientHello/Finished (bio_rx), the server sends its cert flight (bio_tx) —
      // so keying on rcv-only would murder the slot while the SERVER is talking and the
      // client is legitimately quiet. In SynRcvd no TLS has started so both are 0/const
      // and the timer runs on wall-clock (a true no-final-ACK wedge). Reset on any TLS
      // progress; fire only when nothing has flowed either way for 4s.
      uint32_t prog = (uint32_t)g_s->bio_rx + (uint32_t)g_s->bio_tx + ns_tcp_rcv_nxt();
      if (g_s->hs_since == 0 || prog != g_s->hs_prog) {
        g_s->hs_since = millis() == 0 ? 1 : millis();
        g_s->hs_prog = prog;
      } else if (millis() - g_s->hs_since > 4000) {
        Console().println("*** SERVER handshake wedge (peer silent pre-WS) — reclaiming ***");
        // err: -1 = no final ACK (SynRcvd), else the TLS handshake's state (its last step).
        close_note(lm_devlog::kCloseHandshakeTimeout, s == 6 ? -1 : cur_ssl()->MBEDTLS_PRIVATE(state));
        // Reset the silent peer before taking its slot. A browser's preconnected socket
        // looks exactly like this (TLS done, no request yet); left alive on its side,
        // Chrome later sends the request into the dead connection, gets the listener's
        // stale-segment RST, resends, and gives up (ERR_TOO_MANY_RETRIES on Android).
        // Reset now, while it's idle, so Chrome discards it and dials a fresh socket.
        // An RST is a lone frame nobody retransmits, and on the rig ~1 in 25 never
        // reached the AP (both of two back-to-back copies missing from a wlan0 capture
        // while every other round showed them): a radio blackout longer than the gap
        // between them — the shared radio's BLE advertising event is the fitting
        // suspect. So send it now and again 25 and 75 ms later (stale_rst_resend), and
        // keep group-addressed TX quiet behind it. Copies are identical: whichever lands
        // resets the peer, and Linux ignores an RST for a socket that is already gone.
        reclaim_rst();
        static uint32_t riss = 0x5000;
        ns_tcp_listen(g_offer_ip, SERVER_PORT, riss + 0x100000u * (uint32_t)sess_index(g_s));
        riss += 0x1000;
        if (TLS_SERVER) session_clear();
        g_s->bio_tx = g_s->bio_rx = 0;
        g_s->hs_since = 0;
        g_s->last_state = 99;      // re-log SERVER state on the next scan
        s = ns_tcp_state();   // now LISTEN — skip the stale handshake drive below this scan
      }
    } else {
      g_s->hs_since = 0;
    }
  }
  // Post-WS peer-gone reclaim. The block above only catches a wedge BEFORE the WS is up.
  // Once UPGRADED (up==true), a peer that vanishes mid-stream — a client crash, a network
  // drop, or a benchmark host that stopped reading (fx_bench's "board unreachable after
  // sweep16") — sends no FIN, and unsolicited perf pushes are best-effort (dropped on a full
  // window, not torn down), so nothing frees the single slot and every later client is
  // rejected. Liveness signal: a live reader keeps ACKing, so our send window keeps draining
  // and tx_room recovers; a dead peer never ACKs and the window stays pinned near-empty. If
  // it can't hold even a small frame for 6s straight (well past any legitimate LAN burst),
  // treat the peer as gone and re-listen — dropping at most one genuinely slow client, which
  // simply reconnects, in exchange for never staying permanently unreachable.
  {
    // Cover a live WS session (g_s->ws_up) OR a responding cert-GET (g_s->responding): both can
    // have unacked data whose ACKs must keep flowing, and a dead peer mid-serve must be
    // reclaimed here (keyed on snd_una freeze) rather than by the pre-WS 4s gate above.
    bool up = TLS_SERVER ? (PLAYER_MODE ? (g_s->ws_up || g_s->responding) : g_s->tls_hs) : true;
    // Only meaningful when we have UNACKED data outstanding (tx_room < SND_BUF=2048): a
    // live reader ACKs it, so snd_una advances — even on a SATURATING stream that keeps
    // the window pinned full (the old tx_room<512 test murdered healthy backlogged
    // streams: led_capture/fx_bench). Key on snd_una FROZEN, not on window occupancy.
    // Idle (nothing outstanding) → skip; only a peer that stopped ACKing for 6s is gone.
    if (s == 2 && up && ns_tcp_tx_room() < 2048) {
      uint32_t una = ns_tcp_snd_una();
      if (g_s->txstuck_since == 0 || una != g_s->last_una) {
        g_s->txstuck_since = millis() == 0 ? 1 : millis();
        g_s->last_una = una;
      } else if (millis() - g_s->txstuck_since > 6000) {
        Console().println("*** SERVER post-WS peer-gone (no ACK 6s) — reclaiming ***");
        close_note(lm_devlog::kClosePeerGone, (int32_t)(2048 - ns_tcp_tx_room()));  // err: bytes unacked
        // Reset the peer before re-listening, as the pre-WS reclaim does. Re-listening alone
        // left the client's socket half-open: a reply it never received (the uplink lost it)
        // stranded the app at "syncing clock" on a connection the device had already
        // dropped, and it never redialled. The RST makes it fail fast and reconnect.
        reclaim_rst();
        static uint32_t piss = 0x6000;
        ns_tcp_listen(g_offer_ip, SERVER_PORT, piss + 0x100000u * (uint32_t)sess_index(g_s));
        piss += 0x1000;
        if (TLS_SERVER) session_clear();
        g_s->bio_tx = g_s->bio_rx = 0;
        g_s->txstuck_since = 0;
        g_s->last_state = 99;      // re-log SERVER state on the next scan
        s = ns_tcp_state();   // now LISTEN — skip the stale handshake drive below this scan
      }
    } else {
      g_s->txstuck_since = 0;  // idle (nothing unacked) or not up — peer is fine
    }
  }
  // Idle-session keepalive. A client that gave up mid-connect (its handshake outlasted
  // its timeout while the loop was starved) or vanished without a FIN/RST that reached us
  // can still complete the upgrade: the slot then holds a ghost wss session with nothing
  // in flight, so the peer-gone gate above never arms, and every NEW client's SYN is
  // RST-refused by load-shedding (serving_live) until a reboot — measured on 1.12.3 under
  // a heavy effect (heavy_effect_reachability). After 15 s without a byte from the peer,
  // send a WebSocket ping: a live client's stack ACKs it (and its WS layer pongs), a
  // closed socket answers with a RST (the slot re-listens), and a vanished host never
  // ACKs, so the peer-gone gate reclaims the slot 6 s later.
  {
    if (s == 2 && TLS_SERVER && g_s->tls_hs && g_s->ws_up && !g_s->ws_closing) {
      uint32_t rx = ns_tcp_rcv_nxt();
      if (g_s->quiet_since == 0 || rx != g_s->last_rx) {
        g_s->quiet_since = millis() == 0 ? 1 : millis();
        g_s->last_rx = rx;
        g_s->takeover.on_heard(millis());
      } else if (millis() - g_s->quiet_since > lm_takeover::kPingEveryMs && ns_tcp_tx_room() >= 2048) {
        // (Only the ping waits for the window: what we push to a quiet client must not keep
        // restarting its clock, or it is never asked and can't answer.)
        uint8_t ping[kWsSendHeadroom + 1];
        ws_send(WS_OP_PING, ping + kWsSendHeadroom, 0, kWsSendHeadroom);
        g_s->takeover.on_ping();
        g_s->quiet_since = millis() == 0 ? 1 : millis();
      }
    } else {
      g_s->quiet_since = 0;
    }
  }
  // Goodbye reclaim: a WS session that is closing (the peer's Close, or ours) hangs up by
  // itself kGoodbyeLingerMs after its close_notify when the peer's FIN hasn't come. A client
  // that sent its Close and was then frozen (a phone's background app), or that keeps the
  // socket open, still ACKs from its kernel, so no gate here fired, and load-shedding is off
  // while closing: every newcomer's SYN was dropped for as long as that client existed
  // (~170 s in train 1227-519, heavy_effect_reachability). RST so its socket goes too.
  if (lm_takeover::goodbye_overdue(g_s->bye_since, s == 2 && TLS_SERVER && g_s->ws_up && g_s->ws_closing, millis())) {
    Console().println("*** SERVER goodbye, no FIN — reclaiming ***");
    close_note(lm_devlog::kCloseReclaim, 0);  // (the close itself was named already)
    reclaim_rst();
    static uint32_t giss = 0x9000;
    ns_tcp_listen(g_offer_ip, SERVER_PORT, giss + 0x100000u * (uint32_t)sess_index(g_s));
    giss += 0x1000;
    session_clear();
    g_s->bio_tx = g_s->bio_rx = 0;
    g_s->bye_since = 0;
    g_s->last_state = 99;
    s = ns_tcp_state();
  }
  // Served-and-closing reclaim. A one-shot GET (the agent's /.well-known/splanc.json
  // manifest, the cert-trust page) sets g_s->responding, writes its reply + close_notify and
  // then waits for the client's FIN. If that FIN (or the client's RST) is lost — e.g. the
  // 16-slot RX ring overflowed while the loop was starved under a heavy effect, or the
  // client timed out and dropped its socket — nothing else frees the single slot: the
  // pre-WS gate above exempts g_s->responding, the peer-gone gate only fires with unacked
  // data, and TCP has no keepalive. Every later SYN is then dropped at the peer-match gate
  // (serving_live is 0) while mDNS and ping still answer: the device looks present but
  // never accepts a client again. So once the reply is fully ACKed and nothing has moved
  // either way for 8 s (a live client FINs within milliseconds), re-listen.
  {
    if (s == 2 && TLS_SERVER && g_s->responding && !g_s->ws_up && ns_tcp_tx_room() >= 2048) {
      uint32_t prog = ns_tcp_snd_una() + ns_tcp_rcv_nxt();
      if (g_s->close_since == 0 || prog != g_s->close_prog) {
        g_s->close_since = millis() == 0 ? 1 : millis();
        g_s->close_prog = prog;
      } else if (millis() - g_s->close_since > 8000) {
        Console().println("*** SERVER served-and-closing, no FIN 8s — reclaiming ***");
        close_note(lm_devlog::kCloseReclaim, 0);  // (a served GET was named kCloseServed already)
        static uint32_t ciss = 0x7000;
        ns_tcp_listen(g_offer_ip, SERVER_PORT, ciss + 0x100000u * (uint32_t)sess_index(g_s));
        ciss += 0x1000;
        session_clear();
        g_s->bio_tx = g_s->bio_rx = 0;
        g_s->close_since = 0;
        g_s->last_state = 99;
        s = ns_tcp_state();
      }
    } else {
      g_s->close_since = 0;
    }
  }
  if (s == 2 && TLS_SERVER) { // Established: drive the TLS handshake, then read+echo
    if (!g_s->tls_hs) {
      int hs = cur_ssl()->MBEDTLS_PRIVATE(state);
      if (hs != g_s->last_hstate) { Console().printf("  TLS hs state -> %d\n", hs); g_s->last_hstate = hs; }
      // Strictly below render (D-460, as PR-40 did for the mesh's crypto): the server's
      // ECDHE + ECDSA steps (~0.5-0.8 s of CPU on a C6) shared render's priority while
      // netstack_data_plane_active() raised the loop for a new client, and time-sliced
      // with frames: 20-24 late frames (16-25 ms against 12.5) at every app connect under
      // a heavy effect (M6 r7/r8). Below render they only run when render sleeps; a span
      // that long makes render hold its reserve (main.cpp lm_bg_work_begin: half the CPU,
      // the effect on a lower steady rung), so the handshake still gets the half it had
      // and finishes inside the client's timeout.
      int r;
      {
        lm_mesh::BelowRender below(true);
        r = mbedtls_ssl_handshake(cur_ssl());
      }
      if (lm_incident_loop_excuse) lm_incident_loop_excuse();  // an ECDHE step runs long by design
      if (r == 0) {
        g_s->tls_hs = true;
        Console().printf("*** TLS HANDSHAKE COMPLETE (%s) ***\n", mbedtls_ssl_get_ciphersuite(cur_ssl()));
      } else if (r != MBEDTLS_ERR_SSL_WANT_READ && r != MBEDTLS_ERR_SSL_WANT_WRITE) {
        Console().printf("*** TLS handshake err -0x%04x ***\n", (unsigned)-r);
        close_note(r == MBEDTLS_ERR_SSL_ALLOC_FAILED ? lm_devlog::kCloseAllocFail : lm_devlog::kCloseHandshakeFail, r);
        tls_session_reset();
        g_s->bio_tx = g_s->bio_rx = 0;
      }
    } else if (PLAYER_MODE && g_s->takeover.closing()) {
      // Taking over: the old session is closing; don't read or dispatch it any more.
    } else if (PLAYER_MODE && g_s->pump_done) {
      // Closing after ws_pump failed (pump_done): no more TLS reads, but drain and drop what
      // TCP holds (the rest of the record that failed, anything after it), so the peer's
      // FIN, queued behind those bytes, lands and the s==4/0 path re-listens. The bytes are
      // dropped into this session's own ws_rx, which nothing reads again until
      // session_clear: no static sink (every byte of .bss comes out of the boot heap that
      // sizes the LED buffers, and 1024+1024 sits within ~350 B of its limit).
      g_s->ws_rxlen = 0;
      while (ns_tcp_recv(g_s->ws_rx, sizeof g_s->ws_rx) > 0) {
      }
      uint8_t wack[80];
      uint32_t wn = ns_tcp_window_ack(wack, sizeof wack);
      if (wn > 0) send_ip(wack, wn);
    } else if (PLAYER_MODE) {
      if (!ws_pump()) {
        g_s->pump_done = true;
        if (g_s->ws_up) log_ws_close();
        // Peer torn/ungraceful, OR a one-shot GET / (the cert-trust page) that ws_pump
        // served and asked to close. Send close_notify and let the clean FIN drive the
        // s==4/0 re-listen path below. An earlier revision re-listened INLINE here for
        // faster recovery, but that abandoned the connection before close_notify was
        // transmitted — which broke the cert-trust GET that immediately follows a WS
        // session (e2e_netstack): the next GET / went unanswered (read timeout). The
        // stalled-wedge cases are already covered by the pre-WS and post-WS
        // progress-keyed reclaim gates above, so the fast inline path wasn't buying
        // robustness — only the regression. Close cleanly and re-listen on the FIN.
        //
        // Disarm load-shedding BEFORE we close: g_s->ws_up is still true here (the session was
        // serving up to this instant), but we are now closing, so any SYN that arrives from
        // a different source port during this close->re-LISTEN window is the SAME client's
        // post-WS cert-trust-page reconnect and MUST NOT be RST-refused (the reverted e2e
        // regression). Clearing it here — ahead of the scan-top update next loop — makes the
        // no-reject guarantee hold across the whole transition, not just from the next scan.
        ns_tcp_set_serving_live(0u);
        g_s->ws_closing = true;  // ...and keep it disarmed until the re-listen (scan top)
        mbedtls_ssl_close_notify(cur_ssl());
      } else {
        // The WS pump just drained the TCP rx (mbedtls read the record) — if that re-opened
        // a window we'd shrunk to ~0 on a big inbound upload frame, announce it so the peer
        // resumes (prevents a zero-window deadlock on large client->device transfers).
        uint8_t wack[80];
        uint32_t wn = ns_tcp_window_ack(wack, sizeof wack);
        if (wn > 0) send_ip(wack, wn);
      }
    } else {
      uint8_t rb[600];
      int r = mbedtls_ssl_read(cur_ssl(), rb, sizeof(rb));
      if (r > 0) {
        Console().printf("*** TLS RX %d B — echoing ***\n", r);
        int off = 0;
        while (off < r) {
          int w = mbedtls_ssl_write(cur_ssl(), rb + off, r - off);
          if (w > 0) off += w;
          else if (w != MBEDTLS_ERR_SSL_WANT_WRITE && w != MBEDTLS_ERR_SSL_WANT_READ) break;
        }
      }
    }
  } else if (s == 2) { // raw-TCP echo (TLS off)
    uint8_t rb[600];
    uint32_t rn = ns_tcp_recv(rb, sizeof(rb));
    if (rn > 0) {
      Console().printf("*** SERVER RX %u B — echoing ***\n", rn);
      tcp_send_all(rb, rn);
    }
  } else if (s == 4 || s == 0) { // Done/Closed: re-arm the listener for the next client
    close_note_tcp();  // unless a site named the close: the peer's FIN / RST, or it went silent
    static uint32_t niss = 0x4000;
    ns_tcp_listen(g_offer_ip, SERVER_PORT, niss + 0x100000u * (uint32_t)sess_index(g_s));
    niss += 0x1000;
    if (TLS_SERVER) session_clear();
    Console().println("*** SERVER re-listening ***");
  }
}

// ---- Network time (sntp_ffi.rs, docs/design/wall-clock.md, D-561) ----------------------
// Every loop pass while leased: the one-shot ARP for the router, then whatever the SNTP
// client wants sent (a DNS query, NTP requests: unicast, small, a few an hour; never blocks).
// A mesh-only member has no lease, so this never runs there.
static void poll_router_arp() {
  if (!g_router_known || g_router_mac_ok || g_arp_tries >= 3) return;
  // Broadcast: never beside a live wss (the gratuitous-ARP rule); the BSSID stays the
  // next hop until it answers.
  if (any_ws_up() || group_tx_quiet() || (int32_t)(millis() - g_arp_next_ms) < 0) return;
  g_arp_tries++;
  g_arp_next_ms = millis() + 1000;
  send_arp_request(g_router_ip);
}

// noinline: its line buffer never sits on the stack under the TLS paths (stack_bound).
__attribute__((noinline)) static void sntp_service(bool up) {
  static bool was_up = false, seeded = false;
  if (!lm_sntp_poll) return;
  if (!up) {
    if (was_up) {
      lm_sntp_net_down();
      g_sntp_stamp = false;
      was_up = false;
    }
    return;
  }
  was_up = true;
  if (!seeded) {
    uint32_t seed = 0;
    esp_fill_random(&seed, sizeof seed);
    lm_sntp_seed(seed);
    seeded = true;
  }
  poll_router_arp();
  int64_t now = esp_timer_get_time();
  for (int k = 0; k < 4; k++, now = esp_timer_get_time()) {  // T1 = each request's own send
    uint8_t dst[4];
    uint16_t dport = 0, sport = 0;
    const size_t n = lm_sntp_poll(now, tx_ip_slot() + kUdpPayloadOff, kTxIpCap - kUdpPayloadOff, dst,
                                  &dport, &sport);
    if (n == 0) break;
    send_udp_slot(dst, sport, dport, (int)n, 64, nullptr);
  }
  g_sntp_stamp = lm_sntp_stamping();
  if (lm_sntp_take_round()) {
    char line[320];
    if (lm_sntp_status_line(now, reinterpret_cast<uint8_t *>(line), sizeof line) > 0)
      Console().printf("[t=%lu] %s\n", (unsigned long)millis(), line);
  }
}

#if defined(LM_MESH_DEVKEY)
// Test-only TX fault hooks (the dev image only; HITL txq_hang repro for the hung-queue
// recovery, tx::txq_prepare): hold the TX engine off the air with the CCA override for a
// while (WIFI TXHOLD <ms>), or for a short stall inside one call with a frame armed
// (WIFI TXWEDGE [ms]). WIFI TXQ prints queue 0's registers.
static bool g_txhold = false;
static uint32_t g_txhold_until = 0;
static volatile uint32_t &txreg(uintptr_t a) { return *reinterpret_cast<volatile uint32_t *>(a); }
static void txq_dump(const char *why) {
  Console().printf("[txq] %s plcp0=%08x state_a=%08x state_b=%08x cca=%08x pmd=%08x\n", why,
                   (unsigned)txreg(0x600A4D6C), (unsigned)txreg(0x600A4CB0), (unsigned)txreg(0x600A4CB8),
                   (unsigned)txreg(0x600A4C5C), (unsigned)txreg(0x600A54E8));
}
static void txhold_poll() {
  if (g_txhold && (int32_t)(millis() - g_txhold_until) >= 0) {
    g_txhold = false;
    txq_dump("hold end");
    txreg(0x600A4C5C) = txreg(0x600A4C5C) & 0x3fffffffu;
    Console().printf("[t=%lu] [wifi] console: TX hold released\n", (unsigned long)millis());
  }
}
#endif

void netstack_loop() {
  {
    uint32_t now_us = (uint32_t)micros();
    if (g_loop_last_us != 0 && now_us - g_loop_last_us > g_loop_gap_max_us)
      g_loop_gap_max_us = now_us - g_loop_last_us;
    g_loop_last_us = now_us;
  }
#if defined(LM_MESH_DEVKEY)
  txhold_poll();
#endif
  NsPassProbe probe;
  static St st = AUTH;
  static uint32_t t = 0;
  static bool inited = false;
  if (g_link_reset_pending) {  // offline at runtime: forget the join (netstack_set_wifi_policy)
    g_link_reset_pending = false;
    st = AUTH;
    inited = false;
    t = 0;
    drop_link_for_new_network();
  }
  g_authenticating = st == AUTH;
  // Where the next boot's sequence numbers start after a soft reset (join_guard.h): one
  // RTC store per pass; frames sent since the last one are covered by kCarryMargin.
  if (g_radio_up && !g_seq_cold) s_seq_carry = lm_join::carry_pack((uint16_t)ns_mac_tx_seq());
  // Start the high-frequency coex tick once (defined above; the vendor PM lever it calls is only
  // declared after netstack_setup, so arm it here on the first loop rather than in setup).
  static esp_timer_handle_t coex_timer = nullptr;
  if (!coex_timer && g_radio_up) {
    esp_timer_create_args_t a = {};
    a.callback = &coex_timer_cb;
    a.dispatch_method = ESP_TIMER_TASK;
    a.name = "coex";
    if (esp_timer_create(&a, &coex_timer) == ESP_OK)
      esp_timer_start_periodic(coex_timer, COEX_TICK_US);
  }
  // Service the heapless BLE host (drain the controller's HCI queue, run the Improv
  // GATT state machine). No-op after onboarding once the central disconnects.
  improv_ble_poll();
  probe.mark(kSegBle);
  // Drain + reply to any player-protocol frame received over the BLE transport
  // (offline configuration). Must follow improv_ble_poll, which pumps the HCI
  // packets that feed the RX reassembler.
  player_ble_poll();
  probe.mark(kSegBlePlayer);
  // NB: WiFi/BT coex arbitration runs on its own high-frequency esp_timer (coex_timer_cb), not here
  // — the ~22ms loop period was too coarse to time the BLE-yield slices. See coex_timer_cb.
  // Advance the incremental PMK derivation a small chunk per loop (once creds arrive). 64 HMAC-
  // SHA1s is ~14ms — under a BLE connection interval — so improv_ble_poll above keeps the link
  // alive between chunks instead of the loop freezing ~1.8s in one synchronous PBKDF2 (which was
  // the real cause of the rig-2 provisioning flake: a mid-join loop stall dropped the BLE link).
  if (g_restore_pending) {  // boot-restored creds: start the PMK like a PROV does
    g_restore_pending = false;
    ns_pmk_begin((const uint8_t *)g_ssid, strlen(g_ssid), (const uint8_t *)g_pass, strlen(g_pass));
  }
  // (Only with the radio up: offline mode has no use for it until it joins.)
  //
  // Measured on hitl-rig-2 (wifi_cadence, logic analyzer on the strip): when the loop ran
  // at the render task's priority these ~14 ms PBKDF2 chunks were time-sliced 1:1
  // against rendering for the ~2 s a derivation takes — a heavy effect's frames
  // stretched 184 -> 196 ms, a light one's 13 -> 16 ms, on every new provision /
  // wrong-PSK retry. The player now runs the whole loop below render (main.cpp); the
  // derivation additionally drops one more level, so it is the first thing to yield.
  if (g_radio_up && g_creds_ready && !ns_pmk_ready()) {
    UBaseType_t prio = uxTaskPriorityGet(nullptr);
    if (prio > tskIDLE_PRIORITY + 1) vTaskPrioritySet(nullptr, prio - 1);
    ns_pmk_step(64);
    vTaskPrioritySet(nullptr, prio);
  }
  // rx must hold a FULL MPDU: ns_mac_recv truncates to cap, and a truncated frame fails
  // CCMP's MIC (silently dropped, no ACK) — which stalled inbound data segments >~360B
  // (e.g. a 410-byte TLS ClientHello -> ~498-byte MPDU) while small control frames passed.
  // It is the shared static g_rxf (see pump_link_once), not a stack array.
  uint8_t f[256];
  uint8_t *const rx = g_rxf;

  // Keep own-MAC valid the whole time so hardware auto-ACK stays on (no retransmit
  // storm). Post-link we DISABLE the HW crypto engine (CTRL0=0) so the MAC passes
  // protected unicast to us raw — no HW-decrypt attempt, no drop — for software CCMP
  // decap, while still auto-ACKing. (Set once on entering DONE.)
  if (g_radio_up) mac_own_bssid();
  // Post-link: HW crypto stays ENABLED (install_hw_key replicated the vendor's
  // connected-STA crypto state) so the MAC hardware-decrypts protected unicast to us
  // and delivers plaintext (handled by the g_hwkey branch).

  // Drain up to N frames per loop() so a burst (e.g. dnsmasq's DHCP retransmits) can't
  // fill the fixed RX ring and drop an inbound SYN/data segment before we service it.
  uint32_t n = 0;
  int drained = 0;
  g_rx_draining = true;
  g_rx_service_us = (uint32_t)esp_timer_get_time();
  while (g_radio_up && drained++ < 32 && (n = link_recv(rx, kRxFrameCap)) > 0) {
  NS_TRACE(g_ns_rx_stamps.reap_us = ns_now_us());
  if (n >= 16 && memcmp(rx + 10, g_bssid, 6) == 0) {
    g_ap_frame = true;
    if (rx[0] == 0x80 && n >= 32 && st == DONE &&
        g_tsfw.on_beacon(g_bssid, rx[26] | (rx[27] << 8) | (rx[28] << 16) | ((uint32_t)rx[29] << 24)))
      g_proof.on_ap_restart();
  }
  bgscan_on_frame(rx, n);  // a background sweep listens to every BSS (wifi_scan.h)
  // Broad DONE-state RX trace: what frames actually reach our ring post-link?
  static uint32_t allf = 0;
  if (st == DONE && n >= 10 && allf < 30) {
    allf++;
    Console().printf("  rx fc=%02x%02x a1=%02x:%02x:%02x len=%u\n", rx[0], rx[1], rx[4], rx[5], rx[6], n);
  }
  // Diagnostic: after we enter FOURWAY, log every frame from the AP addressed to us
  // (any FC), so we can see whether M3 (a data frame) actually reaches our ring.
  static uint32_t apf = 0;
  if (st == FOURWAY && n >= 16 && memcmp(rx + 4, OUR_MAC, 6) == 0 &&
      (memcmp(rx + 10, g_bssid, 6) == 0 || memcmp(rx + 16, g_bssid, 6) == 0)) {
    if (apf++ < 12) Console().printf("  AP->us fc=%02x%02x len=%u\n", rx[0], rx[1], n);
  }
  // Accept frames addressed to us (A1 == our MAC) OR group-addressed (A1 I/G bit set:
  // broadcast/multicast), as long as they come from our AP (A2 == BSSID) — or, for the
  // legacy unicast path, A3 == BSSID. The group-addressed case is essential: a commercial
  // AP returns the DHCP OFFER (and ARPs for our IP, and floods IPv4 multicast) as a
  // BROADCAST data frame with A1 = ff:ff:ff:ff:ff:ff, which the old A1==OUR_MAC-only gate
  // silently dropped before it could reach the GTK decrypt path below — assoc + 4-way OK,
  // DISCOVER ACKed, but the OFFER we requested (broadcast flag, build_dhcp) was thrown away
  // unread. The rig's dnsmasq unicast the OFFER to us, which masked this everywhere.
  bool a1_us = memcmp(rx + 4, OUR_MAC, 6) == 0;
  bool a1_group = (rx[4] & 0x01) != 0;
  if (n >= 24 && (a1_us || a1_group) &&
      (memcmp(rx + 10, g_bssid, 6) == 0 || memcmp(rx + 16, g_bssid, 6) == 0)) {
    g_inc_rx_ms = millis();  // the incident ring's link clocks (incident_ring.h)
    if (rx[0] == 0x80) g_inc_beacon_ms = g_inc_rx_ms;
    if (g_rx_hw_ok) g_inc_rssi = g_rx_rssi;
#if defined(LM_WPA3)
    if (wpa3_rx(rx, n, st, t)) continue;
#endif
    if (rx[0] == 0xb0 && st == AUTH && g_deaf_factory && g_mac_step == lm_join::MacStep::kFactory) {
      // WIFI DEAF (fault injection): this answer "never arrived".
    } else if (rx[0] == 0xb0 && st == AUTH) { // auth resp
      uint16_t status = rx[28] | (rx[29] << 8);
      g_authw.on_auth_response();
      g_improv_scan.on_ap_answered();  // it's on the air: no Improv not-found report
      // An answer from the BSSID latched for THIS SSID proves the AP on the air as well as
      // a sweep match does. Without this, a fresh join whose sweeps all missed the AP (coex,
      // or the gate's WIFI SCANMISS) authed between sweeps on g_latch_known alone, the answer
      // disarmed the Improv report, and when that assoc stalled the join had no auth target
      // left: it sat in AUTH until a sweep heard the AP (improv_fresh_join stored_blind).
      if (g_latch_known && !g_scan_matched) {
        g_scan_matched = true;
        mark_seen();
      }
      if (status == 0) {
        int a = build_assoc(f);
        mgmt_send_acked(f, (uint32_t)a, 3);
        st = ASSOC;
        t = millis();
        g_assocw.start((uint32_t)t);
        Console().printf("[t=%lu] auth ok -> assoc\n", (unsigned long)millis());
      } else {
        static uint32_t arl = 0;
        if (arl++ < 8) Console().printf("[t=%lu] auth refused status=%u\n", (unsigned long)millis(), status);
      }
    } else if (rx[0] == 0x10 && st == ASSOC) { // assoc resp
      uint16_t status = rx[26] | (rx[27] << 8);
      Console().printf("assoc status=%u\n", status);
      if (status == 0) { st = FOURWAY; t = millis(); Console().println("ASSOCIATED -> 4-way"); }
    } else if ((rx[0] == 0xc0 || rx[0] == 0xa0) && st == AUTH) {
      // The AP tearing down (its view of) our old association while we try to re-auth:
      // log it (rate-limited) — it says the AP heard us and dropped the stale station.
      static uint32_t adl = 0;
      if (adl++ < 8)
        Console().printf("[t=%lu] [join] AP %s (reason=%u) while authenticating\n", (unsigned long)millis(),
                      rx[0] == 0xc0 ? "deauth" : "disassoc",
                      (unsigned)((n >= 26) ? (rx[24] | (rx[25] << 8)) : 0));
    } else if ((rx[0] == 0xc0 || rx[0] == 0xa0) && st != AUTH && !ap_drop_ignore(rx, n)) {
      // deauth / disassoc from our AP (one damaged on the air, a reserved reason code, is
      // ignored above: ap_drop.h)
      // The AP dropped us mid-session (missed beacons under heavy FULL-perf render load,
      // an AP inactivity/keepalive timeout, roaming, or RF). Nothing used to handle this:
      // `st` stayed DONE, so TX kept going into the void and RX was dead — we never
      // re-joined, so the board rendered on but was PERMANENTLY UNREACHABLE and never
      // rebooted. This is the fx_bench "board unreachable" wedge, confirmed via a
      // non-resetting serial capture (frames kept logging + PINGs went out but zero
      // replies came back). Re-drive the join from AUTH — the PMK is cached, so
      // re-auth/assoc/4-way is quick — and reset the now-dead lease + TCP/TLS/WS so the
      // server re-listens on the fresh link.
      uint16_t reason = (n >= 26) ? (uint16_t)(rx[24] | (rx[25] << 8)) : 0;
      Console().printf("[t=%lu] *** WiFi %s (reason=%u) — re-joining ***\n",
                    (unsigned long)millis(), rx[0] == 0xc0 ? "DEAUTH" : "DISASSOC", reason);
      if (lm_incident_capture && st == DONE)  // before the sessions are cleared: they're in it
        lm_incident_capture(lm_incident::kWifiLost, rx[0] == 0xc0 ? "deauth" : "disassoc", 0, (uint8_t)reason);
      // Mid-4-way (reason 15 = handshake timeout, 2/23 = an AP that refuses outright):
      // evidence for the wrong-password watch (psk_reject.h). The re-join below is the
      // same either way; a report also tells the Improv central.
      if (st == FOURWAY) psk_reject_act(g_psk_watch.on_session_end(true, (uint32_t)millis()));
      st = AUTH;
      inited = false;
      t = 0;
      g_leased = false;
      g_rx_shed_ok = false;  // no shedding until the next lease (coex_timer_cb)
      g_tcp_started = false;
      if (TLS_SERVER) sessions_clear_all(lm_devlog::kCloseLinkLost, (int32_t)reason);
      else g_s->bio_tx = g_s->bio_rx = 0;
    } else if ((rx[0] & 0x0c) == 0x08 && st == FOURWAY) { // EAPOL data
      const uint8_t *eb; int el = eapol_body(rx, n, &eb);
      if (el > 4) {
        if (!inited) {
          if (!ns_pmk_ready()) {
            // The PMK (PBKDF2 c=4096) is still deriving off the hot path (ns_pmk_step above).
            // Do NOT init the supplicant here — ns_wpa_init would then derive it synchronously and
            // FREEZE the loop ~1.8s, dropping the BLE link mid-join (the rig-2 flake). Skip this
            // M1; the AP retransmits EAPOL-M1 until we answer, by which point the PMK is ready.
            static uint32_t waitlog = 0;
            if (millis() - waitlog > 500) { waitlog = millis();
              Console().printf("[t=%lu] 4-way: PMK deriving, deferring M2 (AP retransmits M1)\n", (unsigned long)millis()); }
            continue;
          }
          uint8_t sn[32]; esp_fill_random(sn, 32);
          ns_wpa_init((const uint8_t *)g_ssid, strlen(g_ssid), (const uint8_t *)g_pass, strlen(g_pass), g_bssid, OUR_MAC, sn);
          inited = true;
        }
        uint8_t e[256]; int elen = el; memcpy(e, eb, elen);
        int exact = 4 + ((e[2] << 8) | e[3]); if (exact > 0 && exact <= elen) elen = exact;
        uint16_t kinfo = (e[5] << 8) | e[6]; // 802.1X(4) + desc_type(1) then key_info BE
        uint32_t dg = ns_wpa_diag(e, elen);
        Console().printf("4-way: diag=%02x (parse=%u mic=%u install=%u ack=%u secure=%u micok=%u)\n",
                      dg & 0xff, dg & 1, (dg >> 1) & 1, (dg >> 2) & 1, (dg >> 3) & 1,
                      (dg >> 4) & 1, (dg >> 5) & 1);
        uint8_t reply[160];
        uint32_t r = ns_wpa_on_eapol(e, elen, reply, sizeof(reply));
        uint32_t code = r >> 16, rl = r & 0xffff;
        Console().printf("4-way: EAPOL %dB key_info=%04x -> code=%u reply=%u\n", elen, kinfo, code, rl);
        if (code == 2 && g_m4_loss) {
          g_m4_loss = false;
          Console().printf("[join] WIFI M4LOSS: not sending message 4\n");
        } else if (code >= 1 && rl > 0) {
          int dl = build_eapol_data(f, reply, rl);
          ns_mac_send(f, dl, 0);
          delayMicroseconds(500);
          static bool once = false;
          if (!once) { once = true; dump_txstat("eapol-good"); } // baseline: this TX succeeds
          for (int k = 0; k < 2; k++) { delay(3); ns_mac_send(f, dl, 0); }
        }
        // M1 (ACK, no MIC) answered with our M2: an AP that keeps re-sending M1 is refusing
        // that M2 — the wrong-password watch (psk_reject.h) may abandon this session
        // (re-drive auth now rather than sit out the AP's M1 retries) or report it.
        if (code == 1 && rl > 0 && (kinfo & 0x0100) == 0 && (kinfo & 0x0080) != 0) {
          // EAPOL-Key body: 802.1X header(4) + descriptor type(1) + key info(2) + key length(2),
          // then the 8-byte big-endian Key Replay Counter (dedups MAC-level M1 duplicates).
          uint64_t replay = 0;
          for (int k = 9; k < 17 && k < elen; k++) replay = (replay << 8) | e[k];
          lm_join::PskRejectWatch::Action pa = g_psk_watch.on_m1_answered((uint32_t)millis(), replay);
          if (pa != lm_join::PskRejectWatch::Action::kNone) {
            psk_reject_act(pa);
            st = AUTH;
            inited = false;
            t = 0;
            continue;
          }
        }
        if (code == 2) g_psk_watch.on_m3();  // the AP took our M2: the password is right
        if (code == 2) {
          st = DONE;
          g_authw.on_joined();  // a later drop without a goodbye: auth unanswered = stale station
          Console().printf("[t=%lu] *** 4-WAY COMPLETE — CCMP KEYS INSTALLED, LINK UP ***\n", (unsigned long)millis());
          install_hw_key(); // program HW slot so auto-ACK + HW decrypt coexist
        }
      }
    } else if ((rx[0] & 0x0c) == 0x08 && !(rx[1] & 0x40) && st == DONE && !g_hwkey &&
               memcmp(rx + 4, OUR_MAC, 6) == 0 && memcmp(rx + 10, g_bssid, 6) == 0) {
      // Data in clear from our AP to us: the AP has no keys yet, so it never got our message
      // 4 and repeats message 3 (hostapd: after 0.1 s, then every 1 s). Unanswered, it ends
      // the session 3 s later (deauth reason 15) and the join starts over.
      const uint8_t *eb;
      const int el = eapol_body(rx, n, &eb);
      if (el > 4) {
        const int exact = 4 + ((eb[2] << 8) | eb[3]);
        uint8_t reply[160];
        const uint32_t rl =
            ns_wpa_on_m3_again(eb, (uint32_t)(exact > 0 && exact <= el ? exact : el), reply, sizeof(reply));
        if (rl > 0) {
          const int dl = build_eapol_data(f, reply, (int)rl);
          for (int k = 0; k < 3; k++) {
            if (k) delay(3);
            ns_mac_send(f, dl, 0);
          }
          Console().printf("[t=%lu] [join] the AP repeated message 3: message 4 sent again\n",
                        (unsigned long)millis());
        }
      }
    } else if ((rx[0] & 0x0c) == 0x08 && (rx[1] & 0x40) && st == DONE) {
      // Protected data frame from the AP: CCMP-decrypt and look for a DHCP reply.
      // The RX frame carries a trailing 4-byte FCS that would corrupt CCMP's MIC
      // (it lives in the last 8 bytes), so trim it before decap.
      uint8_t *const pt = g_rx_pt;  // shared with pump_link_once (never nested)
      // The RX MPDU has no trailing FCS here, so decap over the full length; fall
      // back to an FCS-trimmed length in case a driver variant appends one.
      // The RX hardware pads odd-length MPDUs to even (and some paths append a 4-byte
      // FCS), so frame_len can be 1-4 bytes longer than the real MPDU — which makes CCMP
      // over-read the ciphertext and fail the MIC. Try trimming 0..4 trailing bytes until
      // the MIC validates. (Was: only n and n-4, which missed the odd->even +1 pad.)
      uint32_t pl = 0;
      for (uint32_t trim = 0; trim <= 4 && pl == 0; trim++) {
        if (n > trim + 32) pl = ns_sta_decrypt(rx, n - trim, pt, kRxFrameCap);
      }
      static uint32_t pf = 0;
      if (pf++ < 8)
        Console().printf("  prot AP->us fc=%02x%02x len=%u ccmp@24=[%02x %02x %02x %02x] decrypt=%u\n",
                      rx[0], rx[1], n, rx[24], rx[25], rx[26], rx[27], pl);
      if (pl) note_link_proof();
      note_rx_sa(rx);
      handle_l3(pt, pl);
    } else if ((rx[0] & 0x0c) == 0x08 && !(rx[1] & 0x40) && st == DONE && g_hwkey && n > 32) {
      // HW-decrypted data frame from the AP (Protected bit cleared, CCMP header
      // stripped by hardware): the LLC/SNAP + L3 payload follows the 24-byte header.
      static uint32_t hwf = 0;
      if (hwf++ < 6) Console().printf("  HW-DECRYPTED fc=%02x%02x len=%u llc=[%02x %02x .. %02x %02x]\n",
                                   rx[0], rx[1], n, rx[24], rx[25], rx[30], rx[31]);
      note_link_proof();
      note_rx_sa(rx);
      handle_l3(rx + 24, n - 24);
    }
  }
  } // end RX drain loop
  g_rx_draining = false;
  probe.mark(kSegRx);
  NS_TRACE(if (n == 0) g_ns_rx_stamps.empty_poll_us = ns_now_us());
#if defined(LM_MESH_SPIKE)
  mesh_spike_tick();
#endif
  // Discovery steps aside while a BLE central sets the lamp up (#1360; mesh_disc_pause.h):
  // before the pass, so a paused mesh isn't serviced.
  lm_mesh::discovery_central(improv_ble_central_connected(), improv_ble_phone_used() || any_client());
  lm_mesh::discovery_retry();  // a discovery that found no room tries again (bounded backoff)
  if (g_mesh) lm_mesh::service(st == DONE);
  probe.mark(kSegMesh);

  // Commit WiFi credentials before associating. Two runtime provisioning paths, no baked creds:
  //  (1) BLE Improv — the provisioner writes wifi-settings over GATT (handled below); and
  //  (2) wired serial — the rig writes "PROV <ssid> <pass>\n" to the DUT's USB-serial console
  //      (see just below), the no-BLE HITL path that replaced the old baked rig creds.
  // (Association coexists fine with an active BLE link — the earlier "join timeout" was NOT
  //  coex but blocking Serial.printf wedging loopTask when the port wasn't drained; see
  //  Serial.setTxTimeoutMs(0) in setup. Either association order works now.)
  //
  // Wired provisioning: read the DUT's USB-serial console for a "PROV <ssid> <pass>" line and
  // commit exactly like the BLE take path (re-latch the scan cache, restart the join from AUTH,
  // derive the PMK off the hot path). Reads are non-blocking and independent of the async log
  // drain task's writes, so this can't stall the render loop. Unmatched input is ignored.
  if (PLAYER_MODE) {
    static char pbuf[128];
    static uint8_t plen = 0;
    while (console_available()) {
      int c = console_read();
      if (c < 0) break;
      if (c == '\n' || c == '\r') {
        pbuf[plen] = '\0';
        char *sp;
        if (plen > 5 && strncmp(pbuf, "PROV ", 5) == 0 &&
            (sp = strchr(pbuf + 5, ' ')) != nullptr) {
          *sp = '\0';
          const char *nssid = pbuf + 5, *npass = sp + 1;
          // The network we're already on / already joining (a board that rejoined from
          // its stored creds, then got PROV'd again by a harness) is a no-op: tearing the
          // link down would only re-run auth/4-way/DHCP. The re-received line carries the
          // IP so a provisioner still learns where we are without a fresh lease line.
          // (Wired PROV only — BLE Improv always starts a fresh join, see below.)
          lm_wifi::Provision pa = lm_wifi::on_provision(g_creds_ready, g_leased, g_ssid, g_pass,
                                                        nssid, npass);
          if (pa == lm_wifi::Provision::kKeepJoined) {
            // ... unless the link is dead and that is why they were sent: LinkProof answers
            // below, within milliseconds on a live one.
            g_proof.check((uint32_t)millis());
            g_prov_check = true;
            Console().printf("[t=%lu] [wire] PROV received (ssid=%s) — already joined, checking the link\n",
                          (unsigned long)millis(), nssid);
          } else if (pa == lm_wifi::Provision::kKeepJoining) {
            Console().printf("[t=%lu] [wire] PROV received (ssid=%s) — already joining that "
                          "network, join continues\n", (unsigned long)millis(), nssid);
            // Looking for it less and less often by now: look at once.
            if (st == AUTH && !g_scan_matched && g_scan_sched.armed() && !g_hop.active())
              g_scan_sched.hurry((uint32_t)millis());
          } else {
            strncpy(g_ssid, nssid, sizeof g_ssid - 1);
            strncpy(g_pass, npass, sizeof g_pass - 1);
            g_ssid[sizeof g_ssid - 1] = 0;
            g_pass[sizeof g_pass - 1] = 0;
            g_creds_ready = true;
            g_using_stored = false;
            g_persist.on_committed();  // written to NVS once this network leases
            g_improv_join.forget();    // the next Improv write is fresh, whatever it carries
            g_improv_scan.cancel();    // and owes the Improv central no not-found report
            g_psk_watch.cancel();      // nor a wrong-password one
            g_fallback_pending = false;  // these creds replace any pending fallback
            g_ap_latched = false;  // re-latch THIS SSID's BSSID/channel from the scan cache
            st = AUTH;             // restart the join from AUTH (mirrors the BLE take path)
            inited = false;        // the 4-way re-inits for the new AP / PMK
            drop_link_for_new_network();
            join_target_changed();  // as an Improv write: a fresh auth clock + goodbye (#2215)
            on_provisioned();
            ns_pmk_begin((const uint8_t *)g_ssid, strlen(g_ssid), (const uint8_t *)g_pass,
                         strlen(g_pass));
            Console().printf("[t=%lu] [wire] PROV received (ssid=%s) -> associating\n",
                          (unsigned long)millis(), g_ssid);
          }
#if defined(LM_MESH_SPIKE)
        } else if (plen >= 5 && mesh_spike_console(pbuf)) {
          // mesh spike console (mesh_spike_impl.h; the spike image's MESH commands)
#else
        } else if (plen >= 5 && lm_mesh::console(pbuf)) {
          // the mesh console (mesh_glue.h)
#endif
        } else if (plen >= 6 && strncmp(pbuf, "STALL ", 6) == 0) {
          // STALL <ms>: hold loopTask for that long (fault injection, the telemetry's HITL
          // test, #1424). The render task keeps running; at most 3 s (the task watchdog).
          uint32_t ms = strtoul(pbuf + 6, nullptr, 0);
          if (ms > 3000) ms = 3000;
          Console().printf("[stall] holding loopTask %lu ms\n", (unsigned long)ms);
          const int64_t t0 = esp_timer_get_time();
          while (esp_timer_get_time() - t0 < (int64_t)ms * 1000) {
          }
          Console().printf("[stall] released\n");
        } else if (plen >= 8 && strncasecmp(pbuf, "INCIDENT", 8) == 0 && lm_incident_console) {
          lm_incident_console(pbuf + 8);  // the incident ring (incident.h): LIST | TEST | PANIC
        } else if (plen >= 4 && strncasecmp(pbuf, "MINI", 4) == 0) {
          // The splanc.mini board driver (mini_board.cpp): MINI STATUS / RAIL / PORT / PD ...
          netstack_console_hook(pbuf, plen);
        } else if (plen >= 5 && strncasecmp(pbuf, "kiosk", 5) == 0) {
          // Kiosk mode (kiosk_ffi.rs): "kiosk off" (the recovery path) / "kiosk status".
          netstack_console_hook(pbuf, plen);
        } else if (plen >= 6 && strncasecmp(pbuf, "CLOCK ", 6) == 0) {
          // The wall clock (clock_ffi.rs): CLOCK STATUS / CLOCK RESTART, main.cpp's hook.
          netstack_console_hook(pbuf, plen);
#if defined(LM_MESH_DEVKEY)
        } else if (plen >= 4 && strncasecmp(pbuf, "SAFE", 4) == 0) {
          // Dev images: arm a start fault (main.cpp safe_console, HITL safe_start_gate).
          netstack_console_hook(pbuf, plen);
#endif
        } else if (plen >= 5 && strncasecmp(pbuf, "BOARD", 5) == 0) {
          // Which board this is (board_id.h): BOARD [xiao-c6|default], main.cpp's hook.
          netstack_console_hook(pbuf, plen);
        } else if (plen >= 5 && strncmp(pbuf, "WIFI ", 5) == 0) {
          // Link diagnostics on the console (the HITL wifi_cadence gate drives each
          // recovery path on demand to time the LED output across it):
          //   WIFI MAC     print the station's MAC in use (it may change per boot)
          //   WIFI SCAN    run one background sweep now
          //   WIFI DHCP    drop the lease and re-DISCOVER (the DHCP retry path)
          //   WIFI GIVEUP  re-join on the next MAC of the ladder (alternate, then random)
          //   WIFI DEAF    the next boot ignores auth answers on its factory MAC (an AP
          //                holding a stale station): times the MAC ladder (fast_rejoin)
          //   WIFI M4LOSS  the next boot loses its first message 4 of the key handshake
          //                (fast_rejoin): the AP repeats message 3
          //   WIFI COLD    carry no sequence number into the next boot: with a chip reset,
          //                the bench's stand-in for a power cut (HITL fast_rejoin)
          //   WIFI TXRATE <code>|auto  pin the data TX rate (wifi_phy_rate_t) / adapt (default)
          //   WIFI TXRC           print the rate controller's per-rate table
          //   WIFI TXTRIES <n>    data TX attempts per frame (1-15, default 7)
          //   WIFI DELACK 0|1     delayed TCP ACKs (default on)
          //   WIFI SCANMISS <n>  the next n sweeps hear nothing (0 clears): the HITL
          //                improv_fresh_join gate's "AP not seen by the first sweeps"
          //   WIFI SPOOF ...  (dev image) a deauth / disassoc as if from our AP (HITL ap_drop)
          // Anything else goes to the app's console hook (Wi-Fi policy: WIFI MODE …).
          const char *arg = pbuf + 5;
          uint32_t nowc = (uint32_t)millis();
          if (strcmp(arg, "MAC") == 0) {
            Console().printf("[wifi] mac %02x:%02x:%02x:%02x:%02x:%02x\n", OUR_MAC[0], OUR_MAC[1], OUR_MAC[2],
                             OUR_MAC[3], OUR_MAC[4], OUR_MAC[5]);
          } else if (strcmp(arg, "SCAN") == 0) {
            g_force_sweep = true;
            Console().printf("[t=%lu] [wifi] console: sweep requested\n", (unsigned long)nowc);
          } else if (strcmp(arg, "DHCP") == 0) {
            drop_link_for_new_network();
            Console().printf("[t=%lu] [wifi] console: lease dropped -> re-DISCOVER\n",
                          (unsigned long)nowc);
          } else if (strcmp(arg, "TXRATE auto") == 0) {
            g_tx_rate_fixed = false;
            g_rc.reset();
            g_txr_frames = g_txr_first = g_txr_retried = g_txr_failed = g_txr_nocompl = g_txr_late = 0;
            Console().printf("[t=%lu] [wifi] console: data TX rate adaptive\n", (unsigned long)nowc);
          } else if (strncmp(arg, "TXRATE ", 7) == 0) {
            g_tx_rate = (uint8_t)strtoul(arg + 7, nullptr, 0);
            g_tx_rate_fixed = true;
            g_txr_frames = g_txr_first = g_txr_retried = g_txr_failed = g_txr_nocompl = g_txr_late = 0;
            Console().printf("[t=%lu] [wifi] console: data TX rate code 0x%x\n", (unsigned long)nowc,
                          (unsigned)g_tx_rate);
          } else if (strcmp(arg, "TXRC") == 0) {
            Console().printf("[rc] %s, best %u kb/s\n", g_tx_rate_fixed ? "pinned" : "adaptive",
                          (unsigned)lm_rate::kRates[g_rc.last_best()].kbps);
            for (int i = 0; i < lm_rate::kNumRates; i++)
              Console().printf("[rc]   %5u kb/s  p=%3u.%02u%%  attempts=%u\n",
                            (unsigned)lm_rate::kRates[i].kbps, (unsigned)(g_rc.prob(i) / 100),
                            (unsigned)(g_rc.prob(i) % 100), (unsigned)g_rc.tried(i));
          } else if (strncmp(arg, "DELACK ", 7) == 0) {
            ns_tcp_set_delay_ack(arg[7] == '1' ? 1u : 0u);
            Console().printf("[t=%lu] [wifi] console: delayed ACK %s\n", (unsigned long)nowc,
                          arg[7] == '1' ? "on" : "off");
          } else if (strncmp(arg, "TXTRIES ", 8) == 0) {
            uint32_t n = strtoul(arg + 8, nullptr, 10);
            g_tx_tries = (uint8_t)(n < 1 ? 1 : n > 15 ? 15 : n);
            Console().printf("[t=%lu] [wifi] console: data TX attempts %u\n", (unsigned long)nowc,
                          (unsigned)g_tx_tries);
          } else if (strncmp(arg, "SCANMISS ", 9) == 0) {
            g_scan_blind = (uint32_t)strtoul(arg + 9, nullptr, 10);
            Console().printf("[t=%lu] [wifi] console: the next %lu sweep(s) hear nothing\n",
                          (unsigned long)nowc, (unsigned long)g_scan_blind);
          } else if (strcmp(arg, "M4LOSS") == 0) {
            s_deaf_next_boot = kM4LossMagic;
            Console().printf("[t=%lu] [wifi] console: the next boot loses its first message 4\n", (unsigned long)millis());
          } else if (strcmp(arg, "DEAF") == 0) {
            s_deaf_next_boot = kDeafMagic;
            Console().printf("[t=%lu] [wifi] console: the next boot ignores auth answers to the "
                             "factory MAC\n", (unsigned long)nowc);
#if defined(LM_MESH_DEVKEY)
          } else if (strncmp(arg, "SPOOF ", 6) == 0) {
            // DEV ONLY (HITL ap_drop): WIFI SPOOF deauth|disassoc <mac> <reason>
            // sends one deauth / disassoc to <mac> as if from our AP (A2 = A3 = its BSSID),
            // unicast (the target ACKs it). A reserved reason (0, or past 66) stands for a frame
            // damaged on the air (ap_drop.h, #1793). Unicast only: a group-addressed one would
            // reach every lamp on the rig's AP. And only to a lamp this one hears in its own
            // mesh (ns_mesh_knows_mac: the HITL run's mesh, formed with that run's key), so
            // never to another test's lamp or anyone else's device.
            char kind[10] = {0};
            unsigned m[6] = {0}, reason = 0;
            int got = sscanf(arg + 6, "%9s %x:%x:%x:%x:%x:%x %u", kind, &m[0], &m[1], &m[2], &m[3], &m[4], &m[5],
                             &reason);
            const bool deauth = strcmp(kind, "deauth") == 0, disassoc = strcmp(kind, "disassoc") == 0;
            uint8_t to[6];
            for (int i = 0; i < 6; i++) to[i] = uint8_t(m[i]);
            if (got < 8 || !(deauth || disassoc) || (m[0] & 1) || reason > 0xffff) {
              Console().printf("[t=%lu] [wifi] console: SPOOF deauth|disassoc <unicast mac> <reason>\n",
                               (unsigned long)nowc);
            } else if (!g_mesh || !ns_mesh_knows_mac || !ns_mesh_knows_mac(g_mesh, to)) {
              Console().printf("[t=%lu] [wifi] console: SPOOF refused: %02x:%02x:%02x:%02x:%02x:%02x is no lamp "
                               "this one hears in its mesh\n",
                               (unsigned long)nowc, m[0], m[1], m[2], m[3], m[4], m[5]);
            } else {
              uint8_t f[26] = {uint8_t(deauth ? 0xc0 : 0xa0), 0x00};
              memcpy(f + 4, to, 6);
              memcpy(f + 10, g_bssid, 6);
              memcpy(f + 16, g_bssid, 6);
              f[24] = uint8_t(reason);
              f[25] = uint8_t(reason >> 8);
              // Until the target ACKs it (up to 4 attempts): a frame lost on the air would read
              // as "the lamp ignored a genuine deauth" (ap_drop run 12261731).
              const bool acked = mgmt_send_acked(f, sizeof f, 4);
              Console().printf("[t=%lu] [wifi] console: spoofed %s to %02x:%02x:%02x:%02x:%02x:%02x reason=%u "
                               "submit=1 acked=%u\n",
                               (unsigned long)millis(), kind, m[0], m[1], m[2], m[3], m[4], m[5], reason, acked ? 1u : 0u);
            }
          } else if (strncmp(arg, "TXHOLD ", 7) == 0) {
            uint32_t ms = strtoul(arg + 7, nullptr, 10);
            ms = ms < 1 ? 1 : ms > 60000 ? 60000 : ms;
            txq_dump("hold start");
            txreg(0x600A4C5C) = (txreg(0x600A4C5C) & 0x3fffffffu) | 0xc0000000u;
            g_txhold = true;
            g_txhold_until = nowc + ms;
            Console().printf("[t=%lu] [wifi] console: TX held off the air for %lu ms\n", (unsigned long)nowc,
                             (unsigned long)ms);
          } else if (strncmp(arg, "TXWEDGE", 7) == 0) {
            // A short stall: a null-data frame to the AP (ACK expected) armed on queue 0 while the TX
            // engine is held off the air for <ms> (default 20) inside this call, so nothing
            // else arms meanwhile; then released. Long enough, the MAC's TX timeout fires
            // and leaves the queue as train 336's was (state_a bit 16).
            uint32_t ms = arg[7] == ' ' ? strtoul(arg + 8, nullptr, 10) : 20;
            ms = ms < 1 ? 1 : ms > 5000 ? 5000 : ms;
            uint8_t f[24] = {0x48, 0x01};
            memcpy(f + 4, g_bssid, 6);
            memcpy(f + 10, OUR_MAC, 6);
            memcpy(f + 16, g_bssid, 6);
            txreg(0x600A4C5C) = (txreg(0x600A4C5C) & 0x3fffffffu) | 0xc0000000u;
            ns_mac_send_p2p(f, sizeof f, 0, 0x0B /* 6 Mb/s */, 0x14, 1 /* ACK expected */);
            const int64_t until = esp_timer_get_time() + (int64_t)ms * 1000;
            while (esp_timer_get_time() < until) {
            }
            txreg(0x600A4C5C) = txreg(0x600A4C5C) & 0x3fffffffu;
            delayMicroseconds(500);
            txq_dump("wedge after");
            Console().printf("[t=%lu] [wifi] console: TX wedge %lu ms, timeout=%u\n", (unsigned long)millis(),
                             (unsigned long)ms, (unsigned)((txreg(0x600A4CB0) >> 16) & 1));
          } else if (strcmp(arg, "TXQ") == 0) {
            txq_dump("now");
#endif
          } else if (strcmp(arg, "COLD") == 0) {
            g_seq_cold = true;
            s_seq_carry = 0;
            Console().printf("[t=%lu] [wifi] console: no sequence carry into the next boot\n",
                             (unsigned long)nowc);
          } else if (strcmp(arg, "GIVEUP") == 0) {
            st = AUTH;
            inited = false;
            t = 0;
            drop_link_for_new_network();
            g_force_giveup = true;
            Console().printf("[t=%lu] [wifi] console: re-joining on the next MAC of the ladder\n",
                          (unsigned long)nowc);
          } else {
            netstack_console_hook(pbuf, plen);
          }
        }
        plen = 0;
      } else if (plen < sizeof(pbuf) - 1) {
        pbuf[plen++] = (char)c;
      } else {
        plen = 0;  // oversized line — drop it
      }
    }
  }
  // Log BLE link-state transitions (e.g. 7->6 = central dropped). A drop while leased==0 means the
  // link died mid-join before we could send the Improv redirect — the failure the PMK-off-the-hot-
  // path + coex duty-cycle defend against; low-noise telemetry (fires only on change, not per loop).
  {
    static uint32_t diag_last_state = 999;
    uint32_t st_now = ns_ble_state();
    if (st_now != diag_last_state) {
      // disc=0x.. : the HCI reason of the last disconnect (0x08 supervision timeout,
      // 0x13 central closed, 0x22 LL response timeout, 0x28 instant passed).
      Console().printf("[t=%lu] [ble] link state=%lu connected=%d leased=%d disc=0x%02lx\n",
                    (unsigned long)millis(), (unsigned long)st_now,
                    improv_ble_central_connected(), g_leased ? 1 : 0,
                    (unsigned long)ns_ble_last_disc_reason());
      diag_last_state = st_now;
    }
  }
  {
    uint32_t ack_ms;
    if (improv_ble_take_notify_ack_ms(&ack_ms)) {  // HITL metric: send -> central has it
      Console().printf("[t=%lu] [ble] improv notify acked in %lu ms\n", (unsigned long)millis(),
                    (unsigned long)ack_ms);
      g_reject_report_ms = 0;  // the central has the wrong-password report: join again
    }
    // The link's connection interval as the central applied it (the coex windows' period).
    static uint32_t iv_last = 0;
    uint32_t iv = improv_ble_conn_interval();
    if (iv != iv_last) {
      if (iv)
        Console().printf("[t=%lu] [ble] conn interval %lu units (%lu us)\n", (unsigned long)millis(),
                      (unsigned long)iv, (unsigned long)iv * 1250);
      iv_last = iv;
    }
    // The link's supervision timeout as the central applied it (connect, or a request).
    static uint32_t sup_last = 0;
    uint32_t sup = ns_ble_supervision_10ms();
    if (sup != sup_last) {
      if (sup)
        Console().printf("[t=%lu] [ble] supervision timeout %lu ms\n", (unsigned long)millis(),
                      (unsigned long)sup * 10);
      sup_last = sup;
    }
  }
  if (g_reject_report_ms && (!improv_ble_central_connected() ||
                             (uint32_t)millis() - g_reject_report_ms >= kRejectReportHoldMs))
    g_reject_report_ms = 0;
  if (!PLAYER_MODE) g_creds_ready = true;  // non-player transport demo associates immediately
  // As soon as the SSID is committed, latch the AP's real BSSID + channel from the scan
  // cache (once) BEFORE the first auth — so auth/assoc go out on the right channel to the
  // right BSS on ANY rig, not just the baked rig-3 default.
  if (g_creds_ready && !g_ap_latched && g_radio_up) {
    bgscan_cancel();  // new credentials: a sweep for the old SSID is moot
    scan_latch_ap();
    g_ap_latched = true;
  }
  // Persist freshly provisioned credentials once they have leased (never on receipt, so a
  // mistyped passphrase is never stored) and the provisioning central has left — or after
  // a grace window — so the NVS write can't land inside the BLE redirect exchange. This is
  // what lets a reboot or a firmware update (no erase) rejoin on its own (wifi_creds.h).
  if (g_persist.due(improv_ble_central_connected(), (uint32_t)millis())) {
    bool ok = lm_store_wifi_credentials(g_ssid, g_pass);
    g_persist.on_written(ok, (uint32_t)millis());
    if (ok)
      Console().printf("[t=%lu] [wifi] credentials stored (ssid=%s)\n", (unsigned long)millis(), g_ssid);
    else
      Console().printf("[t=%lu] [wifi] storing credentials FAILED (ssid=%s) — will retry\n",
                    (unsigned long)millis(), g_ssid);
  }
  // The committed network isn't reachable where we last looked: missing from the boot scan
  // (the router still booting after a power cut), or a latched AP that stopped answering
  // auth (rebooted onto another channel/BSSID, or gone). Find it again IN PLACE with a
  // background sweep on a 5 s -> 60 s backoff, forever — never esp_restart: the effect
  // keeps rendering, BLE Improv + the wired PROV console stay up the whole time, and a
  // match re-latches the AP and restarts the join, so the board rejoins on its own as soon
  // as the AP is back (wifi_scan.h). Also in the OTA loader (same transport).
  if (g_ap_latched) {
    uint32_t now_ms = (uint32_t)millis();
    // (A lease only counts once past AUTH: re-authenticating means we hold no link.)
    // While an Improv fresh join's report is armed, its own retries (kImprovRescanGapMs
    // apart) are the only sweeps: the background schedule on top roughly doubled the
    // sweep duty (a channel hop every 120 ms) for the whole ~30 s window with the BLE
    // central connected, and a rig central lost its link mid-window (CI, PR #411).
    bool wanted = autonomous(now_ms) && !g_improv_scan.armed() &&
                  lm_wifi_scan::scan_wanted(g_creds_ready, st == AUTH, g_leased && st != AUTH,
                                            g_scan_matched, g_authw.waited_ms(now_ms));
    // Improv fresh join: retry the sweep a few seconds apart before reporting the SSID
    // not found (a hotspot that beacons slowly), while the join is still waiting on it.
    // Nothing to auth to while a central waits: spread the sweeps (wifi_scan.h); past
    // kImprovSweeps misses short of the floor, back to the short gap so the report is
    // never pushed a whole slow gap later.
    uint32_t retry_gap = (!g_latch_known && improv_ble_central_connected() &&
                          g_improv_scan.misses() < lm_wifi_scan::kImprovSweeps)
                             ? lm_wifi_scan::kImprovRescanSlowGapMs
                             : lm_wifi_scan::kImprovRescanGapMs;
    if (!g_hop.active() && g_radio_up && !g_silent && st == AUTH && !g_scan_matched &&
        g_improv_scan.take_retry(now_ms, retry_gap)) {
      g_force_sweep = true;
      Console().printf("[t=%lu] [ble] \"%s\" not seen yet — Improv retry sweep %lu (%lu s into "
                    "the join; reported unreachable after %lu s)%s\n", (unsigned long)now_ms,
                    g_ssid, (unsigned long)(g_improv_scan.misses() + 1),
                    (unsigned long)((now_ms - g_improv_scan.started_ms()) / 1000),
                    (unsigned long)(lm_wifi_scan::kImprovReportMs / 1000),
                    g_latch_known ? "; auth to the latched BSSID continues between sweeps" : "");
    }
    bool forced = g_force_sweep && !g_hop.active() && g_radio_up && !g_silent;
    g_force_sweep = false;
    if (!wanted) g_boot_scan_missed = false;  // joined, leased or Improv: nothing to rush
    uint32_t first_gap = lm_wifi_scan::first_scan_gap_ms(
        lm_wifi_scan::policy_delay_ms(g_policy, 0, unseen_s()), g_boot_scan_missed);
    if (forced || (!g_hop.active() && g_scan_sched.due(wanted, now_ms, first_gap))) {
      g_rx_shed_ok = false;  // the sweep wants every beacon (before its first hop)
      g_hop.start();
      g_coex_wifi_idle = false;  // the sweep needs the radio from its first hop
      g_sweep_forced = forced;
      g_boot_scan_missed = false;
      // (A forced sweep is the Improv fresh join's live scan, its retries, or the console's
      // WIFI SCAN — not a verdict on the AP: the old label called the fresh join's first
      // sweep "not answering auth" before a single auth had gone out.)
      Console().printf("[t=%lu] [wifi] \"%s\" %s — background scan %u (effect keeps running)\n",
                    (unsigned long)now_ms, g_ssid,
                    forced                 ? "forced sweep"
                    : g_scan_matched       ? "not answering auth"
                                           : "not in the last scan",
                    (unsigned)(g_scan_sched.attempt() + 1));
    }
    uint8_t ch = 0;
    lm_wifi_scan::ChannelHop::Step hs = g_hop.step(now_ms, &ch);
    if (hs == lm_wifi_scan::ChannelHop::Step::kTune) {
      bgscan_tune(ch);
    } else if (hs == lm_wifi_scan::ChannelHop::Step::kDone && g_sweep_forced && st != AUTH) {
      // A diagnostic sweep while associated: report, change nothing about the link.
      if (g_scan_blind) g_scan_blind--;
      Console().printf("[t=%lu] [wifi] background scan (forced): \"%s\" %s\n", (unsigned long)now_ms,
                    g_ssid, g_hop.found() ? "seen" : "not seen");
      esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);
    } else if (hs == lm_wifi_scan::ChannelHop::Step::kDone) {
      if (g_scan_blind) g_scan_blind--;
      if (!g_sweep_forced) {
        g_scan_sched.on_scan_done(
            now_ms, g_apback.scan_gap(lm_wifi_scan::policy_delay_ms(
                        g_policy, g_scan_sched.attempt() + 1, unseen_s(), &g_scan_decayed)));
      }
      if (g_hop.found()) {
        const uint8_t *b = g_hop.found_bssid();
        uint8_t fch = g_hop.found_chan();
        bool moved = memcmp(b, g_bssid, 6) != 0 || fch != g_chan;
        scan_cache_put(g_ssid, b, fch);
        memcpy(g_bssid, b, 6);
        g_chan = fch;
        g_scan_matched = true;
        g_latch_known = true;
        mark_seen();
        mac_own_bssid();
        if (moved) join_target_changed();  // a new AP/channel: its own clock + goodbye
        Console().printf("[t=%lu] [wifi] background scan found \"%s\" bssid=%02x:%02x:%02x:%02x:%02x:%02x "
                      "ch=%u%s — joining\n", (unsigned long)now_ms, g_ssid, g_bssid[0], g_bssid[1],
                      g_bssid[2], g_bssid[3], g_bssid[4], g_bssid[5], g_chan,
                      moved ? "" : " (unchanged)");
      } else {
        g_scan_matched = false;
        Console().printf("[t=%lu] [wifi] background scan: \"%s\" not found; next in %lu s%s (BLE "
                      "Improv stays up to re-provision)\n", (unsigned long)now_ms, g_ssid,
                      g_scan_sched.armed()
                          ? (unsigned long)((g_scan_sched.next_ms() - now_ms) / 1000)
                          : (unsigned long)(lm_wifi_scan::policy_delay_ms(g_policy, 0, unseen_s()) / 1000),
                      g_scan_decayed ? " (decayed: network unseen for a long time)" : "");
      }
      bool improv_was_armed = g_improv_scan.armed();
      lm_wifi_scan::ImprovScanReport::Action ia = g_improv_scan.on_sweep_done(g_hop.found(), now_ms);
      // The Improv fresh join's first sweep missed an SSID we know nothing about (no BSSID
      // to auth to): the central now waits ~30 s through more sweeps with nothing else on
      // the link. Measured on rig-2, BLE connection events go unserviced in stretches that
      // start around a sweep's channel switches and can outlast the 6 s supervision timeout
      // even with the radio handed to BLE between sweeps (coex_timer_cb) — the link then
      // dies and the not-found report below goes nowhere. Ask the central for a longer
      // timeout for this wait, while the link is fresh and Wi-Fi idle (the LL update's
      // instant lands in the gap before the next sweep); the report puts 6 s back. A central
      // that declines (iOS caps it at 6 s) keeps its parameters.
      if (improv_was_armed && g_improv_scan.armed() && g_improv_scan.misses() == 1 &&
          !g_latch_known)
        improv_supervision(kImprovWaitSupervisionMs);  // (asked at SendWifi: a no-op then)
      if (ia == lm_wifi_scan::ImprovScanReport::Action::kReportNotFound) {
        // Tell the provisioning app instead of letting it time out on "waiting for the
        // device to join": Improv error UNABLE_TO_CONNECT (state back to AUTHORIZED, so
        // it can re-send). The creds stay committed and the background rescan goes on —
        // the board still joins if the AP appears, and that lease clears the error.
        improv_ble_set_join_error(IMPROV_JOIN_FAILURE_NOT_FOUND);
        improv_supervision(kBleSupervisionMs);  // queued behind the error
        g_improv_join.forget();  // the app's retry SendWifi is a fresh join, never a ride
        Console().printf("[t=%lu] [ble] \"%s\" not found in %lu sweeps over %lu s (directed probe "
                      "incl.) — Improv error UNABLE_TO_CONNECT; creds kept, background rescan "
                      "continues\n", (unsigned long)now_ms, g_ssid,
                      (unsigned long)g_improv_scan.misses(),
                      (unsigned long)((now_ms - g_improv_scan.started_ms()) / 1000));
      }
      esp_wifi_set_channel(g_chan, WIFI_SECOND_CHAN_NONE);  // back on the join channel
    }
  }
  // Kick the state machine: (re)send auth periodically until associated (once creds committed AND
  // the PMK is derived). Gating on ns_pmk_ready() sequences the ~1.8s PBKDF2 (pure CPU, radio
  // yielded to BLE by coex_update) BEFORE the WiFi-active join, so the join is short + the 4-way's
  // first EAPOL finds the PMK ready (immediate M2) — the link isn't dragged through a long join.
  // Only toward an AP a scan actually saw (g_scan_matched): with no match g_bssid is
  // whatever the previous network left there — auth to that AP got answered, the assoc for
  // the new SSID then stalled, and the AUTH<->ASSOC churn kept the background rescan from
  // ever coming due. The rescan finds the AP and sets the match. Not while a sweep has the
  // radio on another channel either.
  // Exception: an Improv fresh join still looking for its AP (g_improv_scan armed) keeps
  // authenticating toward the BSSID latched for THIS SSID (scan cache / an earlier sweep —
  // never a previous network's) between its sweeps. A sweep can miss an AP that is there:
  // on the iOS bench, with the iPhone holding the BLE link, every sweep for ~8 s missed the
  // AP the board had been leased on a second earlier, the join never sent an auth, and the
  // app got UNABLE_TO_CONNECT. An auth answer proves the AP and disarms the report.
  bool auth_target = g_scan_matched || (g_improv_scan.armed() && g_latch_known);
  // Nothing for WiFi to send or hear until the next sweep: hand the radio to BLE (coex_timer_cb).
  g_rx_shed_ok = g_radio_up && !g_silent && g_leased && !g_hop.active();
  // A wrong-password report waiting for the central (g_reject_report_ms): no auth, so
  // Wi-Fi is idle and BLE has the radio until it is delivered.
  const bool may_auth = g_creds_ready && auth_target && autonomous((uint32_t)millis()) &&
                        !g_reject_report_ms;
  g_coex_wifi_idle = st == AUTH && !g_hop.active() && !may_auth;
#if defined(LM_WPA3)
  wpa3_tick(st, t);
  static St w3_was = AUTH;
  const uint32_t w3 = st == AUTH && may_auth && !g_hop.active() ? wpa3_poll(w3_was != AUTH) : 1;
  // Where WPA2 comes next, an unanswered WPA3 try says nothing about our MAC: only the WPA2
  // tries count for the ladder below, or a network with broken WPA3 would cost the lamp its
  // address.
  const bool w3_mixed = w3 >> 16 && (ns_wpa3_verdict() >> 30 & 1);
  if (st != AUTH || (may_auth && !g_hop.active())) w3_was = st;
#else
  constexpr uint32_t w3 = 1;
  constexpr bool w3_mixed = false;
#endif
  const bool sae = w3 >> 16;  // a WPA3 frame is waiting at g_txf + 24
  if (st == AUTH && may_auth && !g_hop.active() && (sae || (w3 == 1 && ns_pmk_ready() && millis() - t > 200))) {
    uint32_t now_ms = (uint32_t)millis();
    // The MAC ladder (join_guard.h): factory, then the device's alternate, then random. A
    // random MAC is new to every AP: nothing stale to say goodbye to or to fall back from.
    const bool ladder = !lm_sta_mac::random_mac_is_build_default() &&
                        g_mac_step != lm_join::MacStep::kRandom;
    const bool resend = g_goodbye_sent && g_authw.resend_due(now_ms);
    if (ladder && (!g_goodbye_sent || resend)) {
      // Goodbye for any association the AP still holds for this MAC (a reset never sends
      // one): disassoc + deauth. On a re-send, first jump the sequence counter (half the
      // space, then quarters) past any number the AP considers already seen.
      if (resend) ns_mac_set_tx_seq(lm_join::jumped((uint16_t)ns_mac_tx_seq(), g_seq_jumps++));
      const unsigned seq = (unsigned)ns_mac_tx_seq();
      const int acked = send_goodbye();
      if (!g_goodbye_sent) {
        Console().printf("[t=%lu] deauth sent to clear any stale association for our MAC "
                         "(seq %u, %d/2 ACKed)\n", (unsigned long)now_ms, seq, acked);
      } else {
        Console().printf("[t=%lu] [join] no auth response after %lu tries (%lu ms, %lu ACKed by "
                         "the AP) — re-sending disassoc+deauth, seq -> %u (%d/2 ACKed)\n",
                         (unsigned long)now_ms, (unsigned long)g_authw.tries(),
                         (unsigned long)g_authw.waited_ms(now_ms), (unsigned long)g_authw.acked(),
                         seq, acked);
      }
      g_goodbye_sent = true;
    }
    // Only when a scan actually saw the AP: an absent AP (powered off, still booting) isn't
    // ignoring our MAC, so it must not cost the board its stable MAC/IP once it is back.
    const lm_join::MacStep step0 = g_mac_step;
    if (ladder && !w3_mixed && g_scan_matched && (g_force_giveup || g_authw.fall_back(now_ms))) {
      g_force_giveup = false;
      const uint32_t waited = g_authw.waited_ms(now_ms);
      const uint32_t tries = g_authw.tries(), acked = g_authw.acked();
      // This AP won't talk to this MAC (it is still holding a stale station for it): the
      // next rung. The alternate MAC is stable, so the AP's DHCP gives it its own lease back.
      g_mac_step = lm_join::next_step(g_mac_step);
      if (g_mac_step == lm_join::MacStep::kAlternate) {
        lm_join::alternate_mac(g_factory_mac, OUR_MAC);
      } else {
        uint8_t rnd[4];
        esp_fill_random(rnd, 4);
        lm_sta_mac::random_mac(rnd, OUR_MAC);
      }
      mac_own_bssid();
      g_authw.new_mac();
      g_goodbye_sent = false;  // the new MAC's own goodbye: a previous boot may have ended on it
      g_seq_jumps = 0;
      Console().printf("[t=%lu] [join] no auth response for %lu ms (%lu tries, %lu ACKed by the AP) "
                       "— switching to %s MAC %02x:%02x:%02x:%02x:%02x:%02x for this boot\n",
                       (unsigned long)now_ms, (unsigned long)waited, (unsigned long)tries,
                       (unsigned long)acked, lm_join::step_name(g_mac_step), OUR_MAC[0],
                       OUR_MAC[1], OUR_MAC[2], OUR_MAC[3], OUR_MAC[4], OUR_MAC[5]);
    }
    // ACK-expected, one attempt (re-sent every 200 ms anyway): the count says whether an
    // unanswered auth reached the AP at all.
    t = millis();
#if defined(LM_WPA3)
    const bool auth_acked = sae ? g_mac_step == step0 && wpa3_send_auth(w3 & 0xffff)  // (else it is for the old MAC)
                                : mgmt_send_acked(f, (uint32_t)build_auth(f), 1);
#else
    int a = build_auth(f);
    const bool auth_acked = mgmt_send_acked(f, (uint32_t)a, 1);
#endif
    if (!w3_mixed) g_authw.on_auth_sent(now_ms, auth_acked);
    (void)step0;
  }

  // Join watchdog: auth is re-sent every 200ms above. A lost Association Request/Response
  // (seen on the Mac Internet Sharing AP: "auth ok -> assoc" then silence) or a stalled
  // 4-way used to park the join in ASSOC/FOURWAY forever. The Association Request is
  // re-sent each second, up to three (join_guard.h AssocWatch: restarting from auth after
  // one second, with its disassoc + deauth, kept tearing down an association a slow AP was
  // still building); then, as for a stalled 4-way, re-drive the join from AUTH (the PMK is
  // cached, so it's quick).
  bool assoc_stalled = false;
  if (st == ASSOC) {
    const lm_join::AssocWatch::Action aa = g_assocw.poll((uint32_t)millis());
    assoc_stalled = aa == lm_join::AssocWatch::Action::kRestart;
    if (aa == lm_join::AssocWatch::Action::kResend) {
      int a = build_assoc(f);
      const bool acked = mgmt_send_acked(f, (uint32_t)a, 3);
      Console().printf("[t=%lu] [join] no association response in %lu ms — re-sending (%lu/%lu%s)\n",
                       (unsigned long)millis(), (unsigned long)lm_join::kAssocResendMs,
                       (unsigned long)g_assocw.tries(), (unsigned long)lm_join::kAssocTries,
                       acked ? "" : ", not ACKed");
    }
  }
  if (assoc_stalled || (st == FOURWAY && millis() - t > 4000)) {
    Console().printf("[t=%lu] join stalled in %s — re-joining from auth\n", (unsigned long)millis(),
                  st == ASSOC ? "assoc" : "4-way");
    if (st == FOURWAY) psk_reject_act(g_psk_watch.on_session_end(false, (uint32_t)millis()));
    st = AUTH;
    inited = false;
    t = 0;
  }
  // An AP that vanished without a deauth (join_guard.h ApWatch): ask it, then look for the
  // network again as for one the last scan didn't see, whatever address it comes back with.
  {
    const uint32_t now_ms = (uint32_t)millis();
    const bool heard = ns_mac_ap_heard() || g_ap_frame;
    g_ap_frame = false;
    const lm_join::ApWatch::Action wa =
        g_apw.poll(now_ms, st == DONE && g_radio_up && !g_silent && !g_hop.active(), heard);
    if (wa == lm_join::ApWatch::Action::kAsk) {
      memset(f, 0, 24);
      f[0] = 0x48;  // Null (no data), ToDS
      f[1] = 0x01;
      memcpy(f + 4, g_bssid, 6);
      memcpy(f + 10, OUR_MAC, 6);
      memcpy(f + 16, g_bssid, 6);
      if (mgmt_send_acked(f, 24, 1)) g_apw.on_answer();
    } else if (wa == lm_join::ApWatch::Action::kLost) {
      Console().printf("[t=%lu] *** WiFi SILENT: nothing from the AP for %lu ms — looking for \"%s\" ***\n",
                       (unsigned long)now_ms, (unsigned long)g_apw.quiet_ms(now_ms), g_ssid);
      if (lm_incident_capture) lm_incident_capture(lm_incident::kWifiLost, "silent", 0, 0);
      st = AUTH;
      inited = false;
      t = 0;
      g_scan_matched = false;
      drop_link_for_new_network();
      g_apback.on_lost(now_ms);
    }
    if (g_apback.poll(now_ms, st == AUTH && !g_scan_matched && g_scan_sched.armed() && !g_hop.active(),
                      st == DONE, heard)) {
      Console().printf("[t=%lu] [wifi] the lost AP is heard again: scanning now\n", (unsigned long)now_ms);
      g_scan_sched.hurry(now_ms);
    }
    // An AP that is there but may have forgotten us (LinkProof): ask the router through it,
    // then join again, at the address it still beacons with.
    const uint32_t tsf = ns_mac_ap_tsf();
    if (st != DONE) {
      g_tsfw.reset();
    } else if (tsf && g_tsfw.on_beacon(g_bssid, tsf)) {
      g_proof.on_ap_restart();
    }
    const lm_join::LinkProof::Action pa =
        g_proof.poll(now_ms, st == DONE && g_leased, g_radio_up && !g_silent && !g_hop.active(),
                     g_router_known && g_router_mac_ok);
    if (pa == lm_join::LinkProof::Action::kAsk) {
      send_arp_request(g_router_ip, g_router_mac);
    } else if (pa == lm_join::LinkProof::Action::kLost) {
      Console().printf("[t=%lu] *** WiFi STALE: the AP no longer passes our frames on (%lu ms) — re-joining ***\n",
                       (unsigned long)now_ms, (unsigned long)g_proof.quiet_ms(now_ms));
      if (lm_incident_capture) lm_incident_capture(lm_incident::kWifiLost, "stale", 0, 0);
      st = AUTH;
      inited = false;
      t = 0;
      drop_link_for_new_network();
    }
    if (g_prov_check && !g_proof.checking()) {
      g_prov_check = false;
      if (st == DONE && g_leased)
        Console().printf("[t=%lu] [wire] PROV (ssid=%s) — the link works, kept; "
                      "PROV re-received at IP %u.%u.%u.%u\n", (unsigned long)now_ms, g_ssid,
                      g_offer_ip[0], g_offer_ip[1], g_offer_ip[2], g_offer_ip[3]);
    }
  }
  // Stream out any send-window segments the just-processed ACKs now allow (the send
  // window pipelines many segments in flight rather than one-per-RTT).
  probe.mark(kSegJoin);
  tcp_pump_all();
  // TCP retransmission is the STACK's job: ns_tcp owns its RTO and ns_tcp_tick(now) emits a
  // retransmit when it fires. The app just provides the clock + carries the bytes — a
  // correctness backstop for genuine loss, not something the app should hand-roll.
  tcp_tick_all();
  probe.mark(kSegTcp);
  // BLE Improv: the harness writes wifi-settings over GATT. Commit those creds + START
  // associating, then answer with the redirect URL once leased (Improv result FIRST, then
  // PROVISIONED — spec order) so a no-override e2e completes its provisioning phase.
  if (PLAYER_MODE) {
    static bool ble_creds_pending = false;
    static uint32_t redirect_first_ms = 0, redirect_last_ms = 0;
    if (g_fallback_pending) {  // (before the take below: a SendWifi in the same pass wins)
      g_fallback_pending = false;
      ble_creds_pending = false;  // the old network's lease answers no redirect
      fall_back_to_last_good((uint32_t)millis());
      st = AUTH;
      inited = false;
      t = 0;
    }
    // Improv Identify (the connect picker's Blink): a brief blink on every output.
    if (improv_ble_take_identify()) player_identify_start();
    char s[33], p[65];
    if (improv_ble_take_credentials(s, sizeof s, p, sizeof p)) {
      // The user's rule: a Wi-Fi join triggered through Improv is ALWAYS fresh — scan and
      // join right then — even for the network the board is already on, or already joining
      // from its stored creds. (Waiting on that stored join left the Improv central to time
      // out: the join runs on the background rescan backoff, 5 s up to 60 s, and may be
      // aimed at a cached BSSID/channel a phone hotspot has since moved off.) A duplicate
      // SendWifi therefore drops an in-flight WSS session — the accepted trade-off. The only
      // exception (wifi_creds.h ImprovJoin): the same creds re-sent within
      // kImprovCoalesceMs of the fresh join they would restart ride it, so a central that
      // missed the result and re-sends in a burst can't restart the join forever — that
      // join still reaches its lease and answers the redirect below.
      uint32_t now_ms = (uint32_t)millis();
      bool same_creds = g_creds_ready && lm_wifi::same(g_ssid, g_pass, s, p);
      lm_wifi::ImprovProvision pa =
          g_improv_join.on_receive(g_creds_ready, g_ssid, g_pass, s, p, now_ms);
      if (pa == lm_wifi::ImprovProvision::kRideFreshJoin) {
        redirect_first_ms = 0;  // re-arm the resend window so the central gets another redirect
        redirect_last_ms = 0;
        ble_creds_pending = true;
        if (!g_leased) improv_ble_set_state(IMPROV_STATE_PROVISIONING);
        Console().printf("[t=%lu] [ble] wifi-settings re-received (ssid=%s) — riding the fresh join "
                      "started %lu ms ago (%s)\n", (unsigned long)now_ms, s,
                      (unsigned long)(now_ms - g_improv_join.started_ms()),
                      g_leased ? "leased: re-answering redirect" : "still joining");
      } else {
        // Tear down the association we hold (or are building): disassoc + deauth to the AP
        // we're latched to, so it drops us before the new auth (same AP or not).
        bool was_linked = st != AUTH;
        if (g_ap_latched && was_linked) leave_ap("(new credentials)");
        strncpy(g_ssid, s, sizeof g_ssid - 1);
        strncpy(g_pass, p, sizeof g_pass - 1);
        g_ssid[sizeof g_ssid - 1] = 0;
        g_pass[sizeof g_pass - 1] = 0;
        g_creds_ready = true;  // trigger association with the provisioner's creds
        g_using_stored = false;
        g_persist.on_committed();  // written to NVS once this network leases
        // The provisioned SSID may differ from an AP we already latched — most often the
        // baked-cred fallback fired first (its 45s grace elapsed while the central was still
        // connecting) and latched hitl-rig-3. g_ap_latched is a one-shot, so without this the
        // radio stays aimed at the OLD BSSID/channel and the real network is never attempted.
        // Re-latch the scan cache for THIS SSID and restart the join from AUTH.
        g_ap_latched = false;
        st = AUTH;
        inited = false;  // the 4-way re-inits for the new AP / PMK
        drop_link_for_new_network();
        on_provisioned();
        // Scan NOW, whatever the cache says: the cached BSSID/channel may be stale (a phone
        // hotspot picks its channel each time it starts). The forced sweep runs on the next
        // pass right after the latch, holding the auth until it lands; the reset schedule
        // means a miss rescans on the backoff's FIRST step (5 s), not wherever the stored
        // join's backoff had reached (up to 60 s).
        g_scan_sched.due(false, 0);  // disarm + reset the backoff
        g_force_sweep = true;
        g_improv_scan.on_fresh_join(now_ms);  // an SSID no sweep sees is reported (wifi_scan.h)
        g_psk_watch.on_fresh_join(now_ms);    // so is a password the AP rejects (psk_reject.h)
        join_target_changed();  // a fresh join: a fresh unanswered-auth clock + goodbye
        // Start deriving the PMK NOW (off the hot path), overlapped with auth/assoc, so it's
        // ready by the 4-way and we never freeze the loop (which would drop the BLE link
        // mid-join). Same creds as committed: the PMK (derived, or deriving) is already theirs.
        if (!same_creds)
          ns_pmk_begin((const uint8_t *)g_ssid, strlen(g_ssid), (const uint8_t *)g_pass,
                       strlen(g_pass));
        ble_creds_pending = true;
        redirect_first_ms = 0;  // the redirect goes out on THIS join's lease
        redirect_last_ms = 0;
        improv_ble_set_state(IMPROV_STATE_PROVISIONING);
        // The join ahead can starve BLE past 6 s (kImprovWaitSupervisionMs): ask for the
        // longer timeout now, while the link is live (this write just arrived) and the
        // PMK derive hands BLE most of the radio. A failure report or the redirect puts
        // 6 s back.
        improv_supervision(kImprovWaitSupervisionMs);
        g_reject_report_ms = 0;
        Console().printf("[t=%lu] [ble] wifi-settings received (ssid=%s%s) -> fresh join: %sscan "
                      "now, associating + PROVISIONING\n", (unsigned long)now_ms, s,
                      same_creds ? ", same as committed" : "",
                      was_linked ? "link dropped, " : "");
      }
    }
    // Send the Provisioned redirect on first lease, then RE-SEND it a few times/sec while the
    // central is still connected. On a marginal BLE link the single post-join notification is
    // often dropped even though the join SUCCEEDED — e.g. rig-2's RTL8851BU BT dongle, whose
    // reception the C6's now-active WiFi interferes with (verified: 4/5 provisions there reached
    // DHCP-lease + sent the redirect, but the central never saw STATE 04; rig-3's onboard BT is
    // reliable). Re-advertising for a short window gives the central many chances to catch one
    // copy; it stops once the central disconnects (it got it). Harmless on a good link — the
    // provisioner completes on the first copy and drops the link.
    // (Either report: the not-found one or the wrong-password one. Both run, so a lease
    // after both — not possible today: an answered auth disarms the not-found watch — still
    // clears each once.)
    bool cleared_psk = g_leased && g_psk_watch.take_clear_on_lease();
    if (g_leased && (g_improv_scan.take_clear_on_lease() | cleared_psk)) {
      // The AP showed up after we reported it not found: clear the Improv error. With the
      // central still connected the redirect below does it (PROVISIONED + result); with
      // it gone, set the same state now so a central that reconnects reads success.
      Console().printf("[t=%lu] [ble] \"%s\" joined after a failure report — clearing the "
                    "Improv error\n", (unsigned long)millis(), g_ssid);
      if (!improv_ble_central_connected()) {
        char url[40];
        snprintf(url, sizeof url, "http://%u.%u.%u.%u/", g_offer_ip[0], g_offer_ip[1],
                 g_offer_ip[2], g_offer_ip[3]);
        improv_ble_send_redirect(url);
        improv_ble_set_state(IMPROV_STATE_PROVISIONED);
      }
    }
    // The central the redirect went to has left: the next central is a new session (it may
    // be about to send OTHER credentials) and must not read this join's PROVISIONED + result
    // before it writes (the gate's absent phase, connecting inside the 12 s window, read a
    // stale success). A central that re-sends these creds rides the join and is answered
    // again; one that dropped before any redirect went out (redirect_last_ms 0) still is.
    if (ble_creds_pending && redirect_last_ms != 0 && !improv_ble_central_connected())
      ble_creds_pending = false;
    if (ble_creds_pending && g_leased && improv_ble_central_connected()) {
      uint32_t now = millis();
      if (redirect_first_ms == 0) redirect_first_ms = now;
      // Re-sent only once the previous copy is LL-acked (wifi_creds.h redirect_send_due):
      // a blind re-send into a link the central has silently left drained the DMA heap.
      if (lm_wifi::redirect_send_due(redirect_first_ms, redirect_last_ms, now,
                                     improv_ble_notify_hold(now, UINT32_MAX))) {
        char url[40];
        snprintf(url, sizeof url, "http://%u.%u.%u.%u/", g_offer_ip[0], g_offer_ip[1],
                 g_offer_ip[2], g_offer_ip[3]);
        improv_ble_send_redirect(url);
        improv_ble_set_state(IMPROV_STATE_PROVISIONED);
        if (redirect_last_ms == 0) {
          Console().printf("[t=%lu] [ble] PROVISIONED -> redirect %s (retrying until central acks)\n",
                        (unsigned long)now, url);
          // The join is over: 6 s again, queued behind the redirect (the central reads it
          // first), so a central that leaves without a disconnect the board hears does not
          // keep the link and its coex slices for 20 s.
          improv_supervision(kBleSupervisionMs);
        }
        redirect_last_ms = now;
      }
    }
  }
  // Once linked, resend DISCOVER (until an OFFER) or REQUEST (until the ACK). Retransmit FAST
  // (~350ms): DHCP is the last WiFi-active stretch before the lease, and while a BLE central is
  // connected the coex duty-cycle can drop an OFFER/ACK into a sleep window — a slow (1.2s) retry
  // then stretches the join to ~4-5s, long enough for the central's supervision timer to drop the
  // link mid-DHCP (the remaining rig-2 failure mode). A tight retry recovers a lost packet quickly
  // so the lease lands fast and the redirect goes out while the link is still up.
  uint32_t dhcp_retry = improv_ble_central_connected() ? 350 : 1200;
  // A deauth keeps the last offer (g_have_offer) so a rejoin REQUESTs its old address
  // straight away; if the server neither ACKs nor NAKs it within ~8 REQUESTs, start over
  // with a DISCOVER (a stale offer must never pin the board lease-less).
  static uint8_t s_req_tries = 0;
  if (st == DONE && !g_leased && millis() - t > dhcp_retry) {
    t = millis();
    if (g_have_offer && ++s_req_tries > 8) {
      g_have_offer = false;
      Console().printf("[t=%lu] [dhcp] no ACK for the REQUEST -> re-DISCOVER\n",
                    (unsigned long)millis());
    }
    if (g_have_offer) send_dhcp(3, g_offer_ip, g_server_id, "REQUEST");
    else {
      s_req_tries = 0;
      send_dhcp(1, nullptr, nullptr, "DISCOVER");
    }
  }
  if (g_leased) {
    s_req_tries = 0;
    g_dhcp_attempt = 0;  // the next unleased run starts with a broadcast request again
  }
  // DHCP T1 renewal: once leased, renew at half the lease so a short-lease commercial AP
  // never lets our binding lapse — otherwise the AP reclaims the IP and we go silently
  // unreachable a lease-time after provisioning (the CoolerKids drop). Reuse the broadcast
  // REQUEST (a3=bcast reaches the server); dnsmasq/home routers re-ACK a REQUEST for the
  // IP we already hold, which refreshes g_lease_ms via the mt==5 handler.
  if (st == DONE && g_leased && g_lease_secs > 0) {
    uint32_t age = (millis() - g_lease_ms) / 1000;
    // Renew at T1 — but ONLY while no wss is up: send_dhcp broadcasts (a3=bcast), and a
    // broadcast frame interleaved with a LIVE wss drops the peer's session (same reason
    // the gratuitous ARP is gated). The rig/home lease is long vs a session, so deferring
    // the renewal until the wss is idle is safe.
    if (age >= g_lease_secs / 2 && !any_ws_up() && millis() - g_last_renew_ms > 5000) {
      g_last_renew_ms = millis();
      Console().printf("[dhcp] T1 renew (age=%us/%us)\n", (unsigned)age, (unsigned)g_lease_secs);
      send_dhcp(3, g_offer_ip, g_server_id, "RENEW");
    }
    if (age >= g_lease_secs) { // expired with no ACK — fall back to a fresh DORA
      Console().println("[dhcp] lease EXPIRED — re-DISCOVER");
      g_leased = false;
      g_rx_shed_ok = false;  // no shedding until the next lease (coex_timer_cb)
      g_have_offer = false;
    }
  }
  probe.mark(kSegImprovDhcp);
  sntp_service(st == DONE && g_leased);
  probe.mark(kSegSntp);
  // Gratuitous-ARP announce, ONLY while no wss client is connected. A peer that joins
  // the AP after us (the phone joining amd-rig-ap after the C6 leased) can't resolve us
  // via our unreliable responder round-trip on a plain AP, so re-announce every ~3s so it
  // learns us before it connects. Gated on !any_ws_up(): a broadcast frame interleaved with a
  // LIVE wss dropped the session (the improv_e2e wedge), so once a client is up we go
  // quiet and never perturb it.
  {
    bool idle = !any_client() && !any_ws_up();  // no client Established/SynRcvd, no wss
    static uint32_t garp_ms = 0;
    if (st == DONE && g_leased && idle && !group_tx_quiet() && millis() - garp_ms > 3000) {
      garp_ms = millis();
      send_gratuitous_arp();
    }
    // mDNS: join the group + announce on every (re)join — three announcements 1 s apart
    // (RFC 6762 §8.3), then refresh every 60 s — all only while idle, like the gratuitous
    // ARP (mdns_schedule.h). A re-join with the same address restarts the burst too (#2213).
    static lm_mdns::Schedule mdns;
    const lm_mdns::Schedule::Restart why = mdns.on_lease(g_leased, g_offer_ip, g_mdns_renewed);
    if (g_leased) g_mdns_renewed = false;
    if (why != lm_mdns::Schedule::kNone)
      Console().printf("[mdns] %s %u.%u.%u.%u: re-announcing\n",
                       why == lm_mdns::Schedule::kRejoined ? "re-joined" : "new address", g_offer_ip[0],
                       g_offer_ip[1], g_offer_ip[2], g_offer_ip[3]);
    // A rename: goodbye for the old name, then the burst again under the new one (RFC
    // 6762 §8.4). Group-addressed, so it waits for idle (and no group-TX quiet window)
    // like the rest; meanwhile a query is answered (unicast, during a wss) with the new
    // name already.
    bool renamed = false;
    if (g_mdns_rename_pending && st == DONE && g_leased && idle && !group_tx_quiet()) {
      g_mdns_rename_pending = false;
      renamed = true;
      mdns.restart();
    }
    if (st == DONE && g_leased && idle && !group_tx_quiet() && (renamed || mdns.due(millis()))) {
      send_igmp_mdns_report();
      if (renamed) send_mdns_goodbye();
      send_mdns_announce();
      if (mdns.sent(millis()))
        Console().printf("[mdns] announcing _splanc._tcp on %u.%u.%u.%u\n", g_offer_ip[0],
                      g_offer_ip[1], g_offer_ip[2], g_offer_ip[3]);
    }
  }
  // TLS identity gate. The listener below opens ONLY once this device's key + cert are
  // installed (g_tls_setup): there is no window in which :443 accepts a handshake with no
  // or a partial cert — a client meanwhile sees the port closed (SYN unanswered) and the
  // manifest-less paths (mDNS TXT tls=, TlsInfo over BLE) report "generating". Normally
  // the identity was loaded/generated in setup() and this is a no-op; it only does work
  // when that generation failed (e.g. no heap), retrying on the machine's backoff.
  // (Not in offline mode: no radio, no :443 — radio_bringup runs tls_init when it leaves.)
  if (TLS_SERVER && !g_tls_setup && g_radio_up) {
    if (!g_identity_installed) {
      if (device_cert_poll((uint32_t)millis()) && tls_install_identity()) tls_setup_session();
    } else {
      static uint32_t setup_retry_ms = 0;
      if (millis() - setup_retry_ms > 1000) {
        setup_retry_ms = millis();
        tls_setup_session();
      }
    }
    static uint32_t gate_log_ms = 0;
    if (st == DONE && g_leased && millis() - gate_log_ms > 5000) {
      gate_log_ms = millis();
      Console().printf("[tls] :443 held closed — device identity %s\n",
                    device_cert_machine().state_name());
    }
  }
  // With a lease: prove ICMP a few times, then open a TCP connection to the rig echo
  // server (10.42.0.1:7777) and exchange data over the heapless stack.
  if (st == DONE && g_leased && !g_tcp_started && (!TLS_SERVER || g_tls_setup) &&
      millis() - t > 700) {
    t = millis();
    if (TCP_SERVER) {
      for (int i = kSessions - 1; i >= 0; i--) {  // ...ending with slot 0 selected
        ns_tcp_select((uint32_t)i);
        ns_tcp_listen(g_offer_ip, SERVER_PORT, 0x3000 + 0x100000u * (uint32_t)i);
      }
      g_s = &g_sess[0];
      g_tcp_started = true;
      memcpy(g_listen_ip, g_offer_ip, 4); // remember the bound IP for the drift-fork check
      // If this bind is a re-arm forced by a mid-session IP change, drop any stale TLS/WS
      // session that was bound to the OLD IP (mirror the reclaim/deauth clean-relisten reset)
      // so a fresh client on the new IP is never matched against a dead session. A long-lived
      // wss defers DHCP renewal (renewal is gated on !any_ws_up()), so an IP change with a
      // session still up is a realistic case, not just an edge one.
      if (g_relisten_new_ip) {
        if (TLS_SERVER) sessions_clear_all(lm_devlog::kCloseIpChanged, 0);
        else g_s->bio_tx = g_s->bio_rx = 0;
        g_relisten_new_ip = false;
      }
      Console().printf("*** TCP LISTEN on %u.%u.%u.%u:%u — heapless server ***\n",
                    g_offer_ip[0], g_offer_ip[1], g_offer_ip[2], g_offer_ip[3], SERVER_PORT);
    } else {
      static int pc = 0;
      if (pc < 3) { send_ping(g_offer_ip, pc + 1); pc++; }
      else {
        uint8_t syn[80];
        uint32_t n = ns_tcp_connect(g_offer_ip, GATEWAY, 5001, 7777, 0x2000, syn, sizeof(syn));
        Console().printf("TCP connect: pc=%d n=%u\n", pc, n);
        if (n > 0) { send_ip(syn, n); g_tcp_started = true; Console().println("TCP SYN -> 10.42.0.1:7777"); }
      }
    }
  }
  if (st == DONE && g_tcp_started && TCP_SERVER) {
    // Keepalive: we have no ARP, so periodically send a frame to the gateway (our MAC as
    // L2 source) to keep its ARP cache warm — otherwise inbound SYNs to us aren't delivered
    // once the cache goes stale.
    static uint32_t ka = 0;
    if (millis() - ka > 4000) { ka = millis(); send_ping(g_offer_ip, 200); }
    stale_rst_resend();
    probe.mark(kSegMisc);
    for (Session &ss : g_sess) {
      sess_select(&ss);
      serve_slot();
    }
    probe.mark(kSegServe);
    sess_select(&g_sess[0]);
    tcp_ack_flush_all();  // after the replies: a deferred ACK rode one, or goes out bare now
  } else if (st == DONE && g_tcp_started) {
    // Client mode (original outbound echo test).
    if (ns_tcp_state() == 2 && !g_tcp_requested) {
      const char *req = "HELLO-FROM-HEAPLESS\n";
      if (tcp_send_all((const uint8_t *)req, strlen(req)) > 0) {
        g_tcp_requested = true;
        Console().println("TCP ESTABLISHED — request sent");
      }
    }
    uint8_t rb[256];
    uint32_t rn = ns_tcp_recv(rb, sizeof(rb) - 1);
    if (rn > 0) { rb[rn] = 0; Console().printf("*** TCP RX (%u B): %s ***\n", rn, (char *)rb); }
  }
}

// The incident ring's view of this transport (incident.h): the wss sessions, the Wi-Fi link
// and the mesh. Plain reads, no slot selection, so any task and the panic handler may call it.
void lm_incident_fill_net(lm_incident::Record *r, bool panic) {
  (void)panic;
  const uint32_t now = (uint32_t)millis();
  r->tls_slots = tls_region_stats().slots_used;
  for (int i = 0; i < kSessions && i < 2; i++) {
    const Session &ss = g_sess[i];
    uint8_t st = (uint8_t)(ns_tcp_slot_state((uint32_t)i) & 7);
    if (ss.tls_hs) st |= lm_incident::kSessTls;
    if (ss.ws_up) st |= lm_incident::kSessWs;
    if (ss.ws_closing) st |= lm_incident::kSessClosing;
    if (ss.responding) st |= lm_incident::kSessResponding;
    const uint16_t inflight = lm_incident::ms16(ns_tcp_slot_inflight((uint32_t)i));
    const uint16_t since_ack = lm_incident::ms16(ss.una_ms ? now - ss.una_ms : 0xffffu);
    if (i == 0) r->s0_state = st, r->s0_inflight = inflight, r->s0_ms_since_ack = since_ack;
    else r->s1_state = st, r->s1_inflight = inflight, r->s1_ms_since_ack = since_ack;
  }
  r->rssi = g_inc_rssi;
  r->channel = g_chan;
  r->bssid_suffix = (uint16_t)(g_bssid[4] << 8 | g_bssid[5]);
  r->ms_since_beacon = lm_incident::ms16(g_inc_beacon_ms ? now - g_inc_beacon_ms : 0xffffu);
  r->ms_since_rx = lm_incident::ms16(g_inc_rx_ms ? now - g_inc_rx_ms : 0xffffu);
  if (g_leased && !g_authenticating) r->flags |= lm_incident::kFlagJoined;
  if (g_mesh && ns_mesh_get) {
    r->flags |= lm_incident::kFlagMeshOn;
    r->mesh_role = (uint8_t)ns_mesh_get(g_mesh, 12);
    const uint32_t nb = ns_mesh_get(g_mesh, 13), q = ns_mesh_get(g_mesh, 14);
    r->mesh_members = (uint8_t)(nb > 255 ? 255 : nb);
    r->mesh_queue = (uint8_t)(q > 255 ? 255 : q);
  }
}
