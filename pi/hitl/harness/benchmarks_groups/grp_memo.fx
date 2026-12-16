// LED groups bench (docs/design/led-groups.md §10.7, fx_bench --groups groups.json).
// G1: group queries in shade(): group_t inside a memoized expression (cached per LED),
// in_group as the branch (one lane read).
// Intended LED count: 256.
vec3 shade(Led led) {
  if (in_group("tips")) { return hsv2rgb(group_t("tips"), 1.0, 1.0); }
  return vec3(0.1, 0.2, 0.9);
}
