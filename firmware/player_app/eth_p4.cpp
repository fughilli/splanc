// Ethernet on the ESP32-P4: see eth_p4.h and docs/design/p4-ethernet-ddp.md.
#include "eth_p4.h"

// Arduino.h (via serial_log.h) before any lwIP header: IPAddress.h clashes
// with lwIP macros otherwise.
#include "serial_log.h"

#include <string.h>

#include "esp_eth.h"
#include "esp_eth_mac_esp.h"
#include "esp_event.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_netif_net_stack.h"
#include "esp_timer.h"
#include "esp_heap_caps.h"
#include "firmware/player_app/net_arena.h"
#include "net_output.h"
#include "lwip/etharp.h"
#include "lwip/stats.h"
#include "lwip/tcpip.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

namespace {

esp_eth_handle_t s_eth = nullptr;
esp_eth_mac_t *s_mac = nullptr;
esp_eth_phy_t *s_phy = nullptr;
esp_netif_t *s_netif = nullptr;
esp_eth_netif_glue_handle_t s_glue = nullptr;
bool s_stack_ready = false;
bool s_handlers = false;

// Written by the event task, read anywhere: single words.
volatile bool s_link = false;
volatile uint32_t s_speed = 0;
volatile bool s_full_duplex = false;
const char *s_error = "";
// Ethernet's memory is its own reserve (net_arena.h): main.cpp takes it before the LED
// buffers when Ethernet is configured, eth_p4_apply when it is first switched on. Its bring-up
// task, the EMAC driver, the driver's receive task, lwIP's tcpip task and the netif all
// allocate from it, so no LED count or later allocation can starve them. (Up to #1703 it took
// what the LED buffers left, and failed with 14.5 KB free in pieces too small.)

// Held by the bring-up task while it changes the driver and netif (seconds: the PHY
// reset, the driver install), and by readers for a moment. A reader never waits on a
// bring-up: while one runs (s_busy), Ethernet reads as down.
SemaphoreHandle_t s_mu = nullptr;
volatile bool s_busy = false;
// The config waiting for the bring-up task, and whether that task runs (s_pend_mu).
SemaphoreHandle_t s_pend_mu = nullptr;
NetoutEthConfig s_pending = {};
bool s_has_pending = false;
bool s_worker = false;
// Too little memory isn't final (a C6 update holds some of it for its first minute): the
// newest config again every kRetryUs until it has been applied.
constexpr uint64_t kRetryUs = 10 * 1000 * 1000;
constexpr const char *kNoMemory = "no_memory";
constexpr uint32_t kTaskStack = 6144;
NetoutEthConfig s_last = {};
esp_timer_handle_t s_retry = nullptr;

size_t dma_free() { return heap_caps_get_free_size(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL); }

void log_reserve(const char *what) {
  NetArenaStats a;
  net_arena_stats(lm_arena::kEth, &a);
  Log().printf("[eth] %s; reserve %u B: %u free, low %u, %u fallbacks; %u B of shared DMA memory free\n", what,
               (unsigned)a.size, (unsigned)a.free, (unsigned)a.min_free, (unsigned)a.fallbacks, (unsigned)dma_free());
}

// The netif's static address (static and DHCP-server modes), kept alive for
// esp_netif_inherent_config_t.ip_info.
esp_netif_ip_info_t s_ip_info = {};

void on_eth_event(void *, esp_event_base_t, int32_t id, void *data) {
  esp_eth_handle_t h = data ? *static_cast<esp_eth_handle_t *>(data) : nullptr;
  switch (id) {
    case ETHERNET_EVENT_CONNECTED: {
      eth_speed_t sp = ETH_SPEED_10M;
      eth_duplex_t dup = ETH_DUPLEX_HALF;
      if (h) {
        esp_eth_ioctl(h, ETH_CMD_G_SPEED, &sp);
        esp_eth_ioctl(h, ETH_CMD_G_DUPLEX_MODE, &dup);
      }
      s_speed = sp == ETH_SPEED_100M ? 100 : 10;
      s_full_duplex = dup == ETH_DUPLEX_FULL;
      s_link = true;
      Log().printf("[eth] link up %u Mbps %s duplex\n", (unsigned)s_speed, s_full_duplex ? "full" : "half");
      break;
    }
    case ETHERNET_EVENT_DISCONNECTED:
      s_link = false;
      Log().printf("[eth] link down\n");
      break;
    default:
      break;
  }
}

void on_ip_event(void *, esp_event_base_t, int32_t id, void *data) {
  if (id == IP_EVENT_ETH_GOT_IP && data) {
    const ip_event_got_ip_t *e = static_cast<const ip_event_got_ip_t *>(data);
    Log().printf("[eth] got ip " IPSTR "/" IPSTR " gw " IPSTR "\n", IP2STR(&e->ip_info.ip),
           IP2STR(&e->ip_info.netmask), IP2STR(&e->ip_info.gw));
  }
}

bool ensure_stack() {
  if (s_stack_ready) return true;
  esp_err_t e = esp_netif_init();
  if (e != ESP_OK && e != ESP_ERR_INVALID_STATE) return false;
  // The Arduino core may already have made the default loop.
  e = esp_event_loop_create_default();
  if (e != ESP_OK && e != ESP_ERR_INVALID_STATE) return false;
  if (!s_handlers) {
    esp_event_handler_register(ETH_EVENT, ESP_EVENT_ANY_ID, on_eth_event, nullptr);
    esp_event_handler_register(IP_EVENT, IP_EVENT_ETH_GOT_IP, on_ip_event, nullptr);
    s_handlers = true;
  }
  s_stack_ready = true;
  xEventGroupSetBits(eth_p4_events(), ETH_P4_LWIP_UP);  // esp_netif_init ran: lwIP is up
  return true;
}

void stop() {
  if (s_eth) {
    esp_eth_stop(s_eth);
  }
  if (s_glue) {
    esp_eth_del_netif_glue(s_glue);
    s_glue = nullptr;
  }
  if (s_netif) {
    esp_netif_destroy(s_netif);
    s_netif = nullptr;
  }
  if (s_eth) {
    esp_eth_driver_uninstall(s_eth);
    s_eth = nullptr;
  }
  if (s_phy) {
    s_phy->del(s_phy);
    s_phy = nullptr;
  }
  if (s_mac) {
    s_mac->del(s_mac);
    s_mac = nullptr;
  }
  s_link = false;
  s_speed = 0;
}

esp_eth_phy_t *new_phy(uint8_t phy, const eth_phy_config_t &c) {
  switch (phy) {
    case 1: return esp_eth_phy_new_ip101(&c);
    case 2: return esp_eth_phy_new_lan87xx(&c);  // LAN8720 is a LAN87xx
    case 3: return esp_eth_phy_new_rtl8201(&c);
    case 4: return esp_eth_phy_new_dp83848(&c);
    case 5: return esp_eth_phy_new_ksz80xx(&c);
    default: return nullptr;
  }
}

esp_ip4_addr_t addr(uint32_t be) {
  esp_ip4_addr_t a;
  a.addr = eth_to_nbo32(be);
  return a;
}

const char *apply_now(const NetoutEthConfig &cfg) {
  stop();
  s_error = "";
  if (!cfg.enabled) {
    Log().printf("[eth] off\n");
    return nullptr;
  }
  // Its bring-up task runs on Ethernet's reserve (eth_p4_apply), so the driver's buffers do
  // too; without the reserve it isn't started at all.
  if (!net_arena_ready(lm_arena::kEth)) return s_error = kNoMemory;
  if (!ensure_stack()) return s_error = "netif";

  eth_mac_config_t mac_config = ETH_MAC_DEFAULT_CONFIG();
  // ETH_ESP32_EMAC_DEFAULT_CONFIG() lists its designators out of declaration
  // order, which C++ refuses, so the same values field by field. The RMII data
  // pins are the IDF's P4 IO MUX defaults (netout's RMII_GPIOS); SMI and the
  // clock come from the config.
  eth_esp32_emac_config_t emac = {};
  emac.interface = EMAC_DATA_INTERFACE_RMII;
  emac.dma_burst_len = ETH_DMA_BURST_LEN_32;
  emac.intr_priority = 0;
  emac.mdc_freq_hz = 0;
  emac.emac_dataif_gpio.rmii.tx_en_num = 49;
  emac.emac_dataif_gpio.rmii.txd0_num = 34;
  emac.emac_dataif_gpio.rmii.txd1_num = 35;
  emac.emac_dataif_gpio.rmii.crs_dv_num = 28;
  emac.emac_dataif_gpio.rmii.rxd0_num = 29;
  emac.emac_dataif_gpio.rmii.rxd1_num = 30;
  emac.clock_config_out_in.rmii.clock_mode = EMAC_CLK_EXT_IN;
  emac.clock_config_out_in.rmii.clock_gpio = (emac_rmii_clock_gpio_t)-1;
  emac.smi_gpio.mdc_num = cfg.mdc;
  emac.smi_gpio.mdio_num = cfg.mdio;
  if (cfg.clock == 1) {
    // The P4 makes the 50 MHz clock on clock_gpio; the EMAC still reads it back
    // on GPIO50, so the board must loop clock_gpio to GPIO50.
    emac.clock_config.rmii.clock_mode = EMAC_CLK_OUT;
    emac.clock_config.rmii.clock_gpio = (emac_rmii_clock_gpio_t)cfg.clock_gpio;
    emac.clock_config_out_in.rmii.clock_mode = EMAC_CLK_EXT_IN;
    emac.clock_config_out_in.rmii.clock_gpio = (emac_rmii_clock_gpio_t)50;
  } else {
    emac.clock_config.rmii.clock_mode = EMAC_CLK_EXT_IN;
    emac.clock_config.rmii.clock_gpio = (emac_rmii_clock_gpio_t)50;
  }
  s_mac = esp_eth_mac_new_esp32(&emac, &mac_config);
  if (!s_mac) {  // no block big enough for its buffers (the pins were checked before)
    NetArenaStats a;
    net_arena_stats(lm_arena::kEth, &a);
    Log().printf("[eth] MAC driver not created: reserve %u B free, largest shared DMA block %u B\n", (unsigned)a.free,
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL));
    stop();
    return s_error = kNoMemory;
  }
  eth_phy_config_t phy_config = ETH_PHY_DEFAULT_CONFIG();
  phy_config.phy_addr = cfg.phy_addr < 0 ? ESP_ETH_PHY_ADDR_AUTO : cfg.phy_addr;
  phy_config.reset_gpio_num = cfg.reset;
  s_phy = new_phy(cfg.phy, phy_config);
  if (!s_phy) {
    stop();
    return s_error = "bad_phy";
  }
  esp_eth_config_t config = ETH_DEFAULT_CONFIG(s_mac, s_phy);
  esp_err_t e = esp_eth_driver_install(&config, &s_eth);
  if (e != ESP_OK) {
    // The install resets and reads the PHY: a wrong address, model or wiring
    // fails here.
    Log().printf("[eth] driver install failed: %s\n", esp_err_to_name(e));
    s_eth = nullptr;  // install frees nothing on failure; mac / phy still ours
    stop();
    return s_error = e == ESP_ERR_NO_MEM ? kNoMemory : "phy_not_found";
  }

  esp_netif_inherent_config_t base = ESP_NETIF_INHERENT_DEFAULT_ETH();
  s_ip_info.ip = addr(cfg.ip);
  s_ip_info.netmask = addr(cfg.netmask);
  s_ip_info.gw = addr(cfg.gateway);
  if (cfg.ip_mode == 2) {
    // The LED network's DHCP server: our address is static, leases go out to
    // the controllers.
    base.flags = (esp_netif_flags_t)(ESP_NETIF_DHCP_SERVER | ESP_NETIF_FLAG_AUTOUP);
    base.ip_info = &s_ip_info;
    base.get_ip_event = 0;
    base.lost_ip_event = 0;
  }
  esp_netif_config_t ncfg = {};
  ncfg.base = &base;
  ncfg.driver = nullptr;
  ncfg.stack = ESP_NETIF_NETSTACK_DEFAULT_ETH;
  s_netif = esp_netif_new(&ncfg);
  if (!s_netif) {
    stop();
    return s_error = "netif";
  }
  if (cfg.ip_mode == 1) {
    esp_netif_dhcpc_stop(s_netif);
    esp_netif_set_ip_info(s_netif, &s_ip_info);
  }
  s_glue = esp_eth_new_netif_glue(s_eth);
  if (!s_glue || esp_netif_attach(s_netif, s_glue) != ESP_OK) {
    stop();
    return s_error = "netif";
  }
  e = esp_eth_start(s_eth);
  if (e != ESP_OK) {
    Log().printf("[eth] start failed: %s\n", esp_err_to_name(e));
    stop();
    return s_error = e == ESP_ERR_NO_MEM ? kNoMemory : "emac_init";
  }
  static const char *const kModes[] = {"dhcp client", "static", "dhcp server"};
  Log().printf("[eth] up: phy %u addr %d mdc %d mdio %d rst %d clk %s, %s " IPSTR "\n", cfg.phy,
         cfg.phy_addr, cfg.mdc, cfg.mdio, cfg.reset, cfg.clock == 1 ? "out" : "in",
         kModes[cfg.ip_mode < 3 ? cfg.ip_mode : 0], IP2STR(&s_ip_info.ip));
  return nullptr;
}

// What must stay free beside Ethernet's reserve when it is switched on while the lamp runs.
size_t leave_free() { return kSharedHeapFloor + (s_stack_ready ? 0 : kEthSharedBytes); }

void retry(void *) {
  if (s_error != kNoMemory) return;  // applied, or changed, since
  if (!net_arena_ready(lm_arena::kEth) && !net_arena_eth_fits(leave_free())) {
    esp_timer_start_once(s_retry, kRetryUs);
    return;
  }
  Log().printf("[eth] memory came free: trying again\n");
  eth_p4_apply(s_last);
}

void retry_later() {
  if (!s_retry) {
    const esp_timer_create_args_t a = {.callback = retry, .arg = nullptr, .dispatch_method = ESP_TIMER_TASK,
                                       .name = "eth_retry", .skip_unhandled_events = true};
    if (esp_timer_create(&a, &s_retry) != ESP_OK) return;
  }
  esp_timer_stop(s_retry);  // an earlier config's
  esp_timer_start_once(s_retry, kRetryUs);
}

// Applies the newest config until none is waiting. Runs on the DDP sender's task
// (net_output.cpp: it has nothing to send while Ethernet changes, and its stack is
// already paid for), inside Ethernet's reserve; or, without that sender, on a task of
// its own that then ends.
void bring_up_loop() {
  for (;;) {
    xSemaphoreTake(s_pend_mu, portMAX_DELAY);
    if (!s_has_pending) {
      s_worker = false;
      xSemaphoreGive(s_pend_mu);
      return;
    }
    const NetoutEthConfig cfg = s_pending;
    s_has_pending = false;
    xSemaphoreGive(s_pend_mu);
    s_busy = true;
    xSemaphoreTake(s_mu, portMAX_DELAY);
    const int64_t t0 = esp_timer_get_time();
    apply_now(cfg);
    const int64_t ms = (esp_timer_get_time() - t0) / 1000;
    xSemaphoreGive(s_mu);
    s_busy = false;
    if (cfg.enabled) {
      char what[48];
      snprintf(what, sizeof what, "bring-up took %lld ms", (long long)ms);
      log_reserve(what);
    }
    if (s_error == kNoMemory) retry_later();
  }
}

void bring_up_task(void *) {
  bring_up_loop();
  vTaskDelete(nullptr);
}

// Held for a reader: false while a bring-up runs (Ethernet reads as down meanwhile). The
// short wait covers another reader holding it, and a bring-up that just started.
bool read_lock() { return s_mu && !s_busy && xSemaphoreTake(s_mu, pdMS_TO_TICKS(5)) == pdTRUE; }

}  // namespace

void eth_p4_hosted_bring_up(void) {
  NetArenaScope reserve(lm_arena::kEth);
  bring_up_loop();
}

void eth_p4_apply(const NetoutEthConfig &cfg) {
  if (!s_mu) {
    s_mu = xSemaphoreCreateMutex();
    s_pend_mu = xSemaphoreCreateMutex();
  }
  // lwIP's tcpip task, the default event loop and our handlers: made here, on the caller,
  // never inside Ethernet's reserve. Made by the bring-up task they were routed there for
  // life, and on Ethernet's first switch-on after a boot without it the reserve then refused
  // 5,980 B (the tcpip task's 4,608 B stack first; #1791's fault test). Once per boot.
  // Not when the reserve won't fit beside it: this memory is never given back.
  if (cfg.enabled && !s_stack_ready && (net_arena_ready(lm_arena::kEth) || net_arena_eth_fits(leave_free()))) {
    xSemaphoreTake(s_mu, portMAX_DELAY);
    ensure_stack();
    xSemaphoreGive(s_mu);
  }
  xSemaphoreTake(s_pend_mu, portMAX_DELAY);
  if (!cfg.enabled && !s_worker && !s_eth && !s_netif) {
    // Off and already off (the boot default): no task for it.
    s_error = "";
    xSemaphoreGive(s_pend_mu);
    return;
  }
  if (cfg.enabled && !net_arena_take_eth(leave_free())) {
    // Switched on after a boot without it, and the shared heap has no block that big left, or too little would be left beside it:
    // tried again every kRetryUs; the next restart takes it before the LED buffers.
    s_last = cfg;
    s_error = kNoMemory;
    xSemaphoreGive(s_pend_mu);
    Log().printf("[eth] not started: its reserve needs a %u B block of internal DMA memory and %u B beside it "
                 "(largest %u, free %u)\n",
                 (unsigned)kNetArenaEthBytes, (unsigned)leave_free(),
                 (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL), (unsigned)dma_free());
    retry_later();
    return;
  }
  s_pending = s_last = cfg;
  s_has_pending = true;
  s_error = "";
  bool start = !s_worker;
  if (start) s_worker = true;
  xSemaphoreGive(s_pend_mu);
  if (!start) return;
  // On the DDP sender's task when there is one (its 4 KB stack covers a bring-up, see
  // stack_bound_p4.json net_out): Ethernet's reserve then holds no task stack of its own.
  BaseType_t made = net_output_host_eth() ? pdPASS : pdFAIL;
  if (made != pdPASS) {
    // Without the sender (net_output_begin failed): a task of its own, above the loop task
    // (1) so a bring-up isn't starved by it; it mostly waits on the PHY. Made inside
    // Ethernet's reserve: its stack comes from there, and everything it allocates and every
    // task it makes (the EMAC's) stays there.
    TaskHandle_t task = nullptr;
    {
      NetArenaScope reserve(lm_arena::kEth);
      made = xTaskCreatePinnedToCore(bring_up_task, "eth_up", kTaskStack, nullptr, 2, &task, tskNO_AFFINITY);
    }
    if (made == pdPASS && net_arena_route_of(task) != lm_arena::kEth)
      Log().printf("[eth] bring-up task not on its reserve (route %d; %d routes, %u refused; caller %s)\n",
                   net_arena_route_of(task), net_arena_routes_used(), (unsigned)net_arena_routes_full(),
                   pcTaskGetName(nullptr));
  }
  if (made != pdPASS) {
    xSemaphoreTake(s_pend_mu, portMAX_DELAY);
    s_worker = false;
    s_has_pending = false;
    xSemaphoreGive(s_pend_mu);
    s_error = kNoMemory;
    Log().printf("[eth] no memory for the bring-up task\n");
    retry_later();
  }
}

int eth_p4_stop_for_restart(void) {
  return s_eth ? (int)esp_eth_stop(s_eth) : -1;
}

EventGroupHandle_t eth_p4_events(void) {
  static EventGroupHandle_t eg = xEventGroupCreate();  // thread-safe static init
  return eg;
}

// HITL: power the PHY down (BMCR bit 11) and back up with autonegotiation restarted (bits 12,
// 9). The driver sees the link go down and come back exactly as for a cable pulled and put
// back, which no rig can do by hand. Console "ETH PHY OFF" / "ETH PHY ON".
bool eth_p4_phy_power(bool on) {
  if (!s_eth) return false;
  uint32_t bmcr = 0;
  esp_eth_phy_reg_rw_data_t rw = {0, &bmcr};
  if (esp_eth_ioctl(s_eth, ETH_CMD_READ_PHY_REG, &rw) != ESP_OK) return false;
  bmcr = on ? ((bmcr & ~(1u << 11)) | (1u << 12) | (1u << 9)) : (bmcr | (1u << 11));
  return esp_eth_ioctl(s_eth, ETH_CMD_WRITE_PHY_REG, &rw) == ESP_OK;
}

void eth_p4_hold(const char *why) { s_error = why; }

void eth_p4_status(NetoutLinkStatus *st) {
  if (!st) return;
  memset(st, 0, sizeof *st);
  if (!read_lock()) {
    esp_read_mac(st->mac, ESP_MAC_ETH);
    return;
  }
  st->link_up = s_link ? 1 : 0;
  st->speed_mbps = s_link ? s_speed : 0;
  st->full_duplex = s_link && s_full_duplex ? 1 : 0;
  if (s_netif) {
    esp_netif_ip_info_t ip = {};
    if (esp_netif_get_ip_info(s_netif, &ip) == ESP_OK) {
      st->ip = eth_from_nbo32(ip.ip.addr);
      st->netmask = eth_from_nbo32(ip.netmask.addr);
      st->gateway = eth_from_nbo32(ip.gw.addr);
    }
  }
  if (s_eth) {
    esp_eth_ioctl(s_eth, ETH_CMD_G_MAC_ADDR, st->mac);
  } else {
    esp_read_mac(st->mac, ESP_MAC_ETH);
  }
  xSemaphoreGive(s_mu);
}

const char *eth_p4_error(void) { return s_error; }

uint32_t eth_p4_ip_nbo(void) {
  if (!read_lock()) return 0;
  esp_netif_ip_info_t ip = {};
  const bool ok = s_netif && esp_netif_get_ip_info(s_netif, &ip) == ESP_OK;
  xSemaphoreGive(s_mu);
  return ok ? ip.ip.addr : 0;
}

bool eth_p4_ready(void) { return s_link && eth_p4_ip_nbo() != 0; }

void eth_p4_send_diag(uint32_t dst_nbo, char *buf, size_t cap) {
  if (cap == 0) return;
  buf[0] = 0;
  if (!read_lock()) return;
  esp_netif_ip_info_t ip = {};
  struct netif *nif = s_netif ? static_cast<struct netif *>(esp_netif_get_netif_impl(s_netif)) : nullptr;
  const bool ok = nif && esp_netif_get_ip_info(s_netif, &ip) == ESP_OK;
  xSemaphoreGive(s_mu);
  int arp = -1;  // -1 unknown, 0 not in the table (or still pending), 1 resolved
  uint32_t hop = 0;
  if (ok) {
    const bool onlink = ((dst_nbo ^ ip.ip.addr) & ip.netmask.addr) == 0;
    hop = onlink ? dst_nbo : ip.gw.addr;
    // The ARP table is lwIP's: look it up on lwIP's own thread (tcpip_callback), waiting at
    // most 50 ms. The query lives in a static so a late answer writes nowhere it shouldn't
    // (one caller: the DDP sender task, rate-limited).
    static struct Q {
      struct netif *nif;
      ip4_addr_t want;
      volatile int arp;
      SemaphoreHandle_t done;
    } q = {};
    if (q.done == nullptr) q.done = xSemaphoreCreateBinary();
    q.nif = nif;
    q.want.addr = hop;
    q.arp = -1;
    if (q.done) xSemaphoreTake(q.done, 0);  // a late answer to an earlier query
    if (q.done && tcpip_callback(
                      [](void *) {
                        struct eth_addr *mac = nullptr;
                        const ip4_addr_t *got = nullptr;
                        q.arp = etharp_find_addr(q.nif, &q.want, &mac, &got) >= 0 ? 1 : 0;
                        xSemaphoreGive(q.done);
                      },
                      nullptr) == ERR_OK &&
        xSemaphoreTake(q.done, pdMS_TO_TICKS(50)) == pdTRUE) {
      arp = q.arp;
    }
  }
  int n = snprintf(buf, cap, "hop %u.%u.%u.%u arp %s, heap %u B (largest %u)", (unsigned)(hop & 0xff),
                   (unsigned)(hop >> 8 & 0xff), (unsigned)(hop >> 16 & 0xff), (unsigned)(hop >> 24),
                   arp == 1 ? "resolved" : arp == 0 ? "UNRESOLVED" : "?",
                   (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT),
                   (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
#if MEMP_STATS
  if (n > 0 && (size_t)n < cap) {
    const struct stats_mem *pb = lwip_stats.memp[MEMP_PBUF_POOL];
    n += snprintf(buf + n, cap - n, ", pbuf_pool %u/%u err %u", pb ? (unsigned)pb->used : 0u,
                  pb ? (unsigned)pb->avail : 0u, pb ? (unsigned)pb->err : 0u);
  }
#if ARP_QUEUEING
  if (n > 0 && (size_t)n < cap) {
    const struct stats_mem *aq = lwip_stats.memp[MEMP_ARP_QUEUE];
    snprintf(buf + n, cap - n, ", arp_queue %u/%u err %u", aq ? (unsigned)aq->used : 0u, aq ? (unsigned)aq->avail : 0u,
             aq ? (unsigned)aq->err : 0u);
  }
#endif
#else
  if (n > 0 && (size_t)n < cap) snprintf(buf + n, cap - n, ", lwIP pool stats not compiled in");
#endif
}
