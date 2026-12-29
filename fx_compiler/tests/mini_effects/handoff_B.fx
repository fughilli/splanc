// splanc.mini B: every tap on board 3's splanc.touch sends the light to the other fixture.
// The two fixtures form one line, A from 0 to 1 and B from 1 to 2. Odd or even taps say who
// holds the light. Board 3 repeats the count twice a second, so a lost message is made good
// by the next one. Without any message A holds the light; the other always keeps a faint glow.
uniform float side : 0.0 .. 1.0 = 1.0;  // 0: fixture A, 1: fixture B
uniform float taps : topic "rock/pad/taps" = 0.0;
uniform float age  : 0.0 .. 1000000.0 topic "rock/pad/taps" age = 1000000.0;
uniform float secs : 0.3 .. 4.0 = 1.2;  // how long the light travels
uniform vec3  tint : color = 0.3, 0.6, 1.0;
uniform float rest : 0.0 .. 0.3 = 0.06;  // the faint glow

state float pos;    // 0: the light is on A, 1: on B
state float heard;  // 1 once a count arrived

void update() {
  float to = mod(taps, 2.0) > 0.5 ? 1.0 : 0.0;
  if (heard < 0.5 && age < 2.0) {  // just started: join where the light is, no travel
    heard = 1.0;
    pos = to;
  }
  float d = dt / secs;
  pos = clamp(to, pos - d, pos + d);
}

vec3 shade(Led led) {
  float x = side + (float(led.idx) + 0.5) / float(led.count);
  float off = abs(x - 0.5 - smoothstep(0.0, 1.0, pos));
  return tint * max(rest, smoothstep(0.5, 0.0, off));
}
