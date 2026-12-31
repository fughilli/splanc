// The C6 front end of a P4 + C6 board, as a pure relay (docs/design/p4-c6-split.md §4.3).
//
// The P4 is the player: it renders, runs the effects engine and keeps the player state.
// This C6 keeps what belongs to the radio and nothing else:
//   - the heapless netstack (Wi-Fi, DHCP, TCP), the per-device TLS identity and wss :443,
//     mDNS, and OSC on udp/9000 (forwarded to the P4);
//   - BLE Improv provisioning and the BLE player transport;
//   - the Wi-Fi rejoin policy (set/get_wifi_policy are answered here: the radio is ours);
//   - the device's identity (its MAC and name: BLE and mDNS advertise them; the P4 takes
//     them over the link so its Welcome names the device the app found);
//   - get_tls_info (the TLS identity is this chip's);
//   - this image's own OTA hooks (ota_app.cpp: crash-loop guard, health check);
//   - the mesh layer (docs/design/mesh.md §8.2, mesh_glue.h; off until this fixture joins a
//     mesh): the C6 is the mesh node, the P4 the endpoint. The membership and the frame
//     counter live in /lfs here; get_mesh / mesh_admin are answered here (a kiosk refuses
//     them on a session its owner has not unlocked: the P4 says which are, per session); a
//     control the mesh relays to this fixture goes to the P4 (LK_MESH) and its result back
//     to the mesh; the P4's HEARTBEAT carries the status this member broadcasts. Mesh time
//     is mapped onto the P4's render clock (link_mesh.h: the C6 <-> P4 offset from link
//     pings, the time base mirrored as LK_OP_TIMEBASE), and a shared effect (M6) is staged
//     on the P4 for the same frame as every member (LK_MESH_REQ). The gateway role too:
//     the app's mesh_send through this fixture goes into this chip's mesh layer (as on a
//     netstack player, main.cpp lm_ws_dispatch), whose own share of it (an effect) is staged
//     on the P4 like a member's, and whose local part of a relayed control goes to the P4 as
//     that session's message (its reply is the app's). A whole-mesh effect bigger than one
//     window comes as upload_chunk windows: reassembled here (mesh_upload_*), not on the P4.
// Every other player message goes to the P4 as link frames over the SDIO slave
// (frontend_link.cpp) and its reply comes back the same way. While the P4 is down the
// answer is error{player_unavailable}: there is no second player core here to answer from.
//
// It replaces main.cpp's old LM_FRONTEND build, which linked the whole player core and
// effects engine (~62 KB of RAM: FX_ARENA, ARENA_MEM, DECK_A, FX_AUX, PLAYER) only to
// answer while the P4 was down.
#include <Arduino.h>
#include <Preferences.h>
#include <esp_heap_caps.h>
#include <esp_littlefs.h>
#include <esp_mac.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "device_cert.h"
#include "firmware/player_app/fs_mount_idf.h"
#include "firmware/ota/ota_ffi.h"
#include "firmware/player_app/agent_bundle.h"  // generated: LM_AGENT_BUNDLE_URL / _SHA256
#include "firmware/player_app/build_info.h"    // generated: LM_GIT_COMMIT / LM_VERSION
#include "firmware/player_app/improv_codec.h"
#include "firmware/player_app/panic_nest.h"
#include "firmware/player_app/ota_app.h"
#include "firmware/player_app/player_ffi.h"  // the Wi-Fi policy types (wifi_ffi.rs)
#include "firmware/player_app/serial_log.h"
#include "firmware/player_app/wifi_creds.h"  // store_pair / finish_pair
#include "firmware/player_app/devlog.h"  // the retained device log (get_device_log)
#include "firmware/player_app/incident.h"  // the incident ring (survives soft resets)
#include "firmware/player_app/telemetry_record.h"  // the member telemetry record (#1424)
#include "firmware/c6dfu/c6dfu.h"
#include "firmware/p4/link/link_codec.h"
#include "flash_suspend/lm_flash_suspend.h"
#include "frontend_link.h"
#include "improv_ble.h"
#include "netstack_transport.h"
#include "firmware/player_app/welcome_address.h"
#include "tls_region.h"

// relay_ffi.rs
extern "C" {
int32_t lm_one_arm(const uint8_t *frame, size_t len);
// ...and whether the way out of an old mesh needs it (then a locked kiosk lets it through).
bool lm_way_out_ask(const uint8_t *frame, size_t len);
bool lm_mesh_way_out_open() __attribute__((weak));
int32_t lm_relay_device_name(const uint8_t *frame, size_t len, uint8_t *out, size_t cap);
int32_t lm_relay_local(const uint8_t *frame, size_t len, uint8_t *out, size_t cap);
void lm_relay_set_identity(const char *mac, const char *name, const char *fw, const char *tls_state);
// The gateway's sharded mesh_send (an effect for the whole mesh): a window, the reassembled
// frame's length from its first bytes, and the chunk_ack.
struct LmRelayChunk {
  uint32_t upload_id, seq, payload_off, payload_len, kind;
  uint8_t last;
};
int32_t lm_relay_upload_chunk(const uint8_t *frame, size_t len, LmRelayChunk *out);
uint32_t lm_relay_frame_len(const uint8_t *head, size_t len);
int32_t lm_relay_storage_lost_info(uint8_t *out, size_t cap);
int32_t lm_relay_chunk_ack(uint32_t upload_id, uint32_t seq, uint8_t *out, size_t cap);
}

// The mesh (netstack_transport.cpp / mesh_glue.h), as main.cpp declares them.
extern "C" int32_t lm_mesh_app(uint32_t conn, const uint8_t *in, size_t len, uint8_t *out, size_t cap,
                               const uint8_t **inner, uint32_t *inner_len);
extern "C" void lm_mesh_sessions(uint32_t ws, uint32_t ble);
extern "C" uint32_t lm_mesh_report_line(uint32_t what, uint32_t idx, char *out, uint32_t cap);
extern "C" uint32_t lm_mesh_report_max_lines();
extern "C" uint32_t lm_mesh_on_now();
extern "C" void lm_mesh_app_done(uint32_t status);
extern "C" void lm_mesh_note_arm(uint32_t arm);
// Whether a client message is a live move (live_move.rs): a seq'd uncommitted set_uniforms /
// seq'd set_crossfade, alone or as a fire-and-forget mesh_send's inner.
extern "C" bool lm_live_move(const uint8_t *data, size_t len);

// The netstack's loop with mbedtls nested inside a TLS write, plus the relay's own frames
// (none large: no player core). The player's 12 KB bound holds with room to spare.
SET_LOOP_TASK_STACK_SIZE(12 * 1024);

namespace {

constexpr const char *kFsBase = "/lfs";
constexpr const char *kFsPartition = "spiffs";
constexpr const char *kTlsIdentityPath = "/lfs/tls_id.bin";
// The loop's priority: the level the player's loop takes while a client is on (#371). The
// front end renders nothing, so nothing else needs the CPU more; it sleeps a tick per pass.
constexpr UBaseType_t kLoopPrio = 10;
// The BLE central's session id over the link; the wss sessions are 1..LM_WSS_SESSIONS
// (netstack_ws_session()). Its pushes aren't relayed (the P4 pushes to wss sessions).
constexpr uint16_t kBleSession = LK_SESSION_BLE;

// ClientMessage arms routed here (shared/protocol/proto/ledmapper.proto).
constexpr int32_t kArmSetDeviceName = 27;
constexpr int32_t kArmUploadChunk = 29;
constexpr int32_t kArmSubmitEffect = 21;
constexpr int32_t kArmGetTlsInfo = 45;
constexpr int32_t kArmGetStorage = 174;
constexpr int32_t kArmResetStorage = 177;
constexpr int32_t kArmOtaBegin = 70;
constexpr int32_t kArmGetOtaStatus = 74;
constexpr int32_t kArmOtaReboot = 75;
// The mesh's own arms (mesh_gw.rs): this chip runs the mesh layer.
constexpr int32_t kArmGetMesh = 100;
constexpr int32_t kArmMeshAdmin = 101;
// get_device_log (docs/design/device-log.md): a mesh member's (`node` set) is this chip's
// mesh layer's to read (L3); this fixture's own is the device-log server's.
constexpr int32_t kArmGetDeviceLogMesh = 161;
// Whether handle()'s reply may be dropped on a full send window (lm_ws_reply_droppable).
bool g_reply_droppable = false;
// millis() of an accepted reset_storage for this chip's lost storage (0: none).
uint32_t g_storage_reset_at = 0;
constexpr int32_t kArmMeshSend = 99;
// ServerMessage arm of an error reply (a local part the P4 refused).
constexpr int32_t kArmErrorReply = 9;
// UploadChunk.Kind EFFECT: a whole-mesh effect share comes as mesh_send windows of it.
constexpr uint32_t kUploadKindEffect = 2;
// The largest sharded mesh_send reassembled here: a mesh blob (splanc_mesh::blob::BLOB_MAX,
// 10 KB) plus the mesh_send around it. A bigger one goes to the P4 (which refuses it).
constexpr uint32_t kMeshUploadMax = 10 * 1024 + 512;

Preferences g_prefs;
bool g_fs_ok = false;
char g_mac[18] = "";
char g_name[33] = "Led Widget";

// One reply buffer for wss and BLE, with the WS header headroom the transport writes in
// place (kWsSendHeadroom). The P4's replies land here too (frontend_forward).
struct {
  uint8_t headroom[16];
  uint8_t data[2048];
} g_tx;
static_assert(sizeof g_tx.headroom >= kWsSendHeadroom, "tx needs WS header headroom");
uint8_t (&tx)[2048] = g_tx.data;

char g_tls_state[16] = "";
char g_cert_sha[65] = "";
bool g_tls_persisted = false;

struct {
  uint32_t forwarded, unavailable, local, mesh_app, mesh_ctl, mesh_ctl_failed, mesh_sends, mesh_local_failed,
      mesh_uploads, mesh_upload_nomem;
  uint32_t staged, stage_late, stage_refused, stage_unsent, loaded, load_refused, fx_fetches, kiosk_refused;
} g_stats;
// The lowest free internal heap seen since the last status line (sampled every loop).
uint32_t g_heap_window_min = UINT32_MAX;

int reply_error(const char *code, const char *msg) {
  const int32_t n = ota_encode_error(code, msg, tx, sizeof tx);
  return n > 0 ? (int)n : -1;
}

// The P4 isn't answering. One that hasn't for 60 s (a P4 boot takes under 20) failed to start, and saying "retry in a moment" for good hid it (a P4 out of
// memory for its link, firmware 1.19.4): its own code, for the app to show.
int reply_p4_down() {
  if (frontend_p4_failed()) {
    return reply_error("player_failed",
                       "the player (P4) did not start. Power-cycle the lamp; if that doesn't help, "
                       "install the firmware again over USB");
  }
  return reply_error("player_unavailable", "the player (P4) is not up yet; retry in a moment");
}

// get_device_log (devlog.h, docs/design/device-log.md): -2 = not that arm. source 0 is this
// chip's log and session closes, answered here whether the P4 is up or not (like
// get_tls_info); source 1 is the P4's own, forwarded (-3: forward it). Owner only on a
// kiosk (handle() checks). noinline: its buffers stay off handle()'s frame.
__attribute__((noinline)) int devlog_reply(const uint8_t *msg, size_t len) {
  lm_devlog::Request q;
  if (!lm_devlog::parse_request(msg, len, &q)) return -2;
  g_stats.local++;
  int n = -1;
  switch (lm_devlog::route(q, lm_devlog::Chip::kFrontEnd)) {
    case lm_devlog::Route::kLocal:
      n = lm_devlog::serve_local(q, tx, sizeof tx);
      break;
    case lm_devlog::Route::kForwardP4:
      g_stats.local--;
      if (frontend_p4_up()) return -3;
      n = lm_devlog::encode_error(q, "player_unavailable", tx, sizeof tx);
      break;
    case lm_devlog::Route::kBadSource:
      n = lm_devlog::encode_error(q, "unsupported_source", tx, sizeof tx);
      break;
  }
  return n > 0 ? n : -1;
}

// The answer to a message the P4 didn't take (frontend_forward kFwdUnsent / kFwdRefused):
// error{busy} or error{refused} for that request, in tx; 0 when it doesn't fit. Never -1:
// a P4 that is slow for a second (its link send queue full under slider traffic) or refuses
// one message must not cost the phone its control link (ctrldrop C10). The client retries
// the request; the P4 holds nothing of it (frontend_link.cpp) and the session stays its.
// An unsent live move (lm_live_move: `msg` is the client's whole message, a mesh_send's
// included) gets no reply: nobody awaits it, and a busy would only be noise.
int reply_unsent(int fwd, const uint8_t *msg, size_t len) {
  return frontend_unsent_reply(
      fwd, fwd == kFwdUnsent && lm_live_move(msg, len), [](const char *code, const char *msg, uint8_t *out, size_t cap) { return (int)ota_encode_error(code, msg, out, cap); },
      tx, sizeof tx);
}

// A rename: persisted, advertised over BLE and mDNS, and handed to the P4 (LK_OP_NAME).
void apply_rename(const uint8_t *msg, size_t len) {
  char name[33];
  const int32_t n = lm_relay_device_name(msg, len, reinterpret_cast<uint8_t *>(name), sizeof name);
  if (n <= 0 || strncmp(name, g_name, sizeof g_name) == 0) return;
  strncpy(g_name, name, sizeof g_name - 1);
  g_name[sizeof g_name - 1] = 0;
  g_prefs.putString("name", g_name);
  improv_ble_set_name(g_name);
  lm_relay_set_identity(nullptr, g_name, nullptr, nullptr);
  frontend_link_set_identity(g_mac, g_name);
  Log().printf("[relay] renamed to \"%s\"\n", g_name);
}

// -- the mesh (mesh_glue.h's hooks; main.cpp has the player's) ----------------------------

// The mesh's gateway sessions are per connection, kiosk-source numbered (1 = wss, 2 = BLE;
// player_ffi.h), as on the players, which serve one wss client. This front end serves
// LM_WSS_SESSIONS: the wss session that last used a mesh arm owns connection 1, and another
// session taking it over first ends whatever session (an admin unlock) the owner held, so
// one client never rides another's unlock.
uint16_t g_mesh_ws_owner = 0;
uint16_t g_mesh_session = 0;  // see lm_kiosk_visitor_group
bool g_mesh_ws_closed = false;  // the owner's session ended (netstack_session_closed)
void (*g_session_closed_next)(uint16_t) = nullptr;

// A whole-mesh effect bigger than one window: the app sends the mesh_send as upload_chunk
// windows of kind EFFECT (net/client.ts sendChunked). The P4 can't be the gateway, so the
// windows of one whose first bytes are a mesh_send are reassembled here, acked here, and the
// whole frame goes to mesh_send(). One upload at a time; its buffer is the heap's, taken when
// its first window comes (checked: none at boot, #1029) and freed when it ends or is dropped
// (its session ended: poll_mesh_sessions).
struct {
  uint8_t *buf;
  uint32_t len, total, upload_id, next_seq;
  uint16_t session;
} g_up;

void mesh_upload_drop() {
  free(g_up.buf);
  g_up = {};
}
uint16_t g_up_closed = 0;  // a session that ended (netstack_session_closed), for poll_mesh_sessions

void poll_mesh_sessions() {
  if (g_up_closed != 0) {
    if (g_up.buf != nullptr && g_up.session == g_up_closed) mesh_upload_drop();
    g_up_closed = 0;
  }
  if (g_mesh_ws_closed) {
    g_mesh_ws_closed = false;
    g_mesh_ws_owner = 0;
  }
  // The BLE central went away: its link session ends on the P4 too (its kiosk unlock with it).
  static bool ble_was = false;
  const bool ble = improv_ble_central_connected();
  if (ble_was && !ble) {
    frontend_link_session_closed(kBleSession);
    if (g_up.buf != nullptr && g_up.session == kBleSession) mesh_upload_drop();
  }
  ble_was = ble;
  lm_mesh_sessions(g_mesh_ws_owner != 0, ble);
}

// The mesh layer's answer to a mesh arm (lm_mesh_app): >= 0 the reply's length in tx, -3 a
// mesh_send whose local part (*inner) this fixture applies too, else it passes on it.
int32_t mesh_app_raw(uint16_t session, const uint8_t *msg, size_t len, const uint8_t **inner, uint32_t *inner_len) {
  uint32_t conn = LM_KIOSK_SRC_BLE;
  if (session != kBleSession) {
    conn = LM_KIOSK_SRC_WSS;
    if (session != g_mesh_ws_owner) {
      if (g_mesh_ws_owner != 0) lm_mesh_sessions(0, improv_ble_central_connected());
      g_mesh_ws_owner = session;
      g_mesh_ws_closed = false;
      lm_mesh_sessions(1, improv_ble_central_connected());
    }
  }
  *inner = nullptr;
  *inner_len = 0;
  g_mesh_session = session;
  const int32_t r = lm_mesh_app(conn, msg, len, tx, sizeof tx, inner, inner_len);
  g_mesh_session = 0;
  return r;
}

// get_mesh / mesh_admin: the reply's length in tx, or -1 when the mesh layer passes on it.
int mesh_app(uint16_t session, const uint8_t *msg, size_t len) {
  const uint8_t *inner = nullptr;
  uint32_t inner_len = 0;
  const int32_t r = mesh_app_raw(session, msg, len, &inner, &inner_len);
  if (r == -3) lm_mesh_app_done(1);  // never for these arms; keep the op whole if it were
  return r >= 0 ? (int)r : -1;
}

// The gateway (docs/design/mesh.md §8, mesh M5/M6): the app's mesh_send from `session` goes
// into this chip's mesh layer, as on a netstack player (main.cpp lm_ws_dispatch). Its reply
// (a refusal, or an effect share's result_ready: the P4 then loads the share on the same
// frame as the members, through lm_mesh_stage) is the app's; a relayed control's local part
// (-3) goes to the P4 as this session's own message, and the P4's reply to it is the app's,
// exactly as if the app had sent it alone. The reply's length in tx, or 0 for none.
int mesh_send(uint16_t session, const uint8_t *msg, size_t len) {
  g_stats.mesh_sends++;
  const uint8_t *inner = nullptr;
  uint32_t inner_len = 0;
  const int32_t r = mesh_app_raw(session, msg, len, &inner, &inner_len);
  if (r >= 0) return (int)r;
  if (r != -3) return reply_error("bad_message", "not a mesh_send");
  if (!frontend_p4_up()) {
    lm_mesh_app_done(1);
    g_stats.mesh_local_failed++;
    return reply_p4_down();
  }
  // An effect load (a store share, or alone in the mesh) takes the P4 longer than a control.
  const int wait_ms = lm_envelope_arm(inner, inner_len) == kArmSubmitEffect ? 10000 : 1000;
  const int n = frontend_forward(session, inner, inner_len, tx, sizeof tx, wait_ms);
  const bool failed = n < 0 || (n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmErrorReply);
  lm_mesh_app_done(failed ? 1 : 0);
  if (failed) g_stats.mesh_local_failed++;
  if (n >= 0) return n;
  if (n == kFwdUnsent || n == kFwdRefused) return reply_unsent(n, msg, len);
  return reply_error("player_unavailable", "the player (P4) did not answer");
}

int reply_kiosk_locked() {
  return reply_error("kiosk_locked", "not available while the kiosk is locked (owner: kiosk_unlock)");
}

// The window's reply length in tx (a chunk_ack, or the whole mesh_send's reply on the last),
// 0 none, -1 drop the session, or -4 when the window isn't one of ours (the P4 takes it).
int mesh_upload(uint16_t session, const uint8_t *msg, size_t len) {
  LmRelayChunk ch;
  if (lm_relay_upload_chunk(msg, len, &ch) != 1) return -4;
  const uint8_t *payload = msg + ch.payload_off;
  const bool ours = g_up.buf != nullptr && g_up.session == session && g_up.upload_id == ch.upload_id;
  if (!ours) {
    // A new upload from the session that had one: the old one is over (the app moved on).
    if (g_up.buf != nullptr && g_up.session == session) mesh_upload_drop();
    if (ch.seq != 0 || ch.kind != kUploadKindEffect || lm_envelope_arm(payload, ch.payload_len) != kArmMeshSend) return -4;
    const uint32_t total = lm_relay_frame_len(payload, ch.payload_len);
    if (total == 0 || total > kMeshUploadMax || total < ch.payload_len) return -4;
    // A visitor's on a locked lamp is refused here already.
    if (lm_p4lock::visitor_group(frontend_p4_lock(), frontend_p4_unlocked(session)) == lm_p4lock::kVisitorRefused) {
      g_stats.kiosk_refused++;
      return reply_kiosk_locked();
    }
    if (g_up.buf != nullptr) {
      // Another session's share is still coming in: one at a time.
      return reply_error("busy", "another whole-mesh effect is on its way; try again");
    }
    uint8_t *b = static_cast<uint8_t *>(heap_caps_malloc(total, MALLOC_CAP_8BIT));
    if (b == nullptr) {
      g_stats.mesh_upload_nomem++;
      return reply_error("busy", "not enough memory for the whole-mesh effect right now; try again");
    }
    g_up = {b, 0, total, ch.upload_id, 0, session};
    g_stats.mesh_uploads++;
  }
  if (ch.seq != g_up.next_seq || g_up.len + ch.payload_len > g_up.total) {
    mesh_upload_drop();
    return reply_error("bad_upload", "upload windows out of order");
  }
  memcpy(g_up.buf + g_up.len, payload, ch.payload_len);
  g_up.len += ch.payload_len;
  g_up.next_seq++;
  if (!ch.last) {
    const int32_t n = lm_relay_chunk_ack(ch.upload_id, ch.seq, tx, sizeof tx);
    return n > 0 ? (int)n : -1;
  }
  if (g_up.len != g_up.total) {
    mesh_upload_drop();
    return reply_error("bad_upload", "upload ended short");
  }
  // The mesh layer copies what it keeps (a share's blob): the buffer goes once it answers.
  const int n = mesh_send(session, g_up.buf, g_up.len);
  mesh_upload_drop();
  return n;
}

}  // namespace

// The relayed control for this fixture (after the mesh tick, loopTask): the P4 is the
// player, so it goes over the link and the mesh gets the P4's result. A P4 that is down or
// silent fails it with a kMeshP4* code (frontend_link.h); the gateway reports it missing.
extern "C" int32_t lm_mesh_member_dispatch(const uint8_t *in, uint32_t len, uint32_t *code) {
  *code = 0;
  g_stats.mesh_ctl++;
  const int st = frontend_forward_mesh(in, len, code, 1000);
  if (st != 0) g_stats.mesh_ctl_failed++;
  return st;
}

// A finished mesh_send result (want_reply: every member's answer) to its connection.
extern "C" void lm_mesh_push(uint32_t conn, uint8_t *frame, uint32_t len) {
  if (conn == LM_KIOSK_SRC_BLE) {
    if (improv_ble_central_connected()) player_ble_push(frame, len);
  } else if (g_mesh_ws_owner != 0) {
    netstack_ws_send_to(g_mesh_ws_owner, frame, len);
  }
}

// What this member broadcasts: the P4's player status from its HEARTBEAT (0s while the P4
// is down: the gateway lists the fixture with fps 0).
// Discovery (docs/design/mesh-discovery-invite.md §5.1): the beacon names this lamp a P4.
extern "C" uint32_t lm_mesh_kind() { return 1; }

// The member telemetry (#1424, telemetry_record.h). Source 0: this chip (its mesh time, the
// C6 <-> P4 link clock, its lifecycle; nothing renders here). Source 1: the P4's record from
// its last HEARTBEAT, aged to now, with the link clock and its phase sample on mesh time.
extern "C" uint32_t lm_mesh_telemetry(int64_t sample_local_us, void *out) __attribute__((weak));
static void tm_link(lm_tm::Record &r, int64_t off, int32_t rtt) {
  if (rtt < 0) return;
  r.flags |= lm_tm::kFlagLink;
  r.link_off_us = lm_tm::sat_i32(off);
  r.link_rtt_us = lm_tm::sat16((uint64_t)rtt);
}
int lm_devlog::telemetry_serve(const Request &q, uint8_t *out, size_t cap) {
  const int64_t now = esp_timer_get_time();
  lm_tm::Record r;
  uint8_t b[LK_TM_MAX];
  uint32_t layout = 0;
  int64_t at = 0, off = 0;
  int32_t rtt = -1;
  const uint32_t pn = frontend_p4_telemetry(b, &layout, &at, &off, &rtt);
  if (q.source == 1) {
    if (pn < lm_tm::kRecordSize || layout != lm_tm::kRecordLayout || !frontend_p4_up())
      return encode_error(q, "player_unavailable", out, cap);
    r = lm_tm::decode(b);
    // Aged to now: the record left the P4 up to a second ago.
    const uint32_t age_ms = (uint32_t)((now - at) / 1000);
    if (r.window_age_ms != lm_tm::kNever16) r.window_age_ms = lm_tm::sat16((uint64_t)r.window_age_ms + age_ms);
    if (r.load_age_ms != lm_tm::kNever32) r.load_age_ms = lm_tm::sat32((uint64_t)r.load_age_ms + age_ms);
    tm_link(r, off, rtt);
    // Its phase sample is P4 ms (low 32): onto our clock, then mesh time.
    int64_t local_us = 0;
    if (r.sample_fx_ms != 0 && rtt >= 0) {
      const int64_t p4_now_ms = (now + off) / 1000;
      const int64_t p4_ms = p4_now_ms - (int64_t)(uint32_t)((uint32_t)p4_now_ms - r.sample_mesh_ms);
      local_us = p4_ms * 1000 - off;
    }
    r.sample_mesh_ms = 0;
    // The fixture's look and show epoch live in this chip's mesh, not on the P4.
    lm_tm::TmMesh m{};
    if (lm_mesh_telemetry && lm_mesh_telemetry(local_us, &m)) {
      if (m.look & 1) r.effect_hash = m.look_hash;
      if (m.look & 2) r.flags |= lm_tm::kFlagLocalLook;
      if (m.look & 4) r.epoch_flags |= lm_tm::kEpochSet;
      r.epoch_gen = (uint16_t)m.epoch_gen;
      if (local_us != 0) r.sample_mesh_ms = m.sample_mesh_ms;
    }
  } else {
    uint32_t h = 2166136261u;
    for (const char *c = LM_VERSION; *c; c++) h = (h ^ (uint8_t)*c) * 16777619u;
    r.firmware = h;
    r.uptime_s = (uint32_t)(now / 1000000);
    r.boot_count = lm_incident_boot_count ? lm_incident_boot_count() : 0;
    const esp_reset_reason_t rr = esp_reset_reason();
    r.reset_reason = (uint8_t)rr;
    if (rr == ESP_RST_POWERON) r.flags |= lm_tm::kFlagColdBoot;
    if (lm_incident_newest_life)
      lm_incident_newest_life(&r.incident_kind, &r.incident_boots_ago, &r.incident_code, &r.incident_pc);
    lm_tm::TmMesh m{};
    if (lm_mesh_telemetry && lm_mesh_telemetry(0, &m)) lm_tm::fill_mesh(r, m);
    r.sample_mesh_ms = 0;
    if (pn) r.flags |= lm_tm::kFlagP4;
    tm_link(r, off, rtt);
  }
  uint8_t e[lm_tm::kRecordSize];
  lm_tm::encode(r, e);
  return encode_telemetry(q, e, sizeof e, lm_tm::kRecordLayout, r.boot_count, out, cap);
}

extern "C" void lm_mesh_status_fill(uint32_t *fps, uint32_t *brightness, uint32_t *firmware) {
  if (!frontend_p4_status(fps, brightness, firmware)) *fps = *brightness = *firmware = 0;
}

// Background mesh work (the tick, session crypto) runs below the render task on a player
// (PR-40). Nothing renders here: loopTask keeps its priority.
extern "C" uint32_t lm_prio_below_render() { return (uint32_t)uxTaskPriorityGet(nullptr); }
extern "C" void lm_prio_restore(uint32_t) {}

// The mesh's console lines for the P4's console ("[c6] [mesh] ..."): this chip's console
// isn't wired on the P4 boards.
extern "C" void lm_mesh_console_tee(const char *line) { frontend_link_log(line); }

// The show epoch (mesh time, M4) mapped onto the player's time base, from the mesh's tick:
// the time base lives on the P4 (its render clock), so this is the mirror in frontend_link
// (link_mesh.h): this chip's clock here, the P4's there through the C6 <-> P4 offset, and
// -1 ("busy", asked again) until the P4's own state is in. The same contract as main.cpp's
// on a C6 player: a time base the app set on the P4 shows up here as a change.
extern "C" int32_t lm_mesh_tb(int32_t op, int64_t *epoch_ms, int64_t shift_ms) {
  return frontend_mesh_tb(op, epoch_ms, shift_ms);
}

// Effect sharing (mesh M6, mesh_blob.rs): a shared effect is staged on the P4 (its render
// task loads it on the first frame at/after the show-clock time, as on every member). The
// mesh keeps the blob here; the P4 its own copy, by our id, until it reports the load
// (LK_OP_STAGED). Loop task (the mesh's after-tick work), like relayed control.
namespace {
struct StageEntry {
  uint32_t id;
  const uint8_t *frame;  // the mesh's blob (what staged_take hands back)
  uint32_t ups;          // frontend_p4_ups() when staged: a restarted P4 lost it
  uint8_t done;          // 0 staged, 1 loaded, 2 refused
};
constexpr int kStageMax = 3;
StageEntry g_stage[kStageMax];
int g_n_stage = 0;
uint32_t g_stage_id = 0;

// The P4's reports, and stages a restarted P4 lost (refused: the mesh's slot is a held blob
// again).
void poll_staged_reports() {
  uint32_t id = 0;
  uint8_t r = 0;
  while (frontend_take_staged(&id, &r)) {
    for (int i = 0; i < g_n_stage; i++) {
      if (g_stage[i].id == id && !g_stage[i].done) g_stage[i].done = r == 1 ? 1 : 2;
    }
  }
  for (int i = 0; i < g_n_stage; i++) {
    if (!g_stage[i].done && g_stage[i].ups != frontend_p4_ups()) g_stage[i].done = 2;
  }
}

void stage_remove(int i) { g_stage[i] = g_stage[--g_n_stage]; }
}  // namespace

// The user's choices are known on the P4: it checks a staged share at its time.
extern "C" bool lm_mesh_user_chose_since(uint32_t, int64_t) { return false; }

extern "C" int32_t lm_mesh_stage(const uint8_t *frame, uint32_t len, uint32_t apply_at_ms, int64_t /*since_us*/,
                                 const uint8_t **replaced) {
  *replaced = nullptr;
  poll_staged_reports();
  // Not stageable now (P4 down, every entry in use, no answer): "its time has passed", so
  // the mesh loads it at once through the relayed control (lm_mesh_member_dispatch).
  if (!frontend_p4_up() || g_n_stage == kStageMax) {
    g_stats.stage_unsent++;
    return 0;
  }
  if (++g_stage_id == 0) g_stage_id = 1;
  const uint32_t id = g_stage_id;
  int8_t r = -1;
  uint32_t replaced_id = 0;
  if (frontend_mesh_stage(id, apply_at_ms, frame, len, &r, &replaced_id) != 0) {
    g_stats.stage_unsent++;
    return 0;
  }
  if (r == 1) {
    for (int i = 0; i < g_n_stage; i++) {
      if (replaced_id && g_stage[i].id == replaced_id && !g_stage[i].done) {
        *replaced = g_stage[i].frame;
        stage_remove(i);
        break;
      }
    }
    g_stage[g_n_stage++] = {id, frame, frontend_p4_ups(), 0};
    g_stats.staged++;
  } else if (r == 0) {
    g_stats.stage_late++;
  } else {
    g_stats.stage_refused++;
  }
  return r;
}

// The staged frame the P4's render task loaded (1) or refused (2): handed back to the mesh.
extern "C" uint32_t lm_mesh_staged_take(const uint8_t **frame) {
  *frame = nullptr;
  poll_staged_reports();
  for (int i = 0; i < g_n_stage; i++) {
    if (!g_stage[i].done) continue;
    *frame = g_stage[i].frame;
    const uint32_t r = g_stage[i].done;
    (r == 1 ? g_stats.loaded : g_stats.load_refused)++;
    stage_remove(i);
    return r;
  }
  return 0;
}

// The mesh turns off and frees its blobs: the P4 forgets what it staged.
extern "C" void lm_mesh_staged_cancel() {
  if (g_n_stage) frontend_mesh_cancel();
  g_n_stage = 0;
}

// The P4's persisted deck-A frame (/lfs/fx.pb), which a member already showing a shared
// effect has (no fetch) and a catch-up skips: a copy here while the mesh is on, fetched
// again whenever the P4's write counter moves (poll_fx_copy). Read from the mesh's tick, so
// never over the link: 0 while the copy isn't current.
namespace {
uint8_t *g_fx = nullptr;
uint32_t g_fx_len = 0;
uint32_t g_fx_gen = 0;
bool g_fx_valid = false;
int64_t g_fx_tried_us = 0;
constexpr size_t kFxCap = 10 * 1024;  // splanc_mesh::blob::BLOB_MAX: a bigger frame is no blob

bool fx_current() {
  uint32_t gen = 0;
  return g_fx_valid && frontend_p4_fx_gen(&gen) && gen == g_fx_gen;
}

void fx_drop() {
  free(g_fx);
  g_fx = nullptr;
  g_fx_len = 0;
  g_fx_valid = false;
}

void poll_fx_copy() {
  if (!lm_mesh_on_now()) {
    if (g_fx || g_fx_valid) fx_drop();
    return;
  }
  uint32_t gen = 0;
  if (!frontend_p4_fx_gen(&gen) || (g_fx_valid && gen == g_fx_gen)) return;
  const int64_t now = esp_timer_get_time();
  if (now - g_fx_tried_us < 500 * 1000) return;
  g_fx_tried_us = now;
  fx_drop();
  uint8_t *b = static_cast<uint8_t *>(malloc(kFxCap));
  if (!b) return;
  const int n = frontend_mesh_effect_file(b, kFxCap);
  g_stats.fx_fetches++;
  // When the copy came in (ms since this chip booted) and how long the fetch took: a catch-up
  // waits for it on a member (mesh_blob.rs CATCHUP_WAIT_US).
  {
    char line[96];
    snprintf(line, sizeof line, "[relay] fx copy gen=%u len=%d fetch_ms=%lld boot_ms=%lld\n", (unsigned)gen, n,
             (long long)((esp_timer_get_time() - now) / 1000), (long long)(esp_timer_get_time() / 1000));
    Log().print(line);
    frontend_link_log(line);  // on the P4's console too, where the rig reads it
  }
  if (n < 0 || n == 1) {  // no answer, or (1 byte) the P4 couldn't read fx.pb now: ask again
    free(b);
    return;
  }
  if (n == 0) {
    free(b);
  } else {
    uint8_t *f = static_cast<uint8_t *>(realloc(b, (size_t)n));
    g_fx = f ? f : b;
  }
  g_fx_len = (uint32_t)n;
  g_fx_gen = gen;
  g_fx_valid = true;
}
}  // namespace

// The copy is only made current from a whole answer (poll_fx_copy), so its 0 is "no effect".
extern "C" uint32_t lm_mesh_effect_unread() { return 0; }
extern "C" uint32_t lm_mesh_effect_held() { return 0; }  // no pairs here (nothing persisted)
extern "C" uint32_t lm_mesh_effect_file_at(uint32_t off, uint8_t *buf, uint32_t cap) {
  if (!fx_current() || off >= g_fx_len) return 0;
  const uint32_t n = cap < g_fx_len - off ? cap : g_fx_len - off;
  memcpy(buf, g_fx + off, n);
  return n;
}

extern "C" uint32_t lm_mesh_effect_file(uint8_t *buf, uint32_t cap) {
  if (!fx_current() || g_fx_len == 0) return 0;
  if (buf == nullptr) return g_fx_len;
  const uint32_t n = cap < g_fx_len ? cap : g_fx_len;
  memcpy(buf, g_fx, n);
  return n;
}

// The P4's fx.pb write counter, as far as this copy of it goes (mesh_blob.rs LocalLook): 0
// while the copy isn't current (the mesh asks again).
extern "C" uint32_t lm_mesh_fx_gen(uint32_t *gen) {
  if (!fx_current()) return 0;
  *gen = g_fx_gen;
  return 1;
}

// A gateway's catch-up of a member that joins late (its scene and deck B): the P4 holds
// them, and reading them over the link from the mesh's tick is a follow-up, so a late joiner
// gets the shared effect but not this gateway's slider values. (The share's check is
// relay_ffi.rs lm_fx_check_effect.)
extern "C" int32_t lm_mesh_scene_frames(uint8_t *, uint32_t) { return 0; }
// Scenes (scene_ffi.rs): the front end keeps none; its catch-ups send its look.
extern "C" uint32_t lm_mesh_scene_cued(uint8_t *, uint32_t) { return 0; }
extern "C" void lm_scene_set_member(uint16_t, const uint8_t *, size_t) {}
extern "C" const uint8_t *lm_mesh_deckb_frame(uint32_t *len) {
  *len = 0;
  return nullptr;
}
// The module share is a gateway role too (no player core here: refuse as bad_module).
extern "C" uint32_t lm_gm_check(const uint8_t *, size_t) { return 0xb021; }
// No loop engine on the front end: a catch-up applies whole.
extern "C" bool lm_loop_owns(const uint8_t *, size_t) { return false; }
// Kiosk visitors over the mesh (D-720, mesh_gw.rs): the P4's kiosk is not this front end's,
// so it neither relays a visitor's play (on a locked lamp it refuses it) nor takes one relayed.
// The session whose message the mesh layer handles right now (mesh_app_raw), 0 = none.
extern "C" int32_t lm_kiosk_visitor_group() {
  return g_mesh_session == 0 ? -1 : lm_p4lock::visitor_group(frontend_p4_lock(), frontend_p4_unlocked(g_mesh_session));
}
extern "C" bool lm_kiosk_mesh_visitor_ok() { return false; }
extern "C" void lm_kiosk_set_mesh_visitor(bool) {}

// The mesh wall clock (clock_ffi.rs on the players): the front end keeps no wall clock of
// its own, so it never originates the CLOCK record (no time set) and drops the one it
// receives. Carrying it to the P4 over the link is a follow-up.
extern "C" uint32_t lm_clock_wall_get(int64_t *unix_us, int64_t *at_us, int64_t *err_us,
                                      uint8_t *source) {
  *unix_us = *at_us = *err_us = 0;
  *source = 0;
  return 0;
}
extern "C" uint32_t lm_clock_zone_get(const uint8_t **rule, uint32_t *rule_len,
                                      const uint8_t **name, uint32_t *name_len) {
  static const uint8_t kEmpty[1] = {0};
  *rule = *name = kEmpty;
  *rule_len = *name_len = 0;
  return 0;
}
extern "C" uint32_t lm_clock_mesh(int64_t, int64_t, int64_t, int64_t, uint32_t, uint16_t, bool) {
  return 0;
}
extern "C" void lm_clock_user_get(uint16_t, uint32_t *out) { out[0] = out[1] = out[2] = out[3] = 0; }
extern "C" void lm_clock_user_mesh(const uint32_t *, bool, int64_t, int64_t) {}
extern "C" uint32_t lm_clock_mesh_zone(const uint8_t *, uint32_t, const uint8_t *, uint32_t) {
  return 0;
}
extern "C" void lm_clock_mesh_clear() {}
// Topics (uniform_pool.rs on the players, docs/design/mesh-messaging.md): the front end has
// no IMU and renders nothing itself; carrying topics to the P4 over the link is a follow-up.
extern "C" uint32_t lm_topic_imu_sample(float *, uint32_t) { return 0; }
extern "C" bool lm_topic_post(const uint8_t *, size_t, const float *, size_t, uint16_t, int64_t) { return true; }
extern "C" void lm_topic_forget_mesh() {}
extern "C" uint32_t lm_topic_local(uint32_t, uint8_t *, uint8_t *, float *, uint32_t *) { return 0; }
extern "C" void lm_topic_mb_stats(uint32_t *, uint32_t *) {}
extern "C" uint32_t lm_topic_reads() { return 0; }
extern "C" uint32_t lm_topic_pub(uint32_t *, bool *, uint8_t *, uint8_t *) { return 0; }

namespace {

// One player message from wss session `session` (or the BLE central): the reply's length
// in tx, 0 for none, or -1 to drop the session (the client resumes).
int handle(uint16_t session, const uint8_t *msg, size_t len) {
  const int32_t arm = lm_one_arm(msg, len);
  if (arm < 0) {
    g_stats.local++;
    return reply_error("bad_message", "not one message");
  }
  // What this chip carries out itself is the owner's on a locked kiosk, as on a player without
  // a P4 (p4_lock.h). The P4 gates the rest.
  if (lm_p4lock::refuses(frontend_p4_lock(), arm, frontend_p4_unlocked(session)) &&
      !(lm_mesh_way_out_open && lm_mesh_way_out_open() && lm_way_out_ask(msg, len))) {
    g_stats.local++;
    g_stats.kiosk_refused++;
    return reply_kiosk_locked();
  }
  // The TLS identity and the Wi-Fi policy are this chip's: answered here, P4 or not.
  if (arm == kArmGetTlsInfo) {
    g_stats.local++;
    const int32_t n = ota_encode_tls_info(g_tls_state, g_cert_sha, g_tls_persisted, tx, sizeof tx);
    return n > 0 ? (int)n : -1;
  }
  {
    const int n = devlog_reply(msg, len);
    if (n != -2 && n != -3) return n;
  }
  {
    const int32_t n = lm_relay_local(msg, len, tx, sizeof tx);
    if (n != -1) {
      g_stats.local++;
      return n > 0 ? (int)n : -1;
    }
  }
  // This chip's own storage (certificate, mesh key) didn't mount (fs_mount.h): report and
  // reset that one first. Once it works, both arms are the P4's.
  if (!g_fs_ok && (arm == kArmGetStorage || arm == kArmResetStorage)) {
    g_stats.local++;
    if (arm == kArmResetStorage) g_storage_reset_at = millis() | 1;
    const int32_t n = lm_relay_storage_lost_info(tx, sizeof tx);
    return n > 0 ? (int)n : -1;
  }
  // The mesh's membership and listing are this chip's: the mesh layer runs here. A kiosk
  // (the P4's player state) refuses them on a session its owner has not unlocked, as a C6
  // player's kiosk gate does (D-505): the P4 gates every session on its own and says which
  // are unlocked (frontend_p4_unlocked). While the P4 is down a kiosk stays locked.
  if (arm == kArmGetMesh || arm == kArmMeshAdmin) {
    const int n = mesh_app(session, msg, len);
    if (n >= 0) {
      g_stats.mesh_app++;
      return n;
    }
  }
  // A mesh member's device log (L3): read through this chip's mesh layer at the lowest
  // priority. The owner's, as get_mesh: refused on a locked kiosk session. Not a member's
  // (`node` 0 or this node): the mesh layer passes (-2) and the device-log server answers.
  if (arm == kArmGetDeviceLogMesh) {
    const int n = mesh_app(session, msg, len);
    if (n >= 0) {
      g_stats.mesh_app++;
      // The refusal is best-effort (lm_ws_reply_droppable): never block this task on a
      // full send window while the app drags (the read times out and backs off instead).
      g_reply_droppable = n > 0;
      return n;
    }
  }
  // A look control the P4 plays here (not through the mesh layer): device-log reads over the
  // mesh wait 500 ms after it, as on a player (the phone's link owns the radio).
  lm_mesh_note_arm((uint32_t)arm);
  // The gateway: the app's mesh_send goes into this chip's mesh layer (mesh_send above). No
  // kiosk check here: the mesh layer asks lm_kiosk_visitor_group (a visitor gets LOCKED and
  // plays on this lamp alone), then its own gate wants the admin's unlock; and a local part goes to the P4 as this
  // session's message, through the P4's own kiosk gate.
  if (arm == kArmMeshSend) return mesh_send(session, msg, len);
  if (arm == kArmUploadChunk) {
    const int n = mesh_upload(session, msg, len);
    if (n != -4) return n;
  }
  // Firmware updates are the P4's (ota_p4.cpp, docs/design/p4-c6-split.md §5.1): its
  // package carries this front end's image too, and it reflashes this C6 at its next
  // boot. Writing a sector and the final read-back verify take a moment, hence the longer
  // wait. While the P4 is down get_ota_status is answered here, so a client watching an
  // update sees the board still there, but as a stand-in ("player_unavailable", no
  // last_result): this C6's own update history is not the P4's verdict (a stale
  // "rolled_back" there failed good 1.19.0 updates in the app). The other arms get no
  // reply, and the client's resume retries them once the P4 is back. One the P4 didn't take
  // (its link full for the whole 10 s, or refused) is answered error{busy} / error{refused}:
  // the app's update counts it as a resume (net/client.ts hands it to the oldest waiter, an
  // ota_chunk's included) and goes on from the P4's offset, on the same connection. Before,
  // it dropped the session (or answered nothing: a 30 s chunk timeout).
  if (arm >= kArmOtaBegin && arm <= kArmOtaReboot) {
    const int n = frontend_forward(session, msg, len, tx, sizeof tx, 10000);
    if (n > 0) return n;
    if (n == 0) return 0;
    if (arm == kArmGetOtaStatus) return ota_app_stand_in_status(tx, sizeof tx);
    return n == kFwdUnsent || n == kFwdRefused ? reply_unsent(n, msg, len) : 0;
  }
  const bool p4_up = frontend_p4_up();
  if (p4_up) {
    const int n = frontend_forward(session, msg, len, tx, sizeof tx, 1000);
    g_stats.forwarded++;
    // A rename the P4 took (its reply is the Welcome that echoes it): here too, BLE and mDNS
    // advertise the name.
    if (arm == kArmSetDeviceName && lm_p4lock::p4_accepted(n, n > 0 && lm_envelope_arm(tx, (size_t)n) == kArmErrorReply))
      apply_rename(msg, len);
    if (n >= 0) return n;
    // The P4's, not taken: error{busy} / error{refused} for this request; the session stays.
    if (n == kFwdUnsent || n == kFwdRefused) return reply_unsent(n, msg, len);
    if (frontend_p4_up()) return reply_error("reply_too_large", "the player's reply did not fit");
  }
  g_stats.unavailable++;
  return reply_p4_down();
}

// -- littlefs (the TLS identity lives there) -------------------------------------------

size_t fs_read_file(const char *path, uint8_t *buf, size_t cap);
size_t tls_store_read(uint8_t *buf, size_t cap) { return fs_read_file(kTlsIdentityPath, buf, cap); }

// Temp + fsync + rename, as the player (main.cpp fs_write_file): a reset mid-write leaves
// the previous file or the new one, never a torn one.
bool fs_write_file(const char *path, const uint8_t *buf, size_t len) {
  if (!g_fs_ok) return false;
  char tmp[64];
  snprintf(tmp, sizeof tmp, "%s.tmp", path);
  FILE *f = fopen(tmp, "wb");
  if (f == nullptr) return false;
  setvbuf(f, nullptr, _IONBF, 0);
  size_t w = fwrite(buf, 1, len, f);
  bool synced = fflush(f) == 0 && fsync(fileno(f)) == 0;
  if (fclose(f) != 0 || w != len || !synced) {
    remove(tmp);
    return false;
  }
  return rename(tmp, path) == 0;
}

// Read up to `cap` bytes of `path`: the count, 0 when it is missing (or littlefs is down).
size_t fs_read_file(const char *path, uint8_t *buf, size_t cap) {
  if (!g_fs_ok) return 0;
  FILE *f = fopen(path, "rb");
  if (f == nullptr) return 0;
  setvbuf(f, nullptr, _IONBF, 0);
  size_t n = fread(buf, 1, cap, f);
  fclose(f);
  return n;
}

bool tls_store_write(const uint8_t *buf, size_t len) { return fs_write_file(kTlsIdentityPath, buf, len); }

const DeviceCertStore kTlsStore = {tls_store_read, tls_store_write};

// The mesh's two files, as the player keeps them (main.cpp): the frame counter's high-water
// mark (docs/design/mesh.md §7.5: persisted before a counter in its block is used, so a
// reboot never reuses an AES-CCM nonce) and the membership (§7.2; present = in a mesh, so
// the mesh comes on at boot). Arrays: flash, not .data pointers.
const char kMeshCounterPath[] = "/lfs/mesh_ctr.bin";
const char kMeshStatePath[] = "/lfs/mesh.bin";

}  // namespace

extern "C" uint32_t lm_mesh_counter_load(uint64_t *mark) {
  *mark = 0;
  uint64_t v = 0;
  if (fs_read_file(kMeshCounterPath, reinterpret_cast<uint8_t *>(&v), sizeof v) != sizeof v) return 0;
  *mark = v;
  return 1;
}

extern "C" uint32_t lm_mesh_counter_store(uint64_t mark) {
  return fs_write_file(kMeshCounterPath, reinterpret_cast<const uint8_t *>(&mark), sizeof mark) ? 1 : 0;
}

extern "C" uint32_t lm_mesh_state_load(uint8_t *buf, uint32_t cap) {
  return (uint32_t)fs_read_file(kMeshStatePath, buf, cap);
}

// store(nullptr, 0) erases it (leave, eject): 1 once it is gone.
extern "C" uint32_t lm_mesh_state_store(const uint8_t *buf, uint32_t len) {
  if (buf == nullptr || len == 0) {
    if (!g_fs_ok) return 0;
    remove(kMeshStatePath);
    FILE *f = fopen(kMeshStatePath, "rb");
    if (f == nullptr) return 1;
    fclose(f);
    return 0;
  }
  return fs_write_file(kMeshStatePath, buf, len) ? 1 : 0;
}

// Where the P4's deck-A effect came from and when (mesh_blob.rs LocalLook): kept here, on the
// chip that runs the mesh, across a reboot.
static const char kMeshLookPath[] = "/lfs/mesh_look.bin";

extern "C" uint32_t lm_mesh_look_load(uint8_t *buf, uint32_t cap) {
  return (uint32_t)fs_read_file(kMeshLookPath, buf, cap);
}

extern "C" uint32_t lm_mesh_look_store(const uint8_t *buf, uint32_t len) {
  if (buf == nullptr || len == 0) {
    if (g_fs_ok) remove(kMeshLookPath);
    return 1;
  }
  return fs_write_file(kMeshLookPath, buf, len) ? 1 : 0;
}

namespace {

bool fs_mount() {
  // Never formats a storage that holds something (fs_mount.h, #2041).
  lm_fs::IdfOps ops = {kFsBase, kFsPartition};
  return lm_fs::mount_keep_data(ops) != lm_fs::State::kFailed;
}

// -- the Wi-Fi rejoin policy (wifi_ffi.rs <-> netstack_transport), as the player -----

NetstackWifiPolicy to_ns(const LmWifiPolicy &p) {
  return NetstackWifiPolicy{p.mode, p.scan_cap_s, p.interval_s, p.decay_after_h, p.sparse_interval_s};
}
uint32_t g_wifi_pol_gen = 0;
uint32_t g_wifi_unseen_saved = 0;
const char *const kModes[] = {"auto", "fixed", "manual", "offline"};

void wifi_policy_begin() {
  uint8_t rec[18];
  size_t n = g_prefs.getBytesLength("wifi_pol") == sizeof rec ? g_prefs.getBytes("wifi_pol", rec, sizeof rec) : 0;
  LmWifiPolicy p;
  lm_wifi_policy_seed(n ? rec : nullptr, n, &p);
  g_wifi_pol_gen = lm_wifi_policy_gen();
  NetstackWifiPolicy np = to_ns(p);
  netstack_set_wifi_policy(&np);
  g_wifi_unseen_saved = g_prefs.getUInt("wifi_unseen", 0);
  netstack_set_unseen_base(g_wifi_unseen_saved);
  Log().printf("[wifi] policy %s (cap %us, every %us, decay %uh -> %us)%s\n", kModes[p.mode <= 3 ? p.mode : 0],
               (unsigned)p.scan_cap_s, (unsigned)p.interval_s, (unsigned)p.decay_after_h,
               (unsigned)p.sparse_interval_s, g_wifi_unseen_saved ? " network unseen across reboots" : "");
}

// Every loop: apply + persist a policy change, forward a rejoin request, publish the live
// link state, and persist the unseen-network clock (hourly).
void poll_wifi_policy() {
  NetstackWifiPolicy np;
  if (netstack_take_policy_change(&np)) {
    LmWifiPolicy p = {np.mode, np.scan_cap_s, np.interval_s, np.decay_after_h, np.sparse_interval_s};
    lm_wifi_policy_adopt(&p);
  }
  uint32_t gen = lm_wifi_policy_gen();
  if (gen != g_wifi_pol_gen) {
    g_wifi_pol_gen = gen;
    LmWifiPolicy p;
    uint8_t rec[18];
    lm_wifi_policy_get(&p, rec);
    np = to_ns(p);
    netstack_set_wifi_policy(&np);
    g_prefs.putBytes("wifi_pol", rec, sizeof rec);
    Log().printf("[wifi] policy -> %s (saved)\n", kModes[p.mode <= 3 ? p.mode : 0]);
  }
  if (lm_wifi_take_rejoin()) netstack_wifi_rejoin();
  NetstackWifiStatus st;
  netstack_wifi_status(&st);
  LmWifiStatus ls;
  ls.state = st.state;
  ls.radio_on = st.radio_on;
  ls.decayed = st.decayed;
  ls.next_scan_s = st.next_scan_s;
  ls.scans = st.scans;
  ls.unseen_s = st.unseen_s;
  memcpy(ls.ssid, st.ssid, sizeof ls.ssid);
  lm_wifi_report(&ls);
  lm_wifi_set_ota_pending(ota_app_pending());
  uint32_t u = st.unseen_s;
  if ((u == 0 && g_wifi_unseen_saved != 0) || u >= g_wifi_unseen_saved + 3600u) {
    g_wifi_unseen_saved = u;
    g_prefs.putUInt("wifi_unseen", u);
  }
}

// -- identity -------------------------------------------------------------------------

void identity_begin() {
  // The BT MAC: the address the BLE advertisement uses and the app knows the device by.
  uint8_t macb[6] = {0};
  esp_read_mac(macb, ESP_MAC_BT);
  snprintf(g_mac, sizeof g_mac, "%02X:%02X:%02X:%02X:%02X:%02X", macb[0], macb[1], macb[2], macb[3],
           macb[4], macb[5]);
  // The player's default name (FNV-1a of the MAC), or the user's from NVS.
  uint32_t h = 2166136261u;
  for (int i = 0; i < 6; i++) h = (h ^ macb[i]) * 16777619u;
  snprintf(g_name, sizeof g_name, "Led Widget %06lX", (unsigned long)(h & 0xFFFFFF));
  String stored = g_prefs.getString("name", "");
  if (stored.length() > 0) {
    strncpy(g_name, stored.c_str(), sizeof g_name - 1);
    g_name[sizeof g_name - 1] = 0;
  }
  lm_relay_set_identity(g_mac, g_name, LM_VERSION, nullptr);
  frontend_link_set_identity(g_mac, g_name);
}

// A JSON string body (no quotes) of `s` into out: the device name is the user's.
size_t json_escape(const char *s, char *out, size_t cap) {
  size_t o = 0;
  for (; *s && o + 7 < cap; s++) {
    const unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') {
      out[o++] = '\\';
      out[o++] = (char)c;
    } else if (c < 0x20) {
      o += snprintf(out + o, cap - o, "\\u%04x", c);
    } else {
      out[o++] = (char)c;
    }
  }
  out[o] = 0;
  return o;
}

bool is_release_version(const char *v) {
  int parts = 0;
  bool digit = false;
  for (const char *c = v;; c++) {
    if (*c == '.' || *c == 0) {
      if (!digit) return false;
      parts++;
      digit = false;
      if (*c == 0) break;
    } else if (*c >= '0' && *c <= '9') {
      digit = true;
    } else {
      return false;
    }
  }
  return parts == 3 && strcmp(v, "0.0.0") != 0;
}

void log_status() {
  const TlsRegionStats &tls = tls_region_stats();
  const uint32_t f = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
  // win= the lowest free heap since the last line; ws= wss sessions upgraded now; slots= TLS
  // record slots in use now / built, slots_peak= the most ever in use at once (a high-water
  // since boot: 2 of 3 is the normal two-session churn peak, not slots held). rx16=: incoming
  // records too big for a slot that borrowed the heap / were refused, rx16_low= the lowest
  // free heap right after such a borrow (tls_region_policy.h). The P4's
  // console gets the line too (this chip's console isn't wired on the P4 boards).
  char line[320];
  snprintf(line, sizeof line,
           "[relay] heap=%u max=%u min=%u win=%u ws=%d rekeys=%u tls=%u/%u slots=%u/%u slots_peak=%u fb=%u rx16=%u/%u rx16_low=%u fwd=%u "
           "unavail=%u "
           "local=%u\n",
           (unsigned)f, (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
           (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL),
           (unsigned)(g_heap_window_min == UINT32_MAX ? f : g_heap_window_min), netstack_sessions_open(),
           (unsigned)netstack_rekey_count(), (unsigned)tls.small_peak, (unsigned)tls.small_size,
           (unsigned)tls.slots_used, (unsigned)tls.slots, (unsigned)tls.slots_peak, (unsigned)tls.fallbacks,
           (unsigned)tls.big_borrows, (unsigned)tls.big_refused, (unsigned)tls.big_low,
           (unsigned)g_stats.forwarded,
           (unsigned)g_stats.unavailable, (unsigned)g_stats.local);
  g_heap_window_min = UINT32_MAX;
  Log().print(line);
  frontend_link_log(line);
  char net[200];
  netstack_net_stats(net, sizeof net);
  Log().printf("[net] t=%lu %s\n", (unsigned long)millis(), net);
  char ln[160];
  frontend_link_stats(ln, sizeof ln);
  Log().printf("[link] %s\n", ln);
  auto stk_free = [](const char *name) -> unsigned {
    TaskHandle_t h = xTaskGetHandle(name);
    return h ? (unsigned)uxTaskGetStackHighWaterMark(h) : 0u;
  };
  Log().printf("[stack] free loopTask=%u logdrain=%u\n", stk_free("loopTask"), stk_free("logdrain"));
  // The mesh, for the P4's console (MESH INFO, every other line: the C6's own console isn't
  // wired on the P4 boards). Nothing while it is off.
  static uint32_t passes = 0;
  if (passes++ % 2 == 0) {
    char info[640];
    // Every line until the group's first empty one: a fixed count here cut the ip peer lines
    // once MESH INFO grew (consumers key on each line's tag, never its index).
    const uint32_t nmax = lm_mesh_report_max_lines();
    for (uint32_t i = 0; i < nmax && lm_mesh_report_line(0, i, info, sizeof info - 1); i++) {
      strcat(info, "\n");
      Log().print(info);
      frontend_link_log(info);
    }
    if (g_stats.mesh_app || g_stats.mesh_ctl || lm_mesh_on_now()) {
      snprintf(line, sizeof line,
               "[relay] mesh app=%u ctl=%u ctl_failed=%u kiosk_refused=%u staged=%u late=%u refused=%u unsent=%u "
               "loaded=%u load_refused=%u fx=%s%u/%u fetches=%u\n",
               (unsigned)g_stats.mesh_app, (unsigned)g_stats.mesh_ctl, (unsigned)g_stats.mesh_ctl_failed,
               (unsigned)g_stats.kiosk_refused, (unsigned)g_stats.staged, (unsigned)g_stats.stage_late,
               (unsigned)g_stats.stage_refused, (unsigned)g_stats.stage_unsent, (unsigned)g_stats.loaded,
               (unsigned)g_stats.load_refused, fx_current() ? "" : "stale:", (unsigned)g_fx_len, (unsigned)g_fx_gen,
               (unsigned)g_stats.fx_fetches);
      Log().print(line);
      frontend_link_log(line);
      if (g_stats.mesh_sends) {
        snprintf(line, sizeof line, "[relay] mesh gw sends=%u local_failed=%u uploads=%u upload_nomem=%u\n",
                 (unsigned)g_stats.mesh_sends, (unsigned)g_stats.mesh_local_failed, (unsigned)g_stats.mesh_uploads,
                 (unsigned)g_stats.mesh_upload_nomem);
        Log().print(line);
        frontend_link_log(line);
      }
      if (frontend_mesh_time_stats(line, sizeof line - 1) > 0) {
        strcat(line, "\n");
        Log().print(line);
        frontend_link_log(line);
      }
    }
  }
}

}  // namespace

// -- the transport's lm_* seam (netstack_transport.h) ----------------------------------

int lm_ws_dispatch(const uint8_t *in, size_t len, const uint8_t **reply) {
  *reply = tx;
  g_reply_droppable = false;
  const int n = handle(netstack_ws_session(), in, len);
  // A reply to a live move (C8, ctrldrop) is best-effort: the P4's ControlAck, its error,
  // player_unavailable, and the mesh_send result of a whole-mesh slider batch including its
  // MESH_SEND_BUSY refusal. Nobody waits on one (the app frees its in-flight slot after
  // 100 ms); blocking loopTask on a send window the drag keeps full starves the mesh and the
  // P4 link, and after 3 s with no ACK closes the phone's control socket. So is a mesh
  // member's device-log reply (L3: handle() sets the flag; the read times out and backs off).
  g_reply_droppable = g_reply_droppable || (n > 0 && lm_live_move(in, len));
  return n;
}

// The transport's greeting hook (netstack_transport.h): a hello that came in over Wi-Fi.
int lm_ws_greeting(const uint8_t *in, size_t len, const uint8_t *reply, int n, const uint8_t ip[4]) {
  return reply == tx && hello_wants_address(in, len) ? welcome_add_address(tx, n, sizeof tx, ip) : n;
}

// Everything else is the P4's or a must-deliver of ours: never dropped on a full window.
bool lm_ws_reply_droppable() { return g_reply_droppable; }
// A newcomer may take the session over (#444): the uploads and updates that make a session
// busy are the P4's, and it refuses a second client's window itself (link_transport.cpp).
lm_takeover::Busy lm_ws_session_busy() { return lm_takeover::Busy::kIdle; }
void lm_ws_session_handover() {}  // the P4 is told the session closed (netstack_session_closed)

// Improv Identify (#605): the shared netstack loop starts the picker's Blink here. The
// relay front end drives no LEDs (the P4 renders), so there is nothing to blink.
void player_identify_start() {}
// OSC on udp/9000: the uniforms (and any module's addresses) are the P4's.
void lm_netstack_osc_rx(const uint8_t *data, size_t len) { frontend_link_osc(data, len); }

// The BLE player transport (improv_ble_netstack.cpp): the same contract as lm_ws_dispatch.
static bool g_over_ble = false;  // lm_player_ble_reply is answering
bool lm_dispatch_over_ble() { return g_over_ble; }  // ota_app.h

int lm_player_ble_reply(const uint8_t *in, size_t len, const uint8_t **reply) {
  *reply = tx;
  g_over_ble = true;
  const int n = handle(kBleSession, in, len);
  g_over_ble = false;
  return n;
}

// Kiosk mode (docs/design/kiosk-mode.md) is the P4's player state; while it is on, Improv takes
// no Wi-Fi credentials, as on a player without a P4.
extern "C" bool lm_kiosk_enabled(void) { return frontend_p4_lock().network_locked(); }

// The P4's lock state in this chip's flash, for the next start (p4_lock.h).
constexpr const char *kLockKey = "p4_lock";
static void poll_p4_lock() {
  lm_p4lock::P4Lock &l = frontend_p4_lock();
  if (!l.poll(millis())) return;
  const bool ok = l.to_save() ? g_prefs.putUChar(kLockKey, 1) == 1 : g_prefs.remove(kLockKey) || !g_prefs.isKey(kLockKey);
  l.saved(ok, millis());
  if (!ok) Log().printf("[relay] the lock state could not be saved\n");
}

// GET /.well-known/splanc.json: the agent discovery manifest. The device and firmware
// fields are this board's (the P4 bundles this image, so its version and commit are the
// P4's); the protocol features are the P4's and come with its Welcome over /ws.
int lm_agent_manifest_body(const char *cert_sha256, const uint8_t **body) {
  char name[100];
  json_escape(g_name, name, sizeof name);
  char *out = reinterpret_cast<char *>(tx);
  const size_t cap = sizeof tx;
  int n = snprintf(out, cap,
                   "{\"schema\":\"splanc-agent/1\",\"device\":{\"id\":\"%s\",\"name\":\"%s\",\"board\":\"\"},"
                   "\"firmware\":{\"version\":\"%s\",\"commit\":\"%s\",\"dirty\":%s},"
                   "\"protocol\":{\"package\":\"ledmapper.v1\",\"ws_path\":\"/ws\",\"profile\":\"core\","
                   "\"features\":[],\"fxb_format\":0},\"tls\":{\"cert_sha256\":\"%s\"",
                   g_mac, name, LM_VERSION, LM_GIT_COMMIT, LM_GIT_DIRTY ? "true" : "false", cert_sha256);
  if (n > 0 && (size_t)n < cap && g_tls_state[0]) {
    n += snprintf(out + n, cap - n, ",\"state\":\"%s\",\"persisted\":%s", g_tls_state,
                  g_tls_persisted ? "true" : "false");
  }
  if (n > 0 && (size_t)n < cap) {
    static const char kUrl[] = LM_AGENT_BUNDLE_URL;
    static const char kSha[] = LM_AGENT_BUNDLE_SHA256;
    if (is_release_version(LM_VERSION) && !LM_GIT_DIRTY) {
      char url[200];
      if (kUrl[0]) {
        snprintf(url, sizeof url, "%s", kUrl);
      } else {
        snprintf(url, sizeof url,
                 "https://github.com/fughilli/splanc/releases/download/firmware-v%s/splanc-agent-%s.tgz",
                 LM_VERSION, LM_VERSION);
      }
      n += snprintf(out + n, cap - n,
                    "},\"bundle\":{\"url\":\"%s\",\"sha256\":\"%s\",\"mcp\":{\"command\":\"npx\",\"args\":"
                    "[\"-y\",\"@splanc/agent@%s\",\"--host\",\"{host}\"]}}}",
                    url, kSha, LM_VERSION);
    } else {
      n += snprintf(out + n, cap - n, "},\"bundle\":null}");
    }
  }
  *body = tx;
  return n > 0 && (size_t)n < cap ? n : -1;
}

// TLS identity readiness for get_tls_info, the manifest and the mDNS TXT.
void lm_publish_tls_info(const char *state, const char *cert_sha256, bool persisted) {
  strncpy(g_tls_state, state, sizeof g_tls_state - 1);
  strncpy(g_cert_sha, cert_sha256, sizeof g_cert_sha - 1);
  g_tls_persisted = persisted;
  lm_relay_set_identity(nullptr, nullptr, nullptr, g_tls_state);
}

int lm_mdns_reply(const uint8_t *query, size_t qlen, uint16_t src_port, const uint8_t *ip, uint8_t *out,
                  size_t cap, bool *unicast) {
  return query ? (int)lm_mdns_respond(query, qlen, src_port, ip, out, cap, unicast)
               : (int)lm_mdns_announce(ip, out, cap);
}

// The front end's mDNS name follows the P4's identity (lm_relay_set_identity); nothing on
// this side calls netstack_mdns_renamed, so there is never an old name to withdraw here.
int lm_mdns_goodbye_reply(const uint8_t *, uint8_t *, size_t) { return 0; }

// Credentials a provisioned network leased on (wifi_creds.h): the player's NVS keys, so a
// reboot rejoins on its own.
bool lm_store_wifi_credentials(const char *ssid, const char *pass) {
  return lm_wifi::store_pair(g_prefs, ssid, pass);
}

// Console lines "WIFI MODE …" / "WIFI REJOIN" / "WIFI STATUS" (the transport handles its
// own link diagnostics first and passes the rest here).
void netstack_console_hook(const char *line, size_t len) {
  if (len < 5) return;
  char reply[200];
  int32_t n = lm_wifi_console(reinterpret_cast<const uint8_t *>(line) + 5, len - 5,
                              reinterpret_cast<uint8_t *>(reply), sizeof reply);
  if (n < 0) {
    Serial.printf("[wifi] console: WIFI MODE <auto|fixed|manual|offline> [cap=S] [every=S] [decay=H] "
                  "[sparse=S] [force] | WIFI REJOIN | WIFI STATUS | WIFI SCAN | WIFI DHCP | WIFI GIVEUP | "
                  "WIFI SCANMISS <n>\n");
    return;
  }
  Serial.printf("%s\n", reply);
  // And the P4's console, where a forwarded WIFI line came from (its lines end in "\n").
  char t[sizeof reply + 2];
  snprintf(t, sizeof t, "%s\n", reply);
  frontend_link_log(t);
}

// LK_OP_DFU (docs/design/c6-sdio-dfu.md §2.1): the P4 is about to reflash this C6 over SDIO:
// restart into the flasher app.
void frontend_dfu_requested(void) {
  Log().printf("[dfu] the P4 asked for the flasher: restarting into it\n");
  delay(30);  // the line above, out over the link
  if (!c6dfu_boot_flasher()) Log().printf("[dfu] no flasher partition on this C6: staying\n");
}

void setup() {
  // The device log's keep ring first (devlog.h): what the last reset left, this boot's marker.
  lm_devlog::boot();
  Serial.begin(115200);
  // The console's TX is non-blocking (the log drain task writes it): a disconnected
  // console never stalls the loop.
  Serial.setTxTimeoutMs(100);
  log_drain_start();
  // The incident ring (incident.cpp): kept across a soft reset, cleared by a power-on.
  if (lm_incident_boot) lm_incident_boot();
  // Flash auto-suspend (D-459) before anything writes the flash: a littlefs erase (the mesh
  // state, the TLS identity) then never stalls the SDIO slave or the netstack (code keeps
  // running from flash). Only on the flash it was measured on; the stock lock otherwise.
  uint32_t jedec = 0;
  const int fsus = lm_flash_auto_suspend_enable(&jedec);
  // This front end runs the mesh layer and is its gateway: the P4's Welcome says "mesh" and
  // "mesh_gw" (LK_FE_MESH, LK_FE_MESH_GW), so the app routes whole-mesh control through it.
  // It obeys LK_OP_DFU, and its image checks the SDIO D2 strap at boot (c6dfu_boot_hook,
  // LK_FE_DFU), but only on our layout: a bodged board still on 1.18/1.19's huge_app has no
  // flasher to restart into, so it doesn't claim LK_FE_DFU and its P4 keeps updating it
  // through the ROM (link_transport.cpp c6_update_older).
  frontend_link_set_features(LK_FE_MESH | LK_FE_MESH_GW | LK_FE_WAY_OUT | (c6dfu_have_flasher() ? LK_FE_DFU : 0));
  // The SDIO slave first: the P4 probes for this front end as soon as it boots.
  frontend_link_begin();
  // The mesh's wss connection ends with its owner's session (mesh_app); the link's own
  // handler (LK_OP_RESET to the P4) runs first.
  g_session_closed_next = netstack_session_closed;
  netstack_session_closed = [](uint16_t session) {
    if (g_session_closed_next) g_session_closed_next(session);
    if (session == g_mesh_ws_owner) g_mesh_ws_closed = true;
    if (g_up.buf != nullptr && g_up.session == session) g_up_closed = session;
  };
  Log().printf("[boot] reset_reason=%d relay %s (%s%s)\n", (int)esp_reset_reason(), LM_VERSION,
               LM_GIT_COMMIT_SHORT, LM_GIT_DIRTY ? "-dirty" : "");
  // The last panic's first exception (panic_nest.c, #2109).
  if (lm_panic_note.magic == LM_PANIC_NOTE_NESTED || lm_panic_note.magic == LM_PANIC_NOTE_FIRST)
    Log().printf("[panic] last panic: mcause=%lx mepc=%08lx mtval=%08lx%s nested_mepc=%08lx\n",
                 (unsigned long)lm_panic_note.mcause, (unsigned long)lm_panic_note.mepc,
                 (unsigned long)lm_panic_note.mtval,
                 lm_panic_note.magic == LM_PANIC_NOTE_NESTED ? " (its handler faulted: reset)" : "",
                 (unsigned long)lm_panic_note.nested_mepc);
  lm_panic_note.magic = 0;
  // OTA (docs/design/ota.md): crash-loop guard + the health deadline of a fresh install.
  ota_app_boot();
  Log().printf("[flash] auto-suspend %s jedec=%06lx\n", fsus == LM_FLASH_SUSPEND_ON ? "on" : "off",
               (unsigned long)jedec);
  g_fs_ok = fs_mount();
  if (!g_fs_ok) {
    Log().printf("[relay] littlefs mount failed: left untouched, the TLS identity is RAM-only\n");
    if (lm_incident_storage_lost) lm_incident_storage_lost("storage-c6", lm_incident::kNotLoaded, 0);
  }
  g_prefs.begin("ledmapper");
  frontend_p4_lock().begin(g_prefs.getUChar(kLockKey, 0) != 0, millis());
  identity_begin();
  Log().printf("[relay] identity %s / \"%s\"\n", g_mac, g_name);
  lm_wifi::finish_pair(g_prefs);
  String ssid = g_prefs.getString("ssid", "");
  // BLE Improv before the netstack: the BT controller has to init before the netstack
  // takes over the MAC, so our radio config wins.
  improv_ble_begin(g_name, ssid.length() > 0 ? IMPROV_STATE_PROVISIONING : IMPROV_STATE_AUTHORIZED);
  // This device's TLS identity, loaded or generated now (before a lease exists).
  device_cert_begin(g_mac, g_fs_ok ? &kTlsStore : nullptr);
  netstack_restore_credentials(ssid.c_str(), g_prefs.getString("pass", "").c_str());
  wifi_policy_begin();
  netstack_setup();
  vTaskPrioritySet(nullptr, kLoopPrio);
  log_status();
}

void loop() {
  {  // the incident ring's loop clock (incident.h): the gap since the previous pass began
    static uint32_t s_pass_ms = 0;
    const uint32_t now = millis();
    if (s_pass_ms != 0 && lm_incident_loop_gap) lm_incident_loop_gap(now - s_pass_ms);
    s_pass_ms = now;
  }
  {
    const uint32_t f = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    if (f < g_heap_window_min) g_heap_window_min = f;
  }
  netstack_loop();  // RX drain + DHCP + BLE-Improv join + TLS/WS pump (dispatches here)
  frontend_link_poll();
  poll_mesh_sessions();
  poll_staged_reports();
  poll_fx_copy();
  poll_wifi_policy();
  poll_p4_lock();
  if (g_storage_reset_at != 0 && millis() - g_storage_reset_at > 1500) {  // the reply is out
    g_storage_reset_at = 0;
    const esp_err_t err = esp_littlefs_format(kFsPartition);
    Log().printf("[fs] storage reset by the user: format %s; restarting\n", err == ESP_OK ? "ok" : "FAILED");
    netstack_prepare_restart();  // planned_restart.h's step for this chip: no LED or DDP DMA here
    esp_restart();
  }
  {
    // OTA health: nothing renders here, so "alive" is the loop itself. Offline / manual
    // (outside a join window): the board isn't supposed to reach a network, so a fresh
    // update is judged without it (wifi-rejoin-policy.md "OTA").
    const bool wants_net = netstack_wifi_wants_network();
    ota_app_poll(true, device_cert_ready() || !wants_net, netstack_leased() || !wants_net);
  }
  static uint32_t last_report = 0;
  if (millis() - last_report > 5000) {
    last_report = millis();
    log_status();
  }
  delay(1);
}
