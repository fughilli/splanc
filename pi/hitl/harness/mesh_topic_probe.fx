// mesh_topic_pub's subscriber (hitl_mesh_topics.py): a topic a driver on another member
// publishes (mesh_topic_driver.fx). Slot order = mesh_topics_core.PUB_SLOT_*.
uniform float count : 0.0 .. 10000000.0 topic "test/count" = 0.0;
uniform float age : 0.0 .. 1000000.0 topic "test/count" age = 0.0;

vec3 shade(Led led) {
  float live = clamp(1.0 - age, 0.0, 1.0);
  float h = fract(count / 32.0 + led.pos.x * 0.1);
  return vec3(h, 0.3, 1.0 - h) * (0.1 + 0.9 * live);
}
