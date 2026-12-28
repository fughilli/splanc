import assert from "node:assert/strict";
import { test } from "node:test";
import { clock, num, phaseSpread } from "../src/ui/screens/fieldCaptureModel";
import type { BeatDebugMessage } from "../src/net/proto";

const v = (t: number, phase: number, extra: Partial<BeatDebugMessage> = {}): BeatDebugMessage => ({
  type: "beat_debug",
  mesh: true,
  tMeshUs: String(t),
  outBpm: 120,
  outConf: 0.8,
  outPhase: phase,
  ...extra,
});

test("phase spread projects every view to one mesh instant", () => {
  // 120 BPM = 500 ms a beat. B is seen 100 ms later at a phase 0.2 further: in sync.
  // C is 0.1 beat (50 ms) ahead. D's phase wraps past 1.
  const rows = phaseSpread([
    { key: "a", beat: v(1_000_000, 0.3) },
    { key: "b", beat: v(1_100_000, 0.5) },
    { key: "c", beat: v(1_000_000, 0.4) },
    { key: "d", beat: v(1_000_000, 0.25) },
  ]);
  assert.deepEqual(rows.map((r) => r.key), ["a", "b", "c", "d"]);
  assert.ok(Math.abs(rows[0]!.offsetMs!) < 1e-6);
  assert.ok(Math.abs(rows[1]!.offsetMs!) < 1e-6);
  assert.ok(Math.abs(rows[2]!.offsetMs! - 50) < 1e-6);
  assert.ok(Math.abs(rows[3]!.offsetMs! + 25) < 1e-6);
});

test("off-mesh, unlocked or missing views have no offset", () => {
  const rows = phaseSpread([
    { key: "a", beat: v(0, 0.3, { mesh: false }) },
    { key: "b", beat: v(0, 0.3, { outConf: 0.05 }) },
    { key: "c", beat: null },
  ]);
  assert.deepEqual(rows.map((r) => r.offsetMs), [null, null, null]);
});

test("formatting", () => {
  assert.equal(clock(62_000), "1:02");
  assert.equal(clock(3_723_000), "1:02:03");
  assert.ok(Number.isNaN(num("NaN")));
  assert.equal(num(0.5), 0.5);
});
