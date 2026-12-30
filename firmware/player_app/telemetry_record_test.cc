// telemetry_record.h (#1424 M2): the DEVICE_LOG_TELEMETRY record, layout 1. The golden below
// was packed independently of the encoder (Python struct, '<'); the app's decoder
// (web/tests/meshTelemetry.test.ts) checks the same bytes.
#include "firmware/player_app/telemetry_record.h"

#include <stdio.h>
#include <string.h>

#include "firmware/player_app/telemetry.h"
#include "rr_case.h"

using namespace lm_tm;

namespace {

constexpr char kGolden[] = "87030700bd51010042001301c8feffff640100005800000004033d000200d204e0b1ffff04100000589effff0100000000000000d4c3b2a10500000004010900dc05000015cd5b07a0d95b07cd810100b004e204a00f4f0001001100504eda020c0003000600a4010302010734120042da020000";

Record sample() {
  Record r;
  r.flags = kFlagTime | kFlagRender | kFlagEffect | kFlagLocalLook;
  r.sync = 3;
  r.boot_count = 7;
  r.uptime_s = 86461;
  r.firmware = 0x01130042;
  r.q_offset_us = -312;
  r.q_err_us = 356;
  r.spread_us = 88;
  r.sources = 4;
  r.agree = 3;
  r.quorum_age_ds = 61;
  r.steps = 2;
  r.slews = 1234;
  r.last_step_us = -20000;
  r.last_step_age_ms = 4100;
  r.drift_ppb = -25000;
  r.clock_jumps = 1;
  r.effect_hash = 0xa1b2c3d4;
  r.fx_gen = 5;
  r.load_source = kLoadCatchUp;
  r.epoch_flags = kEpochSet;
  r.epoch_gen = 9;
  r.load_age_ms = 1500;
  r.apply_at_ms = 123456789;
  r.sample_mesh_ms = 123460000;
  r.sample_fx_ms = 98765;
  r.iv_min_10us = 1200;
  r.iv_mean_10us = 1250;
  r.iv_max_10us = 4000;
  r.frames = 79;
  r.late = 1;
  r.late_total = 17;
  r.rung_fps = 80;
  r.achieved_fps = 78;
  r.loop_max_ms = 730;
  r.stalls = 12;
  r.stalls_long = 3;
  r.reloads = 6;
  r.window_age_ms = 420;
  r.reset_reason = 3;
  r.incident_kind = 2;
  r.incident_boots_ago = 1;
  r.incident_code = 7;
  r.incident_pc = 0x42001234;
  r.stall_max_ms = 730;
  return r;
}

void hex(const uint8_t *b, size_t n, char *out) {
  for (size_t i = 0; i < n; i++) snprintf(out + 2 * i, 3, "%02x", b[i]);
}

}  // namespace

RR_CASE(layout_1_matches_the_golden, "PR-49") {
  uint8_t b[kRecordSize];
  encode(sample(), b);
  char h[2 * kRecordSize + 1];
  hex(b, sizeof b, h);
  if (strcmp(h, kGolden) != 0) printf("got  %s\nwant %s\n", h, kGolden);
  RR_CHECK(strcmp(h, kGolden) == 0);
  RR_CHECK(sizeof kGolden - 1 == 2 * kRecordSize);
}

RR_CASE(decode_inverts_encode, "PR-49") {
  uint8_t b[kRecordSize], c[kRecordSize];
  encode(sample(), b);
  encode(decode(b), c);
  RR_CHECK(memcmp(b, c, sizeof b) == 0);
  const Record r = decode(b);
  RR_CHECK(r.q_offset_us == -312 && r.last_step_us == -20000 && r.drift_ppb == -25000);
}

// The sections fill from the sources they report: the render window and totals
// (telemetry.h), the load, the mesh half.
RR_CASE(sections_fill_from_their_sources, "PR-49") {
  Telemetry t;
  for (int i = 0; i < 70; i++) t.frame(12500, 12500, i * 12500);
  t.frame(40000, 12500, 70 * 12500);
  t.loop_gap(730);
  t.latch(2000000, 80, 79, true, 4);
  t.note_load(kLoadLoop, 3, 3, 2100000);  // nothing changed: not a load
  RR_CHECK(t.load().source == kLoadUnknown);
  t.note_load(kLoadLoop, 3, 4, 2100000, 77);
  Record r;
  fill_render(r, t.last(), t.totals(), 2500000);
  fill_load(r, t.load(), 2500000);
  RR_CHECK(r.flags == (kFlagRender | kFlagLagging | kFlagEffect));
  RR_CHECK(r.iv_min_10us == 1250 && r.iv_max_10us == 4000 && r.frames == 71 && r.late == 1);
  RR_CHECK(r.rung_fps == 80 && r.achieved_fps == 79 && r.reloads == 4);
  RR_CHECK(r.loop_max_ms == 730 && r.stalls == 1 && r.stalls_long == 1 && r.stall_max_ms == 730);
  RR_CHECK(r.window_age_ms == 500);
  RR_CHECK(r.load_source == kLoadLoop && r.load_age_ms == 400 && r.apply_at_ms == 77);
  TmMesh m{};
  m.sync = 2;
  m.look = 1 | 2 | 4;
  m.look_hash = 0xabcdef01;
  m.q_err_us = 55;
  m.epoch_gen = 0x10009;
  fill_mesh(r, m);
  RR_CHECK((r.flags & kFlagTime) && (r.flags & kFlagLocalLook) && r.effect_hash == 0xabcdef01);
  RR_CHECK(r.sync == 2 && r.q_err_us == 55 && r.epoch_gen == 9 && (r.epoch_flags & kEpochSet));
  // Never loaded, never latched: the sentinels.
  Record e;
  Telemetry u;
  fill_render(e, u.last(), u.totals(), 1);
  fill_load(e, u.load(), 1);
  RR_CHECK(e.window_age_ms == kNever16 && e.load_age_ms == kNever32);
}

int main(int argc, char **argv) { return rr::RunCases(argc, argv, "telemetry_record"); }
