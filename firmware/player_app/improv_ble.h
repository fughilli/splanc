// Improv Wi-Fi BLE GATT service (device side) — the player's onboarding
// path: the HOSTED app (Web Bluetooth, Chrome) sends WiFi credentials here,
// the player joins that LAN, and answers with its address. See
// improv_codec.h for the packet layer and main.cpp for the state machine.
//
// Threading: BLE write callbacks run on the Bluetooth task. Credentials are
// therefore only LATCHED there; loop() consumes them via
// improv_ble_take_credentials() and drives WiFi + state notifications from
// the Arduino task.
#ifndef FIRMWARE_PLAYER_APP_IMPROV_BLE_H_
#define FIRMWARE_PLAYER_APP_IMPROV_BLE_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

// Start advertising the Improv service as `device_name`, with the given
// initial state (IMPROV_STATE_*).
void improv_ble_begin(const char *device_name, uint8_t initial_state);

// Service the BLE host once from the main loop. No-op for the Bluedroid backend
// (which runs its own Bluetooth task); the heapless netstack backend drains the
// controller's HCI queue and runs the GATT/Improv state machine here, so it must
// be called regularly (e.g. from the transport loop) while onboarding.
void improv_ble_poll();

// Rename the advertised device live (after a set_device_name): update the
// scan-response name shown in the Bluetooth chooser + restart advertising. The
// GAP name fully re-applies on the next boot via improv_ble_begin.
void improv_ble_set_name(const char *device_name);
// The kiosk marker in the scan response (kiosk_ffi.rs lm_kiosk_adv_flags; 0 = none), so a
// phone near a kiosk finds it ("nearest kiosk"). Refreshed while advertising, like a rename.
void improv_ble_set_kiosk(uint8_t flags);

// True exactly once per received (valid) wifi-settings RPC; copies the
// latched credentials out.
bool improv_ble_take_credentials(char *ssid, size_t ssid_cap, char *pass, size_t pass_cap);

// True exactly once per received Improv Identify RPC (polled from the app loop,
// next to the credentials). The player answers with player_identify_start().
bool improv_ble_take_identify();

// Defined in main.cpp: blink every output briefly so a person can see which
// fixture they picked (D-259). Safe to call from the app loop; the render task
// draws the blink and then restores whatever was showing.
void player_identify_start();

// True while a central (provisioner / web app) is connected over BLE. Lets the
// app defer BLE-disrupting work (soft-AP teardown, cert re-sign) until the peer
// has taken the provisioning result and disconnected.
bool improv_ble_central_connected();

// Gracefully disconnect the current BLE link (peripheral-initiated). No-op if not
// connected; the host re-advertises afterward so the device stays connectable.
void improv_ble_request_disconnect();

// Ask the connected central for a BLE supervision timeout of `ms` (L2CAP Connection
// Parameter Update Request; the central may decline). No-op if not connected.
void improv_ble_request_supervision_timeout(uint32_t ms);

// Improv notifications (state / error / RPC result) sent but not yet LL-acked by the
// central, for at most cap_ms since the first went out: the coex arbiter gives BLE the
// radio meanwhile. Safe from any task (reads two volatiles).
bool improv_ble_notify_hold(uint32_t now_ms, uint32_t cap_ms);
// Once per delivered burst: send -> LL ack in ms (the central has it).
bool improv_ble_take_notify_ack_ms(uint32_t *ms);

// Raw BLE link state (Rust FFI ns_ble_state): 7 == central connected+subscribed.
// Exposed for diagnostics (distinguish link-drop vs notification-loss).
extern "C" uint32_t ns_ble_state();
// HCI reason of the last disconnect (Rust FFI ns_ble_last_disc_reason; 0 = none yet).
extern "C" uint32_t ns_ble_last_disc_reason();
// Supervision timeout of the current link in 10 ms units (Rust FFI; 0 if not connected).
extern "C" uint32_t ns_ble_supervision_10ms();

// Coex phase inputs for the activity-driven WiFi/BT arbiter (netstack build only):
//  - improv_ble_last_acl_ms(): millis() of the last inbound ACL = a connection-event anchor.
//  - improv_ble_conn_interval(): negotiated connection interval in 1.25 ms units (0 if unknown).
// Together they let the arbiter predict connection-event anchors and yield the radio to BLE
// only around them, instead of on a blind duty-cycle timer.
uint32_t improv_ble_last_acl_ms();
//  - improv_ble_last_acl_us(): the same anchor in esp_timer microseconds (phase math).
int64_t improv_ble_last_acl_us();
uint32_t improv_ble_conn_interval();
// The controller has handed the host HCI packets that improv_ble_poll hasn't drained yet:
// the loop must run now (mid render frame too), or a stream of BLE writes overflows the ring.
bool improv_ble_rx_pending();
//  - improv_ble_llcp_pending(): the live link has a central-initiated connection-parameter
//    or channel-map update scheduled (received, its instant not yet reached).
bool improv_ble_llcp_pending();
//  - improv_ble_link_young(now_us): the controller started a peripheral link (took a
//    CONNECT_IND) less than `window_us` ago — before the host has even seen the LE
//    Connection Complete. The first connection events are where the link syncs.
bool improv_ble_link_young(int64_t now_us, int64_t window_us);

// Player-service replies/pushes sent but not yet LL-acked by the central, for at most
// cap_ms since the first went out: the coex arbiter gives BLE the radio meanwhile.
bool player_ble_notify_hold(uint32_t now_ms, uint32_t cap_ms);
// The connected central has used the player service since it connected (a live session —
// a kiosk visitor, the app's offline link — not the vestigial provisioning link).
bool improv_ble_player_used();

// Update + notify the Improv state / error characteristics.
void improv_ble_set_state(uint8_t state);
void improv_ble_set_error(uint8_t error);
// A failed Wi-Fi join: error UNABLE_TO_CONNECT plus Splanc's reason byte
// (IMPROV_JOIN_FAILURE_*, improv_codec.h), state back to AUTHORIZED so the app can re-send.
void improv_ble_set_join_error(uint8_t reason);

// Notify the RPC result for the wifi-settings command: the player's
// redirect URL (its http address on the joined network).
void improv_ble_send_redirect(const char *url);

// --- Player-protocol BLE transport (offline device configuration) ------------
// A second GATT service (alongside Improv) carries the full ledmapper.v1 player
// protocol over Bluetooth, so a device can be configured entirely offline — no
// WiFi/TLS/self-signed-cert (accepting the cert needs upstream internet, which a
// phone hotspot lacks). Started by improv_ble_begin. RX (app→device write) and TX
// (device→app notify) form a length-prefixed byte stream: each logical frame is
// [u32 BE length][payload], chunked to the MTU. Frames are latched on the BT-task
// write callback and drained here on the loop task (single in-flight request/reply).
//
// Drain any latched inbound frame: compute its reply via the shared handler and
// notify it back, chunked. Call every loop() iteration (Bluedroid runs its own BT
// task; this runs the player handler + notify on the Arduino task for pacing).
void player_ble_poll();

// Push one unsolicited player-protocol frame (e.g. a kiosk_status) to the connected
// central, framed + chunked like a reply. No-op without a central. Loop task, between
// player_ble_poll replies (one frame in flight at a time).
void player_ble_push(const uint8_t *data, size_t len);

// Compute the reply for one player-protocol frame — the transport-agnostic handler
// (upload-chunk streaming + lm_player_handle + persistence + device-side polling),
// defined in main.cpp and shared with the ws:81/wss:443 paths. Copies `in` into the
// shared rx buffer, computes into the shared tx, and points `reply` at it. Returns
// the reply length (>0), 0 (no reply), or -1 (bad frame / drop).
int lm_player_ble_reply(const uint8_t *in, size_t len, const uint8_t **reply);

#endif  // FIRMWARE_PLAYER_APP_IMPROV_BLE_H_
