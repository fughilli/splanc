// The mesh on the netstack transport (docs/design/mesh.md M3): the 802.11 backhaul's MAC
// glue for mesh_ffi.rs (MeshStack over splanc_mesh::wifi_p2p). Included into
// netstack_transport.cpp after the TX pacing (it uses the transport's globals); never
// compiled on its own.
//
// Off by default, and off costs no RAM (owner, desk #68): everything lives in one heap block
// that `MESH ON` allocates and `MESH OFF` frees; the transport keeps one pointer (g_mesh).
// With it null, link_recv reaps exactly as before (ns_mac_recv, no RX vector) and nothing
// below runs. Only the player links mesh_ffi: in the OTA loader the ns_mesh_* symbols are
// weak and null, so `MESH ON` there says "not built".
//
// AP-anchored (desk #66): mesh frames go out on the channel the radio is on while
// associated; the Rust channel rule follows the AP and pauses mesh TX during a background
// sweep. Keys (desk #67): `MESH KEY` (the dev-only site key) exists only in the
// LM_MESH_DEVKEY image and is never persisted. Membership (M7): the app's mesh_admin
// provisions the fixture (mesh_gw.rs); the state lives in /lfs/mesh.bin (main.cpp, power-loss
// safe) and a fixture that holds one turns the mesh on at boot, as soon as its device key
// (the TLS identity) is installed. The device key's ECDH runs here, on MbedTLS (g_pk).
//
// Console (one line each; replies start "[mesh] "). Every line goes through Console(), the
// ordered lossless Log() ring, never a direct Serial.printf: the netstack build runs the
// console with a 0 ms TX timeout, so a direct write that met a full HWCDC ring lost the rest
// of its line (mesh_smoke on main, #842: a `[mesh] testend` or `ok testreset` that never
// arrived, and a STATS `link` line spliced into the tail of the `env` line).
//   MESH ON | MESH OFF            allocate + start / stop + free (reports the heap both ways)
//   MESH KEY <mesh_id> <64 hex>   dev-only site key (LM_MESH_DEVKEY image only)
//   MESH INFO | MESH NB | MESH STATS   state / neighbours (RSSI, ACKs) / link + envelope counters
//   MESH POLICY bcast|ucast       data to everyone: one broadcast, or ACKed unicasts (desk #70)
//   MESH IP on|off                the IP leg: host members (UDP 47811) through this fixture (on)
//   MESH RATE b|u <code>  MESH TRIES <n>  MESH PWR <byte>   TX rate codes (p2p::RATE_*), retries, power
//   MESH BLE on|off               the BLE leg: mesh links to other lamps (mesh-discovery-invite.md §7)
//   MESH AIR on|off               the mesh on the air (off: a BLE-only lamp on a shared bench; tests)
//   MESH CONFIRM                  the physical confirmation of an invite (design §6.4): opens the
//                                 pairing window for 10 min and accepts an invite held for it
//   MESH TXP auto|fixed | min <code> | start <code>
//                                 adaptive per-link TX power (D-906; on by default): on/off (off:
//                                 every frame at MESH PWR), its floor, the level new links start at
//   MESH TEST dst=<id hex>|all port=17|18 n=<count> iv=<us> len=<bytes> ack=0|1 tag=<n>
//   MESH TESTRX | MESH TESTRESET  test-stream receive counters / clear them
//   MESH REPLAY <n>               re-send the last data frame verbatim (the replay check)
//   MESH REPLAY hold|free         keep that frame (prints its src + counter) / follow the last one
//   MESH WATCH <src hex> <ctr hex>  count copies of that frame here; MESH WATCH: rejected, opened
//   MESH TIME                     mesh time (M4): state, offset, stamps, TSF mapping; one line per peer
//   MESH RANGE                    link ranging (mesh-ftm.md): this device's phase state + counters, one
//                                 line per neighbour (range_mm, sigma_mm, n, phase_self/peer, cal)
//   MESH RANGE on|off | k <raw x16> | cal 0|1 | period <ms> | forcecfg 0|1 | force
//                                 ranging on/off (off by default), zero-range constant K, K
//                                 calibrated, re-measure period, force the FTM phase state (41)
//                                 on enable (default 1) / again now
//   MESH EPOCH <ms>|clear         originate a show epoch <ms> after mesh-time now (tests; the app's
//                                 set_time_base on this device does the same)
//   MESH TSF 0|1|2  MESH TB <ms>  TSF read mode (floor / raw / latched) / time beacon period (0 off)
//   MESH CLK                      probe the TSF counter against esp_timer
//   MESH REG <addr> <n>           (dev image) MAC registers that advance like a µs counter
//   MESH CTL <hex>                (dev image) relay one encoded ClientMessage to every member
//                                 WITHOUT the gateway's allow-list check, collecting answers
//                                 (the HITL's proof that members refuse what it leaves out)
//   MESH CTL2 <hex>               (dev image) the same, and on the air twice, the first time as
//                                 if another member had repeated it (mesh_ble_relay)
//   MESH CAMP [on|off|ch <n>]     mesh-only (design §18): never join an AP, camp on the mesh
//                                 channel (an invited member's default); persisted. ch <n>:
//                                 move a camped member's home (tests: it sweeps back)
//   MESH LEAVE                    leave the mesh: erase its state (and admin key), mesh off
//                                 (physical access: the recovery when the admin secret is lost)
//   MESH DISCOVER [on|off]        open-mesh discovery (mesh.md §7.3a): a fixture in no mesh
//                                 listens for an open mesh and joins it; on by default at boot
//                                 (heap permitting); off lasts until the next boot
//   MESH FORGE INV+ <hex> ... | MESH FORGE INV <hex> | MESH FORGE WINDOW <ms>
//                                 (dev image) an invite frame as if heard over the air, in
//                                 parts (a console line is at most 127 characters) / the
//                                 pairing window's remaining ms (mesh-discovery-invite T2)
//   MESH FORGE CTL <hex> | MESH FORGE EPOCH <ms>
//                                 (dev image) what an insider could send: envelope-trust control
//                                 (no grant) / a show epoch in our beacons; members of a mesh
//                                 with an admin key must refuse both (M7)
//
// The gateway (M5, mesh_gw.rs): the app's mesh_send / get_mesh reach lm_mesh_app (below,
// from main.cpp's lm_ws_dispatch, after the kiosk gate); relayed control for this member is
// dispatched after each tick through main.cpp's lm_mesh_member_dispatch, on loopTask's stack
// (never the tick's), and finished mesh_send results are pushed to their connection.

#pragma once

#include <esp_expression_with_stack.h>  // the tick runs on its own stack (in the mesh block)
#include "mesh_block_class.h"           // the block on a heap size class (a freed block comes back)
#include "mesh_disc_pause.h"            // discovery pauses while a BLE central is connected (#1360)
#ifndef LM_MESH_FRONTEND
#include "mesh_phone_net.h"  // a member's mesh goes off when a phone gets no answer
#endif
#include <mbedtls/ecdh.h>                // the device key's ECDH (M7)
#include <mbedtls/ecp.h>

extern "C" {
// mesh_ffi.rs (weak: absent from the OTA loader).
uint32_t ns_mesh_size() __attribute__((weak));
uint32_t ns_mesh_knows_mac(const void *m, const uint8_t *mac) __attribute__((weak));  // WIFI SPOOF
void *ns_mesh_create(uint8_t *block, uint32_t len, const uint8_t *mac, uint8_t channel, uint64_t counter_mark,
                     int64_t now_us) __attribute__((weak));
uint8_t *ns_mesh_destroy(void *m) __attribute__((weak));
uint8_t *ns_mesh_rxv(void *m) __attribute__((weak));
// Settled RX-vector reads while ranging is on (wifi_sta_ffi.rs, ftm::settle_stamps).
void ns_mac_rxv_settle(uint32_t *out, uint32_t spins);
// Spin iterations a settle round waits (~25 µs on the C6; the MAC writes t3 back after its ACK).
static constexpr uint32_t kRxvSettleSpins = 2000;
uint32_t ns_mesh_rx(void *m, const uint8_t *frame, uint32_t len, uint32_t have_rxv, int64_t reap_us)
    __attribute__((weak));
void ns_mesh_look(void *m, int64_t now_us) __attribute__((weak));
struct LastLook {  // mesh_blob.rs
  uint8_t *frame;
  uint32_t len, at_s, floor_s;
  uint8_t mesh_fx[32];
  bool has_mesh_fx, loaded, seen;
};
uint32_t ns_mesh_going(void *m, uint32_t end_fetch) __attribute__((weak));
void ns_mesh_take_last(void *m, int64_t now_us, LastLook *l) __attribute__((weak));
uint32_t ns_mesh_last_look(const LastLook *l) __attribute__((weak));
void lm_fs_hold(bool on) __attribute__((weak));  // main.cpp: queued files wait
// main.cpp: while `on`, an effect the render task loaded for the mesh isn't saved but handed
// out here; then its save.
uint8_t *lm_mesh_unsaved(bool on) __attribute__((weak));
void lm_mesh_save_effect(const uint8_t *frame, uint32_t len) __attribute__((weak));
uint32_t ns_mesh_pump(void *m, int64_t now_us) __attribute__((weak));
void ns_mesh_tick(void *m, int64_t now_us, uint8_t radio_ch, uint8_t ap_ch) __attribute__((weak));
uint32_t ns_mesh_take_log(void *m, uint8_t *out, uint32_t cap) __attribute__((weak));
void ns_mesh_dev_provision(void *m, uint32_t mesh_id, const uint8_t *secret, uint8_t channel, int64_t now_us)
    __attribute__((weak));
uint32_t ns_mesh_set(void *m, uint32_t what, uint32_t v) __attribute__((weak));
uint32_t ns_mesh_test(void *m, uint16_t dst, uint8_t port, uint32_t n, uint32_t iv_us, uint16_t len,
                      uint32_t want_ack, uint8_t tag, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_test_reset(void *m) __attribute__((weak));
uint32_t ns_mesh_time_step(void *m, int64_t now_us, int64_t delta_us) __attribute__((weak));
uint32_t ns_mesh_replay(void *m, uint32_t n) __attribute__((weak));
uint64_t ns_mesh_replay_hold(void *m, uint32_t on) __attribute__((weak));
uint32_t ns_mesh_watch(void *m, uint32_t set, uint32_t src, uint32_t counter, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_report(void *m, uint32_t what, uint32_t idx, uint8_t *out, uint32_t cap, int64_t now_us)
    __attribute__((weak));
// The most lines a report group prints: mesh_ffi.rs REPORT_MAX_LINES (keep equal; the Rust side
// asserts every group fits). A console loop reads a group until its first empty line.
constexpr uint32_t kMeshReportMaxLines = 16;
uint8_t *ns_mesh_block(void *m) __attribute__((weak));
void ns_mesh_clock(void *m, int64_t esp_before, uint32_t tsf, int64_t esp_after) __attribute__((weak));
void ns_mesh_set_ap(void *m, const uint8_t *bssid) __attribute__((weak));
uint32_t ns_mesh_get(void *m, uint32_t what) __attribute__((weak));
uint32_t ns_mesh_epoch(void *m, int64_t delta_ms, uint32_t clear, int64_t now_us) __attribute__((weak));
uintptr_t *ns_mesh_aux(void *m) __attribute__((weak));
void ns_mesh_stage(void *m, int64_t now_us, uint8_t radio_ch, uint8_t ap_ch) __attribute__((weak));
void ns_mesh_tick_staged(void *m) __attribute__((weak));
uint32_t ns_mesh_stage_now(void *m, int64_t now_us) __attribute__((weak));
// The gateway and relayed control (M5, mesh_gw.rs).
int32_t ns_mesh_app(void *m, uint32_t conn, const uint8_t *frame, uint32_t len, int64_t now_us, uint8_t *out,
                    uint32_t cap, const uint8_t **inner, uint32_t *inner_len) __attribute__((weak));
// With the mesh off (no block): get_mesh -> state{on: false}, mesh_send -> NO_MESH, else -2.
int32_t ns_mesh_app_off(const uint8_t *frame, uint32_t len, uint8_t *out, uint32_t cap) __attribute__((weak));
int32_t ns_mesh_admin_refuse(const uint8_t *frame, uint32_t len, uint8_t *out, uint32_t cap, uint32_t error, uint32_t value)
    __attribute__((weak));
// A provision with MeshProvision.force: join even under the heap floor (mesh_gw.rs).
bool ns_mesh_admin_force(const uint8_t *frame, uint32_t len) __attribute__((weak));
// Why this fixture, with the mesh off, is or isn't listening (MeshState.listen; mesh_gw.rs).
void ns_mesh_listen_set(uint32_t state, uint32_t free, uint32_t needs, bool too_many_leds, uint32_t leds,
                        uint32_t max_leds) __attribute__((weak));
// The LEDs this boot's buffers hold and their bytes (main.cpp led_store_begin).
uint32_t lm_led_cap_now() __attribute__((weak));
uint32_t lm_led_buffer_bytes_now() __attribute__((weak));
void ns_mesh_gw_local_done(void *m, uint32_t status) __attribute__((weak));
void ns_mesh_app_time_base(void *m, uint32_t conn) __attribute__((weak));
void ns_mesh_conn_closed(void *m, uint32_t conn) __attribute__((weak));
uint32_t ns_mesh_take_result(void *m, uint8_t *out, uint32_t cap, uint32_t *conn) __attribute__((weak));
uint32_t ns_mesh_take_control(void *m, uint8_t *out, uint32_t cap, uint32_t *op) __attribute__((weak));
void ns_mesh_control_done(void *m, uint32_t status, uint32_t code) __attribute__((weak));
void ns_mesh_status(void *m, uint32_t fps, uint32_t heap_free, uint32_t heap_min, uint32_t brightness,
                    uint32_t uptime_s, uint32_t firmware) __attribute__((weak));
void ns_mesh_caps(void *m, uint32_t fx_max, const uint8_t *ipv4) __attribute__((weak));
// Our leased IPv4 address (network order) into out[4]: true while leased (netstack_transport.cpp).
bool lm_lan_ipv4(uint8_t out[4]) __attribute__((weak));
uint32_t ns_mesh_dev_ctl(void *m, const uint8_t *inner, uint32_t len, uint32_t twice, int64_t now_us) __attribute__((weak));
// The mesh topology (splanc_mesh::topo, mesh_gw.rs): this device's room pose (posed 0 = none;
// q may be null = identity). An unchanged pose is a compare; a change goes out at once.
void ns_mesh_pose(void *m, uint32_t posed, const float *t, const float *q, const uint8_t *room, uint32_t room_len)
    __attribute__((weak));
// Membership (M7, mesh_ffi.rs / mesh_gw.rs).
uint32_t ns_mesh_restore(void *m, const uint8_t *state, uint32_t len, int64_t now_us) __attribute__((weak));
int32_t ns_mesh_persist(void *m, uint8_t *out, uint32_t cap) __attribute__((weak));
uint32_t ns_mesh_state_len() __attribute__((weak));
void ns_mesh_crypto_staged(void *m) __attribute__((weak));
void ns_mesh_leave(void *m) __attribute__((weak));
// A member about to restart says it is leaving (ctrldrop C11): 1 if it is a member.
uint32_t ns_mesh_leaving(void *m) __attribute__((weak));
uint32_t ns_mesh_dev_forge(void *m, uint32_t kind, const uint8_t *data, uint32_t len, int64_t now_us)
    __attribute__((weak));
// main.cpp: the persisted membership (/lfs/mesh.bin); store(nullptr, 0) erases it.
// Discovery (docs/design/mesh-discovery-invite.md §5; mesh_disc.rs, improv_ble_netstack.cpp).
uint32_t ns_mesh_discovery(void *m, int64_t now_us, uint8_t *beacon) __attribute__((weak));
void ns_mesh_ble_beacon(void *m, const uint8_t *rec, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_confirm(void *m, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_invite_held(void *m, int64_t now_us) __attribute__((weak));
// The BLE leg (mesh-discovery-invite.md §7; mesh_disc.rs) and the BLE host's link
// (blehost ble_ffi.rs, over netstack blemesh.rs).
void ns_mesh_ble_event(void *m, uint32_t ev, const uint8_t *addr, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_ble_rx(void *m, const uint8_t *frame, uint32_t len, int64_t now_us, int64_t event_us)
    __attribute__((weak));
uint32_t ns_mesh_ble_order(void *m, uint8_t *addr) __attribute__((weak));
uint32_t ns_mesh_ble_flush(void *m, int64_t now_us, int64_t anchor_us, int64_t interval_us,
                           uint32_t (*send)(const uint8_t *, uint32_t), uint32_t (*ready)(),
                           bool confirms) __attribute__((weak));
uint32_t ns_ble_mesh_event(uint8_t *addr) __attribute__((weak));
uint32_t ns_ble_mesh_take_frame(uint8_t *out, uint32_t cap) __attribute__((weak));
uint32_t ns_ble_mesh_connect(const uint8_t *addr, uint32_t gentle) __attribute__((weak));
void ns_ble_mesh_disconnect() __attribute__((weak));
uint32_t ns_ble_mesh_send(const uint8_t *frame, uint32_t len) __attribute__((weak));
uint32_t ns_ble_mesh_ready() __attribute__((weak));
uint32_t ns_ble_mesh_link() __attribute__((weak));
// Lamp power (power_ffi.rs): a touch sensor is bound as the toggle trigger.
bool lm_power_has_trigger() __attribute__((weak));
void lm_ble_mesh_beacon(const uint8_t *b) __attribute__((weak));
void lm_ble_mesh_scan(uint32_t permille) __attribute__((weak));
uint32_t lm_ble_mesh_take_beacon(uint8_t *out) __attribute__((weak));
void lm_ble_mesh_addr(uint8_t *out) __attribute__((weak));
// The link's queued frame to the controller now, and when the last connection event that
// brought data began (esp_timer us, 0: none yet).
void lm_ble_mesh_pump() __attribute__((weak));
int64_t lm_ble_mesh_event_us() __attribute__((weak));
void lm_ble_mesh_watch() __attribute__((weak));
int64_t lm_ble_mesh_arrived_us() __attribute__((weak));
// This lamp's kind for its beacon (0 C6 player; the P4's front end says 1).
uint32_t lm_mesh_kind() __attribute__((weak));
#ifndef LM_MESH_FRONTEND
// May this LED setup turn the mesh on (main.cpp, mesh_led_limit.h)? Unset: yes.
uint32_t lm_mesh_leds_ok() __attribute__((weak));
// Refusals of the memory Bluetooth asks for (is_bluetooth) since the first call (main.cpp).
uint32_t lm_heap_refused() __attribute__((weak));
#endif
uint32_t lm_mesh_state_load(uint8_t *buf, uint32_t cap) __attribute__((weak));
// safe_start.h (weak: the loader and the P4's front end have none).
bool lm_safe_start_active(void) __attribute__((weak));
uint32_t lm_mesh_state_store(const uint8_t *buf, uint32_t len) __attribute__((weak));
// main.cpp: drop the calling task (loopTask) strictly below the render task for a span of
// mesh work, returning its priority for lm_prio_restore. Crypto never blocks render (PR-40):
// loopTask shares render's priority while a client is on a settled link (#371), and a
// 10-55 ms ECDSA/ECDH there would round-robin with frames.
uint32_t lm_prio_below_render() __attribute__((weak));
void lm_prio_restore(uint32_t prio) __attribute__((weak));
// main.cpp: below-render work with a deadline (D-460, a TLS handshake) opens / closes; one
// open long enough makes render hold its reserved slice (half the CPU) until it is done.
void lm_bg_work_begin() __attribute__((weak));
void lm_bg_work_end() __attribute__((weak));
uint8_t *ns_mesh_xfer(void *m, uint32_t *cap) __attribute__((weak));
// Effect sharing (M6, mesh_blob.rs): scenes applied after the tick, on loopTask's stack.
void ns_mesh_scenes(void *m, int64_t now_us) __attribute__((weak));
uint32_t ns_mesh_take_dispatch(void *m, const uint8_t **frame, uint32_t *len) __attribute__((weak));
void ns_mesh_dispatch_done(void *m, uint32_t status, uint32_t code) __attribute__((weak));
// The member telemetry (#1424, mesh_gw.rs / mesh_blob.rs): what the scene being dispatched
// is (a share 3 / a catch-up 4, and its apply_at), and the record's mesh half (TmMesh).
uint32_t ns_mesh_dispatch_kind(void *m, uint32_t *apply_at) __attribute__((weak));
uint32_t ns_mesh_telemetry(void *m, int64_t now_us, int64_t sample_local_us, void *out) __attribute__((weak));
uint32_t ns_mesh_member_row(void *m, uint32_t k, int64_t now_us, uint8_t *out) __attribute__((weak));
// main.cpp: the load source of the next lm_mesh_member_dispatch.
void lm_tm_mesh_ctx(uint32_t source, uint32_t apply_at_ms) __attribute__((weak));
// main.cpp: a staged shared effect forgotten before the mesh frees it.
void lm_mesh_staged_cancel() __attribute__((weak));
uint32_t ns_mesh_status_due(void *m, int64_t now_us) __attribute__((weak));
void ns_mesh_conns(void *m, uint32_t ws, uint32_t ble) __attribute__((weak));
// Device-log reads through the gateway (docs/design/device-log.md L3, mesh_gw.rs). Member:
// the request waiting for this device's handler and its answer (one mesh frame). Gateway:
// an app arm that is a look control (`ns_mesh_app` sees every frame on a player; a front end
// that forwards one to its P4 says so here), holding reads off for 500 ms.
uint32_t ns_mesh_take_devlog(void *m, uint32_t *answer_cap) __attribute__((weak));
uint32_t ns_mesh_devlog_request(void *m, uint32_t max_bytes, uint8_t *out, uint32_t cap, uint32_t *asked)
    __attribute__((weak));
void ns_mesh_devlog_answer(void *m, const uint8_t *msg, uint32_t len) __attribute__((weak));
void ns_mesh_note_arm(void *m, uint32_t arm, int64_t now_us) __attribute__((weak));
// main.cpp / relay_main.cpp (L1's device-log server): answer `msg` (a ClientMessage{
// get_device_log} for THIS chip) into out[0..cap): the ServerMessage{device_log} length, or
// <= 0. Absent: a member does not answer reads over the mesh (the gateway times out).
int32_t lm_devlog_serve(const uint8_t *msg, uint32_t len, uint8_t *out, uint32_t cap) __attribute__((weak));
// The kiosk's return to the show for the group a visitor played (D-720, mesh_gw.rs).
int64_t ns_mesh_visitor_return(void *m, uint32_t group, uint32_t lead_ms, int64_t now_us) __attribute__((weak));
// main.cpp (the player; absent from the OTA loader): dispatch a relayed control as if the
// app sent it (0 ok, else *code), push a server frame to a connection, and the status inputs.
int32_t lm_mesh_member_dispatch(const uint8_t *in, uint32_t len, uint32_t *code) __attribute__((weak));
void lm_mesh_push(uint32_t conn, uint8_t *frame, uint32_t len) __attribute__((weak));
void lm_mesh_status_fill(uint32_t *fps, uint32_t *brightness, uint32_t *firmware) __attribute__((weak));
// The biggest .fxb this player loads (main.cpp: LM_FX_MAX_BYTES), for the mesh's member list
// (ns_mesh_caps). Absent (the P4 front end's relay): the member doesn't say.
uint32_t lm_fx_max_bytes(void) __attribute__((weak));
// The fixture's room pose for the mesh topology (the app's mesh map; later effects'
// peer_pos), asked at the same 1 Hz point on loopTask: -1 = no pose source (nothing is
// reported), 0 = unposed, 1 = posed: t[3] translation (m), q[4] rotation (x, y, z, w), the room
// name in room[0..*room_len) (at most room_cap). The player (main.cpp) reads it from the
// player core; a front end that does not run the player (the P4's C6, relay_main.cpp) fills it
// with its P4's pose. The neighbours need no hook: the mesh reads them from its own backhaul.
int32_t lm_mesh_pose_fill(float *t, float *q, uint8_t *room, uint32_t room_cap, uint32_t *room_len)
    __attribute__((weak));
// main.cpp (the player): the frame counter's mark in littlefs.
uint32_t lm_mesh_counter_load(uint64_t *mark) __attribute__((weak));
// relay_main.cpp (the P4's C6 front end, whose console isn't wired on the P4 boards): the
// mesh's console lines for the P4's console too. Null in the players and the loader.
void lm_mesh_console_tee(const char *line) __attribute__((weak));
uint32_t ns_mac_recv_rxv(uint8_t *out, uint32_t cap, uint8_t *rxv);
uint32_t ns_mac_tsf(uint32_t latch);
}

// The mesh's device key (M7): this device's TLS key, already parsed into MbedTLS (g_pk, the
// TLS server's). mesh_ffi.rs's DevKey holds only the public half; ECDH runs here, on
// loopTask (the TLS handshake's task, so the ECC peripheral is never shared concurrently).
extern "C" uint32_t lm_mesh_device_key(uint8_t *out) {
  if (!g_identity_installed || !mbedtls_pk_can_do(&g_pk, MBEDTLS_PK_ECKEY)) return 0;
  mbedtls_ecp_keypair *k = mbedtls_pk_ec(g_pk);
  size_t olen = 0;
  int r = mbedtls_ecp_point_write_binary(&k->MBEDTLS_PRIVATE(grp), &k->MBEDTLS_PRIVATE(Q),
                                         MBEDTLS_ECP_PF_UNCOMPRESSED, &olen, out, 65);
  return r == 0 && olen == 65 ? 1 : 0;
}

extern "C" uint32_t lm_mesh_ecdh(const uint8_t *peer, uint8_t *out) {
  if (!g_identity_installed || !mbedtls_pk_can_do(&g_pk, MBEDTLS_PK_ECKEY)) return 0;
  mbedtls_ecp_keypair *k = mbedtls_pk_ec(g_pk);
  mbedtls_ecp_point q;
  mbedtls_mpi z;
  mbedtls_ecp_point_init(&q);
  mbedtls_mpi_init(&z);
  int r = mbedtls_ecp_point_read_binary(&k->MBEDTLS_PRIVATE(grp), &q, peer, 65);
  if (r == 0) r = mbedtls_ecp_check_pubkey(&k->MBEDTLS_PRIVATE(grp), &q);
  if (r == 0) r = mbedtls_ecdh_compute_shared(&k->MBEDTLS_PRIVATE(grp), &z, &q, &k->MBEDTLS_PRIVATE(d), tls_rng, nullptr);
  if (r == 0) r = mbedtls_mpi_write_binary(&z, out, 32);
  mbedtls_mpi_free(&z);
  mbedtls_ecp_point_free(&q);
  return r == 0 ? 1 : 0;
}

namespace lm_mesh {

// Discovery only (in no mesh, listening for an open mesh; ns_mesh_get 10): the mesh's
// loopTask pass (tick, staging, pump, dispatch) runs every kListenPassUs instead of every
// loop, it sees only action frames (link_recv), and AP beacons are shed like other junk
// (members keep them as mesh time's reference; a listener needs none). A pass every loop
// and the mesh's RX path on every frame evicted the render task's entry path from the
// flash cache: ~4.5 K cycles a frame (fx_bench sweep16, #721); now ~0.9 K. An open mesh's
// adverts repeat and a join request retries every 2 s, so a quarter second between
// passes only delays a join by as much.
constexpr int64_t kListenPassUs = 250 * 1000;
volatile bool g_listen_only = false;
int64_t g_listen_next_us = 0;
// The scan duty last given to the BLE controller (discovery_pass); unknown after off().
uint32_t g_disc_scan = 0xFFFFFFFF;

// Mesh work (the tick, session crypto, joins, the app's mesh arms: grant and rotation-order
// verifies) runs below the render task, whatever loopTask's priority is (PR-40).
// `deadline`: the work has one (D-460: a client's TLS handshake), so a long span of it makes
// render hold its reserved slice (lm_bg_work_begin).
struct BelowRender {
  uint32_t prio;
  bool on;
  bool bg;
  explicit BelowRender(bool deadline = false)
      : prio(0), on(lm_prio_below_render != nullptr), bg(deadline && lm_bg_work_begin != nullptr) {
    if (on) prio = lm_prio_below_render();
    if (bg) lm_bg_work_begin();
  }
  ~BelowRender() {
    if (bg) lm_bg_work_end();
    if (on) lm_prio_restore(prio);
  }
};

// The tick's own stack, after the mesh in its heap block (zero RAM while off): its worst
// path is 11.1 KB (swarm's settings-bundle HMAC under NetOf::poll), which on top of
// netstack_loop's ~1.9 KB would overflow loopTask's 12 KB. MESH ON builds the mesh on it too
// (ns_mesh_create, ~3.2 KB in place; it ran on a separate 26 KB task before). The front end
// reserves x 1.3 (frontend_stack_bound_test); a player keeps 14 KB (painted high water
// ~6.6 KB): its DMA-capable heap is what a BLE mesh link's controller buffers draw on, and
// a member with a link has little more than 1 KB of it to spare.
#ifdef LM_MESH_FRONTEND
constexpr uint32_t kTickStack = 15 * 1024;  // the front end
#else
constexpr uint32_t kTickStack = 14 * 1024;
#endif

uint32_t block_len() { return (ns_mesh_size() + 15u) & ~15u; }
// The tick's mutex lives in the block, past the tick stack (in the bytes up to the class).
static_assert(sizeof(StaticSemaphore_t) <= lm_mesh_block::kLockAllowance, "mesh_ffi.rs LOCK_AND_HEAP counts 96 B");
StaticSemaphore_t *lock_slot(uint8_t *block) { return reinterpret_cast<StaticSemaphore_t *>(block + block_len() + kTickStack); }
// The whole allocation: mesh, tick stack and mutex, up to a heap size class start
// (mesh_block_class.h: a freed block of that size is found again whatever lands next to it).
uint32_t alloc_len() {
  return lm_mesh_block::alloc_len(block_len() + kTickStack + sizeof(StaticSemaphore_t), lm_mesh_block::kHeapOverhead);
}
// The block (mesh + tick stack + mutex) a MESH OFF kept, zeroed, for the next MESH ON. A freed block
// can't be had back: the heap (TLSF) searches from a request's size rounded up to its next
// size class (1 KB steps at 50 KB), so once the rest of the hole the block was cut from is in
// use, its own ~50.3 KB hole serves 50164 B at most and MESH ON failed with 80 KB free
// (mesh_effect late_joiner; split in two it is 156 B short too: the stack's 14336 B against a
// 14068 B remainder and a 14324 B next-largest hole). Kept until the next MESH ON or a reboot:
// off holds what on held, never more.
uint8_t *g_spare = nullptr;
#ifndef LM_MESH_FRONTEND
// The first bytes of a block given back to a phone (phone_net): held so the block grows again
// in place, which needs only its own bytes free, not a hole a heap size class up.
constexpr size_t kStub = 16;
uint8_t *g_stub = nullptr;
lm_mesh_phone_net::Net g_net;
#endif
uint8_t *tick_stack() { return ns_mesh_block(g_mesh) + block_len(); }
SemaphoreHandle_t tick_lock() { return reinterpret_cast<SemaphoreHandle_t>(ns_mesh_aux(g_mesh)[0]); }
void tick_on_stack() { ns_mesh_tick_staged(g_mesh); }
// After each tick, keep the mesh TX queue moving for at most this long (one frame in flight
// at a time: 1 Mb/s frames are ~2.5 ms each with the ACK).
constexpr int64_t kPumpBudgetUs = 3000;
// send_now's bound: one ACKed unicast per member, ~0.7 ms each, for a full mesh.
constexpr int64_t kSendNowBudgetUs = 12000;

// MESH ON builds the mesh on the tick's own stack (the tail of the heap block, idle until
// the first tick): ns_mesh_create builds every field in place in a frame of its own, so its
// worst path fits there. Before, it ran on a short-lived 26 KB task, which needed ~71 KB of
// free heap at once (block + task stack) and failed on a player with less (SilviasLamp: a
// 67.5 KB largest block, "no 26624-byte create stack").
struct CreateJob {
  uint8_t *block;
  uint32_t len;
  uint8_t mac[6];
  uint8_t ch;
  uint64_t mark;
  int64_t now_us;
  void *result;
};
CreateJob *g_create_job = nullptr;
void create_on_stack() {
  CreateJob *j = g_create_job;
  j->result = ns_mesh_create(j->block, j->len, j->mac, j->ch, j->mark, j->now_us);
}
// Bytes of the painted region [s, s + n) that were written (the stack grows down from s + n).
uint32_t painted_used(const uint8_t *s, uint32_t n) {
  uint32_t i = 0;
  while (i < n && s[i] == 0xA5) i++;
  return n - i;
}

// Mesh time (M4) maps RX-vector stamps onto esp_timer through the MAC's µs counter. Probe
// it: mode 1 = the free-running counter at 0x600AD000 (the RX vector's clock, found by the
// M4 r2 register scan), mode 2 = the TSF after the vendor latch (reads frozen on our
// netstack); a live counter advances with esp_timer. 0: neither (the Rust side falls back to
// M3's reap-lag floor).
uint8_t probe_tsf(bool verbose) {
  int32_t d[3] = {0, 0, 0};
  int64_t e[3] = {0, 0, 0};
  uint8_t mode = 0;
  for (uint32_t latch = 0; latch < 2; latch++) {
    int64_t t0 = esp_timer_get_time();
    uint32_t a = ns_mac_tsf(latch);
    while (esp_timer_get_time() - t0 < 300) {
    }
    int64_t t1 = esp_timer_get_time();
    uint32_t b = ns_mac_tsf(latch);
    d[latch + 1] = (int32_t)(b - a);
    e[latch + 1] = t1 - t0;
    if (!mode && d[latch + 1] > 0 && llabs((int64_t)d[latch + 1] - e[latch + 1]) <= 20) mode = (uint8_t)(latch + 1);
  }
  if (verbose || !mode)
    Console().printf("[mesh] tsf probe mac_d=%ld latch_d=%ld esp_d=%lld mode=%u tsf=%lu esp=%lld\n", (long)d[1], (long)d[2],
                  (long long)e[1], mode, (unsigned long)ns_mac_tsf(mode == 2), (long long)esp_timer_get_time());
  return mode;
}

void tee(const char *line) {
  if (lm_mesh_console_tee) lm_mesh_console_tee(line);
}

void print_heap(const char *what) {
  char line[120];
  snprintf(line, sizeof line, "[mesh] heap %s free=%lu min=%lu largest=%lu\n", what,
           (unsigned long)esp_get_free_heap_size(), (unsigned long)esp_get_minimum_free_heap_size(),
           (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
  Console().print(line);
  tee(line);
}

// Why the last on() failed, for the app's answer (mesh_gw.rs aerr): 10 = NO_MEMORY (value:
// the bytes it needed in one block), 9 = UNSUPPORTED (not built in, or the build refused).
uint32_t g_on_fail_err = 0, g_on_fail_value = 0;
// `MESH ON force` (console, dev): turn on even under the heap floor (on() below).
bool g_on_force = false;
// The mesh is on under the heap floor (a stored membership with many LEDs, or forced), and
// what was left after its block: MeshState.listen state 7 for the app while it runs.
bool g_on_low = false;
uint32_t g_on_low_free = 0;
bool has_state();

bool on() {
  g_on_fail_err = 9;
  g_on_fail_value = 0;
  if (g_mesh) {
    Console().printf("[mesh] ok on (already)\n");
    return true;
  }
  if (!ns_mesh_size) {
    Console().printf("[mesh] fail on: not built into this image\n");
    return false;
  }
  print_heap("before_on");
  uint32_t len = alloc_len();
#ifndef LM_MESH_FRONTEND
  if (lm_mesh_leds_ok && !lm_mesh_leds_ok()) {
    Console().printf("[mesh] fail on: too many LEDs for the mesh and a phone\n");
    g_on_fail_err = 10;
    g_on_fail_value = len;
    return false;
  }
#endif
#ifndef LM_MESH_FRONTEND
  if (g_stub != nullptr) {  // given back to a phone (phone_net): grown again where it was
    if (void *b = heap_caps_realloc(g_stub, len, MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL)) {
      g_spare = static_cast<uint8_t *>(b);
      g_stub = nullptr;
    }
  }
#endif
  // A fresh block must leave the player's heap floor: on a lamp with many LEDs (its buffers
  // sized at boot) the block fits in one piece but left 10-20 KB free, and a phone's
  // Bluetooth connection (~10 KB) took the rest. A kept block (g_spare) is already held.
  // A stored membership is never refused (lm_mesh_disc_pause::on_policy): it rejoins, warned.
  const uint32_t free_before = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
  const bool stored = has_state();
  const auto policy = lm_mesh_disc_pause::on_policy(free_before, len, stored, g_on_force, g_spare != nullptr);
  g_on_low = false;
  if (policy == lm_mesh_disc_pause::On::kWarn) {
    Console().printf("[mesh] warn on: leaves %lu B free, under the %lu B heap floor (%s)\n",
                     (unsigned long)(free_before > len ? free_before - len : 0),
                     (unsigned long)lm_mesh_disc_pause::kHeapFloor,
                     stored ? "a stored membership: it rejoins its mesh" : "MESH ON force");
    g_on_low = true;
    g_on_low_free = free_before > len ? free_before - len : 0;
  } else if (policy == lm_mesh_disc_pause::On::kRefuse) {
    Console().printf("[mesh] fail on: would leave %lu B free, under the %lu B heap floor (needs %lu free; MESH ON force to override)\n",
                     (unsigned long)(free_before > len ? free_before - len : 0),
                     (unsigned long)lm_mesh_disc_pause::kHeapFloor,
                     (unsigned long)(len + lm_mesh_disc_pause::kHeapFloor));
    g_on_fail_err = 10;
    g_on_fail_value = len + lm_mesh_disc_pause::kHeapFloor;
    return false;
  }
  uint8_t *block = g_spare;
  const bool kept = block != nullptr;
  g_spare = nullptr;
  if (!block) block = static_cast<uint8_t *>(heap_caps_malloc(len, MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
  SemaphoreHandle_t lock = block ? xSemaphoreCreateMutexStatic(lock_slot(block)) : nullptr;
  if (!block) {
    Console().printf("[mesh] fail on: no %lu-byte block\n", (unsigned long)len);
    print_heap("on_failed");
    g_on_fail_err = 10;
    g_on_fail_value = len;
    return false;
  }
  uint64_t mark = 0;
  if (lm_mesh_counter_load) lm_mesh_counter_load(&mark);
  CreateJob j = {};
  j.block = block;
  j.len = ns_mesh_size();
  memcpy(j.mac, OUR_MAC, 6);
  j.ch = g_chan;
  j.mark = mark;
  j.now_us = esp_timer_get_time();
  uint8_t *stack = block + block_len();
  memset(stack, 0xA5, kTickStack);
  g_create_job = &j;
  esp_execute_shared_stack_function(lock, stack, kTickStack, create_on_stack);
  g_create_job = nullptr;
  const uint32_t create_used = painted_used(stack, kTickStack);
  if (!j.result) {
    vSemaphoreDelete(lock);  // before the memset: it lives in the block
    memset(block, 0, len);
    g_spare = block;  // kept: a fresh malloc of it could fail the same way
    Console().printf("[mesh] fail on: create refused\n");
    return false;
  }
  g_mesh = j.result;
#ifndef LM_MESH_FRONTEND
  g_net.clear();
#endif
  ns_mesh_aux(g_mesh)[0] = reinterpret_cast<uintptr_t>(lock);
  memset(tick_stack(), 0xA5, kTickStack);  // painted: MESH INFO reports its high water
  ns_mesh_set(g_mesh, 5, probe_tsf(true));
  if (lm_ble_mesh_addr) {  // discovery: hellos name the BLE address's low 16 bits
    uint8_t a[6] = {0};
    lm_ble_mesh_addr(a);
    ns_mesh_set(g_mesh, 15, (uint32_t)a[0] | (uint32_t)a[1] << 8);
  }
  ns_mesh_set(g_mesh, 16, lm_mesh_kind ? lm_mesh_kind() : 0);
  // The persisted membership (M7): this fixture rejoins its mesh.
  if (lm_mesh_state_load && ns_mesh_restore && ns_mesh_state_len) {
    uint32_t cap = ns_mesh_state_len();
    uint8_t *st = static_cast<uint8_t *>(malloc(cap));
    if (st) {
      uint32_t n = lm_mesh_state_load(st, cap);
      bool bad = n && !ns_mesh_restore(g_mesh, st, n, esp_timer_get_time());
      memset(st, 0, cap);  // the state holds the mesh key and site secret
      free(st);
      if (bad && lm_mesh_state_store) {
        // Unusable (another version, torn): forget it rather than mesh on every boot.
        Console().printf("[mesh] stored state unusable: erased %s\n", lm_mesh_state_store(nullptr, 0) ? "ok" : "FAILED");
      }
    }
  }
  // A restored mesh-only member camps before the join can start (§18).
  if (uint8_t camp = static_cast<uint8_t>(ns_mesh_get(g_mesh, 16))) wifi_camp(camp);
  {
    char line[140];
    snprintf(line, sizeof line, "[mesh] ok on block=%lu%s counter_mark=%llu create_stack_used=%lu/%lu ch=%u\n",
             (unsigned long)len, kept ? " (kept)" : "", (unsigned long long)mark, (unsigned long)create_used,
             (unsigned long)kTickStack, g_chan);
    Console().print(line);
    tee(line);
  }
  print_heap("after_on");
  return true;
}

void off() {
  g_on_low = false;
  if (g_camp_ch) wifi_camp(0);  // out of the mesh: a mesh-only lamp joins Wi-Fi again (§18)
  g_listen_only = false;
  g_listen_next_us = 0;
  // Discovery stops with the mesh: no beacon in the advert, no scanning.
  if (lm_ble_mesh_beacon) lm_ble_mesh_beacon(nullptr);
  if (lm_ble_mesh_scan) lm_ble_mesh_scan(0);
  g_disc_scan = 0xFFFFFFFF;
  if (!g_mesh) {
    Console().printf("[mesh] ok off (already)\n");
    return;
  }
  // The mesh's BLE link closes with it: left up, the peer kept counting this lamp as its
  // neighbour and held its one mesh connection (the forced-link HITL, #1200).
  if (ns_ble_mesh_disconnect) ns_ble_mesh_disconnect();
  void *m = g_mesh;
  SemaphoreHandle_t lock = tick_lock();
  if (lm_mesh_staged_cancel) lm_mesh_staged_cancel();  // the render task drops our frame first (M6)
  g_mesh = nullptr;
  uint8_t *block = static_cast<uint8_t *>(ns_mesh_destroy(m));
  vSemaphoreDelete(lock);  // before the memset: it lives in the block
  if (block) {
    memset(block, 0, alloc_len());  // it held the mesh key and sessions
    g_spare = block;                // for the next MESH ON (see g_spare)
  }
  Console().printf("[mesh] ok off\n");
  print_heap("after_off");
}

// After a pass: persist the membership if it changed (heap scratch, freed at once: the
// transport keeps no buffer for it), and turn the mesh off if it left its mesh.
void persist() {
  if (!ns_mesh_persist || !ns_mesh_get(g_mesh, 9)) return;
  const int64_t t0 = esp_timer_get_time();
  uint32_t cap = ns_mesh_state_len();
  uint8_t *b = static_cast<uint8_t *>(malloc(cap));
  if (!b) return;  // retried next pass (dirty stays set only if persist was not called)
  int32_t r = ns_mesh_persist(g_mesh, b, cap);
  if (r != 0 && lm_mesh_state_store) {
    uint32_t ok = lm_mesh_state_store(r > 0 ? b : nullptr, r > 0 ? (uint32_t)r : 0);
    Console().printf("[mesh] state %s %s us=%lu\n", r > 0 ? "saved" : "erased", ok ? "ok" : "FAILED",
                  (unsigned long)(esp_timer_get_time() - t0));
  }
  memset(b, 0, cap);
  free(b);
}

void crypto_on_stack() { ns_mesh_crypto_staged(g_mesh); }

// The tick stack's high water (tick, session crypto and joins, MbedTLS's ROM frames
// included): the painted bytes the deepest pass never touched.
uint32_t tick_stack_used() {
  const uint8_t *s = tick_stack();
  uint32_t i = 0;
  while (i < kTickStack && s[i] == 0xA5) i++;
  return kTickStack - i;
}

void report(uint32_t what) {
  char line[640];
  int64_t now = esp_timer_get_time();
  // Until the group's first empty line (mesh_ffi.rs REPORT_MAX_LINES bounds every group).
  for (uint32_t i = 0; i < kMeshReportMaxLines; i++) {
    if (!ns_mesh_report(g_mesh, what, i, reinterpret_cast<uint8_t *>(line), sizeof line, now)) break;
    Console().printf("%s\n", line);
    tee(line);
    delay(20);  // the console drops what the CDC buffer can't hold (TX timeout 0; r5 lost lines at 5 ms)
  }
}

// The render task's staged effect load (mesh M6) on the tick stack: a load (parse, arena,
// the JIT build) is deeper than the render task's stack. Under the tick stack's lock: a tick
// in progress finishes first (it never waits on the player mutex the caller holds).
uint32_t (*g_stack_fn)(void) = nullptr;
uint32_t g_stack_ret = 0;
void stack_fn_trampoline() { g_stack_ret = g_stack_fn(); }

// A listener's pass is due every kListenPassUs: true while it is not (out of line and cold,
// so the members' hot path keeps its layout).
__attribute__((noinline, cold)) bool listen_wait() {
  const int64_t t = esp_timer_get_time();
  if (t < g_listen_next_us) return true;
  g_listen_next_us = t + kListenPassUs;
  return false;
}
// Member: the device-log request the mesh holds (L3), answered from this chip's handler
// with at most one mesh frame (`acap`): the handler sizes its reply to the room it is given,
// so it is asked again with less data until the whole reply fits the frame. `x` is the mesh
// block's transfer buffer (ns_mesh_xfer): the request at its start, the reply after it.
__attribute__((noinline, cold)) void serve_devlog(uint8_t *x, uint32_t xcap) {
  constexpr uint32_t kReq = 64;
  if (xcap <= kReq + 256) return;
  uint32_t acap = 0;
  if (!ns_mesh_take_devlog(g_mesh, &acap)) return;
  int32_t n = -1;
  uint32_t max = 0;  // first: what the gateway asked (at most one frame's worth)
  for (int pass = 0; lm_devlog_serve && pass < 4; pass++) {
    uint32_t asked = 0;
    const uint32_t rn = ns_mesh_devlog_request(g_mesh, max, x, kReq, &asked);
    if (!rn) break;
    n = lm_devlog_serve(x, rn, x + kReq, xcap - kReq);
    if (n <= 0 || (uint32_t)n <= acap) break;
    // Too big for the frame: ask for that much less data (a binary part rounds down to
    // whole records), never for 0 (that is "the device's cap").
    const uint32_t over = (uint32_t)n - acap;
    n = -1;
    if (asked <= over + 1) break;
    max = asked - over;
  }
  ns_mesh_devlog_answer(g_mesh, x + kReq, n > 0 ? (uint32_t)n : 0);
}

// Discovery (docs/design/mesh-discovery-invite.md §5), once per pass: the beacons the BLE
// scan heard go to the stack; the stack's duties set the advert's beacon and the scan duty
// (the controller duty-cycles it). Never on a gateway's or a controlled lamp's radio time:
// mesh_disc.rs `duties` returns no scan for them (§8).
void discovery_pass() {
  if (!ns_mesh_discovery || !lm_ble_mesh_beacon || !lm_ble_mesh_scan) return;
  const int64_t now = esp_timer_get_time();
  uint8_t rec[12];
  for (int i = 0; i < 8 && lm_ble_mesh_take_beacon && lm_ble_mesh_take_beacon(rec); i++)
    ns_mesh_ble_beacon(g_mesh, rec, now);
  // A lamp with a touch sensor says so: a held invite then waits for a touch (HELLO_TOUCH).
  ns_mesh_set(g_mesh, 21, lm_power_has_trigger && lm_power_has_trigger() ? 1 : 0);
  uint8_t b[5] = {0};
  const uint32_t d = ns_mesh_discovery(g_mesh, now, b);
  lm_ble_mesh_beacon((d & 1) ? b : nullptr);  // unchanged data: no HCI traffic
  const uint32_t scan = d >> 16;
  if (scan != g_disc_scan) {
    g_disc_scan = scan;
    lm_ble_mesh_scan(scan);
    Console().printf("[disc] scan %lu permille\n", (unsigned long)scan);
  }
}

// The BLE leg (docs/design/mesh-discovery-invite.md §7), before the tick: the BLE host's link
// events and the frames its link delivered go to the stack (as the air's do, by the tick).
void ble_pass_in(int64_t now) {
  if (!ns_mesh_ble_event || !ns_ble_mesh_event || !ns_ble_mesh_take_frame) return;
  uint8_t a[6];
  for (int i = 0; i < 4; i++) {
    const uint32_t ev = ns_ble_mesh_event(a);
    if (!ev) break;
    ns_mesh_ble_event(g_mesh, ev, a, now);
  }
  // The last time beacon arrived: its stamp holds, or came too late to be used.
  const int64_t arrived = lm_ble_mesh_arrived_us ? lm_ble_mesh_arrived_us() : 0;
  if (arrived) ns_mesh_ble_event(g_mesh, 4, nullptr, arrived);
  uint8_t f[320];  // a p2p frame with a full mesh body (blemesh FRAME_MAX); loopTask's stack
  for (int i = 0; i < 4; i++) {
    const uint32_t n = ns_ble_mesh_take_frame(f, sizeof f);
    if (!n) break;
    ns_mesh_ble_rx(g_mesh, f, n, now, lm_ble_mesh_event_us ? lm_ble_mesh_event_us() : 0);
  }
}

// What the tick queued for the link goes to the controller. A time beacon's departure is the
// next connection event, predicted from the last one that brought data.
void ble_flush(int64_t now) {
  const bool confirms = lm_ble_mesh_pump && lm_ble_mesh_watch && lm_ble_mesh_arrived_us;
  const uint32_t sent = ns_mesh_ble_flush(g_mesh, now, lm_ble_mesh_event_us ? lm_ble_mesh_event_us() : 0,
                                          (int64_t)improv_ble_conn_interval() * 1250, ns_ble_mesh_send,
                                          ns_ble_mesh_ready, confirms);
  if (!sent) return;
  if (lm_ble_mesh_pump) lm_ble_mesh_pump();
  if (sent >> 31) lm_ble_mesh_watch();
}

// After the tick: the leg's order to the BLE host (connect, close), then what the tick queued.
void ble_pass_out() {
  if (!ns_mesh_ble_order || !ns_mesh_ble_flush || !ns_ble_mesh_connect || !ns_ble_mesh_send || !ns_ble_mesh_ready) return;
  const int64_t now = esp_timer_get_time();
  uint8_t a[6];
  switch (const uint32_t order = ns_mesh_ble_order(g_mesh, a)) {
    case 1:
    case 3:
      if (!ns_ble_mesh_connect(a, order == 3)) ns_mesh_ble_event(g_mesh, 3, a, now);  // not advertising: fails now
      break;
    case 2:
      ns_ble_mesh_disconnect();
      break;
  }
  ble_flush(now);
}

// Send what an app message just queued for the members now, before this fixture applies its
// own part and before the reply to the app is written. Both can take over 100 ms (an effect
// load, a phone on a slow link) in which no pass runs: a brightness sent 150 ms ahead then
// reached a member after its apply time (mesh_app_e2e, train 1226-443).
void send_now() {
  if (!ns_mesh_stage_now) return;
  const int64_t t0 = esp_timer_get_time();
  if (!ns_mesh_stage_now(g_mesh, t0)) return;
  esp_execute_shared_stack_function(tick_lock(), tick_stack(), kTickStack, tick_on_stack);
  while (ns_mesh_pump(g_mesh, esp_timer_get_time()) || ns_mesh_get(g_mesh, 18)) {
    if (esp_timer_get_time() - t0 >= kSendNowBudgetUs) break;  // the rest: the next pass
  }
  if (ns_mesh_ip_flush) ns_mesh_ip_flush(g_mesh, esp_timer_get_time());
  if (ns_mesh_ble_flush && ns_ble_mesh_send && ns_ble_mesh_ready) ble_flush(esp_timer_get_time());
}

// One loop pass while the mesh is on. `assoc`: associated to the AP (the join is DONE).
void service(bool assoc) {
  g_listen_only = ns_mesh_get(g_mesh, 10) != 0;
  // A listener runs a pass only now and then, unless a BLE link is up: an invite, a join and
  // its answers then ride the link at the link's pace.
  const bool linked = ns_ble_mesh_link && ns_ble_mesh_link();
  if (g_listen_only && !linked && listen_wait()) return;
  discovery_pass();
  BelowRender below;  // the whole pass: tick (joins, rotation orders), crypto job, persist
  // The TSF next to esp_timer (mesh time's RX-stamp mapping; a wide bracket is skipped).
  if (uint32_t mode = ns_mesh_get(g_mesh, 5)) {
    int64_t e0 = esp_timer_get_time();
    uint32_t tsf = ns_mac_tsf(mode == 2);
    int64_t e1 = esp_timer_get_time();
    ns_mesh_clock(g_mesh, e0, tsf, e1);
  }
  static const uint8_t kNoAp[6] = {0, 0, 0, 0, 0, 0};
  ns_mesh_set_ap(g_mesh, assoc ? g_bssid : kNoAp);
  int64_t now = esp_timer_get_time();
  ble_pass_in(now);
  uint8_t radio = g_hop.active() ? 0 : g_chan;  // a background sweep has the radio elsewhere
  ns_mesh_stage(g_mesh, now, radio, assoc ? g_chan : 0);
  esp_execute_shared_stack_function(tick_lock(), tick_stack(), kTickStack, tick_on_stack);
  // Mesh-only (§18): the tick says where a camped radio belongs (0: not camping).
  {
    const uint8_t camp = static_cast<uint8_t>(ns_mesh_get(g_mesh, 16));
    if (camp != g_camp_ch) wifi_camp(camp);
  }
  // Session crypto (M7: a grant's ECDSA verify, an ECDH), one job per pass, on the tick's
  // stack, on loopTask: below the render task, never per command (design §7.9).
  if (ns_mesh_crypto_staged && ns_mesh_get(g_mesh, 8))
    esp_execute_shared_stack_function(tick_lock(), tick_stack(), kTickStack, crypto_on_stack);
  const int64_t t0 = esp_timer_get_time();
  while (ns_mesh_pump(g_mesh, esp_timer_get_time()) && esp_timer_get_time() - t0 < kPumpBudgetUs) {
  }
  // The IP leg's datagrams the tick queued (host members): sent here, on loopTask's stack
  // (a CCMP-encrypting send has no room on the tick's), below render.
  if (ns_mesh_ip_flush) ns_mesh_ip_flush(g_mesh, esp_timer_get_time());
  ble_pass_out();
  // Relayed control for this member (M5): dispatched here, on loopTask's stack, like an app
  // message; at most two per pass (the inbox holds two). Buffers are the mesh block's
  // (ns_mesh_xfer): the transport keeps no static ones (desk #68).
  uint32_t xcap = 0;
  uint8_t *x = ns_mesh_xfer(g_mesh, &xcap);
  if (lm_mesh_member_dispatch) {
    for (int i = 0; i < 2; i++) {
      uint32_t op = 0;
      uint32_t cn = ns_mesh_take_control(g_mesh, x, xcap, &op);
      if (!cn) break;
      uint32_t code = 0;
      int32_t st = lm_mesh_member_dispatch(x, cn, &code);
      ns_mesh_control_done(g_mesh, st == 0 ? 0 : 1, code);
#if defined(LM_MESH_DEVKEY)
      Console().printf("[mesh] ctl applied op=%lu st=%ld\n", (unsigned long)op, (long)st);  // HITL latency stamp
#endif
    }
  }
  // A device-log read for this member (L3): after its relayed controls, at most one per pass
  // (and per 200 ms: the mesh's own cap), clamped to one mesh frame.
  if (ns_mesh_take_devlog) serve_devlog(x, xcap);
  // Effect sharing (M6): a scene's blobs applied (staged for the render task, or loaded),
  // the gateway's second phase and catch-ups; on loopTask's stack, like relayed control.
#ifndef LM_MESH_FRONTEND
  if (ns_mesh_look) ns_mesh_look(g_mesh, esp_timer_get_time());  // no copy of fx.pb left behind
#endif
  if (ns_mesh_scenes) ns_mesh_scenes(g_mesh, esp_timer_get_time());
  // ... and the frames a scene dispatches (its effect if loaded now, its state frames).
  if (ns_mesh_take_dispatch && lm_mesh_member_dispatch) {
    for (int i = 0; i < 8; i++) {
      const uint8_t *f = nullptr;
      uint32_t fl = 0;
      if (!ns_mesh_take_dispatch(g_mesh, &f, &fl)) break;
      if (ns_mesh_dispatch_kind && lm_tm_mesh_ctx) {
        uint32_t at = 0;
        const uint32_t kind = ns_mesh_dispatch_kind(g_mesh, &at);
        lm_tm_mesh_ctx(kind, at);
      }
      uint32_t code = 0;
      int32_t st = lm_mesh_member_dispatch(f, fl, &code);
      ns_mesh_dispatch_done(g_mesh, st == 0 ? 0 : 1, code);
    }
  }
  // Finished mesh_send results (want_reply): pushed to the connection that sent them.
  {
    uint32_t conn = 0;
    uint32_t rn = ns_mesh_take_result(g_mesh, x, xcap, &conn);
    if (rn && lm_mesh_push) lm_mesh_push(conn, x, rn);
  }
  // The status members broadcast (and the gateway lists), once a second.
  int64_t snow = esp_timer_get_time();
  if (ns_mesh_status_due(g_mesh, snow)) {
    // Ranging reads the ACK stamps out of each RX vector: settle them while it is on.
    ns_mac_rxv_settle(nullptr, ns_mesh_get(g_mesh, 17) ? kRxvSettleSpins : 0);
    uint32_t fps = 0, bright = 0, fw = 0;
    if (lm_mesh_status_fill) lm_mesh_status_fill(&fps, &bright, &fw);
    ns_mesh_status(g_mesh, fps, (uint32_t)esp_get_free_heap_size(), (uint32_t)esp_get_minimum_free_heap_size(), bright,
                   (uint32_t)(snow / 1000000), fw);
    if (lm_incident_busy_total) lm_incident_busy_total(ns_mesh_get(g_mesh, 15));  // a BUSY storm: a record
    if (ns_mesh_caps && lm_fx_max_bytes) {
      // ... and where we are on the LAN, so the app can reach us without having saved us.
      uint8_t ip[4] = {0, 0, 0, 0};
      if (!lm_lan_ipv4 || !lm_lan_ipv4(ip)) memset(ip, 0, sizeof ip);
      ns_mesh_caps(g_mesh, lm_fx_max_bytes(), ip);
    }
    // ... and the room pose for the topology (no pose source: none is reported).
    if (ns_mesh_pose && lm_mesh_pose_fill) {
      float t[3] = {0, 0, 0}, q[4] = {0, 0, 0, 1};
      uint8_t room[17];  // the mesh keeps 16 bytes, cut on a UTF-8 boundary (one more to see it)
      uint32_t room_len = 0;
      int32_t posed = lm_mesh_pose_fill(t, q, room, sizeof room, &room_len);
      if (posed >= 0) ns_mesh_pose(g_mesh, (uint32_t)posed, t, q, room, room_len > sizeof room ? sizeof room : room_len);
    }
  }
  char buf[400];
  uint32_t n = ns_mesh_take_log(g_mesh, reinterpret_cast<uint8_t *>(buf), sizeof buf - 1);
  if (n) {
    buf[n] = 0;
    Console().print(buf);
    tee(buf);
  }
  persist();
  if (ns_mesh_get(g_mesh, 7)) off();  // left the mesh (app, console or the admin's eject)
}

}  // namespace lm_mesh

extern "C" uint32_t lm_mesh_on_tick_stack(uint32_t (*fn)(void)) {
  if (!g_mesh) return fn();  // no mesh, no staged share: nothing deep to run
  lm_mesh::g_stack_fn = fn;
  esp_execute_shared_stack_function(lm_mesh::tick_lock(), lm_mesh::tick_stack(), lm_mesh::kTickStack,
                                    lm_mesh::stack_fn_trampoline);
  return lm_mesh::g_stack_ret;
}

// The tick stack's fewest free bytes since MESH ON, for the status [stack] line (`meshtick=`).
// Everything that runs on it counts: the tick, session crypto, joins and the staged FX load
// (lm_mesh_on_tick_stack). D-966 step 1: the peak a smaller tick stack is sized from, over
// every HITL run's serial log. UINT32_MAX with the mesh off (nothing to report).
extern "C" uint32_t lm_mesh_tick_stack_free() {
  if (!g_mesh) return UINT32_MAX;
  return lm_mesh::kTickStack - lm_mesh::tick_stack_used();
}

// One MESH INFO / NB / STATS line (`what` 0 / 1 / 2, line `idx`) into `out`: its length,
// 0 when the mesh is off or there is no such line. The front end (relay_main.cpp) sends its
// MESH INFO to the P4's console, its own console being unwired on the P4 boards.
// (lm_mesh_report_max_lines: how many to ask for at most; the group ends at its first 0.)
extern "C" uint32_t lm_mesh_report_max_lines() { return kMeshReportMaxLines; }
extern "C" uint32_t lm_mesh_report_line(uint32_t what, uint32_t idx, char *out, uint32_t cap) {
  if (!g_mesh || cap == 0) return 0;
  return ns_mesh_report(g_mesh, what, idx, reinterpret_cast<uint8_t *>(out), cap, esp_timer_get_time());
}

// An app arm a front end handled without lm_mesh_app (forwarded to its P4): a look control
// holds the mesh's device-log reads off (mesh_gw.rs ns_mesh_note_arm).
extern "C" void lm_mesh_note_arm(uint32_t arm) {
  if (g_mesh && ns_mesh_note_arm) ns_mesh_note_arm(g_mesh, arm, esp_timer_get_time());
}

// Whether the mesh is on (the front end keeps its P4's effect frame only while it is): in a
// mesh, not only listening for an open one to join (discovery, mesh.md §7.3a).
// The record's mesh half (telemetry_record.h TmMesh) for main.cpp / relay_main.cpp: 0 while
// the mesh is off or this device is no member. Loop task.
extern "C" uint32_t lm_mesh_telemetry(int64_t sample_local_us, void *out) {
  if (g_mesh == nullptr || !ns_mesh_telemetry) return 0;
  return ns_mesh_telemetry(g_mesh, esp_timer_get_time(), sample_local_us, out);
}
// Row `k` of the mesh's member records (DEVICE_LOG_MEMBER, mesh_topic.rs member_row) for
// main.cpp's member_serve: 0 past the last, or while the mesh is off. Loop task.
extern "C" uint32_t lm_mesh_member_row(uint32_t k, uint8_t *out) {
  if (g_mesh == nullptr || !ns_mesh_member_row) return 0;
  return ns_mesh_member_row(g_mesh, k, esp_timer_get_time(), out);
}
extern "C" uint32_t lm_mesh_on_now() { return g_mesh != nullptr && !ns_mesh_get(g_mesh, 10); }

namespace lm_mesh {

// Discovery (open meshes, "show mode", docs/design/mesh.md §7.3a): a fixture in no mesh runs
// its mesh only to listen for an open mesh's adverts, and joins the first it hears (as a full
// member, persisted like a provisioned one). Only when the mesh block fits (as for a member:
// the device runs the same mesh once it joins) and the heap keeps this much besides for the
// player (effects, TLS); otherwise it stays off, as before. Total free, not contiguous: on a
// C6 player the largest block is only just the mesh's (bench, 2026-12-03: 63 KB of 85 KB
// free), and a member there runs at about 34 KB free. The headroom keeps a fresh lamp's
// first provisioning above the player's heap floor: floor + a BLE connection + the rest of
// setup (mesh_disc_pause.h kHeadroom, #1360; it was 16 KB, and provisioning dipped to 20 KB).
constexpr uint32_t kDiscoverHeadroom = lm_mesh_disc_pause::kHeadroom;
// `MESH DISCOVER off`: no discovery until the next boot (or `MESH DISCOVER on`).
bool g_discover_off = false;

// A membership is persisted (this fixture is in a mesh).
bool has_state() {
  if (!lm_mesh_state_load) return false;
  uint8_t probe[8];
  const bool any = lm_mesh_state_load(probe, sizeof probe) != 0;
  memset(probe, 0, sizeof probe);
  return any;
}

// Discovery is paused for a BLE central (discovery_central, below).
bool g_disc_paused = false;

// A discovery that found no room, waiting to try again (lm_mesh_disc_pause::retry_delay_ms:
// bounded backoff, never given up). What it last saw, for the log and MESH INFO.
struct DiscWait {
  bool pending = false;
  int64_t at_us = 0;
  uint32_t tries = 0;
  uint32_t largest = 0, free_now = 0, block = 0, need_free = 0;
  bool short_block = false;  // no block in one piece (else: the headroom)
};
DiscWait g_disc_wait;

// The boot's own discovery attempt: the free heap of a lamp with no app or phone yet, and
// what an attempt needs. Short of it, there is never room at this LED count.
struct BootRoom {
  bool tried = false;
  uint32_t free = 0, need = 0;
};
BootRoom g_boot_room;

// Never room for discovery at this LED count (BootRoom), and about the most LEDs at which
// there would be: the LED buffers are sized at boot for the configured LEDs, so each one
// fewer frees its share of them (main.cpp led_buffer_bytes). 0 = unknown.
bool too_many_leds() { return g_boot_room.tried && g_boot_room.free < g_boot_room.need; }
uint32_t max_listen_leds() {
  const uint32_t leds = lm_led_cap_now ? lm_led_cap_now() : 0;
  const uint32_t bytes = lm_led_buffer_bytes_now ? lm_led_buffer_bytes_now() : 0;
  if (!too_many_leds() || leds == 0 || bytes == 0) return 0;
  const uint32_t per_led = (bytes + leds - 1) / leds;
  const uint32_t fewer = (g_boot_room.need - g_boot_room.free + per_led - 1) / per_led;
  return fewer >= leds ? 0 : (leds - fewer) / 10 * 10;
}

void discover(const char *why) {
  if (g_mesh || g_discover_off || !ns_mesh_size || !ns_mesh_set) {
    g_disc_wait.pending = false;
    return;
  }
  const uint32_t block = alloc_len();
  const uint32_t largest = (uint32_t)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
  const uint32_t free_now = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
  if (strcmp(why, "boot") == 0) {  // what an idle lamp has (no app, no phone yet): MeshState.listen
    g_boot_room.tried = true;
    g_boot_room.free = free_now;
    g_boot_room.need = block + kDiscoverHeadroom;
  }
  if (!g_spare && (largest < block || free_now < block + kDiscoverHeadroom)) {
    DiscWait &w = g_disc_wait;
    w.tries = w.pending ? w.tries + 1 : 0;
    w.pending = true;
    const uint32_t wait_ms = lm_mesh_disc_pause::retry_delay_ms(w.tries);
    w.at_us = esp_timer_get_time() + (int64_t)wait_ms * 1000;
    w.largest = largest;
    w.free_now = free_now;
    w.block = block;
    w.need_free = block + kDiscoverHeadroom;
    w.short_block = largest < block;
    // "fragmented": the bytes are free but not in one piece (mesh_disc_pause.h fragmented).
    Console().printf("[mesh] discovery: off (%s; largest free block %lu, free %lu; needs %lu and %lu); retry %lu in %lu s%s\n",
                  why, (unsigned long)largest, (unsigned long)free_now, (unsigned long)block,
                  (unsigned long)(block + kDiscoverHeadroom), (unsigned long)(w.tries + 1),
                  (unsigned long)(wait_ms / 1000),
                  lm_mesh_disc_pause::fragmented(free_now, largest, block) ? " (fragmented)" : "");
    return;
  }
  if (!on()) return;  // on() logs why (fail on: ...); the retry stays scheduled
  ns_mesh_set(g_mesh, 14, 1);
  if (g_disc_wait.pending) {
    Console().printf("[mesh] discovery: room again after %lu retries\n", (unsigned long)g_disc_wait.tries + 1);
  }
  g_disc_wait.pending = false;
  Console().printf("[mesh] discovery: in no mesh (%s); listening for an open mesh to join\n", why);
}

// Each loop pass: a declined discovery tries again when its wait is up. Cheap until then
// (a compare); a lamp that meanwhile joined a mesh, turned discovery off, or is paused for a
// central drops the wait (a resume tries afresh).
void discovery_retry() {
  DiscWait &w = g_disc_wait;
  if (!w.pending || esp_timer_get_time() < w.at_us) return;
  if (g_mesh || g_discover_off || g_disc_paused || has_state()) {
    w.pending = false;
    return;
  }
  discover("retry");
}

// Why this fixture isn't listening (MESH INFO / MESH DISCOVER with the mesh off).
void print_disc_state() {
  const DiscWait &w = g_disc_wait;
  if (g_mesh) return;
  if (g_discover_off) {
    Console().printf("[mesh] discovery: off (MESH DISCOVER off)\n");
  } else if (g_disc_paused) {
    Console().printf("[mesh] discovery: paused while a BLE central is connected\n");
  } else if (w.pending) {
    if (too_many_leds()) {
      Console().printf("[mesh] discovery: too many LEDs to listen (%lu configured; at boot %lu free, needs %lu; about %lu or fewer)\n",
                       (unsigned long)(lm_led_cap_now ? lm_led_cap_now() : 0), (unsigned long)g_boot_room.free,
                       (unsigned long)g_boot_room.need, (unsigned long)max_listen_leds());
    }
    const int64_t left_ms = (w.at_us - esp_timer_get_time()) / 1000;
    Console().printf("[mesh] discovery: waiting for room (%s; largest free block %lu, free %lu; needs %lu and %lu); retry %lu in %ld ms\n",
                  w.short_block ? "no block in one piece" : "headroom", (unsigned long)w.largest,
                  (unsigned long)w.free_now, (unsigned long)w.block, (unsigned long)w.need_free,
                  (unsigned long)w.tries + 1, (long)(left_ms > 0 ? left_ms : 0));
  } else if (has_state()) {
    Console().printf("[mesh] discovery: not needed (in a mesh; MESH ON)\n");
  } else {
    Console().printf("[mesh] discovery: off (not started)\n");
  }
}

// MeshState.listen for the app's get_mesh with the mesh off (mesh_gw.rs ns_mesh_listen_set):
// the same states as print_disc_state.
void push_listen() {
  if (!ns_mesh_listen_set || g_mesh) return;
  const DiscWait &w = g_disc_wait;
  const uint32_t len = alloc_len();  // what on() checks
  const uint32_t free_now = (uint32_t)heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
  uint32_t state = 6, free_v = free_now, needs = 0;
  if (has_state()) {
    state = 5, needs = len + lm_mesh_disc_pause::kHeapFloor;  // a member whose mesh is off
  } else if (g_discover_off) {
    state = 4;
  } else if (g_disc_paused) {
    state = 2;
  } else if (w.pending) {
    state = 3, free_v = w.free_now, needs = w.need_free;
  }
  ns_mesh_listen_set(state, free_v, needs, too_many_leds(), lm_led_cap_now ? lm_led_cap_now() : 0, max_listen_leds());
}

// MeshState.listen with the mesh on (mesh_gw.rs encodes only state 7 there): it runs under
// the heap floor (on(): a stored membership with many LEDs, or MESH ON force), what was left
// after its block, and about the most LEDs that would leave the floor; 0 clears it.
void push_low() {
  if (!ns_mesh_listen_set) return;
  if (!g_mesh || !g_on_low) {
    if (g_mesh) ns_mesh_listen_set(0, 0, 0, false, 0, 0);
    return;
  }
  const uint32_t floor = lm_mesh_disc_pause::kHeapFloor;
  const uint32_t leds = lm_led_cap_now ? lm_led_cap_now() : 0;
  const uint32_t bytes = lm_led_buffer_bytes_now ? lm_led_buffer_bytes_now() : 0;
  uint32_t max_leds = 0;
  if (leds && bytes && g_on_low_free < floor) {
    const uint32_t per_led = (bytes + leds - 1) / leds;
    const uint32_t fewer = (floor - g_on_low_free + per_led - 1) / per_led;
    max_leds = fewer >= leds ? 0 : (leds - fewer) / 10 * 10;
  }
  ns_mesh_listen_set(7, g_on_low_free, floor, true, leds, max_leds);
}

// Discovery pauses while a BLE central sets the lamp up (#1360): an Improv write or a player
// frame on this connection, or a TLS client while it is connected (mesh_disc_pause.h). The
// 53 KB block goes back to the player for the provisioning that follows (the join, the first
// TLS handshakes), which kDiscoverHeadroom doesn't budget. A central that only connects (the
// connection is budgeted) leaves it alone.
// Paused, the mesh is turned off and its block FREED (not kept in g_spare, which would hold
// the same bytes); when the central has gone, discovery starts again if the heap still has
// room (discover() checks, and logs "discovery: off" if not). A discovery waiting to retry
// (no room) pauses the same way for a central's setup, so it tries again as the central goes;
// a central that only connects leaves its retries running. A member is
// never paused: only a mesh that is just listening (ns_mesh_get 10). The policy is
// mesh_disc_pause.h, host-tested. (g_disc_paused: above, with the retry.)

#ifndef LM_MESH_FRONTEND
#if defined(LM_MESH_DEVKEY)
bool g_net_disabled = false;  // MESH NET off (tests)
#endif

// Each loop pass: a member whose memory runs out while a phone wants an answer turns its mesh
// off and gives the block back (mesh_phone_net.h). The membership stays stored.
void phone_net() {
  using lm_mesh_phone_net::Act;
#if defined(LM_MESH_DEVKEY)
  if (g_net_disabled) return;
#endif
  if (!ns_mesh_size || !lm_heap_refused) return;
  static int64_t say_ms = 0;
  lm_mesh_phone_net::In in = {esp_timer_get_time() / 1000, g_mesh != nullptr && !ns_mesh_get(g_mesh, 10),
                              improv_ble_central_connected(), lm_heap_refused()};
  if (g_net.telling && in.member)
    in.busy = ns_mesh_going(g_mesh, in.now_ms - g_net.tell_at >= lm_mesh_phone_net::kFetchMs) != 0;
  LastLook last = {};
  last.frame = lm_mesh_unsaved(g_net.telling);
  const int64_t t0 = esp_timer_get_time();
  switch (g_net.step(in)) {
    case Act::kTell:
      Console().printf("[mesh] phone net: no memory to answer a phone: the mesh goes off (refused=%lu)\n",
                       (unsigned long)in.refused);
      if (ns_mesh_leaving) ns_mesh_leaving(g_mesh);  // whoever controls the mesh stops waiting for this lamp
      break;
    case Act::kOff:
      ns_mesh_take_last(g_mesh, t0, &last);
      persist();
      off();
      if (g_spare != nullptr) {
        void *s = heap_caps_realloc(g_spare, kStub, MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
        if (s != nullptr) {
          g_stub = static_cast<uint8_t *>(s);
        } else {
          free(g_spare);
        }
        g_spare = nullptr;
      }
      Console().printf("[mesh] phone net: mesh off in %lu us, back in %lu s without a phone\n",
                       (unsigned long)(esp_timer_get_time() - t0), (unsigned long)(g_net.wait / 1000));
      if (last.frame != nullptr) {
        uint32_t code = 0;
        if (last.loaded) {
          lm_mesh_save_effect(last.frame, last.len);
        } else {  // not loaded in time: now, as this lamp's own
          lm_mesh_member_dispatch(last.frame, last.len, &code);
        }
        Console().printf("[mesh] phone net: effect saved after the mesh loaded=%d code=%lu\n", last.loaded, (unsigned long)code);
        memset(last.frame, 0, last.len);
        free(last.frame);
      }
      Console().printf("[mesh] phone net: look at_s=%lu stored=%lu\n", (unsigned long)last.at_s,
                       (unsigned long)ns_mesh_last_look(&last));
      break;
    case Act::kCut:
      Console().printf("[mesh] phone net: ending the phone's link (it may wait in vain: it connects again, with memory)\n");
      improv_ble_request_disconnect();
      break;
    case Act::kOn:
      errno = 0;
      if (!has_state()) {  // taken out of its mesh meanwhile (discovery's business), or not readable now
        g_net.nothing_read(errno);
        break;
      }
      if (on()) g_net.came_back();
      Console().printf("[mesh] phone net: mesh back %s in %lu us\n", g_mesh ? "ok" : "no room",
                       (unsigned long)(esp_timer_get_time() - t0));
      break;
    case Act::kNone:
      break;
  }
  lm_mesh_unsaved(g_net.telling);
  if (lm_fs_hold) lm_fs_hold(g_net.holds_files(in.now_ms));
  if (in.now_ms >= say_ms) {
    say_ms = in.now_ms + 30000;
    Console().printf("[mesh] phone net: fired=%lu back=%lu refused=%lu off=%d wait_s=%lu\n",
                     (unsigned long)g_net.fired, (unsigned long)g_net.back, (unsigned long)in.refused,
                     g_net.off ? 1 : 0, (unsigned long)(g_net.wait / 1000));
  }
}
#endif

void discovery_central(bool central, bool setup) {
  const bool listening = g_mesh != nullptr && ns_mesh_get(g_mesh, 10) != 0;
  const bool waiting = g_mesh == nullptr && g_disc_wait.pending;
  switch (lm_mesh_disc_pause::step(central, setup, listening, g_disc_paused, waiting)) {
    case lm_mesh_disc_pause::Act::kPause: {
      if (g_mesh) off();
      if (g_spare) {
        free(g_spare);
        g_spare = nullptr;
      }
      g_disc_paused = true;
      g_disc_wait.pending = false;  // the resume tries afresh
      Console().printf("[mesh] discovery: paused while a BLE central is connected (free %lu)\n",
                       (unsigned long)esp_get_free_heap_size());
      return;
    }
    case lm_mesh_disc_pause::Act::kResume:
      g_disc_paused = false;
      if (has_state()) return;  // it joined a mesh meanwhile (or was provisioned into one)
      discover("central gone");
      return;
    case lm_mesh_disc_pause::Act::kNone:
      return;
  }
}

// The device key is installed (boot, or a regenerated identity): a fixture that is in a mesh
// (its state persisted) turns the mesh back on; one in no mesh listens for an open mesh
// (discovery, above).
void boot() {
#if defined(LM_MESH_SPIKE)
  // The test-only M3a spike image: its own RX path (link_recv) only runs while g_mesh is
  // off, and its console can't turn the mainline mesh off, so it never discovers (#721).
  return;
#endif
  if (g_mesh || !ns_mesh_size || !lm_mesh_state_load || !ns_mesh_state_len) return;
  if (lm_safe_start_active && lm_safe_start_active()) {
    Console().printf("[mesh] boot: off in a safe start\n");
    return;
  }
  uint8_t probe[8];
  if (lm_mesh_state_load(probe, sizeof probe) == 0) {
    discover("boot");
    return;
  }
  memset(probe, 0, sizeof probe);
  Console().printf("[mesh] boot: this fixture is in a mesh; turning it on\n");
  // A member keeps its mesh even under the heap floor (warned): refusing would drop a lamp
  // with many LEDs out of the mesh it was in before this firmware.
  g_on_force = true;
  const bool up = on();
  g_on_force = false;
  if (up && lm_mesh_state_load(probe, sizeof probe) == 0) off();  // its state was unusable
  memset(probe, 0, sizeof probe);
}

// A member's mesh block, set aside at boot before the saved driver loads (main.cpp
// lm_mesh_reserve_boot): the driver took ~12 KB of the largest free block, and from 540+540
// LEDs the 54 KB block no longer fitted in one piece, so the lamp left its mesh at every
// restart (rig 4, 12-28). Held as the kept block (g_spare): boot()'s on() takes it. The
// driver then loads into what is left, as it does into a running mesh's lamp.
void reserve_boot() {
#if defined(LM_MESH_SPIKE)
  return;
#endif
  if (g_mesh || g_spare || !ns_mesh_size || !lm_mesh_state_load || !ns_mesh_state_len) return;
  if (lm_safe_start_active && lm_safe_start_active()) return;
  if (!has_state()) return;
  const uint32_t len = alloc_len();
  g_spare = static_cast<uint8_t *>(heap_caps_calloc(1, len, MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
  Console().printf("[mesh] boot: %s the mesh's %lu-byte block before the saved driver (free %lu, largest %lu)\n",
                   g_spare ? "set aside" : "no room for", (unsigned long)len,
                   (unsigned long)heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL),
                   (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
}

#if defined(LM_MESH_DEVKEY)
// `MESH FORGE INV+` parts of an invite frame (dev images only).
static uint8_t g_forge[160];
static uint32_t g_forge_n = 0;
#endif

bool parse_hex(const char *h, uint8_t *out, int n) {
  for (int i = 0; i < n; i++) {
    unsigned b;
    if (!isxdigit((unsigned char)h[2 * i]) || !isxdigit((unsigned char)h[2 * i + 1]) ||
        sscanf(h + 2 * i, "%2x", &b) != 1)
      return false;
    out[i] = (uint8_t)b;
  }
  return h[2 * n] == 0 || h[2 * n] == ' ';
}

const char *arg(const char *s, const char *key) {
  // "key=value" anywhere in s (space separated); the value, or nullptr.
  size_t k = strlen(key);
  for (const char *p = s; (p = strstr(p, key)); p += k)
    if ((p == s || p[-1] == ' ') && p[k] == '=') return p + k + 1;
  return nullptr;
}

// "MESH ..." console lines. True if handled.
bool console(const char *line) {
  if (strncmp(line, "MESH ", 5) != 0) return false;
  const char *a = line + 5;
  if (!strcmp(a, "ON") || !strcmp(a, "ON force")) {
    g_on_force = a[2] != 0;
    on();
    g_on_force = false;
    return true;
  }
  if (!strcmp(a, "OFF")) {
    off();
    return true;
  }
  if (!strncmp(a, "DISCOVER", 8)) {
    // MESH DISCOVER [on|off]: open-mesh discovery (mesh.md §7.3a); bare: its state.
    const char *v = a[8] == ' ' ? a + 9 : "";
    if (!strcmp(v, "off")) {
      g_discover_off = true;
      if (g_mesh && ns_mesh_get(g_mesh, 10) && ns_mesh_get(g_mesh, 11) == 0) off();  // listening only
      else if (g_mesh) ns_mesh_set(g_mesh, 14, 0);
    } else if (!strcmp(v, "on")) {
      g_discover_off = false;
      if (g_mesh) ns_mesh_set(g_mesh, 14, 1);
      else if (!has_state()) discover("console");
    }
    Console().printf("[mesh] discovery %s%s\n", g_discover_off ? "off" : "on",
                  g_mesh && ns_mesh_get(g_mesh, 10) ? " (listening)" : "");
    print_disc_state();  // with the mesh off: why it isn't listening
    return true;
  }
  if (!strncmp(a, "CAMP", 4) && (a[4] == 0 || a[4] == ' ')) {
    // MESH CAMP [on|off]: mesh-only (§18); bare: its state.
    const char *v = a[4] == ' ' ? a + 5 : "";
    if (g_mesh && (!strcmp(v, "on") || !strcmp(v, "off"))) ns_mesh_set(g_mesh, 30, !strcmp(v, "on"));
    if (g_mesh && !strncmp(v, "ch ", 3)) ns_mesh_set(g_mesh, 31, strtoul(v + 3, nullptr, 10));
    const uint8_t c = g_mesh ? static_cast<uint8_t>(ns_mesh_get(g_mesh, 16)) : 0;
    if (c != g_camp_ch) wifi_camp(c);
    Console().printf("[mesh] camp %s ch=%u\n", c ? "on" : "off", c);
    return true;
  }
#if defined(LM_MESH_DEVKEY) && !defined(LM_MESH_FRONTEND)
  if (!strncmp(a, "STARVE ", 7)) {
    // MESH STARVE <bytes>: holds DMA memory until that much is free (0: gives it back).
    static void *held = nullptr;
    const uint32_t want = (uint32_t)strtoul(a + 7, nullptr, 10);
    while (want == 0 && held != nullptr) {
      void *next = *static_cast<void **>(held);
      free(held);
      held = next;
    }
    while (want != 0 && heap_caps_get_free_size(MALLOC_CAP_DMA) > want + 140) {
      void **b = static_cast<void **>(heap_caps_malloc(128, MALLOC_CAP_DMA));
      if (b == nullptr) break;
      *b = held;
      held = b;
    }
    Console().printf("[mesh] starve: DMA free %lu largest %lu\n", (unsigned long)heap_caps_get_free_size(MALLOC_CAP_DMA),
                     (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_DMA));
    return true;
  }
  if (!strncmp(a, "NET wait ", 9)) {  // MESH NET wait <s>: afresh, with this first wait
    g_net = {};
    g_net.first = (int64_t)strtoul(a + 9, nullptr, 10) * 1000;
    Console().printf("[mesh] phone net: first wait %s s\n", a + 9);
    return true;
  }
  if (!strncmp(a, "NET ", 4)) {  // MESH NET on|off: the phone net (tests compare without it)
    g_net_disabled = strcmp(a + 4, "on") != 0;
    Console().printf("[mesh] phone net %s\n", g_net_disabled ? "disabled" : "enabled");
    return true;
  }
#endif
  if (!strcmp(a, "LEAVE")) {
    if (g_mesh && ns_mesh_leave) {
      ns_mesh_leave(g_mesh);  // the next pass erases the state and turns the mesh off
    } else if (lm_mesh_state_store) {
      Console().printf("[mesh] state erased %s\n", lm_mesh_state_store(nullptr, 0) ? "ok" : "FAILED");
#ifndef LM_MESH_FRONTEND
      g_net.no_membership();
#endif
    }
    Console().printf("[mesh] ok leave\n");
    return true;
  }
  if (!g_mesh) {
    Console().printf("[mesh] off (MESH ON first): %s\n", a);
    if (!strcmp(a, "INFO")) print_disc_state();  // why it isn't listening
    return true;
  }
  int64_t now = esp_timer_get_time();
  if (!strcmp(a, "INFO")) {
    report(0);
    print_heap("now");
    Console().printf("[mesh] stack tick_used=%lu of=%lu\n", (unsigned long)tick_stack_used(), (unsigned long)kTickStack);
    Console().printf("[mesh] infoend\n");
  } else if (!strcmp(a, "NB")) {
    report(1);
    Console().printf("[mesh] nbend\n");
  } else if (!strcmp(a, "STATS")) {
    report(2);
    report(3);
    Console().printf("[mesh] statsend\n");
  } else if (!strcmp(a, "TESTRX")) {
    report(4);
    Console().printf("[mesh] testrxend\n");
  } else if (!strncmp(a, "TIMESTEP ", 9) && ns_mesh_time_step) {
    // MESH TIMESTEP <µs>: step this node's mesh time (fault injection, the telemetry's HITL
    // test, #1424): counted and reported as a step; its peers pull it back.
    const long d = strtol(a + 9, nullptr, 0);
    const uint32_t ok = ns_mesh_time_step(g_mesh, now, d);
    Console().printf("[mesh] %s timestep %ld us\n", ok ? "ok" : "? (not synced)", d);
  } else if (!strcmp(a, "TOPICS")) {
    // MESH TOPICS (docs/design/mesh-messaging.md): what this member publishes, the publishers
    // it hears, the topics it heard.
    report(8);
    Console().printf("[mesh] topicsend\n");
  } else if (!strncmp(a, "TOPIC ", 6)) {
    // MESH TOPIC hz <n> (0: never send; capped at 50) | fake on|off (synthetic IMU values: the
    // HITL's IMU on a rig without one) | scope local|mesh | reset (the RX counters).
    const char *v = a + 6;
    uint32_t ok = 0;
    if (!strncmp(v, "hz ", 3)) ok = ns_mesh_set(g_mesh, 40, strtoul(v + 3, nullptr, 0));
    else if (!strcmp(v, "fake on") || !strcmp(v, "fake off")) ok = ns_mesh_set(g_mesh, 41, !strcmp(v, "fake on"));
    else if (!strcmp(v, "reset")) ok = ns_mesh_set(g_mesh, 42, 0);
    else if (!strcmp(v, "scope local") || !strcmp(v, "scope mesh")) ok = ns_mesh_set(g_mesh, 43, !strcmp(v, "scope mesh"));
    Console().printf("[mesh] %s topic %s\n", ok ? "ok" : "?", v);
  } else if (!strcmp(a, "TESTRESET")) {
    // The counters are their own allocation (made here, freed at MESH OFF): "?" = no room.
    Console().printf("[mesh] %s testreset\n", ns_mesh_test_reset(g_mesh) ? "ok" : "? (no memory)");
#if defined(LM_MESH_DEVKEY)
  } else if (!strncmp(a, "KEY ", 4)) {
    // DEV ONLY (desk #67): a site secret over the console, until M7's provisioning.
    char *end = nullptr;
    uint32_t id = strtoul(a + 4, &end, 16);
    uint8_t secret[32];
    if (id && end && *end == ' ' && parse_hex(end + 1, secret, 32)) {
      ns_mesh_dev_provision(g_mesh, id, secret, g_chan, now);
      memset(secret, 0, sizeof secret);
      Console().printf("[mesh] ok key mesh_id=%08lx ch=%u (dev-only site key; never logged)\n", (unsigned long)id,
                    g_chan);
    } else {
      Console().printf("[mesh] ? key wants <mesh_id hex> <64 hex>\n");
    }
#endif
  } else if (!strcmp(a, "IP on") || !strcmp(a, "IP off")) {
    // The IP leg (host members through this fixture): on by default.
    bool on = !strcmp(a + 3, "on");
    ns_mesh_set(g_mesh, 13, on ? 1 : 0);
    Console().printf("[mesh] ok ip=%s\n", on ? "on" : "off");
  } else if (!strncmp(a, "POLICY ", 7)) {
    bool b = !strcmp(a + 7, "bcast");
    ns_mesh_set(g_mesh, 0, b ? 0 : 1);
    Console().printf("[mesh] ok policy=%s\n", b ? "bcast" : "ucast");
  } else if (!strncmp(a, "RATE ", 5) && (a[5] == 'b' || a[5] == 'u') && a[6] == ' ') {
    uint32_t ok = ns_mesh_set(g_mesh, a[5] == 'b' ? 1 : 2, strtoul(a + 7, nullptr, 0));
    Console().printf("[mesh] %s rate\n", ok ? "ok" : "?");
  } else if (!strncmp(a, "TRIES ", 6)) {
    Console().printf("[mesh] %s tries\n", ns_mesh_set(g_mesh, 3, strtoul(a + 6, nullptr, 0)) ? "ok" : "?");
  } else if (!strncmp(a, "PWR ", 4)) {
    Console().printf("[mesh] %s pwr\n", ns_mesh_set(g_mesh, 4, strtoul(a + 4, nullptr, 0)) ? "ok" : "?");
  } else if (!strncmp(a, "SCAN ", 5)) {
    // MESH SCAN <permille>|auto: cap the discovery BLE scan duty (diagnostics).
    const char *v = a + 5;
    bool ok = ns_mesh_set(g_mesh, 20, !strcmp(v, "auto") ? 1000 : strtoul(v, nullptr, 0));
    Console().printf("[mesh] %s scan\n", ok ? "ok" : "fail");
  } else if (!strncmp(a, "BLE ", 4) || !strncmp(a, "AIR ", 4)) {
    // MESH BLE on|off: the BLE leg (links to other lamps). MESH AIR on|off: the mesh on the
    // air (off: a BLE-only lamp on a shared bench, the T4/T5 HITL).
    const bool ble = a[0] == 'B';
    const bool on = !strcmp(a + 4, "on");
    bool ok = ns_mesh_set(g_mesh, ble ? 22 : 23, ble ? on : !on);
    Console().printf("[mesh] %s %s %s\n", ok ? "ok" : "fail", ble ? "ble" : "air", on ? "on" : "off");
  } else if (!strcmp(a, "CONFIRM")) {
    const uint32_t r = ns_mesh_confirm ? ns_mesh_confirm(g_mesh, esp_timer_get_time()) : 0;
    Console().printf("[mesh] ok confirm held=%lu\n", (unsigned long)r);
  } else if (!strncmp(a, "TXP ", 4)) {
    const char *v = a + 4;
    uint32_t ok = 0;
    if (!strcmp(v, "auto") || !strcmp(v, "fixed")) ok = ns_mesh_set(g_mesh, 17, !strcmp(v, "auto"));
    else if (!strncmp(v, "min ", 4)) ok = ns_mesh_set(g_mesh, 18, strtoul(v + 4, nullptr, 0));
    else if (!strncmp(v, "start ", 6)) ok = ns_mesh_set(g_mesh, 19, strtoul(v + 6, nullptr, 0));
    Console().printf("[mesh] %s txp\n", ok ? "ok" : "?");
  } else if (!strncmp(a, "TEST ", 5)) {
    const char *v;
    uint16_t dst = 0xFFFF;
    if ((v = arg(a, "dst")) && strncmp(v, "all", 3) != 0) dst = (uint16_t)strtoul(v, nullptr, 16);
    uint8_t port = (v = arg(a, "port")) ? (uint8_t)strtoul(v, nullptr, 0) : 18;
    uint32_t n = (v = arg(a, "n")) ? strtoul(v, nullptr, 0) : 100;
    uint32_t iv = (v = arg(a, "iv")) ? strtoul(v, nullptr, 0) : 20000;
    uint16_t len = (v = arg(a, "len")) ? (uint16_t)strtoul(v, nullptr, 0) : 100;
    uint32_t ack = (v = arg(a, "ack")) ? strtoul(v, nullptr, 0) : 0;
    uint8_t tag = (v = arg(a, "tag")) ? (uint8_t)strtoul(v, nullptr, 0) : 0;
    uint32_t ok = ns_mesh_test(g_mesh, dst, port, n, iv, len, ack, tag, now);
    Console().printf("[mesh] %s test tag=%u dst=%04x port=%u n=%lu iv=%lu len=%u ack=%lu\n", ok ? "ok" : "fail", tag,
                  dst, port, (unsigned long)n, (unsigned long)iv, len, (unsigned long)ack);
  } else if (!strcmp(a, "TIME")) {
    report(5);
    report(6);
    Console().printf("[mesh] timeend\n");
  } else if (!strncmp(a, "EPOCH ", 6)) {
    bool clear = !strcmp(a + 6, "clear");
    uint32_t ok = ns_mesh_epoch(g_mesh, clear ? 0 : strtoll(a + 6, nullptr, 0), clear, now);
    Console().printf("[mesh] %s epoch\n", ok ? "ok" : "fail (mesh time not synced)");
  } else if (!strncmp(a, "TSF ", 4)) {
    Console().printf("[mesh] %s tsf\n", ns_mesh_set(g_mesh, 5, strtoul(a + 4, nullptr, 0)) ? "ok" : "?");
  } else if (!strcmp(a, "RANGE")) {
    report(7);
    {
      uint32_t c[4] = {0, 0, 0, 0};
      ns_mac_rxv_settle(c, 0xFFFFFFFFu);
      Console().printf("[mesh] range rxv settled=%lu changed=%lu phase_changed=%lu unsettled=%lu\n",
                       (unsigned long)c[0], (unsigned long)c[1], (unsigned long)c[2], (unsigned long)c[3]);
    }
    Console().printf("[mesh] rangeend\n");
  } else if (!strncmp(a, "RANGE ", 6)) {
    const char *v = a + 6;
    uint32_t ok = 0;
    if (!strcmp(v, "on") || !strcmp(v, "off")) ok = ns_mesh_set(g_mesh, 7, !strcmp(v, "on"));
    else if (!strncmp(v, "k ", 2)) ok = ns_mesh_set(g_mesh, 8, strtoul(v + 2, nullptr, 0));
    else if (!strncmp(v, "cal ", 4)) ok = ns_mesh_set(g_mesh, 9, strtoul(v + 4, nullptr, 0));
    else if (!strncmp(v, "period ", 7)) ok = ns_mesh_set(g_mesh, 10, strtoul(v + 7, nullptr, 0));
    else if (!strncmp(v, "forcecfg ", 9)) ok = ns_mesh_set(g_mesh, 11, strtoul(v + 9, nullptr, 0));
    else if (!strcmp(v, "force")) ok = ns_mesh_set(g_mesh, 12, 1);
    Console().printf("[mesh] %s range %s\n", ok ? "ok" : "?", v);
  } else if (!strncmp(a, "TB ", 3)) {
    Console().printf("[mesh] %s tb\n", ns_mesh_set(g_mesh, 6, strtoul(a + 3, nullptr, 0)) ? "ok" : "?");
#if defined(LM_MESH_DEVKEY)
  } else if (!strncmp(a, "REG ", 4)) {
    // M4 diagnostic: find the clock the RX vector stamps with. Read <n> words from <addr>
    // (MAC blocks only), 300 µs apart; print the ones that advance like a µs counter.
    char *end = nullptr;
    uint32_t base = strtoul(a + 4, &end, 16) & ~3u;
    uint32_t n = end ? strtoul(end, nullptr, 0) : 16;
    if (n > 256) n = 256;
    if (base < 0x600A0000u || base + 4 * n > 0x600B0000u) {
      Console().printf("[mesh] ? reg: 0x600A0000..0x600AFFFF only\n");
    } else {
      uint32_t found = 0;
      for (uint32_t i = 0; i < n; i++) {
        volatile uint32_t *r = reinterpret_cast<volatile uint32_t *>(base + 4 * i);
        int64_t e0 = esp_timer_get_time();
        uint32_t v0 = *r;
        while (esp_timer_get_time() - e0 < 300) {
        }
        int64_t e1 = esp_timer_get_time();
        uint32_t v1 = *r;
        int32_t d = (int32_t)(v1 - v0);
        if (d != 0) {
          found++;
          Console().printf("[mesh] reg %08lx v=%lu d=%ld esp_d=%lld esp_minus_v=%lld\n", (unsigned long)(base + 4 * i),
                        (unsigned long)v1, (long)d, (long long)(e1 - e0), (long long)(e1 - (int64_t)v1));
          delay(5);
        }
      }
      Console().printf("[mesh] ok reg base=%08lx n=%lu moving=%lu\n", (unsigned long)base, (unsigned long)n,
                    (unsigned long)found);
    }
#endif
#if defined(LM_MESH_DEVKEY)
  } else if (!strncmp(a, "FORGE INV+ ", 11)) {
    // Dev: a part of an invite frame. The console takes lines of at most 127 characters
    // and an invite is ~150 bytes, so it comes as INV+ parts and a final INV.
    const char *h = a + 11;
    size_t hl = strlen(h);
    uint32_t n = (uint32_t)(hl / 2);
    bool ok = !(hl % 2) && n && g_forge_n + n <= sizeof g_forge && parse_hex(h, g_forge + g_forge_n, (int)n);
    g_forge_n = ok ? g_forge_n + n : 0;
    Console().printf("[mesh] %s forge+ n=%lu\n", ok ? "ok" : "fail", (unsigned long)g_forge_n);
  } else if (!strncmp(a, "FORGE INV ", 10) || !strncmp(a, "FORGE WINDOW ", 13)) {
    // Dev (mesh-discovery-invite T2): an invite frame (hex, after any INV+ parts) as if
    // heard over the air, or the pairing window's remaining ms.
    uint32_t xcap = 0;
    uint8_t *d = ns_mesh_xfer(g_mesh, &xcap);
    uint32_t ok = 0;
    if (a[6] == 'I') {
      const char *h = a + 10;
      size_t hl = strlen(h);
      uint32_t n = (uint32_t)(hl / 2);
      uint32_t t = g_forge_n + n;
      if (!(hl % 2) && n && t <= sizeof g_forge && t <= xcap && parse_hex(h, g_forge + g_forge_n, (int)n)) {
        memcpy(d, g_forge, t);
        ok = ns_mesh_dev_forge(g_mesh, 2, d, t, now);
      }
      g_forge_n = 0;
    } else {
      uint32_t ms = strtoul(a + 13, nullptr, 0);
      memcpy(d, &ms, 4);
      ok = ns_mesh_dev_forge(g_mesh, 3, d, 4, now);
    }
    Console().printf("[mesh] %s forge\n", ok ? "ok" : "fail");
  } else if (!strncmp(a, "FORGE CTL ", 10) || !strncmp(a, "FORGE EPOCH ", 12)) {
    // Dev: an insider's traffic (M7): members of a mesh with an admin key refuse it.
    uint32_t xcap = 0;
    uint8_t *d = ns_mesh_xfer(g_mesh, &xcap);
    uint32_t ok = 0;
    if (a[6] == 'C') {
      const char *h = a + 10;
      size_t hl = strlen(h);
      uint32_t n = (uint32_t)(hl / 2);
      if (!(hl % 2) && n && n <= 160 && n <= xcap && parse_hex(h, d, (int)n)) ok = ns_mesh_dev_forge(g_mesh, 0, d, n, now);
    } else {
      int64_t ms = strtoll(a + 12, nullptr, 0);
      memcpy(d, &ms, 8);
      ok = ns_mesh_dev_forge(g_mesh, 1, d, 8, now);
    }
    Console().printf("[mesh] %s forge\n", ok ? "ok" : "fail");
  } else if (!strncmp(a, "CTL ", 4) || !strncmp(a, "CTL2 ", 5)) {
    // Dev: relay raw ClientMessage bytes (hex) to every member, bypassing the gateway's
    // allow-list (members must refuse what it leaves out).
    uint32_t xcap = 0;
    uint8_t *inner = ns_mesh_xfer(g_mesh, &xcap);
    if (xcap > 200) xcap = 200;
    const bool twice = a[3] == '2';
    const char *h = a + (twice ? 5 : 4);
    size_t hl = strlen(h);
    uint32_t n = (uint32_t)(hl / 2);
    if (hl % 2 || n == 0 || n > xcap || !parse_hex(h, inner, (int)n)) {
      Console().printf("[mesh] ? ctl wants <hex> (<= %u bytes)\n", (unsigned)xcap);
    } else {
      uint32_t op = ns_mesh_dev_ctl(g_mesh, inner, n, twice, now);
      Console().printf("[mesh] %s ctl op=%lu len=%lu\n", op ? "ok" : "fail", (unsigned long)op, (unsigned long)n);
    }
#endif
  } else if (!strcmp(a, "CLK")) {
    uint8_t mode = probe_tsf(true);
    Console().printf("[mesh] ok clk mode=%u (in use %lu)\n", mode, (unsigned long)ns_mesh_get(g_mesh, 5));
  } else if (!strcmp(a, "REPLAY hold") || !strcmp(a, "REPLAY free")) {
    const uint64_t f = ns_mesh_replay_hold(g_mesh, !strcmp(a, "REPLAY hold"));
    Console().printf("[mesh] ok replay %s src=%04lx ctr=%08lx\n", a + 7, (unsigned long)(f >> 32), (unsigned long)f);
  } else if (!strcmp(a, "WATCH")) {
    const uint32_t w = ns_mesh_watch(g_mesh, 0, 0, 0, 0);
    Console().printf("[mesh] ok watch rejected=%lu opened=%lu\n", (unsigned long)(w >> 16), (unsigned long)(w & 0xffff));
  } else if (!strncmp(a, "WATCH ", 6)) {
    char *end = nullptr;
    const uint32_t src = strtoul(a + 6, &end, 16), ctr = strtoul(end, nullptr, 16);
    Console().printf("[mesh] ok watch seen=%lu\n",
                     (unsigned long)ns_mesh_watch(g_mesh, 1, src, ctr, esp_timer_get_time()));
  } else if (!strncmp(a, "REPLAY ", 7)) {
    uint32_t k = ns_mesh_replay(g_mesh, strtoul(a + 7, nullptr, 0));
    Console().printf("[mesh] ok replay queued=%lu\n", (unsigned long)k);
  } else {
    Console().printf("[mesh] ? %s\n", a);
  }
  return true;
}

}  // namespace lm_mesh

// main.cpp: before the saved driver loads at boot (lm_mesh::reserve_boot).
extern "C" void lm_mesh_reserve_boot() { lm_mesh::reserve_boot(); }

// main.cpp poll_power: an invite held for a physical confirm claims the next touch (the lamp
// does not toggle) and the touch confirms it (docs/design/mesh-discovery-invite.md §6.3).
extern "C" uint32_t lm_mesh_invite_held() {
  return g_mesh && ns_mesh_invite_held ? ns_mesh_invite_held(g_mesh, esp_timer_get_time()) : 0;
}
extern "C" uint32_t lm_mesh_confirm_touch() {
  if (!g_mesh || !ns_mesh_confirm) return 0;
  const uint32_t r = ns_mesh_confirm(g_mesh, esp_timer_get_time());
  Console().printf("[inv] touch confirm held=%lu\n", (unsigned long)r);
  return r;
}

// RX: while the mesh is on, reap with the RX vector and offer every frame to the mesh
// before the STA path (§4.1). Bounded: a flood of mesh frames can't pin the drain.
#if defined(LM_MESH_SPIKE)
bool mesh_spike_rx(uint8_t *rx, uint32_t n, const uint8_t *rxv);
uint8_t *mesh_spike_rxv();
#endif
// Stamp the frame link_recv is returning: its reap time and, when the reap kept the RX
// vector `v`, the radio's stamp (bytes 12-15), fed to the SNTP client while a request is out.
static inline uint32_t rx_stamped(uint32_t n, const uint8_t *v) {
  if (n == 0) return 0;
  g_rx_reap_us = esp_timer_get_time();
  g_rx_hw_ok = v != nullptr;
  if (v) {
    g_rx_hw_us = (uint32_t)v[12] | ((uint32_t)v[13] << 8) | ((uint32_t)v[14] << 16) | ((uint32_t)v[15] << 24);
    g_rx_rssi = (int8_t)v[0];  // p2p::RxVector: byte 0 is the RSSI
    if (g_sntp_stamp && lm_sntp_note_frame) lm_sntp_note_frame(g_rx_reap_us, g_rx_hw_us);
  }
  return n;
}

static uint32_t link_recv(uint8_t *out, uint32_t cap) {
#if defined(LM_MESH_SPIKE)
  if (!g_mesh) {
    // The M3a spike image's own path (mesh_spike_impl.h).
    uint8_t *v = mesh_spike_rxv();
    if (!v) return ns_mac_recv(out, cap);
    for (int i = 0; i < 16; i++) {
      uint32_t n = ns_mac_recv_rxv(out, cap, v);
      if (n == 0 || !mesh_spike_rx(out, n, v)) return n;
    }
    return 0;
  }
#endif
  if (!g_mesh) {
    // While an NTP request is out, keep each frame's RX vector (the reply's arrival time).
    if (g_sntp_stamp) return rx_stamped(ns_mac_recv_rxv(out, cap, g_sntp_rxv), g_sntp_rxv);
    return rx_stamped(ns_mac_recv(out, cap), nullptr);
  }
  uint8_t *v = ns_mesh_rxv(g_mesh);
  for (int i = 0; i < 16; i++) {
    uint32_t n = ns_mac_recv_rxv(out, cap, v);
    if (n == 0) return 0;
    // A listener (discovery only) hands the mesh its action frames alone (every mesh frame
    // is one: p2p.rs FC_ACTION): the MAC is in all-frames mode, and running the mesh's RX
    // path on every beacon and every other station's frame evicted the render task's entry
    // path from the flash cache (lm_mesh::g_listen_only). Members keep the AP's beacons.
    if (lm_mesh::g_listen_only && n > 0 && out[0] != 0xd0) return rx_stamped(n, v);
    if (ns_mesh_rx(g_mesh, out, n, 1, esp_timer_get_time()) == 0) return rx_stamped(n, v);  // the STA path's
  }
  return 0;
}
