// Glowing tips (LED groups): every child of the "tips" group (tips.tip1, tips.tip2, ...)
// fills from its base to its end, each tip in its own hue and a little behind the one
// before it; the rest of the fixture (the core) breathes a dim blue. Needs groups on the
// fixture (get_groups / suggest_groups + set_groups): a fixture without a "tips" group
// shows only the core. group_child_t runs 0..1 along each tip in LED-id order, so "base
// to end" assumes each tip is wired from its base outward.
uniform float speed : 0.05 .. 2.0 = 0.4;
uniform float glow  : 0.0 .. 1.0 = 0.25;
uniform vec3  core  : color = 0.0, 0.15, 0.6;

shared state float fill;   // the fill front, in cycles (0..1)
shared state float breath; // the core's breathing phase (0..1)

void update() {
  // Rate knobs are integrated, never `time * speed`; shared + phase_sync keeps every
  // fixture running this in step.
  phase_sync(fill, speed);
  phase_sync(breath, 0.2);
}

vec3 shade(Led led) {
  if (in_group("tips")) {
    float n = float(max(group_count("tips"), 1));
    float k = float(group_index("tips"));
    float t = group_child_t("tips");
    float front = fract(fill - k / n);
    float lit = 1.0 - smoothstep(front - 0.05, front, t);
    return hsv2rgb(k / n, 0.8, 1.0) * (glow + (1.0 - glow) * lit);
  }
  return core * (0.6 + 0.4 * sin(breath * 6.2832));
}
