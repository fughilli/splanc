// C ABI of the Rust player stack (ffi.rs — see its docs). Single-threaded:
// call everything from the Arduino loop() task only.
#ifndef FIRMWARE_PLAYER_APP_PLAYER_FFI_H_
#define FIRMWARE_PLAYER_APP_PLAYER_FFI_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Initialize (or reset) the player. default_led_count seeds the code-book
// until the counting handshake / start_mapping override it.
// The per-LED store (map positions, topology cache, mapped bits) is sized at
// boot for the CONFIGURED strip, not the LED cap: lm_led_store_bytes(n) bytes
// (4-aligned, allocated once for the process) bound with lm_led_store_bind
// BEFORE lm_player_init. Returns false on a short / misaligned block.
size_t lm_led_store_bytes(uint32_t leds);
bool lm_led_store_bind(uint8_t *mem, size_t bytes, uint32_t leds);
void lm_player_init(uint32_t default_led_count);
// After lm_player_init: this boot's buffers hold `capacity` LEDs (summed across
// channels) and the heap can buffer at most `max_leds` (reported as
// board.max_leds). A count change past `capacity` (within `max_leds`) is
// persisted and answered reboot_required; lm_take_reboot_request() then reads
// true — restart once the reply has gone out.
void lm_set_led_limits(uint32_t capacity, uint32_t max_leds);
// After lm_set_led_limits: the longest channel the transmit buffer sends in parallel with
// the other (0 = no limit). Two channels configured past it are answered reboot_required
// too, like a count past `capacity`.
void lm_set_led_parallel(uint32_t leds);
bool lm_take_reboot_request(void);

// Set the player's hardware identity (factory MAC + current display name),
// echoed in every welcome. Call once after lm_player_init.
void lm_player_set_identity(const uint8_t *mac, size_t mac_len,
                            const uint8_t *name, size_t name_len);

// Set the firmware build info (git commit + dirty flag + release version) echoed
// in every welcome. `commit` is the full git hash (UTF-8); `dirty` is true when
// the working tree had uncommitted changes at build time; `version` is the
// release version from the nearest firmware-v* tag (UTF-8). Call once after
// lm_player_init. The firmware owns the stamped build_info.h (LM_GIT_COMMIT /
// LM_GIT_DIRTY / LM_VERSION).
void lm_player_set_build_info(const uint8_t *commit, size_t commit_len, bool dirty,
                              const uint8_t *version, size_t version_len);
// Why the device last restarted (proto LastReset: 1 power-on, 2 software, 3 crash,
// 4 watchdog, 5 brownout, 6 external, 7 deep sleep), echoed in welcome.last_reset.
void lm_player_set_last_reset(uint32_t reason);
// A run-time feature appended to welcome.features and the agent manifest (the flash:
// "flash_<jedec>_suspend_on|off").
void lm_player_set_extra_feature(const uint8_t *f, size_t len);
// This start left saved settings off (safe_start.cpp): an encoded SafeStart, served in every
// welcome. `msg` stays where it is.
void lm_player_set_safe_start(const uint8_t *msg, size_t len);
// Render the agent discovery manifest (GET /.well-known/splanc.json, schema
// "splanc-agent/1") into out (cap bytes); returns its length, or -2 when it
// doesn't fit. cert_sha256: the TLS certificate's SHA-256, lowercase hex.
// bundle_url / bundle_sha256: the build's agent-bundle stamps (bundle_info.h;
// empty = derive the URL for a release build / no hash).
int32_t lm_agent_manifest(uint8_t *out, size_t cap, const uint8_t *cert_sha256,
                          size_t cert_len, const uint8_t *bundle_url, size_t url_len,
                          const uint8_t *bundle_sha256, size_t sha_len);
// Publish the per-device TLS identity: state "generating" | "ready", the cert's
// SHA-256 (lowercase hex, empty while generating) and whether it is persisted in
// flash. Read by get_tls_info, the manifest's tls block and the mDNS TXT "tls" key.
// littlefs usage (bytes) for get_storage: in use, the filesystem's size, and the space a
// saved effect must leave free (ffi.rs FS_USAGE).
void lm_set_fs_usage(uint32_t used, uint32_t total, uint32_t reserve);
// The storage didn't mount at boot and was left untouched (fs_mount.h): saves are refused with
// "storage_unavailable" (_reply encodes that error), and reset_storage is accepted (_take_reset
// is true once per accepted request; the caller formats and restarts).
void lm_set_storage_lost(bool lost);
bool lm_take_storage_reset(void);
int32_t lm_storage_unavailable_reply(uint8_t *out, size_t cap);
void lm_set_tls_info(const uint8_t *state, size_t state_len, const uint8_t *sha,
                     size_t sha_len, bool persisted);
// mDNS (_splanc._tcp, firmware/mdns): answer one UDP:5353 datagram from src_port.
// Writes the reply DNS message into out; returns its length (0 = nothing to answer,
// <0 = error). *unicast: reply to the querier's address+port, not 224.0.0.251:5353.
// ip = our IPv4 address (4 bytes).
int32_t lm_mdns_respond(const uint8_t *query, size_t qlen, uint16_t src_port,
                        const uint8_t *ip, uint8_t *out, size_t cap, bool *unicast);
// An unsolicited mDNS announcement of every record (send to 224.0.0.251:5353);
// returns its length or <0.
int32_t lm_mdns_announce(const uint8_t *ip, uint8_t *out, size_t cap);
// After a rename: a goodbye (TTL 0) for the name the last announcement carried (send to
// 224.0.0.251:5353, then announce); 0 when there is nothing to withdraw, <0 on error.
int32_t lm_mdns_goodbye(const uint8_t *ip, uint8_t *out, size_t cap);
// Room pose (set_fixture_pose): change generation (poll after each message) and
// whether the last change asked to be persisted (commit, unset = true).
uint32_t lm_fixture_pose_gen(void);
bool lm_fixture_pose_commit(void);
// The pose itself for the mesh topology: 0 unposed, 1 posed (t[3] m, q[4] x y z w, room bytes).
int32_t lm_fixture_pose_get(float *t, float *q, uint8_t *room, uint32_t room_cap, uint32_t *room_len);
// Shared effect-time epoch (set_time_base), device-clock ms: true + *epoch_ms when
// set. The render loop derives effect time = (now - epoch) / 1000.
bool lm_time_base(int64_t *epoch_ms);
// Set (or clear) the shared time base from the mesh's show epoch (mesh M4), moving the
// queued apply_at changes by `shift_ms` (mesh time slewed: they keep their frames).
// Under the player mutex.
void lm_time_base_put(int64_t epoch_ms, bool set, int64_t shift_ms);
// The effect clock on the shared time base, once per effect frame under the player
// mutex: when a time base is set, *time_s = (now - epoch) / 1000 and *dt_s = the
// change in that time since the last frame (not the local frame period), so
// integrating effects stay in step across players; returns true. Else leaves both.
bool lm_fx_clock(int64_t now_ms, uint32_t wall_dt_ms, float *time_s, float *dt_s);
// Video jitter buffer: show the newest queued set_texture frame whose present time
// (SetTexture.present_at_ms on the shared time base) has come. Once per effect
// frame, under the player mutex, before lm_fx_update. `now_ms` = millis().
void lm_tex_present(uint32_t now_ms);
// Device-clock step guard, every render frame under the player mutex: any millis() step
// back shifts the time base + queued video times by it. Returns the shift (0 = none).
int64_t lm_clock_observe(int64_t now_ms);
// Scheduled changes (apply_at_ms on set_uniforms / set_effect / set_crossfade /
// set_brightness): apply those due by `now_ms` (millis), in order. Every render frame
// at its start, under the player mutex. Bits: 1 = applied, 2 = brightness changed
// (re-run poll_brightness).
uint32_t lm_sched_apply(int64_t now_ms);
// The render task's sleep `sleep_ms` capped at the next scheduled change (a staged effect
// load or the apply queue) after `now_ms` (millis): an idle lamp wakes for it on time.
uint32_t lm_sched_wake_ms(int64_t now_ms, uint32_t sleep_ms);
// Mesh M6 (docs/design/mesh-m6.md): a shared effect's submit_effect frame, loaded by the
// render task (inside lm_sched_apply, bit 4) at the first frame at/after apply_at_ms. All
// under the player mutex. lm_fx_stage: 1 staged (*replaced: an earlier staged frame handed
// back), 0 its time has passed (dispatch it now), -1 refused. lm_fx_staged_take: the applied
// frame (1 loaded, 2 refused, 3 superseded by a newer direct load onto its deck: not loaded;
// 0 none yet). lm_fx_stage_cancel: the staged frame, forgotten.
int32_t lm_fx_stage(const uint8_t *frame, size_t len, uint32_t apply_at_ms, int64_t now_ms, int64_t since_us,
                    const uint8_t **replaced);
// The user's last choice per deck (#1939, ffi.rs): did one arrive after since_us (esp_timer)?
// lm_fx_loads_not_user brackets a dispatch that is the mesh's own (a share's, a catch-up's).
bool lm_fx_user_chose_since(uint32_t deck, int64_t since_us);
void lm_fx_loads_not_user(bool on);
uint32_t lm_fx_staged_take(const uint8_t **frame, size_t *len, uint32_t *deck);
const uint8_t *lm_fx_stage_cancel(void);
// lm_sched_apply bit 8: the staged frame is due; load it with lm_fx_staged_apply (bits back)
// on a deep stack (mesh_glue's tick stack: a load does not fit the render task's).
uint32_t lm_fx_staged_apply(void);
// The last start-values outcome (set_uniforms{effect_id}) as one "[fx] start values ..." line
// (NUL-terminated) into out, once; 0 when none. Loop task, under the player mutex.
size_t lm_fx_values_line(uint8_t *out, size_t cap);
// A direct upload held for its start ("fx_hold", D-680): submit_effect{hold} is copied by
// the transport (lm_fx_is_hold) and held (lm_fx_hold: reply into out; *kept = 1 keep the
// copy, *replaced = an earlier held copy to free); a set_effect naming it makes it due and
// the render task loads it as above, on the stack in front of the frame
// (lm_fx_direct_pending: that frame, or null for the mesh's). lm_fx_direct_take: the
// outcome (1 loaded, 2 refused, 0 none; *persist = 1 a deck-A activate: persist it), then
// free. lm_fx_direct_expire: a held copy nobody started within max_ms, or null.
// lm_player_handle for a frame replayed from flash (fs_replay): a persisted held load
// (stored as its submit_effect{hold}) loads instead of being refused as a hold.
int32_t lm_player_replay(const uint8_t *data, size_t len, int64_t now_ms, uint8_t *out, size_t out_cap);
uint32_t lm_fx_is_hold(const uint8_t *frame, size_t len);
int32_t lm_fx_hold(const uint8_t *frame, size_t len, int64_t now_ms, uint8_t *out, size_t out_cap, uint32_t *kept,
                   const uint8_t **replaced);
const uint8_t *lm_fx_direct_pending(void);
uint32_t lm_fx_direct_take(const uint8_t **frame, size_t *len, uint32_t *persist);
const uint8_t *lm_fx_direct_expire(int64_t now_ms, int64_t max_ms);
// The look a mesh catch-up carries besides the effect: len(2) || ClientMessage frames
// (deck A's uniforms, brightness, crossfade). Returns the length, -1 if `cap` is too small.
int32_t lm_fx_scene_frames(uint8_t *out, size_t cap);
// The last set_fx_state (a mesh catch-up's `shared state`): 0 none, 1 restored, 2 refused;
// cleared. *lag_ms: the time the next update() adds.
uint32_t lm_fx_state_restored(uint32_t *lag_ms);
// Lock-free video ingest (network task, under the texture-queue lock only): decode +
// queue a set_texture for lm_tex_present. Returns the TextureAck length in `out`
// (0 = none), -2 = not a set_texture, -3 = can't be queued (dispatch it normally).
int32_t lm_tex_ingest(const uint8_t *data, size_t len, int64_t now_ms, uint8_t *out,
                      size_t out_cap);
// Whether the set_uniforms just handled asked to be persisted (SetUniforms.commit,
// unset = true). A commit=false update is applied live but not saved.
bool lm_set_uniforms_commit(void);
// Live-control channel (docs/design/live-control.md). After lm_player_handle: whether
// the frame was a live-control update (set_uniforms / set_crossfade / blend_keypoints),
// and — for one carrying a non-zero seq — replace the reply with its tiny ControlAck
// (written to out; returns its length, 0 = keep the legacy reply).
bool lm_last_was_live_control(void);
int32_t lm_take_control_ack(uint8_t *out, size_t out_cap);
// FX decks (docs/design/uniform-keypoints.md): the deck the effect arm just
// handled targeted (0 = A, 1 = B). Only deck A's frames are persisted.
uint32_t lm_fx_last_deck(void);
bool lm_fx_a_is_black(void);
// The FX aux region (deck B / the video delta buffer), split in two halves of one frame each
// while neither uses it: an effect upload's stage, a frame read back from flash for its
// dispatch, or a frame lent to the littlefs writer until saved (ffi.rs aux_rule: one owner
// rule, in one place). lm_upload_touch each window (0 = it was stuck 3 s and someone took its
// half). lm_aux_lend: a frame in a half becomes the writer's (tag 1/2, 0 = not in a half);
// lm_aux_return(tag) gives it back (any task). lm_aux_lent: the lent halves (bit mask).
// `now_ms` = millis().
uint8_t *lm_upload_stage(size_t n, uint32_t now_ms);
uint32_t lm_upload_touch(uint32_t now_ms);
void lm_upload_unstage(void);
uint8_t *lm_aux_stage(size_t n, uint32_t now_ms);
void lm_aux_unstage(void);
uint32_t lm_aux_lend(const uint8_t *p, size_t len);
void lm_aux_return(uint32_t tag);
uint32_t lm_aux_lent(void);
bool lm_aux_both_free(void);  // a non-upload save may take a half and leave one
uint32_t lm_aux_owner(void);
uint32_t lm_aux_half(uint32_t i);
size_t lm_upload_stage_size(void);
// 1 once after a crossfade target was loaded onto deck A without the fade (region busy).
uint32_t lm_fx_take_cut_note(void);
// 1: handling this frame claims the aux region for deck B (never dispatch it from there).
uint32_t lm_fx_frame_deck_b(const uint8_t *frame, size_t len);
// Uniform keypoints. The fx layer owns the record format; the app hands it a
// littlefs store at boot. `name` is a short file name ("kp_<effect>.<n>"), not
// NUL-terminated. read: bytes read into buf (cap), -1 when missing. write: an
// atomic (power-loss-safe) whole-file write: 0, -2 when it would take the room kept for the
// lamp's own files, else failed. remove: delete (missing is fine).
typedef int32_t (*lm_kp_read_fn)(const uint8_t *name, size_t name_len, uint8_t *buf, size_t cap);
typedef int32_t (*lm_kp_write_fn)(const uint8_t *name, size_t name_len, const uint8_t *buf, size_t len);
typedef void (*lm_kp_remove_fn)(const uint8_t *name, size_t name_len);
void lm_kp_set_store(lm_kp_read_fn read, lm_kp_write_fn write, lm_kp_remove_fn remove);
// A bit per key: the effects this lamp holds (on a deck or stored). Player mutex held.
uint32_t lm_looks_in_use(const uint32_t *keys, size_t n);
int32_t lm_looks_error(const char *code, uint8_t *out, size_t cap);
// Whether the blend_keypoints just handled asked to persist its target (deck A),
// and that target encoded as a set_uniforms ClientMessage frame (length, or <0).
bool lm_kp_commit(void);
int32_t lm_kp_commit_frame(uint8_t *out, size_t cap);
// The keypoint file key ("kp_%08x.<n>") the keypoint arm in frame addresses, 0 if none
// (player mutex held; no flash), and the effect store's record header size: main.cpp reads
// those files before it takes the mutex (PR-41).
uint32_t lm_kp_key(const uint8_t *frame, size_t len);
uint32_t lm_fxs_header_cap(void);
// The mesh code for an error reply to a relayed store ("mesh_store"): 0xb030 store_full,
// 0xb031 store_no_space, 0xb032 no_store, else 1.
uint32_t lm_fxs_mesh_code(const uint8_t *reply, uint32_t len);
// The effect store (effect_store.rs, docs/design/effect-store.md): one record per
// stored effect, file "fxs.<n>" under the FS base. read / remove as the keypoint
// hooks; write stores a ++ b as one atomic (power-loss-safe) file and returns 0, -2 when
// it is refused for space (the room kept for a map upload), or -1 when it failed.
typedef int32_t (*lm_fxs_write_fn)(const uint8_t *name, size_t name_len, const uint8_t *a, size_t a_len,
                                   const uint8_t *b, size_t b_len);
void lm_fxs_set_store(lm_kp_read_fn read, lm_fxs_write_fn write, lm_kp_remove_fn remove);
// Whether the submit_effect just handled went to the store (not persisted as deck A's).
bool lm_fxs_last_was_store(void);
// -- LED groups (docs/design/led-groups.md) ------------------------------------
// After a submit_groups that answered result_ready: whether groups are stored (false:
// it was a clear). lm_groups_forget: the frame could not be persisted, so drop them.
bool lm_groups_stored(void);
// The last map upload was the stored map again (same map_id, led_count and positions): it
// kept the LED groups, topology and group modules, so their files stay (#1453).
bool lm_map_kept_fixture(void);
void lm_groups_forget(void);
uint32_t lm_groups_hash(void);
// Implemented by the app (main.cpp): `cap` bytes from byte `file_off` of the stored
// submit_groups frame into `out`; the bytes read, < 0 on an error.
int32_t lm_groups_read(uint32_t file_off, uint8_t *out, size_t cap);

// get_stored_map out of the stored files (map.pb / topo.pb / groups.pb), for a map with
// more LEDs than this start's capacity too. Called OUTSIDE the player lock, on the loop
// task. Returns the encoded reply, LM_STORED_RESIDENT (answer with lm_player_handle under
// the lock instead), or -2 if `out` is too small. It reads the files through these two
// hooks (main.cpp): which 0 = map.pb, 1 = topo.pb.
#define LM_STORED_RESIDENT (-10)
int32_t lm_stored_map_file(const uint8_t *frame, size_t len, uint8_t *out, size_t out_cap);
// Safe start (the stored map is not loaded): get_stored_map serves map.pb / topo.pb as they are,
// checked against each other. fs_begin_and_restore, before the loop.
void lm_stored_files_only(bool on);
int32_t lm_stored_size(uint32_t which);
int32_t lm_stored_read(uint32_t which, uint32_t off, uint8_t *out, size_t cap);
// Group modules (feature "fx_link", ffi.rs gm.rs). After a submit_module that answered
// result_ready: write req[*off .. *off + *len] as /lfs/gm/<*hash>.fxm and delete the module
// *evict (0 = none); false when there is nothing to write.
bool lm_gm_persist(uint32_t *hash, uint32_t *off, uint32_t *len, uint32_t *evict);
// Boot: a module found in /lfs/gm; returns one to delete (over the 12 kept), or 0.
uint32_t lm_gm_seed(uint32_t hash);
// The mesh code of the last submit_module (0 ok, 0xb020 stale, 0xb021 bad, 0xb022 too large).
uint32_t lm_gm_last_code(void);
// A submit_module frame checked alone (0, or the code it would be refused with).
uint32_t lm_gm_check(const uint8_t *frame, size_t len);
// The import hash of a submit_effect frame's effect (0 = none): read its module ahead.
uint32_t lm_gm_effect_import_hash(const uint8_t *frame, size_t len);
// A submit_effect that reads nothing from the flash: no store write, no power transition (#2405).
bool lm_submit_effect_plain(const uint8_t *frame, size_t len);
// The last link bake: us, max us, LEDs, lanes, live slots, region bytes, bake count.
void lm_gm_bake_stats(uint32_t out[7]);
// Implemented by the app (main.cpp): the stored module for `import_hash` into `out`; its
// length, 0 when none, < 0 on an error or when it does not fit `cap`. Under the player mutex.
int32_t lm_gm_fetch(uint32_t import_hash, uint8_t *out, size_t cap);
// load_stored_effect: the record ("fxs.<n>") the frame names, or -1. Then, under the
// player mutex, load the staged record `rec`; the reply goes to out (its length is
// returned). *persist_len > 0: rec[*persist_off ..] is the submit_effect frame to
// persist as the boot effect (it landed on deck A, activated).
int32_t lm_fxs_find(const uint8_t *frame, size_t len);
int32_t lm_fxs_load(const uint8_t *frame, size_t len, const uint8_t *rec, size_t rec_len, uint8_t *out,
                    size_t cap, size_t *persist_off, size_t *persist_len);
// Copy the player's CURRENT display name into out (cap bytes). Returns the
// length written, or -2 when it doesn't fit. The app polls this after each
// lm_player_handle so a set_device_name is persisted + reflected to BLE.
int32_t lm_device_name(uint8_t *out, size_t cap);

// Color correction: generation counter bumped on every set_color_correction,
// and the active per-channel profile. The app polls the generation after each
// lm_player_handle (like lm_device_name); on a change it reads the six params
// (gamma[0..3] then luminance[0..3], channel order R,G,B) into `out`, rebuilds
// the flash LUTs, and re-persists them. lm_color_correction_params returns 0 on
// success, -1 if out is null.
uint32_t lm_color_correction_gen(void);
int32_t lm_color_correction_params(float *out);
// 1 = commit the latest color-correction update to flash; 0 = apply from RAM
// only (live preview). Read alongside lm_color_correction_params on a change.
int32_t lm_color_correction_commit(void);

// Global output brightness: a generation counter bumped on every set_brightness,
// and the active scale as an 8-bit value (0..=255, 255 = unattenuated) suitable
// for FastLED nscale8. The app polls the generation after each lm_player_handle
// (like lm_color_correction_gen); on a change it re-reads the scale and applies
// it to every rendered LED just before the strip write.
uint32_t lm_brightness_gen(void);
uint8_t lm_brightness_u8(void);
// The brightness a user set outlives a restart (kept_brightness.rs, #2256): at boot, before
// the first frame, hand back the stored value (0: none; false: nothing usable, nothing
// changed); each loop pass, store what is due (0: nothing) and say so.
bool lm_brightness_restore(uint8_t stored);
uint8_t lm_brightness_due(int64_t now_ms);
void lm_brightness_stored(uint8_t v);

// Hardware output config (set_hardware_config: GPIO + wire color order per RMT
// channel). Seed each wired channel once at boot with lm_hw_seed (the GPIO the
// firmware initialized + a color-order name like "GRB"; an unknown name falls
// back to GRB) so the first welcome echoes the real hardware. Then the app polls
// lm_hw_config_gen after each lm_player_handle (like lm_color_correction_gen); on
// a change it re-reads each channel's color-order permutation (into a 3-byte
// buffer via lm_hw_color_order_perm — out[i] is the logical channel R=0/G=1/B=2
// that wire byte i carries) and GPIO (lm_hw_gpio, -1 if unseeded), applies them,
// and — when lm_hw_config_commit is 1 — persists the GPIO + color-order name
// (lm_hw_color_order_name) to NVS.
void lm_hw_seed(uint32_t channel, int32_t gpio, const uint8_t *order,
                size_t order_len);
// Seed a channel's LED count at boot from NVS (0 = not set), like lm_hw_seed.
// set_hardware_config.led_count bumps lm_hw_config_gen; on commit the app
// persists lm_led_count(ch) per channel.
void lm_led_count_seed(uint32_t channel, uint32_t led_count);
// Install this board's static capability descriptor (a serialized
// BoardCapabilities: the board textproto compiled to a binaryproto at build time
// and embedded in the image). Call once at boot; it's echoed in
// hardware_config_state so the app builds its GPIO picker / LED-type list from
// this board. A null/empty/undecodable blob is ignored (app falls back to a
// built-in catalog).
void lm_set_board_caps(const uint8_t *data, size_t len);
// GPIOs another output owns (the enabled Ethernet's pins, netout_busy_pins):
// set_hardware_config refuses them as LED data pins. Replaces the previous set.
void lm_set_reserved_gpios(const int32_t *pins, size_t n);
// GPIOs no LED strip may ever have on this chip (never_pins.h). `pins` is kept, not copied.
void lm_set_never_gpios(const int32_t *pins, size_t n);
uint32_t lm_hw_config_gen(void);
int32_t lm_hw_config_commit(void);
int32_t lm_hw_gpio(uint32_t channel);
int32_t lm_hw_color_order_perm(uint32_t channel, uint8_t *out);
int32_t lm_hw_color_order_name(uint32_t channel, uint8_t *out, size_t cap);

// Handle one received protocol frame (a binary WebSocket message).
// recv_ms/send_ms are the player clock (millis()) at receive / reply time,
// integer milliseconds. Returns: >0 = reply length written to out; 0 = no
// reply (fire-and-forget arm); -1 = bad arguments; -2 = out_cap too small.
int32_t lm_player_handle(const uint8_t *data, size_t len, int64_t recv_ms,
                         int64_t send_ms, uint8_t *out, size_t out_cap);

// The oneof arm (first-tag field number) of a protocol envelope, or -1. Lets
// the app classify a frame without decoding it: a request as submit_map (13) /
// submit_topology (16), a reply as result_ready (8) — used to persist only
// successful uploads to LittleFS.
int32_t lm_envelope_arm(const uint8_t *data, size_t len);

// One window of a sharded submit_map / submit_topology (proto UploadChunk),
// filled by lm_parse_upload_chunk. payload_off/payload_len locate the window's
// bytes within the frame passed to that call.
typedef struct {
  uint32_t upload_id;
  uint32_t seq;
  uint32_t payload_off;
  uint32_t payload_len;
  uint32_t kind;  // 0 = MAP (submit_map), 1 = TOPOLOGY (submit_topology)
  uint8_t last;
  uint32_t total;  // the whole frame's length (first window; 0 = an older app didn't send it)
} LmUploadChunk;

// Parse a ClientMessage{upload_chunk} frame into *out. Returns: 1 = parsed an
// upload_chunk; 0 = a well-formed frame that is NOT an upload_chunk (handle it
// as a normal message); -1 = bad args; -2 = malformed. The transport copies
// data[out->payload_off .. +payload_len] into its reassembly buffer, then on
// out->last feeds the reassembled frame to lm_player_handle.
int32_t lm_parse_upload_chunk(const uint8_t *data, size_t len,
                              LmUploadChunk *out);

// Encode a ServerMessage{chunk_ack{upload_id, seq}} into out (cap bytes),
// returning its length (-2 if it doesn't fit). Sent after each non-final
// window so the client paces one small TLS record per send.
int32_t lm_encode_chunk_ack(uint32_t upload_id, uint32_t seq, uint8_t *out,
                            size_t out_cap);

// Encode ServerMessage{error{effect_too_large}} into out (cap bytes), returning its
// length (-2 if it doesn't fit): the answer to an effect upload that outgrew the
// player's buffer mid-way, so the client never waits on a dropped window.
int32_t lm_encode_effect_too_large(uint8_t *out, size_t out_cap);
// An effect upload the player has no room to take in right now (upload_busy).
int32_t lm_encode_upload_busy(uint8_t *out, size_t out_cap);

// ServerMessage{error{too_large}}: the answer to a request whose reply doesn't fit the reply
// buffer (-2 from lm_player_handle and the other handlers).
int32_t lm_encode_reply_too_large(uint8_t *out, size_t out_cap);
// The buffer lm_player_handle needs to answer this get_effect_uniforms (without the uniforms'
// descriptions); 0 = nothing to describe. Under the player lock.
size_t lm_effect_uniforms_need(const uint8_t *data, size_t len);

// Refill callback for lm_decode_upload_stream: write up to `cap` bytes at `buf`
// from the caller's source (a LittleFS read of the reassembled upload) and
// return how many; 0 signals EOF. Not called again after returning 0 until a
// rewind.
typedef size_t (*LmRefill)(void *ctx, uint8_t *buf, size_t cap);

// Rewind callback for lm_decode_upload_stream: reset the source so the next
// refill returns the frame's first byte again. A topology is decoded in two
// passes (count, then exact-size fill) and rewinds once between them.
typedef void (*LmRewind)(void *ctx);

// Decode a reassembled upload frame streamed in block-by-block via `refill`, so
// a whole ~15 KB submit_map is never resident (the player keeps it on flash).
// `arm` selects the decoder (13 = submit_map, 16 = submit_topology);
// `total_len` is the frame's exact length. Populates the stored map/topology
// exactly like the in-RAM path; returns the encoded reply (result_ready/error)
// in out, its length, or -2 if the reply doesn't fit.
int32_t lm_decode_upload_stream(int32_t arm, LmRefill refill, LmRewind rewind,
                                void *ctx, size_t total_len, uint8_t *out,
                                size_t out_cap);

// Whether map.pb reads back whole (no player state: run without the player lock; close the
// stored files after).
bool lm_stored_map_whole(void);
// Back to the stored map (arm 13) or topology (16) after an upload the flash didn't take,
// streamed like an upload (the render runs between blocks, the effect is not restarted). As
// lm_decode_upload_stream.
int32_t lm_restore_stored(int32_t arm, LmRefill refill, LmRewind rewind, void *ctx,
                          size_t total_len, uint8_t *out, size_t out_cap);
// No stored map to go back to: no map, topology or groups, as after a restart without one.
void lm_map_forget(void);
// No stored topology to go back to: the map plays without one.
void lm_topology_forget(void);

// Render-side accessors (pure reads, polled by the LED frame loop). All
// integer so the loop touches no f64 (the C6 RISC-V FPU is single-precision
// only): absolute frame index at player-clock ms `t` is
// ((t - epoch_ms) * 1000) / bit_period_us.
// Auto-stop: ends the mapping pattern once start_mapping's stop_after_ms has
// elapsed (player-clock ms). Call under the player lock before lm_pattern_timing.
bool lm_pattern_expire(int64_t now_ms);
bool lm_pattern_timing(int64_t *epoch_ms, uint32_t *bit_period_us,
                       uint32_t *cycle_frames, uint32_t *led_count);
// `seq` is the ABSOLUTE frame since the epoch (not reduced modulo
// cycle_frames): the rolling stride masks by it.
bool lm_pattern_color(uint32_t led, uint32_t seq, uint8_t rgb[3]);
// Record the monotonic-clock time (t_mono_us, raw micros()) at which the frame
// loop pushed absolute mapping-pattern frame `seq` (before the cycle modulo)
// to the LEDs, buffered for the phone to drain via get_frame_timing.
void lm_pattern_frame_shown(uint32_t seq, uint32_t t_mono_us);
bool lm_counting_color(uint32_t led, uint8_t rgb[3]);
// Highest LED the latched counting pattern lights + 1 (0 when none). The frame
// loop transmits exactly this many LEDs for the calibration pattern (no overrun).
uint32_t lm_counting_len(void);
// Wire color order for the counting probe's pixels: writes the 3-byte source-
// index permutation (R=0,G=1,B=2) into `perm`. The probe's OWN order, applied at
// transmit independent of the committed per-channel color order (identity = raw).
void lm_counting_color_order(uint8_t perm[3]);
// Hardware output channel the counting probe paints (0 when none). Its block
// indices (lm_counting_color / lm_counting_len) are relative to that channel's
// strip start; the frame loop routes them to that output and blanks the others.
uint32_t lm_counting_channel(void);
int32_t lm_led_count(uint32_t channel);
uint32_t lm_map_len(void);
bool lm_map_led(uint32_t index, uint32_t *id, float xyz[3]);

// -- Effects VM (fx_vm) -------------------------------------------------------
// A user "effect" (.fxb shader bytecode) executed on-device. The upload/select/
// uniforms arms are handled inside lm_player_handle; these accessors drive the
// render loop and (de)serialize the manifest. Single-threaded like the rest —
// call under the player_mutex.
//
// Bounded execution (docs/design/effects-runtime.md): every update()/shade()
// runs under a per-invocation INSTRUCTION BUDGET (primary guard) plus an
// optional WALL-TIME deadline flag a hardware timer raises (secondary). A
// cancelled shade returns false so the render loop holds last/black for that
// LED instead of hanging.

// Two decks (A, B) run concurrently and lm_fx_shade blends them by the
// crossfade; the protocol arms address either deck. The functions below that
// load / clear / activate / set uniforms act on DECK A (the persisted deck).
//
// Load (parse + hold) a .fxb onto deck A, copying len bytes into a static
// buffer and resetting VM state. False if it doesn't fit or fails to parse.
// Loading does NOT activate — use lm_fx_set_active (the protocol arms do this).
bool lm_fx_load(const uint8_t *fxb, size_t len);
// Clear deck A's effect (back to idle).
void lm_fx_clear(void);
// True when ANY deck is loaded AND active (the render loop gate).
bool lm_fx_active(void);
// True when deck A has an effect loaded at all (active or parked).
bool lm_fx_loaded(void);

// Memory-mode tracking (docs/design/memory-regions.md), LOG-ONLY: the loop hands the
// network-side facts to lm_mode_observe, which tracks the device through the sysmode model
// and reports each transition the model refuses (to log; nothing is gated yet). Counters
// live in the LM_MODE static (read over JTAG). lm_mode_boot starts tracking after the
// stored map/effect replay; lm_mode_event applies one explicit model event.
typedef struct {
  bool creds;
  bool leased;
  bool ble_connected;
  bool wss;
  bool upload;
} LmNetObserved;
typedef struct {
  uint32_t state;  // sysmode state_code before the transition
  uint32_t event;  // index in sysmode Event::ALL (0xff: a change no event models)
  uint32_t why;    // sysmode refuse code (0xff: unmodeled)
} LmModeRefusal;
// ledmapper_sysmode::observe::Stats (same field order).
typedef struct {
  uint32_t polls;
  uint32_t accepted;
  uint32_t refused;
  uint32_t refused_by_kind[4];
  uint32_t unmodeled;
  uint32_t state;
  uint32_t last_refusal;
} LmModeStats;
extern LmModeStats LM_MODE;
void lm_mode_boot(void);
uint32_t lm_mode_observe(const LmNetObserved *net, int64_t now_ms, LmModeRefusal *out,
                         size_t cap);
int32_t lm_mode_event(uint32_t event);
// Activate (true) / park (false) deck A's effect.
void lm_fx_set_active(bool active);
// Per-invocation instruction cap for update()/shade() (0 = default).
void lm_fx_set_budget(uint32_t instructions);
// Raise/lower the wall-time deadline flag (the hardware-timer callback raises
// it at the frame deadline; the render loop clears it each frame). TODO(hw):
// arm an esp_timer/systimer one-shot per frame to call this at the deadline.
void lm_fx_set_deadline(bool hit);
// Last update() bounded-exec outcome: 0=Ok, 1=budget exceeded, 2=wall-time
// timeout. For the rate-limited [fx] diagnostic log.
uint32_t lm_fx_last_update_outcome(void);
// Apply a uniform value (n = its width, 1..4) to deck A's VM.
void lm_fx_set_uniform(uint32_t slot, const float *vals, size_t n);
// Ingest one OSC datagram (from the UDP task) and drive the active effect's
// uniforms from it. Returns the number of uniform writes applied (0 when no
// effect is active, the datagram isn't OSC, or nothing matched). Non-blocking,
// no allocation. Call under the same lock as lm_fx_set_uniform.
uint32_t lm_osc_ingest(const uint8_t *data, size_t len);
// Netstack OSC: stash a datagram (latest value per address; network task) and apply
// what's waiting at a frame boundary (render task, under player_mutex). The caller
// serializes the two with a short critical section.
// The mailbox is bound lazily to a heap block of lm_osc_mailbox_bytes() (4-aligned,
// never freed; once only) — before that, lm_osc_post keeps nothing.
size_t lm_osc_mailbox_bytes(void);
bool lm_osc_mailbox_bind(uint8_t *mem);
bool lm_osc_mailbox_bound(void);
uint32_t lm_osc_post(const uint8_t *data, size_t len);
uint32_t lm_osc_drain(void);
// rx, posted, coalesced, dropped, drains, fill_max, capacity (since boot); false before bind.
bool lm_osc_stats(uint32_t out[7]);
// Live-control mailbox (docs/design/live-control.md): lm_live_post stashes a seq'd,
// uncommitted set_uniforms for the next frame and arms its ControlAck (returns the seq;
// 0 = not a live move, dispatch normally); lm_live_drain applies the waiting moves at a
// frame boundary, under the player lock. Serialize the two with a critical section.
uint32_t lm_live_post(const uint8_t *data, size_t len);
uint32_t lm_live_drain(void);
// Select OSC addressing: true (default) resolves uniform names via the active
// effect's manifest (unknown names fall back to slot index); false treats every
// address as a raw slot number.
void lm_osc_set_by_name(bool by_name);
// Run update() once for this frame on every active deck, advancing keypoint
// morphs first (clears the deadline flag first, latches the crossfade). False
// when no deck is loaded. A cancelled update still counts (partial state is
// harmless).
bool lm_fx_update(float time_s, float dt_s, uint32_t frame, uint32_t led_count);
// Shade one LED at position (x,y,z) into rgb[3]: each active deck, blended by
// the crossfade (at an endpoint only that deck shades). False when no deck
// produced a colour (nothing loaded, or a bounded-execution guard cancelled it).
bool lm_fx_shade(uint32_t idx, float x, float y, float z, uint8_t rgb[3]);
#if CONFIG_IDF_TARGET_ESP32P4
// The P4's batched shade (docs/design/p4-pie-simd.md): LEDs idx0..idx0+n (n <= 16)
// at xyz[3*j..], colours to rgb[3*j..]; returns the mask of LEDs that produced a
// colour (bit j, same meaning as lm_fx_shade's return). Bit-exact with lm_fx_shade.
// Bits 16-20 = LEDs at the end not shaded: it ends after the first one the step limit stopped.
// Bit 31 = there was one, on some deck (the other deck may still have given it a colour).
uint32_t lm_fx_shade_batch(uint32_t idx0, uint32_t n, const float *xyz, uint8_t *rgb);
// Lane executor switch: on = 1/0, < 0 report only; status line to out.
size_t lm_fx_lanes(int32_t on, char *out, size_t cap);
// EXPERIMENTAL PPA crossfade (SetCrossfade.ppa_blend; NOT bit-exact): this frame's
// foreground (deck B) alpha 0..255, or -1 when the frame isn't a PPA crossfade.
int32_t lm_fx_xfade_ppa_alpha(void);
// Shade a batch on deck A into rgb_a and deck B into rgb_b, unblended. Returns bit j
// = deck A produced LED j, bit 16 + j = deck B did.
uint32_t lm_fx_shade_batch_decks(uint32_t idx0, uint32_t n, const float *xyz, uint8_t *rgb_a, uint8_t *rgb_b);
// The CPU crossfade of one LED (the PPA path's fallback).
void lm_fx_xfade_cpu(const uint8_t *a, const uint8_t *b, uint8_t *out);
// TEST IMAGES ONLY (LM_FXDG): a synthetic n-LED map; deck B + crossfade setup.
uint32_t lm_fxdg_map(uint32_t n);
bool lm_fxdg_deck_b(const uint8_t *fxb, size_t len, float pos, bool ppa);
// Dual-core frames (docs/design/p4-dual-core.md). After lm_fx_update, on the
// render task: 1 = this frame's shade may be split across both HP cores, then
// each core shades its LEDs with lm_fx_smp_batch(core, ...) (lm_fx_shade_batch's
// contract, per core) until the render task has joined the worker; 0 = shade on
// this core alone as before (an effect whose shade() writes shared state, perf
// FULL, lanes or smp off).
uint32_t lm_fx_smp_begin(void);
uint32_t lm_fx_smp_batch(uint32_t core, uint32_t idx0, uint32_t n, const float *xyz, uint8_t *rgb);
// Memory for the scalar fallback's VM copies (PSRAM), bound once before the render task
// starts; unbound, lm_fx_smp_begin always says 0.
size_t lm_fx_smp_bytes(void);
bool lm_fx_smp_bind(uint8_t *mem, size_t len);
// Second-core switch: on = 1/0, < 0 report only; status line to out.
size_t lm_fx_smp(int32_t on, char *out, size_t cap);
#endif
// Copy deck A's uniform manifest into out (cap bytes). Returns the
// length written, -1 when no effect is loaded, -2 when it doesn't fit cap.
int32_t lm_fx_manifest(uint8_t *out, size_t cap);
// FUG-125 on-device JIT: enable/disable (takes effect on the next lm_fx_load;
// reload to rebuild or tear down the segments) and read how many segments the
// current effect installed (0 = pure interpretation). For the HITL A/B.
void lm_fx_set_jit_enabled(bool enabled);
uint32_t lm_fx_jit_count(void);
void lm_fx_jit_diag(uint32_t *plans, uint32_t *words, uint32_t *alloc_ok);

// -- Perf monitoring (docs/design/perf-monitoring.md) -------------------------
// The set_perf / get_perf_report protocol arms are handled inside
// lm_player_handle (store mode+interval, roll up + drain the perf ring). These
// accessors let the render loop feed the ring and let loop() pace the
// unsolicited push. Single-threaded like the rest — call under player_mutex.
//
// Tier 0 (BASIC): the render loop times update()/shade()/show() with
// esp_cpu_get_cycle_count() deltas and pushes them via lm_perf_push; heap +
// overrun/drop counters ride along. Tier 1 (FULL): lm_fx_update/lm_fx_shade
// additionally count VM opcodes + stack high-water (gated on FULL, near-zero
// overhead in BASIC), read back via lm_perf_instr_* / lm_perf_stack_max.

// Current perf tier: 0 OFF, 1 BASIC, 2 FULL. The render loop samples only when
// != OFF; loop() pushes an unsolicited report only when != OFF.
uint32_t lm_perf_mode(void);
// Unsolicited-push interval in ms (0 = poll-only); loop() coalesces at this
// cadence, like the playback-save quiet timer.
uint32_t lm_perf_interval_ms(void);
// The just-rendered frame's latched Tier-1 counts (0 unless FULL): opcodes
// retired in update() / across the shade sweep, and the stack high-water.
uint32_t lm_perf_instr_update(void);
uint32_t lm_perf_instr_shade(void);
uint32_t lm_perf_stack_max(void);
// Refresh the heap figures carried in the next PerfReport (call before push).
void lm_perf_set_heap(uint32_t free, uint32_t min_free, uint32_t largest_free);
// Push one rendered effect frame's Tier-0 cycle spans (+ latched Tier-1 counts)
// into the perf ring. `overran` marks a frame whose frame+show cycles exceeded
// the ~33 ms budget (counted since the last report drain).
void lm_perf_push(uint32_t seq, uint32_t update_cycles, uint32_t shade_cycles,
                  uint32_t frame_cycles, uint32_t show_cycles,
                  uint32_t led_count, bool overran);
// Record that the render task skipped a scheduled frame (fell behind).
void lm_perf_note_dropped(void);
// Build an unsolicited PerfReport frame (rolls up + drains the ring, same as
// the get_perf_report reply) into out. Returns the encoded length, 0 when perf
// is OFF (nothing to send), -1 bad args, -2 out_cap too small. loop() ships it
// at lm_perf_interval_ms() cadence over the active socket.
int32_t lm_perf_build_report(uint8_t *out, size_t out_cap);

// -- Framerate autoscaler (FUG-82; docs/design/perf-monitoring.md) ------------
// Effects run at a CONSISTENT rate picked from a 5-fps ladder (25..80) and
// adapted to each frame's measured cost with >=5% headroom. An effect that can't
// hold even the floor (or an app-pinned rate, set_fps) is NEVER parked: it runs
// as fast as it can ("lagging"), and the app gets an advisory. Call under
// player_mutex.

// Account for one effect frame whose cost (max of update+shade over every
// rendering deck and the strip transmit) was cost_us; returns the ms to sleep
// before the next frame (period - work, >= the minimum yield; after a frame that
// overran its period, >= max(4 ms, 25% of its cost) so the render task takes at
// most 80% of the CPU and the network loop, sensors and TLS stay serviced).
// `wire_leds` LEDs of that frame clocked out one after another (the longest
// channel; the two go out in parallel): their WS2812 wire time (28.8 us per LED
// + the latch) caps the ladder at what the wire can carry. The `leds` it shaded
// set the floor (25 fps up to 512 LEDs, proportionally lower past it, so a long
// strip gets a steady slower rung for a heavy effect). `cpu_us` is the frame's
// render COMPUTE (update + shade + blend; 0 = unknown): every frame then sleeps
// >= lm_fps_net_share_ms(cpu_us), and a rung that can't hold the compute plus that
// share is a miss — the network's guaranteed share (the loop runs below render).
uint32_t lm_fps_on_frame(uint32_t cost_us, uint32_t cpu_us, uint32_t wire_leds, uint32_t leds);
// The sleep (ms) a frame owes the lower-priority tasks after cpu_us of render
// compute: >= 25% of it (render <= 80% of the wall clock) and >= 1 ms; while a
// reserve is held (lm_fps_set_reserve), >= all of it (render <= 50%).
uint32_t lm_fps_net_share_ms(uint32_t cpu_us);
// Hold (on) or release the reserved slice for background work (D-460): render's
// duty drops to 50% and the next frame moves at once to the fastest rung that holds
// its compute at that duty (only grid rungs while grid_us != 0); released, the rung
// held before comes back. Render task, under the player_mutex, before lm_fps_on_frame.
void lm_fps_set_reserve(bool on, uint32_t grid_us);
// True while a reserve is in effect.
bool lm_fps_reserved(void);
// The crossfade hold (D-692): file the frame's render compute (cpu_us) under the decks
// that shaded it and hold the rung both decks' measured compute fits while they shade
// (or a queued glide starts within lookahead_ms). Returns the hold's compute (0: none).
// Render task, under the player_mutex, before lm_fps_on_frame.
uint32_t lm_fx_xf_frame(uint32_t cpu_us, uint32_t lookahead_ms);
// True while the crossfade hold is in effect.
bool lm_fps_held(void);
// The rate the effect runs at now (the rung, or what it achieves while lagging).
uint32_t lm_fps_current_fps(void);
uint32_t lm_fx_render_gen(void);
// The autoscaler's view for the render telemetry (telemetry.h): rung, measured rate (0 none
// yet), lagging 0/1, resets since boot (effect reloads). Under the player_mutex; NULLs skipped.
void lm_fps_telemetry(uint32_t *rung, uint32_t *achieved, uint32_t *lagging, uint32_t *resets);
// Per-frame overrun budget in CPU cycles for the current rung (cpu_hz / fps).
uint32_t lm_fps_budget_cycles(void);
// Whether the lag state changed since last reported (read + update); *lagging
// (may be NULL) gets the new state. loop() then pushes one fps_state advisory.
bool lm_fps_take_lag_notify(bool *lagging);
// Encode the live FpsState into out. Returns the length, -1 bad args, -2
// out_cap too small.
int32_t lm_fps_build_state(uint8_t *out, size_t out_cap);
// The error a map / topology upload gets when its flash commit didn't land (full:
// storage_full, else map_not_saved; superseded: map_superseded): its length, < 0 on error.
int32_t lm_encode_map_not_saved(bool full, bool superseded, uint8_t *out, size_t cap);
// -- Wi-Fi rejoin policy (wifi_ffi.rs, docs/design/wifi-rejoin-policy.md) ------
// The config + protocol side (set_wifi_policy / get_wifi_policy / console "WIFI ...");
// main.cpp applies it to the transport and persists it. Loop task only.
typedef struct {
  uint8_t mode;  // 0 auto, 1 fixed, 2 manual, 3 offline
  uint32_t scan_cap_s;
  uint32_t interval_s;
  uint32_t decay_after_h;
  uint32_t sparse_interval_s;
} LmWifiPolicy;
typedef struct {
  uint8_t state;  // WifiLinkState
  bool radio_on;
  bool decayed;
  uint32_t next_scan_s;
  uint32_t scans;
  uint32_t unseen_s;
  uint8_t ssid[33];
} LmWifiStatus;
// Boot: the persisted record (null/invalid = defaults); the applied policy into *out.
void lm_wifi_policy_seed(const uint8_t *rec, size_t len, LmWifiPolicy *out);
// Bumped by every applied change (re-apply + persist when it moves).
uint32_t lm_wifi_policy_gen(void);
// The live policy, and its 18-byte NVS record into rec (may be NULL). Returns 18.
size_t lm_wifi_policy_get(LmWifiPolicy *out, uint8_t *rec);
// The transport changed the mode itself (a provision while offline): adopt it.
void lm_wifi_policy_adopt(const LmWifiPolicy *p);
// Read + clear a rejoin request (rejoin_now / console WIFI REJOIN).
bool lm_wifi_take_rejoin(void);
// The transport's live link state.
void lm_wifi_report(const LmWifiStatus *s);
// A fresh firmware update awaits confirmation (manual/offline are refused until then).
void lm_wifi_set_ota_pending(bool pending);
// A console line after "WIFI " (MODE / REJOIN / STATUS): a one-line reply into out
// (NUL-terminated); returns its length, or -1 when the line isn't one of these.
int32_t lm_wifi_console(const uint8_t *line, size_t len, uint8_t *out, size_t cap);
// -- Sensor core (sensor_ffi.rs, docs/design/sensor-core.md) -------------------
// I2C callbacks the Rust driver calls: 0 = done, 1 = address NACK, 2 = other error.
typedef struct {
  void *ctx;
  int (*write_read)(void *ctx, uint8_t addr, const uint8_t *wr, size_t wn, uint8_t *rd,
                    size_t rn);
  int (*write)(void *ctx, uint8_t addr, const uint8_t *wr, size_t wn);
  uint32_t (*cycles)(void);  // free-running CPU cycle counter (optional)
} LmI2cOps;
// Probe 0x68/0x69 through `ops` (must stay valid). Returns 1 absent, 2 unknown
// device, 3 starting (start the sensor task), 5 fault. `cal` = NVS record or NULL.
uint8_t lm_sensor_begin(const LmI2cOps *ops, int32_t sda, int32_t scl, int32_t int_gpio,
                        uint64_t now_us, const uint8_t *cal, size_t cal_len);
// Report the sensor core as disabled (config off / pin conflict).
void lm_sensor_set_disabled(int32_t sda, int32_t scl, int32_t int_gpio);
// Sensor task step: returns ms to sleep.
uint32_t lm_sensor_poll(uint64_t now_us);
// A changed calibration record to persist (length), 0 if none, -1 cap too small.
int32_t lm_sensor_take_cal_record(uint8_t *out, size_t cap);
// Status for the periodic log: u[6], f[5] (see sensor_ffi.rs).
void lm_sensor_status(uint32_t *u, float *f);
// Publish a named value into the uniform pool (uniform_pool.rs lm_pool_publish): effects
// that declare a uniform of that name get it every frame. Loop task, under the player mutex.
bool lm_pool_publish(const uint8_t *name, size_t name_len, const float *vals, size_t n);
// -- IMU extrinsic + capture profile (sensor-core.md §7) -------------------------
// A NEW map was stored by a live upload: drop the capture profile, mark the IMU
// extrinsic's yaw unresolved.
void lm_map_replaced(void);
void lm_capture_profile_seed(const uint8_t *p, size_t len);
uint32_t lm_capture_profile_gen(void);
size_t lm_capture_profile_get(uint8_t *out, size_t cap);
// How this lamp publishes its topics on the mesh (set_topic{publish}: rate, scope, prefix;
// uniform_pool.rs): the record to store when the generation moves, and back at boot.
uint32_t lm_topic_pub_gen(void);
size_t lm_topic_pub_record(uint8_t *out, size_t cap);
bool lm_topic_pub_restore(const uint8_t *p, size_t n);
// Install bus callbacks without probing (the driver VM's lazy bus).
void lm_sensor_set_ops(const LmI2cOps *ops);

// -- Driver VM host (driver_ffi.rs, FUG-107) -------------------------------------
typedef struct {
  void *(*alloc)(size_t size);
  void (*free)(void *p);
  bool (*bus_ensure)(void);
  size_t (*scan)(uint8_t *out, size_t cap);
  uint32_t (*cycles)(void);
  // GPIO driver intrinsics (gpio_read -> 0/1 or -1; gpio_mode 0 input, 1 pull-up,
  // 2 pull-down -> applied).
  int32_t (*gpio_read)(uint8_t pin);
  bool (*gpio_mode)(uint8_t pin, uint8_t mode);
  // The driver lock (take = true / give = false), held by the driver task across
  // lm_drv_poll and by submit/remove/state around the driver slot.
  void (*lock)(bool take);
  // A driver was loaded (driver lock held): start the driver task if needed. false: no
  // memory for it, the driver is given back and refused.
  bool (*started)(void);
  // The driver UART (uart_* intrinsics; fx_compiler UART_DEV's registers): write
  // -> the register write's result; read -> a byte / count, or -1. NULL: no UART.
  bool (*uart_write)(uint8_t reg, uint8_t val);
  int32_t (*uart_read)(uint8_t reg);
  // i2c_present(addr): an address-only probe on the sensor bus (true = ACK). NULL: none.
  bool (*probe)(uint8_t addr);
} LmDrvHost;
void lm_drv_set_host(const LmDrvHost *host);
// lm_drv_poll's answer when no driver is loaded (the driver task then exits).
#define LM_DRV_NONE 0xFFFFFFFFu
// Run the loaded driver's poll() if due and stage its exports (driver task, driver
// lock held; never the player mutex). Returns us until the next poll is due.
uint32_t lm_drv_poll(uint64_t now_us);
// Publish the staged exports into the uniform pool (player mutex held; never blocks).
void lm_drv_publish(void);
// Feed the driver's queued feed_imu samples to the fusion (loop task, player mutex held).
void lm_drv_ingest(void);
// Bench (LM_SENSOR_SIM): the driver polls' cycle breakdown since the last call,
// {lm_drv_poll, run_poll, bus calls incl. the wire, staging, polls}; resets it.
void lm_drv_prof_take(uint32_t out[5]);

// -- FX debugger (fxdbg.rs, docs/design/fx-debugger.md) --------------------------
// Boot: the output stage snapshots read back (the `leds` frame buffer of `cap`
// RGB triples, &g_lut, &g_brightness).
void lm_fxdbg_bind_output(const uint8_t *leds, uint32_t cap, const uint8_t *const *lut,
                          const uint8_t *brightness);
// Render task, before the effect branch: true = paused, render nothing.
bool lm_fxdbg_hold(uint32_t now_ms);
// Effect branch, after the frame clock: a pending step overrides time/dt; true =
// this frame is a debugger step (skip the autoscaler).
bool lm_fxdbg_step(float *time_s, float *dt_s);
bool lm_fxdbg_paused(void);
// Whether the open session is doing something a takeover must not cut (#444): mapping,
// an FX-debugger pause, or a video stream in the last 2 s. Under the player mutex.
bool lm_session_busy(int64_t now_ms);
// The session was handed to another client: end its mapping / test pattern and debugger
// pause, so the effect plays again. True if there was one. Under the player mutex.
bool lm_session_handover(void);
// Loop task: lapse a pause whose client went away (no session open).
void lm_fxdbg_poll(uint32_t now_ms, bool session_open);

// -- Lamp power (power_ffi.rs, docs/design/lamp-power.md) ----------------------
// The config record's size (ledmapper_power::RECORD_LEN, 543) with headroom.
#define LM_POWER_RECORD_CAP 576
bool lm_power_seed(const uint8_t *rec, size_t len, int32_t last_on, bool on_stored, bool off_stored);
// Render task, frame start, player mutex held: bit 1 = render, bit 2 = settled.
uint32_t lm_power_frame(uint32_t now_ms, uint16_t *level_q8);
// The last lm_power_frame's output scale in Q16 (65536 = full, 0 = off).
uint32_t lm_power_level_q16(void);
bool lm_power_poll_trigger(uint32_t now_ms);
void lm_power_claim_tap(bool on);
bool lm_power_take_claimed_tap();
bool lm_power_has_trigger();
uint32_t lm_power_take_load(void);
void lm_power_set_loading(bool on);
void lm_power_effect_loaded(uint32_t now_ms);
uint32_t lm_power_take_store(void);
uint32_t lm_power_take_clear(void);
bool lm_power_take_sim(int32_t *pin, uint32_t *pull);
uint32_t lm_power_cfg_gen(void);
int32_t lm_power_cfg_record(uint8_t *out, size_t cap);
bool lm_power_target(bool *settled);
void lm_power_note_brightness(void);
void lm_power_tick(bool wss_open, bool ble_connected);
bool lm_power_subscribed(uint32_t src);
bool lm_power_push_due(void);
int32_t lm_power_build_push(uint32_t src, uint32_t now_ms, uint8_t *out, size_t cap);
void lm_power_push_done(void);
int32_t lm_power_console(const uint8_t *line, size_t len, uint32_t now_ms, uint8_t *out, size_t cap);

// -- Wall clock (clock_ffi.rs, docs/design/wall-clock.md) ----------------------
// Loop task only. The carry buffer is LM_CLOCK_CARRY_BYTES of RTC no-init RAM.
#define LM_CLOCK_CARRY_BYTES 28
#define LM_CLOCK_TZ_RECORD_MAX 140
#define LM_CLOCK_TICK_TZ_CHANGED 1u
#define LM_CLOCK_TICK_STATUS 2u
// Boot: the NVS zone record (null = none) and, after a SOFT reset, the carried time.
// True = the time was restored.
bool lm_clock_boot(const uint8_t *carry, bool soft, const uint8_t *tz_rec, size_t tz_len);
// Every loop pass: feeds the esp_timer step guard, rewrites the carry record (20 Hz).
// Returns LM_CLOCK_TICK_* bits.
uint32_t lm_clock_tick(uint8_t *carry);
// Rewrite the carry record now (before a deliberate restart).
void lm_clock_save(uint8_t *carry);
// The zone record to persist ("clk_tz"); out holds LM_CLOCK_TZ_RECORD_MAX. Returns its length.
size_t lm_clock_tz_record(uint8_t *out);
// The "[clock] ..." status line, NUL-terminated. Returns its length.
size_t lm_clock_status_line(uint8_t *out, size_t cap);
#define LM_CLOCK_TICK_NTP_CHANGED 4u
// A network-time sample from the P4's esp_sntp: UTC unix_us at esp_timer at_mono_us,
// +- err_us. Returns the ClockSetResult. Under the player mutex.
uint8_t lm_clock_offer_sntp(int64_t unix_us, int64_t at_mono_us, int64_t err_us);

// -- Network time (sntp_ffi.rs, D-561) ------------------------------------------
// The netstack drives the client (netstack_transport.cpp, weak there); the player persists
// its config (NVS "clk_ntp") and owns the console.
#define LM_SNTP_CONFIG_RECORD_MAX 132
bool lm_sntp_boot(const uint8_t *rec, size_t len);
size_t lm_sntp_config_record(uint8_t *out);
void lm_sntp_poll_now(int64_t now_us);
size_t lm_sntp_status_line(int64_t now_us, uint8_t *out, size_t cap);
// The owner's settings, for the P4's esp_sntp: enabled, use_dhcp, and server k ("" = none;
// NUL-terminated into out, cap >= 65). Returns the config generation (bumps on a change).
uint32_t lm_sntp_config_get(bool *enabled, bool *use_dhcp, uint32_t k, char *out, size_t cap);

// -- Hardware RTC (rtc_ffi.rs, docs/design/wall-clock.md "Hardware RTC") ---------------
// Loop task only; lm_rtc_poll WITHOUT the player mutex (I2C waits never hold a frame).
#define LM_RTC_POLL_LOG 1u
#define LM_RTC_PERSIST_CFG 1u
#define LM_RTC_PERSIST_WB 2u
// Boot, before lm_rtc_begin: the NVS config ("rtc_cfg", 0 = autodetect) and when this
// lamp last wrote the chip ("rtc_wb", UTC s, 0 = never).
void lm_rtc_configure(uint16_t cfg, int64_t last_wb_unix_s);
// Boot, with the sensor bus up (after lm_sensor_begin): detect + one read. Returns the
// chip found (1 DS3231, 2 PCF8563, 3 RV-3028) or 0. Writes nothing to the chip.
uint8_t lm_rtc_begin(int64_t now_us);
// A config change wants the bus brought up (sensor_bus.cpp drv_bus_ensure).
bool lm_rtc_wants_bus(void);
// An RTC chip is detected.
bool lm_rtc_present(void);
// Every loop pass: re-detect / write-back / hourly read when due. LM_RTC_POLL_* bits.
uint32_t lm_rtc_poll(int64_t now_us, bool bus_up);
// What to persist since the last call (LM_RTC_PERSIST_* bits): *cfg -> "rtc_cfg",
// *wb_unix_s -> "rtc_wb".
uint32_t lm_rtc_persist(uint16_t *cfg, int64_t *wb_unix_s);
// The "[rtc] ..." status line, NUL-terminated. Returns its length.
size_t lm_rtc_status_line(uint8_t *out, size_t cap);

// -- Wall-clock schedules (sched_ffi.rs, docs/design/schedule.md) ----------------------
// The rules live in /lfs/sched.pb (<= LM_SCHED_FILE_CAP bytes); main.cpp reads and writes
// the file on the loop task and hands it in under the player mutex.
#define LM_SCHED_FILE_CAP 3072
#define LM_SCHED_LOC_RECORD 8
#define LM_SCHED_TICK_NEED_FILE 1u
#define LM_SCHED_TICK_LOG 2u
#define LM_SCHED_TICK_LOC_CHANGED 4u
// Boot: the rules file and the NVS location record (either may be null). Returns the rules.
uint32_t lm_sched_boot(const uint8_t *file, size_t len, const uint8_t *loc, size_t loc_len);
// set_schedule / delete_schedule / get_schedule with the current file: the reply into out;
// a changed rule set into new_file with *new_len (SIZE_MAX = unchanged). Returns the reply length.
int32_t lm_sched_handle(const uint8_t *frame, size_t len, const uint8_t *file, size_t file_len,
                        uint8_t *new_file, size_t new_cap, size_t *new_len, uint8_t *out, size_t cap);
// Every loop pass (polls the rules at 4 Hz). Returns LM_SCHED_TICK_* bits.
uint32_t lm_sched_tick(int64_t now_ms);
// With the rules file: queue staged triggers; > 0 = a stored effect id (its length in id_out)
// to read and hand to lm_sched_load. Call until 0.
int32_t lm_sched_resolve(const uint8_t *file, size_t len, uint8_t *id_out, size_t id_cap);
// The effect store slot (fxs.<n>) of that id, or -1.
int32_t lm_sched_effect_slot(const uint8_t *id, size_t len);
// Load the staged effect's record (null = the read failed) onto the hidden deck and queue
// its crossfade; a deck-A load sets *persist_off / *persist_len (the boot effect frame).
bool lm_sched_load(const uint8_t *rec, size_t len, size_t *persist_off, size_t *persist_len);
// One waiting "[sched] ..." line, NUL-terminated (0 = none).
size_t lm_sched_status_line(int64_t now_ms, uint8_t *out, size_t cap);
// The location record to persist ("clk_loc"), 0 = none.
size_t lm_sched_loc_record(uint8_t *out);
// A schedule brightness ramp is running (no per-step log / push).
bool lm_sched_ramping(void);
// No ramp is running and no rule fires within `ms`. Under the player mutex.
bool lm_sched_quiet(uint32_t ms);

// -- Scenes (scene_ffi.rs, docs/design/mesh-messaging.md §4) --------------------------
// The mesh's stored scenes live in /lfs/scenes.pb (<= LM_SCENE_FILE_CAP bytes); main.cpp
// reads and writes it on the loop task and hands it in under the player mutex.
#define LM_SCENE_FILE_CAP 1565  // scenes.rs FILE_CAP
// Boot: the scenes file (this member's own entries, the scene shown last). False: the file
// holds scenes and there was no room for their state (heap, scene_ffi.rs SceneState).
bool lm_scene_boot(const uint8_t *file, size_t len);
// A store or cue (or the boot) found no room for the scene state since the last call: its
// size in bytes (0: none).
uint32_t lm_scene_take_no_room(void);
// This member's mesh node and lamp sets (mesh groups).
void lm_scene_set_member(uint16_t node, const uint8_t *groups, size_t n);
// cue_scene / store_scene / get_scenes with the current file: the reply into out; a changed
// file into new_file with *new_len (SIZE_MAX = unchanged). Returns the reply length.
int32_t lm_scene_handle(const uint8_t *frame, size_t len, const uint8_t *file, size_t file_len, uint8_t *new_file,
                        size_t new_cap, size_t *new_len, int64_t now_ms, uint8_t *out, size_t cap);
// A gateway's catch-up for the cued scene (state-blob frames), 0 when none is cued.
uint32_t lm_scene_catch_up(uint8_t *out, size_t cap);
// The "[scene] cue ..." line, NUL-terminated. Returns its length.
size_t lm_scene_status_line(uint8_t *out, size_t cap);

// -- Loop mode (loop_ffi.rs, docs/design/loop-mode.md) ----------------------------
// Each loop is a file /lfs/loop.<slot> (<= LM_LOOP_FILE_CAP); set_loop pages assemble in
// /lfs/loop.tmp (slot LM_LOOP_SLOT_TMP); the run record is /lfs/loop_run.pb. Loop task,
// under the player mutex; main.cpp does every file read / write with the mutex released.
#define LM_LOOP_FILE_CAP 4096
#define LM_LOOP_MAX 4
#define LM_LOOP_SLOT_TMP 4
#define LM_LOOP_RECORD_LEN 16
#define LM_LOOP_TICK_NEED_FILE 1u
#define LM_LOOP_TICK_LOG 2u
#define LM_LOOP_TICK_RECORD 4u
#define LM_LOOP_TICK_PUSH 8u
// Boot: index the loop file of slot (null = none); then the run record (null = none).
void lm_loop_boot_slot(uint32_t slot, const uint8_t *body, size_t len);
bool lm_loop_boot_run(const uint8_t *rec, size_t len);
// Every loop pass (plans at 4 Hz). Returns LM_LOOP_TICK_* bits.
uint32_t lm_loop_tick(int64_t now_ms, bool wss_open, bool ble_connected);
// TICK_NEED_FILE: the loop file to read (-1 = none), then lm_loop_start (a pending start)
// and lm_loop_resolve: > 0 = a stored effect id to read (lm_sched_effect_slot) and hand to
// lm_loop_load; that returns a keypoint recall frame length (> 0: prefetch its keypoint,
// then lm_loop_finish with it) or -1 (skipped). lm_loop_finish queues the boundary.
int32_t lm_loop_file_slot(void);
void lm_loop_start(const uint8_t *file, size_t len, int64_t now_ms);
int32_t lm_loop_resolve(const uint8_t *file, size_t len, uint8_t *id_out, size_t id_cap);
int32_t lm_loop_load(const uint8_t *rec, size_t len, const uint8_t *file, size_t flen, uint8_t *kp_out,
                     size_t kp_cap);
void lm_loop_finish(const uint8_t *file, size_t flen, const uint8_t *kp, size_t kp_len);
// TICK_RECORD: the run record (0 = remove the file).
size_t lm_loop_run_record(uint8_t *out);
// The loop arms (150-153): the file to read for it (-1 none), then the handler. The reply
// goes to out; *new_len != SIZE_MAX = write new_file to *write_slot; *remove_mask bit n =
// remove loop.<n> (bit LM_LOOP_SLOT_TMP = loop.tmp). Returns the reply length.
int32_t lm_loop_file_for(const uint8_t *frame, size_t len);
int32_t lm_loop_handle(const uint8_t *frame, size_t len, const uint8_t *file, size_t flen, uint8_t *new_file,
                       size_t new_cap, size_t *new_len, int32_t *write_slot, uint32_t *remove_mask,
                       int64_t now_ms, uint8_t *out, size_t cap);
// The answer instead when there is no heap for either buffer (error "no_memory").
int32_t lm_loop_no_memory(uint8_t *out, size_t cap);
// TICK_PUSH: the loop_state push (0 = none) for the subscribed connections.
int32_t lm_loop_build_push(int64_t now_ms, uint8_t *out, size_t cap);
bool lm_loop_subscribed(uint32_t src);
// One waiting "[loop] ..." line, NUL-terminated (0 = none).
size_t lm_loop_status_line(uint8_t *out, size_t cap);
// The kiosk's idle revert: true = a loop run took the lamp back (skip the attract replay).
bool lm_loop_kiosk_revert(void);
bool lm_loop_active(void);

// -- Kiosk mode (kiosk_ffi.rs, docs/design/kiosk-mode.md) ----------------------
// Loop task only (the gate + handler run under the player mutex, the pollers after).
#define LM_KIOSK_SRC_INTERNAL 0
#define LM_KIOSK_SRC_WSS 1
#define LM_KIOSK_SRC_BLE 2
// The P4 player's second and third front-end link sessions (link_transport.cpp).
#define LM_KIOSK_SRC_LINK2 3
#define LM_KIOSK_SRC_LINK3 4
// A kiosk visitor's play relayed over the mesh by the gateway lamp (D-720).
#define LM_KIOSK_SRC_MESH_VISITOR 5
// The /lfs/kiosk.cfg record (v2; a v1 record is LM_KIOSK_RECORD_LEN_V1 bytes and still reads).
#define LM_KIOSK_RECORD_LEN 172
#define LM_KIOSK_RECORD_LEN_V1 112
#define LM_KIOSK_TICK_REVERT 1u
#define LM_KIOSK_TICK_PUSH 2u
// D-719: release the BLE central (an idle visitor gives way to the next phone).
#define LM_KIOSK_TICK_DROP_BLE 4u
// The return to the show is fading: lm_kiosk_wipe_poll (under the player mutex).
#define LM_KIOSK_TICK_WIPE 8u
// lm_kiosk_revert_target.
#define LM_KIOSK_REVERT_NONE 0u
#define LM_KIOSK_REVERT_LOOP 1u
#define LM_KIOSK_REVERT_ATTRACT 2u
// The gate, before ANY handler: 0 = handle it, >0 = the kiosk_locked error reply's
// length (written to out; send it instead), <0 = refused, no reply in out:
// drop the message (kiosk_gate.h).
int32_t lm_kiosk_gate(uint8_t src, const uint8_t *data, size_t len, uint32_t now_ms,
                      uint8_t *out, size_t cap);
// The P4's bare start (#2435), ahead of the kiosk gate: 0 = handle it (hello, get_ota_status,
// an update), >0 = the length of the "bare_start" error reply written to out, -1 = bad args.
int32_t lm_bare_start_gate(const uint8_t *data, size_t len, uint8_t *out, size_t cap);
// The message is one the way out of an old mesh needs (one_arm.rs): a locked kiosk lets it
// through while that is open.
bool lm_way_out_ask(const uint8_t *data, size_t len);
// The message just gated came in on a locked connection: persist nothing for it.
bool lm_kiosk_msg_locked(void);
// The kiosk is enabled (Improv provisioning is refused).
bool lm_kiosk_enabled(void);
// The power rhythm (power_rhythm_core.h): the kiosk is on and may be turned off with it; and it
// was completed: turn it off (false: it may not, nothing changed).
bool lm_kiosk_power_unlock_on(void);
bool lm_kiosk_power_unlock(void);
// Boot: the /lfs/kiosk.cfg record (null/invalid = defaults). True = boot into the
// attract snapshot (/lfs/kiosk_fx.pb + kiosk_un.pb) instead of fx.pb / fx_sel.pb.
bool lm_kiosk_seed(const uint8_t *rec, size_t len);
// Bumped by every config change; persist lm_kiosk_record when it moves.
uint32_t lm_kiosk_gen(void);
size_t lm_kiosk_record(uint8_t *rec);
// Read + clear a capture request: write the attract frames BEFORE the record.
bool lm_kiosk_take_capture(void);
// which 0 = the deck-A effect (submit_effect frame), 1 = its uniforms (set_uniforms
// frame). Length, -1 no effect, -2 too small. Under the player mutex.
int32_t lm_kiosk_encode_attract(uint32_t which, uint8_t *out, size_t cap);
// After replaying the attract frames: park deck B, crossfade to A, the snapshot's
// brightness. Under the player mutex.
void lm_kiosk_apply_runtime(void);
// Every loop pass: LM_KIOSK_TICK_* bits.
uint32_t lm_kiosk_tick(uint32_t now_ms, bool wss_open, bool ble_connected);
// The same with several connections (the P4): bit `src` of open_mask = open.
uint32_t lm_kiosk_tick_conns(uint32_t now_ms, uint32_t open_mask);
// Connection `src` is owner-unlocked now.
bool lm_kiosk_unlocked(uint8_t src);
// Connection `src` ended: its unlock ends now (the P4's front-end session reset).
void lm_kiosk_drop(uint8_t src);
// The return is due: the device ms it starts on (a visitor's "Back to the show" frame, else
// now); *relay = relay it to the mesh group a visitor played (lm_mesh_visitor_return first).
int64_t lm_kiosk_revert_due(int64_t now_ms, bool *relay);
// Where it goes (LM_KIOSK_REVERT_*), and the group it goes to (-1: this lamp only).
uint32_t lm_kiosk_revert_target(void);
int32_t lm_kiosk_return_group(void);
// Under the player mutex: fade to the running loop's entry / to the attract snapshot's frames
// (read by the caller outside the mutex) from device ms at_ms. False: cut instead.
bool lm_kiosk_revert_loop(int64_t at_ms);
bool lm_kiosk_revert_attract(const uint8_t *fx, size_t fx_len, const uint8_t *un, size_t un_len, int64_t at_ms);
// Under the player mutex, on LM_KIOSK_TICK_WIPE: unload faded-out visitor effects (deck bits).
uint32_t lm_kiosk_wipe_poll(uint32_t now_ms);
uint32_t lm_kiosk_scratch_mask(void);
// The BLE advertisement's kiosk marker (0 = none; bit0 on, bit1 pass required, bit2 busy,
// bit3 visitors control the mesh group; main.cpp clears it while the fixture is in no mesh).
#define LM_KIOSK_ADV_MESH 8
uint8_t lm_kiosk_adv_flags(void);
// The guest pass's entropy source (esp_fill_random), before the loop starts.
void lm_kiosk_set_rng(void (*f)(uint8_t *, size_t));
// The mesh's relayed control: a gateway admin session's (ungated) or a visitor's (D-720).
void lm_kiosk_internal(void);
bool lm_kiosk_take_mesh_visitor(void);
void lm_kiosk_reverted(uint32_t now_ms);
int32_t lm_kiosk_build_push(uint8_t src, uint32_t now_ms, uint8_t *out, size_t cap);
void lm_kiosk_push_done(void);
// Console "kiosk off|status" (the text after "kiosk "): a one-line reply, -1 unknown.
int32_t lm_kiosk_console(const uint8_t *line, size_t len, uint8_t *out, size_t cap);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // FIRMWARE_PLAYER_APP_PLAYER_FFI_H_
