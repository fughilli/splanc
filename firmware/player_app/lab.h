// TEST ONLY (branch lab/mini-field): the field data log's C++ half (lab.rs has the format and
// the beat; //tools/minilab reads it). Included once, by main.cpp.
//
//   LAB            what is on            LAB LOG on|off     the data log
//   LAB MIC on|off listen while the mesh is on (default on)
//   LAB LED on|off the beat on the LEDs (default on)
//   LAB SYNTH <bpm>|off   a click track made from mesh time in place of the microphone
//   LAB PCM <seconds>     raw microphone samples, at most 20 s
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
uint32_t ns_mac_csi_take(uint8_t *head, uint8_t *out, uint32_t *seen);
}

static bool g_lab_csi = false;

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

static uint32_t g_lab_pass_us = 0;  // render task: how long the last full render pass took

static int g_lab_pcm_req = -1;  // the console's LAB PCM, seconds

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
  } else if (!strncasecmp(a, "PCM", 3)) {
    g_lab_pcm_req = atoi(v);
  } else if (!strncasecmp(a, "CSI", 3)) {
    ns_mac_csi(on);
    g_lab_csi = on;
  }
  Log().printf("[lab] ok log=%d mic=%d led=%d synth=%lu\n", (int)g_lab_log, (int)g_lab_mic,
               (int)g_lab_led, (unsigned long)lm_lab_synth());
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
