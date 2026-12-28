/**
 * One-time seeding of built-in STARTER effects into the library, so a fresh
 * install has something to browse/edit without writing a shader from scratch.
 *
 * Idempotent AND deletion-respecting (like store/seedMaps.ts): a localStorage
 * flag records that we've seeded, so a starter the user deletes is not
 * resurrected on the next load. Scripts are lifted from the AI system-prompt
 * examples and editor DEFAULT_SCRIPT — small and known to compile with
 * fx_compiler.
 */

import { effectStore, type StoredEffect } from "./effectStore";
import { COLOR_TEST_ID, COLOR_TEST_NAME, COLOR_TEST_SOURCE } from "../color/colorTestEffect";
import { SHOWCASE_SCENES } from "../demo/showcaseScenes";
import { migrateSampleEffectNames, SHORT_STARTER_NAMES } from "./sampleNames";

// v7: the starters run in step on a mesh (shared state, phase_sync, led.room).
const SEED_FLAG = "ledmapper.seededEffects.v7";
/** An install with this flag has had every starter there is: one it lacks was deleted. */
const SEEDED_BEFORE = "ledmapper.seededEffects.v6";

interface Starter {
  id: string;
  name: string;
  tags: string[];
  source: string;
}

export const STARTERS: Starter[] = [
  {
    id: COLOR_TEST_ID,
    name: COLOR_TEST_NAME,
    tags: ["starter", "test"],
    source: COLOR_TEST_SOURCE,
  },
  {
    id: "builtin-rainbow-sweep",
    name: "Rainbow sweep",
    tags: ["starter"],
    source: `uniform float scale : 0.2 .. 4.0 = 1.0;
uniform float drift : 0.0 .. 2.0 = 0.3;

// The phase is shared: every fixture in the show holds the same one, also one that joins
// late. (Rate knobs are never time * drift: that jumps when the knob moves.)
shared state float hue;

void update() { phase_sync(hue, drift); }

// led.room is the place in the room, so the rainbow runs on from one fixture to the next.
vec3 shade(Led led) {
  float h = fract(led.room.y * scale + hue);
  return hsv2rgb(h, 0.9, 1.0);
}
`,
  },
  {
    id: "builtin-breathing-pulse",
    name: "Breathing pulse",
    tags: ["starter"],
    source: `uniform float rate : 0.1 .. 3.0 = 0.6;
uniform float ripple : 0.0 .. 1.0 = 0.0;   // 0: the room breathes as one
uniform vec3 base : color = 1.0, 0.3, 0.1;

shared state float ph;   // one breath for every fixture in the show
state float glow;
state vec3 middle;
state float spread;

void update() {
  phase_sync(ph, rate * 0.159155);   // rate in rad/s -> turns
  glow = 0.5 + 0.5 * sin(ph * 6.283185);
  // With ripple up, the breath spreads from the middle of the room.
  middle = (room.min + room.max) * 0.5;
  spread = ripple / max(length(room.max - room.min) * 0.5, 0.01);
}

vec3 shade(Led led) {
  if (spread > 0.0) {
    return base * (0.5 + 0.5 * sin((ph - length(led.room - middle) * spread) * 6.283185));
  }
  return base * glow;
}
`,
  },
  {
    id: "builtin-comet",
    name: SHORT_STARTER_NAMES["builtin-comet"],
    tags: ["starter"],
    source: `uniform float speed : 0.0 .. 5.0 = 1.0;
uniform float width : 0.02 .. 0.5 = 0.12;
uniform vec3 tint : color = 0.2, 0.6, 1.0;
uniform bool across = false;   // fly through the room, from fixture to fixture

shared state float head;
state vec3 path;               // the room's long horizontal side, as 1 / its length
state float start;

void update() {
  phase_sync(head, speed);
  vec3 size = max(room.max - room.min, vec3(0.001, 0.001, 0.001));
  if (size.x >= size.z) { path = vec3(1.0 / size.x, 0.0, 0.0); }
  else { path = vec3(0.0, 0.0, 1.0 / size.z); }
  start = dot(room.min, path);
}

vec3 shade(Led led) {
  float s = led.s;
  if (across) { s = dot(led.room, path) - start; }
  float phase = fract(s - head);
  float band = smoothstep(width, 0.0, abs(phase - 0.5));
  return tint * band;
}
`,
  },
  {
    // Topology flood: a single wavefront filling the whole structure from the
    // root outward, following the strands and splitting at junctions — the
    // native "flood" as a shader, riding led.dist (geodesic distance 0..1).
    id: "builtin-flood",
    name: "Flood",
    tags: ["starter", "topology"],
    source: `uniform float speed : 0.05 .. 2.0 = 0.35;
uniform float tail : 0.05 .. 0.6 = 0.25;
uniform vec3 tint : color = 0.2, 0.7, 1.0;
uniform float rainbow : 0.0 .. 1.0 = 0.0;
uniform bool across = false;   // flood the room, from fixture to fixture

// A wavefront leaves an endpoint and propagates outward by geodesic distance,
// lighting each LED as it arrives then decaying behind it; once everything has
// faded it restarts from a DIFFERENT random endpoint. flood_from(node) reseats
// led.dist to be the distance from that endpoint (0..1), so the fill follows
// the wires and forks at Ys. Across the room it starts at a random place instead.
//
// The wave and the count of waves are shared, and the random choices come from that
// count, so every fixture in the show floods together and makes the same choice.
shared state float ph;     // 0..1 over one wave
shared state float before; // ph on the last frame
shared state int wave;
state int from;            // the wave flood_from() was called for, + 1
state float front;
state vec3 source;
state float far;

void update() {
  phase_sync(ph, speed / (1.0 + tail));
  if (ph < before - 0.5) { wave = (wave + 1) % 4096; }
  before = ph;
  front = ph * (1.0 + tail);
  if (from != wave + 1) {
    from = wave + 1;
    int tc = term_count();
    int k = int(hash(float(wave) * 0.717) * float(tc));
    flood_from(term(min(k, max(tc - 1, 0))));
  }
  vec3 size = room.max - room.min;
  float n = float(wave);
  source = room.min + size * vec3(hash(n + 0.1), hash(n + 0.4), hash(n + 0.7));
  far = 1.0 / max(length(size), 0.01);
}

vec3 shade(Led led) {
  float d = led.dist;
  if (across) { d = length(led.room - source) * far; }
  float reached = front - d;            // >0 once the front has passed
  float lit = clamp(1.0 - reached / tail, 0.0, 1.0) * step(0.0, reached);
  vec3 hue = hsv2rgb(d, 0.9, 1.0);
  vec3 col = tint * (1.0 - rainbow) + hue * rainbow;
  return col * lit;
}
`,
  },
  {
    // Agentic chaser: each agent walks the topology graph one segment at a time
    // and, at every junction, CHOOSES a random incident segment (per-agent path
    // choice) — the native "agentic pulse". Uses the graph-query intrinsics
    // (seg_len / seg_node / node_deg / node_seg) over `state` agents.
    id: "builtin-agentic-pulse",
    name: SHORT_STARTER_NAMES["builtin-agentic-pulse"],
    tags: ["starter", "topology"],
    source: `uniform float speed : 0.05 .. 2.0 = 0.5;
uniform float glow : 0.01 .. 0.3 = 0.08;
uniform int count : 1 .. 8 = 3;
uniform vec3 tint : color = 0.9, 0.5, 0.1;

struct Agent { int seg; float s; int hops; };
state Agent ag[8];   // where they are on THIS fixture's strands, so not shared

// The run is shared: all fixtures in the show send their agents out together, and the
// choices come from the run and the junction count, so equal fixtures choose alike.
shared state float ph;
shared state float before;
shared state int run;
state int spawned;   // the run the agents were sent out for, + 1
state float shown;

void update() {
  phase_sync(ph, speed / 6.0);
  if (ph < before - 0.5) { run = (run + 1) % 4096; }
  before = ph;
  // Fade out at the end of a run and in at the start of the next.
  shown = smoothstep(0.0, 0.04, ph) * (1.0 - smoothstep(0.96, 1.0, ph));
  if (spawned != run + 1) {
    spawned = run + 1;
    // Spawn each agent at a RANDOM endpoint (terminus) of the graph, on a
    // segment leaving it — then they traverse and branch at junctions below.
    int tc = term_count();
    for (int i = 0; i < 8; i = i + 1) {
      int node = term(int(hash(float(i) * 3.7 + float(run) * 0.31 + 1.0) * float(tc)));
      int sg = node_seg(node, 0);
      if (sg < 0) { sg = i; }
      ag[i].seg = sg;
      ag[i].s = 0.0;
      ag[i].hops = 0;
    }
  }
  for (int i = 0; i < 8; i = i + 1) {
    if (i < count) {
      int sg = ag[i].seg;
      float L = seg_len(sg);
      if (L < 0.001) { L = 1.0; }
      float ns = ag[i].s + speed * dt / L;
      if (ns < 1.0) {
        ag[i].s = ns;
      } else {
        // Reached the 'b' endpoint: pick a random segment leaving this junction.
        int node = seg_node(sg, 1);
        int deg = node_deg(node);
        if (deg > 0) {
          float r = hash(float(run) * 0.13 + float(ag[i].hops) * 1.9 + float(i) * 9.7);
          int choice = int(r * float(deg));
          if (choice >= deg) { choice = 0; }
          ag[i].seg = node_seg(node, choice);
        }
        ag[i].hops = (ag[i].hops + 1) % 4096;
        ag[i].s = 0.0;
      }
    }
  }
}

vec3 shade(Led led) {
  float v = 0.0;
  for (int i = 0; i < 8; i = i + 1) {
    if (i < count) {
      if (int(led.seg) == ag[i].seg) {
        float d = abs(led.s - ag[i].s);
        v = max(v, smoothstep(glow, 0.0, d));
      }
    }
  }
  return tint * (v * shown);
}
`,
  },
  {
    // Topology pulse: several glows travelling outward from the root along the
    // strands, each splitting at every junction — the native "pulse" as a
    // shader. Each pulse is a moving glow in led.dist (geodesic distance).
    id: "builtin-pulse",
    name: "Pulse",
    tags: ["starter", "topology"],
    source: `uniform float speed : 0.05 .. 2.0 = 0.4;
uniform float width : 0.02 .. 0.35 = 0.1;
uniform int agents : 1 .. 6 = 2;
uniform vec3 tint : color = 1.0, 0.4, 0.1;
uniform float rainbow : 0.0 .. 1.0 = 1.0;
uniform bool across = false;   // spread from the middle of the room, over every fixture

shared state float head;
state vec3 middle;
state float far;

void update() {
  phase_sync(head, speed);
  middle = (room.min + room.max) * 0.5;
  far = 1.0 / max(length(room.max - room.min) * 0.5, 0.01);
}

vec3 shade(Led led) {
  float at = led.dist;
  if (across) { at = length(led.room - middle) * far; }
  float v = 0.0;
  float inv = 1.0 / float(agents);
  for (int k = 0; k < 6; k = k + 1) {
    if (k < agents) {
      // Evenly-staggered wavefronts, each a glow of radius \`width\` in geodesic
      // distance; junctions light both branches for free (both have dist ~ p).
      float p = fract(head + float(k) * inv);
      float d = abs(at - p);
      v = max(v, smoothstep(width, 0.0, d));
    }
  }
  vec3 hue = hsv2rgb(at, 0.9, 1.0);
  vec3 col = tint * (1.0 - rainbow) + hue * rainbow;
  return col * v;
}
`,
  },
  {
    id: "builtin-trails",
    name: "Trails",
    tags: ["starter", "topology"],
    source: `uniform float decay : 0.5 .. 0.98 = 0.85;
uniform float speed : 0.0 .. 4.0 = 1.2;
uniform float width : 0.02 .. 0.3 = 0.08;
uniform vec3 tint : color = 0.2, 0.8, 1.0;
uniform float rainbow : 0.0 .. 1.0 = 0.6;
uniform bool across = false;   // spread from the middle of the room, over every fixture

// A hidden per-LED buffer holds each LED's fading brightness, so the moving
// head leaves a comet-like trail that persists across frames (feedback in
// shade() — each LED reads its own slot, decays it, writes it back).
buffer float trail;

shared state float head;
state float keep;
state vec3 middle;
state float far;

void update() {
  phase_sync(head, speed * 0.2);
  keep = pow(decay, dt * 60.0);   // equally long trails at any frame rate
  middle = (room.min + room.max) * 0.5;
  far = 1.0 / max(length(room.max - room.min) * 0.5, 0.01);
}

vec3 shade(Led led) {
  float at = led.dist;
  if (across) { at = length(led.room - middle) * far; }
  float spark = smoothstep(width, 0.0, abs(at - head));
  float v = max(trail[led.idx] * keep, spark);
  trail[led.idx] = v;
  vec3 hue = hsv2rgb(at, 0.85, 1.0);
  vec3 col = tint * (1.0 - rainbow) + hue * rainbow;
  return col * v;
}
`,
  },
  {
    id: "builtin-texture-map",
    name: "Texture map",
    tags: ["starter"],
    source: `texture vec3 tex(24, 24);
uniform vec3 a : color = 0.1, 0.2, 0.8;
uniform vec3 b : color = 1.0, 0.6, 0.1;

// Bake a radial gradient into the 2D texture ONCE, when the effect loads: how much of
// each colour. shade then just samples it per-LED via led.uv — a top-down texture-mapped
// wash. Swap the bake loop for any pattern, or paint(tex, uv, c) at runtime.
void init() {
  for (int y = 0; y < 24; y = y + 1) {
    for (int x = 0; x < 24; x = x + 1) {
      float d = distance(vec2(float(x), float(y)) / 23.0, vec2(0.5, 0.5)) * 2.0;
      tex[y * 24 + x] = vec3(1.0 - d, d, 0.0);
    }
  }
}

vec3 shade(Led led) {
  vec3 w = sample(tex, led.uv);
  return a * w.x + b * w.y;
}
`,
  },
];

/** Seed the built-in starter effects once. Cheap no-op after the first run. */
export async function seedBuiltinEffects(): Promise<void> {
  await migrateSampleEffectNames();
  await seedShowcaseDemos();
  try {
    if (localStorage.getItem(SEED_FLAG)) return;
    const update = localStorage.getItem(SEEDED_BEFORE) !== null;
    const now = new Date().toISOString();
    for (const s of STARTERS) {
      // Refresh the preset's read-only source while preserving its display name
      // if the user changed it and keeping its place in the library.
      const existing = await effectStore.get(s.id);
      if (!existing && update) continue;
      const rec: StoredEffect = {
        id: s.id,
        ...(existing?.nameCustomized ? { name: existing.name, nameCustomized: true } : { name: s.name }),
        source: s.source,
        tags: s.tags,
        ...(existing?.folder ? { folder: existing.folder } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      await effectStore.createWithId(rec);
    }
    localStorage.setItem(SEED_FLAG, "1");
  } catch (e) {
    // Never let seeding block app startup.
    console.warn("seedBuiltinEffects failed", e);
  }
}

async function seedShowcaseDemos(): Promise<void> {
  for (const demo of SHOWCASE_SCENES) {
    const key = demo.scene.mapId === "sample-maxa" ? "maxa" : demo.scene.mapId;
    const flag = `ledmapper.seededEffects.${key}.v2`;
    try {
      if (localStorage.getItem(flag)) continue;
      const existing = await effectStore.get(demo.id);
      const now = new Date().toISOString();
      if (existing) {
        await effectStore.createWithId({ ...existing, source: demo.source, updatedAt: now });
      } else if (!localStorage.getItem(`ledmapper.seededEffects.${key}.v1`)) {
        await effectStore.createWithId({
          id: demo.id, name: demo.name, source: demo.source,
          scene: structuredClone(demo.scene), tags: demo.tags,
          createdAt: now, updatedAt: now,
        });
      }
      localStorage.setItem(flag, "1");
    } catch (error) { console.warn(`Could not seed ${demo.name}`, error); }
  }
}
