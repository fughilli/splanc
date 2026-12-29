// splanc.mini A and B: light the side that faces up, as judged by board 3's motion sensor.
// A and B have a motion sensor of their own, and a lamp prefers its own. So board 3 publishes
// with the prefix "rock/", and this effect listens to that name. Without board 3 the lamp
// stays lit from above, dimmed; the side that faces down always keeps a faint glow.
uniform vec3  g   : topic "rock/imu/gravity" = 0.0, -1.0, 0.0;
uniform float age : 0.0 .. 1000000.0 topic "rock/imu/gravity" age = 1000000.0;
uniform vec3  tint : color = 1.0, 0.5, 0.2;
uniform float rest : 0.0 .. 0.3 = 0.06;  // the faint glow

state vec3  up = vec3(0.0, 1.0, 0.0);
state float live;

void update() {
  if (length(g) > 0.1) { up = -normalize(g); }
  live = age < 1.5 ? 1.0 : 0.4;  // dimmed while board 3 is quiet
}

vec3 shade(Led led) {
  vec3 center = (room.min + room.max) * 0.5;
  vec3 v = led.room - center;
  float lit = clamp(dot(v / max(length(v), 0.001), up), 0.0, 1.0);
  return tint * max(rest, lit * live);
}
