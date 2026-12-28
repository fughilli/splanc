// Light the side that faces up, as judged by ANOTHER piece's motion sensor.
// Tilt the piece with the sensor and the light moves around on all the others.
// Which way is down for the other piece, and how many seconds ago we heard it.
uniform vec3  g   : topic "imu/gravity" = 0.0, -1.0, 0.0;
uniform float age : 0.0 .. 1000000.0 topic "imu/gravity" age = 1000000.0;
uniform vec3  tint : color = 1.0, 0.5, 0.2;

state vec3  up;
state float live;

void update() {
  up = -normalize(g);
  live = age < 1.0 ? 1.0 : 0.3;  // dim when the other piece goes quiet
}

vec3 shade(Led led) {
  vec3 center = (room.min + room.max) * 0.5;
  float lit = clamp(dot(normalize(led.room - center), up), 0.0, 1.0);
  return tint * lit * live;
}
