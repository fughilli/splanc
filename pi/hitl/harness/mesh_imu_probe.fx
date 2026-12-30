// mesh_imu_share's subscriber (pi/hitl/harness/hitl_mesh_topics.py): another member's IMU
// through topics (docs/design/mesh-messaging.md §2). The harness reads the uniform slots
// back in declaration order (mesh_topics_core.IMU_SLOT_*): keep the order.
uniform vec3 gyro : topic "imu/gyro" = 0.0, 0.0, 0.0;
uniform float tap : 0.0 .. 100000.0 topic "imu/tap" = 0.0;
uniform float age : 0.0 .. 1000000.0 topic "imu/gyro" age = 0.0;
uniform vec3 gravity : topic "imu/gravity" = 0.0, -1.0, 0.0;

vec3 shade(Led led) {
  // Bright while values are fresh, a hue that walks with the publisher's sequence.
  float live = clamp(1.0 - age, 0.0, 1.0);
  float h = fract(gyro.x / 64.0 + led.pos.x * 0.1);
  return vec3(h, 1.0 - h, 0.3) * (0.1 + 0.9 * live);
}
