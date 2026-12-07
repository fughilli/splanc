// Bench idle: a slow, gentle breathing glow with a soft swell drifting up the
// fixture, so a released COIL rests on something calm instead of the last
// mapping pattern. Warm amber easing towards a dim rose; never fully dark.
uniform vec3  warm  : color = 1.0, 0.45, 0.12;
uniform vec3  cool  : color = 0.55, 0.12, 0.25;
uniform float rate  : 0.05 .. 1.0 = 0.18;   // breaths per second x 2π
uniform float low   : 0.0 .. 1.0 = 0.12;    // floor of the breath
uniform float high  : 0.0 .. 1.0 = 0.55;    // peak of the breath

state float ph;     // breath phase, turns
state float drift;  // swell position, turns
state float level;

void update() {
  ph = fract(ph + dt * rate * 0.159155);
  drift = fract(drift + dt * 0.03);
  level = mix(low, high, 0.5 - 0.5 * cos(ph * 6.283185));
}

vec3 shade(Led led) {
  float swell = 0.5 + 0.5 * sin((led.uv.y - drift) * 6.283185);
  return mix(cool, warm, swell) * (level * (0.75 + 0.25 * swell));
}
