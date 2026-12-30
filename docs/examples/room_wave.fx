// A band of light that crosses the whole room, from one piece to the next.
// Every piece runs this same program. Two things make them one picture:
//   led.room    each LED's position in the shared room, in meters
//   phase_sync  a phase every piece computes from the shared show clock
uniform float speed : 0.02 .. 1.0  = 0.15;  // crossings per second
uniform float span  : 0.5 .. 20.0  = 5.0;   // length of the room along x, in meters
uniform float width : 0.02 .. 0.5  = 0.12;  // width of the band, as a part of span
uniform vec3  tint  : color        = 1.0, 0.45, 0.1;

state float ph;

void update() {
  phase_sync(ph, speed);
}

vec3 shade(Led led) {
  float d = abs(fract(led.room.x / span - ph + 0.5) - 0.5);  // distance to the band
  float glow = max(0.0, 1.0 - d / width);
  return tint * (0.03 + glow * glow);
}
