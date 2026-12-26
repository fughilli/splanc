// c5_sta_probe — netstack ESP32-C5 port, milestone M3 (docs/design/netstack-c5-port.md):
// join the rig's WPA2-PSK access point as a station on OUR MAC rings, and measure the
// ACK rate against signal strength.
//
//   1. AES: the FIPS-197 vector through ccmp::Aes128, which on a C5 build is the hardware
//      AES block with the C5's PCR clock/reset words;
//   2. credentials: the harness answers our `NEED_CREDS` line on the console with
//      `CREDS <ssid hex> <psk hex>` (never printed back); the PMK is derived in steps;
//   3. vendor bring-up and scan for that SSID (BSSID, channel, RSSI), then HIJACK: the
//      vendor's MAC interrupt detached, RX on our ring, TX from our ring;
//   4. JOIN: deauth (a stale association from the last boot), open auth, association
//      (RSN: CCMP/CCMP/PSK, WMM), the 4-way handshake to keys installed;
//   5. CCMP both ways: DHCP (DISCOVER/OFFER/REQUEST/ACK; the server's replies are
//      broadcast, so they come under the group key), ARP for the server (pairwise), five
//      pings to the server (pairwise both ways);
//   6. ACK STUDY: 40 encrypted UDP frames to the server per TX rate, one attempt each.
//      Before each rate and after the last, `SYNC <tag>` lets the harness read the AP's
//      own counters for our station (signal of our frames at the AP, packets it got);
//      with those, a frame the AP received but whose ACK we missed is told apart from a
//      frame the AP never received;
//   7. every transmit attempt of the run (join included) is binned by the AP's signal at
//      our receiver at that moment (`ACKBIN`), one line per 2 dB.
//
// Prints `M3 RESULT ...` and `M3 VERDICT PASS|FAIL ...`; //pi/hitl/harness:netstack_c5_sta
// asserts on them. Plain ESP-IDF (`app_main`).
#include <inttypes.h>
#include <stdbool.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#include "esp_event.h"
#include "esp_mac.h"
#include "esp_random.h"
#include "esp_rom_sys.h"
#include "esp_rom_uart.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "sdkconfig.h"
#ifndef PROBE_HOOKS
#include "hal/usb_serial_jtag_ll.h"
#else
// The C6 build (c5_sta_probe_c6.cpp, Arduino) routes the console through Serial: the same
// probe then runs on a C6 as the control for the C5's numbers.
int probe_printf(const char *fmt, ...);
int probe_getc(void);
#define printf probe_printf
#endif

// ---- Rust side (c5_sta_ffi.rs) ----------------------------------------------------------
uint32_t ns5_rx_handover(void);
uint32_t ns5_rx_take(uint8_t *out, uint32_t cap);
int32_t ns5_tx_send(const uint8_t *frame, uint32_t len, uint32_t rate, uint32_t ack);
uint32_t ns5_tx_state(void);
uint32_t ns5_tx_set_pwr(uint32_t pwr);
uint32_t ns5_tx_pmd(void);
uint32_t ns5_rd(uint32_t addr);
void ns5_pmk_begin(const uint8_t *ssid, uint32_t sl, const uint8_t *pass, uint32_t pl);
uint32_t ns5_pmk_step(uint32_t chunk);
uint32_t ns5_sta_init(const uint8_t *ap, const uint8_t *own, const uint8_t *snonce);
uint32_t ns5_sta_eapol(const uint8_t *e, uint32_t len, uint8_t *out, uint32_t cap);
uint32_t ns5_sta_connected(void);
uint32_t ns5_sta_gtk_len(void);
uint32_t ns5_sta_encrypt(const uint8_t *hdr, uint32_t hl, const uint8_t *p, uint32_t pl,
                         uint8_t *out, uint32_t cap);
uint32_t ns5_sta_decrypt(const uint8_t *f, uint32_t fl, uint8_t *out, uint32_t cap);
uint32_t ns5_aes_selftest(void);

#define WIFI_MAC_INTR_MAP 0x60010000u
#define CRYPTO_CTRL0 0x600A4800u  // hal_crypto_init/disable: same on C5 and C6
// The RX vector in front of the MPDU, and where its sig_len (MPDU + FCS) and rx_state sit.
#if CONFIG_IDF_TARGET_ESP32C5
#define PCR_AES_CONF 0x600960CCu
#define VEC 64  // M1
#define SIGLEN_OFF 56
#define RXSTATE_OFF 60
#define CHIP "esp32c5"
#else
#define PCR_AES_CONF 0x600960C8u
#define VEC 92  // p2p::RxVector
#define SIGLEN_OFF 84
#define RXSTATE_OFF 88
#define CHIP "esp32c6"
#endif
#define BUF_CAP 1700
#define TX_DONE_MS 30
#define JOIN_TRIES 8     // attempts per join frame until ACKed
#define STUDY_N 40       // frames per rate in the ACK study
#define RSSI_LO (-100)   // ACKBIN range, 2 dB bins
#define NBIN 40

static inline int64_t now_us(void) { return esp_timer_get_time(); }
static inline int64_t now_ms(void) { return esp_timer_get_time() / 1000; }

static uint8_t g_own[6], g_bssid[6], g_gw_mac[6];
static int g_ch;
static char g_ssid[33];
static uint8_t g_psk[64];
static int g_ssid_len, g_psk_len;
// M5: `CREDS <ssid> <psk> 5 <hold s>` joins on 5 GHz (OFDM only, so every frame of ours
// goes at 6 Mb/s) and then stays associated up to <hold s> for the AP's group rekey.
static bool g_band5;
static int g_hold_s;
static uint8_t g_rate;  // join/data TX rate code: 1 Mb/s (0x00) or, on 5 GHz, 6 Mb/s (0x0B)
static uint16_t g_seq;
static uint8_t g_rx[BUF_CAP], g_pt[BUF_CAP], g_tx[BUF_CAP], g_enc[BUF_CAP];

// ---- console input (credentials, SYNC) ---------------------------------------------------
// The board's console port is the USB-Serial-JTAG (secondary console, output only in the
// SDK config); read its RX FIFO directly. UART0 is polled too, for a board on a bridge.
static char g_line[300];
static int g_line_n;
static bool read_line(void) {
    uint8_t c;
    for (;;) {
        bool got = false;
#ifdef PROBE_HOOKS
        int ch = probe_getc();
        if (ch >= 0) {
            c = (uint8_t)ch;
            got = true;
        }
#else
        if (usb_serial_jtag_ll_read_rxfifo(&c, 1) == 1) got = true;
        else if (esp_rom_output_rx_one_char(&c) == 0) got = true;
#endif
        if (!got) return false;
        if (c == '\n' || c == '\r') {
            if (g_line_n == 0) continue;
            g_line[g_line_n] = 0;
            g_line_n = 0;
            return true;
        }
        if (g_line_n < (int)sizeof g_line - 1) g_line[g_line_n++] = (char)c;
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

static bool get_creds(void) {
    int64_t t0 = now_ms(), last = -2000;
    while (now_ms() - t0 < 30000) {
        if (now_ms() - last >= 1000) {
            printf("NEED_CREDS\n");
            last = now_ms();
        }
        if (read_line() && !strncmp(g_line, "CREDS ", 6)) {
            const char *a = g_line + 6;
            const char *b = strchr(a, ' ');
            if (!b) continue;
            g_ssid_len = unhex(a, (uint8_t *)g_ssid, 32);
            g_ssid[g_ssid_len] = 0;
            g_psk_len = unhex(b + 1, g_psk, 63);
            const char *c = strchr(b + 1, ' ');
            if (c) {
                g_band5 = atoi(c + 1) == 5;
                const char *d = strchr(c + 1, ' ');
                if (d) g_hold_s = atoi(d + 1);
            }
            g_rate = g_band5 ? 0x0B : 0x00;
            return g_ssid_len > 0 && g_psk_len >= 8;
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
    return false;
}

static void pump(uint32_t ms);

// `SYNC <tag> ...` then wait (pumping RX) for `GO <tag>`; false after 60 s.
static bool sync_point(const char *tag, const char *extra) {
    printf("SYNC %s %s\n", tag, extra);
    int64_t t0 = now_ms();
    while (now_ms() - t0 < 60000) {
        if (read_line() && !strncmp(g_line, "GO ", 3) && !strcmp(g_line + 3, tag)) return true;
        pump(20);
    }
    printf("SYNC %s: no GO in 60 s\n", tag);
    return false;
}

// ---- RX ---------------------------------------------------------------------------------
static int32_t g_ap_rssi_sum[8];
static int g_ap_rssi_n, g_ap_rssi_i;
static int32_t g_ap_frames, g_ap_rssi_tot;
static int g_ap_rssi_min = 0, g_ap_rssi_max = -128;
static int ap_rssi(void) {
    if (!g_ap_rssi_n) return -127;
    int32_t s = 0;
    for (int i = 0; i < g_ap_rssi_n; i++) s += g_ap_rssi_sum[i];
    return (int)(s / g_ap_rssi_n);
}

// Join + data state, driven by the dispatcher.
static volatile int g_auth_status = -1, g_assoc_status = -1, g_deauth_reason = -1;
static uint32_t g_eapol_in, g_eapol_out, g_keys, g_rekeys, g_dec_fail, g_dec_ok, g_dec_group;
static uint32_t g_grp_after;
static uint32_t g_rssi_odd;  // frames from the AP whose RSSI byte is not a signal level
static uint32_t g_grp_rx, g_grp_prot;  // group-addressed data from the AP: all / protected  // group-addressed frames decrypted after the rekey (M5)
static uint8_t g_ip[4], g_srv[4], g_mask[4];
static volatile int g_dhcp_type;  // 2 OFFER, 5 ACK, 6 NAK
static uint8_t g_offer_ip[4], g_offer_srv[4];
static uint32_t g_xid;
static volatile bool g_have_gw;
static volatile uint32_t g_pong, g_arp_replied;
static uint16_t g_last_seq_mgmt = 0xffff, g_last_seq_data = 0xffff;

static bool send_frame(const uint8_t *f, uint32_t len, uint8_t rate, int tries, int *attempts);
static bool send_data(const uint8_t *da, const uint8_t *payload, uint32_t plen, int tries);

static void on_eapol(const uint8_t *e, uint32_t len, bool protected_) {
    g_eapol_in++;
    static uint8_t reply[200];
    uint32_t r = ns5_sta_eapol(e, len, reply, sizeof reply);
    uint32_t code = r >> 16, n = r & 0xffff;
    printf("EAPOL in len=%" PRIu32 " protected=%d -> code=%" PRIu32 " reply=%" PRIu32 "\n", len,
           protected_, code, n);
    if (!code || !n) return;
    // LLC/SNAP + 802.1X. Before the keys: a plain data frame; after (a group rekey): CCMP.
    static uint8_t p[220];
    const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x88, 0x8e};
    memcpy(p, llc, 8);
    memcpy(p + 8, reply, n);
    if (protected_) {
        if (send_data(g_bssid, p, 8 + n, JOIN_TRIES)) g_rekeys++;
        g_eapol_out++;
        return;
    }
    uint32_t k = 0;
    g_tx[k++] = 0x08;
    g_tx[k++] = 0x01;  // data, ToDS
    g_tx[k++] = 0;
    g_tx[k++] = 0;
    memcpy(g_tx + k, g_bssid, 6);
    memcpy(g_tx + k + 6, g_own, 6);
    memcpy(g_tx + k + 12, g_bssid, 6);
    k += 18;
    uint16_t sc = (uint16_t)(g_seq++ << 4);
    g_tx[k++] = sc & 0xff;
    g_tx[k++] = sc >> 8;
    memcpy(g_tx + k, p, 8 + n);
    k += 8 + n;
    int att;
    send_frame(g_tx, k, g_rate, JOIN_TRIES, &att);
    g_eapol_out++;
    if (code == 2) g_keys = 1;
}

static uint16_t csum(const uint8_t *d, int len) {
    uint32_t s = 0;
    for (int i = 0; i + 1 < len; i += 2) s += (d[i] << 8) | d[i + 1];
    if (len & 1) s += d[len - 1] << 8;
    while (s >> 16) s = (s & 0xffff) + (s >> 16);
    return ~s & 0xffff;
}

static void on_dhcp(const uint8_t *b, uint32_t len) {
    if (len < 240 || b[0] != 2) return;
    uint32_t xid = ((uint32_t)b[4] << 24) | (b[5] << 16) | (b[6] << 8) | b[7];
    if (xid != g_xid || memcmp(b + 28, g_own, 6)) return;
    int type = 0;
    uint8_t srv[4] = {0}, mask[4] = {0};
    for (uint32_t i = 240; i + 1 < len && b[i] != 255;) {
        uint8_t o = b[i], l = b[i + 1];
        if (o == 0) {
            i++;
            continue;
        }
        if (i + 2 + l > len) break;
        if (o == 53 && l == 1) type = b[i + 2];
        if (o == 54 && l == 4) memcpy(srv, b + i + 2, 4);
        if (o == 1 && l == 4) memcpy(mask, b + i + 2, 4);
        i += 2u + l;
    }
    if (type == 2) {
        memcpy(g_offer_ip, b + 16, 4);
        memcpy(g_offer_srv, srv, 4);
    } else if (type == 5) {
        memcpy(g_ip, b + 16, 4);
        memcpy(g_srv, srv, 4);
        memcpy(g_mask, mask, 4);
    }
    g_dhcp_type = type;
}

static void on_l2(const uint8_t *src_mac, const uint8_t *p, uint32_t len, bool protected_,
                  bool group) {
    if (len < 8 || p[0] != 0xaa || p[1] != 0xaa) return;
    uint16_t et = (uint16_t)((p[6] << 8) | p[7]);
    const uint8_t *l3 = p + 8;
    uint32_t l3n = len - 8;
    if (et == 0x888e) {
        on_eapol(l3, l3n, protected_);
    } else if (et == 0x0806 && l3n >= 28) {
        uint16_t op = (uint16_t)((l3[6] << 8) | l3[7]);
        if (op == 2 && g_ip[0] && !memcmp(l3 + 14, g_srv, 4)) {
            memcpy(g_gw_mac, l3 + 8, 6);
            g_have_gw = true;
        } else if (op == 1 && g_ip[0] && !memcmp(l3 + 24, g_ip, 4)) {
            // Who-has our IP: answer (unicast, pairwise key).
            static uint8_t a[36];
            const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x06};
            memcpy(a, llc, 8);
            const uint8_t hdr[] = {0, 1, 8, 0, 6, 4, 0, 2};
            memcpy(a + 8, hdr, 8);
            memcpy(a + 16, g_own, 6);
            memcpy(a + 22, g_ip, 4);
            memcpy(a + 26, l3 + 8, 6);
            memcpy(a + 32, l3 + 14, 4);
            send_data(l3 + 8, a, 36, JOIN_TRIES);
            g_arp_replied++;
        }
    } else if (et == 0x0800 && l3n >= 28) {
        uint32_t ihl = (l3[0] & 0xf) * 4u;
        if (l3[9] == 17 && l3n >= ihl + 8) {
            const uint8_t *u = l3 + ihl;
            if (u[0] == 0 && u[1] == 67 && u[2] == 0 && u[3] == 68) {
                if (!g_have_gw) memcpy(g_gw_mac, src_mac, 6);
                on_dhcp(u + 8, l3n - ihl - 8);
            }
        } else if (l3[9] == 1 && l3n >= ihl + 8 && l3[ihl] == 0 && g_ip[0] &&
                   !memcmp(l3 + 16, g_ip, 4)) {
            g_pong++;
        }
    }
    (void)group;
}

// Diagnostics: frames from the AP addressed to us, as the RX vector saw them.
static uint32_t g_tous_ok, g_tous_bad, g_tous_nomatch, g_tous_logged;
static bool g_trace_rx;
static void trace_to_us(void) {
    const uint8_t *f = g_rx + VEC;
    if (memcmp(f + 4, g_own, 6) || memcmp(f + 10, g_bssid, 6)) return;
    bool bad = g_rx[RXSTATE_OFF] != 0, match = (g_rx[3] >> 4) & 1;
    if (bad) g_tous_bad++;
    else g_tous_ok++;
    if (!match) g_tous_nomatch++;
    if (g_trace_rx && g_tous_logged < 40) {
        g_tous_logged++;
        uint32_t sig = (g_rx[SIGLEN_OFF] | (g_rx[SIGLEN_OFF + 1] << 8)) & 0x3fff;
        printf("RXTOUS fc=%02x%02x len=%" PRIu32 " rssi=%d rate=%u state=%u match=%x fmt=%u "
               "seq=%u\n",
               f[0], f[1], sig, (int8_t)g_rx[0], g_rx[1] & 0x1f, g_rx[RXSTATE_OFF], g_rx[3] >> 4,
               g_rx[39] & 0xf, (unsigned)((f[22] | (f[23] << 8)) >> 4));
    }
}

static void dispatch(uint32_t dlen) {
    trace_to_us();
    if (g_rx[RXSTATE_OFF] != 0) return;  // rx_state: FCS/PHY error
    uint32_t sig = (g_rx[SIGLEN_OFF] | (g_rx[SIGLEN_OFF + 1] << 8)) & 0x3fff;
    if (sig < 4 + 24 || sig - 4 + VEC > BUF_CAP) return;
    uint32_t flen = sig - 4;
    (void)dlen;
    const uint8_t *f = g_rx + VEC;
    int rssi = (int8_t)g_rx[0];
    bool from_ap = !memcmp(f + 10, g_bssid, 6);
    if (from_ap && (rssi >= 0 || rssi < -110)) {
        // Not a signal level: seen on 5 GHz now and then (M5). Logged, kept out of the stats.
        if (g_rssi_odd++ < 6)
            printf("RSSI_ODD rssi=%d fmt=%u rate=%u fc=%02x%02x len=%" PRIu32
                   " v=%02x%02x%02x%02x\n",
                   rssi, g_rx[39] & 0xf, g_rx[1] & 0x1f, f[0], f[1], flen, g_rx[0], g_rx[1],
                   g_rx[2], g_rx[3]);
    } else if (from_ap) {
        g_ap_rssi_sum[g_ap_rssi_i] = rssi;
        g_ap_rssi_i = (g_ap_rssi_i + 1) & 7;
        if (g_ap_rssi_n < 8) g_ap_rssi_n++;
        g_ap_frames++;
        g_ap_rssi_tot += rssi;
        if (rssi < g_ap_rssi_min) g_ap_rssi_min = rssi;
        if (rssi > g_ap_rssi_max) g_ap_rssi_max = rssi;
    } else {
        return;
    }
    bool to_us = !memcmp(f + 4, g_own, 6);
    bool group = f[4] & 1;
    uint8_t type = f[0] & 0x0c, st = f[0] & 0xf0;
    uint16_t seq = (uint16_t)((f[22] | (f[23] << 8)) >> 4);
    bool retry = f[1] & 0x08;
    if (type == 0x00 && to_us) {
        if (retry && seq == g_last_seq_mgmt) return;
        g_last_seq_mgmt = seq;
        const uint8_t *b = f + 24;
        if (st == 0xb0 && flen >= 30) {
            g_auth_status = b[4] | (b[5] << 8);
        } else if (st == 0x10 && flen >= 30) {
            g_assoc_status = b[2] | (b[3] << 8);
        } else if ((st == 0xc0 || st == 0xa0) && flen >= 26) {
            g_deauth_reason = b[0] | (b[1] << 8);
            printf("%s from AP reason=%d\n", st == 0xc0 ? "DEAUTH" : "DISASSOC", g_deauth_reason);
        }
    } else if (type == 0x08 && (to_us || group) && (f[1] & 0x03) == 0x02) {
        if (group) {
            g_grp_rx++;
            if (f[1] & 0x40) g_grp_prot++;
        }
        if (to_us) {
            if (retry && seq == g_last_seq_data) return;
            g_last_seq_data = seq;
        }
        uint32_t hl = (st & 0x80) ? 26 : 24;
        if ((st & 0x40) || flen <= hl) return;  // null / no data
        const uint8_t *sa = f + 16;
        if (f[1] & 0x40) {
            if (!ns5_sta_connected()) return;
            uint32_t n = 0;
            for (uint32_t trim = 0; trim <= 4 && !n; trim += 4)
                if (flen > trim + hl + 16) n = ns5_sta_decrypt(f, flen - trim, g_pt, sizeof g_pt);
            if (!n) {
                g_dec_fail++;
                return;
            }
            g_dec_ok++;
            if (group) g_dec_group++;
            on_l2(sa, g_pt, n, true, group);
        } else if (to_us) {
            on_l2(sa, f + hl, flen - hl, false, false);
        }
    }
}

// Drain the RX ring, then keep polling for `ms`. Only called from the top level: the
// dispatcher transmits (EAPOL, ARP replies) but never pumps, so it never re-enters.
static void pump(uint32_t ms) {
    int64_t end = now_us() + (int64_t)ms * 1000;
    for (;;) {
        uint32_t len = ns5_rx_take(g_rx, BUF_CAP);
        if (len) {
            dispatch(len);
            continue;
        }
        if (now_us() >= end) return;
        vTaskDelay(1);
    }
}

// ---- TX ---------------------------------------------------------------------------------
static uint32_t g_bin_sent[NBIN], g_bin_ack[NBIN];
static uint32_t g_tx_attempts, g_tx_acked, g_tx_other;
static void bin_add(int rssi, bool acked) {
    int b = (rssi - RSSI_LO) / 2;
    if (b < 0) b = 0;
    if (b >= NBIN) b = NBIN - 1;
    g_bin_sent[b]++;
    if (acked) g_bin_ack[b]++;
}

// One transmit attempt: 0 ACKed, 5 ACK timeout, other = PMD status, -1 never completed.
// g_last_us: arm -> completed; g_last_pmd: the PMD word of that attempt.
static uint32_t g_last_us, g_last_pmd;
static int attempt(const uint8_t *f, uint32_t len, uint8_t rate) {
    int64_t t0 = now_us();
    while ((ns5_tx_state() & 2) && now_us() - t0 < TX_DONE_MS * 1000) {
    }
    t0 = now_us();
    g_last_us = 0;
    g_last_pmd = 0;
    if (ns5_tx_send(f, len, rate, 1) < 0) return -1;
    while (now_us() - t0 < TX_DONE_MS * 1000)
        if (ns5_tx_state() & 1) {
            g_last_us = (uint32_t)(now_us() - t0);
            g_last_pmd = ns5_tx_pmd();
            return (int)((g_last_pmd >> 12) & 0xf);
        }
    return -1;
}

// Unicast `f` with up to `tries` attempts (Retry bit set on resends; it is masked out of
// the CCMP AAD, so a protected frame is resent as is). Every attempt is binned. Never
// pumps RX (the dispatcher calls it).
static bool send_frame(const uint8_t *f, uint32_t len, uint8_t rate, int tries, int *attempts) {
    static uint8_t b[BUF_CAP];
    memcpy(b, f, len);
    for (int i = 0; i < tries; i++) {
        if (i) b[1] |= 0x08;
        int st = attempt(b, len, rate);
        int rs = ap_rssi();
        g_tx_attempts++;
        bin_add(rs, st == 0);
        if (st == 0) {
            g_tx_acked++;
            *attempts = i + 1;
            return true;
        }
        if (st != 5) g_tx_other++;
    }
    *attempts = tries;
    return false;
}

static uint32_t mgmt_hdr(uint8_t *f, uint8_t fc) {
    uint32_t n = 0;
    f[n++] = fc;
    f[n++] = 0;
    f[n++] = 0;
    f[n++] = 0;
    memcpy(f + n, g_bssid, 6);
    memcpy(f + n + 6, g_own, 6);
    memcpy(f + n + 12, g_bssid, 6);
    n += 18;
    uint16_t sc = (uint16_t)(g_seq++ << 4);
    f[n++] = sc & 0xff;
    f[n++] = sc >> 8;
    return n;
}

// A CCMP-protected QoS data frame (TID 0) to `da` through the AP.
static bool send_data(const uint8_t *da, const uint8_t *payload, uint32_t plen, int tries) {
    uint8_t h[26] = {0x88, 0x41, 0, 0};
    memcpy(h + 4, g_bssid, 6);
    memcpy(h + 10, g_own, 6);
    memcpy(h + 16, da, 6);
    uint16_t sc = (uint16_t)(g_seq++ << 4);
    h[22] = sc & 0xff;
    h[23] = sc >> 8;
    h[24] = h[25] = 0;
    uint32_t n = ns5_sta_encrypt(h, 26, payload, plen, g_enc, sizeof g_enc);
    if (!n) return false;
    int att;
    return send_frame(g_enc, n, g_rate, tries, &att);
}

// ---- IP payloads (LLC/SNAP + IPv4) --------------------------------------------------------
static uint32_t ipv4(uint8_t *p, uint8_t proto, const uint8_t *src, const uint8_t *dst,
                     const uint8_t *body, uint32_t bl) {
    const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x00};
    memcpy(p, llc, 8);
    uint8_t *ip = p + 8;
    uint32_t tl = 20 + bl;
    memset(ip, 0, 20);
    ip[0] = 0x45;
    ip[2] = tl >> 8;
    ip[3] = tl & 0xff;
    ip[6] = 0x40;
    ip[8] = 64;
    ip[9] = proto;
    memcpy(ip + 12, src, 4);
    memcpy(ip + 16, dst, 4);
    uint16_t c = csum(ip, 20);
    ip[10] = c >> 8;
    ip[11] = c & 0xff;
    memcpy(ip + 20, body, bl);
    return 8 + tl;
}

static uint32_t dhcp_msg(uint8_t *p, uint8_t type) {
    static uint8_t u[8 + 300];
    uint8_t *d = u + 8;
    memset(d, 0, 236);
    d[0] = 1;
    d[1] = 1;
    d[2] = 6;
    d[4] = g_xid >> 24;
    d[5] = g_xid >> 16;
    d[6] = g_xid >> 8;
    d[7] = g_xid;
    d[10] = 0x80;  // broadcast reply
    memcpy(d + 28, g_own, 6);
    uint32_t k = 236;
    const uint8_t magic[] = {0x63, 0x82, 0x53, 0x63, 53, 1};
    memcpy(d + k, magic, 6);
    k += 6;
    d[k++] = type;
    if (type == 3) {
        d[k++] = 50;
        d[k++] = 4;
        memcpy(d + k, g_offer_ip, 4);
        k += 4;
        d[k++] = 54;
        d[k++] = 4;
        memcpy(d + k, g_offer_srv, 4);
        k += 4;
    }
    d[k++] = 55;
    d[k++] = 2;
    d[k++] = 1;
    d[k++] = 3;
    d[k++] = 255;
    uint32_t ul = 8 + k;
    u[0] = 0;
    u[1] = 68;
    u[2] = 0;
    u[3] = 67;
    u[4] = ul >> 8;
    u[5] = ul & 0xff;
    u[6] = u[7] = 0;
    static const uint8_t zero[4] = {0}, bc[4] = {255, 255, 255, 255};
    return ipv4(p, 17, zero, bc, u, ul);
}

static const uint8_t BCAST[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

static bool dhcp(void) {
    static uint8_t p[400];
    g_xid = esp_random();
    for (int t = 0; t < 4 && g_dhcp_type != 2; t++) {
        g_dhcp_type = 0;
        send_data(BCAST, p, dhcp_msg(p, 1), JOIN_TRIES);
        int64_t t0 = now_ms();
        while (g_dhcp_type != 2 && now_ms() - t0 < 1500) pump(5);
    }
    if (g_dhcp_type != 2) return false;
    for (int t = 0; t < 4 && g_dhcp_type != 5; t++) {
        g_dhcp_type = 2;
        send_data(BCAST, p, dhcp_msg(p, 3), JOIN_TRIES);
        int64_t t0 = now_ms();
        while (g_dhcp_type != 5 && g_dhcp_type != 6 && now_ms() - t0 < 1500) pump(5);
    }
    return g_dhcp_type == 5;
}

static void arp_request(void) {
    static uint8_t a[36];
    const uint8_t llc[] = {0xaa, 0xaa, 0x03, 0x00, 0x00, 0x00, 0x08, 0x06};
    memcpy(a, llc, 8);
    const uint8_t hdr[] = {0, 1, 8, 0, 6, 4, 0, 1};
    memcpy(a + 8, hdr, 8);
    memcpy(a + 16, g_own, 6);
    memcpy(a + 22, g_ip, 4);
    memset(a + 26, 0, 6);
    memcpy(a + 32, g_srv, 4);
    send_data(BCAST, a, 36, JOIN_TRIES);
}

static void ping(uint16_t seq) {
    static uint8_t p[80];
    uint8_t icmp[24] = {8, 0, 0, 0, 0xc5, 0x03, (uint8_t)(seq >> 8), (uint8_t)seq};
    memcpy(icmp + 8, "netstack-c5-m3!!", 16);
    uint16_t c = csum(icmp, 24);
    icmp[2] = c >> 8;
    icmp[3] = c & 0xff;
    send_data(g_gw_mac, p, ipv4(p, 1, g_ip, g_srv, icmp, 24), JOIN_TRIES);
}

// ---- join -----------------------------------------------------------------------------------
static bool join(int *auth_tries, int *assoc_tries) {
    static uint8_t f[200];
    int att;
    // A stale association from the previous boot (same MAC): clear it.
    uint32_t n = mgmt_hdr(f, 0xc0);
    f[n++] = 3;
    f[n++] = 0;
    send_frame(f, n, g_rate, 2, &att);
    n = mgmt_hdr(f, 0xa0);
    f[n++] = 8;
    f[n++] = 0;
    send_frame(f, n, g_rate, 2, &att);
    pump(50);

    for (*auth_tries = 1; *auth_tries <= 6; (*auth_tries)++) {
        g_auth_status = -1;
        n = mgmt_hdr(f, 0xb0);
        const uint8_t a[] = {0, 0, 1, 0, 0, 0};
        memcpy(f + n, a, 6);
        n += 6;
        send_frame(f, n, g_rate, JOIN_TRIES, &att);
        int64_t t0 = now_ms();
        while (g_auth_status < 0 && now_ms() - t0 < 300) pump(2);
        if (g_auth_status >= 0) break;
    }
    printf("AUTH status=%d tries=%d\n", g_auth_status, *auth_tries);
    if (g_auth_status != 0) return false;

    for (*assoc_tries = 1; *assoc_tries <= 6; (*assoc_tries)++) {
        g_assoc_status = -1;
        n = mgmt_hdr(f, 0x00);
        f[n++] = 0x31;
        f[n++] = 0x04;
        f[n++] = 0x0a;
        f[n++] = 0x00;
        f[n++] = 0;
        f[n++] = (uint8_t)g_ssid_len;
        memcpy(f + n, g_ssid, g_ssid_len);
        n += g_ssid_len;
        const uint8_t rates[] = {0x01, 0x08, 0x82, 0x84, 0x8b, 0x96, 0x0c, 0x12, 0x18, 0x24,
                                 0x32, 0x04, 0x30, 0x48, 0x60, 0x6c};
        // 5 GHz: OFDM only, 6/12/24 basic.
        const uint8_t rates5[] = {0x01, 0x08, 0x8c, 0x12, 0x98, 0x24, 0xb0, 0x48, 0x60, 0x6c};
        memcpy(f + n, g_band5 ? rates5 : rates, g_band5 ? sizeof rates5 : sizeof rates);
        n += g_band5 ? sizeof rates5 : sizeof rates;
        const uint8_t rsn[] = {0x30, 0x14, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x04, 0x01, 0x00, 0x00,
                               0x0f, 0xac, 0x04, 0x01, 0x00, 0x00, 0x0f, 0xac, 0x02, 0x00, 0x00};
        memcpy(f + n, rsn, sizeof rsn);
        n += sizeof rsn;
        const uint8_t wmm[] = {0xdd, 0x07, 0x00, 0x50, 0xf2, 0x02, 0x00, 0x01, 0x00};
        memcpy(f + n, wmm, sizeof wmm);
        n += sizeof wmm;
        send_frame(f, n, g_rate, JOIN_TRIES, &att);
        int64_t t0 = now_ms();
        while (g_assoc_status < 0 && now_ms() - t0 < 300) pump(2);
        if (g_assoc_status >= 0) break;
    }
    printf("ASSOC status=%d tries=%d\n", g_assoc_status, *assoc_tries);
    if (g_assoc_status != 0) return false;

    // The 4-way handshake: the AP sends message 1 right away and repeats it.
    int64_t t0 = now_ms();
    while (!g_keys && g_deauth_reason < 0 && now_ms() - t0 < 6000) pump(2);
    printf("4WAY keys=%" PRIu32 " eapol_in=%" PRIu32 " eapol_out=%" PRIu32 " gtk_len=%" PRIu32
           " deauth=%d\n",
           g_keys, g_eapol_in, g_eapol_out, ns5_sta_gtk_len(), g_deauth_reason);
    return g_keys && ns5_sta_connected();
}

// ---- ACK study ------------------------------------------------------------------------------
// Blocks of STUDY_N encrypted UDP frames (to the discard port of the DHCP server), one
// attempt each, per TX rate; at 1 Mb/s also with a 2 ms and a 50 ms gap, so a loss that
// follows the timing (a periodic interferer, a MAC state left over from the previous
// exchange) shows apart from one that follows the signal.
// Then 1 Mb/s at lower TX power (power byte 0x14 = full, 1.25 dB steps on the C6): the
// AP's signal for our frames walks down, and the ACK rate against it is the link curve.
typedef struct {
    uint8_t rate;
    uint16_t gap_ms;
    uint8_t pwr;
    const char *name;
} block_t;
static const block_t BLOCKS24[] = {
    {0x00, 15, 0x14, "1M"},  {0x00, 2, 0x14, "1M"},  {0x00, 50, 0x14, "1M"},
    {0x01, 15, 0x14, "2M"},  {0x03, 15, 0x14, "11M"}, {0x0B, 15, 0x14, "6M"},
    {0x09, 15, 0x14, "24M"}, {0x00, 15, 0x0C, "1M"},  {0x00, 15, 0x06, "1M"},
    {0x00, 15, 0x00, "1M"},
};
// 5 GHz (M5): OFDM only.
static const block_t BLOCKS5[] = {
    {0x0B, 15, 0x14, "6M"},  {0x0B, 2, 0x14, "6M"},  {0x0B, 50, 0x14, "6M"},
    {0x0A, 15, 0x14, "12M"}, {0x09, 15, 0x14, "24M"}, {0x0C, 15, 0x14, "54M"},
    {0x0B, 15, 0x0C, "6M"},  {0x0B, 15, 0x06, "6M"},  {0x0B, 15, 0x00, "6M"},
};

static void ack_study(void) {
    static uint8_t p[200];
    char extra[64];
    const block_t *blocks = g_band5 ? BLOCKS5 : BLOCKS24;
    const int nblocks = g_band5 ? (int)(sizeof BLOCKS5 / sizeof BLOCKS5[0])
                                : (int)(sizeof BLOCKS24 / sizeof BLOCKS24[0]);
    for (int k = 0; k <= nblocks; k++) {
        snprintf(extra, sizeof extra, "ip=%d.%d.%d.%d", g_ip[0], g_ip[1], g_ip[2], g_ip[3]);
        char tag[8];
        snprintf(tag, sizeof tag, "r%d", k);
        sync_point(tag, extra);
        if (k == nblocks) break;
        const block_t *bk = &blocks[k];
        ns5_tx_set_pwr(bk->pwr);
        uint32_t ack = 0, to = 0, oth = 0;
        uint32_t lat[2][3] = {{0, 0xffffffffu, 0}, {0, 0xffffffffu, 0}};  // sum, min, max
        uint32_t pmd[2] = {0, 0};
        int32_t rs_sum = 0;
        char pat[STUDY_N + 1];
        int64_t ap0 = g_ap_frames;
        for (int i = 0; i < STUDY_N; i++) {
            // To the rig AP's discard port; to the M5 test AP's port 9000, which counts
            // them by the block number in the first payload byte.
            uint16_t port = g_band5 ? 9000 : 9;
            uint8_t u[8 + 32] = {0xc5, 0x03, (uint8_t)(port >> 8), (uint8_t)port};
            u[5] = 8 + 32;
            memset(u + 8, 0x5a, 32);
            u[8] = (uint8_t)k;
            uint32_t pl = ipv4(p, 17, g_ip, g_srv, u, sizeof u);
            uint8_t h[26] = {0x88, 0x41, 0, 0};
            memcpy(h + 4, g_bssid, 6);
            memcpy(h + 10, g_own, 6);
            memcpy(h + 16, g_gw_mac, 6);
            uint16_t sc = (uint16_t)(g_seq++ << 4);
            h[22] = sc & 0xff;
            h[23] = sc >> 8;
            uint32_t n = ns5_sta_encrypt(h, 26, p, pl, g_enc, sizeof g_enc);
            int st = attempt(g_enc, n, bk->rate);
            int rs = ap_rssi();
            rs_sum += rs;
            g_tx_attempts++;
            bin_add(rs, st == 0);
            pat[i] = st == 0 ? '1' : st == 5 ? '0' : 'x';
            if (st == 0 || st == 5) {
                uint32_t *l = lat[st == 0 ? 0 : 1];
                l[0] += g_last_us;
                if (g_last_us < l[1]) l[1] = g_last_us;
                if (g_last_us > l[2]) l[2] = g_last_us;
                pmd[st == 0 ? 0 : 1] = g_last_pmd;
            }
            if (st == 0) {
                ack++;
                g_tx_acked++;
            } else if (st == 5) {
                to++;
            } else {
                oth++;
                g_tx_other++;
            }
            pump(bk->gap_ms);
        }
        pat[STUDY_N] = 0;
        ns5_tx_set_pwr(0x14);
        printf("ACKSEQ rate=%s gap_ms=%u pwr=%u %s\n", bk->name, bk->gap_ms, bk->pwr, pat);
        printf("ACKLAT rate=%s gap_ms=%u acked_us=%" PRIu32 "/%" PRIu32 "/%" PRIu32
               " timeout_us=%" PRIu32 "/%" PRIu32 "/%" PRIu32 " pmd_acked=%08" PRIx32
               " pmd_timeout=%08" PRIx32 " frame_len=%u\n",
               bk->name, bk->gap_ms, ack ? lat[0][0] / ack : 0, ack ? lat[0][1] : 0, lat[0][2],
               to ? lat[1][0] / to : 0, to ? lat[1][1] : 0, lat[1][2], pmd[0], pmd[1],
               26 + 8 + 8 + 8 + 20 + 40);
        printf("ACKRATE rate=%s gap_ms=%u pwr=%u sent=%d acked=%" PRIu32 " timeout=%" PRIu32
               " other=%" PRIu32 " ap_rssi_avg=%d ap_frames=%" PRId32 "\n",
               bk->name, bk->gap_ms, bk->pwr, STUDY_N, ack, to, oth, (int)(rs_sum / STUDY_N),
               (int32_t)(g_ap_frames - ap0));
    }
}

// ---- app ------------------------------------------------------------------------------------
static void halt(const char *why) {
    printf("M3 VERDICT FAIL %s\n", why);
    for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}

void c5_sta_probe_main(void) {
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    esp_read_mac(g_own, ESP_MAC_WIFI_STA);
    printf("\nc5_sta_probe: netstack C5 port M3 (WPA2 station on our rings) chip " CHIP
           " mac " MACSTR "\n",
           MAC2STR(g_own));

    // 1. AES.
    uint32_t pcr0 = ns5_rd(PCR_AES_CONF);
    uint32_t aes = ns5_aes_selftest();
    uint32_t pcr1 = ns5_rd(PCR_AES_CONF);
    printf("AES selftest=%" PRIu32 " (enc=%d dec=%d hw=%d) pcr_aes_conf %08" PRIx32 " -> %08" PRIx32
           "\n",
           aes, (int)(aes & 1), (int)((aes >> 1) & 1), (int)((aes >> 2) & 1), pcr0, pcr1);

    // 2. Credentials, PMK.
    if (!get_creds()) halt("no credentials on the console");
    printf("CREDS ok ssid_len=%d psk_len=%d\n", g_ssid_len, g_psk_len);
    int64_t t0 = now_ms();
    ns5_pmk_begin((const uint8_t *)g_ssid, g_ssid_len, g_psk, g_psk_len);
    while (!ns5_pmk_step(256)) vTaskDelay(1);
    printf("PMK derived in %" PRId64 " ms\n", now_ms() - t0);

    // 3. Vendor bring-up, scan for the SSID.
    e = esp_event_loop_create_default();
    if (e != ESP_OK && e != ESP_ERR_INVALID_STATE) ESP_ERROR_CHECK(e);
    wifi_init_config_t wc = WIFI_INIT_CONFIG_DEFAULT();
    wc.nvs_enable = 0;
    wc.static_rx_buf_num = 2;
    wc.dynamic_rx_buf_num = 6;
    wc.static_tx_buf_num = 2;
    wc.ampdu_rx_enable = 0;
    wc.ampdu_tx_enable = 0;
    wc.rx_ba_win = 0;
    wc.cache_tx_buf_num = 0;
    ESP_ERROR_CHECK(esp_wifi_init(&wc));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_country_code("US", false));
    ESP_ERROR_CHECK(esp_wifi_start());
#if CONFIG_SOC_WIFI_SUPPORT_5G
    ESP_ERROR_CHECK(esp_wifi_set_band_mode(g_band5 ? WIFI_BAND_MODE_5G_ONLY : WIFI_BAND_MODE_2G_ONLY));
#endif
    esp_wifi_set_ps(WIFI_PS_NONE);

    int scan_rssi = 0;
    for (int s = 0; s < 3 && !g_ch; s++) {
        wifi_scan_config_t sc = {.ssid = (uint8_t *)g_ssid};
        esp_wifi_scan_start(&sc, true);
        static wifi_ap_record_t recs[16];
        uint16_t got = 16;
        esp_wifi_scan_get_ap_records(&got, recs);
        for (int i = 0; i < got; i++)
            if (!strcmp((const char *)recs[i].ssid, g_ssid) && (recs[i].primary > 14) == g_band5 &&
                (!g_ch || recs[i].rssi > scan_rssi)) {
                memcpy(g_bssid, recs[i].bssid, 6);
                g_ch = recs[i].primary;
                scan_rssi = recs[i].rssi;
            }
    }
    if (!g_ch) halt(g_band5 ? "the AP is not in the 5 GHz scan" : "the rig AP is not in the 2.4 GHz scan");
    printf("SCAN ap " MACSTR " ch=%d rssi=%d\n", MAC2STR(g_bssid), g_ch, scan_rssi);

    // HIJACK on the AP's channel (as M2).
    wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_ALL};
    esp_wifi_set_promiscuous_filter(&flt);
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(g_ch, WIFI_SECOND_CHAN_NONE);
    vTaskDelay(pdMS_TO_TICKS(200));
    *(volatile uint32_t *)WIFI_MAC_INTR_MAP = 0;
    uint32_t ho = ns5_rx_handover();
    printf("HIJACK ch=%d handover_reloads=%" PRIu32 "\n", g_ch, ho);
    if (!ho) halt("rx hand-over never took");
    // The MAC's inline crypto engine (CRYPTO_CTRL0, same address as the C6): with it on
    // and no key installed, protected unicast to us never reaches the ring. Off, it passes
    // raw for software CCMP, and the MAC still ACKs it (the C6 transport does the same).
    uint32_t cc0 = ns5_rd(CRYPTO_CTRL0);
    *(volatile uint32_t *)CRYPTO_CTRL0 = 0;
    printf("CRYPTO ctrl0 %08" PRIx32 " -> %08" PRIx32 "\n", cc0, ns5_rd(CRYPTO_CTRL0));
    pump(300);  // the AP's beacons: a signal estimate before the first transmit
    printf("AP beacon rssi=%d (n=%" PRId32 ")\n", ap_rssi(), g_ap_frames);

    // 4. Join.
    uint8_t snonce[32];
    esp_fill_random(snonce, sizeof snonce);
    ns5_sta_init(g_bssid, g_own, snonce);
    int auth_tries = 0, assoc_tries = 0;
    t0 = now_ms();
    bool joined = join(&auth_tries, &assoc_tries);
    int64_t join_ms = now_ms() - t0;
    printf("JOIN %s in %" PRId64 " ms\n", joined ? "done" : "FAILED", join_ms);
    g_trace_rx = true;

    // 5. CCMP both ways: DHCP (group key down), ARP + ping (pairwise).
    bool leased = false;
    uint32_t pings = 5, pongs = 0;
    if (joined) {
        leased = dhcp();
        printf("DHCP %s ip=%d.%d.%d.%d server=%d.%d.%d.%d group_decrypts=%" PRIu32 "\n",
               leased ? "ACK" : "FAILED", g_ip[0], g_ip[1], g_ip[2], g_ip[3], g_srv[0], g_srv[1],
               g_srv[2], g_srv[3], g_dec_group);
    }
    if (leased) {
        for (int t = 0; t < 4 && !g_have_gw; t++) {
            arp_request();
            int64_t a0 = now_ms();
            while (!g_have_gw && now_ms() - a0 < 500) pump(5);
        }
        printf("ARP server mac " MACSTR " resolved=%d\n", MAC2STR(g_gw_mac), g_have_gw);
        for (uint32_t i = 0; i < pings; i++) {
            uint32_t before = g_pong;
            ping((uint16_t)i);
            int64_t p0 = now_ms();
            while (g_pong == before && now_ms() - p0 < 800) pump(5);
            printf("PING seq=%" PRIu32 " reply=%d rtt_ms=%" PRId64 "\n", i, g_pong != before,
                   now_ms() - p0);
        }
        pongs = g_pong;
        // 6. ACK study (with the harness's AP-side snapshots).
        ack_study();
        // M5: stay associated for the AP's group rekey (Group Key Handshake, protected).
        if (g_hold_s > 0) {
            uint32_t grp0 = g_dec_group, rx0 = g_grp_rx;
            int64_t h0 = now_ms();
            while (!g_rekeys && now_ms() - h0 < (int64_t)g_hold_s * 1000) pump(50);
            int64_t r_ms = now_ms() - h0;
            uint32_t grp1 = g_dec_group;
            uint32_t rx1 = g_grp_rx;
            pump(5000);  // group-addressed frames under the new key (the AP sends 1/s)
            g_grp_after = g_rekeys ? g_dec_group - grp1 : 0;
            printf("REKEY serviced=%" PRIu32 " after_ms=%" PRId64 " group_decrypts_after=%" PRIu32
                   " group_decrypts_before=%" PRIu32 " group_rx_before=%" PRIu32
                   " group_rx_after=%" PRIu32 " group_rx_protected=%" PRIu32 "\n",
                   g_rekeys, r_ms, g_grp_after, grp1 - grp0, rx1 - rx0, g_grp_rx - rx1,
                   g_grp_prot);
            // The pairwise key still works after the rekey.
            uint32_t before = g_pong;
            ping(100);
            int64_t p0 = now_ms();
            while (g_pong == before && now_ms() - p0 < 800) pump(5);
            printf("PING after rekey reply=%d\n", g_pong != before);
        }
    }

    printf("RXTOUS_SUM ok=%" PRIu32 " bad_fcs=%" PRIu32 " no_match=%" PRIu32 "\n", g_tous_ok,
           g_tous_bad, g_tous_nomatch);
    // 7. ACK rate by the AP's signal at our receiver.
    for (int b = 0; b < NBIN; b++)
        if (g_bin_sent[b])
            printf("ACKBIN rssi=%d sent=%" PRIu32 " acked=%" PRIu32 "\n", RSSI_LO + 2 * b,
                   g_bin_sent[b], g_bin_ack[b]);

    uint32_t aes_ok = (aes & 7) == 7;
    bool rekey_ok = g_hold_s <= 0 || g_rekeys > 0;
    const char *why = !aes_ok                ? "AES self-test (hardware block)"
                      : !joined && g_auth_status != 0 ? "open auth"
                      : !joined && g_assoc_status != 0 ? "association"
                      : !joined               ? "4-way handshake"
                      : ns5_sta_gtk_len() != 16 ? "no CCMP group key"
                      : !leased               ? "DHCP (CCMP round trip, group key)"
                      : pongs < 3             ? "fewer than 3 of 5 pings answered"
                      : !rekey_ok             ? "no group rekey serviced in the hold"
                                              : NULL;
    printf("M3 RESULT aes=%" PRIu32 " auth=%d assoc=%d keys=%" PRIu32 " gtk_len=%" PRIu32
           " leased=%d pings=%" PRIu32 "/%" PRIu32 " decrypt_ok=%" PRIu32 " decrypt_fail=%" PRIu32
           " rekeys=%" PRIu32 " join_ms=%" PRId64 " tx_attempts=%" PRIu32 " tx_acked=%" PRIu32
           " tx_other=%" PRIu32 " ap_rssi_avg=%d ap_rssi_min=%d ap_rssi_max=%d band=%d ch=%d grp_after=%" PRIu32 "\n",
           aes, g_auth_status, g_assoc_status, g_keys, ns5_sta_gtk_len(), leased, pongs, pings,
           g_dec_ok, g_dec_fail, g_rekeys, join_ms, g_tx_attempts, g_tx_acked, g_tx_other,
           g_ap_frames ? (int)(g_ap_rssi_tot / g_ap_frames) : 0, g_ap_rssi_min, g_ap_rssi_max,
           g_band5 ? 5 : 2, g_ch, g_grp_after);
    printf("M3 VERDICT %s%s%s\n", why ? "FAIL" : "PASS", why ? " " : "", why ? why : "");
    // Stay associated (ACK the AP, answer ARP) until the harness releases the board.
    for (;;) pump(1000);
}

#ifndef PROBE_HOOKS
void app_main(void) { c5_sta_probe_main(); }
#endif
