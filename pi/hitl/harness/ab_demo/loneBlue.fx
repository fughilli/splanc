// Lone-gateway HITL probe (hitl_mesh_lone_gateway.py, #708): solid blue scaled by one slider
// (`gain`), so the analyzer reads the slider straight off the wire. The uniform's manifest
// makes it bigger than one mesh packet: the effect-sharing (M6) path.
uniform float gain : 0.0 .. 1.0 = 1.0;
void update() {}
vec3 shade(Led led) { return vec3(0.0, 0.0, 1.0) * gain; }
