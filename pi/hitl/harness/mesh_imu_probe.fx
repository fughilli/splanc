// mesh_imu_share's probe (pi/hitl/harness/hitl_mesh_imu_share.py): reads another member's
// IMU through the mesh_imu_* uniforms. The harness reads the uniform slots back in
// declaration order (mesh_imu_share_core.SLOT_*): keep the order.
uniform vec3 mesh_imu_gyro = 0.0, 0.0, 0.0;
uniform float mesh_imu_tap : 0.0 .. 100000.0 = 0.0;
uniform float mesh_imu_age : 0.0 .. 1000000.0 = 0.0;
uniform vec3 mesh_imu_gravity = 0.0, -1.0, 0.0;

vec3 shade(Led led) {
  // Bright while samples are fresh, a hue that walks with the sender's sequence.
  float live = clamp(1.0 - mesh_imu_age, 0.0, 1.0);
  float h = fract(mesh_imu_gyro.x / 64.0 + led.pos.x * 0.1);
  return vec3(h, 1.0 - h, 0.3) * (0.1 + 0.9 * live);
}
