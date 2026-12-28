// TEST ONLY (branch lab/mini-field): the field data log's C++ half (lab.rs has the format and
// the beat; //tools/minilab reads it). Included once, by main.cpp.
//
//   LAB            what is on            LAB LOG on|off     the data log
//   LAB MIC on|off listen while the mesh is on (default on)
//   LAB LED on|off the beat on the LEDs (default on)
//   LAB PASS 0|1|2|3      (diagnosis) the render pass between the flashes: never, every 144 ms, a
//                         pause of that length instead, at uneven times (default)
//   LAB SYNTH <bpm>|off   a click track made from mesh time in place of the microphone
//   LAB PCM <seconds>     raw microphone samples, at most 20 s
//   LAB HOP on [s] [csi]|off    all lamps range on channels 1, 6 and 11 in turn, for 60 s (at most 600), at
//                         home between; LAB HOP: the state (@W); LAB HOP dump <i> <n>: lines @V
// The same commands work over Wi-Fi: a datagram to udp/9001 (the answer comes from there).
//   LAB MARK <text>       one line `@M t text` back: where a turntable stands, for example
//   LAB CSI on|off        four channel responses a second, of frames from other lamps:
//                         @I t sender rssi format flags rx-time length offset hex
#pragma once

extern "C" {
// Rust's data-log lines, whole (the log's lock keeps them from mixing).
void lm_lab_text(const uint8_t *s, uint32_t n) { Log().write(s, n); }
}

#if defined(LM_MINI_LAB)
extern "C" {
void lm_lab_tick(uint32_t now_ms, bool mesh_on);
bool lm_lab_frame(uint32_t *out, int64_t *off);
bool lm_lab_pcm(int32_t on);
void lm_lab_set(uint32_t what, uint32_t v);
uint32_t lm_lab_synth(void);
void ns_mac_csi(bool on);
void lm_lab_hop(uint32_t ms, bool csi);
uint32_t lm_lab_hop_ex(uint8_t *out, uint32_t cap);
uint32_t ns_mac_csi_log(uint8_t *buf, uint32_t cap, uint32_t *lost);
uint32_t lm_lab_hop_line(uint32_t i, uint8_t *out, uint32_t cap);
uint32_t ns_mac_csi_take(uint8_t *head, uint8_t *out, uint32_t *seen);
}

static bool g_lab_csi = false;

// A command that came over Wi-Fi, run by the next loop pass; its answers go back the same way.
static char g_lab_net[48];
static volatile bool g_lab_net_due = false;
static bool g_lab_to_net = false;
extern "C" void lm_lab_net_cmd(const uint8_t *d, size_t n) {
  if (g_lab_net_due || n < 5 || n >= sizeof g_lab_net || strncasecmp((const char *)d, "LAB ", 4) != 0) return;
  memcpy(g_lab_net, d, n);
  g_lab_net[n] = 0;
  while (n > 0 && (uint8_t)g_lab_net[n - 1] <= ' ') g_lab_net[--n] = 0;
  g_lab_net_due = true;
}
// LAB HOP on <s> csi: the channel responses of a visit are kept in one block and go out from the
// home channel as datagrams `LC`, visit (2), offset (2), size (2), channel, lost, then the bytes.
static constexpr uint32_t kWalkCsiCap = 4096;
static uint8_t *g_walk_csi = nullptr;
static uint32_t g_walk_csi_n = 0, g_walk_csi_at = 0, g_walk_csi_lost = 0, g_walk_csi_v = 0;
static uint32_t g_walk_csi_used_ms = 0;
extern "C" void lm_lab_walk(uint32_t v) {
  if (v & 0x100) {
    if (!g_walk_csi && esp_get_free_heap_size() > kWalkCsiCap + 20000) g_walk_csi = (uint8_t *)malloc(kWalkCsiCap + 10);
    if (!g_walk_csi) return;
    g_walk_csi_v = v;
    g_walk_csi_n = g_walk_csi_at = 0;  // what wasn't sent of the visit before is lost
    ns_mac_csi_log(g_walk_csi + 10, kWalkCsiCap, nullptr);
    ns_mac_csi(true);
  } else if (v == 0 && g_walk_csi_v != 0) {
    ns_mac_csi(g_lab_csi);
    g_walk_csi_n = ns_mac_csi_log(nullptr, 0, &g_walk_csi_lost);
    g_walk_csi_v = v | (g_walk_csi_v & ~0x100u);
    g_walk_csi_used_ms = millis();
  }
}
static void lab_walk_csi() {
  static uint32_t at = 0;
  if (!g_walk_csi || (g_walk_csi_v & 0x100)) return;
  if (g_walk_csi_at >= g_walk_csi_n) {
    // Then the raw stamps of the exchanges known by now: `LX`, count, 0, then 32 bytes each. The block
    // is free: its responses are out.
    if ((int32_t)(millis() - at) >= 0) {
      at = millis() + 20;
      const uint32_t k = lm_lab_hop_ex(g_walk_csi + 4, 32 * 32);
      if (k > 0) {
        g_walk_csi[0] = 'L', g_walk_csi[1] = 'X', g_walk_csi[2] = (uint8_t)k, g_walk_csi[3] = 0;
        netstack_log_send(g_walk_csi, 4 + 32 * k);
        g_walk_csi_used_ms = millis();
      }
    }
    if (millis() - g_walk_csi_used_ms > 10000) {  // the walk is over
      free(g_walk_csi);
      g_walk_csi = nullptr;
      g_walk_csi_v = 0;
    }
    return;
  }
  if ((int32_t)(millis() - at) < 0) return;
  at = millis() + 10;
  const uint32_t left = g_walk_csi_n - g_walk_csi_at, n = left > 1080 ? 1080 : left;
  const uint32_t visit = g_walk_csi_v >> 16;
  // The head goes over what was sent before (the block starts 10 bytes in).
  uint8_t *b = g_walk_csi + g_walk_csi_at;
  const uint8_t h[10] = {'L', 'C', (uint8_t)visit, (uint8_t)(visit >> 8), (uint8_t)g_walk_csi_at,
                         (uint8_t)(g_walk_csi_at >> 8), (uint8_t)g_walk_csi_n, (uint8_t)(g_walk_csi_n >> 8),
                         (uint8_t)g_walk_csi_v, (uint8_t)(g_walk_csi_lost > 255 ? 255 : g_walk_csi_lost)};
  memcpy(b, h, sizeof h);
  if (netstack_log_send(b, n + sizeof h) >= 0) g_walk_csi_at += n;
}
// Lines [next, end) of the walk's read-out, one each 8 ms.
static uint32_t g_lab_dump_next = 0, g_lab_dump_end = 0;
static bool g_lab_dump_net = false;
static void lab_dump() {
  static uint32_t at = 0;
  if (g_lab_dump_next >= g_lab_dump_end || (int32_t)(millis() - at) < 0) return;
  at = millis() + 8;
  uint8_t b[300];
  const uint32_t n = lm_lab_hop_line(g_lab_dump_next, b, sizeof b - 1);
  if (n == 0) {
    g_lab_dump_next = g_lab_dump_end = 0;
    return;
  }
  b[n] = '\n';
  if (g_lab_dump_net) {
    if (netstack_log_send(b, n + 1) < 0) return;  // no transmit buffer: again in a moment
  } else {
    lm_lab_text(b, n + 1);
  }
  g_lab_dump_next++;
}

// Loop task, under the player mutex, like the receive calls.
static void lab_csi() {
  static uint32_t next = 0, sum = 0;
  const uint32_t now = millis();
  if (!g_lab_csi || (int32_t)(now - next) < 0) return;
  next = now + 250;
  uint8_t h[16], d[256];
  uint32_t seen[4];
  const uint32_t len = ns_mac_csi_take(h, d, seen);
  const long long t = esp_timer_get_time();
  if ((int32_t)(now - sum) >= 0) {
    sum = now + 5000;
    Log().textf("@J %lld %lu %lu %lu %lu\n", t, (unsigned long)seen[0], (unsigned long)seen[1],
                (unsigned long)seen[2], (unsigned long)seen[3]);
  }
  for (uint32_t o = 0; o < len && o < sizeof(d); o += 64) {
    char x[129];
    uint32_t n = 0;
    for (; n < 64 && o + n < len && o + n < sizeof(d); n++) sprintf(x + 2 * n, "%02x", d[o + n]);
    Log().textf("@I %lld %02x%02x %d %u %u %lu %lu %lu %s\n", t, h[14], h[15], (int)(int8_t)h[0],
                h[1] & 15u, h[3] >> 2, (unsigned long)(h[4] | h[5] << 8 | h[6] << 16 | (uint32_t)h[7] << 24),
                (unsigned long)len, (unsigned long)o, x);
  }
}

// ota_app.cpp's ota_reboot{target: APP}: a restart in a moment, after the reply is out.
extern "C" void lm_lab_restart(void) { safe_start_request_restart(); }

static volatile bool g_lab_log = true, g_lab_led = true;
static bool g_lab_mic = true;
static uint32_t g_lab_pcm_end = 0;  // loop task; 0: not streaming

// The full render pass between the flashes: 0 never, 1 every 16 frames, 2 a pause of that length
// instead, 3 at uneven times.
static volatile int g_lab_pass = 3;
static uint32_t g_lab_pass_us = 0;  // render task: how long the last full render pass took

static int g_lab_pcm_req = -1;  // the console's LAB PCM, seconds

static bool lab_console(const char *line, size_t len);

// Every loop pass, under the player mutex.
static void lab_loop() {
  const uint32_t now = millis();
  static bool mesh = false;
  static uint32_t mesh_at = 0;
  if (now - mesh_at >= 500) {
    mesh_at = now;
    mesh = lm_mesh_tick_stack_free && lm_mesh_tick_stack_free() != UINT32_MAX;
  }
  lm_lab_tick(now, mesh);
  if (g_lab_pcm_req >= 0) {
    const int s = g_lab_pcm_req > 20 ? 20 : g_lab_pcm_req;
    g_lab_pcm_req = -1;
    const bool ok = lm_lab_pcm(s > 0);
    g_lab_pcm_end = ok && s > 0 ? (now + s * 1000) | 1 : 0;
    Log().printf("[lab] pcm %s\n", !ok ? "no room" : s > 0 ? "on" : "off");
  }
  if (g_lab_pcm_end != 0) {
    if ((int32_t)(now - g_lab_pcm_end) >= 0 || !lm_lab_pcm(-1)) {
      lm_lab_pcm(0);
      g_lab_pcm_end = 0;
      Log().printf("[lab] pcm done\n");
    }
  }
  lab_csi();
  if (g_lab_net_due) {
    g_lab_to_net = true;
    lab_console(g_lab_net, strlen(g_lab_net));
    g_lab_to_net = false;
    g_lab_net_due = false;
  }
  lab_dump();
  lab_walk_csi();
  static uint32_t next = 0;
  if (!g_lab_log || (int32_t)(now - next) < 0) return;
  next = now + 1000;
  Log().textf("@H %lld %u %d %lu %lu %lu %lu %lu\n", (long long)esp_timer_get_time(),
              (unsigned)(lm_incident_boot_count ? lm_incident_boot_count() : 0),
              (int)(temperatureRead() * 100.0f), (unsigned long)esp_get_free_heap_size(),
              (unsigned long)esp_get_minimum_free_heap_size(),
              (unsigned long)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
              (unsigned long)Log().dropped(), (unsigned long)lm_lab_synth());
}

static bool lab_console(const char *line, size_t len) {
  if (len < 3 || strncasecmp(line, "LAB", 3) != 0) return false;
  const char *a = line + 3;
  while (*a == ' ') a++;
  const char *v = strchr(a, ' ');
  v = v ? v + 1 : "";
  const bool on = strncasecmp(v, "off", 3) != 0;
  if (!strncasecmp(a, "LOG", 3)) {
    g_lab_log = on;
    lm_lab_set(0, on);
  } else if (!strncasecmp(a, "MIC", 3)) {
    g_lab_mic = on;
    lm_lab_set(1, on);
  } else if (!strncasecmp(a, "LED", 3)) {
    g_lab_led = on;
  } else if (!strncasecmp(a, "SYNTH", 5)) {
    const float bpm = atof(v);
    lm_lab_set(2, bpm >= 40 && bpm <= 240 ? (uint32_t)(bpm * 100 + 0.5f) : 0);
  } else if (!strncasecmp(a, "MARK", 4)) {
    char m[80];
    const int k = snprintf(m, sizeof m, "@M %lld %.40s\n", (long long)esp_timer_get_time(), v);
    if (g_lab_to_net) netstack_log_send((const uint8_t *)m, (size_t)k);
    lm_lab_text((const uint8_t *)m, (uint32_t)k);
    return true;
  } else if (!strncasecmp(a, "PASS", 4)) {
    g_lab_pass = atoi(v);
  } else if (!strncasecmp(a, "PCM", 3)) {
    g_lab_pcm_req = atoi(v);
  } else if (!strncasecmp(a, "CSI", 3)) {
    ns_mac_csi(on);
    g_lab_csi = on;
  } else if (!strncasecmp(a, "HOP", 3)) {
    if (!strncasecmp(v, "on", 2)) {
      const int s = atoi(v + 2);
      lm_lab_hop((uint32_t)(s <= 0 ? 60 : s > 600 ? 600 : s) * 1000, strstr(v, "csi") != nullptr);
    } else if (!strncasecmp(v, "off", 3)) {
      lm_lab_hop(0, false);
    } else {
      char *e = nullptr;
      const bool dump = !strncasecmp(v, "dump ", 5);
      g_lab_dump_next = dump ? strtoul(v + 5, &e, 10) : 0;
      g_lab_dump_end = g_lab_dump_next + (dump ? strtoul(e, nullptr, 10) : 1);
      g_lab_dump_net = g_lab_to_net;
      return true;
    }
  }
  char s[96];
  const int n = snprintf(s, sizeof s, "[lab] ok log=%d mic=%d led=%d synth=%lu\n", (int)g_lab_log,
                         (int)g_lab_mic, (int)g_lab_led, (unsigned long)lm_lab_synth());
  Log().printf("%s", s);
  if (g_lab_to_net) netstack_log_send((const uint8_t *)s, (size_t)n);
  return true;
}

// The render task, in place of the effect's frame while there is a beat: every LED flashes for
// the first eighth of the beat. The first frame of each beat is logged with the time its light
// was on (the transmit task's stamp, read a frame later). False: nothing to show.
static bool lab_frame() {
  static uint32_t last = 0, wait_count = 0, wait_phase = 0, wait_period = 0;
  static int64_t wait_start = 0, wait_beat = 0, wait_off = 0;
  if (!g_lab_led) return false;
  // @G t gap pass wait: this task came round late (µs since its last turn; of them in the full
  // render pass), and how long the LED output took to accept the last frame.
  static int64_t turn = 0;
  static uint32_t show_us = 0;
  const int64_t in = esp_timer_get_time();
  if (turn != 0 && in - turn > 15000 && g_lab_log)
    Log().textf("@G %lld %lu %lu %lu\n", (long long)in, (unsigned long)(in - turn),
                (unsigned long)g_lab_pass_us, (unsigned long)show_us);
  turn = in;
  g_lab_pass_us = 0;
  if (wait_start != 0) {
    taskENTER_CRITICAL(&g_lit_mux);
    const int64_t s = g_lit_start_us, lit = g_lit_us;
    taskEXIT_CRITICAL(&g_lit_mux);
    if (s >= wait_start) {
      if (s == wait_start && g_lab_log)
        Log().textf("@F %lld %lld %lu %lu %lu %ld\n", (long long)lit, (long long)(lit + wait_off),
                    (unsigned long)wait_count, (unsigned long)wait_phase, (unsigned long)wait_period,
                    (long)(lit - wait_beat));
      wait_start = 0;
    }
  }
  uint32_t o[3];
  int64_t off;
  const int64_t t = esp_timer_get_time();
  if (!lm_lab_frame(o, &off)) return false;
  const uint8_t v = o[0] < 125 ? 60 : 0;
  const uint32_t n = g_led_cap < LM_MAX_LEDS ? g_led_cap : LM_MAX_LEDS;
  for (uint32_t i = 0; i < n; i++) leds[i] = Rgb(v, v, v);
  if (o[1] != last && o[0] < 500) {
    last = o[1];
    wait_count = o[1], wait_phase = o[0], wait_period = o[2], wait_off = off;
    wait_beat = t - (int64_t)o[0] * o[2] / 1000;
    wait_start = t;
  }
  s_fx_frame_start_us = t;
  const int64_t show = esp_timer_get_time();
  led_show_async(true, n / 2, n - n / 2, nullptr);
  show_us = (uint32_t)(esp_timer_get_time() - show);
  return true;
}
#endif  // LM_MINI_LAB
