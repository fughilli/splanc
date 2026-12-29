// The C6 front end's link to the P4 over SDIO (frontend_link.cpp).
#pragma once

#include <stddef.h>
#include <stdint.h>

// Start the SDIO slave. Call early in setup(): the P4 probes for it at its boot.
bool frontend_link_begin();
// Service the link once per loop(): received frames, pushes to the wss session, HELLO.
void frontend_link_poll();
// Whether the P4 has been heard from in the last 350 ms.
bool frontend_p4_up();
// Forward one player message (ClientMessage bytes) from wss/GATT session `session` and
// wait up to `timeout_ms` for the P4's reply, written to `out`. Returns its length, 0 for
// no reply, or one of:
//   kFwdDown (-1): the P4 is down, or its reply doesn't fit;
//   kFwdUnsent (-2): the P4 is up, but nothing of the message reached its player: the send
//     queue had no room within the wait, a reset owed to the session couldn't go out, or a
//     send failed mid-message (the P4 is then told to drop the fragments it got before
//     anything else goes). Nothing is owed for it. The caller must not answer it as the P4
//     would (that would split the P4's state, an upload, in two): frontend_unsent_reply;
//   kFwdRefused (-3): the P4 answered the session with LK_OP_RESET in place of a reply (it
//     refused that message: another session's upload holds the player, an upload window
//     out of order, a message too big). The P4 keeps the session.
int frontend_forward(uint16_t session, const uint8_t *msg, size_t len, uint8_t *out, size_t cap, int timeout_ms);
enum : int { kFwdDown = -1, kFwdUnsent = -2, kFwdRefused = -3 };
// The answer to a message frontend_forward failed with kFwdUnsent or kFwdRefused: an error
// for that one request (error{busy}, error{refused}), encoded by `error` into `out`. Never a
// dropped session: the phone's control link must stay up through a slow P4 (ctrldrop C10).
// `live`: the message is a live move (lm_live_move, live_move.rs: a seq'd uncommitted
// set_uniforms / set_crossfade, alone or in a mesh_send without want_reply). An unsent live
// move gets no reply at all: nobody awaits it (the app frees its live slot after 100 ms and
// the next move supersedes it), and since #1126 the app ignores an unawaited error, so a busy
// would only be noise (and a toast on older apps). A refused one still gets error{refused}.
// Its length, or 0 (no reply) when there is none or it doesn't fit; never negative.
int frontend_unsent_reply(int fwd, bool live,
                          int (*error)(const char *code, const char *message, uint8_t *out, size_t cap), uint8_t *out,
                          size_t cap);
// The identity the front end advertises (BLE, mDNS): its MAC string and device name. The
// P4 takes it over (LK_OP_NAME), so its Welcome names the device the app found.
void frontend_link_set_identity(const char *mac, const char *name);
// Forward one OSC datagram (udp/9000) to the P4: its uniforms and modules live there.
// Network task; drops it when the link is down or full (OSC is latest-value-wins).
void frontend_link_osc(const uint8_t *data, size_t len);
// One line (newline-terminated) for the P4's console, which prints it as "[c6] ...".
void frontend_link_log(const char *line);
// The LK_FE_* features this front end serves (link_codec.h), sent in every HELLO: the P4's
// Welcome names them (LK_FE_MESH: "mesh"). Call before frontend_link_begin.
void frontend_link_set_features(uint8_t bits);
// The P4 asked for the C6 flasher app (LK_OP_DFU, docs/design/c6-sdio-dfu.md). Defined by
// the image (relay_main.cpp: erase otadata + restart; the host link sim records it). Called
// from frontend_link_poll; returns on the chip only when there is no flasher.
void frontend_dfu_requested(void);
// Relay one ClientMessage the mesh addressed to this fixture to the P4 (LK_MESH) and wait up
// to `timeout_ms` for its result: 0 = ok, else failed with *code (the P4's, or one of the
// kMesh* codes below when it never answered).
int frontend_forward_mesh(const uint8_t *msg, size_t len, uint32_t *code, int timeout_ms);
// The codes frontend_forward_mesh reports when the P4 gave none: down, not sent, no answer.
enum : uint32_t { kMeshP4Down = 0xfff0, kMeshP4Unsent = 0xfff1, kMeshP4Silent = 0xfff2 };
// The P4's latest player status from its HEARTBEAT (fps, brightness, firmware). False while
// the P4 is down or its image sends none.
bool frontend_p4_status(uint32_t *fps, uint32_t *brightness, uint32_t *firmware);
// Whether the P4 last said its kiosk mode is on (LK_ST_KIOSK; kept while the P4 is down).
bool frontend_p4_kiosk();
// A session (wss, or LK_SESSION_BLE) ended here: the P4 hears it (LK_OP_RESET, sent before
// anything else of that session's), and its kiosk unlock counts as gone at once.
void frontend_link_session_closed(uint16_t session);
// Whether the P4 says session `session` is kiosk-unlocked by its owner (LK_ST_UNLOCKED_*):
// the mesh arms answered here pass a kiosk on such a session only. False while the P4 is down.
bool frontend_p4_unlocked(uint16_t session);
// Mesh time on the P4's clock (link_mesh.h): main.cpp lm_mesh_tb's contract, in this chip's
// clock, mirrored onto the P4. -1 (busy) until the P4's state is in and the offset known.
int32_t frontend_mesh_tb(int32_t op, int64_t *epoch_ms, int64_t shift_ms);
// Effect sharing (mesh M6) on the P4: stage `frame` (LK_MQ_STAGE, id ours) and its result
// (*r: 1 staged, 0 late, -1 refused; *replaced_id: an earlier one it replaced, 0 none); 0 ok,
// -1 when the link gave no answer. Forget what is staged. The persisted deck-A frame into
// `out` (its length, 0 none, -1 no answer or too big). The P4's LK_OP_STAGED reports, in order.
// `age_ms`: how long ago the share reached this front end (a P4 with LK_ST_STAGE_AGE drops it
// for a user choice made since: *r 2).
int frontend_mesh_stage(uint32_t id, uint32_t apply_at_ms, uint32_t age_ms, const uint8_t *frame, size_t len,
                        int8_t *r, uint32_t *replaced_id);
void frontend_mesh_cancel();
int frontend_mesh_effect_file(uint8_t *out, size_t cap);
bool frontend_take_staged(uint32_t *id, uint8_t *r);
// How many times the P4 has come up (a new value: it restarted, and lost what it staged).
uint32_t frontend_p4_ups();
// The P4 has not been heard from for far longer than a boot takes: it failed to (re)start.
bool frontend_p4_failed();
// The P4's count of /lfs/fx.pb writes (its HEARTBEAT). False while down or unknown.
bool frontend_p4_fx_gen(uint32_t *gen);
// The P4's telemetry record (#1424) its last HEARTBEAT carried (LK_TM_MAX bytes room at
// `out`): its length (0: none yet), layout, when it came (esp_timer µs), and the link clock
// now (the P4's clock minus ours; `*rtt_us` -1: not measured).
uint32_t frontend_p4_telemetry(uint8_t *out, uint32_t *layout, int64_t *at_us, int64_t *off_us, int32_t *rtt_us);
// One "[link] mt ..." line: the clock offset and the time-base mirror.
int frontend_mesh_time_stats(char *buf, size_t cap);
// One "[link] ..." status fragment.
int frontend_link_stats(char *buf, size_t cap);
