// c5_txrx_probe — netstack ESP32-C5 port, milestone M2 (docs/design/netstack-c5-port.md):
// transmit from OUR TX ring on C5 silicon through the C5's re-laid-out per-queue TX
// block, ACKs both ways, and the RX DMA hand-over study.
//
//   1. vendor bring-up (the player's minimal buffers, 2.4 GHz only) and a vendor scan;
//      the strongest 2.4 GHz AP is the target. The scan's own probe requests leave the
//      vendor's TX block values in the registers: dump them at the addresses OUR C5 map
//      names (VTXQ lines), and the mac_txrx_init words at the moved addresses (TXRXMAP);
//   2. HIJACK on the target's channel: vendor MAC interrupt detached, RX into our ring A;
//   3. BCAST: 20 broadcast probe requests from our TX ring (no ACK expected). APs answer
//      with probe responses to our MAC, which the MAC must ACK by itself: retried
//      responses (Retry bit) count against us;
//   4. UCAST: 20 probe requests to the target AP with an ACK expected: how many the PMD
//      word reports ACKed (status 0) is measured, not gated (see the verdict);
//   5. GHOST: 20 frames to an address no station has, ACK expected: the PMD word must say
//      ACK timeout (status 5) every time. With 4 this shows the status is real, not a
//      constant;
//   6. HANDOVER STUDY (vendor fully detached): move the RX DMA between our rings A and B,
//      30 times per variant, and time when RX_DSCR_NEXT enters the target ring.
//
// Prints one `M2 VERDICT PASS|FAIL ...` line; //pi/hitl/harness:netstack_c5_txrx asserts
// on it. Plain ESP-IDF (`app_main`): the C5 has no Arduino core in-tree.
#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "esp_chip_info.h"
#include "esp_event.h"
#include "esp_mac.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

// ---- Rust side (c5_txrx_ffi.rs) ---------------------------------------------------------
void ns5_rx_install(uint32_t which);
uint32_t ns5_rx_handover(uint32_t which);
uint32_t ns5_ring_link(uint32_t which);
void ns5_ring_bounds(uint32_t which, uint32_t *out);
uint32_t ns5_rx_take(uint32_t which, uint8_t *out, uint32_t cap);
int32_t ns5_tx_send(const uint8_t *frame, uint32_t len, uint32_t rate, uint32_t ack);
uint32_t ns5_tx_state(void);
uint32_t ns5_tx_pmd(void);
void ns5_tx_map(uint32_t q, uint32_t *out);
uint32_t ns5_rd(uint32_t addr);

#define WIFI_MAC_INTR_MAP 0x60010000u
#define RX_CTRL 0x600A4080u
#define RX_DSCR_BASE 0x600A4084u
#define RX_DSCR_NEXT 0x600A4088u
#define RX_DSCR_LAST 0x600A408Cu
#define INT_CLEAR 0x600A4C4Cu
#define SRAM_BASE 0x40800000u
#define VEC 64  // C5 RX vector bytes in front of the MPDU (M1)
#define BUF_CAP 1700
#define N_TX 20
#define RX_WIN_MS 80
// Arm -> completed includes the wait for a free channel: a 40-byte probe averages up
// to 20 ms next to a busy AP at -20 dBm, and one took over 30 ms.
#define TX_DONE_MS 250
// The PMD word is read as soon as the completed bit is up, and again this much later: it
// must not change any more, or what the first read says about the ACK is wrong (#2129).
#define PMD_AGAIN_US 200
// More GHOST frames, by hand (--per_file_copt=c5_txrx_probe@-DGHOST_MORE=4000): counted apart,
// not in the verdict.
#ifndef GHOST_MORE
#define GHOST_MORE 0
#endif
#define STUDY_TRIALS 30
#define NS5_HANDOVER_TRIES 400  // ns5_rx_handover's bound (c5_txrx_ffi.rs)
#define STUDY_POLL_US 3000

static inline uint32_t rd(uint32_t a) { return *(volatile uint32_t *)a; }
static inline void wr(uint32_t a, uint32_t v) { *(volatile uint32_t *)a = v; }
static inline int64_t now_us(void) { return esp_timer_get_time(); }

static volatile uint32_t g_vendor_frames;
static void vendor_cb(void *buf, wifi_promiscuous_pkt_type_t type) {
    (void)buf;
    (void)type;
    g_vendor_frames++;
}

// Descriptor pointer registers read back an SRAM offset on the C5 (M1).
static uint32_t dscr_addr(uint32_t reg) { return SRAM_BASE | (reg & 0x000fffffu); }
static bool in_ring(uint32_t which, uint32_t reg) {
    uint32_t b[2];
    ns5_ring_bounds(which, b);
    uint32_t a = dscr_addr(reg);
    return a >= b[0] && a < b[1];
}

static uint8_t g_own[6];
static uint8_t g_target[6];
static int g_ch;
static uint8_t g_buf[BUF_CAP];
static uint16_t g_seq;

// ---- TX --------------------------------------------------------------------------------
// A probe request: DA/BSSID `da` (broadcast or an AP), SA = our MAC, wildcard SSID,
// 1/2/5.5/11 Mb/s, DS parameter = our channel.
static uint32_t probe_req(uint8_t *f, const uint8_t *da) {
    uint32_t n = 0;
    f[n++] = 0x40;
    f[n++] = 0x00;
    f[n++] = 0;
    f[n++] = 0;
    memcpy(f + n, da, 6);
    n += 6;
    memcpy(f + n, g_own, 6);
    n += 6;
    memcpy(f + n, da, 6);
    n += 6;
    uint16_t sc = (uint16_t)(g_seq++ << 4);
    f[n++] = sc & 0xff;
    f[n++] = sc >> 8;
    const uint8_t ies[] = {0, 0, 1, 4, 0x82, 0x84, 0x8b, 0x96, 3, 1, (uint8_t)g_ch};
    memcpy(f + n, ies, sizeof ies);
    return n + sizeof ies;
}

typedef struct {
    bool done;      // the queue's completed bit came up within TX_DONE_MS
    uint32_t pmd;   // PMD word after completion
    uint32_t us;    // arm -> completed
    uint32_t pmd2;  // PMD word PMD_AGAIN_US later
} txres_t;

static uint32_t g_pmd_moved;  // completed frames whose status changed after the first read
static uint32_t status_of(uint32_t pmd) { return (pmd >> 12) & 0xf; }

static txres_t send_wait(const uint8_t *f, uint32_t len, bool ack) {
    txres_t r = {0};
    int64_t t0 = now_us();
    while ((ns5_tx_state() & 2) && now_us() - t0 < TX_DONE_MS * 1000) {
    }
    t0 = now_us();
    if (ns5_tx_send(f, len, 0, ack) < 0) return r;
    while (now_us() - t0 < TX_DONE_MS * 1000) {
        if (ns5_tx_state() & 1) {
            r.done = true;
            break;
        }
    }
    r.us = (uint32_t)(now_us() - t0);
    r.pmd = ns5_tx_pmd();
    esp_rom_delay_us(PMD_AGAIN_US);
    r.pmd2 = ns5_tx_pmd();
    if (r.done && status_of(r.pmd) != status_of(r.pmd2)) g_pmd_moved++;
    return r;
}

// Frames of the GHOST phase that may be replaced: 24 of 8000 were answered by a foreign ACK.
#define FOREIGN_MAX 2

// Whether an ACK to another station, as strong as the PMD word says, is among the frames heard.
static bool foreign_ack(uint32_t pmd) {
    bool yes = false;
    uint32_t len;
    while ((len = ns5_rx_take(0, g_buf, BUF_CAP)) != 0) {
        const uint8_t *h = g_buf + VEC;
        if (len >= VEC + 10 && h[0] == 0xd4 && memcmp(h + 4, g_own, 6) && g_buf[0] == ((pmd >> 16) & 0xff))
            yes = true;
    }
    return yes;
}

static void print_ghost(int i, const txres_t *r) {
    printf("TX ghost i=%d done=%d us=%" PRIu32 " pmd=%08" PRIx32 " then=%08" PRIx32 "\n", i,
           r->done, r->us, r->pmd, r->pmd2);
}

#if GHOST_MORE
static void ghost_more(uint8_t *f, const uint8_t *ghost) {
    uint32_t n[3] = {0}, us[3] = {0}, foreign = 0;  // ACKed, timeout, other
    for (int i = 0; i < GHOST_MORE; i++) {
        while (ns5_rx_take(0, g_buf, BUF_CAP)) {
        }
        txres_t r = send_wait(f, probe_req(f, ghost), true);
        int k = !r.done ? 2 : status_of(r.pmd) == 0 ? 0 : status_of(r.pmd) == 5 ? 1 : 2;
        n[k]++;
        if (r.us > us[k]) us[k] = r.us;
        if (k != 1) print_ghost(i, &r);
        if (k == 0) foreign += foreign_ack(r.pmd);
        if (i % 4 == 3) vTaskDelay(1);
    }
    printf("GHOST_MORE sent=%d acked=%" PRIu32 " (foreign ACK heard: %" PRIu32 ") ack_timeout=%"
           PRIu32 " other=%" PRIu32 " max_us=%" PRIu32 "/%" PRIu32 "/%" PRIu32 "\n",
           GHOST_MORE, n[0], foreign, n[1], n[2], us[0], us[1], us[2]);
}
#endif

// ---- RX: probe responses to us ---------------------------------------------------------
typedef struct {
    uint32_t frames, to_us, resp, resp_retry, resp_target, dup;
    uint8_t bss[8][6];
    uint16_t last_seq[8];
    int nbss;
} rxstat_t;

static void rx_window(rxstat_t *s, uint32_t ms) {
    int64_t t0 = now_us();
    while (now_us() - t0 < (int64_t)ms * 1000) {
        uint32_t len = ns5_rx_take(0, g_buf, BUF_CAP);
        if (!len) {
            vTaskDelay(1);
            continue;
        }
        s->frames++;
        if (len < VEC + 24) continue;
        const uint8_t *h = g_buf + VEC;
        if (g_buf[60] != 0) continue;  // rx_state: FCS/PHY error
        if (memcmp(h + 4, g_own, 6) != 0) continue;
        s->to_us++;
        if ((h[0] & 0xfc) != 0x50) continue;  // probe response
        s->resp++;
        if (h[1] & 0x08) s->resp_retry++;
        if (!memcmp(h + 10, g_target, 6)) s->resp_target++;
        uint16_t seq = (uint16_t)((h[22] | (h[23] << 8)) >> 4);
        int k;
        for (k = 0; k < s->nbss; k++)
            if (!memcmp(s->bss[k], h + 10, 6)) break;
        if (k == s->nbss && k < 8) {
            memcpy(s->bss[k], h + 10, 6);
            s->last_seq[k] = 0xffff;
            s->nbss++;
        }
        if (k < 8) {
            if (s->last_seq[k] == seq) s->dup++;  // a retransmission reached us again
            s->last_seq[k] = seq;
        }
    }
}

// ---- RX hand-over ----------------------------------------------------------------------
// The fixed hand-over (RxRing::install_verified): re-arm, then reload until NEXT is ours.
static int hand_over_verified(uint32_t which) { return (int)ns5_rx_handover(which); }

typedef struct {
    uint32_t pre_ctrl, pre_next, dis_ctrl, spins, post_next, end_next;
    int32_t take_us;  // first poll with NEXT in the target ring, -1 = never in the window
} trace_t;

// One instrumented hand-over to ring `which`. variant 0 = the production sequence
// (ns5_rx_install: stop RX, BASE, reload, re-arm), 1 = same with 3 ms between stopping
// RX and re-pointing it, 2 = no reload request, 3 = BASE + reload only (RX left running),
// 4 = stop RX, BASE, re-arm, THEN reload, 5 = the production sequence twice,
// 6 = the fix (ns5_rx_handover: 4, with the reload repeated until NEXT is ours).
#define N_VARIANTS 7
static uint32_t g_fix_tries[NS5_HANDOVER_TRIES + 1];
static trace_t trial(uint32_t which, int variant) {
    trace_t t = {0};
    t.pre_ctrl = rd(RX_CTRL);
    t.pre_next = rd(RX_DSCR_NEXT);
    int64_t t0;
    if (variant == 6) {
        t0 = now_us();
        uint32_t n = ns5_rx_handover(which);
        g_fix_tries[n <= NS5_HANDOVER_TRIES ? n : 0]++;
    } else if (variant == 0 || variant == 5) {
        t0 = now_us();
        ns5_rx_install(which);
        if (variant == 5) ns5_rx_install(which);
    } else if (variant == 4) {
        uint32_t d0 = ns5_ring_link(which);
        t0 = now_us();
        wr(RX_CTRL, rd(RX_CTRL) & ~0x88000000u);
        t.dis_ctrl = rd(RX_CTRL);
        wr(RX_DSCR_BASE, d0);
        wr(INT_CLEAR, 0xffffffffu);
        wr(RX_CTRL, rd(RX_CTRL) | 0x88000000u);
        wr(RX_CTRL, rd(RX_CTRL) | 1);
        uint32_t s = 50000;
        while ((rd(RX_CTRL) & 1) && s) s--;
        t.spins = 50000 - s;
    } else {
        uint32_t d0 = ns5_ring_link(which);
        t0 = now_us();
        if (variant != 3) wr(RX_CTRL, rd(RX_CTRL) & ~0x88000000u);
        t.dis_ctrl = rd(RX_CTRL);
        if (variant == 1) esp_rom_delay_us(3000);
        wr(RX_DSCR_BASE, d0);
        wr(INT_CLEAR, 0xffffffffu);
        if (variant != 2) {
            wr(RX_CTRL, rd(RX_CTRL) | 1);
            uint32_t s = 50000;
            while ((rd(RX_CTRL) & 1) && s) s--;
            t.spins = 50000 - s;
        }
        if (variant != 3) wr(RX_CTRL, rd(RX_CTRL) | 0x88000000u);
    }
    t.post_next = rd(RX_DSCR_NEXT);
    t.take_us = -1;
    int64_t ts = now_us();
    while (now_us() - ts < STUDY_POLL_US) {
        if (in_ring(which, rd(RX_DSCR_NEXT))) {
            t.take_us = (int32_t)(now_us() - t0);
            break;
        }
    }
    t.end_next = rd(RX_DSCR_NEXT);
    return t;
}

static void study(void) {
    static const char *names[] = {"production",       "stop-3ms-gap",     "no-reload",
                                  "no-stop",          "rearm-then-reload", "production-x2",
                                  "verified"};
    for (int v = 0; v < N_VARIANTS; v++) {
        uint32_t ok_now = 0, ok_late = 0, never = 0, shown = 0, max_take = 0;
        for (int i = 0; i < STUDY_TRIALS; i++) {
            uint32_t which = (uint32_t)((i + 1) & 1);  // B, A, B, ...
            trace_t t = trial(which, v);
            bool now = in_ring(which, t.post_next);
            if (now) ok_now++;
            else if (t.take_us >= 0) ok_late++;
            else never++;
            if (t.take_us > 0 && (uint32_t)t.take_us > max_take) max_take = (uint32_t)t.take_us;
            if ((!now || i < 2) && shown < 4) {
                shown++;
                printf("STUDY v=%d i=%d ring=%c pre_ctrl=%08" PRIx32 " pre_next=%08" PRIx32
                       " pre_in_old=%d dis_ctrl=%08" PRIx32 " spins=%" PRIu32
                       " post_next=%08" PRIx32 " take_us=%" PRId32 " end_next=%08" PRIx32
                       " end_in_old=%d\n",
                       v, i, which ? 'B' : 'A', t.pre_ctrl, t.pre_next,
                       in_ring(which ^ 1, t.pre_next), t.dis_ctrl, t.spins, t.post_next,
                       t.take_us, t.end_next, in_ring(which ^ 1, t.end_next));
            }
            // Let traffic land in the target ring, then drain both.
            vTaskDelay(pdMS_TO_TICKS(5));
            while (ns5_rx_take(0, g_buf, BUF_CAP)) {
            }
            while (ns5_rx_take(1, g_buf, BUF_CAP)) {
            }
        }
        printf("STUDY_SUM v=%d name=%s trials=%d took_at_once=%" PRIu32 " took_later=%" PRIu32
               " never=%" PRIu32 " max_take_us=%" PRIu32 "\n",
               v, names[v], STUDY_TRIALS, ok_now, ok_late, never, max_take);
    }
    uint32_t more = 0;
    for (int i = 4; i <= NS5_HANDOVER_TRIES; i++) more += g_fix_tries[i];
    printf("STUDY_FIX reloads: 1=%" PRIu32 " 2=%" PRIu32 " 3=%" PRIu32 " 4+=%" PRIu32
           " none=%" PRIu32 "\n",
           g_fix_tries[1], g_fix_tries[2], g_fix_tries[3], more, g_fix_tries[0]);
}

// ---- app --------------------------------------------------------------------------------
void app_main(void) {
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    esp_read_mac(g_own, ESP_MAC_WIFI_STA);
    printf("\nc5_txrx_probe: netstack C5 port M2 (TX + ACK, hand-over study) mac " MACSTR
           "\n",
           MAC2STR(g_own));

    ESP_ERROR_CHECK(esp_event_loop_create_default());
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
    ESP_ERROR_CHECK(esp_wifi_set_band_mode(WIFI_BAND_MODE_2G_ONLY));
    esp_wifi_set_ps(WIFI_PS_NONE);

    // 1. Vendor scan; the strongest 2.4 GHz AP is the target.
    wifi_scan_config_t sc = {0};
    esp_wifi_scan_start(&sc, true);
    static wifi_ap_record_t recs[32];
    uint16_t got = 32;
    esp_wifi_scan_get_ap_records(&got, recs);
    int best = -1;
    for (int i = 0; i < got; i++)
        if (recs[i].primary >= 1 && recs[i].primary <= 13 &&
            (best < 0 || recs[i].rssi > recs[best].rssi))
            best = i;
    if (best < 0) {
        printf("M2 VERDICT FAIL no 2.4 GHz AP in the scan\n");
        for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    memcpy(g_target, recs[best].bssid, 6);
    g_ch = recs[best].primary;
    printf("scan: %u APs; target " MACSTR " ch=%d rssi=%d\n", got, MAC2STR(g_target), g_ch,
           recs[best].rssi);

    // The vendor's last TX words, read at OUR C5 map's addresses, queues 0-4, and the
    // mac_txrx_init words at the moved addresses (what our txrx_init writes there).
    uint32_t m[14];
    for (uint32_t q = 0; q < 5; q++) {
        ns5_tx_map(q, m);
        printf("VTXQ q=%" PRIu32 " @%08" PRIx32 " plcp1=%08" PRIx32 " w2=%08" PRIx32
               " w3=%08" PRIx32 " pwr=%08" PRIx32 " htsig=%08" PRIx32 " w6=%08" PRIx32
               " txlen=%08" PRIx32 " plcp2=%08" PRIx32 " pmd=%08" PRIx32 "\n",
               q, m[0], rd(m[0]), rd(m[1]), rd(m[2]), rd(m[3]), rd(m[4]), rd(m[5]), rd(m[6]),
               rd(m[7]), rd(m[9]));
    }
    ns5_tx_map(0, m);
    uint32_t c0 = rd(m[11]), c1 = rd(m[12]), en = rd(m[13]), en2 = rd(m[13] + 4);
    bool map_ok = (c0 >> 16) == 0x0500 && (c1 >> 16) == 0x0500 && (en & 0x11) == 0x11 &&
                  (en2 & 0x8ff00000u) == 0x81b00000u;
    printf("TXRXMAP conf0@%08" PRIx32 "=%08" PRIx32 " conf1=%08" PRIx32 " txq_en=%08" PRIx32
           " next=%08" PRIx32 " (C6 addrs 40f8=%08" PRIx32 " 4110=%08" PRIx32 ") map_ok=%d\n",
           m[11], c0, c1, en, en2, rd(0x600A40F8u), rd(0x600A4110u), map_ok);

    // 2. HIJACK on the target's channel.
    wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_ALL};
    esp_wifi_set_promiscuous_filter(&flt);
    // ACKs (control frames) too: the GHOST phase asks whose ACK it was.
    wifi_promiscuous_filter_t cf = {.filter_mask = WIFI_PROMIS_CTRL_FILTER_MASK_ALL};
    esp_wifi_set_promiscuous_ctrl_filter(&cf);
    esp_wifi_set_promiscuous_rx_cb(vendor_cb);
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(g_ch, WIFI_SECOND_CHAN_NONE);
    vTaskDelay(pdMS_TO_TICKS(200));
    wr(WIFI_MAC_INTR_MAP, 0);
    int att = hand_over_verified(0);
    g_vendor_frames = 0;
    printf("HIJACK ch=%d handover_attempts=%d\n", g_ch, att);
    if (!att) {
        printf("M2 VERDICT FAIL rx hand-over never took\n");
        for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }

    static uint8_t f[64];
    static const uint8_t bcast[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
    // Locally administered, not a real station: no one may ACK it.
    static const uint8_t ghost[6] = {0x02, 0xc5, 0x4d, 0x32, 0x00, 0x01};

    // 3. BCAST probes, no ACK expected.
    rxstat_t sb = {0};
    uint32_t b_done = 0, b_us = 0;
    for (int i = 0; i < N_TX; i++) {
        txres_t r = send_wait(f, probe_req(f, bcast), false);
        b_done += r.done;
        b_us += r.us;
        if (i < 2) printf("TX bcast i=%d done=%d us=%" PRIu32 " pmd=%08" PRIx32 "\n", i, r.done, r.us, r.pmd);
        rx_window(&sb, RX_WIN_MS);
    }
    printf("BCAST sent=%d done=%" PRIu32 " avg_us=%" PRIu32 " rx_frames=%" PRIu32
           " to_us=%" PRIu32 " probe_resp=%" PRIu32 " retry_flag=%" PRIu32 " dup=%" PRIu32
           " bssids=%d target_resp=%" PRIu32 "\n",
           N_TX, b_done, b_done ? b_us / N_TX : 0, sb.frames, sb.to_us, sb.resp, sb.resp_retry,
           sb.dup, sb.nbss, sb.resp_target);

    // 4. UCAST probes to the target, ACK expected.
    rxstat_t su = {0};
    uint32_t u_done = 0, u_ack = 0, u_to = 0, u_other = 0;
    for (int i = 0; i < N_TX; i++) {
        txres_t r = send_wait(f, probe_req(f, g_target), true);
        uint32_t st = (r.pmd >> 12) & 0xf;
        u_done += r.done;
        if (r.done && st == 0) u_ack++;
        else if (r.done && st == 5) u_to++;
        else u_other++;
        if (i < 3) printf("TX ucast i=%d done=%d us=%" PRIu32 " pmd=%08" PRIx32 "\n", i, r.done, r.us, r.pmd);
        rx_window(&su, RX_WIN_MS);
    }
    printf("UCAST sent=%d done=%" PRIu32 " acked=%" PRIu32 " ack_timeout=%" PRIu32
           " other=%" PRIu32 " probe_resp=%" PRIu32 " target_resp=%" PRIu32
           " retry_flag=%" PRIu32 " dup=%" PRIu32 "\n",
           N_TX, u_done, u_ack, u_to, u_other, su.resp, su.resp_target, su.resp_retry, su.dup);

    // 5. GHOST: ACK expected from nobody. The MAC takes any ACK that starts in its ACK window
    // for its own, also one to another station (#2129): a frame answered by an ACK that was
    // heard, went to someone else and has the PMD word's signal strength says nothing, and
    // another one takes its place. An ACK no one else got still fails.
    uint32_t g_done = 0, g_ack = 0, g_to = 0, g_other = 0;
    uint32_t g_foreign = 0;
    for (int i = 0; i < N_TX + (int)g_foreign; i++) {
        while (ns5_rx_take(0, g_buf, BUF_CAP)) {
        }
        txres_t r = send_wait(f, probe_req(f, ghost), true);
        uint32_t st = (r.pmd >> 12) & 0xf;
        if (r.done && st == 0 && g_foreign < FOREIGN_MAX && foreign_ack(r.pmd)) {
            g_foreign++;
            print_ghost(i, &r);
            continue;
        }
        g_done += r.done;
        if (r.done && st == 0) g_ack++;
        else if (r.done && st == 5) g_to++;
        else g_other++;
        if (i < 2 || !r.done || st != 5) print_ghost(i, &r);
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    printf("GHOST sent=%d done=%" PRIu32 " acked=%" PRIu32 " ack_timeout=%" PRIu32
           " other=%" PRIu32 " foreign_ack=%" PRIu32 "\n",
           N_TX, g_done, g_ack, g_to, g_other, g_foreign);
    printf("PMD status_changed_after_read=%" PRIu32 "\n", g_pmd_moved);
#if GHOST_MORE
    ghost_more(f, ghost);
#endif
    // ACKs by TX rate (1, 2, 11, 6, 24 Mb/s): 10 frames to the target, 5 to the ghost.
    static const uint8_t rates[] = {0x00, 0x01, 0x03, 0x0B, 0x09};
    static const char *rn[] = {"1M", "2M", "11M", "6M", "24M"};
    for (int k = 0; k < 5; k++) {
        uint32_t ack[2] = {0}, to[2] = {0}, oth[2] = {0}, us[2] = {0}, pmd[2] = {0};
        for (int i = 0; i < 15; i++) {
            int w = i >= 10;  // 0 = target, 1 = ghost
            uint8_t ff[64];
            uint32_t l = probe_req(ff, w ? ghost : g_target);
            int64_t t0 = now_us();
            while ((ns5_tx_state() & 2) && now_us() - t0 < TX_DONE_MS * 1000) {
            }
            t0 = now_us();
            ns5_tx_send(ff, l, rates[k], 1);
            bool done = false;
            while (now_us() - t0 < TX_DONE_MS * 1000)
                if (ns5_tx_state() & 1) {
                    done = true;
                    break;
                }
            us[w] += (uint32_t)(now_us() - t0);
            pmd[w] = ns5_tx_pmd();
            uint32_t st = (pmd[w] >> 12) & 0xf;
            if (done && st == 0) ack[w]++;
            else if (done && st == 5) to[w]++;
            else oth[w]++;
            vTaskDelay(pdMS_TO_TICKS(10));
            while (ns5_rx_take(0, g_buf, BUF_CAP)) {
            }
        }
        printf("RATE %s target acked=%" PRIu32 " timeout=%" PRIu32 " other=%" PRIu32
               " avg_us=%" PRIu32 " pmd=%08" PRIx32 " | ghost acked=%" PRIu32
               " timeout=%" PRIu32 " other=%" PRIu32 " avg_us=%" PRIu32 " pmd=%08" PRIx32 "\n",
               rn[k], ack[0], to[0], oth[0], us[0] / 10, pmd[0], ack[1], to[1], oth[1],
               us[1] / 5, pmd[1]);
    }
    uint32_t vendor_during = g_vendor_frames;

    // 6. Hand-over study (both rings ours, vendor detached), then ring A again.
    study();
    printf("RESTORE handover_attempts=%d\n", hand_over_verified(0));

    // Verdict. GHOST and the hand-over are exact. The AP ACK rate and the retried share
    // of responses are measured, not gated: with the rig's 2.4 GHz link (best AP -67 to
    // -77 dBm; a second C5 a metre away heard at -101 dBm) they say more about the radio
    // than about our MAC (docs/design/netstack-c5-port.md, M2 results).
    uint32_t resp_all = sb.resp + su.resp, retry_all = sb.resp_retry + su.resp_retry;
    bool tx_ok = b_done == N_TX && u_done == N_TX && g_done == N_TX;
    bool heard = resp_all >= 5;
    bool ghost_ok = g_to == N_TX;
    bool fix_ok = g_fix_tries[0] == 0;
    const char *why = !map_ok        ? "tx config words not at the C5 map's addresses"
                      : !tx_ok       ? "a transmit never completed"
                      : !heard       ? "fewer than 5 probe responses to our MAC"
                      : !ghost_ok    ? "a frame to a non-existent station was not an ACK timeout"
                      : !fix_ok      ? "the verified RX hand-over missed in the study"
                      : vendor_during ? "the vendor still received frames"
                                      : NULL;
    printf("M2 RESULT map_ok=%d tx_done=%" PRIu32 "/%d resp=%" PRIu32 " retry=%" PRIu32
           " ucast_acked=%" PRIu32 "/%d ghost_timeout=%" PRIu32 "/%d vendor_during=%" PRIu32
           " handover_missed=%" PRIu32 "/%d\n",
           map_ok, b_done + u_done + g_done, 3 * N_TX, resp_all, retry_all, u_ack, N_TX, g_to,
           N_TX, vendor_during, g_fix_tries[0], STUDY_TRIALS);
    printf("M2 VERDICT %s%s%s\n", why ? "FAIL" : "PASS", why ? " " : "", why ? why : "");
    for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}
