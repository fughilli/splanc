// C ABI over the Rust OTA core (firmware/ota/src/capi.rs; docs/design/ota.md).
// Returned strings are static and NUL-terminated; a null `const char *` return
// means success.
#ifndef FIRMWARE_OTA_OTA_FFI_H_
#define FIRMWARE_OTA_OTA_FFI_H_

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define OTA_MANIFEST_LEN 108
#define OTA_SIGNED_LEN 44
#define OTA_RESUME_LEN 112
#define OTA_MAX_CHUNK 4096
#define OTA_CHIP_ESP32C6 0x000D
#define OTA_CHIP_ESP32C3 0x0005
#define OTA_CHIP_ESP32P4 0x0012  // its receiver takes manifest board 16 only (session.rs)

// ClientMessage arms (ledmapper.proto).
#define OTA_ARM_HELLO 1
#define OTA_ARM_TIME_SYNC_PING 2
#define OTA_ARM_GET_TLS_INFO 45
#define OTA_ARM_BEGIN 70
#define OTA_ARM_CHUNK 71
#define OTA_ARM_FINISH 72
#define OTA_ARM_ABORT 73
#define OTA_ARM_GET_STATUS 74
#define OTA_ARM_REBOOT 75

// OtaStatus.Mode / OtaStatus.State.
#define OTA_MODE_APP 1
#define OTA_MODE_LOADER 2
#define OTA_STATE_IDLE 0
#define OTA_STATE_REBOOTING 1
#define OTA_STATE_RECEIVING 2
#define OTA_STATE_VERIFYING 3
#define OTA_STATE_INSTALLED 4
#define OTA_STATE_FAILED 5

// Health / crash-loop constants (boot.rs).
#define OTA_HEALTH_DEADLINE_MS 120000u
#define OTA_WATCHDOG_MS 150000u

// Handoff reasons the app leaves for the loader (NVS "splanc_ota"/"handoff").
#define OTA_HANDOFF_NONE 0
#define OTA_HANDOFF_UPDATE 1
#define OTA_HANDOFF_STAY 2
#define OTA_HANDOFF_CRASH_LOOP 3
#define OTA_HANDOFF_PROBE 4  // start once, note ldr_up, back at once

typedef struct {
  uint32_t version;
  uint32_t size;
  uint8_t sha256[32];
  uint32_t flags;
  uint8_t signed_bytes[OTA_SIGNED_LEN];
  uint8_t signature[64];  // r || s
} OtaManifestC;

bool ota_manifest_parse(const uint8_t *p, size_t len, OtaManifestC *out);
uint32_t ota_parse_version(const char *s);
// The oldest version an image takes over the air (manifest.rs VERSION_FLOOR; 0 = any). `own`:
// its LM_VERSION; `proven`: its trial start has passed (the loader: loader/version_floor.h). Call it as
// OTA_OWN_FLOOR: the release job looks for that string in the image (tools/ota_release.py).
uint32_t ota_version_floor(const char *own, bool proven);
#define OTA_OWN_FLOOR(proven) ota_version_floor("splanc-floor:" LM_VERSION, proven)
// NULL, or "security_floor" for a package older than `floor`. App and loader images alike;
// binding only once the signature was checked.
const char *ota_check_floor(const uint8_t *p, size_t len, uint32_t floor);
// P4: NULL, or "radio_layout" for a firmware before 1.19.4, unless the C6 is known to have the
// layout without the flasher (`old_layout`; not known = false).
const char *ota_check_c6_layout(const uint8_t *p, size_t len, bool old_layout);
const char *ota_check_offer(const uint8_t *p, size_t len, bool signature_ok, uint32_t slot_size,
                            uint32_t installed_version, bool allow_downgrade);

typedef struct {
  uint32_t arm;  // ClientMessage oneof field number (0 = none)
  uint32_t manifest_off;
  uint32_t manifest_len;
  bool allow_downgrade;
  uint32_t offset;
  uint32_t data_off;
  uint32_t data_len;
  uint8_t target;  // ota_reboot: 0 app, 1 loader
  double t0;       // time_sync_ping
  uint32_t epoch_off;  // ota_begin.key_epoch (len 0 = absent)
  uint32_t epoch_len;
  uint32_t inflated_len;  // ota_chunk: non-zero = data is raw deflate of this many bytes
} OtaClientMsg;

// 0 = parsed; -1 bad args; -2 malformed.
int32_t ota_parse_client(const uint8_t *frame, size_t len, OtaClientMsg *out);

typedef struct {
  uint8_t mode;
  uint8_t state;
  uint32_t version;
  uint32_t size;
  uint32_t offset;
  const char *error;
  uint32_t app_version;
  const char *app_fw_version;
  const char *loader_reason;
  const char *last_result;
  uint32_t loader_version;
  uint32_t max_chunk;
  uint32_t slot_size;
  uint32_t key_epoch;
  uint32_t revoked_keys;
  uint32_t security_floor;
} OtaStatusC;

// Encoders: the encoded length, or -2 when it doesn't fit.
int32_t ota_encode_status(const OtaStatusC *s, uint8_t *out, size_t cap);
int32_t ota_encode_error(const char *code, const char *msg, uint8_t *out, size_t cap);
int32_t ota_encode_time_sync_pong(double t0, double t1, double t2, uint8_t *out, size_t cap);
int32_t ota_encode_tls_info(const char *state, const char *cert_sha256, bool persisted,
                            uint8_t *out, size_t cap);
int32_t ota_encode_loader_welcome(const char *mac, const char *device_name,
                                  const char *fw_git_commit, bool fw_git_dirty,
                                  const char *fw_version, const OtaStatusC *s, uint8_t *out,
                                  size_t cap);

// The loader's receive session (one at a time).
const char *ota_session_begin(const uint8_t *manifest, size_t manifest_len, bool signature_ok,
                              uint32_t slot_size, uint16_t chip, uint32_t installed_version,
                              bool allow_downgrade, const uint8_t *resume, size_t resume_len);
bool ota_session_active(void);
uint32_t ota_session_offset(void);
uint32_t ota_session_size(void);
uint32_t ota_session_version(void);
bool ota_session_sha256(uint8_t out[32]);
void ota_session_reset(void);
bool ota_session_resume_record(uint8_t out[OTA_RESUME_LEN]);

typedef struct {
  uint32_t erase_off;
  uint32_t erase_len;  // 0 = nothing to erase
  uint32_t write_at;
  uint32_t len;
} OtaPlanC;

const char *ota_session_plan(uint32_t offset, const uint8_t *data, size_t len, uint16_t chip,
                             OtaPlanC *out);
// True when the progress must be persisted now.
bool ota_session_commit(const OtaPlanC *p);
const char *ota_session_finish_ready(void);
bool ota_resume_info(const uint8_t *p, size_t len, uint32_t *version, uint32_t *size,
                     uint32_t *offset);

typedef struct {
  uint8_t app;  // 0 missing, 1 bootable, 2 aborted, 3 invalid
  bool update_incomplete;
  uint8_t handoff;  // OTA_HANDOFF_*
  uint8_t reset;    // 0 power-on, 1 brownout, 2 software, 3 panic, 4 watchdog, 5 other
  uint8_t retries;  // retries of the aborted app already given for this install
} OtaLoaderInputsC;

// An aborted app is retried this many times per install (boot.rs MAX_APP_RETRIES).
#define OTA_MAX_APP_RETRIES 3

// 0 boot the app, 1 retry the aborted app (count it in NVS first), 2 recovery (the rest set).
// `wifi_while_app_starts`: take new Wi-Fi details even while the slot holds an app that
// starts (without one, always).
uint8_t ota_loader_decide(const OtaLoaderInputsC *i, const char **reason,
                          uint32_t *idle_timeout_ms, bool *wifi_while_app_starts);


typedef struct {
  uint32_t uptime_ms;
  bool render_alive;
  bool tls_ready;
  bool network_required;
  bool leased;
} OtaHealthC;

// 0 wait, 1 healthy, 2 failed (`why` set).
uint8_t ota_health(const OtaHealthC *h, const char **why);

// Keyring, key epochs, security floor (keyring.rs; docs/design/ota.md "Key rotation").
#define OTA_EPOCH_LEN 80
#define OTA_KEY_RELEASE 0
#define OTA_KEY_BACKUP 1
#define OTA_KEY_NEXT 2

typedef struct {
  uint32_t epoch;
  uint32_t revoked;  // bit n = key id n revoked
  uint8_t security_floor;
} OtaKeyStateC;

// Null when the manifest may be verified with ring key *out_id.
const char *ota_key_select(const uint8_t *manifest, size_t len, uint32_t ring_mask,
                           const OtaKeyStateC *st, uint8_t *out_id);
uint8_t ota_floor_after(const OtaKeyStateC *st, const uint8_t *manifest, size_t len);

typedef struct {
  uint32_t epoch;
  uint32_t revoked;
  uint8_t signer;
  uint8_t signed_bytes[16];
  uint8_t signature[64];
} OtaEpochC;

bool ota_epoch_parse(const uint8_t *p, size_t len, OtaEpochC *out);
const char *ota_epoch_apply(const OtaKeyStateC *st, const uint8_t *p, size_t len, bool signature_ok,
                            uint32_t ring_mask, OtaKeyStateC *out);

// -- The proven app writes a new loader (ldr_write.rs, #1989) ---------------------------
#define OTA_FLAG_LOADER (1u << 0)
#define OTA_FLAG_CHAIN (1u << 1)
#define OTA_FLAG_PUBLISHED (1u << 2)  // a published loader (the return package): ldr_write.rs FLAG_PUBLISHED
#define OTA_LDRW_BLOCK 4096
#define OTA_LDRW_RECORD_LEN 77  // the stored write record
#define OTA_LDRW_NOT_A_LOADER (-1)
#define OTA_LDRW_BAD_BLOCK (-2)
#define OTA_LDRW_BAD_LENGTH (-3)
#define OTA_LDRW_BAD_END (-4)
#define OTA_LDRW_DONE (-5)
#define OTA_LDRW_NO_RECORD (-6)
#define OTA_LDRW_NOT_VERIFIED (-7)
#define OTA_LDRW_FLASH (-8)
#define OTA_LDRW_NO_SESSION (-9)

typedef struct {
  bool (*put)(const uint8_t *rec, size_t len);
  bool (*get)(uint8_t *rec, size_t len);
  bool (*write)(uint32_t sector, const uint8_t *p, size_t len);  // erase + write
  bool (*read)(uint32_t off, uint8_t *p, size_t len);
} OtaLdrIo;

typedef struct {
  uint8_t stage;  // 0 none, 1 writing, 2 written, 3 proven
  uint32_t version;
  uint32_t size;
  uint32_t next_block;
  uint8_t head[32];  // the record's chain head (zero with no record)
} OtaLdrwState;

// state: the loader in place (OTA_LDRW_*), for whether FLAG_PUBLISHED counts.
int32_t ota_ldrw_begin(const OtaLdrIo *io, const uint8_t *manifest, size_t len, uint32_t floor, uint8_t state);
int32_t ota_ldrw_block(const OtaLdrIo *io, const uint8_t *block, size_t len, const uint8_t *next);
int32_t ota_ldrw_proven(const OtaLdrIo *io);
bool ota_ldrw_state(const OtaLdrIo *io, OtaLdrwState *out);
void ota_ldrw_end(void);
bool ota_ldrw_head_of_factory(const OtaLdrIo *io, uint32_t size, uint8_t out[32]);
#define OTA_LDRW_USABLE 0    // hand over as always
#define OTA_LDRW_UNPROVEN 1  // written, not yet started here
#define OTA_LDRW_FAILED 2    // started and gave up: write a loader again
#define OTA_LDRW_BROKEN 3    // half written or not verifying: finish, or write another
uint8_t ota_ldrw_loader_state(const OtaLdrIo *io, bool factory_verifies, bool failed);
// The record against the loader in the partition (a cable install keeps NVS): 0 keep, 1 forget
// (remove the record), 2 written (stored), 3 note the loader in place as own, 4 torn.
#define OTA_LDRW_FIX_KEEP 0
#define OTA_LDRW_FIX_FORGET 1
#define OTA_LDRW_FIX_WRITTEN 2
#define OTA_LDRW_FIX_NOTE_OWN 3
#define OTA_LDRW_FIX_TORN 4
uint8_t ota_ldrw_reconcile(const OtaLdrIo *io, const uint8_t *own36, bool (*verify)(void));
// After a block (ota_ldrw_block's result): the loader in place, or OTA_LDRW_JUDGE.
#define OTA_LDRW_JUDGE 0xFF
uint8_t ota_ldrw_after_block(int32_t rc, uint8_t was);
// A start reads the partition's chain head: after a write (Writing, Written), not with no
// record or a proven one.
bool ota_ldrw_start_reads_head(const OtaLdrIo *io);
// Chain heads of the partition already read this start (valid until it is written).
typedef struct {
  uint32_t n;
  uint32_t size[2];
  uint8_t head[2][32];
} OtaLdrwHeads;
// A head walk in progress: a few blocks per loop pass instead of a whole loader at once.
typedef struct {
  uint32_t size;
  uint32_t left;
  uint8_t next[32];
} OtaLdrwWalk;
void ota_ldrw_walk_begin(OtaLdrwWalk *w, uint32_t size);
// Up to n more blocks: 1 done (head in out), 0 not yet, -1 a read failed.
int32_t ota_ldrw_head_step(const OtaLdrIo *io, OtaLdrwWalk *w, uint32_t n, uint8_t out[32]);
// ota_ldrw_reconcile, taking a head from `heads` (may be NULL) before reading it.
uint8_t ota_ldrw_reconcile_cached(const OtaLdrIo *io, const uint8_t *own36, bool (*verify)(void),
                                  const OtaLdrwHeads *heads);
// Right before an app update hands over: NULL to go on (by the loader's state), else the
// reason (loader_unproven: none that verifies). fix: the first OTA_LDRW_FIX_* of the check.
const char *ota_ldrw_handover(uint8_t fix);
// A loader offer: 0 take it, 1 loader_failed_here (the one that gave up here).
uint8_t ota_ldrw_offer(uint8_t state, bool same_as_failed);
// Its first block: 0 take it, 1 no_marker (not the lamp's own, no marker that reports back, and
// not a published loader over one that isn't proven).
uint8_t ota_ldrw_first_block(bool own, bool reports_back);
#define OTA_LDRW_WAY_GO 0
#define OTA_LDRW_WAY_PROVE_FIRST 1
#define OTA_LDRW_WAY_WRITE_LOADER 2
uint8_t ota_ldrw_update_way(uint8_t state);
// A user's "restart into the updater": 0 stay, 1 prove and stay (a written loader not started
// here yet), 2 refuse (loader_unproven).
#define OTA_LDRW_RECOVERY_STAY 0
#define OTA_LDRW_RECOVERY_PROVE_AND_STAY 1
#define OTA_LDRW_RECOVERY_REFUSE 2
uint8_t ota_ldrw_recovery_way(uint8_t state);
// Back after a prove-and-stay visit: NULL if the loader proved itself, else why not.
const char *ota_ldrw_after_stay_visit(uint8_t state);
// 0 may, 1 not proven, 2 Wi-Fi only. link: 0 Wi-Fi, 1 Bluetooth, 2 staged.
uint8_t ota_ldrw_may_write(uint8_t state, uint8_t good_starts, bool stable, uint8_t link, bool big_flash);
bool ota_ldrw_forget_waits(uint8_t state);

typedef struct {
  bool update_started;
  bool dark;    // power target off
  bool in_use;  // app connected, something timed due soon, a mesh member's look/cue/beat
  uint8_t auto_visits;
  uint64_t since_chance_ms;
  bool mesh_member;
  bool mesh_turn;
} OtaLdrwMoment;
// 0 not now, 1 the user's update, 2 dark, 3 overdue (off until the dark time is measured).
uint8_t ota_ldrw_probe_now(uint8_t state, const OtaLdrwMoment *m);

#ifdef __cplusplus
}
#endif

#endif  // FIRMWARE_OTA_OTA_FFI_H_
