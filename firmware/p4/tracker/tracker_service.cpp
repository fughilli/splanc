// See tracker_service.h. The task loop is the bring-up image's (tracker.cpp) without
// its console prints: attach, handshake, then feed every report to lh_report.
//
// The kernel's slow solves (a pose bootstrap ~1.5 s, a station calibration several
// seconds) run on a worker task, not this one (lh_defer_solves): inline, the reports of
// that stretch waited behind it (or overflowed the queue), and the track it started was
// lost for want of light the moment it was made (PixieLamp2, 2026-11-17).
#include "firmware/p4/tracker/tracker_service.h"

#include <freertos/FreeRTOS.h>
#include <freertos/idf_additions.h>
#include <freertos/queue.h>
#include <esp_heap_caps.h>
#include <esp_task_wdt.h>
#include <esp_timer.h>
#include <freertos/task.h>
#include <stdio.h>
#include <string.h>

#include "firmware/p4/tracker/lh_p4.h"
#include "firmware/p4/tracker/tracker_start.h"
#include "firmware/p4/tracker/usb_tracker.h"


// ---------------------------------------------------------------- raw recording
//
// Batches (one UDP datagram each, <= kBatchMax):
//   "\0LHD" | seq u32 LE | records...
//   'F' set u8 | rtn i16 LE | len u8 | us i64 LE | data[len]     a feature exchange
//   'R' iface u8 | len u8 | us i64 LE | data[len]                 an input report
//   'D' count u32 LE                                              records dropped here
// The leading NUL tells them from console text on the same channel; seq shows UDP loss.
//
// The tracker task only copies records into a ring (never blocks: a full ring drops the
// record and counts it); a low-priority sender task packs the batches and sends them,
// paced, so recording neither slows the tracker nor bursts the radio.
extern "C" bool lm_dump_send(const uint8_t *data, size_t len);  // link_transport.cpp

namespace {
constexpr size_t kBatchMax = 1400;
constexpr size_t kRingCap = 128 * 1024;  // ~2 s of reports at full rate
constexpr int64_t kRecordHoldUs = 15 * 1000 * 1000;
constexpr TickType_t kPace = pdMS_TO_TICKS(4);      // at most one datagram per 4 ms
constexpr TickType_t kMaxWait = pdMS_TO_TICKS(50);  // a part-filled batch waits at most this
volatile int64_t g_record_until_us = 0;  // set by tracker_service_record (any task)
bool g_recording = false;                // tracker task
int g_prio = 0;                          // the tracker task's (tracker_service_start)
uint8_t *g_ring = nullptr;               // PSRAM
volatile size_t g_ring_head = 0, g_ring_tail = 0;  // producer: tracker task; consumer: sender
volatile uint32_t g_rec_dropped = 0;
uint32_t g_rec_sent = 0, g_rec_unsent = 0, g_seq = 0;

size_t ring_used() { return (g_ring_head - g_ring_tail) % kRingCap; }

// Tracker task: one whole record (its first byte is its type; lengths follow the format).
void rec_put(const uint8_t *rec, size_t n) {
  if (!g_ring || n + 1 >= kRingCap - ring_used()) {
    g_rec_dropped = g_rec_dropped + 1;
    return;
  }
  size_t h = g_ring_head;
  for (size_t i = 0; i < n; i++) g_ring[(h + i) % kRingCap] = rec[i];
  g_ring_head = (h + n) % kRingCap;
}

// Length of the record at ring offset `t` (its header is in the ring).
size_t rec_len_at(size_t t) {
  const uint8_t k = g_ring[t % kRingCap];
  if (k == 'R') return 11 + g_ring[(t + 2) % kRingCap];
  if (k == 'F') return 13 + g_ring[(t + 4) % kRingCap];
  return 5;  // 'D'
}

constexpr uint32_t kRecStack = 4608;  // stack_bound_p4.json "lhrec"
void rec_sender(void *) {
  uint8_t batch[kBatchMax];
  uint32_t reported_drops = 0;
  TickType_t last = xTaskGetTickCount();
  for (;;) {
    vTaskDelay(kPace);
    // A full batch, or what there is after kMaxWait: ~30 datagrams/s at the full report
    // rate, not one per tick.
    if (ring_used() == 0) continue;
    if (ring_used() < kBatchMax - 16 && xTaskGetTickCount() - last < kMaxWait) continue;
    last = xTaskGetTickCount();
    memcpy(batch, "\0LHD", 4);
    memcpy(batch + 4, &g_seq, 4);
    size_t n = 8;
    const uint32_t drops = g_rec_dropped;
    if (drops != reported_drops) {
      batch[n] = 'D';
      memcpy(batch + n + 1, &drops, 4);
      n += 5;
      reported_drops = drops;
    }
    while (ring_used() > 0) {
      const size_t t = g_ring_tail, len = rec_len_at(t);
      if (n + len > kBatchMax) break;
      for (size_t i = 0; i < len; i++) batch[n + i] = g_ring[(t + i) % kRingCap];
      n += len;
      g_ring_tail = (t + len) % kRingCap;
    }
    if (lm_dump_send(batch, n)) {
      g_rec_sent++;
    } else {
      g_rec_unsent++;
    }
    g_seq++;
  }
}

void rec_report(const TrackerReport &r) {
  uint8_t b[11 + 64];
  b[0] = 'R';
  b[1] = r.iface;
  b[2] = r.len;
  memcpy(b + 3, &r.us, 8);
  memcpy(b + 11, r.data, r.len);
  rec_put(b, 11 + r.len);
}

void rec_log(const char *fmt, unsigned a, unsigned b, unsigned c) {
  char m[128];
  const int n = snprintf(m, sizeof m, fmt, a, b, c);
  p4_log(reinterpret_cast<const uint8_t *>(m), n > 0 ? (size_t)n : 0);
}

// Tracker task: start / stop as asked.
void rec_features() {
  for (size_t i = 0; i < tracker_feature_count(); i++) {
    const TrackerFeature *f = tracker_feature(i);
    uint8_t b[13 + 72];
    b[0] = 'F';
    b[1] = f->set;
    memcpy(b + 2, &f->rtn, 2);
    b[4] = f->len;
    memcpy(b + 5, &f->us, 8);
    memcpy(b + 13, f->data, f->len);
    rec_put(b, 13 + f->len);
  }
}

void rec_tick(int64_t now) {
  const bool want = now < g_record_until_us;
  // The feature exchanges again every 10 s: a recorder that lost them (UDP) or joined
  // late still gets the handshake the replay needs (it keeps one copy).
  static int64_t features_us = 0;
  if (want && g_recording && now - features_us >= 10 * 1000 * 1000) {
    features_us = now;
    rec_features();
  }
  if (want && !g_recording) {
    features_us = now;
    if (!g_ring) {
      g_ring = static_cast<uint8_t *>(heap_caps_malloc(kRingCap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
      if (!g_ring) return;
      // Above the solve worker (g_prio - 1): at 2 it starved behind an 11 s solve and a
      // recording of a stuck lamp came out empty. It sleeps between sends.
      // Stack in PSRAM: it only sends, never touches flash (p4_stack_bound_test).
      if (xTaskCreatePinnedToCoreWithCaps(rec_sender, "lhrec", kRecStack, nullptr, g_prio > 2 ? g_prio : 2, nullptr, 1,
                                          MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT) != pdPASS) {
        heap_caps_free(g_ring);
        g_ring = nullptr;
        return;
      }
    }
    g_recording = true;
    g_rec_sent = g_rec_unsent = 0;
    g_rec_dropped = 0;
    rec_features();
    rec_log("[tracker] recording to the log subscriber (%u feature exchanges, ring %u KB, pace %u ms)", (unsigned)tracker_feature_count(), (unsigned)(kRingCap / 1024), 4);
  } else if (!want && g_recording) {
    g_recording = false;
    rec_log("[tracker] recording stopped: %u batches sent, %u not, %u records dropped (ring full)", g_rec_sent,
            g_rec_unsent, g_rec_dropped);
  }
}
}  // namespace

void tracker_service_record() { g_record_until_us = esp_timer_get_time() + kRecordHoldUs; }

namespace {

QueueHandle_t g_reports;
struct Adopt {
  uint32_t id;
  float p[7];
};
QueueHandle_t g_adopt;
// Jobs out to the worker, and their results back (lh_p4.rs owns both; pointers here).
QueueHandle_t g_jobs, g_results;
portMUX_TYPE g_mux = portMUX_INITIALIZER_UNLOCKED;
TrackerPose g_pose = {};
// How far behind the tracker task runs: a report's age when the kernel gets it.
uint32_t g_lag_us = 0, g_lag_max_us = 0, g_depth_max = 0, g_skipped = 0;
// A backlog is worked off, not skipped: it is the light a bootstrap that's out needs (the
// kernel runs it through the track the bootstrap starts), and a hole in it is a fresh track
// lost at once (NoLight: dark past lost_after_dark) with the sweep timing lost too (Silence).
// Skipping down to 8 reports past 48 while not tracking did exactly that on PixieLamp2
// (2026-12-02): every start died the moment it was made, at spots only just in view. It
// dates from bootstraps inline on this task (~0.6 s each); they're on the worker now. Only
// a nearly full queue is cut.
constexpr UBaseType_t kBacklogMax = 900, kBacklogKeep = 8;
// The profile, taken from lh_profile once a second on this task and summed here until
// tracker_service_profile collects it.
LhProfile g_profile = {};
// tracker_service_stream's request (-1 none), applied on this task.
volatile int g_stream_req = -1;
// The bench's synthetic tracker (tracker_service_start_synth) instead of the USB port. Only
// in the bench build (--//firmware/p4:tracker_bench); a released image has none of it.
#ifdef LM_TRACKER_BENCH
bool g_synth = false;
#else
constexpr bool g_synth = false;
#endif

void publish(const LhStatus& s) {
  TrackerPose p;
  p.configured = s.configured;
  p.tracking = s.tracking;
  p.clock_ok = s.clock_ok;
  p.stations = s.stations;
  p.t = (float)s.t;
  memcpy(p.pos, s.pos, sizeof p.pos);
  memcpy(p.quat, s.quat, sizeof p.quat);
  memcpy(p.vel, s.vel, sizeof p.vel);
  memcpy(p.accel, s.accel, sizeof p.accel);
  memcpy(p.omega, s.omega, sizeof p.omega);
  p.pose_us = s.pose_us;
  p.light_us = s.light_us;
  p.trigger_us = s.trigger_us;
  p.ready_us = s.ready_us;
  p.poses = s.poses;
  p.imu = s.imu;
  p.pulses = s.pulses;
  p.sweeps = s.sweeps;
  p.sweep_parts = s.sweep_parts;
  p.late_pulses = s.late_pulses;
  p.light_margin_us = s.light_margin_us;
  p.streaming = s.streaming;
  p.health = s.health;
  p.pos_sigma = s.pos_sigma;
  p.starts = s.starts;
  p.losses = s.losses;
  p.coasts = s.coasts;
  memcpy(p.ms_by_health, s.ms_by_health, sizeof p.ms_by_health);
  p.health_changes = s.health_changes;
  p.speculative = s.speculative;
  taskENTER_CRITICAL(&g_mux);
  const bool fresh = s.poses != g_pose.poses;
  p.seq = g_pose.seq + (fresh ? 1 : 0);
  p.published_us = fresh ? esp_timer_get_time() : g_pose.published_us;
  g_pose = p;
  taskEXIT_CRITICAL(&g_mux);
}

void take_profile() {
  LhProfile p;
  lh_profile(&p);
  taskENTER_CRITICAL(&g_mux);
  for (int k = 0; k < 4; k++) {
    g_profile.n[k] += p.n[k];
    g_profile.cycles[k] += p.cycles[k];
    if (p.max_cycles[k] > g_profile.max_cycles[k]) g_profile.max_cycles[k] = p.max_cycles[k];
  }
  g_profile.light_reports += p.light_reports;
  g_profile.light_late_sum_us += p.light_late_sum_us;
  if (p.light_late_max_us > g_profile.light_late_max_us) g_profile.light_late_max_us = p.light_late_max_us;
  taskEXIT_CRITICAL(&g_mux);
}

int g_tracking_prio = 0;
bool g_worker = false;  // the solve worker task exists (the watchdog skips the tracker otherwise)
// An iteration of the task loop longer than this gives the core up for a tick after it:
// above render, a long one back to back with the next (a backlog) starves render on this
// core. Longer than kLongUs is reported on the console (the longest, every 5 s).
constexpr int64_t kYieldUs = 4000, kLongUs = 50000;

// Runs the kernel's slow solves (lh_job_run is pure: no tracker state), below the tracker
// task on its core, so a report always preempts it.
void solve_worker(void*) {
  while (true) {
    void* job;
    if (xQueueReceive(g_jobs, &job, portMAX_DELAY) != pdTRUE) continue;
    void* result = lh_job_run(job);
    xQueueSend(g_results, &result, portMAX_DELAY);
  }
}

// Jobs the kernel handed out go to the worker; results that are back go into the kernel.
void exchange_jobs() {
  void* p;
  while (xQueueReceive(g_results, &p, 0) == pdTRUE) lh_job_done(p);
  while ((p = lh_take_job()) != nullptr) {
    // The kernel has at most a few out; if the queue is full anyway, solve it here.
    if (xQueueSend(g_jobs, &p, 0) != pdTRUE) lh_job_done(lh_job_run(p));
  }
}

void tracker_task(void*) {
  uint16_t vid = 0, pid = 0;
  bool high = false;
  bool open = false, configured = false;
  int64_t long_max_us = 0, long_logged_us = 0;
  uint32_t longs = 0;
  // The task watchdog (main.cpp task_wdt_setup, 15 s): a stuck tracker loop reboots the
  // lamp. Not when the kernel solves on this task (no worker): a solve takes ~11 s.
  const bool wdt = g_worker && esp_task_wdt_add(nullptr) == ESP_OK;
  while (true) {
    if (wdt) esp_task_wdt_reset();
    const int64_t iter_us = esp_timer_get_time();
#ifdef LM_TRACKER_BENCH
    if (g_synth) {
      // The bench: the synthetic tracker's inputs up to now, then the rest as with a device.
      lh_synth_step(iter_us);
      open = configured = true;
    }
#endif
    if (!g_synth && !open && tracker_usb_open(&vid, &pid)) {
      open = true;
      configured = false;
      if (lh_attach(vid, pid) == 1) tracker_usb_stream();
    }
    if (!g_synth && open && tracker_usb_gone()) {
      lh_detach();
      tracker_usb_close();
      open = configured = false;
    }
    if (open && !configured) {
      configured = lh_handshake() == 0;
      if (!configured) vTaskDelay(pdMS_TO_TICKS(500));
    }
    Adopt a;
    while (configured && xQueueReceive(g_adopt, &a, 0) == pdTRUE) lh_station_prior(a.id, a.p);
    if (g_stream_req >= 0) {
      lh_set_stream(g_stream_req);
      g_stream_req = -1;
    }
    TrackerReport r;
    // Wait for the first report, then take only what is queued (one arrives every ~1 ms),
    // at most a batch: publish between batches, or a backlog (after anything slow on this
    // task) is worked off with no pose out until the queue is empty.
    if (uxQueueMessagesWaiting(g_reports) > kBacklogMax) {
      uint32_t k = 0;
      while (uxQueueMessagesWaiting(g_reports) > kBacklogKeep && xQueueReceive(g_reports, &r, 0) == pdTRUE) k++;
      taskENTER_CRITICAL(&g_mux);
      g_skipped += k;
      taskEXIT_CRITICAL(&g_mux);
    }
    bool any = false;
    int n = 0;
    // Wait at most a tick (1 ms) for the first: between reports the kernel still gets the
    // clock (lh_clock below), which sends a sweep as soon as the laser has passed.
    for (TickType_t wait = g_synth ? 0 : 1; n < 16 && xQueueReceive(g_reports, &r, wait) == pdTRUE; wait = 0) {
      const uint32_t depth = uxQueueMessagesWaiting(g_reports);
      const uint32_t lag = (uint32_t)(esp_timer_get_time() - r.us);
      taskENTER_CRITICAL(&g_mux);
      g_lag_us = lag;
      if (lag > g_lag_max_us) g_lag_max_us = lag;
      if (depth > g_depth_max) g_depth_max = depth;
      taskEXIT_CRITICAL(&g_mux);
      if (g_recording) rec_report(r);
      lh_report(r.iface, r.data, r.len, r.us);
      any = true;
      n++;
    }
    rec_tick(esp_timer_get_time());
    if (configured && !g_synth) lh_clock(esp_timer_get_time());
    exchange_jobs();
    if (configured || any || !open) {
      LhStatus s;
      lh_status(&s);
      publish(s);
      // Above render once the tracker is configured, tracking or not: the per-report work
      // is tens of µs (bootstraps and calibrations are on the worker), and below render
      // (10) and xmit (11), which can hold both cores at 125 fps, this task went without
      // the CPU for over a second at a time before a lock (the USB queue full, reports
      // dropped), so hard spots never locked (PixieLamp2, 2026-12-02).
      if (configured != high) {
        high = configured;
        vTaskPrioritySet(nullptr, high ? g_tracking_prio : g_prio);
      }
    }
    static int64_t last_profile_us = 0;
    const int64_t now = esp_timer_get_time();
    if (now - last_profile_us >= 1000000) {
      last_profile_us = now;
      take_profile();
    }
    const int64_t took = esp_timer_get_time() - iter_us;
    if (configured && took > kLongUs) {  // not the handshake's waits
      longs++;
      if (took > long_max_us) long_max_us = took;
    }
    if (longs && now - long_logged_us >= 5000000) {
      printf("[tracker] %lu iterations over %lld ms, longest %lld ms\n", (unsigned long)longs, kLongUs / 1000,
             long_max_us / 1000);
      long_logged_us = now;
      longs = 0;
      long_max_us = 0;
    }
    // The bench paces itself as the USB reports pace the real one (a tick between passes).
    if (took > kYieldUs || g_synth) vTaskDelay(1);
  }
}

}  // namespace

namespace {

// The tracker task's stack. In PSRAM: internal RAM is what the LED buffers, the C6 link and
// Ethernet need, and 32 KB of it here left a tracker lamp with long strips or Ethernet
// short (docs/design/ram-budget.md). Nothing the task runs touches flash, which a PSRAM
// stack must not (IDF asserts it in every flash operation; p4_stack_bound_test proves it
// from the released image: stack_bound_p4.json "psram_stack"). The bench can put it in
// internal RAM to compare (tracker_service_start_synth).
// The tracker task's stack, internal RAM. 12 KB: the released image's static bound is
// 9,216 B, 11,840 B with the stack gates' margin (//firmware/player_app:p4_stack_bound_test,
// which fails if it grows past this), and the synthetic-tracker bench used at most 5,864 B.
// It was 32 KB; in PSRAM it cost LED frames (39 -> 30-35 frames/s at 512+512 on the bench:
// the task's stack traffic through the shared cache), so it stays internal and smaller.
constexpr uint32_t kTaskStack = 12 * 1024;
// The solve worker's (a bootstrap's least squares), in PSRAM since #1029: it only computes.
constexpr uint32_t kWorkerStack = 32 * 1024;
uint32_t g_stack_bytes = kTaskStack;    // kTaskStack, or the bench's reference size
TaskHandle_t g_task_handle = nullptr;    // the tracker task, for its stack's low-water mark
TaskHandle_t g_worker_handle = nullptr;  // the solve worker
// Internal RAM beside the three stacks: the USB host library, and a connected tracker's
// endpoints and transfers (p4_internal_ram_budget.json "tracker").
constexpr size_t kUsbHostRest = 8 * 1024;
// What must stay free for the rest of the lamp once all of that is taken
// (p4_internal_ram_budget.json "running_needs" lists it; test_p4_reachable.py).
constexpr size_t kLeaveFree = 8 * 1024;

bool start(int prio, int tracking_prio, int usb_prio, int core, bool synth, bool internal_stack) {
  g_prio = prio;
  g_tracking_prio = tracking_prio;
  // All four in PSRAM (only tasks use them, never an ISR or a flash operation): the
  // reports queue is 80 KB (~1 s of reports at the full rate; the backlog guard drops to
  // the newest at 900), and in internal RAM it left a 1620-LED lamp without the room it
  // needed (tracker_start.h). Checked: a failure turns the tracker off.
  const trk::QueueSpec spec[] = {{"reports", 1024, sizeof(TrackerReport)},
                                 {"adopt", 8, sizeof(Adopt)},
                                 {"jobs", 8, sizeof(void *)},
                                 {"results", 8, sizeof(void *)}};
  void *q[4];
  const char *failed = trk::make_queues(
      spec, 4, q,
      [](unsigned depth, unsigned size) -> void * {
        return xQueueCreateWithCaps(depth, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
      },
      [](void *h) { vQueueDeleteWithCaps(static_cast<QueueHandle_t>(h)); });
  if (failed) {
    printf("[tracker] no memory for the %s queue (PSRAM free %u): not started\n", failed,
           (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    return false;
  }
  // Everything it takes from internal RAM, before anything starts: the stacks themselves, then
  // a look at what is left. All of it or nothing, so it never runs without a part of itself.
  constexpr uint32_t kCaps = MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA;  // (the USB host needs DMA memory)
  static StaticTask_t task_tcb;
  const size_t need = (internal_stack ? g_stack_bytes : 0) + (synth ? 0 : 2 * kUsbTaskStack + kUsbHostRest + kLeaveFree);
  const size_t internal_before = heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
  const bool room = heap_caps_get_free_size(kCaps) >= need;  // (nothing is taken for a moment either, if not)
  void *stack = !room ? nullptr : heap_caps_malloc(g_stack_bytes, internal_stack ? kCaps : (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
  void *usb[2] = {synth || !room ? nullptr : heap_caps_malloc(kUsbTaskStack, kCaps),
                  synth || !room ? nullptr : heap_caps_malloc(kUsbTaskStack, kCaps)};
  const size_t left = heap_caps_get_free_size(kCaps);
  if (!stack || (!synth && (!usb[0] || !usb[1] || left < kUsbHostRest + kLeaveFree))) {
    heap_caps_free(stack);
    for (void *u : usb) heap_caps_free(u);
    for (void *h : q) vQueueDeleteWithCaps(static_cast<QueueHandle_t>(h));
    printf("[tracker] internal RAM short (free %u, largest block %u): not started\n",
           (unsigned)heap_caps_get_free_size(kCaps), (unsigned)heap_caps_get_largest_free_block(kCaps));
    return false;
  }
  g_reports = static_cast<QueueHandle_t>(q[0]);
  g_adopt = static_cast<QueueHandle_t>(q[1]);
  g_jobs = static_cast<QueueHandle_t>(q[2]);
  g_results = static_cast<QueueHandle_t>(q[3]);
  // The kernel's EKF runs on the tracker task, its solves on the worker: big stacks for
  // both (the calibration's least squares). The worker first: without it the kernel solves
  // on the tracker task as before.
  // Its stack in PSRAM: internal RAM is what the USB host allocates the tracker's
  // endpoints from, and 32 KB more there left it short (ESP_ERR_NO_MEM claiming the IMU's
  // interface: light but no IMU). The worker only computes, never touches flash.
#ifdef CONFIG_FREERTOS_TASK_CREATE_ALLOW_EXT_MEM
  const BaseType_t made = xTaskCreatePinnedToCoreWithCaps(solve_worker, "lh_solve", kWorkerStack, nullptr, prio > 1 ? prio - 1 : 1,
                                                          &g_worker_handle, core, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
#else
  const BaseType_t made = xTaskCreatePinnedToCore(solve_worker, "lh_solve", kWorkerStack, nullptr, prio > 1 ? prio - 1 : 1, &g_worker_handle, core);
#endif
  if (made == pdPASS) {
    g_worker = true;
    lh_defer_solves(1);
  } else {
    printf("[tracker] no memory for the solve worker; solving on the tracker task\n");
  }
  if (!synth) tracker_usb_start(g_reports, usb_prio, usb[0], usb[1]);  // (it has its stacks: it can't fail)
#ifdef LM_TRACKER_BENCH
  if (synth) {
    g_synth = true;
    lh_synth_start(esp_timer_get_time());
  }
#endif
  g_task_handle = xTaskCreateStaticPinnedToCore(tracker_task, "tracker", g_stack_bytes, nullptr, prio,
                                                static_cast<StackType_t *>(stack), &task_tcb, core);
  // p4_tracker_bench_core.py reads this line.
  printf("[tracker] task started%s, stack %u B in %s (internal RAM %u -> %u B free)\n", synth ? " on the synthetic tracker" : "",
         (unsigned)g_stack_bytes, internal_stack ? "internal RAM" : "PSRAM", (unsigned)internal_before,
         (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
  return true;
}

}  // namespace

bool tracker_service_start(int prio, int tracking_prio, int usb_prio, int core) {
  return start(prio, tracking_prio, usb_prio, core, false, true);  // stack internal (kTaskStack)
}

#ifdef LM_TRACKER_BENCH
bool tracker_service_start_synth(int prio, int tracking_prio, int core, bool internal_stack, uint32_t stack_bytes) {
  if (stack_bytes) g_stack_bytes = stack_bytes;  // the bench's reference size
  return start(prio, tracking_prio, 0, core, true, internal_stack);
}
#endif

void tracker_service_get(TrackerPose* out) {
  taskENTER_CRITICAL(&g_mux);
  *out = g_pose;
  taskEXIT_CRITICAL(&g_mux);
}

void tracker_service_lag(TrackerLag* out) {
  taskENTER_CRITICAL(&g_mux);
  out->last_us = g_lag_us;
  out->max_us = g_lag_max_us;
  out->depth_max = g_depth_max;
  out->skipped = g_skipped;
  g_lag_max_us = g_depth_max = 0;
  taskEXIT_CRITICAL(&g_mux);
  out->dropped = tracker_usb_dropped();
}

void tracker_service_stacks(uint32_t out[4]) {
  out[0] = g_task_handle ? uxTaskGetStackHighWaterMark(g_task_handle) : 0;
  out[1] = g_stack_bytes;
  out[2] = g_worker_handle ? uxTaskGetStackHighWaterMark(g_worker_handle) : 0;
  out[3] = kWorkerStack;
}

void tracker_service_profile(LhProfile* out) {
  taskENTER_CRITICAL(&g_mux);
  *out = g_profile;
  g_profile = {};
  taskEXIT_CRITICAL(&g_mux);
}

void tracker_service_stream(bool on) { g_stream_req = on ? 1 : 0; }

void tracker_service_adopt(uint32_t id, const float p[7]) {
  if (!g_adopt) return;
  Adopt a = {id, {}};
  memcpy(a.p, p, sizeof a.p);
  xQueueSend(g_adopt, &a, 0);  // full (a burst): lhd sends again in a second
}
