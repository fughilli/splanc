// LED groups bench (docs/design/led-groups.md §10.7, fx_bench --groups groups.json).
// G2: the group query inside a helper (memo skips helpers: the lane path).
// Intended LED count: 256.
float w(float i) {
  if (in_group("tips")) { return 0.9; }
  return 0.1;
}
vec3 shade(Led led) {
  float m = w(float(led.idx));
  return vec3(m, 0.2, 1.0 - m);
}
