// LED groups format golden (docs/design/led-groups.md §10.1): one query of
// each kind, linked against the radiolarian groups (core.face1..6 over 0..179,
// tips.tip1..12 over 180..299). The test pins the core's IMPORTS extension and
// the generated module byte for byte.
vec3 shade(Led led) {
  float h = float(group_index("tips")) / float(max(group_count("tips"), 1));
  if (in_group("tips")) { return vec3(1.0, h, group_child_t("tips")); }
  return vec3(group_t("core"), group_t("tips.tip3"), 0.25);
}
