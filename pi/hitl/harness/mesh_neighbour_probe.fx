// mesh_neighbour's subscriber (hitl_mesh_topics.py): the neighbour topics this member
// computes (mesh/peers, mesh/nearest) and a neighbour's one-hop topic. Slot order =
// mesh_topics_core.NB_SLOT_*.
uniform float peers : 0.0 .. 100.0 topic "mesh/peers" = -1.0;
uniform vec4 nearest : topic "mesh/nearest" = 0.0, 0.0, 0.0, -2.0;
uniform float shake : 0.0 .. 1.0 topic "imu/shake" = 0.0;
uniform float age : 0.0 .. 1000000.0 topic "imu/shake" age = 0.0;

vec3 shade(Led led) {
  float live = clamp(1.0 - age, 0.0, 1.0);
  float lit = step(led.pos.x * 0.1, peers * 0.1 + 0.05);
  return vec3(0.2, lit, live);
}
