// MPU-6050, fused-poll variant (D-869): the same part and configuration as
// mpu6050.fx (PLL clock, DLPF 42 Hz, 100 Hz, ±1000 °/s, ±8 g), plus its FIFO
// of accel + gyro frames. Submit with poll_interval_ms 20 and feed_imu.
//
// The IMU still samples at 100 Hz; each poll reads the 2 frames the FIFO
// gathered (up to 3, to catch up after a late poll) with one count read and
// one prefetch. `imu_fifo` tells the host how many samples this poll exported
// (newest in imu_raw_*, older in imu_raw_*_1 / _2) and their spacing; it feeds
// them to the fusion oldest first.
//
// The trade-off against mpu6050.fx (10 ms, one sample per poll), measured on
// HITL (real bus, 300-LED plasma; lp-core.md §4.6):
// - render fps held at 35 in 10 of 10 windows (5 of 10 at 10 ms), and the
//   frame cost is ~1 point lower (+5.5..6.3% against +6.0..6.8% mean);
// - the driver's CPU is the same 2.7% of the core (half the polls, each
//   twice the work);
// - a sample reaches the fusion +5 ms later on average, +10 ms worst, and
//   the fused attitude updates at 50 Hz instead of 100.
export vec3 imu_raw_accel;   // newest sample: counts, ±8 g range (4096 LSB/g)
export vec3 imu_raw_gyro;    // counts, ±1000 °/s range (32.8 LSB/°/s)
export vec3 imu_raw_accel_1; // the sample before it
export vec3 imu_raw_gyro_1;
export vec3 imu_raw_accel_2; // and the one before that
export vec3 imu_raw_gyro_2;
export vec2 imu_fifo;        // (samples this poll 0..3, sample period s)
export float imu_ok;         // 1 once configured and reading

state float configured;

// Three big-endian words from the prefetched FIFO window (FIFO_R_W streams, so
// the window's register offsets index the stream).
vec3 words(int a, int r) {
  return vec3(float(i2c_read16s(a, r)), float(i2c_read16s(a, r + 2)), float(i2c_read16s(a, r + 4)));
}

void poll() {
  int a = 104;                         // 0x68 (AD0 low)
  if (configured < 0.5) {
    int who = i2c_read8(a, 117);       // WHO_AM_I
    if (who != 104 && who != 112 && who != 113 && who != 115 && who != 152) {
      imu_ok = 0.0;
      return;
    }
    int acks = i2c_write(a, 107, 1);   // PWR_MGMT_1: wake, PLL on X gyro
    acks = acks + i2c_write(a, 25, 9); // SMPLRT_DIV: 1 kHz / 10 = 100 Hz
    acks = acks + i2c_write(a, 26, 3); // CONFIG: DLPF ~42 Hz
    acks = acks + i2c_write(a, 27, 16); // GYRO_CONFIG: ±1000 °/s
    acks = acks + i2c_write(a, 28, 16); // ACCEL_CONFIG: ±8 g
    acks = acks + i2c_write(a, 35, 120); // FIFO_EN: accel + gyro xyz (12 B/sample)
    acks = acks + i2c_write(a, 106, 68); // USER_CTRL: FIFO on + FIFO reset
    if (acks == 7) {
      configured = 1.0;
    }
  }
  imu_fifo = vec2(0.0, 0.01);          // nothing this poll until the reads succeed
  int cnt = i2c_read16(a, 114);       // FIFO_COUNT_H/L (bytes)
  if (cnt < 0) {
    return;                            // bus error: the host keeps the last sample
  }
  if (cnt >= 1008 || cnt - (cnt / 12) * 12 != 0) {
    imu_ok = float(i2c_write(a, 106, 68)); // overflowed or misaligned: restart the FIFO
    return;
  }
  int n = cnt / 12;
  if (n > 3) {
    n = 3;                             // the rest waits: one extra per poll drains a backlog
  }
  if (n == 3) {
    // A late poll (or a fast IMU clock): the oldest frame first, on its own.
    if (i2c_prefetch(a, 116, 12) != 1) {
      return;
    }
    imu_raw_accel_2 = words(a, 116);
    imu_raw_gyro_2 = words(a, 122);
  }
  int m = n;
  if (m > 2) {
    m = 2;                             // a prefetch holds 32 B: 2 frames
  }
  if (m == 0) {
    return;                            // (separate ifs: || evaluates both sides)
  }
  if (i2c_prefetch(a, 116, m * 12) != 1) {
    return;
  }
  int r = 116;
  if (m == 2) {
    imu_raw_accel_1 = words(a, 116);   // the older frame: accel, then gyro
    imu_raw_gyro_1 = words(a, 122);
    r = 128;
  }
  imu_raw_accel = words(a, r);         // the newest
  imu_raw_gyro = words(a, r + 6);
  imu_fifo = vec2(float(n), 0.01);
  imu_ok = 1.0;
}
