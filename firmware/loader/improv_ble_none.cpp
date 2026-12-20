// The loader has no BLE (docs/design/ota.md "Loader"): the ~250 KB BLE controller +
// host don't fit next to a 2 MB+ app and a littlefs big enough for 2048-LED maps. Wi-Fi
// comes from the credentials the app stored (NVS ledmapper/ssid,pass) or the wired
// console's PROV line; this satisfies the transport's improv_ble.h seam with no-ops.
#include "improv_ble.h"

void improv_ble_begin(const char *, uint8_t) {}
void improv_ble_poll() {}
void improv_ble_set_name(const char *) {}
bool improv_ble_take_credentials(char *, size_t, char *, size_t) { return false; }
bool improv_ble_central_connected() { return false; }
void improv_ble_request_disconnect() {}
void improv_ble_request_supervision_timeout(uint32_t) {}
bool improv_ble_notify_hold(uint32_t, uint32_t) { return false; }
bool improv_ble_take_notify_ack_ms(uint32_t *) { return false; }
extern "C" uint32_t ns_ble_state() { return 0; }
extern "C" uint32_t ns_ble_last_disc_reason() { return 0; }
extern "C" uint32_t ns_ble_supervision_10ms() { return 0; }
uint32_t improv_ble_last_acl_ms() { return 0; }
int64_t improv_ble_last_acl_us() { return 0; }
bool player_ble_notify_hold(uint32_t, uint32_t) { return false; }
bool improv_ble_player_used() { return false; }
uint32_t improv_ble_conn_interval() { return 0; }
bool improv_ble_llcp_pending() { return false; }
bool improv_ble_link_young(int64_t, int64_t) { return false; }
void improv_ble_set_state(uint8_t) {}
void improv_ble_set_error(uint8_t) {}
void improv_ble_set_join_error(uint8_t) {}
void improv_ble_send_redirect(const char *) {}
void player_ble_poll() {}
// Improv Identify (the picker's Blink): never requested without BLE, and the loader
// draws no LEDs, so there's nothing to blink.
bool improv_ble_take_identify() { return false; }
void player_identify_start() {}
