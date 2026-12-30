// The mesh member telemetry record (#1424 M2): DEVICE_LOG_TELEMETRY's one fixed-size binary
// record, layout 1, kRecordSize bytes, little-endian. Append-only like the incident record:
// a new field goes at the end with a new layout; a reader takes min(record_size, known).
// Decoded by the app (web/src/net/meshTelemetry.ts) and cross-checked against the golden in
// telemetry_record_test.cc.
//
// One record per chip: source 0 is the chip that answers (a C6 player; a P4 lamp's C6 front
// end), source 1 the P4 behind a front end (its half crosses the link in the HEARTBEAT, so the
// front end answers it from its copy, with no link round trip). Pure: no IDF, host-tested.
#ifndef FIRMWARE_PLAYER_APP_TELEMETRY_RECORD_H_
#define FIRMWARE_PLAYER_APP_TELEMETRY_RECORD_H_

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace lm_tm {

constexpr uint32_t kRecordLayout = 1;
constexpr size_t kRecordSize = 116;

// Record.flags.
enum : uint8_t {
  kFlagTime = 1 << 0,       // the time section is filled (this chip runs mesh time)
  kFlagRender = 1 << 1,     // the render section is filled (this chip renders)
  kFlagEffect = 1 << 2,     // the effect section is filled
  kFlagColdBoot = 1 << 3,   // this boot was a power-on (the RTC counters started over)
  kFlagLagging = 1 << 4,    // the effect runs below its rung
  kFlagLink = 1 << 5,       // link_* are filled (a front end: its C6 <-> P4 clock)
  kFlagP4 = 1 << 6,         // a P4 is behind this front end: source 1 answers its half
  kFlagLocalLook = 1 << 7,  // deck A was loaded on this fixture, not from the mesh
};

// Record.load_source: what loaded (or cleared) what renders last.
enum LoadSource : uint8_t {
  kLoadUnknown = 0,
  kLoadApp = 1,          // this fixture's own client (wss / BLE)
  kLoadMeshControl = 2,  // a control the gateway relayed (whole-mesh session)
  kLoadMeshShare = 3,    // a mesh effect share (scene) for every member
  kLoadCatchUp = 4,      // the gateway's catch-up of this member
  kLoadLoop = 5,         // a loop entry change
  kLoadSchedule = 6,     // a schedule rule
  kLoadBoot = 7,         // restored at boot
};

// Record.epoch_flags.
enum : uint8_t { kEpochSet = 1 << 0, kEpochAlign = 1 << 1 };

constexpr uint16_t kNever16 = 0xffff;
constexpr uint32_t kNever32 = 0xffffffffu;

struct Record {
  // Header.
  uint8_t flags = 0;
  uint8_t sync = 0;  // MeshMember.sync: 0 unsynced, 1 forming, 2 synced, 3 degraded
  uint16_t boot_count = 0;
  uint32_t uptime_s = 0;
  uint32_t firmware = 0;  // StatusMsg.firmware
  // Time (kFlagTime).
  int32_t q_offset_us = 0;  // the peers' mesh time minus ours (meshtime TimeQuality)
  uint32_t q_err_us = 0;
  uint32_t spread_us = 0;
  uint8_t sources = 0, agree = 0;
  uint16_t quorum_age_ds = kNever16;  // since the last quorum, 0.1 s (kNever16: none yet)
  uint16_t steps = 0, slews = 0;
  int32_t last_step_us = 0;
  uint32_t last_step_age_ms = kNever32;
  int32_t drift_ppb = 0;  // the backhaul clock's
  uint16_t clock_jumps = 0;
  uint16_t link_rtt_us = 0;  // kFlagLink: the C6 <-> P4 clock's best round trip
  int32_t link_off_us = 0;   // kFlagLink: the P4's clock minus the C6's
  // Effect (kFlagEffect).
  uint32_t effect_hash = 0;  // deck A's (the mesh's LocalLook hash, low 32 bits; 0 none)
  uint32_t fx_gen = 0;       // writes of the persisted effect since boot
  uint8_t load_source = kLoadUnknown;
  uint8_t epoch_flags = 0;
  uint16_t epoch_gen = 0;  // the show epoch's generation (low 16)
  uint32_t load_age_ms = kNever32;
  uint32_t apply_at_ms = 0;  // the last mesh change's apply_at (mesh ms, low 32; 0 none)
  // Effect time at one mesh instant (both 0: not rendering): the app compares phase across
  // members by projecting each to a common mesh time.
  uint32_t sample_mesh_ms = 0;
  uint32_t sample_fx_ms = 0;
  // Render (kFlagRender): the last closed ~1 s window (telemetry.h), then totals since boot.
  uint16_t iv_min_10us = 0, iv_mean_10us = 0, iv_max_10us = 0;
  uint16_t frames = 0;
  uint16_t late = 0;
  uint16_t late_total = 0;
  uint8_t rung_fps = 0, achieved_fps = 0;
  uint16_t loop_max_ms = 0;
  uint16_t stalls = 0, stalls_long = 0;
  uint16_t reloads = 0;
  uint16_t window_age_ms = kNever16;
  // Lifecycle.
  uint8_t reset_reason = 0;  // esp_reset_reason_t of this boot
  uint8_t incident_kind = 0;  // the newest panic / watchdog / boot-died / restart (0 none)
  uint8_t incident_boots_ago = 0;
  uint8_t incident_code = 0;
  uint32_t incident_pc = 0;  // its arg (the PC for a panic / watchdog / boot-died)
  uint32_t stall_max_ms = 0;  // the longest loopTask gap since boot
};

// The mesh half (mesh_gw.rs ns_mesh_telemetry; #[repr(C)] TmMesh, field for field).
struct TmMesh {
  uint8_t sync, sources, agree;
  uint8_t look;  // bit 0 a look is known, bit 1 loaded here, bit 2 the show epoch is set
  int32_t q_offset_us;
  uint32_t q_err_us, spread_us;
  uint16_t quorum_age_ds, steps, slews, clock_jumps;
  int32_t last_step_us;
  uint32_t last_step_age_ms;
  int32_t drift_ppb;
  uint32_t epoch_gen, look_hash, sample_mesh_ms;
};
static_assert(sizeof(TmMesh) == 48, "TmMesh matches mesh_gw.rs");

inline void fill_mesh(Record &r, const TmMesh &m) {
  r.flags |= kFlagTime | ((m.look & 2) ? kFlagLocalLook : 0);
  r.sync = m.sync;
  r.q_offset_us = m.q_offset_us;
  r.q_err_us = m.q_err_us;
  r.spread_us = m.spread_us;
  r.sources = m.sources;
  r.agree = m.agree;
  r.quorum_age_ds = m.quorum_age_ds;
  r.steps = m.steps;
  r.slews = m.slews;
  r.last_step_us = m.last_step_us;
  r.last_step_age_ms = m.last_step_age_ms;
  r.drift_ppb = m.drift_ppb;
  r.clock_jumps = m.clock_jumps;
  if (m.look & 1) r.effect_hash = m.look_hash;
  r.epoch_gen = (uint16_t)m.epoch_gen;
  if (m.look & 4) r.epoch_flags |= kEpochSet;
  r.sample_mesh_ms = m.sample_mesh_ms;
}

inline uint16_t sat16(uint64_t v) { return v > 0xffff ? 0xffff : (uint16_t)v; }
inline uint8_t sat8(uint32_t v) { return v > 0xff ? 0xff : (uint8_t)v; }
inline int32_t sat_i32(int64_t v) { return v > INT32_MAX ? INT32_MAX : v < INT32_MIN ? INT32_MIN : (int32_t)v; }
inline uint32_t sat32(uint64_t v) { return v > 0xffffffffu ? 0xffffffffu : (uint32_t)v; }

namespace detail {
inline void p16(uint8_t *o, uint16_t v) { o[0] = (uint8_t)v, o[1] = (uint8_t)(v >> 8); }
inline void p32(uint8_t *o, uint32_t v) {
  for (int i = 0; i < 4; i++) o[i] = (uint8_t)(v >> (8 * i));
}
inline uint16_t g16(const uint8_t *p) { return (uint16_t)(p[0] | p[1] << 8); }
inline uint32_t g32(const uint8_t *p) {
  return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}
}  // namespace detail

inline void encode(const Record &r, uint8_t o[kRecordSize]) {
  using namespace detail;
  memset(o, 0, kRecordSize);
  o[0] = r.flags;
  o[1] = r.sync;
  p16(o + 2, r.boot_count);
  p32(o + 4, r.uptime_s);
  p32(o + 8, r.firmware);
  p32(o + 12, (uint32_t)r.q_offset_us);
  p32(o + 16, r.q_err_us);
  p32(o + 20, r.spread_us);
  o[24] = r.sources;
  o[25] = r.agree;
  p16(o + 26, r.quorum_age_ds);
  p16(o + 28, r.steps);
  p16(o + 30, r.slews);
  p32(o + 32, (uint32_t)r.last_step_us);
  p32(o + 36, r.last_step_age_ms);
  p32(o + 40, (uint32_t)r.drift_ppb);
  p16(o + 44, r.clock_jumps);
  p16(o + 46, r.link_rtt_us);
  p32(o + 48, (uint32_t)r.link_off_us);
  p32(o + 52, r.effect_hash);
  p32(o + 56, r.fx_gen);
  o[60] = r.load_source;
  o[61] = r.epoch_flags;
  p16(o + 62, r.epoch_gen);
  p32(o + 64, r.load_age_ms);
  p32(o + 68, r.apply_at_ms);
  p32(o + 72, r.sample_mesh_ms);
  p32(o + 76, r.sample_fx_ms);
  p16(o + 80, r.iv_min_10us);
  p16(o + 82, r.iv_mean_10us);
  p16(o + 84, r.iv_max_10us);
  p16(o + 86, r.frames);
  p16(o + 88, r.late);
  p16(o + 90, r.late_total);
  o[92] = r.rung_fps;
  o[93] = r.achieved_fps;
  p16(o + 94, r.loop_max_ms);
  p16(o + 96, r.stalls);
  p16(o + 98, r.stalls_long);
  p16(o + 100, r.reloads);
  p16(o + 102, r.window_age_ms);
  o[104] = r.reset_reason;
  o[105] = r.incident_kind;
  o[106] = r.incident_boots_ago;
  o[107] = r.incident_code;
  p32(o + 108, r.incident_pc);
  p32(o + 112, r.stall_max_ms);
}

inline Record decode(const uint8_t p[kRecordSize]) {
  using namespace detail;
  Record r;
  r.flags = p[0];
  r.sync = p[1];
  r.boot_count = g16(p + 2);
  r.uptime_s = g32(p + 4);
  r.firmware = g32(p + 8);
  r.q_offset_us = (int32_t)g32(p + 12);
  r.q_err_us = g32(p + 16);
  r.spread_us = g32(p + 20);
  r.sources = p[24];
  r.agree = p[25];
  r.quorum_age_ds = g16(p + 26);
  r.steps = g16(p + 28);
  r.slews = g16(p + 30);
  r.last_step_us = (int32_t)g32(p + 32);
  r.last_step_age_ms = g32(p + 36);
  r.drift_ppb = (int32_t)g32(p + 40);
  r.clock_jumps = g16(p + 44);
  r.link_rtt_us = g16(p + 46);
  r.link_off_us = (int32_t)g32(p + 48);
  r.effect_hash = g32(p + 52);
  r.fx_gen = g32(p + 56);
  r.load_source = p[60];
  r.epoch_flags = p[61];
  r.epoch_gen = g16(p + 62);
  r.load_age_ms = g32(p + 64);
  r.apply_at_ms = g32(p + 68);
  r.sample_mesh_ms = g32(p + 72);
  r.sample_fx_ms = g32(p + 76);
  r.iv_min_10us = g16(p + 80);
  r.iv_mean_10us = g16(p + 82);
  r.iv_max_10us = g16(p + 84);
  r.frames = g16(p + 86);
  r.late = g16(p + 88);
  r.late_total = g16(p + 90);
  r.rung_fps = p[92];
  r.achieved_fps = p[93];
  r.loop_max_ms = g16(p + 94);
  r.stalls = g16(p + 96);
  r.stalls_long = g16(p + 98);
  r.reloads = g16(p + 100);
  r.window_age_ms = g16(p + 102);
  r.reset_reason = p[104];
  r.incident_kind = p[105];
  r.incident_boots_ago = p[106];
  r.incident_code = p[107];
  r.incident_pc = g32(p + 108);
  r.stall_max_ms = g32(p + 112);
  return r;
}

// The effect section's load fields from telemetry.h's Load, at `now_us`.
template <typename Load>
inline void fill_load(Record &r, const Load &l, int64_t now_us) {
  r.flags |= kFlagEffect;
  r.load_source = l.source;
  r.load_age_ms = l.at_us == 0 ? kNever32 : sat32((uint64_t)((now_us - l.at_us) / 1000));
  r.apply_at_ms = l.apply_at_ms;
}

// The render section from a closed window and the totals (telemetry.h), at `now_us`.
template <typename Window, typename Totals>
inline void fill_render(Record &r, const Window &w, const Totals &t, int64_t now_us) {
  r.flags |= kFlagRender | (w.lagging ? kFlagLagging : 0);
  r.iv_min_10us = sat16(w.iv_min_us / 10);
  r.iv_mean_10us = sat16(w.iv_mean_us / 10);
  r.iv_max_10us = sat16(w.iv_max_us / 10);
  r.frames = sat16(w.frames);
  r.late = sat16(w.late);
  r.late_total = sat16(t.late);
  r.rung_fps = sat8(w.rung_fps);
  r.achieved_fps = sat8(w.achieved_fps);
  r.loop_max_ms = sat16(w.loop_max_ms);
  r.stalls = sat16(t.stalls);
  r.stalls_long = sat16(t.stalls_long);
  r.reloads = sat16(t.reloads);
  r.window_age_ms = w.closed_us == 0 ? kNever16 : sat16((uint64_t)((now_us - w.closed_us) / 1000));
  r.stall_max_ms = t.stall_max_ms;
}

}  // namespace lm_tm

#endif  // FIRMWARE_PLAYER_APP_TELEMETRY_RECORD_H_
