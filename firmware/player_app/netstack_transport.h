// Heapless WiFi transport for the LED Mapper player (the LM_NETSTACK build of main.cpp).
// The player runtime (render task, effects/JIT, upload, persistence, perf, hardware config)
// is shared with the vendor-WiFi build; this module owns ONLY the transport: BLE Improv
// provisioning -> heapless MAC -> WPA2 4-way (HW-AES CCMP) -> DHCP -> TCP -> mbedtls TLS 1.2
// -> RFC6455 WebSocket. It calls back into the app's shared WS dispatch (lm_ws_dispatch).
#ifndef FIRMWARE_PLAYER_APP_NETSTACK_TRANSPORT_H_
#define FIRMWARE_PLAYER_APP_NETSTACK_TRANSPORT_H_

#include <stddef.h>
#include <stdint.h>

#include <atomic>

#include "session_takeover.h"  // lm_takeover::Busy

// Before a PLANNED restart (an OTA handoff / install, a resize or console restart): leave
// the AP cleanly (disassoc + deauth, ACKed) and carry the 802.11 sequence counter into the
// next boot, so the factory MAC comes straight back with the same DHCP lease.
void netstack_prepare_restart(void);

// Before an update's handoff to the loader: a mesh member tells its gateway it is leaving
// (ctrldrop C11). Nothing without the mesh.
void netstack_mesh_leaving(void);

// Bring up the transport. Call from setup() AFTER the shared player init + improv_ble_begin
// (BLE must init before we hijack the MAC so our radio config wins). Runs AES self-test +
// the heapless STA RX bring-up + TLS server init.
void netstack_setup(void);

// LM_LINK (link_transport.cpp): whether this board's C6 ever ran our front end, so the lamp has
// a way out it can lose; and whether it answers now (safe_start.h).
bool link_had_front_end(void);
bool link_front_end_up(void);

// LM_LINK (link_transport.cpp): take the link's buffers now, before the LED buffers are sized
// from what is left. netstack_setup takes them itself otherwise. False: out of memory.
bool link_reserve_buffers(void);

// Service the transport once per loop(): RX drain + on_ip + DHCP + BLE-Improv join + TLS
// handshake + WS pump. Non-blocking. Complete WS messages are handed to lm_ws_dispatch().
void netstack_loop(void);

// Bytes a WS server frame header can take (2 + 8-byte extended length). Payloads handed to
// the WS layer must be preceded by this much writable headroom: the header is written in
// place there so header + payload leave as one TLS record without a 2.5 KB staging copy
// (all C6 SRAM is DMA-capable and the netstack build is short of it).
constexpr size_t kWsSendHeadroom = 10;

// Push an unsolicited server frame (e.g. a PerfReport) over the active TLS/WS, best-effort.
// `data` must have kWsSendHeadroom writable bytes before it (the app's tx buffer does).
// Returns true if a client was connected + it was written.
bool netstack_ws_send(uint8_t *data, size_t len);
// True when a WS client is upgraded (for gating unsolicited pushes).
bool netstack_ws_open(void);
// With several wss sessions (LM_WSS_SESSIONS; one on the players) those two act on the
// session whose message was dispatched last. Sessions are numbered 1..LM_WSS_SESSIONS:
// netstack_ws_session() is the one being served (the one lm_ws_dispatch's message came
// from), netstack_ws_send_to pushes to a given one (false if it isn't upgraded or its
// window is full), and netstack_session_closed, when set, is told when a session that had
// a client ends. netstack_sessions_open() counts the upgraded ones. All of it runs on
// loopTask, like netstack_loop.
uint16_t netstack_ws_session(void);
bool netstack_ws_send_to(uint16_t session, uint8_t *data, size_t len);
extern void (*netstack_session_closed)(uint16_t session);
int netstack_sessions_open(void);

// Facts for the memory-mode tracker (lm_mode_observe): WiFi credentials committed, and a
// DHCP lease held.
bool netstack_creds_ready(void);
bool netstack_leased(void);

// Commit WiFi credentials restored from the store (main.cpp reads NVS) so the board joins
// on its own after a reboot / firmware update. Call BEFORE netstack_setup(). Invalid or
// empty values (nothing stored) leave the board waiting for Improv / wired PROV.
void netstack_restore_credentials(const char *ssid, const char *pass);

// Count of AP group-key rekeys serviced this session (surfaced in the status line so a
// rekey is visible even when it scrolls past the serial-log tail).
uint32_t netstack_rekey_count(void);

// Bytes and newline-terminated lines read off the USB-serial console since boot (injected
// lines excluded), surfaced in the status line as con_rx=<bytes>/<lines>.
void netstack_console_rx(uint32_t *bytes, uint32_t *lines);

// Diagnostics for the periodic status line: TCP receive/retransmit counters, RX-ring
// high-water / full polls, and the longest gap between two netstack_loop() passes since the
// last call (reset on read). Formats one "[net] ..." fragment into `buf`.
int netstack_net_stats(char *buf, size_t cap);

// Live-control latency stamps (docs/design/live-control.md "Measuring the budget"): the
// transport's view of the newest inbound frame, in esp_timer microseconds truncated to 32
// bits. Maintained only in the LM_CTRL_TRACE build (:netstack_transport_ctrltrace, linked by
// :player_app_netstack_ctrltrace), which copies them into its per-message trace at dispatch;
// in every other build they stay zero and the reply hook is never called.
struct NsRxStamps {
  volatile uint32_t empty_poll_us;  // the last RX-ring poll that found the ring empty
  volatile uint32_t reap_us;        // the frame being handled now was taken off the ring
  volatile uint32_t data_reap_us;   // ... the newest frame that carried TCP payload
  volatile uint32_t data_empty_us;  // empty_poll_us as of that reap (it arrived after this)
  volatile uint32_t l3_reap_us;     // reap_us / empty_poll_us as of the newest L3 packet
  volatile uint32_t l3_empty_us;    //   (a UDP datagram: OSC)
  volatile uint32_t decoded_us;     // mbedtls_ssl_read last returned a record
};
extern NsRxStamps g_ns_rx_stamps;
// A timed change is due within a few seconds (the player's, for the mesh).
extern std::atomic<bool> g_lm_change_close;
// Called after each WS message dispatch's reply: 1 = sent, 2 = dropped (best-effort reply
// on a full send window), 0 = no reply. nullptr = nobody listening (the default).
extern void (*g_ns_reply_hook)(int outcome);

// PROVIDED BY main.cpp (the shared dispatch seam). Handle one received binary WS message
// (`in`/`len`): upload-chunk streaming OR lm_player_handle + persistence + poll_after_message,
// identical to the vendor ws:81 / wss:443 paths. Writes the reply into the app's tx buffer and
// sets *reply to it (writable, with kWsSendHeadroom bytes before it); returns the reply
// length (>0), 0 (no reply), or <0 (drop the connection).
int lm_ws_dispatch(const uint8_t *in, size_t len, const uint8_t **reply);
// PROVIDED BY main.cpp: true = the message needs the flash while the fs writer holds it;
// keep it buffered and offer it again on a later pass (#2142: the loop never waits for it).
extern "C" bool lm_ws_dispatch_later(const uint8_t *in, size_t len);

// PROVIDED BY the app (not by the OTA loader: weak). The reply (`n` bytes) to a message of the
// Wi-Fi WebSocket, before it is sent: adds our address `ip` to a greeting that asks for it
// (welcome_address.h). Never called for Bluetooth, the mesh or the front-end link.
int lm_ws_greeting(const uint8_t *in, size_t len, const uint8_t *reply, int n, const uint8_t ip[4])
    __attribute__((weak));

// Whether the reply lm_ws_dispatch just returned is a best-effort live-control reply
// (a ControlAck, or a legacy set_uniforms' playback_state) that the transport may drop
// when its send window can't take it, instead of blocking RX behind a full window.
bool lm_ws_reply_droppable(void);

// Whether the app's open session must not be taken over by a new client right now (#444):
// lm_takeover::Busy (session_takeover.h). kHold = never (an upload, an update in the OTA
// loader); kBusy = not while its client is there (mapping, a test pattern, an FX-debugger
// pause, a video stream). Asked only after the client has been quiet for kIdleMs. Takes the
// player mutex (bounded wait; a busy mutex answers kHold: ask again).
lm_takeover::Busy lm_ws_session_busy(void);
// The session was handed to a newcomer: end what its client left running (a mapping or test
// pattern, an FX-debugger pause), so the lamp goes back to its effect.
void lm_ws_session_handover(void);

// A UDP datagram for the native OSC port (udp/9000): stash it for the next frame
// (latest value per address). Called on the network task; must not block.
void lm_netstack_osc_rx(const uint8_t *data, size_t len);

// Send one OSC datagram back to the last OSC sender (its address and source port), from
// udp/9000. Network (loop) task. False when nobody has sent OSC yet or the link is down.
bool netstack_osc_send(const uint8_t *data, size_t len);
// Console text to the log subscriber (whoever last sent a datagram to udp/9001, for two
// minutes after it), from udp/9001. Network (loop) task. 1 sent; 0 nobody subscribed;
// -1 the radio refused it (its buffer pool was full): try again shortly.
int netstack_log_send(const uint8_t *data, size_t len);
// OSC out and radio TX counters, one line for the front end's stats; *run_ended is set
// when a run of TX refusals (the vendor buffer pool full) of 200 ms or more just ended.
int netstack_osc_stats(char *buf, size_t cap, bool *run_ended);

// PROVIDED BY main.cpp. Persist the active WiFi credentials (NVS "ssid"/"pass", the keys
// the vendor build uses) — called once a freshly provisioned network has leased. Returns
// whether both writes succeeded.
bool lm_store_wifi_credentials(const char *ssid, const char *pass);

// PROVIDED BY main.cpp. Render the agent discovery manifest (GET
// /.well-known/splanc.json) into the app's tx buffer and set *body to it. `cert_sha256`
// is the TLS certificate's SHA-256 (lowercase hex, NUL-terminated). Returns the JSON
// length (>0), or <0 when it doesn't fit.
int lm_agent_manifest_body(const char *cert_sha256, const uint8_t **body);

// PROVIDED BY main.cpp. Publish the TLS identity's readiness to the player core (under
// the player mutex) so the manifest (tls.state / cert_sha256), the TlsInfo reply (wss +
// BLE) and the mDNS TXT "tls" key report it. `state` is "generating" or "ready";
// `cert_sha256` lowercase hex ("" while generating).
void lm_publish_tls_info(const char *state, const char *cert_sha256, bool persisted);

// PROVIDED BY main.cpp. mDNS (_splanc._tcp, under the player mutex): with `query`, answer
// one UDP:5353 datagram from `src_port` (*unicast: reply to the querier, not the group);
// with query == nullptr, render the unsolicited announcement. `ip` = our IPv4 address.
// Writes the DNS message into `out`; returns its length, 0 = nothing to send, <0 = error.
int lm_mdns_reply(const uint8_t *query, size_t qlen, uint16_t src_port, const uint8_t *ip,
                  uint8_t *out, size_t cap, bool *unicast);
// PROVIDED BY main.cpp. The goodbye (TTL 0) for the name last announced, when the device
// has been renamed since (lm_mdns_goodbye); 0 = nothing to withdraw.
int lm_mdns_goodbye_reply(const uint8_t *ip, uint8_t *out, size_t cap);
// The device was renamed (poll_device_rename): on the next idle tick, withdraw the old
// name (goodbye) and restart the 3-announcement burst under the new one, so browsers
// show the rename at once instead of at the next 60 s refresh, with the old name
// lingering for its 4500 s TTL. Any task.
void netstack_mdns_renamed(void);

// --- Wi-Fi rejoin policy (docs/design/wifi-rejoin-policy.md) -------------------------
// mode: 0 auto (5 s -> scan_cap_s backoff; opt-in decay to sparse_interval_s after
// decay_after_h hours unseen, 0 = off), 1 fixed (every interval_s), 2 manual (only in a join
// window opened by netstack_wifi_rejoin or a new provision), 3 offline (radio off).
struct NetstackWifiPolicy {
  uint8_t mode;
  uint32_t scan_cap_s;
  uint32_t interval_s;
  uint32_t decay_after_h;
  uint32_t sparse_interval_s;
};
// Apply a policy. Before netstack_setup() it is the boot policy (offline: the radio is
// never started); later it takes effect at once (to offline: silent now, radio off from
// the next boot; from offline: the radio comes up / wakes and rejoins). Never reboots.
void netstack_set_wifi_policy(const NetstackWifiPolicy *p);
// Try to (re)join now: an immediate scan (manual: also a 2 min join window).
void netstack_wifi_rejoin(void);
// A new provision changed the mode itself (offline -> auto); true once per change.
bool netstack_take_policy_change(NetstackWifiPolicy *out);
// Whether a lease is expected right now: the policy lets the board join on its own
// (not offline; manual only inside a join window) AND the network was seen this boot.
// The OTA health check only requires a lease when it is — a fresh update never rolls
// back merely because the AP is gone.
bool netstack_wifi_wants_network(void);
// Whether the data plane is busy: a client on the :443 slot (a live wss session, or one
// mid-accept / mid-TLS-handshake / being served a GET) on a leased link, with no sweep
// or PMK derivation in flight. The player runs its loop task AT render's priority only
// then (main.cpp loop()), and one below it for everything else (joins, scans, DHCP).
bool netstack_data_plane_active(void);
// Whether netstack_loop() has work right now: a frame in the MAC RX ring it hasn't taken
// (one descriptor scan, no copy) or data in the TCP send window (its pump + RTO). Loop task
// only. The player's loop() polls this while a render frame is in progress and runs
// netstack_loop() only when it is true (main.cpp loop()).
bool netstack_service_due(void);
// Seconds the network had already been unseen before this boot (persisted by the app).
void netstack_set_unseen_base(uint32_t seconds);
// The live link state (WifiLinkState numbering) for the app / agent / console.
struct NetstackWifiStatus {
  uint8_t state;
  bool radio_on;
  bool decayed;
  uint32_t next_scan_s;
  uint32_t scans;
  uint32_t unseen_s;
  char ssid[33];
};
void netstack_wifi_status(NetstackWifiStatus *out);

// PROVIDED BY the app (weak no-op default in the transport, so the OTA loader needn't).
// A console line starting "WIFI " that the transport's own link diagnostics (WIFI SCAN /
// DHCP / GIVEUP) don't handle — the player parses its Wi-Fi policy commands here.
void netstack_console_hook(const char *line, size_t len);
// Queue one console line (no newline) to be read as if typed on this chip's console, ahead
// of the next serial bytes (a P4 lamp's front end: the P4 forwards MESH / WIFI lines). One
// line at a time: false while the previous one is unread.
bool netstack_console_inject(const char *line, size_t len);

#endif  // FIRMWARE_PLAYER_APP_NETSTACK_TRANSPORT_H_
