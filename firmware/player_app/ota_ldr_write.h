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

// From the loop: counts this start good once stable; true when the proving visit is due now
// (a Written loader, a lamp nobody uses: the caller hands over with OTA_HANDOFF_PROBE).
bool poll(uint32_t now, bool stable, bool unused);

// The app may hand over to the loader and may update itself: the loader the lamp came with
// (no record), or a written one that started here and reported back.
bool loader_ok();

// A user's "forget Wi-Fi" waits: the factory partition doesn't verify (a write under way).
bool forget_waits();

}  // namespace lm_ldrw

#endif  // FIRMWARE_PLAYER_APP_OTA_LDR_WRITE_H_
