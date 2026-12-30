// Vendor Wi-Fi code the player links but never runs, replaced at link time (#2021, step A).
//
// The vendor driver only starts the radio, runs the first scan and sets the channel; the
// netstack does the rest (netstack_transport.cpp radio_bringup). Its start still referenced
// the whole open-source supplicant (WPA3, OWE, the AP side of WPA2), the access point and
// fine timing measurement. The definitions here take their place, so --gc-sections drops
// those: strong against the vendor's weak symbols, or linked ahead of the prebuilt archive
// member (--allow-multiple-definition takes the first), as :flash_suspend does.
//
// Every replacement that should never run says so in the log when it does ("[wifi-trim]").
// Players only: the OTA loader keeps the vendor's full driver.
//
// All of this goes away with step B (start the radio without esp_wifi_init), which removes
// the driver these functions stand in for.

#include <Arduino.h>
#include <esp_err.h>
#include <esp_wifi.h>
#include <stdlib.h>
#include <string.h>

#include "serial_log.h"
#include "wifi_trim_mode.h"

static_assert(WIFI_MODE_NULL == lm_wifi_trim::kModeNull && WIFI_MODE_STA == lm_wifi_trim::kModeSta);

namespace {

// Bit per message, so a call on a hot path can't flood the log.
void unexpected(const char *what, uint32_t bit) {
  static uint32_t s_said = 0;
  if (__atomic_fetch_or(&s_said, 1u << bit, __ATOMIC_RELAXED) & (1u << bit)) return;
  Console().printf("[wifi-trim] ERROR: vendor Wi-Fi called %s, which this image leaves out\n", what);
}

// --- The supplicant's callback table ----------------------------------------------------
// struct wpa_funcs, ESP-IDF v5.5.4 components/wpa_supplicant/esp_supplicant/src/
// esp_wifi_driver.h, by slot. The driver reads it without a null check on the table (the
// scan does), so it has to exist. A slot left null is one the driver tests first.
enum Slot {
  kStaInit = 0,
  kStaDeinit = 1,
  kStaConnect = 2,
  kStaConnected = 3,
  kStaDisconnected = 4,
  kStaRxEapol = 5,
  kStaIn4Way = 6,
  kApFirst = 7,   // wpa_ap_init .. wpa_ap_get_peer_spp_msg
  kApLast = 13,
  kConfigParseString = 14,
  kParseWpaIe = 15,
  kConfigBss = 16,
  kMicFailure = 17,
  kSaeFirst = 18,  // wpa3_build_sae_msg, wpa3_parse_sae_msg, wpa3_hostap_handle_auth: null
  kStaRxMgmt = 21,  // null: the scan tests it
  kConfigDone = 22,
  kOweBuild = 23,
  kOweAssocResp = 24,
  kClearPmksa = 25,
  kConfigReload = 26,
  kSlots = 27,
};

// wifi_station_start calls this one on every boot; there is no state to set up.
bool sta_init() { return true; }

// The scan asks for each AP's security. The transport reads only SSID, BSSID, channel and
// signal from the records (wifi_scan_cache), so "nothing parsed" is a complete answer.
// wifi_wpa_ie_t is nine words (the ninth is a byte).
int parse_wpa_ie(const uint8_t *, size_t, void *out) {
  memset(out, 0, 9 * sizeof(uint32_t));
  return 0;
}

template <int N>
int unexpected_slot() {
  static const char *const kNames[] = {
      "wpa_sta_deinit", "wpa_sta_connect", "wpa_sta_connected_cb", "wpa_sta_disconnected_cb",
      "wpa_sta_rx_eapol", "wpa_sta_in_4way_handshake", "wpa_ap_*", "wpa_config_parse_string",
      "wpa_michael_mic_failure", "wpa_config_done", "owe_*", "wpa_sta_clear_curr_pmksa",
      "wpa_config_reload"};
  unexpected(kNames[N], N);
  return 0;
}

// --- The crypto table WIFI_INIT_CONFIG_DEFAULT copies into the driver -----------------
int no_crypto() {
  unexpected("a wpa_crypto_funcs entry", 13);
  return -1;
}
// A macro, not a function: the cast has to be in the initializer for the table to be
// constant data (a call there makes it a start-up constructor and RAM; wifi_trim_test).
#define NO_CRYPTO(type) reinterpret_cast<type>(&no_crypto)

}  // namespace

extern "C" {

esp_err_t esp_wifi_register_wpa_cb_internal(void *cb);
esp_err_t esp_wifi_unregister_wpa_cb_internal(void);

esp_err_t esp_supplicant_init(void) {
  // On the heap: esp_wifi_unregister_wpa_cb_internal frees it.
  void **t = static_cast<void **>(calloc(kSlots, sizeof(void *)));
  if (!t) return ESP_ERR_NO_MEM;
  const auto p = [](int (*f)()) { return reinterpret_cast<void *>(f); };
  t[kStaInit] = reinterpret_cast<void *>(&sta_init);
  t[kStaDeinit] = p(&unexpected_slot<0>);
  t[kStaConnect] = p(&unexpected_slot<1>);
  t[kStaConnected] = p(&unexpected_slot<2>);
  t[kStaDisconnected] = p(&unexpected_slot<3>);
  t[kStaRxEapol] = p(&unexpected_slot<4>);
  t[kStaIn4Way] = p(&unexpected_slot<5>);
  for (int i = kApFirst; i <= kApLast; i++) t[i] = p(&unexpected_slot<6>);
  t[kConfigParseString] = p(&unexpected_slot<7>);
  t[kParseWpaIe] = reinterpret_cast<void *>(&parse_wpa_ie);
  t[kMicFailure] = p(&unexpected_slot<8>);
  t[kConfigDone] = p(&unexpected_slot<9>);
  t[kOweBuild] = t[kOweAssocResp] = p(&unexpected_slot<10>);
  t[kClearPmksa] = p(&unexpected_slot<11>);
  t[kConfigReload] = p(&unexpected_slot<12>);
  return esp_wifi_register_wpa_cb_internal(t);
}

esp_err_t esp_supplicant_deinit(void) { return esp_wifi_unregister_wpa_cb_internal(); }

extern const wpa_crypto_funcs_t g_wifi_default_wpa_crypto_funcs;
const wpa_crypto_funcs_t g_wifi_default_wpa_crypto_funcs = {
    .size = sizeof(wpa_crypto_funcs_t),
    .version = ESP_WIFI_CRYPTO_VERSION,
    .hmac_sha256_vector = NO_CRYPTO(esp_hmac_sha256_vector_t),
    .pbkdf2_sha1 = NO_CRYPTO(esp_pbkdf2_sha1_t),
    .aes_128_encrypt = NO_CRYPTO(esp_aes_128_encrypt_t),
    .aes_128_decrypt = NO_CRYPTO(esp_aes_128_decrypt_t),
    .omac1_aes_128 = NO_CRYPTO(esp_omac1_aes_128_t),
    .ccmp_decrypt = NO_CRYPTO(esp_ccmp_decrypt_t),
    .ccmp_encrypt = NO_CRYPTO(esp_ccmp_encrypt_t),
    .aes_gmac = NO_CRYPTO(esp_aes_gmac_t),
    .sha256_vector = NO_CRYPTO(esp_sha256_vector_t),
};
#undef NO_CRYPTO

// --- Access point mode is refused before the driver sees it ---------------------------
// Without the access point's code the driver would call null pointers. :wifi_trim's link
// options send every esp_wifi_set_mode call here (--wrap), and make a call that configures
// an access point (esp_wifi_set_config, esp_netif_create_default_wifi_ap) a link error.
esp_err_t __real_esp_wifi_set_mode(wifi_mode_t mode);
esp_err_t __wrap_esp_wifi_set_mode(wifi_mode_t mode) {
  return lm_wifi_trim::set_mode(
      mode, [](int m) { return (int)__real_esp_wifi_set_mode((wifi_mode_t)m); },
      [](int m) {
        Console().printf("[wifi-trim] ERROR: Wi-Fi mode %d refused: this image has no access point\n", m);
        return (int)ESP_ERR_NOT_SUPPORTED;
      });
}

// --- Access point and FTM: the overrides ESP-IDF itself links for
// CONFIG_ESP_WIFI_SOFTAP_SUPPORT=n and CONFIG_ESP_WIFI_FTM_ENABLE=n (v5.5.4
// components/esp_wifi/src/wifi_init.c), with the same results. The two attach functions run
// on every boot and register nothing; the rest are not expected in station mode. -------
void net80211_softap_funcs_init(void) {}
esp_err_t ieee80211_ftm_attach(void) { return ESP_OK; }

#define TRIM(ret, name, args, bit, val) \
  ret name args {                       \
    unexpected(#name, bit);             \
    return val;                         \
  }
TRIM(void, ftm_initiator_cleanup, (void), 14, )
TRIM(bool, ieee80211_ap_try_sa_query, (void *), 15, false)
TRIM(bool, ieee80211_ap_sa_query_timeout, (void *), 16, false)
TRIM(int, add_mic_ie_bip, (void *), 17, 0)
TRIM(void, ieee80211_free_beacon_eb, (void), 18, )
TRIM(int, ieee80211_pwrsave, (void *, void *), 19, 0)
TRIM(void, cnx_node_remove, (void *), 20, )
TRIM(int, ieee80211_set_tim, (void *, int), 21, 0)
TRIM(bool, ieee80211_is_bufferable_mmpdu, (void *), 22, false)
TRIM(void, cnx_node_leave, (void *, uint8_t), 23, )
TRIM(void, ieee80211_beacon_construct, (void *, void *, void *, void *), 24, )
TRIM(void *, ieee80211_assoc_resp_construct, (void *, int), 25, nullptr)
TRIM(void *, ieee80211_alloc_proberesp, (void *, int), 26, nullptr)
TRIM(bool, hostap_query_mac_in_list, (const uint8_t *, int), 27, false)
TRIM(int, hostap_add_in_mac_list, (const uint8_t *, int), 28, 0)
TRIM(int, hostap_del_mac_info_from_list, (const uint8_t *, int), 29, 0)
TRIM(void, create_new_bss_for_sa_query_failed_sta, (uint8_t), 30, )
#undef TRIM

}  // extern "C"
