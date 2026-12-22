// ctrldrop C12 HITL (hitl_mesh_gateway.py --commit-seconds): meshTint's `gain` (slot 0, the
// dragged slider) plus four sliders the commit phase releases in turn.
uniform float gain : 0.0 .. 1.0 = 1.0;
uniform float red : 0.0 .. 1.0 = 0.1;
uniform float green : 0.0 .. 1.0 = 0.3;
uniform float blue : 0.0 .. 1.0 = 1.0;
uniform float white : 0.0 .. 1.0 = 0.0;
void update() {}
vec3 shade(Led led) { return (vec3(red, green, blue) + vec3(white)) * gain; }
