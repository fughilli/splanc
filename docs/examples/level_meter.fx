// Fill the piece from the bottom up. `level` can come from a slider, a driver or OSC.
uniform float level : 0.0 .. 1.0 = 0.3;
uniform vec3  tint  : color = 0.1, 0.8, 0.4;

vec3 shade(Led led) {
  float height = (led.room.y - room.min.y) / max(room.max.y - room.min.y, 0.01);
  return height < level ? tint : tint * 0.03;
}
