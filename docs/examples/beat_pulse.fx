// Pulse on the beat. Without a beat, the light follows the loudness instead.
uniform float audio_level : 0.0 .. 1.0 = 0.2;       // how loud it is
uniform float audio_beat_phase : 0.0 .. 1.0 = 0.0;  // 0 on the beat, then up to 1
uniform float audio_beat_conf : 0.0 .. 1.0 = 0.0;   // how sure we are that there is a beat
uniform vec3  tint : color = 1.0, 0.2, 0.5;

state float glow;

void update() {
  float pulse = (1.0 - audio_beat_phase) * (1.0 - audio_beat_phase);
  float sure = smoothstep(0.3, 0.6, audio_beat_conf);
  glow = mix(audio_level, pulse, sure);
}

vec3 shade(Led led) {
  return tint * (0.05 + 0.95 * glow);
}
