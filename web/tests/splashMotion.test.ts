/**
 * The startup splash's sources and timeline: the canonical splash motion
 * (shared/brand/splash/frames.json, hash-pinned as the bridge's tests pin it)
 * and the Pi bridge's boot animation (pi/bridge/tools/gen_boot_frames.py), which
 * the app plays the same way. The expected numbers below come from the bridge.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  BLACK,
  DOTS_X,
  GLINT_BOTTOM,
  MARK_PX,
  SECONDS,
  START_DX,
  WIPE_FROM_RIGHT,
  WORD_PX,
  ledColour,
  sampleIndex,
  splashState,
} from "../src/ui/app/splashTimeline";

/** A repository file, from the test's runfiles (bazel) or the checkout. */
function repoFile(rel: string): Buffer {
  const candidates = [resolve(__dirname, "../../..", rel), resolve(__dirname, "../..", rel.replace(/^web\//, "")), resolve(rel)];
  const hit = candidates.find((p) => existsSync(p));
  assert.ok(hit, `${rel} not found (${candidates.join(", ")})`);
  return readFileSync(hit);
}

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

interface Sample {
  time: number;
  markup: string;
}
const SOURCE = repoFile("shared/brand/splash/frames.json");
const doc = JSON.parse(SOURCE.toString("utf8")) as {
  viewBox: string;
  timing: { duration: number; impact: number };
  frames: Sample[];
  titleFrames: Sample[];
};
const times = doc.titleFrames.map((s) => s.time);

test("the splash plays the approved source, unchanged", () => {
  assert.equal(sha256(SOURCE), "210d2b5ef4d09b8bbc6c0b8a21a6eae32ce6d38d3187d2744b1e8ab75dbf159f");
  assert.equal(doc.viewBox, "95 -30 75 87");
  assert.equal(doc.timing.duration, 0.3);
  assert.ok(Math.abs(doc.timing.impact - 0.8 / 6) < 1e-12);
  assert.equal(doc.frames.length, 73);
  assert.equal(doc.titleFrames.length, 19);
  doc.titleFrames.forEach((s, i) => assert.ok(Math.abs(s.time - (i * 1001) / 60000) < 1e-9, `titleFrames[${i}]`));
});

test("the bridge layout constants belong to this logo", () => {
  // MARK_PX / WORD_PX / DOTS_X / LOGO_TRANSFORM were derived from this file by
  // gen_boot_frames.py: if the logo changes, re-derive them there.
  assert.equal(sha256(repoFile("web/public/icons/splanc.svg")), "714ad8cefb0d9013687b32e8ea2ccf6bed1315fb28432b86c7cb6b2f3cf99ef5");
  // The final sample is the logo's own mark, in the logo's coordinates.
  const last = doc.titleFrames.at(-1)!.markup;
  assert.match(last, /transform="matrix\(0\.67021796,0,0,0\.67021796,60\.548909,-77\.344628\)"/);
});

test("samples land one for one at their own times, clamped, never interpolated", () => {
  assert.equal(sampleIndex(times, -1), 0);
  assert.equal(sampleIndex(times, 100), 18);
  times.forEach((time, i) => {
    assert.equal(sampleIndex(times, time), i);
    assert.equal(splashState(BLACK + time, times).sample, i);
  });
  assert.equal(splashState(0, times).sample, null, "1/30 s of backdrop first");
  assert.equal(splashState(BLACK / 2, times).sample, null);
  assert.equal(splashState(SECONDS, times).sample, 18, "holds the final vectors");
});

test("the timeline is the bridge's HDMI timeline", () => {
  // The mark starts centred (stage 128 wide) and glides 0.45 - 0.9 s.
  assert.equal(START_DX, 64 - (MARK_PX[0] + MARK_PX[2]) / 2);
  assert.equal(START_DX, -41.5);
  assert.equal(splashState(0.45, times).dx, START_DX);
  assert.ok(Math.abs(splashState(0.675, times).dx - START_DX / 2) < 1e-9);
  assert.equal(splashState(0.9, times).dx + 0, 0); // (-0 at rest)
  // The wordmark wipes in from the right (away from the mark) 0.7 - 1.25 s.
  assert.equal(WIPE_FROM_RIGHT, true);
  assert.equal(splashState(0.7, times).wipe, null);
  const mid = splashState(0.8, times);
  const span = (WORD_PX[2] - WORD_PX[0] + 3) * (1 - (1 - 0.1 / 0.55) ** 3);
  assert.ok(Math.abs(mid.wipe!.x - (WORD_PX[2] + 1 - span)) < 1e-9);
  assert.equal(mid.wipe!.x + mid.wipe!.w, 128);
  assert.ok(Math.abs(mid.bar! - (mid.wipe!.x - 2)) < 1e-9, "the scan line rides the edge");
  assert.equal(splashState(1.25, times).bar, null, "and leaves when the wipe is done");
  assert.ok(splashState(1.25, times).wipe!.x <= WORD_PX[0]);
  // LEDs chase on from 0.95 s, 45 ms apart, each a wider head for 90 ms.
  assert.equal(splashState(0.94, times).dots.length, 0);
  assert.deepEqual(splashState(0.95, times).dots, [{ x: 5, head: true }]);
  assert.deepEqual(splashState(1.05, times).dots.map((d) => d.head), [false, true, true]);
  assert.equal(splashState(1.6, times).dots.length, 15);
  assert.deepEqual(DOTS_X, [5, 14, 22, 30, 39, 48, 56, 64, 73, 82, 90, 98, 107, 116, 124]);
  // The glint crosses 1.4 - 1.85 s.
  assert.equal(splashState(1.4, times).glint, null);
  assert.ok(Math.abs(splashState(1.625, times).glint! - (-20 + 168 / 2)) < 1e-9);
  assert.equal(splashState(1.85, times).glint, null);
  assert.ok(Math.abs(GLINT_BOTTOM - 44.579774162044416) < 1e-9);
});

test("the LED colours are the bridge's", () => {
  const bridge = [
    [255, 77, 77], [255, 136, 77], [255, 195, 77], [255, 254, 77], [196, 255, 77],
    [137, 255, 77], [78, 255, 77], [77, 255, 134], [77, 255, 194], [77, 255, 253],
    [77, 198, 255], [77, 139, 255], [77, 79, 255], [133, 77, 255], [192, 77, 255],
  ];
  assert.deepEqual(bridge.map((_, i) => ledColour(i)), bridge.map(([r, g, b]) => `rgb(${r}, ${g}, ${b})`));
});
