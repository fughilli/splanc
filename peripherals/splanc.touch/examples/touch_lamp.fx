// A touch lamp: tap A to turn it on or off, tap B to step the hue, hold B and the hue
// rolls slowly until you let go (no step: a hold is not a tap). Pairs with two_touch.fx
// (the driver publishing touch_a, touch_b and touch_b_hold). On / off is the lamp's own
// power, not this effect: touch_a is bound to it (wire_trigger touch_a), so the firmware
// fades the output (set_transitions) and dithers the low end of the fade. All on the
// lamp: no computer involved once deployed.
uniform trigger touch_b;
uniform float touch_b_hold = 0.0;  // from the driver: 1 while B is held

state float hue = 0.08;

void update() {
  if (fired(touch_b)) { hue = fract(hue + 1.0 / 12.0); }   // a tap: the next of 12 hues
  if (touch_b_hold > 0.5) { hue = fract(hue + dt * 0.08); } // held: a full turn in ~12 s
}

vec3 shade(Led led) {
  return hsv2rgb(hue, 1.0, 1.0);
}
