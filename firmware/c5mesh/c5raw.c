// ESP32-C5 raw 802.11 link test: two C5s, A <-> B, on fixed non-DFS 5 GHz channels.
//
// Phase 1 of the 5 GHz mesh backhaul (docs/design/mesh-5ghz.md). Plain
// ESP-IDF (no Arduino core): the vendor raw path, esp_wifi_80211_tx + promiscuous RX, with
// the mesh backhaul's own frame (the Splanc Public Action frame, Rust `p2p::encode` via
// c5raw_ffi.rs). Measures, per channel / PHY rate / frame size / TX power:
//   - delivery (PDR) of broadcast bursts, and of ACKed unicasts (TX-done status),
//   - RSSI and noise floor at the receiver,
//   - airtime / throughput of back-to-back frames,
//   - round-trip latency (ping/pong) and the responder's turnaround,
//   - band time-sharing: the responder hops 5 GHz <-> 2.4 GHz (listen-only on 2.4) while
//     the initiator sends on 5 GHz, plus set_channel() switch times in and across bands,
//   - a passive occupancy survey of the non-DFS channels (frames heard, strongest RSSI).
//
// Roles: every node broadcasts HELLO on the home channel; the node with the higher MAC
// that hears a peer becomes the initiator and runs the suite, the other responds. All
// results print on the initiator's console as `RES ...` lines (B's counters come back in
// REPORT frames); `SUITE DONE` ends a run. Nothing is transmitted on 2.4 GHz.
#include <inttypes.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

#include "esp_event.h"
#include "esp_mac.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "nvs_flash.h"

// ---- Rust frame codec (c5raw_ffi.rs) ----------------------------------------------------
size_t c5m_encode(const uint8_t *da, const uint8_t *sa, uint16_t seq, const uint8_t *payload,
                  size_t len, uint8_t *out, size_t cap);
int32_t c5m_parse(const uint8_t *f, size_t len, uint8_t *sa_out);
uint32_t c5m_airtime_us(size_t bytes, uint32_t rate_kbps);

// ---- configuration ----------------------------------------------------------------------
#define HOME_CH 36   // boot/rendezvous channel (UNII-1, legal nearly everywhere)
#define TEST_CH 149  // rate/size/power/hop tests: UNII-3, the clean channel on the bench
#define HOME_POWER_Q 32  // esp_wifi_set_max_tx_power units (0.25 dBm): 8 dBm
#define P2P_OVERHEAD 30  // 802.11 header + Public Action prefix (p2p::OVERHEAD)
#define MESH_FRAME 280   // the mesh backhaul's largest frame: 30 + 250-byte MTU

enum { T_HELLO = 1, T_CMD, T_ACK, T_PING, T_PONG, T_BURST, T_REQ, T_REPORT };

typedef struct {
    const char *name;
    wifi_phy_mode_t mode;
    wifi_phy_rate_t rate;
    uint32_t kbps;
} rate_t;

static const rate_t RATES[] = {
    {"6M", WIFI_PHY_MODE_11A, WIFI_PHY_RATE_6M, 6000},
    {"12M", WIFI_PHY_MODE_11A, WIFI_PHY_RATE_12M, 12000},
    {"24M", WIFI_PHY_MODE_11A, WIFI_PHY_RATE_24M, 24000},
    {"54M", WIFI_PHY_MODE_11A, WIFI_PHY_RATE_54M, 54000},
    {"HT-MCS0", WIFI_PHY_MODE_HT20, WIFI_PHY_RATE_MCS0_LGI, 6500},
    {"HT-MCS7", WIFI_PHY_MODE_HT20, WIFI_PHY_RATE_MCS7_LGI, 65000},
    {"HE-MCS0", WIFI_PHY_MODE_HE20, WIFI_PHY_RATE_MCS0_LGI, 8600},
};
#define NRATES (sizeof(RATES) / sizeof(RATES[0]))

// One radio configuration, as A commands it.
typedef struct __attribute__((packed)) {
    uint8_t ch;
    uint8_t rate;     // index into RATES
    uint8_t power_q;  // 0.25 dBm
    uint8_t hop_ch;   // 0, or a 2.4 GHz channel B hops to (listen only)
    uint8_t dwell5_ms, dwell24_ms;
} cfg_t;

typedef struct __attribute__((packed)) {
    uint8_t type;
    uint8_t pad;
    uint16_t id;
    uint32_t seq;
    int64_t t;
    cfg_t cfg;
} msg_t;

typedef struct __attribute__((packed)) {
    uint8_t type;
    uint8_t pad;
    uint16_t id;
    uint32_t count, dup, bad_rate;
    int32_t rssi_sum;
    int8_t rssi_min, rssi_max, nf_min, nf_max;
    int64_t first_us, last_us;
    uint32_t hops, on5_us, on24_frames;
    uint32_t sw_same_us, sw_cross_us;  // worst set_channel() within 5 GHz / across bands
} report_t;

// ---- state ------------------------------------------------------------------------------
static uint8_t g_mac[6], g_peer[6];
static volatile bool g_have_peer;
static const uint8_t BCAST[6] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};
static cfg_t g_cfg = {HOME_CH, 0, HOME_POWER_Q, 0, 0, 0};
static uint16_t g_seq;

typedef struct {
    uint8_t buf[64];
    uint8_t len;
    int8_t rssi;
    uint16_t sig, dump;
    uint32_t hw_ts;  // rx_ctrl.timestamp (µs)
    int64_t rx_us;   // esp_timer in the RX callback
} rxmsg_t;
static QueueHandle_t g_rxq;  // control frames (everything but BURST) for the main task

// B's burst counters (written only from the RX callback; one test at a time).
static volatile uint16_t g_burst_id;
static volatile uint32_t g_count, g_dup, g_last_seq, g_on24;
static volatile int32_t g_rssi_sum;
static volatile int8_t g_rmin, g_rmax, g_nfmin, g_nfmax;
static volatile int64_t g_first, g_last;
static volatile uint8_t g_cur_ch = HOME_CH;
// Occupancy survey (any frame, any sender).
static volatile uint32_t g_any;
static volatile int8_t g_any_max;
// TX-done tallies (unicast ACK status).
static volatile uint32_t g_txd_ok, g_txd_fail;
static volatile uint32_t g_bad_rx;  // frames with rx_state != 0 (dropped)

static void tx_done(const esp_80211_tx_info_t *info) {
    if (info->tx_status == WIFI_SEND_SUCCESS)
        g_txd_ok++;
    else
        g_txd_fail++;
}

static void reset_counters(uint16_t id) {
    g_burst_id = id;
    g_count = g_dup = 0;
    g_last_seq = 0xffffffff;
    g_rssi_sum = 0;
    g_rmin = 127;
    g_rmax = -128;
    g_nfmin = 127;
    g_nfmax = -128;
    g_first = g_last = 0;
}

static void rx_cb(void *buf, wifi_promiscuous_pkt_type_t type) {
    const wifi_promiscuous_pkt_t *p = (const wifi_promiscuous_pkt_t *)buf;
    // sig_len = MPDU + FCS; dump_len over-reports (rounded up, junk after the MPDU), as the
    // C6 netstack's RX length does (mesh M3).
    int len = (int)p->rx_ctrl.sig_len - 4;
    int8_t rssi = p->rx_ctrl.rssi;
    g_any++;
    if (rssi > g_any_max) g_any_max = rssi;
    if (g_cur_ch < 15) g_on24++;
    if (len < P2P_OVERHEAD + 4 || len > 1600) return;
    // Promiscuous RX also hands up frames that failed reception (bad FCS): rx_state != 0.
    // Run 3 counted such frames as REPORTs/PONGs on noisy channels and at MCS7.
    if (p->rx_ctrl.rx_state != 0) {
        g_bad_rx++;
        return;
    }
    uint8_t sa[6];
    int32_t off = c5m_parse(p->payload, (size_t)len, sa);
    if (off < 0) return;
    const uint8_t *body = p->payload + off;
    int blen = len - off;
    int64_t now = esp_timer_get_time();
    if (body[0] == T_BURST && blen >= 8) {
        uint16_t id;
        uint32_t seq;
        memcpy(&id, body + 2, 2);
        memcpy(&seq, body + 4, 4);
        if (id != g_burst_id) reset_counters(id);  // a new burst (A numbers each one)
        if (seq == g_last_seq) {
            g_dup++;
            return;
        }
        g_last_seq = seq;
        if (!g_count) g_first = now;
        g_last = now;
        g_count++;
        g_rssi_sum += rssi;
        if (rssi < g_rmin) g_rmin = rssi;
        if (rssi > g_rmax) g_rmax = rssi;
        int8_t nf = p->rx_ctrl.noise_floor;
        if (nf < g_nfmin) g_nfmin = nf;
        if (nf > g_nfmax) g_nfmax = nf;
        return;
    }
    if (blen > (int)sizeof(((rxmsg_t *)0)->buf)) blen = sizeof(((rxmsg_t *)0)->buf);
    rxmsg_t m = {.len = (uint8_t)blen, .rssi = rssi, .sig = p->rx_ctrl.sig_len,
                 .dump = p->rx_ctrl.dump_len, .hw_ts = p->rx_ctrl.timestamp, .rx_us = now};
    memcpy(m.buf, body, blen);
    if (!g_have_peer && body[0] == T_HELLO) {
        memcpy(g_peer, sa, 6);
        g_have_peer = true;
    }
    xQueueSend(g_rxq, &m, 0);  // wifi task context: never block it
}

static esp_err_t send_raw(const uint8_t *da, const void *payload, size_t len) {
    static uint8_t frame[1600];
    size_t n = c5m_encode(da, g_mac, g_seq++, payload, len, frame, sizeof frame);
    if (!n) return ESP_ERR_INVALID_SIZE;
    return esp_wifi_80211_tx(WIFI_IF_STA, frame, (int)n, true);
}

// Send, retrying while the driver's TX queue is full (bounded).
static esp_err_t send_wait(const uint8_t *da, const void *payload, size_t len) {
    for (int i = 0; i < 2000; i++) {
        esp_err_t e = send_raw(da, payload, len);
        if (e != ESP_ERR_NO_MEM) return e;
        esp_rom_delay_us(20);
    }
    return ESP_ERR_TIMEOUT;
}

static uint32_t set_channel_timed(uint8_t ch) {
    int64_t t0 = esp_timer_get_time();
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    g_cur_ch = ch;
    return (uint32_t)(esp_timer_get_time() - t0);
}

// Apply a radio config. esp_wifi_config_80211_tx rejects a 5 GHz PHY mode (11a/HT/HE)
// while the radio sits on a 2.4 GHz channel, so tune first, then set the rate.
static void apply_cfg(const cfg_t *c) {
    esp_wifi_set_max_tx_power((int8_t)c->power_q);
    set_channel_timed(c->ch);
    wifi_tx_rate_config_t rc = {.phymode = RATES[c->rate].mode, .rate = RATES[c->rate].rate};
    esp_err_t e = esp_wifi_config_80211_tx(WIFI_IF_STA, &rc);
    if (e != ESP_OK) printf("WARN config_80211_tx %s: %s\n", RATES[c->rate].name, esp_err_to_name(e));
    g_cfg = *c;
}

static bool wait_msg(uint8_t type, uint16_t id, rxmsg_t *out, int ms) {
    int64_t end = esp_timer_get_time() + (int64_t)ms * 1000;
    while (esp_timer_get_time() < end) {
        rxmsg_t m;
        if (xQueueReceive(g_rxq, &m, pdMS_TO_TICKS(5)) != pdTRUE) continue;
        uint16_t mid;
        memcpy(&mid, m.buf + 2, 2);
        if (m.buf[0] == type && mid == id) {
            if (out) *out = m;
            return true;
        }
    }
    return false;
}

// ---- responder (B) ----------------------------------------------------------------------
static void responder(void) {
    cfg_t home = {HOME_CH, 0, HOME_POWER_Q, 0, 0, 0};
    int64_t last_heard = esp_timer_get_time();
    uint32_t sw_same = 0, sw_cross = 0, hops = 0, on5 = 0;
    printf("ROLE responder\n");
    for (;;) {
        rxmsg_t m;
        // Hop mode: alternate 5 GHz (g_cfg.ch) and a 2.4 GHz listen channel.
        if (g_cfg.hop_ch) {
            int64_t t = esp_timer_get_time();
            vTaskDelay(pdMS_TO_TICKS(g_cfg.dwell5_ms));
            on5 += (uint32_t)(esp_timer_get_time() - t);
            uint32_t d = set_channel_timed(g_cfg.hop_ch);
            if (d > sw_cross) sw_cross = d;
            vTaskDelay(pdMS_TO_TICKS(g_cfg.dwell24_ms));
            d = set_channel_timed(g_cfg.ch);
            if (d > sw_cross) sw_cross = d;
            hops++;
        }
        if (xQueueReceive(g_rxq, &m, pdMS_TO_TICKS(g_cfg.hop_ch ? 0 : 20)) != pdTRUE) {
            int64_t heard = g_last > last_heard ? g_last : last_heard;
            if (esp_timer_get_time() - heard > 6000000 && g_cfg.ch != HOME_CH) {
                printf("B: silence on ch %u, back home\n", g_cfg.ch);
                apply_cfg(&home);
                last_heard = esp_timer_get_time();
            }
            continue;
        }
        last_heard = esp_timer_get_time();
        msg_t in;
        memset(&in, 0, sizeof in);
        memcpy(&in, m.buf, m.len < sizeof in ? m.len : sizeof in);
        if (in.type == T_PING) {
            msg_t r = in;
            r.type = T_PONG;
            uint8_t pl[MESH_FRAME - P2P_OVERHEAD];
            memset(pl, 0x5a, sizeof pl);
            int64_t t2 = m.rx_us, t3 = esp_timer_get_time();
            int64_t ta = t3 - t2;  // turnaround: RX callback -> this send
            memcpy(pl, &r, sizeof r);
            memcpy(pl + sizeof r, &ta, 8);
            memcpy(pl + sizeof r + 8, &t2, 8);
            memcpy(pl + sizeof r + 16, &t3, 8);
            size_t n = in.pad ? in.pad : sizeof r + 24;
            if (n < sizeof r + 24) n = sizeof r + 24;
            send_wait(BCAST, pl, n);
        } else if (in.type == T_CMD) {
            msg_t r = in;
            r.type = T_ACK;
            for (int i = 0; i < 3; i++) send_wait(BCAST, &r, sizeof r);
            vTaskDelay(pdMS_TO_TICKS(30));
            bool cross = (in.cfg.ch < 15) != (g_cfg.ch < 15);
            int64_t t0 = esp_timer_get_time();
            apply_cfg(&in.cfg);
            // pure set_channel cost (apply_cfg also restarts the driver)
            uint32_t d = set_channel_timed(in.cfg.ch == 36 ? 40 : 36);
            uint32_t d2 = set_channel_timed(in.cfg.ch);
            if (d2 > d) d = d2;
            if (!cross && d > sw_same) sw_same = d;
            (void)t0;
            hops = on5 = 0;
            g_on24 = 0;
            printf("B: cfg ch=%u rate=%s pq=%u hop=%u/%u/%u\n", in.cfg.ch, RATES[in.cfg.rate].name,
                   in.cfg.power_q, in.cfg.hop_ch, in.cfg.dwell5_ms, in.cfg.dwell24_ms);
        } else if (in.type == T_REQ) {
            if (g_cfg.hop_ch) {  // stop hopping, stay on 5 GHz
                g_cfg.hop_ch = 0;
                set_channel_timed(g_cfg.ch);
            }
            bool same = in.id == g_burst_id;
            report_t r = {.type = T_REPORT, .id = in.id, .count = same ? g_count : 0, .dup = g_dup,
                          .rssi_sum = g_rssi_sum, .rssi_min = g_rmin, .rssi_max = g_rmax,
                          .nf_min = g_nfmin, .nf_max = g_nfmax, .first_us = g_first,
                          .last_us = g_last, .hops = hops, .on5_us = on5, .on24_frames = g_on24,
                          .sw_same_us = sw_same, .sw_cross_us = sw_cross};
            for (int i = 0; i < 2; i++) send_wait(BCAST, &r, sizeof r);
        }
    }
}

// ---- initiator (A) ----------------------------------------------------------------------
static uint16_t g_test_id = 100;

static bool command(const cfg_t *c) {
    msg_t m = {.type = T_CMD, .id = ++g_test_id, .cfg = *c};
    bool ok = false;
    for (int i = 0; i < 20 && !ok; i++) {
        send_wait(BCAST, &m, sizeof m);
        ok = wait_msg(T_ACK, m.id, NULL, 50);
    }
    if (!ok && (g_cfg.ch != HOME_CH || g_cfg.rate != 0)) {
        // B is unreachable on the current config (e.g. a rate it cannot decode): B falls back
        // home after 6 s of silence, so rendezvous there at the base rate and retry for 10 s.
        cfg_t home = {HOME_CH, 0, HOME_POWER_Q, 0, 0, 0};
        apply_cfg(&home);
        printf("A: cmd id=%u unanswered, rendezvous on home ch %u\n", m.id, HOME_CH);
        for (int i = 0; i < 200 && !ok; i++) {
            send_wait(BCAST, &m, sizeof m);
            ok = wait_msg(T_ACK, m.id, NULL, 50);
        }
    }
    if (!ok) {
        printf("RES cmd_fail id=%u ch=%u\n", m.id, c->ch);
        return false;
    }
    vTaskDelay(pdMS_TO_TICKS(10));
    apply_cfg(c);
    vTaskDelay(pdMS_TO_TICKS(200));  // B: ack + 30 ms + its own apply_cfg
    xQueueReset(g_rxq);
    return true;
}

static bool request_report(report_t *r) {
    msg_t q = {.type = T_REQ, .id = g_test_id};
    for (int i = 0; i < 30; i++) {
        send_wait(BCAST, &q, sizeof q);
        rxmsg_t m;
        if (wait_msg(T_REPORT, q.id, &m, 60)) {
            memcpy(r, m.buf, sizeof *r);
            return true;
        }
    }
    printf("RES report_fail id=%u\n", q.id);
    return false;
}

// Ping/pong: RTT, B's turnaround, and a two-way clock-offset estimate per exchange
// (t1 A send, t2 B RX callback, t3 B send, t4 A RX callback; esp_timer µs on each side):
// its spread is what a mesh time sync over this vendor raw path would see.
static void ping_test(const char *tag, int n, size_t frame_len) {
    int ok = 0;
    int64_t sum = 0, mn = INT64_MAX, mx = 0, ta_sum = 0, cb_min = INT64_MAX, cb_max = INT64_MIN;
    double off_sum = 0, off_sq = 0;
    static int64_t rtts[200], owd[200];
    if (frame_len - P2P_OVERHEAD < sizeof(msg_t) + 24) frame_len = P2P_OVERHEAD + sizeof(msg_t) + 24;
    for (int i = 0; i < n && i < 200; i++) {
        msg_t m = {.type = T_PING, .id = g_test_id, .seq = (uint32_t)i};
        m.pad = (uint8_t)(frame_len - P2P_OVERHEAD);  // B answers with the same size
        uint8_t pl[MESH_FRAME - P2P_OVERHEAD];
        memset(pl, 0xa5, sizeof pl);
        memcpy(pl, &m, sizeof m);
        int64_t t1 = esp_timer_get_time();
        send_wait(BCAST, pl, frame_len - P2P_OVERHEAD);
        rxmsg_t r;
        int64_t end = t1 + 50000;
        bool got = false;
        while (!got && esp_timer_get_time() < end) {
            if (!wait_msg(T_PONG, g_test_id, &r, 10)) continue;
            msg_t pm;
            memcpy(&pm, r.buf, sizeof pm);
            if (pm.seq != (uint32_t)i || r.len < sizeof pm + 24) continue;
            int64_t ta, t2, t3, t4 = r.rx_us;
            memcpy(&ta, r.buf + sizeof pm, 8);
            memcpy(&t2, r.buf + sizeof pm + 8, 8);
            memcpy(&t3, r.buf + sizeof pm + 16, 8);
            int64_t rtt = t4 - t1;
            double off = ((double)(t2 - t1) + (double)(t3 - t4)) / 2;
            rtts[ok] = rtt;
            owd[ok] = ((t4 - t1) - (t3 - t2)) / 2;
            sum += rtt;
            ta_sum += ta;
            off_sum += off;
            off_sq += off * off;
            int64_t cb = r.rx_us - (int64_t)r.hw_ts;  // callback latency + clock offset
            if (cb < cb_min) cb_min = cb;
            if (cb > cb_max) cb_max = cb;
            if (rtt < mn) mn = rtt;
            if (rtt > mx) mx = rtt;
            ok++;
            got = true;
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
    for (int k = 0; k < 2; k++) {  // sort rtts and one-way delays (n <= 200)
        int64_t *a = k ? owd : rtts;
        for (int i = 1; i < ok; i++) {
            int64_t v = a[i];
            int j = i - 1;
            while (j >= 0 && a[j] > v) {
                a[j + 1] = a[j];
                j--;
            }
            a[j + 1] = v;
        }
    }
    double om = ok ? off_sum / ok : 0, osd = ok > 1 ? off_sq / ok - om * om : 0;
    printf("RES ping %s ch=%u rate=%s len=%u n=%d ok=%d rtt_us min=%" PRId64 " med=%" PRId64
           " p95=%" PRId64 " max=%" PRId64 " avg=%" PRId64 " b_turn_avg=%" PRId64
           " oneway_med_us=%" PRId64 " offset_sd_us=%.1f cb_minus_hwts_spread_us=%" PRId64 "\n",
           tag, g_cfg.ch, RATES[g_cfg.rate].name, (unsigned)frame_len, n, ok, ok ? mn : 0,
           ok ? rtts[ok / 2] : 0, ok ? rtts[(ok * 95) / 100] : 0, mx, ok ? sum / ok : 0,
           ok ? ta_sum / ok : 0, ok ? owd[ok / 2] : 0, osd > 0 ? __builtin_sqrt(osd) : 0,
           ok ? cb_max - cb_min : 0);
}

// Back-to-back burst of `n` frames of `frame_len` bytes (broadcast or unicast to B).
static void burst_test(const char *tag, int n, size_t frame_len, bool unicast) {
    uint8_t pl[1500];
    memset(pl, 0x3c, sizeof pl);
    pl[0] = T_BURST;
    uint16_t id = ++g_test_id;
    memcpy(pl + 2, &id, 2);
    g_txd_ok = g_txd_fail = 0;
    int sent = 0, err = 0;
    int64_t t0 = esp_timer_get_time();
    for (int i = 0; i < n; i++) {
        uint32_t s = (uint32_t)i;
        memcpy(pl + 4, &s, 4);
        if (send_wait(unicast ? g_peer : BCAST, pl, frame_len - P2P_OVERHEAD) == ESP_OK)
            sent++;
        else
            err++;
    }
    int64_t t_tx = esp_timer_get_time() - t0;
    vTaskDelay(pdMS_TO_TICKS(100));
    report_t r;
    if (!request_report(&r)) return;
    int64_t span = r.count > 1 ? r.last_us - r.first_us : 0;
    uint32_t kbps = RATES[g_cfg.rate].kbps;
    printf("RES burst %s ch=%u rate=%s pq=%u len=%u %s n=%d sent=%d err=%d rx=%" PRIu32
           " dup=%" PRIu32 " pdr=%.1f%% txdone_ok=%" PRIu32 " txdone_fail=%" PRIu32
           " rssi avg=%.1f min=%d max=%d nf=%d..%d a_tx_us=%" PRId64 " b_span_us=%" PRId64
           " frame_us=%.1f model_airtime_us=%" PRIu32 " goodput_kbps=%.0f\n",
           tag, g_cfg.ch, RATES[g_cfg.rate].name, g_cfg.power_q, (unsigned)frame_len,
           unicast ? "uc" : "bc", n, sent, err, r.count, r.dup, 100.0 * r.count / n,
           (uint32_t)g_txd_ok, (uint32_t)g_txd_fail, r.count ? (double)r.rssi_sum / r.count : 0,
           r.rssi_min, r.rssi_max, r.nf_min, r.nf_max, t_tx, span,
           sent ? (double)t_tx / sent : 0, c5m_airtime_us(frame_len, kbps),
           span > 0 ? (double)(r.count - 1) * (frame_len - P2P_OVERHEAD) * 8 * 1000 / span : 0);
}

// Paced send on 5 GHz while B hops: delivery ~ B's 5 GHz duty cycle.
static void hop_test(uint8_t hop_ch, uint8_t d5, uint8_t d24) {
    cfg_t c = g_cfg;
    c.hop_ch = hop_ch;
    c.dwell5_ms = d5;
    c.dwell24_ms = d24;
    if (!command(&c)) return;
    uint8_t pl[MESH_FRAME - P2P_OVERHEAD];
    memset(pl, 0x77, sizeof pl);
    pl[0] = T_BURST;
    uint16_t id = ++g_test_id;
    memcpy(pl + 2, &id, 2);
    int n = 2000;  // one frame per ms for 2 s
    int64_t t0 = esp_timer_get_time();
    for (int i = 0; i < n; i++) {
        uint32_t s = (uint32_t)i;
        memcpy(pl + 4, &s, 4);
        send_wait(BCAST, pl, sizeof pl);
        int64_t next = t0 + (int64_t)(i + 1) * 1000;
        while (esp_timer_get_time() < next) vTaskDelay(1);
    }
    report_t r;
    if (!request_report(&r)) return;
    printf("RES hop 5G=ch%u 2G=ch%u dwell=%u/%u ms n=%d rx=%" PRIu32 " pdr=%.1f%% hops=%" PRIu32
           " on5_ms=%" PRIu32 " frames_heard_on_2g=%" PRIu32 " sw_cross_max_us=%" PRIu32
           " sw_same_max_us=%" PRIu32 "\n",
           c.ch, hop_ch, d5, d24, n, r.count, 100.0 * r.count / n, r.hops, r.on5_us / 1000,
           r.on24_frames, r.sw_cross_us, r.sw_same_us);
    c.hop_ch = 0;
    command(&c);
}

static void survey(void) {
    static const uint8_t CH[] = {36, 40, 44, 48, 149, 153, 157, 161, 165, 1, 6, 11};
    printf("RES survey (passive, 400 ms/channel, any frame)\n");
    for (size_t i = 0; i < sizeof CH; i++) {
        uint32_t d = set_channel_timed(CH[i]);
        g_any = 0;
        g_any_max = -128;
        vTaskDelay(pdMS_TO_TICKS(400));
        printf("RES survey ch=%u frames=%" PRIu32 " max_rssi=%d switch_us=%" PRIu32 "\n", CH[i],
               (uint32_t)g_any, g_any ? g_any_max : 0, d);
    }
    set_channel_timed(g_cfg.ch);
}

static void initiator(void) {
    printf("ROLE initiator peer=" MACSTR "\n", MAC2STR(g_peer));
    cfg_t c = {HOME_CH, 0, HOME_POWER_Q, 0, 0, 0};
    // 1. every non-DFS channel at 6 Mb/s: latency + mesh-frame delivery
    static const uint8_t CHS[] = {36, 40, 44, 48, 149, 157, 165};
    for (size_t i = 0; i < sizeof CHS; i++) {
        c.ch = CHS[i];
        c.rate = 0;
        if (!command(&c)) continue;
        ping_test("chan", 100, MESH_FRAME);
        burst_test("chan", 500, MESH_FRAME, false);
    }
    // 2. PHY rates on 36, broadcast + unicast, mesh-sized frames
    c.ch = TEST_CH;
    for (uint8_t r = 0; r < NRATES; r++) {
        c.rate = r;
        if (!command(&c)) continue;
        burst_test("rate", 500, MESH_FRAME, false);
        burst_test("rate", 500, MESH_FRAME, true);
        ping_test("rate", 50, MESH_FRAME);
    }
    // 3. frame sizes at 6 and 24 Mb/s
    static const uint16_t SIZES[] = {64, 128, MESH_FRAME, 600, 1400};
    for (uint8_t r = 0; r <= 2; r += 2) {
        c.rate = r;
        if (!command(&c)) continue;
        for (size_t i = 0; i < sizeof SIZES / sizeof SIZES[0]; i++) {
            burst_test("size", 300, SIZES[i], false);
            ping_test("size", 30, SIZES[i] < 64 ? 64 : (SIZES[i] > MESH_FRAME ? MESH_FRAME : SIZES[i]));
        }
    }
    // 4. TX power: 2 dBm and 8 dBm (the bench boards are centimetres apart)
    c.rate = 0;
    static const uint8_t PQ[] = {8, 20, 32};
    for (size_t i = 0; i < sizeof PQ; i++) {
        c.power_q = PQ[i];
        if (!command(&c)) continue;
        burst_test("power", 300, MESH_FRAME, false);
    }
    c.power_q = HOME_POWER_Q;
    c.ch = TEST_CH;
    if (command(&c)) {
        // 5. one radio, two bands: B hops 5 GHz <-> 2.4 GHz (listen-only)
        hop_test(6, 50, 50);
        hop_test(6, 20, 20);
        hop_test(6, 90, 10);
    }
    // 6. the channel sweep again (interference varies), back to the home channel last
    c.rate = 0;
    for (size_t i = 0; i < sizeof CHS; i++) {
        c.ch = CHS[i];
        if (!command(&c)) continue;
        burst_test("chan2", 500, MESH_FRAME, false);
    }
    c.ch = HOME_CH;
    command(&c);
    printf("RES bad_rx_frames_dropped=%" PRIu32 "\n", (uint32_t)g_bad_rx);
    printf("SUITE DONE\n");
}

void app_main(void) {
    esp_err_t e = nvs_flash_init();
    if (e == ESP_ERR_NVS_NO_FREE_PAGES || e == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    g_rxq = xQueueCreate(32, sizeof(rxmsg_t));
    esp_read_mac(g_mac, ESP_MAC_WIFI_STA);
    printf("\nc5raw: ESP32-C5 raw 802.11 5 GHz link test, mac " MACSTR "\n", MAC2STR(g_mac));

    wifi_init_config_t wc = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&wc));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    // Regulatory: fixed non-DFS channels only (UNII-1 36-48, UNII-3 149-165), low power.
    ESP_ERROR_CHECK(esp_wifi_set_country_code("US", false));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_ERROR_CHECK(esp_wifi_set_band_mode(WIFI_BAND_MODE_AUTO));
    wifi_promiscuous_filter_t f = {.filter_mask = WIFI_PROMIS_FILTER_MASK_ALL};
    esp_wifi_set_promiscuous_filter(&f);
    esp_wifi_set_promiscuous_rx_cb(rx_cb);
    esp_wifi_register_80211_tx_cb(tx_done);
    esp_wifi_set_ps(WIFI_PS_NONE);
    esp_wifi_set_promiscuous(true);
    apply_cfg(&g_cfg);
    printf("radio up: ch %u, %s, max power %d (0.25 dBm)\n", g_cfg.ch, RATES[g_cfg.rate].name,
           g_cfg.power_q);

    survey();  // before any TX: what each node hears on the candidate channels
    // Find the peer: HELLO every 200 ms until one is heard (plus a few more so it hears us).
    msg_t hello = {.type = T_HELLO};
    int extra = 10;
    while (!g_have_peer || extra-- > 0) {
        send_wait(BCAST, &hello, sizeof hello);
        vTaskDelay(pdMS_TO_TICKS(200));
    }
    xQueueReset(g_rxq);
    printf("peer " MACSTR "\n", MAC2STR(g_peer));
    if (memcmp(g_mac, g_peer, 6) > 0) {
        vTaskDelay(pdMS_TO_TICKS(500));
        initiator();
        for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    responder();
}
