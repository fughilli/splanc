/**
 * Host compile + preview: every skill example compiles with the real compiler
 * wasm and renders on a fixture with the real VM wasm (non-black, a PNG per
 * time, animated where the example animates). Also pins the preview harness:
 * per-LED colours in map order, uniform overrides applied.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { before, test } from "node:test";

import { linkPreview } from "../../web/src/fx/groupLink";
import { prepareEffectFrames } from "../../web/src/fx/previewVideo";
import { FxPreview, fxbImports, generateGroupModule } from "../../web/src/fx/preview";
import { compile, lintWarnings, loadFxHost, preview } from "../src/fxhost";
import type { OutputMap } from "@ledmapper/protocol";
import { yFixture } from "./fakePlayer";

const WASM_ROOT = process.env["AGENT_WASM_ROOT"] ?? "wasm";
const EXAMPLES = process.env["AGENT_EXAMPLES"] ?? join(process.cwd(), "skill/examples");
const ANIMATED = new Set([
  "segment_pulses.fx",
  "noise_field.fx",
  "height_gradient.fx",
  "rainbow_spin.fx",
  "plasma_fixed.fx",
]);

before(async () => {
  await loadFxHost(WASM_ROOT);
});

const files = readdirSync(EXAMPLES).filter((f) => f.endsWith(".fx"));

test("there are examples", () => {
  assert.ok(files.length >= 5, files.join(","));
});

for (const f of files) {
  test(`example ${f} compiles and previews`, async () => {
    const src = readFileSync(join(EXAMPLES, f), "utf8");
    const c = await compile(src);
    assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
    // Teaching material never shows the rate-times-time anti-pattern (or any lint).
    assert.deepEqual(c.warnings, [], JSON.stringify(c.warnings));
    assert.ok(c.uniforms.length > 0, "examples expose knobs");
    const frames = await preview({ fxb: c.fxb, manifest: c.uniforms, bundle: yFixture(), times: [0, 0.7, 2.3] });
    assert.equal(frames.length, 3);
    for (const fr of frames) {
      assert.equal(fr.colors.length, 30);
      assert.equal(fr.png.subarray(1, 4).toString(), "PNG");
    }
    const lit = frames.some((fr) => fr.colors.some(([r, g, b]) => r + g + b > 10));
    assert.ok(lit, "renders something visible");
    if (ANIMATED.has(f)) {
      const a = JSON.stringify(frames[0]!.colors);
      assert.ok(frames.slice(1).some((fr) => JSON.stringify(fr.colors) !== a), "animates");
    }
  });
}

test("uniform overrides reach the VM", async () => {
  const src = readFileSync(join(EXAMPLES, "solid_fill.fx"), "utf8");
  const c = await compile(src);
  const [red] = await preview({ fxb: c.fxb, manifest: c.uniforms, bundle: yFixture(), times: [0], uniforms: { color: [1, 0, 0] } });
  for (const [r, g, b] of red!.colors) {
    assert.ok(r > 200 && g < 10 && b < 10, `${r},${g},${b}`);
  }
  await assert.rejects(
    preview({ fxb: c.fxb, manifest: c.uniforms, bundle: yFixture(), times: [0], uniforms: { nope: 1 } }),
    /unknown uniform/,
  );
});

// -- rate controls: the lint reaches the agent; integrators are smooth in the preview --

const RATE_BAD = `uniform float speed : 0.0 .. 4.0 = 0.2;
vec3 shade(Led led) {
  float p = fract(led.s - time * speed);
  return vec3(p, p, p);
}
`;
const RATE_GOOD = `uniform float speed : 0.0 .. 4.0 = 0.2;
state float ph;
void update() { ph = fract(ph + dt * speed); }
vec3 shade(Led led) {
  float a = atan2(led.pos.y, led.pos.x);
  return vec3(ph, fract(a * 0.15 + ph), 0.0);
}
`;

test("compile + lintWarnings flag a rate uniform times time, by line", async () => {
  const c = await compile(RATE_BAD);
  assert.equal(c.ok, true);
  assert.equal(c.warnings?.length, 1, JSON.stringify(c.warnings));
  assert.equal(c.warnings![0]!.line, 3);
  assert.match(c.warnings![0]!.msg, /^warning: .*`speed`.*fract\(speed_phase \+ dt \* speed\)/s);
  assert.deepEqual(await lintWarnings(RATE_GOOD), []);
});

test("the preview keeps an integrator's phase continuous when the knob moves", async () => {
  // The editor/agent preview (web/src/fx/preview.ts FxPreview over the real VM
  // wasm): ten minutes in, speed 0.2 -> 2.0 mid-run. The integrated phase (red,
  // every LED) may only advance speed*dt per frame; time*speed would jump.
  const c = await compile(RATE_GOOD); // also installs the host wasm modules
  const sim = await FxPreview.create(c.fxb);
  try {
    const fx = yFixture();
    const leds = fx.map!.leds;
    const pos = new Float32Array(leds.length * 3);
    leds.forEach((l, i) => pos.set(l.xyz, i * 3));
    const slot = c.uniforms.find((u) => u.name === "speed")!.slot;
    sim.setUniform(slot, [0.2]);
    const dt = 1 / 30;
    const reds: number[] = [];
    for (let f = 0; f < 40; f++) {
      if (f === 20) sim.setUniform(slot, [2.0]);
      sim.tick(600 + f * dt, dt, f, leds.length);
      const rgb = sim.shadeAll(pos);
      for (let i = 0; i < leds.length; i++) assert.equal(rgb[i * 3], rgb[0], "one phase per frame, every LED");
      reds.push(rgb[0]!);
    }
    const steps = reds.slice(1).map((r, i) => {
      const d = Math.abs(r - reds[i]!);
      return Math.min(d, 256 - d); // on the circle: a wrap is a small step
    });
    const bound = Math.floor((255 * 2.0) / 30) + 2;
    assert.ok(Math.max(...steps) <= bound, `jumped: ${JSON.stringify(steps)}`);
    assert.ok(Math.max(...steps.slice(20)) > Math.max(...steps.slice(0, 19)), "speeds up after the change");
  } finally {
    sim.dispose();
  }
});

// -- LED groups (docs/design/led-groups.md): the preview links the fixture's module --

test("the preview links a group module: group queries preview as on the device", async () => {
  const src = `vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, float(group_index("tips")) / 2.0, group_t("tips")); }
  return vec3(0.0, 0.0, float(group_count("tips")) / 4.0);
}
`;
  const c = await compile(src);
  assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
  assert.equal(c.fxb[4], 6, "a group query makes a format-6 effect");
  const imports = await fxbImports(c.fxb);
  assert.deepEqual(
    imports.map((i) => i.sym),
    ["in_group:tips", "group_index:tips", "group_t:tips", "group_count:tips"],
  );
  const fx = yFixture();
  const n = fx.map!.leds.length; // 30
  // tips.a = LEDs 20..24, tips.b = 25..29.
  const groups = {
    map_id: "y",
    groups: [
      { path: "tips.a", ranges: [20, 5] },
      { path: "tips.b", ranges: [25, 5] },
    ],
  };
  const m = await generateGroupModule(c.fxb, groups, n);
  assert.equal(m.ok, true, JSON.stringify(m.report));
  assert.ok(m.fxm.length > 24 && m.fxm.length <= 4096);
  assert.deepEqual(m.report.missing, []);
  const pos = new Float32Array(n * 3);
  fx.map!.leds.forEach((l, i) => pos.set(l.xyz, i * 3));
  const sim = await FxPreview.create(c.fxb);
  try {
    const shade = () => {
      sim.tick(0, 1 / 30, 0, n);
      return sim.shadeAll(pos);
    };
    // Unbound: every query reads its default (not in a group, count 0).
    const unbound = shade();
    for (let i = 0; i < n; i++) assert.deepEqual(Array.from(unbound.subarray(i * 3, i * 3 + 3)), [0, 0, 0], `led ${i}`);
    const r = sim.linkModule(m.fxm, n);
    assert.ok(r && r.state === 1, JSON.stringify(r));
    const rgb = shade();
    const px = (i: number) => Array.from(rgb.subarray(i * 3, i * 3 + 3));
    assert.deepEqual(px(0), [0, 0, 127], "outside: group_count(tips) = 2 -> 0.5 blue (truncated)");
    assert.deepEqual(px(20), [255, 0, 0], "first LED of tips.a: index 0, t 0");
    // group_t("tips") is the position within all of tips (LEDs 20..29).
    assert.deepEqual(px(24), [255, 0, 113], "LED 24: index 0, t 4/9");
    assert.deepEqual(px(29), [255, 127, 255], "last LED of tips: index 1, t 1");
    assert.deepEqual(px(25), [255, 127, 141], "first LED of tips.b: index 1 -> 0.5 green, t 5/9");
    // Unlinking goes back to the defaults.
    sim.clearLink();
    assert.deepEqual(Array.from(shade()), Array.from(unbound));
  } finally {
    sim.dispose();
  }
});

test("a preview answers group queries on a fixture with 44 overlapping groups and 1620 LEDs (#2451)", async () => {
  // 12 faces of 105 LEDs, 20 tips of 18, and 12 rings of 5 tips each.
  const n = 1620;
  const tip = (t: number): number[] => [1260 + 18 * t, 18];
  const groups = [
    ...Array.from({ length: 12 }, (_, f) => ({ path: `faces.face${f + 1}`, ranges: [105 * f, 105] })),
    ...Array.from({ length: 12 }, (_, f) => ({
      path: `rings.face${f + 1}`,
      ranges: [0, 3, 6, 9, 12].map((k) => (f * 7 + k) % 20).sort((a, b) => a - b).flatMap(tip),
    })),
    ...Array.from({ length: 20 }, (_, t) => ({ path: `tips.tip${t + 1}`, ranges: tip(t) })),
  ];
  assert.equal(groups.length, 44);
  const c = await compile(`vec3 shade(Led led) {
  if (in_group("tips")) { return vec3(1.0, 0.0, 0.0); }
  if (in_group("faces")) { return vec3(0.0, 0.0, float(group_count("tips")) / 20.0); }
  return vec3(1.0, 1.0, 1.0);
}
`);
  assert.equal(c.ok, true, JSON.stringify(c.diagnostics));
  const sim = await FxPreview.create(c.fxb);
  try {
    const px = () => {
      sim.tick(0, 1 / 30, 0, n);
      const rgb = sim.shadeAll(new Float32Array(n * 3));
      return Array.from({ length: n }, (_, i) => Array.from(rgb.subarray(i * 3, i * 3 + 3)).join());
    };
    await linkPreview(sim, c.fxb, { mapId: "m", groups }, n);
    const want = Array.from({ length: n }, (_, i) => (i < 1260 ? "0,0,255" : "255,0,0"));
    assert.deepEqual(px(), want);
    // A VM the screen has dropped meanwhile isn't touched.
    await linkPreview(sim, c.fxb, null, n, () => false);
    assert.deepEqual(px(), want);
    // Another map, without groups: every query is back at its default.
    await linkPreview(sim, c.fxb, null, n);
    assert.ok(px().every((p) => p === "255,255,255"));
  } finally {
    sim.dispose();
  }
});

test("the effect tiles answer group queries when their layout has groups (#2580)", async () => {
  // Two LEDs far apart: the first is in the group. Lit pixels of one colour tell them apart.
  const map = {
    mapId: "m",
    leds: [0, 1].map((id) => ({ id, xyz: [id, 0, 0] as [number, number, number], confidence: 1 })),
  } as unknown as OutputMap;
  const source = `vec3 shade(Led led) { return in_group("tip") ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 0.0, 1.0); }`;
  const lit = async (groups?: { mapId: string; groups: { path: string; ranges: number[] }[] }) => {
    const p = await prepareEffectFrames(source, { size: 32, layout: { map, groups } });
    assert.ok(p);
    try {
      const px = p.frame(0);
      let red = false;
      let blue = false;
      for (let i = 0; i < px.length; i += 4) {
        red ||= px[i]! > 100;
        blue ||= px[i + 2]! > 100;
      }
      return { red, blue };
    } finally {
      p.preview.dispose();
    }
  };
  assert.deepEqual(await lit({ mapId: "m", groups: [{ path: "tip", ranges: [0, 1] }] }), { red: true, blue: true });
  assert.deepEqual(await lit(), { red: false, blue: true }, "a map without groups: every query is empty");
});
