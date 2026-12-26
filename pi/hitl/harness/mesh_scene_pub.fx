// mesh_scene's rock entry (hitl_mesh_scene.py): a steady amber, so its program differs from
// the followers' (meshTopicProbe.fxb).
vec3 shade(Led led) {
  return vec3(1.0, 0.45, 0.05) * (0.6 + 0.4 * led.pos.y);
}
