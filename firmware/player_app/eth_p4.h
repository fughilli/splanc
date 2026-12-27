// Ethernet on the ESP32-P4 (docs/design/p4-ethernet-ddp.md): the P4's EMAC over
// RMII to an external PHY, with an lwIP netif as a DHCP client, a static
// address or the DHCP server of a private LED network. The config comes from
// //firmware/netout (validated there); this file only drives the IDF.
//
// eth_p4_apply returns at once: a short-lived task does the bring-up (seconds: the
// PHY reset, the driver install), so the caller (the player's loop task, which also
// services the link to the C6 front end) never waits on it. Status reads are safe
// from any task and never block; Ethernet reads as down while a bring-up runs.
#ifndef FIRMWARE_PLAYER_APP_ETH_P4_H_
#define FIRMWARE_PLAYER_APP_ETH_P4_H_

#include <stdint.h>
#include <string.h>

#include "firmware/netout/netout_ffi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"

// Wire IPv4 (octets big-endian in a u32, as netout uses) <-> network byte
// order (lwIP's in_addr / ip4_addr_t). Byte-wise rather than htonl / ntohl: on
// the P4 (RV32 without Zbb) GCC lowers those to a __bswapsi2 libcall, which the
// link then resolves from the Rust staticlib's soft-float compiler-builtins and
// refuses to mix with the single-float objects.
static inline uint32_t eth_to_nbo32(uint32_t be) {
  const uint8_t b[4] = {(uint8_t)(be >> 24), (uint8_t)(be >> 16), (uint8_t)(be >> 8), (uint8_t)be};
  uint32_t v;
  memcpy(&v, b, 4);
  return v;
}
static inline uint32_t eth_from_nbo32(uint32_t n) {
  uint8_t b[4];
  memcpy(b, &n, 4);
  return ((uint32_t)b[0] << 24) | ((uint32_t)b[1] << 16) | ((uint32_t)b[2] << 8) | b[3];
}
static inline uint16_t eth_to_nbo16(uint16_t v) {
  const uint8_t b[2] = {(uint8_t)(v >> 8), (uint8_t)v};
  uint16_t r;
  memcpy(&r, b, 2);
  return r;
}

// Bring Ethernet to `cfg`, in the background: stop it when cfg.enabled == 0,
// otherwise (re)start the driver with the new PHY, pins and addressing. A newer
// config replaces one still waiting. A failure shows in eth_p4_error() once the
// bring-up has run ("phy_not_found", "emac_init", "netif", "bad_phy").
void eth_p4_apply(const NetoutEthConfig &cfg);
// HITL: the PHY powered down / up (a cable pulled and put back). False with no driver.
bool eth_p4_phy_power(bool on);

// Runs Ethernet's pending bring-up inside its reserve, until no config is waiting. Called on
// the DDP sender's task (net_output_host_eth), never elsewhere.
void eth_p4_hosted_bring_up(void);

// The running state: link, speed, duplex, the address in use, the MAC.
// tx_frames / tx_errors are left 0 (net_output fills them).
void eth_p4_status(NetoutLinkStatus *st);

// Report Ethernet as held off for `why` (a static string) without touching the hardware.
void eth_p4_hold(const char *why);

// The last bring-up error (an empty string when fine or disabled).
const char *eth_p4_error(void);

// True when the link is up and the netif has an IPv4 address: DDP can go out.
bool eth_p4_ready(void);

// The Ethernet netif's IPv4 address (network byte order), 0 when none.
uint32_t eth_p4_ip_nbo(void);

// A planned restart (restart_quiesce.h): stop the EMAC and its DMA. Nothing else is torn down.
// Returns esp_eth_stop's esp_err_t (ESP_ERR_INVALID_STATE when it never started), or -1 when
// there is no Ethernet driver.
int eth_p4_stop_for_restart(void);

// Set once Ethernet's bring-up has started lwIP (esp_netif_init, at boot or when Ethernet is
// enabled at runtime) and never cleared: a task that needs lwIP's sockets waits on it instead
// of polling (the DDP receive counter). Never set while Ethernet stays off.
constexpr EventBits_t ETH_P4_LWIP_UP = 1u << 0;
EventGroupHandle_t eth_p4_events(void);

// A failed send's context, for its log line (net_output.cpp, at the first failure of a
// burst): the next hop toward `dst_nbo` (the target on-link, else the gateway) and whether
// lwIP's ARP table has it, plus lwIP's pbuf / ARP-queue pool use when lwIP keeps stats.
// Writes at most `cap` bytes into `buf`. The EMAC TX descriptor ring is not exposed by IDF's
// public API: with the heap, ARP and pools fine, a full TX ring is what is left.
void eth_p4_send_diag(uint32_t dst_nbo, char *buf, size_t cap);

#endif  // FIRMWARE_PLAYER_APP_ETH_P4_H_
