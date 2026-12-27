/** The board telemetry screen's microphone panel (ui/screens/audioTelemetryModel.ts):
 * get_audio's packed frames, the history resumed by sequence number, the VU peak hold,
 * the spectrogram colours and the labels. */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { AudioStateMessage } from "../src/net/proto";
import {
  AudioHistory,
  PeakHold,
  audioStatusLabel,
  bandLabel,
  beatFlash,
  beatLabel,
  decodeAudioFrames,
  fmtDbfs,
  heat,
  hopCpuPct,
} from "../src/ui/screens/audioTelemetryModel";

const EDGES = [50, 94, 177, 333, 625, 1175, 2210, 4160, 8000];

/** A frame whose bytes are base + its index, so frames are told apart. */
function frameBytes(v: number, clipped = false): number[] {
  return [v, v + 1, v, v, v, v, v, v, v, v + 2, v + 3, clipped ? 1 : 0];
}

function state(seq: number, frames: number[][], over: Partial<AudioStateMessage> = {}): AudioStateMessage {
  const flat = frames.flat();
  return {
    type: "audio_state",
    supported: true,
    running: true,
    mic: "T5848",
    sampleRateHz: 16000,
    captureRateHz: 32000,
    hopUs: 10000,
    seq,
    frameCount: frames.length,
    frames: Buffer.from(flat).toString("base64"),
    frameBytes: 12,
    level: 0.5,
    peak: 0.6,
    bands: new Array(8).fill(0.3),
    onset: 0.1,
    levelDbfs: -30,
    peakDbfs: -20,
    floorDbfs: -70,
    ceilingDbfs: -25,
    bandDbfs: new Array(8).fill(-40),
    flux: 1.2,
    lowFlux: 0.4,
    bandEdgesHz: EDGES,
    clipped: 0,
    overflows: 0,
    droppedHops: 0,
    hops: seq,
    hopCycles: 48000,
    meshTime: true,
    ingestAgeUs: 15000,
    ...over,
  };
}

test("frames decode with their sequence numbers", () => {
  const f = decodeAudioFrames(state(10, [frameBytes(0), frameBytes(255 - 3, true)]));
  assert.equal(f.length, 2);
  assert.deepEqual(
    f.map((x) => x.seq),
    [9, 10],
  );
  assert.equal(f[0]!.level, 0);
  assert.equal(f[0]!.peak, 1 / 255);
  assert.equal(f[0]!.onset, 3 / 255);
  assert.equal(f[0]!.bands.length, 8);
  assert.equal(f[1]!.level, 252 / 255);
  assert.ok(f[1]!.clipped && !f[0]!.clipped);
  // Empty / malformed replies decode to nothing.
  assert.deepEqual(decodeAudioFrames(state(0, [])), []);
  assert.deepEqual(decodeAudioFrames({ ...state(5, [frameBytes(1)]), frameBytes: 8 }), []);
});

test("the history resumes by seq, trims to capacity and restarts on a reboot", () => {
  const h = new AudioHistory(5);
  assert.equal(h.since, 0);
  let fresh = h.ingest(state(3, [frameBytes(1), frameBytes(2), frameBytes(3)]));
  assert.equal(fresh.length, 3);
  assert.equal(h.since, 3);
  // The next reply repeats frame 3 (polls overlap): only 4 and 5 are new.
  fresh = h.ingest(state(5, [frameBytes(3), frameBytes(4), frameBytes(5)]));
  assert.deepEqual(
    fresh.map((f) => f.seq),
    [4, 5],
  );
  // A gap: frames 6..7 never arrived.
  h.ingest(state(10, [frameBytes(8), frameBytes(9), frameBytes(10)]));
  assert.equal(h.missed, 2);
  assert.equal(h.frames.length, 5);
  assert.deepEqual(
    h.frames.map((f) => f.seq),
    [4, 5, 8, 9, 10],
  );
  // The board restarted: seq went backwards.
  h.ingest(state(2, [frameBytes(1), frameBytes(2)]));
  assert.deepEqual(
    h.frames.map((f) => f.seq),
    [1, 2],
  );
  assert.equal(h.since, 2);
});

test("the peak hold holds, then falls, and jumps back up", () => {
  const p = new PeakHold(1000, 0.8);
  assert.equal(p.update(0.9, 0), 0.9);
  assert.equal(p.update(0.2, 500), 0.9, "held");
  // 0.5 s past the hold at 0.8 / s.
  assert.ok(Math.abs(p.update(0.2, 1500) - 0.5) < 1e-9, "falls after the hold");
  assert.ok(Math.abs(p.update(0.2, 1750) - 0.3) < 1e-9);
  assert.equal(p.update(0.2, 10_000), 0.2, "never below the current peak");
  assert.equal(p.update(0.7, 10_100), 0.7);
});

test("heat is monotone in brightness and clamps", () => {
  let prev = -1;
  for (let i = 0; i <= 20; i++) {
    const [r, g, b] = heat(i / 20);
    const lum = r + g + b;
    assert.ok(lum >= prev, `${i}: ${lum} < ${prev}`);
    prev = lum;
  }
  assert.deepEqual(heat(-1), heat(0));
  assert.deepEqual(heat(2), heat(1));
  assert.deepEqual(heat(Number.NaN), heat(0));
});

test("labels", () => {
  assert.equal(bandLabel(EDGES, 0), "50–94 Hz");
  assert.equal(bandLabel(EDGES, 4), "0.63–1.2 kHz");
  assert.equal(bandLabel(EDGES, 7), "4.2–8.0 kHz");
  assert.equal(bandLabel(EDGES, 8), "band 8");
  assert.equal(fmtDbfs(-31.25), "-31.3 dBFS");
  assert.equal(fmtDbfs(-120), "silent");
  // 48 000 cycles per 10 ms hop at 160 MHz = 3 %.
  assert.ok(Math.abs(hopCpuPct(48_000, 10_000) - 3) < 1e-9);
  assert.equal(hopCpuPct(0, 10_000), 0);
  assert.equal(audioStatusLabel(state(1, [])), "T5848 · 32 kHz capture → 16 kHz · mesh time");
  assert.equal(audioStatusLabel(state(1, [], { running: false })), "T5848 · 32 kHz capture → 16 kHz · not running (no samples)");
  assert.equal(audioStatusLabel(state(1, [], { supported: false })), "This board has no microphone.");
});

test("the beat line: not reported, no tracker, listening, a beat; the flash", () => {
  assert.equal(beatLabel(state(1, [])).text, "Beat: not reported by this firmware");
  assert.equal(beatLabel(state(1, [], { beatActive: false, beatBpm: 0 })).text, "Beat: no beat tracker yet (no sound or neighbour heard)");
  assert.equal(beatLabel(state(1, [], { beatActive: true, beatBpm: 0 })).text, "Beat: listening, none found yet");
  const b = beatLabel(state(1, [], { beatActive: true, beatBpm: 123.96, beatConf: 0.82, beatCount: 77, beatDropped: 0 }));
  assert.equal(b.text, "Beat: 124.0 BPM · confidence 82 % · beat 77");
  assert.equal(b.cls, "tm-ok");
  assert.equal(beatLabel(state(1, [], { beatActive: true, beatBpm: 90, beatConf: 0.2, beatDropped: 3 })).cls, "tm-warn");
  assert.equal(beatFlash(0), 1);
  assert.equal(beatFlash(0.125), 0.5);
  assert.equal(beatFlash(0.5), 0);
  assert.equal(beatFlash(2.0), 1);
});
