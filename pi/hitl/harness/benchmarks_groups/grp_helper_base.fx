// LED groups bench (docs/design/led-groups.md §10.7, fx_bench --groups groups.json).
// G2 base: grp_helper.fx with led.idx < 30.0 in place of the group test.
// Intended LED count: 256.
float w(float i) {
  if (i < 30.0) { return 0.9; }
  return 0.1;
}
vec3 shade(Led led) {
  float m = w(float(led.idx));
  return vec3(m, 0.2, 1.0 - m);
}
