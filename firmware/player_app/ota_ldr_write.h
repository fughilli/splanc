// The proven app writes a new update loader into the factory partition (#1989,
// docs/design/ota.md "The app writes the loader"). The decisions are the host-tested Rust
// core (firmware/ota/src/ldr_write.rs); this is the ESP-IDF glue: the write record in NVS,
// the factory sectors, the signature, and the stream the client sends through the usual
// OTA arms (ota_begin with a loader manifest, ota_chunk, ota_abort).
#ifndef FIRMWARE_PLAYER_APP_OTA_LDR_WRITE_H_
#define FIRMWARE_PLAYER_APP_OTA_LDR_WRITE_H_

#include <esp_partition.h>
#include <stddef.h>
#include <stdint.h>

namespace lm_ldrw {

// An ota_status answer: OTA_STATE_*, the refusal (null: none), and where the stream stands.
struct Answer {
  uint8_t state;
  const char *error;
  uint32_t version;
  uint32_t size;    // stream bytes: the image plus 32 per block
  uint32_t offset;  // the next stream byte wanted
};

// At boot, after ota_app_boot found the partitions: the record, the loader's own notes.
void boot(const esp_partition_t *factory, const esp_partition_t *app);

// A loader manifest (FLAG_LOADER)? Then ota_begin goes to begin(), not to the loader.
bool is_loader(const uint8_t *manifest, size_t len);

// ota_begin with a loader manifest. `proven`: ota_app_proven(); `ble`: it came over
// Bluetooth. The key state is the loader's (NVS), as it would check an app.
Answer begin(const uint8_t *manifest, size_t len, bool proven, bool ble);
Answer chunk(uint32_t offset, const uint8_t *data, size_t len);
Answer abort();
Answer status();  // where the session stands (ota_finish: the last record ends it by itself)
bool active();

// What the lamp is doing, for a proving visit's timing.
struct Situation {
  bool dark;         // off (power target off)
  bool in_use;       // an app connected, something timed due soon, a mesh look/cue/beat
  bool mesh_member;  // in a mesh: never two lamps of it on a visit together
};

// From the loop: counts this start good once stable; true when a proving visit is due now
// (the caller hands over with OTA_HANDOFF_PROBE).
bool poll(uint32_t now, bool stable, const Situation &sit);
// This start has been counted good (poll saw it stable).
bool counted();

// An app update offer: OTA_LDRW_WAY_GO (hand over as always), _PROVE_FIRST (hand over with
// OTA_HANDOFF_PROBE; the client offers again after it), _WRITE_LOADER (refuse:
// loader_unproven, a loader has to be written first).
uint8_t update_way();

// Right before an app update hands over (for the update or a proving visit within it): the
// whole check of the loader in place (the heads read in the background, else ≈1 s; the lamp
// is about to go dark anyway). nullptr: go by update_way() (a verifying loader put on by
// cable since is taken as the lamp's own); else the reason for the client (loader_unproven:
// none that verifies).
const char *handover_check();

// The app may hand over to the loader in place: the one the lamp came with, a written one
// that started here and reported back, or one a write hasn't touched yet.
bool loader_ok();

// A user's "restart into the updater": OTA_LDRW_RECOVERY_STAY, _PROVE_AND_STAY (a written
// loader not started here yet: noted, so the app says afterwards how the visit went), _REFUSE.
uint8_t recovery_way();
// After a prove-and-stay visit that didn't prove the loader: why (ota_status error until the
// next update or loader write); nullptr otherwise.
const char *stay_visit_why();
// The restart into the updater called off (ota_reboot target=0 before the handoff).
void cancel_stay();

// A user's "forget Wi-Fi" waits: no loader in place (half written, or failed here).
bool forget_waits();

}  // namespace lm_ldrw

#endif  // FIRMWARE_PLAYER_APP_OTA_LDR_WRITE_H_
