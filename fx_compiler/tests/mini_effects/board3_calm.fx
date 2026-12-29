// splanc.mini 3: a faint, calm light while it steers A and B. It breathes slowly and needs
// neither the motion sensor nor the touch module.
uniform vec3  tint : color = 1.0, 0.45, 0.15;
uniform float level : 0.02 .. 0.5 = 0.10;   // at its brightest
uniform float secs : 3.0 .. 20.0 = 8.0;     // one breath

state float breath;  // 0..1, one turn per breath

void update() {
  breath = fract(breath + dt / secs);
}

vec3 shade(Led led) {
  float b = 0.5 - 0.5 * cos(breath * 6.2831853);
  return tint * level * (0.4 + 0.6 * b);
}
