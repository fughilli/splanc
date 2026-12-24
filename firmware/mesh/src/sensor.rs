//! A member's IMU shared over the mesh (docs/design/sensor-core.md "Sharing a sensor over
//! the mesh"): a fixture with a running IMU (a hand-held "magic rock") broadcasts its fused
//! motion on [`crate::ports::Port::Sensor`], and every other member's effects read it as the
//! `mesh_imu_*` uniforms (firmware/player_app/uniform_pool.rs).
//!
//! - **Rate:** at most [`Pacer::hz`] samples a second (default [`DEFAULT_HZ`], at most
//!   [`MAX_HZ`]) while the sensor moves; a sensor at rest sends one every [`KEEPALIVE_US`], so
//!   an idle IMU lamp costs the mesh 2 small frames a second.
//! - **Time:** each sample is stamped with mesh time (M4) when it was read, so a receiver
//!   knows its age on its own clock, and the HITL measures the delivery latency without
//!   trusting either fixture's uptime.
//! - **Latest wins:** a receiver keeps the newest sample (by the sender's sequence number);
//!   with two rocks in one mesh, the newest of either drives the uniforms. A lost sample is
//!   covered by the next.
//!
//! Wire (`SAMPLE_LEN` bytes, big-endian like Splanc's other ports): `version (1) ‖ flags (1)
//! ‖ seq (2) ‖ stamp (4: mesh time in µs, low 32 bits) ‖ 16 × f32`. The floats are in the
//! MAP frame effects use (+Y up), in the order of [`VALS`]. Pure, no_std, fixed-size.

/// The wire version.
pub const VERSION: u8 = 1;
/// The stamp is mesh time (the sender's mesh time was synced).
pub const F_STAMPED: u8 = 1;
/// A synthetic sample (console `MESH IMU fake on`, the HITL's injection on a rig without an IMU).
pub const F_FAKE: u8 = 2;

/// Floats per sample.
pub const N_VALS: usize = 16;
/// Bytes on the wire.
pub const SAMPLE_LEN: usize = 8 + 4 * N_VALS;
/// What each float is: (name suffix, first index, width). The receiver's uniforms are
/// `mesh_imu_<suffix>`, the same units as the local `imu_<suffix>`.
pub const VALS: [(&str, usize, usize); 7] = [
    ("quat", 0, 4),
    ("gravity", 4, 3),
    ("lin_accel", 7, 3),
    ("gyro", 10, 3),
    ("shake", 13, 1),
    ("tap", 14, 1),
    ("shake_count", 15, 1),
];

/// Samples a second while moving, by default.
pub const DEFAULT_HZ: u8 = 20;
/// The rate cap (console `MESH IMU hz`).
pub const MAX_HZ: u8 = 50;
/// A sensor at rest still sends this often (receivers see it is alive).
pub const KEEPALIVE_US: i64 = 500_000;

/// One sample.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    pub flags: u8,
    pub seq: u16,
    /// Mesh time (µs) when it was read, low 32 bits (meaningful with [`F_STAMPED`]).
    pub stamp: u32,
    pub vals: [f32; N_VALS],
}

impl Sample {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let o = out.get_mut(..SAMPLE_LEN)?;
        o[0] = VERSION;
        o[1] = self.flags;
        o[2..4].copy_from_slice(&self.seq.to_be_bytes());
        o[4..8].copy_from_slice(&self.stamp.to_be_bytes());
        for (i, v) in self.vals.iter().enumerate() {
            o[8 + 4 * i..12 + 4 * i].copy_from_slice(&v.to_be_bytes());
        }
        Some(SAMPLE_LEN)
    }

    /// A newer version may append fields: the known prefix is read.
    pub fn decode(b: &[u8]) -> Option<Sample> {
        if b.len() < SAMPLE_LEN || b[0] != VERSION {
            return None;
        }
        let mut vals = [0.0f32; N_VALS];
        for (i, v) in vals.iter_mut().enumerate() {
            let w = &b[8 + 4 * i..12 + 4 * i];
            *v = f32::from_be_bytes([w[0], w[1], w[2], w[3]]);
            if !v.is_finite() {
                return None;
            }
        }
        Some(Sample {
            flags: b[1],
            seq: u16::from_be_bytes([b[2], b[3]]),
            stamp: u32::from_be_bytes([b[4], b[5], b[6], b[7]]),
            vals,
        })
    }

    /// Delivery latency (µs): receiver mesh time now minus the stamp (the low 32 bits wrap
    /// every 71 minutes; a difference within ±35 minutes is exact). None if unstamped.
    pub fn latency_us(&self, mesh_now_us: i64) -> Option<i32> {
        (self.flags & F_STAMPED != 0).then(|| (mesh_now_us as u32).wrapping_sub(self.stamp) as i32)
    }
}

/// When a sender sends.
#[derive(Clone, Copy, Debug)]
pub struct Pacer {
    /// Samples a second while moving (0: never send).
    pub hz: u8,
    last_us: Option<i64>,
    /// The counters last sent (a tap or a shake always goes out at the next slot).
    last_events: (f32, f32),
}

impl Default for Pacer {
    fn default() -> Self {
        Pacer { hz: DEFAULT_HZ, last_us: None, last_events: (0.0, 0.0) }
    }
}

impl Pacer {
    /// Set the rate (clamped to [`MAX_HZ`]).
    pub fn set_hz(&mut self, hz: u32) {
        self.hz = hz.min(MAX_HZ as u32) as u8;
    }

    /// The rate allows a sample now (check this before reading the sensor).
    pub fn slot_open(&self, now_us: i64) -> bool {
        self.hz != 0 && self.last_us.is_none_or(|last| now_us - last >= 1_000_000 / self.hz as i64)
    }

    /// Is a send due now for these values? `vals` as [`VALS`].
    pub fn due(&self, now_us: i64, vals: &[f32; N_VALS], always_moving: bool) -> bool {
        if !self.slot_open(now_us) {
            return false;
        }
        let Some(last) = self.last_us else { return true };
        let dt = now_us - last;
        always_moving || dt >= KEEPALIVE_US || moving(vals) || (vals[14], vals[15]) != self.last_events
    }

    /// A sample went out at `now_us`.
    pub fn sent(&mut self, now_us: i64, vals: &[f32; N_VALS]) {
        self.last_us = Some(now_us);
        self.last_events = (vals[14], vals[15]);
    }
}

/// Rotating, accelerating or shaking: thresholds well above an MPU-6050's resting noise.
pub fn moving(v: &[f32; N_VALS]) -> bool {
    let sq = |a: &[f32]| a.iter().map(|x| x * x).sum::<f32>();
    sq(&v[10..13]) > 0.15 * 0.15 || sq(&v[7..10]) > 0.04 * 0.04 || v[13] > 0.01
}

/// A deterministic synthetic sample for `seq` (console `MESH IMU fake on`): the HITL checks
/// the receiver's uniforms against it. gyro = (seq, seq mod 1000, 1); tap = seq / 20 (one a
/// second at 20 Hz); shake ramps 0..1 every 100 samples; the rest is an upright rock at rest.
pub fn fake_vals(seq: u16) -> [f32; N_VALS] {
    let mut v = [0.0f32; N_VALS];
    v[0] = 1.0; // identity quat
    v[5] = -1.0; // gravity: down (map frame, +Y up)
    v[10] = seq as f32;
    v[11] = (seq % 1000) as f32;
    v[12] = 1.0;
    v[13] = (seq % 100) as f32 / 100.0;
    v[14] = (seq / 20) as f32;
    v
}

/// Latency histogram buckets (1 ms each; the last is "≥ 63 ms").
pub const LAT_BUCKETS: usize = 64;

/// A receiver's counters.
#[derive(Clone, Copy, Debug)]
pub struct RxStats {
    pub rx: u32,
    /// Older than or equal to the newest from that origin (out of order, or a duplicate).
    pub stale: u32,
    pub bad: u32,
    /// Sequence numbers skipped between consecutive samples from one origin (lost).
    pub lost: u32,
    pub origin: u16,
    pub last_seq: u16,
    pub first_us: i64,
    pub last_us: i64,
    pub lat_n: u32,
    pub lat_sum_us: i64,
    pub lat_min_us: i32,
    pub lat_max_us: i32,
    pub hist: [u16; LAT_BUCKETS],
}

impl Default for RxStats {
    fn default() -> Self {
        RxStats {
            rx: 0,
            stale: 0,
            bad: 0,
            lost: 0,
            origin: 0,
            last_seq: 0,
            first_us: 0,
            last_us: 0,
            lat_n: 0,
            lat_sum_us: 0,
            lat_min_us: i32::MAX,
            lat_max_us: i32::MIN,
            hist: [0; LAT_BUCKETS],
        }
    }
}

impl RxStats {
    /// Take a sample from `origin` received at local `now_us`: false if it is not newer than
    /// the last one from that origin (the caller drops it).
    pub fn accept(&mut self, origin: u16, s: &Sample, now_us: i64, latency_us: Option<i32>) -> bool {
        if self.rx > 0 && origin == self.origin {
            let d = s.seq.wrapping_sub(self.last_seq);
            if d == 0 || d >= 0x8000 {
                self.stale += 1;
                return false;
            }
            self.lost += d as u32 - 1;
        }
        if self.rx == 0 {
            self.first_us = now_us;
        }
        self.rx += 1;
        self.origin = origin;
        self.last_seq = s.seq;
        self.last_us = now_us;
        if let Some(l) = latency_us {
            self.lat_n += 1;
            self.lat_sum_us += l as i64;
            self.lat_min_us = self.lat_min_us.min(l);
            self.lat_max_us = self.lat_max_us.max(l);
            let b = (l.max(0) / 1000).min(LAT_BUCKETS as i32 - 1) as usize;
            self.hist[b] = self.hist[b].saturating_add(1);
        }
        true
    }

    /// Received samples a second, ×10 (between the first and the last).
    pub fn rate_x10(&self) -> u32 {
        let span = self.last_us - self.first_us;
        if self.rx < 2 || span <= 0 {
            return 0;
        }
        ((self.rx - 1) as i64 * 10_000_000 / span) as u32
    }

    /// The latency percentile `p` (0..100) in ms, from the histogram (bucket upper edge).
    pub fn lat_pct_ms(&self, p: u32) -> Option<u32> {
        let n: u32 = self.hist.iter().map(|&c| c as u32).sum();
        if n == 0 {
            return None;
        }
        let want = (n * p).div_ceil(100).max(1);
        let mut acc = 0;
        for (i, &c) in self.hist.iter().enumerate() {
            acc += c as u32;
            if acc >= want {
                return Some(i as u32 + 1);
            }
        }
        Some(LAT_BUCKETS as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wire_round_trip_and_rejects() {
        let s = Sample { flags: F_STAMPED | F_FAKE, seq: 0xBEEF, stamp: 0xDEAD_0001, vals: fake_vals(1234) };
        let mut b = [0u8; SAMPLE_LEN + 4];
        assert_eq!(s.encode(&mut b), Some(SAMPLE_LEN));
        assert_eq!(SAMPLE_LEN, 72);
        assert_eq!(Sample::decode(&b[..SAMPLE_LEN]), Some(s));
        // A longer (newer) body: the known prefix.
        assert_eq!(Sample::decode(&b), Some(s));
        assert_eq!(Sample::decode(&b[..SAMPLE_LEN - 1]), None, "short");
        let mut v2 = b;
        v2[0] = 2;
        assert_eq!(Sample::decode(&v2[..SAMPLE_LEN]), None, "unknown version");
        let mut nan = b;
        nan[8..12].copy_from_slice(&f32::NAN.to_be_bytes());
        assert_eq!(Sample::decode(&nan[..SAMPLE_LEN]), None, "never a NaN into a uniform");
        assert!(s.encode(&mut [0u8; 10]).is_none());
    }

    #[test]
    fn latency_wraps_and_needs_a_stamp() {
        let mut s = Sample { flags: F_STAMPED, seq: 0, stamp: u32::MAX - 999, vals: [0.0; N_VALS] };
        // Receiver mesh time just past the 32-bit wrap: 1000 + 4000 µs later.
        assert_eq!(s.latency_us((1u64 << 32) as i64 + 4000), Some(5000));
        s.flags = 0;
        assert_eq!(s.latency_us(1), None);
    }

    #[test]
    fn pacer_rate_keepalive_and_events() {
        let mut p = Pacer::default();
        let rest = fake_vals(0).map(|_| 0.0);
        let mut spin = rest;
        spin[10] = 1.0;
        assert!(p.due(0, &rest, false), "first sample goes at once");
        p.sent(0, &rest);
        assert!(!p.due(49_000, &spin, false), "under 1/20 s");
        assert!(p.due(50_000, &spin, false), "moving: every 50 ms");
        assert!(!p.due(50_000, &rest, false), "at rest: not yet");
        assert!(p.due(KEEPALIVE_US, &rest, false), "keepalive");
        let mut tap = rest;
        tap[14] = 1.0;
        assert!(p.due(60_000, &tap, false), "a tap goes at the next slot");
        assert!(p.due(60_000, &rest, true), "fake: always moving");
        p.set_hz(500);
        assert_eq!(p.hz, MAX_HZ);
        p.set_hz(0);
        assert!(!p.due(10_000_000, &spin, true), "off");
    }

    #[test]
    fn rx_latest_wins_losses_rate_and_percentiles() {
        let mut r = RxStats::default();
        let s = |seq| Sample { flags: F_STAMPED, seq, stamp: 0, vals: [0.0; N_VALS] };
        assert!(r.accept(7, &s(10), 1_000_000, Some(3_500)));
        assert!(!r.accept(7, &s(10), 1_010_000, Some(3_500)), "duplicate");
        assert!(!r.accept(7, &s(9), 1_020_000, Some(3_500)), "older");
        assert!(r.accept(7, &s(13), 1_150_000, Some(8_200)), "two lost");
        assert_eq!((r.rx, r.stale, r.lost), (2, 2, 2));
        assert!(!r.accept(7, &s(0xFFFF), 1_200_000, None), "far behind: stale");
        // A new origin starts its own sequence.
        assert!(r.accept(9, &s(1), 1_250_000, Some(70_000)));
        assert_eq!(r.origin, 9);
        assert_eq!(r.rate_x10(), (2 * 10_000_000 / 250_000) as u32);
        assert_eq!((r.lat_min_us, r.lat_max_us, r.lat_n), (3_500, 70_000, 3));
        assert_eq!(r.lat_pct_ms(50), Some(9));
        assert_eq!(r.lat_pct_ms(10), Some(4));
        assert_eq!(r.lat_pct_ms(100), Some(LAT_BUCKETS as u32));
        // Seq wrap is just the next one.
        let mut w = RxStats::default();
        assert!(w.accept(1, &s(0xFFFF), 0, None));
        assert!(w.accept(1, &s(0), 1, None));
        assert_eq!(w.lost, 0);
    }

    #[test]
    fn rest_is_not_moving() {
        let mut v = [0.0; N_VALS];
        v[0] = 1.0;
        v[5] = -1.0;
        assert!(!moving(&v));
        v[11] = 0.2;
        assert!(moving(&v));
    }
}
