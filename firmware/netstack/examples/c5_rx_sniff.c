// c5_rx_sniff — netstack ESP32-C5 port, milestone M1 (docs/design/netstack-c5-port.md):
// 802.11 frames received on 2.4 GHz into OUR heapless MAC RX ring on C5 silicon.
//
// The netstack keeps the vendor driver only for PHY/RF bring-up and calibration (the
// libphy blob), exactly as on the C6 player; the data path is ours. This app runs the
// C6 recipe on a C5 and checks it with evidence instead of assuming it ports:
//
//   1. vendor bring-up (esp_wifi_init with the player's minimal buffers, 2.4 GHz only),
//      a vendor scan, then the busiest 2.4 GHz channel;
//   2. REFERENCE: 3 s of vendor promiscuous RX on that channel: which BSSIDs beacon,
//      at what RSSI;
//   3. HIJACK: detach the vendor WiFi-MAC interrupt (INTMTX map = 0, ETS_INVALID_INUM on
//      the C5's CLIC) and install our RxRing (the unchanged C6 lmac/mac code);
//   4. SNIFF: 10 s draining our ring: where the 802.11 header starts after the RX vector
//      (C6: 92 B; C5 predicted 64 B), whether each good beacon arrives whole (its IEs
//      tile the body exactly to the vector's sig_len; the MAC strips the FCS), whether
//      the vector's RSSI and length agree with the vendor's for the same BSSID, which
//      BSSIDs we see against the reference, and whether the vendor still gets a frame.
//
// Prints one `M1 VERDICT PASS|FAIL ...` line; //pi/hitl/harness:netstack_c5_rx_sniff
// asserts on it. Plain ESP-IDF (`app_main`): the C5 has no Arduino core in-tree.
#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "esp_chip_info.h"
#include "esp_event.h"
#include "esp_heap_caps.h"
#include "esp_mac.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "nvs_flash.h"

// ---- Rust side (c5_rx_ffi.rs) -----------------------------------------------------------
void ns5_rx_install(void);
uint32_t ns5_rx_take(uint8_t *out, uint32_t cap);
void ns5_rx_diag(uint32_t *out);
uint32_t ns5_rx_link(void);
uint32_t ns5_rx_desc_addr(uint32_t i);

// INTERRUPT_CORE0_WIFI_MAC_INTR_MAP_REG: source 0 at the matrix base (C5 and C6 alike).
// 0 = ETS_INVALID_INUM on the C5 (soc.h), i.e. routed nowhere.
#define WIFI_MAC_INTR_MAP 0x60010000u
#define REF_MS 3000
#define SNIFF_MS 10000
#define MAX_REF 48
#define MAX_OFF 160  // search window for the 802.11 header after the RX vector
#define BUF_CAP 1700
#define RX_CTRL 0x600A4080u
#define RX_DSCR_BASE 0x600A4084u
#define RX_DSCR_NEXT 0x600A4088u
#define RX_DSCR_LAST 0x600A408Cu
#define RX_407C 0x600A407Cu
#define SRAM_BASE 0x40800000u
#define SRAM_END 0x40860000u

static inline uint32_t rd(uint32_t a) { return *(volatile uint32_t *)a; }
static inline void wr(uint32_t a, uint32_t v) { *(volatile uint32_t *)a = v; }

// ---- reference: what the vendor path hears ---------------------------------------------
typedef struct {
    uint8_t bssid[6];
    int8_t rssi;       // vendor rx_ctrl.rssi of the last beacon
    uint16_t ref_n;    // beacons in the reference window
    uint16_t ring_n;   // beacons from it in our ring
    int32_t ring_rssi_sum;  // RX-vector byte 0 (rssi, if the v3 layout holds), summed
    uint16_t vendor_len;    // vendor rx_ctrl.sig_len of its last beacon
    uint16_t len_match;     // ring beacons whose vector length (+56) equals vendor_len
} bss_t;
static bss_t g_bss[MAX_REF];
static int g_nbss;
static volatile uint32_t g_vendor_frames, g_vendor_beacons;
static volatile bool g_ref_on;

static bss_t *bss_find(const uint8_t *b, bool add) {
    for (int i = 0; i < g_nbss; i++)
        if (!memcmp(g_bss[i].bssid, b, 6)) return &g_bss[i];
    if (!add || g_nbss >= MAX_REF) return NULL;
    memcpy(g_bss[g_nbss].bssid, b, 6);
    return &g_bss[g_nbss++];
}

static void vendor_cb(void *buf, wifi_promiscuous_pkt_type_t type) {
    g_vendor_frames++;
    const wifi_promiscuous_pkt_t *p = (const wifi_promiscuous_pkt_t *)buf;
    if (!g_ref_on || type != WIFI_PKT_MGMT || p->rx_ctrl.rx_state != 0) return;
    const uint8_t *f = p->payload;
    if (p->rx_ctrl.sig_len < 24 + 4 || f[0] != 0x80) return;
    g_vendor_beacons++;
    bss_t *b = bss_find(f + 16, true);
    if (b) {
        b->rssi = (int8_t)p->rx_ctrl.rssi;
        b->vendor_len = p->rx_ctrl.sig_len;
        b->ref_n++;
    }
}

// Offset of a beacon's MAC header (FC 80 00, DA broadcast) in a reaped buffer, or -1.
static int beacon_off(const uint8_t *b, uint32_t len) {
    for (uint32_t i = 0; i + 24 <= len && i < MAX_OFF; i++)
        if (b[i] == 0x80 && b[i + 1] == 0x00 && b[i + 4] == 0xff && b[i + 5] == 0xff &&
            b[i + 6] == 0xff && b[i + 7] == 0xff && b[i + 8] == 0xff && b[i + 9] == 0xff)
            return (int)i;
    return -1;
}

static void hex(const char *tag, const uint8_t *b, uint32_t n) {
    printf("%s", tag);
    for (uint32_t i = 0; i < n; i++) printf("%s%02x", (i % 32) ? " " : "\n  ", b[i]);
    printf("\n");
}


// The descriptor pointer registers read back an SRAM offset (+ flag bits above bit 19)
// on the C5, not a full address (first M1 run: BASE wrote 0x4081f6a4, read 0x0081f6a4;
// NEXT 0x0005f400). Map one back to an address for checks and dumps.
static uint32_t dscr_addr(uint32_t reg) { return SRAM_BASE | (reg & 0x000fffffu); }

static bool in_ring(uint32_t reg, const uint32_t *d) {
    uint32_t a = dscr_addr(reg);
    return a >= d[5] && a < d[6];
}

static void dump_regs(const char *tag) {
    uint32_t d[8];
    ns5_rx_diag(d);
    printf("%s RX_CTRL=%08" PRIx32 " BASE=%08" PRIx32 " NEXT=%08" PRIx32 " LAST=%08" PRIx32
           " 407C=%08" PRIx32 " d0.w0=%08" PRIx32 " ring=[%08" PRIx32 ",%08" PRIx32 ")\n",
           tag, d[0], d[1], d[2], d[3], rd(RX_407C), d[4], d[5], d[6]);
}

static void dump_desc(const char *tag, uint32_t reg) {
    uint32_t a = dscr_addr(reg);
    if (a < SRAM_BASE || a + 12 > SRAM_END) {
        printf("%s desc @%08" PRIx32 " out of SRAM\n", tag, a);
        return;
    }
    printf("%s desc @%08" PRIx32 ": w0=%08" PRIx32 " buf=%08" PRIx32 " next=%08" PRIx32 "\n",
           tag, a, rd(a), rd(a + 4), rd(a + 8));
}

// Drain our ring for `ms`; returns frames seen (they are counted again by the sniff).
static __attribute__((unused)) uint32_t probe_ring(uint32_t ms) {
    static uint8_t tmp[64];
    uint32_t n = 0;
    int64_t t0 = esp_timer_get_time();
    while (esp_timer_get_time() - t0 < (int64_t)ms * 1000) {
        if (ns5_rx_take(tmp, sizeof tmp)) n++;
        else vTaskDelay(1);
    }
    return n;
}

// Hand the RX DMA to our ring: the C6 recipe (lmac::datapath: disable RX bits 31|27,
// write RX_DSCR_BASE, request a descriptor reload, arm 31|27), unchanged, then VERIFY it
// took: RX_DSCR_NEXT must now name our descriptor 0. On the C5 the first attempt does
// not always take (M1 runs: missed on 2 of 3 boots, the second attempt took every time;
// the C6 player also installs twice, before and after its STA-vif ioctl), so retry,
// bounded: 100 ms, since a busy channel (this test picks the busiest) drops a reload for
// up to 26 ms (M2). Returns the attempt that took, 0 if none did.
#define HANDOVER_TRIES 200
static int hand_over(void) {
    dump_regs("PRE");
    dump_desc("PRE next", rd(RX_DSCR_NEXT));
    dump_desc("PRE last", rd(RX_DSCR_LAST));
    for (int i = 1; i <= HANDOVER_TRIES; i++) {
        ns5_rx_install();
        uint32_t d[8];
        ns5_rx_diag(d);
        bool took = in_ring(d[2], d);
        if (took || i <= 4 || i == HANDOVER_TRIES)
            printf("HANDOVER attempt=%d took=%d RX_CTRL=%08" PRIx32 " BASE=%08" PRIx32
                   " NEXT=%08" PRIx32 "\n",
                   i, took, d[0], d[1], d[2]);
        if (took) return i;
        esp_rom_delay_us(500);
    }
    return 0;
}

static uint8_t g_buf[BUF_CAP];
static uint32_t g_off_hist[MAX_OFF];

void app_main(void) {
    esp_err_t e = nvs_flash_init();  // PHY calibration data lives in NVS
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    esp_chip_info_t ci;
    esp_chip_info(&ci);
    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    printf("\nc5_rx_sniff: netstack C5 port M1 (heapless RX ring, 2.4 GHz) model=%d rev=%d "
           "mac " MACSTR "\n",
           (int)ci.model, (int)ci.revision, MAC2STR(mac));

    // 1. Vendor PHY/RF bring-up with the player's minimal buffer config.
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
    uint32_t free0 = esp_get_free_heap_size();
    ESP_ERROR_CHECK(esp_wifi_init(&wc));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_country_code("US", false));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_band_mode(WIFI_BAND_MODE_2G_ONLY));
    esp_wifi_set_ps(WIFI_PS_NONE);
    printf("vendor up: heap %" PRIu32 " -> %" PRIu32 " (wifi init cost %" PRId32
           " B), dma free %u\n",
           free0, esp_get_free_heap_size(), (int32_t)(free0 - esp_get_free_heap_size()),
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA));

    // Busiest 2.4 GHz channel by vendor scan (most APs -> most beacons to check).
    wifi_scan_config_t sc = {0};
    esp_wifi_scan_start(&sc, true);
    uint16_t n = 0;
    esp_wifi_scan_get_ap_num(&n);
    static wifi_ap_record_t recs[32];
    uint16_t got = 32;
    esp_wifi_scan_get_ap_records(&got, recs);
    int per_ch[15] = {0};
    for (int i = 0; i < got; i++)
        if (recs[i].primary >= 1 && recs[i].primary <= 14) per_ch[recs[i].primary]++;
    int ch = 1;
    for (int c = 1; c <= 13; c++)
        if (per_ch[c] > per_ch[ch]) ch = c;
    printf("scan: %u APs; busiest channel %d (%d APs)\n", n, ch, per_ch[ch]);

    // 2. REFERENCE window: vendor promiscuous RX on that channel.
    wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_ALL};
    esp_wifi_set_promiscuous_filter(&flt);
    esp_wifi_set_promiscuous_rx_cb(vendor_cb);
    esp_wifi_set_promiscuous(true);
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    vTaskDelay(pdMS_TO_TICKS(200));
    g_vendor_frames = 0;
    g_ref_on = true;
    vTaskDelay(pdMS_TO_TICKS(REF_MS));
    g_ref_on = false;
    uint32_t ref_frames = g_vendor_frames, ref_beacons = g_vendor_beacons;
    printf("REF ch=%d window=%dms vendor_frames=%" PRIu32 " beacons=%" PRIu32 " bssids=%d\n",
           ch, REF_MS, ref_frames, ref_beacons, g_nbss);
    for (int i = 0; i < g_nbss; i++)
        printf("REF bss " MACSTR " rssi=%d n=%u\n", MAC2STR(g_bss[i].bssid), g_bss[i].rssi,
               g_bss[i].ref_n);

    // 3. HIJACK: detach the vendor MAC interrupt, then take the RX descriptor ring.
    uint32_t old_map = rd(WIFI_MAC_INTR_MAP);
    wr(WIFI_MAC_INTR_MAP, 0);
    printf("HIJACK intr_map %" PRIu32 "->0\n", old_map);
    int attempts = hand_over();
    uint32_t d[8];
    ns5_rx_diag(d);
    bool base_ours = in_ring(d[1], d);
    printf("HIJACK attempts=%d base_ours=%d\n", attempts, base_ours);
    g_vendor_frames = 0;

    // 4. SNIFF window: drain our ring.
    uint32_t frames = 0, beacons = 0, matched = 0, dumped = 0;
    uint32_t len_pair_ok = 0, dma_eq_round4 = 0;
    uint32_t rx_bad = 0, integ_n = 0, integ_ok = 0;
    uint32_t sec_frames = 0, sec_beacons = 0, max_len = 0, next_walk_ours = 0, polls = 0;
    int64_t t0 = esp_timer_get_time(), tsec = t0;
    while (esp_timer_get_time() - t0 < (int64_t)SNIFF_MS * 1000) {
        uint32_t len = ns5_rx_take(g_buf, BUF_CAP);
        if (!len) {
            if ((++polls & 0xff) == 0) {
                ns5_rx_diag(d);
                if (in_ring(d[2], d)) next_walk_ours++;
            }
            vTaskDelay(1);
        } else {
            frames++;
            sec_frames++;
            if (len > max_len) max_len = len;
            int k = beacon_off(g_buf, len < BUF_CAP ? len : BUF_CAP);
            if (k >= 0) {
                beacons++;
                sec_beacons++;
                g_off_hist[k]++;
                // RX vector (esp_wifi_rxctrl_t, MAC v3): sig_len @56, dump_len @58,
                // rx_state @60. sig_len counts the FCS; the MAC checks the FCS itself
                // (rx_state) and DMAs only the MPDU, so the descriptor length is
                // roundup4(sig_len - 4) (M1 runs). The frame is sig_len - 4 bytes.
                uint32_t vl0 = (g_buf[56] | (g_buf[57] << 8)) & 0x3fff;
                uint32_t vl1 = (g_buf[58] | (g_buf[59] << 8)) & 0x3fff;
                uint32_t dma = len - (uint32_t)k;
                if (vl1 == vl0 + 4) len_pair_ok++;
                if (vl0 >= 4 && dma == ((vl0 - 4 + 3) & ~3u)) dma_eq_round4++;
                if (g_buf[60] != 0) {
                    rx_bad++;
                } else if (vl0 >= 40 && (uint32_t)k + vl0 <= BUF_CAP && vl0 <= dma + 64) {
                    // Whole, unaltered beacon: the IEs after the 12-byte fixed fields tile
                    // the body exactly up to the MPDU end (sig_len - 4).
                    uint32_t p = (uint32_t)k + 36, end = (uint32_t)k + vl0 - 4;
                    while (p + 2 <= end) p += 2u + g_buf[p + 1];
                    integ_n++;
                    if (p == end) integ_ok++;
                }
                bss_t *vb = bss_find(g_buf + k + 16, false);
                if (vb && vb->vendor_len && vl0 == vb->vendor_len) vb->len_match++;
                bss_t *b = bss_find(g_buf + k + 16, false);
                if (b) {
                    if (!b->ring_n) matched++;
                    b->ring_n++;
                    b->ring_rssi_sum += (int8_t)g_buf[0];
                }
                if (dumped < 2) {
                    printf("FRAME len=%" PRIu32 " hdr_off=%d\n", len, k);
                    hex("  head:", g_buf, (uint32_t)k + 24);
                    dumped++;
                }
            }
        }
        if (esp_timer_get_time() - tsec >= 1000000) {
            ns5_rx_diag(d);
            printf("SNIFF t=%llds frames=%" PRIu32 " beacons=%" PRIu32 " hwm=%" PRIu32
                   " vendor=%" PRIu32 "\n",
                   (long long)((esp_timer_get_time() - t0) / 1000000), sec_frames, sec_beacons,
                   d[7], g_vendor_frames);
            sec_frames = sec_beacons = 0;
            tsec = esp_timer_get_time();
        }
    }
    ns5_rx_diag(d);

    // Verdict.
    int mode = -1;
    uint32_t mode_n = 0;
    for (int i = 0; i < MAX_OFF; i++)
        if (g_off_hist[i] > mode_n) mode_n = g_off_hist[i], mode = i;
    uint32_t len_n = 0, len_m = 0;
    for (int i = 0; i < g_nbss; i++)
        if (g_bss[i].ring_n && g_bss[i].vendor_len) len_n += g_bss[i].ring_n, len_m += g_bss[i].len_match;
    printf("RESULT frames=%" PRIu32 " beacons=%" PRIu32 " hdr_off=%d (%" PRIu32 "/%" PRIu32
           ") integ_ok=%" PRIu32 " integ_n=%" PRIu32 " rx_bad=%" PRIu32 " len_match=%" PRIu32
           "/%" PRIu32 " bss_matched=%" PRIu32 "/%d max_len=%" PRIu32 " hwm=%" PRIu32
           " vendor_during=%" PRIu32 " next_in_ring=%" PRIu32 " handover_attempts=%d\n",
           frames, beacons, mode, mode_n, beacons, integ_ok, integ_n, rx_bad, len_m, len_n,
           matched, g_nbss, max_len, d[7], g_vendor_frames, next_walk_ours, attempts);
    printf("LEN dump_len=sig_len+4: %" PRIu32 "/%" PRIu32
           "; descriptor length == roundup4(sig_len-4): %" PRIu32 "/%" PRIu32 "\n",
           len_pair_ok, beacons, dma_eq_round4, beacons);
    for (int i = 0; i < g_nbss; i++)
        if (g_bss[i].ring_n)
            printf("RSSI bss " MACSTR " vendor=%d ring_hdr0_avg=%d n=%u len vendor=%u match=%u\n",
                   MAC2STR(g_bss[i].bssid), g_bss[i].rssi,
                   (int)(g_bss[i].ring_rssi_sum / (int32_t)g_bss[i].ring_n), g_bss[i].ring_n,
                   g_bss[i].vendor_len, g_bss[i].len_match);

    const char *why = NULL;
    if (attempts == 0) why = "RX DMA never moved to our ring";
    else if (beacons < 10) why = "fewer than 10 beacons in our ring";
    else if (mode_n * 10 < beacons * 9) why = "header offset not stable (<90% at one offset)";
    else if (integ_ok * 10 < integ_n * 9) why = "fewer than 90% of good beacons well-formed";
    else if (g_nbss > 0 && matched == 0) why = "no reference BSSID seen in our ring";
    else if (g_vendor_frames != 0) why = "vendor still receiving after the hijack";
    if (why)
        printf("M1 VERDICT FAIL %s\n", why);
    else
        printf("M1 VERDICT PASS hdr_off=%d beacons=%" PRIu32 " integ_ok=%" PRIu32 "/%" PRIu32
               " bss_matched=%" PRIu32 "/%d\n",
               mode, beacons, integ_ok, integ_n, matched, g_nbss);
    for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
}
