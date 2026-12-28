// Effect: a calm glow that turns warm and bright when a hand comes close.
uniform float hand_near : 0.0 .. 1.0 = 0.0;
uniform trigger hand_arrive;

state float smooth_hand;
state float flash;

void update() {
  smooth_hand = mix(smooth_hand, hand_near, min(dt * 6.0, 1.0));
  if (fired(hand_arrive)) { flash = 1.0; }
  flash = max(flash - dt * 2.0, 0.0);
}

vec3 shade(Led led) {
  vec3 calm = vec3(0.02, 0.05, 0.15);
  vec3 warm = vec3(1.0, 0.45, 0.1);
  return mix(calm, warm, smooth_hand) + vec3(0.3, 0.3, 0.3) * flash;
}
