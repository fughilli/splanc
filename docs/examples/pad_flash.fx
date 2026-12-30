// Effect: a wave of light runs through the room on every tap, on whichever piece it was.
uniform float taps : topic "pad/taps" = 0.0;
uniform vec3  tint : color = 0.3, 0.6, 1.0;

state float last;
state float t = 10.0;  // seconds since the last tap

void update() {
  t = t + dt;
  if (taps != last) {
    t = 0.0;
    last = taps;
  }
}

vec3 shade(Led led) {
  float front = t * 2.0;  // the wave travels 2 m per second
  float d = abs(length(led.room) - front);
  return tint * (0.05 + smoothstep(0.4, 0.0, d));
}
