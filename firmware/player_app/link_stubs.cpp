// The LM_LINK (P4 player) build's stand-ins for what the front end owns
// (docs/design/p4-c6-split.md §2.1): BLE Improv and the TLS identity and its region.
// main.cpp's LM_NETSTACK paths call these; on the P4 they report "not here". The P4's
// own OTA (A/B slots, the image relayed by the C6, §5.1) is ota_p4.cpp.
#include <stddef.h>
#include <stdint.h>

#include "device_cert.h"
#include "player_ffi.h"
#include "improv_ble.h"
#include "tls_region.h"

void improv_ble_begin(const char *, uint8_t) {}
void improv_ble_poll() {}
void improv_ble_set_name(const char *) {}
bool improv_ble_take_credentials(char *, size_t, char *, size_t) { return false; }
bool improv_ble_take_identify() { return false; }
bool improv_ble_central_connected() { return false; }
void improv_ble_request_disconnect() {}
void improv_ble_request_supervision_timeout(uint32_t) {}
bool improv_ble_notify_hold(uint32_t, uint32_t) { return false; }
bool improv_ble_take_notify_ack_ms(uint32_t *) { return false; }
extern "C" uint32_t ns_ble_state() { return 0; }
extern "C" uint32_t ns_ble_last_disc_reason() { return 0; }
extern "C" uint32_t ns_ble_supervision_10ms() { return 0; }
uint32_t improv_ble_last_acl_ms() { return 0; }
uint32_t improv_ble_conn_interval() { return 0; }
void improv_ble_set_state(uint8_t) {}
void improv_ble_set_error(uint8_t) {}
void improv_ble_set_join_error(uint8_t) {}
void improv_ble_send_redirect(const char *) {}
void player_ble_poll() {}
void player_ble_push(const uint8_t *, size_t) {}

namespace {
lm_cert::Machine g_cert;  // never leaves its boot state: no TLS listener on the P4
TlsRegionStats g_tls = {};
}  // namespace

void device_cert_begin(const char *, const DeviceCertStore *) {}
bool device_cert_poll(uint32_t) { return false; }
const lm_cert::Machine &device_cert_machine() { return g_cert; }
const uint8_t *device_cert_key_der(size_t *len) {
  *len = 0;
  return nullptr;
}
const uint8_t *device_cert_cert_der(size_t *len) {
  *len = 0;
  return nullptr;
}
void device_cert_release() {}
void device_cert_reject(uint32_t) {}
const char *device_cert_sha256() { return ""; }
uint32_t device_cert_gen_ms() { return 0; }

void tls_region_install() {}
const TlsRegionStats &tls_region_stats() { return g_tls; }

// The mesh gateway (mesh M5) is the front end's: it runs the mesh layer and answers
// get_mesh / mesh_admin / mesh_send itself. A mesh_send reassembled here from UploadChunk
// windows (an effect shared through this lamp) goes back to it (LK_GATEWAY), which then
// answers the app on the same session; this message's own reply is empty. Without a link
// (the UART bridge build, or the front end down) the player core answers it.
extern "C" bool lm_link_gateway(const uint8_t *msg, size_t len) __attribute__((weak));
extern "C" int32_t lm_mesh_app(uint32_t, const uint8_t *in, size_t len, uint8_t *, size_t, const uint8_t **,
                               uint32_t *) {
  constexpr int32_t kArmMeshSend = 99;
  if (lm_link_gateway && lm_envelope_arm(in, len) == kArmMeshSend && lm_link_gateway(in, len)) return 0;
  return -2;
}
extern "C" void lm_mesh_app_done(uint32_t) {}
extern "C" void lm_mesh_note_time_base(uint32_t) {}
extern "C" void lm_mesh_sessions(uint32_t, uint32_t) {}
