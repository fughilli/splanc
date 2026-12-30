/**
 * The startup splash's source and timeline: the canonical splash motion
 * (shared/brand/splash/frames.json, hash-pinned as the bridge's tests pin it).
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { BLACK, MARK_BOX, REST, STAGE_VIEWBOX, splashSample, splashSeconds } from "../src/ui/app/splashTimeline";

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

test("the final sample is the logo's own mark, centred on the stage", () => {
  const last = doc.titleFrames.at(-1)!.markup;
  assert.match(last, /transform="matrix\(0\.67021796,0,0,0\.67021796,60\.548909,-77\.344628\)"/);
  const [x, y, w, h] = STAGE_VIEWBOX;
  assert.ok(Math.abs(x + w / 2 - (MARK_BOX[0] + MARK_BOX[2]) / 2) < 1e-9);
  assert.ok(Math.abs(y + h / 2 - (MARK_BOX[1] + MARK_BOX[3]) / 2) < 1e-9);
  assert.ok(x < MARK_BOX[0] && y < MARK_BOX[1] && x + w > MARK_BOX[2] && y + h > MARK_BOX[3], "the mark fits");
});

test("samples land one for one at their own times, clamped, never interpolated", () => {
  times.forEach((time, i) => assert.equal(splashSample(BLACK + time, times), i));
  assert.equal(splashSample(0, times), null, "1/30 s of backdrop first");
  assert.equal(splashSample(BLACK / 2, times), null);
  assert.equal(splashSample(100, times), 18, "holds the final vectors");
});

test("the splash is short: the motion, a brief rest, then the app", () => {
  assert.ok(Math.abs(splashSeconds(times) - (BLACK + times.at(-1)! + REST)) < 1e-9);
  assert.ok(splashSeconds(times) < 0.8);
});
