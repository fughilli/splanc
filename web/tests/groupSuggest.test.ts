/**
 * suggest_groups' heuristics (src/geom/groupSuggest.ts; docs/design/led-groups.md §6):
 * a radiolarian (12 spikes off a dodecahedral shell) gives 12 tips and 12 core faces,
 * with and without topology; a straight strip gives no tips; the other kinds.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Topology } from "@ledmapper/protocol";

import { suggestGroups, type SuggestInput } from "../src/geom/groupSuggest";
import { rangesToIds } from "../src/geom/ledGroups";

type V3 = [number, number, number];

/** The 12 face normals of a dodecahedron (= icosahedron vertices), unit length. */
function faceDirs(): V3[] {
  const g = (1 + Math.sqrt(5)) / 2;
  const raw: V3[] = [];
  for (const a of [-1, 1]) for (const b of [-g, g]) raw.push([0, a, b], [a, b, 0], [b, 0, a]);
  return raw.map((v) => {
    const l = Math.hypot(...v);
    return [v[0] / l, v[1] / l, v[2] / l];
  });
}

/** Two unit vectors perpendicular to d (and to each other). */
function basis(d: V3): [V3, V3] {
  const t: V3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u: V3 = [d[1] * t[2] - d[2] * t[1], d[2] * t[0] - d[0] * t[2], d[0] * t[1] - d[1] * t[0]];
  const ul = Math.hypot(...u);
  const uu: V3 = [u[0] / ul, u[1] / ul, u[2] / ul];
  const v: V3 = [d[1] * uu[2] - d[2] * uu[1], d[2] * uu[0] - d[0] * uu[2], d[0] * uu[1] - d[1] * uu[0]];
  return [uu, v];
}

const FACE_LEDS = 16;
const SPIKE_LEDS = 10;

/** The radiolarian: every face's patch of LEDs on the unit shell (a small spiral around
 * the face normal), wired face by face; then each spike from the shell outward. */
function radiolarian(): { positions: V3[]; faces: number[][]; spikes: number[][]; topology: Topology } {
  const dirs = faceDirs();
  const positions: V3[] = [];
  const faces: number[][] = [];
  const spikes: number[][] = [];
  for (const d of dirs) {
    const [u, v] = basis(d);
    const ids: number[] = [];
    for (let k = 0; k < FACE_LEDS; k++) {
      const r = 0.06 + 0.22 * (k / FACE_LEDS);
      const a = k * 2.4;
      const p: V3 = [0, 1, 2].map((q) => d[q]! + r * (Math.cos(a) * u[q]! + Math.sin(a) * v[q]!)) as V3;
      const l = Math.hypot(...p);
      ids.push(positions.length);
      positions.push([p[0] / l, p[1] / l, p[2] / l]);
    }
    faces.push(ids);
  }
  for (const d of dirs) {
    const ids: number[] = [];
    for (let k = 0; k < SPIKE_LEDS; k++) {
      const r = 1.1 + (0.9 * k) / (SPIKE_LEDS - 1);
      ids.push(positions.length);
      positions.push([d[0] * r, d[1] * r, d[2] * r]);
    }
    spikes.push(ids);
  }
  // Topology: a ring of shell segments (node k -> k+1, face k's LEDs) and a spike segment
  // per node with a free outer end.
  const segments: Topology["segments"] = [];
  const associations: Topology["associations"] = [];
  dirs.forEach((d, k) => {
    segments.push({ id: k, a: k, b: (k + 1) % 12, polyline: [d, dirs[(k + 1) % 12]!], length: 1 });
    for (const id of faces[k]!) associations.push({ ledId: id, segmentId: k, footArclength: 0, dPerp: 0 });
  });
  dirs.forEach((d, k) => {
    segments.push({ id: 12 + k, a: k, b: -1, polyline: [d, [d[0] * 2, d[1] * 2, d[2] * 2]], length: 1 });
    for (const id of spikes[k]!) associations.push({ ledId: id, segmentId: 12 + k, footArclength: 0, dPerp: 0 });
  });
  return {
    positions,
    faces,
    spikes,
    topology: { mapId: "r", branchPoints: dirs.map((xyz, id) => ({ id, xyz })), segments, associations },
  };
}

const idsOf = (ranges: number[]) => rangesToIds(ranges).sort((a, b) => a - b);
const sameSets = (got: number[][], want: number[][]) =>
  assert.deepEqual(
    got.map((s) => s.join(",")).sort(),
    want.map((s) => [...s].sort((a, b) => a - b).join(",")).sort(),
  );

for (const withTopology of [true, false]) {
  test(`a radiolarian gives 12 tips and 12 core faces (${withTopology ? "with" : "without"} topology)`, () => {
    const r = radiolarian();
    const inp: SuggestInput = { positions: r.positions, ...(withTopology ? { topology: r.topology } : {}) };
    const res = suggestGroups(inp);
    const tips = res.groups.filter((g) => g.path.startsWith("tips."));
    const faces = res.groups.filter((g) => g.path.startsWith("core."));
    assert.equal(tips.length, 12, JSON.stringify(res.groups.map((g) => [g.path, g.leds])));
    assert.equal(faces.length, 12, JSON.stringify(res.groups.map((g) => [g.path, g.leds])));
    // Each tip is one spike, from the shell out (the whole spike when topology says so;
    // geometry alone keeps the part clearly beyond the shell).
    for (const t of tips) {
      const ids = idsOf(t.ranges);
      const spike = r.spikes.find((s) => s.includes(ids[0]!));
      assert.ok(spike, `${t.path} lies on a spike`);
      assert.ok(ids.every((i) => spike!.includes(i)), `${t.path} stays on one spike`);
      assert.ok(ids.includes(spike![SPIKE_LEDS - 1]!), `${t.path} reaches the spike's end`);
      if (withTopology) assert.equal(ids.length, SPIKE_LEDS);
      assert.equal(t.runs, 1, "a spike is wired in one run");
    }
    // The faces are the shell patches.
    sameSets(
      faces.map((f) => idsOf(f.ranges).filter((i) => i < 12 * FACE_LEDS)),
      r.faces,
    );
    // Names: tips.tip1.. in LED order; core.face1.. by lowest id.
    assert.deepEqual(
      tips.map((t) => t.path),
      Array.from({ length: 12 }, (_, i) => `tips.tip${i + 1}`),
    );
    assert.equal(faces[0]!.path, "core.face1");
    assert.ok(idsOf(faces[0]!.ranges).includes(0));
    assert.equal(res.stats.fragmentation["tips.tip1"], 1);
  });
}

test("a straight strip has no tips (and says why); bands still split it", () => {
  const positions: V3[] = Array.from({ length: 100 }, (_, i) => [i * 0.03, 0, 0]);
  const res = suggestGroups({ positions }, { kinds: ["tips"] });
  assert.equal(res.groups.length, 0);
  assert.match(res.notes.join(" "), /no tips/);
  const tall: V3[] = Array.from({ length: 100 }, (_, i) => [0, i * 0.03, 0]);
  const bands = suggestGroups({ positions: tall }, { kinds: ["bands"] });
  assert.deepEqual(
    bands.groups.map((g) => [g.path, g.ranges]),
    [
      ["bands.b0", [0, 25]],
      ["bands.b1", [25, 25]],
      ["bands.b2", [50, 25]],
      ["bands.b3", [75, 25]],
    ],
  );
});

test("segments and channels kinds follow the topology and the hardware", () => {
  const r = radiolarian();
  const seg = suggestGroups({ positions: r.positions, topology: r.topology }, { kinds: ["segments"] });
  assert.equal(seg.groups.length, 24);
  assert.ok(seg.groups.every((g) => g.path.startsWith("seg.")));
  const ch = suggestGroups({ positions: r.positions, channels: [192, 120] }, { kinds: ["channels"] });
  assert.deepEqual(
    ch.groups.map((g) => [g.path, g.ranges]),
    [
      ["ch.ch0", [0, 192]],
      ["ch.ch1", [192, 120]],
    ],
  );
});

test("max_groups caps the proposal and says so", () => {
  const r = radiolarian();
  const res = suggestGroups({ positions: r.positions, topology: r.topology }, { maxGroups: 5 });
  assert.equal(res.groups.length, 5);
  assert.ok(res.notes.some((n) => /max|cap|first 5|more/.test(n)), res.notes.join(" | "));
});
