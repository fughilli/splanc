// The effect side of a touch driver: a uniform with the same name as an export follows it.
uniform trigger touch_tap;        // fires once per tap
uniform float touch_down = 0.0;   // 1 while the pad is touched

state float hue;

void update() {
  if (fired(touch_tap)) { hue = fract(hue + 1.0 / 12.0); }  // each tap: the next color
}

vec3 shade(Led led) {
  return hsv2rgb(vec3(hue, 1.0, 0.4 + 0.6 * touch_down));   // brighter while touched
}
