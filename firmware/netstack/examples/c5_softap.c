// c5_softap — a TEST PEER for the netstack C5 port's M5 (docs/design/netstack-c5-port.md):
// a vendor-stack WPA2 access point on a 5 GHz channel, run on a second rig-4 C5 so the
// station under test (c5_sta_probe on our rings) has a 5 GHz AP to join without a change
// to the rig host. Never a product image.
//
//   - waits for `APCFG <ssid hex> <psk hex> <channel> <gtk rekey s>` on the console
//     (the harness generates the PSK per run; it is never printed);
//   - starts the AP (WPA2-PSK/CCMP, no PMF required, DHCP server, lwIP answers ARP and
//     ping) and prints `AP UP ch=<n> mac=<bssid>`;
//   - counts the UDP datagrams the station sends to port 9000, by the ACK-study block number
//     in their first byte: what the AP's stack received, the counterpart of the rig AP's
//     rx_packets (one receive socket: lwIP allows 10);
//   - broadcasts one UDP datagram a second (port 9999), so the station has group-addressed
//     traffic to decrypt after a group rekey;
//   - on `DUMP` prints `APRX port=<p> n=<count>` lines, the station's RSSI at the AP
//     (`APSTA`) and `APDUMP END`.
#include <inttypes.h>
#include <stdlib.h>
#include <stdio.h>
#include <errno.h>
#include <string.h>

#include "esp_event.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_rom_uart.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/usb_serial_jtag_ll.h"
#include "lwip/sockets.h"
#include "nvs_flash.h"

#define PORT0 9000
#define NBLOCKS 16

static char g_line[300];
static int g_n;
static bool read_line(void) {
    uint8_t c;
    for (;;) {
        bool got = usb_serial_jtag_ll_read_rxfifo(&c, 1) == 1 || esp_rom_output_rx_one_char(&c) == 0;
        if (!got) return false;
        if (c == '\n' || c == '\r') {
            if (!g_n) continue;
            g_line[g_n] = 0;
            g_n = 0;
            return true;
        }
        if (g_n < (int)sizeof g_line - 1) g_line[g_n++] = (char)c;
    }
}

static int unhex(const char *s, uint8_t *out, int cap) {
    int n = 0;
    while (s[0] && s[1] && s[0] != ' ' && n < cap) {
        int v = 0;
        for (int k = 0; k < 2; k++) {
            char ch = s[k];
            v = v * 16 + (ch >= '0' && ch <= '9' ? ch - '0' : (ch | 0x20) - 'a' + 10);
        }
        out[n++] = (uint8_t)v;
        s += 2;
    }
    return n;
}

static volatile uint32_t g_rx[NBLOCKS];
static esp_netif_t *g_ap_netif;
static volatile uint32_t g_joins, g_leaves, g_bc_ok, g_bc_err;
static volatile int g_bc_errno;

static void udp_task(void *arg) {
    (void)arg;
    int rx = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(PORT0)};
    bind(rx, (struct sockaddr *)&a, sizeof a);
    static uint8_t buf[256];
    int bc = socket(AF_INET, SOCK_DGRAM, 0);
    int on = 1;
    setsockopt(bc, SOL_SOCKET, SO_BROADCAST, &on, sizeof on);
    struct sockaddr_in to = {.sin_family = AF_INET, .sin_port = htons(9999)};
    int64_t last_bc = 0;
    for (;;) {
        if (esp_timer_get_time() - last_bc > 1000000) {
            // The subnet broadcast, read each time: the AP netif gets its address after
            // this task starts, and lwIP has no route for 255.255.255.255 without one.
            esp_netif_ip_info_t ip;
            esp_netif_get_ip_info(g_ap_netif, &ip);
            to.sin_addr.s_addr = ip.ip.addr | ~ip.netmask.addr;
            if (ip.ip.addr && sendto(bc, "m5-group", 8, 0, (struct sockaddr *)&to, sizeof to) == 8)
                g_bc_ok++;
            else {
                g_bc_err++;
                g_bc_errno = errno;
            }
            last_bc = esp_timer_get_time();
        }
        fd_set rs;
        FD_ZERO(&rs);
        FD_SET(rx, &rs);
        struct timeval tv = {.tv_sec = 1};
        if (select(rx + 1, &rs, NULL, NULL, &tv) <= 0) continue;
        if (recv(rx, buf, sizeof buf, 0) > 0 && buf[0] < NBLOCKS) g_rx[buf[0]]++;
    }
}

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data) {
    (void)arg;
    (void)base;
    (void)data;
    if (id == WIFI_EVENT_AP_STACONNECTED) {
        g_joins++;
        printf("AP station joined\n");
    } else if (id == WIFI_EVENT_AP_STADISCONNECTED) {
        g_leaves++;
        wifi_event_ap_stadisconnected_t *d = data;
        printf("AP station left reason=%d\n", d->reason);
    }
}

void app_main(void) {
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    printf("\nc5_softap: M5 test peer (vendor 5 GHz AP)\n");
    uint8_t ssid[33] = {0}, psk[64] = {0};
    int sl = 0, pl = 0, ch = 0, rekey = 0;
    int64_t t0 = esp_timer_get_time(), last = -2000000;
    while (esp_timer_get_time() - t0 < 30000000) {
        if (esp_timer_get_time() - last > 1000000) {
            printf("NEED_APCFG\n");
            last = esp_timer_get_time();
        }
        if (read_line() && !strncmp(g_line, "APCFG ", 6)) {
            char *a = g_line + 6, *b = strchr(a, ' ');
            char *c = b ? strchr(b + 1, ' ') : NULL;
            char *d = c ? strchr(c + 1, ' ') : NULL;
            if (!d) continue;
            sl = unhex(a, ssid, 32);
            pl = unhex(b + 1, psk, 63);
            ch = atoi(c + 1);
            rekey = atoi(d + 1);
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
    if (sl <= 0 || pl < 8 || ch <= 14) {
        printf("AP FAIL no or bad APCFG\n");
        for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    g_ap_netif = esp_netif_create_default_wifi_ap();
    esp_netif_set_default_netif(g_ap_netif);
    wifi_init_config_t wc = WIFI_INIT_CONFIG_DEFAULT();
    wc.nvs_enable = 0;
    ESP_ERROR_CHECK(esp_wifi_init(&wc));
    esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL);
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
    ESP_ERROR_CHECK(esp_wifi_set_country_code("US", false));
    wifi_config_t cfg = {0};
    memcpy(cfg.ap.ssid, ssid, sl);
    cfg.ap.ssid_len = sl;
    memcpy(cfg.ap.password, psk, pl);
    cfg.ap.channel = ch;
    cfg.ap.authmode = WIFI_AUTH_WPA2_PSK;
    cfg.ap.pairwise_cipher = WIFI_CIPHER_TYPE_CCMP;
    cfg.ap.max_connection = 2;
    cfg.ap.beacon_interval = 100;
    cfg.ap.pmf_cfg.required = false;
    cfg.ap.gtk_rekey_interval = rekey;
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &cfg));
    ESP_ERROR_CHECK(esp_wifi_start());
    esp_wifi_set_ps(WIFI_PS_NONE);
    uint8_t mac[6];
    esp_wifi_get_mac(WIFI_IF_AP, mac);
    xTaskCreate(udp_task, "udp", 4096, NULL, 5, NULL);
    uint8_t pch;
    wifi_second_chan_t sc;
    esp_wifi_get_channel(&pch, &sc);
    printf("AP UP ch=%u mac=" MACSTR " rekey_s=%d\n", pch, MAC2STR(mac), rekey);

    for (;;) {
        if (read_line() && !strcmp(g_line, "DUMP")) {
            for (int i = 0; i < NBLOCKS; i++)
                if (g_rx[i]) printf("APRX port=%d n=%" PRIu32 "\n", PORT0 + i, g_rx[i]);
            wifi_sta_list_t l;
            if (esp_wifi_ap_get_sta_list(&l) == ESP_OK)
                for (int i = 0; i < l.num; i++)
                    printf("APSTA mac=" MACSTR " rssi=%d\n", MAC2STR(l.sta[i].mac), l.sta[i].rssi);
            printf("APDUMP joins=%" PRIu32 " leaves=%" PRIu32 " bcast_ok=%" PRIu32
                   " bcast_err=%" PRIu32 " errno=%d END\n",
                   g_joins, g_leaves, g_bc_ok, g_bc_err, g_bc_errno);
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}
