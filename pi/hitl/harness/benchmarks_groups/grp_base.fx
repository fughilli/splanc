// LED groups bench (docs/design/led-groups.md §10.7, fx_bench --groups groups.json).
// G1 base: grp_memo.fx with led.idx < 30.0 (and led.idx / 29) in place of the group queries.
// Intended LED count: 256.
vec3 shade(Led led) {
  if (led.idx < 30.0) { return hsv2rgb(led.idx * 0.0344828, 1.0, 1.0); }
  return vec3(0.1, 0.2, 0.9);
}
