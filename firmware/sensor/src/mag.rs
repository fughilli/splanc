//! Magnetometer: gyro-aided calibration (axis alignment + hard-iron offset)
//! and the calibration record. The heading correction itself is
//! [`crate::fusion::AttitudeFilter::correct_heading`].
//!
//! ## Why the gyro calibrates the compass
//!
//! A magnetometer on the same board as the IMU has two unknowns that matter
//! for heading: how its axes map onto the IMU's (the parts are placed and
//! rotated independently, and each datasheet has its own axis convention),
//! and the board's own hard-iron field (a constant offset in the sensor
//! frame: the converter's inductor, screws, the battery).
//!
//! Both are observable from the gyro while the board turns. The Earth field
//! is fixed in the world, so in the body frame it turns opposite to the
//! body: over a short interval with rotation vector `θ = ω·dt` (IMU frame),
//!
//! ```text
//!   m'(t1) − m'(t0) = −θ × (m̄' − o)        m' = R·m (IMU frame), o = offset
//!   ⇒  y := Δm' + θ × m̄'  =  θ × o         (linear in o)
//! ```
//!
//! For each of the 24 proper axis-aligned rotations `R` (the parts sit at
//! multiples of 90° and both use right-handed axes), least squares over `o`
//! leaves a residual. The right `R` fits to the noise floor; every wrong one
//! leaves the rotation itself unexplained. One pass over the samples updates
//! all 24 candidates: the normal matrix `Σ(|θ|²I − θθᵀ)` doesn't depend on
//! `R`, so each candidate only keeps a 3-vector and a scalar.
//!
//! The offset is observable once the board has turned about at least two
//! axes (the normal matrix is full rank); [`MagLearner::solve`] waits for
//! that and for a clear winner. Soft-iron (scale/skew) is ignored: a few
//! percent on a board without magnetic shielding.
//!
//! A fixture that never moves after it is mounted never calibrates on its
//! own, so the result is persisted ([`MagCal::encode`]) and a one-time
//! "turn it around in your hands" is the setup step.

use crate::calib::crc32;
use crate::math::{sqrt, Vec3};

/// The 24 proper rotations that map axes onto axes (signed permutations
/// with determinant +1): `out[i] = sign[i] * in[perm[i]]`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AxisRot {
    pub perm: [u8; 3],
    pub sign: [i8; 3],
}

pub const N_ROT: usize = 24;

/// Rotation `idx` (0..24); index 0 is the identity.
pub fn axis_rot(idx: usize) -> AxisRot {
    // Even permutations keep det(P) = +1, odd ones flip it; the signs must
    // multiply to det(P) so the whole map is a rotation.
    const PERMS: [([u8; 3], i8); 6] =
        [([0, 1, 2], 1), ([1, 2, 0], 1), ([2, 0, 1], 1), ([1, 0, 2], -1), ([0, 2, 1], -1), ([2, 1, 0], -1)];
    let (perm, parity) = PERMS[idx / 4];
    // Four sign patterns per permutation with product = parity.
    let s01: [(i8, i8); 4] = [(1, 1), (1, -1), (-1, 1), (-1, -1)];
    let (a, b) = s01[idx % 4];
    AxisRot { perm, sign: [a, b, parity * a * b] }
}

impl AxisRot {
    pub fn apply(&self, v: Vec3) -> Vec3 {
        let a = v.to_array();
        Vec3::new(
            self.sign[0] as f32 * a[self.perm[0] as usize],
            self.sign[1] as f32 * a[self.perm[1] as usize],
            self.sign[2] as f32 * a[self.perm[2] as usize],
        )
    }
    /// The inverse (transpose): `apply_inv(apply(v)) == v`.
    pub fn apply_inv(&self, v: Vec3) -> Vec3 {
        let a = v.to_array();
        let mut o = [0.0f32; 3];
        for i in 0..3 {
            o[self.perm[i] as usize] = self.sign[i] as f32 * a[i];
        }
        Vec3::from_array(o)
    }
}

/// A persisted magnetometer calibration.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MagCal {
    /// Index into [`axis_rot`]: magnetometer frame -> IMU (raw body) frame.
    pub rot: u8,
    /// Hard-iron offset, magnetometer frame, µT.
    pub offset: Vec3,
    /// |field| after the offset, µT (a sanity gate: disturbances change it).
    pub field_ut: f32,
}

const MAG_MAGIC: u32 = 0x4D41_4731; // "MAG1"
pub const MAG_RECORD_LEN: usize = 4 + 1 + 3 * 4 + 4 + 4;

impl MagCal {
    pub fn encode(&self) -> [u8; MAG_RECORD_LEN] {
        let mut b = [0u8; MAG_RECORD_LEN];
        b[0..4].copy_from_slice(&MAG_MAGIC.to_le_bytes());
        b[4] = self.rot;
        let o = self.offset.to_array();
        for i in 0..3 {
            b[5 + 4 * i..9 + 4 * i].copy_from_slice(&o[i].to_le_bytes());
        }
        b[17..21].copy_from_slice(&self.field_ut.to_le_bytes());
        let c = crc32(&b[..21]);
        b[21..25].copy_from_slice(&c.to_le_bytes());
        b
    }

    pub fn decode(b: &[u8]) -> Option<MagCal> {
        if b.len() != MAG_RECORD_LEN || u32::from_le_bytes([b[0], b[1], b[2], b[3]]) != MAG_MAGIC {
            return None;
        }
        if crc32(&b[..21]) != u32::from_le_bytes([b[21], b[22], b[23], b[24]]) {
            return None;
        }
        let f = |i: usize| f32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
        let cal = MagCal { rot: b[4], offset: Vec3::new(f(5), f(9), f(13)), field_ut: f(17) };
        let ok = (cal.rot as usize) < N_ROT
            && cal.offset.to_array().iter().all(|v| v.is_finite() && v.abs() < 5000.0)
            && cal.field_ut.is_finite()
            && (5.0..200.0).contains(&cal.field_ut);
        ok.then_some(cal)
    }

    /// Magnetometer reading (µT, magnetometer frame) -> IMU raw body frame,
    /// offset removed.
    pub fn apply(&self, m: Vec3) -> Vec3 {
        axis_rot(self.rot as usize).apply(m.sub(self.offset))
    }
}

/// The learner's verdict.
#[derive(Clone, Copy, Debug)]
pub struct Solution {
    pub cal: MagCal,
    /// Residual of the best and the runner-up candidate, µT² per sample.
    pub cost_best: f32,
    pub cost_second: f32,
}

/// Accumulates (Δm, θ) pairs for all 24 candidate alignments at once.
#[derive(Clone, Copy, Debug)]
pub struct MagLearner {
    /// Σ(|θ|²I − θθᵀ): xx, yy, zz, xy, xz, yz.
    a: [f32; 6],
    b: [[f32; 3]; N_ROT],
    c: [f32; N_ROT],
    /// Σm̄ and Σ|m̄|² (for the field estimate) and the sample count.
    m1: Vec3,
    m2: f32,
    n: u32,
    prev: Option<Vec3>,
    /// Rotation since `prev` (pairs span at least MIN_PAIR_RAD).
    theta: Vec3,
}

/// A pair needs at least this much rotation (rad, ~6°): the signal grows
/// with θ² while the sensor noise doesn't, so short pairs are mostly noise.
const MIN_PAIR_RAD: f32 = 0.1;
/// ...and at most this much (~23°): the midpoint approximation's error grows
/// with θ², and rotations compose only approximately by addition.
const MAX_PAIR_RAD: f32 = 0.4;

impl Default for MagLearner {
    fn default() -> Self {
        Self::new()
    }
}

/// Smallest eigenvalue of a symmetric positive semi-definite 3x3
/// [xx, yy, zz, xy, xz, yz]: bisection on "A − λI is positive definite"
/// (Sylvester's leading minors), which holds exactly for λ < λ_min.
pub fn sym3_min_eig(a: &[f32; 6]) -> f32 {
    let [xx, yy, zz, xy, xz, yz] = *a;
    let pd = |l: f32| {
        let (x, y, z) = (xx - l, yy - l, zz - l);
        x > 0.0 && x * y - xy * xy > 0.0 && x * (y * z - yz * yz) - xy * (xy * z - yz * xz) + xz * (xy * yz - y * xz) > 0.0
    };
    if !pd(0.0) {
        return 0.0;
    }
    let (mut lo, mut hi) = (0.0f32, xx.min(yy).min(zz));
    for _ in 0..32 {
        let mid = 0.5 * (lo + hi);
        if pd(mid) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    lo
}

fn solve3(a: &[f32; 6], b: [f32; 3]) -> Option<[f32; 3]> {
    let [xx, yy, zz, xy, xz, yz] = *a;
    let c00 = yy * zz - yz * yz;
    let c01 = xz * yz - xy * zz;
    let c02 = xy * yz - xz * yy;
    let det = xx * c00 + xy * c01 + xz * c02;
    if !(det.abs() > 1e-20) {
        return None;
    }
    let c11 = xx * zz - xz * xz;
    let c12 = xy * xz - xx * yz;
    let c22 = xx * yy - xy * xy;
    let k = 1.0 / det;
    Some([
        k * (c00 * b[0] + c01 * b[1] + c02 * b[2]),
        k * (c01 * b[0] + c11 * b[1] + c12 * b[2]),
        k * (c02 * b[0] + c12 * b[1] + c22 * b[2]),
    ])
}

/// What [`MagLearner::solve`] needs before it trusts a winner.
#[derive(Clone, Copy, Debug)]
pub struct SolveGate {
    /// Smallest eigenvalue of Σ(|θ|²I − θθᵀ), rad²: rotation about at least
    /// two axes. 0.15 ≈ two turns of ~90° each, sampled at 20 Hz.
    pub min_excitation: f32,
    /// Runner-up residual / best residual.
    pub min_margin: f32,
}

impl Default for SolveGate {
    fn default() -> Self {
        SolveGate { min_excitation: 0.15, min_margin: 4.0 }
    }
}

impl MagLearner {
    pub const fn new() -> MagLearner {
        MagLearner { a: [0.0; 6], b: [[0.0; 3]; N_ROT], c: [0.0; N_ROT], m1: Vec3::ZERO, m2: 0.0, n: 0, prev: None, theta: Vec3::ZERO }
    }

    pub fn reset(&mut self) {
        *self = MagLearner::new();
    }

    pub fn samples(&self) -> u32 {
        self.n
    }

    /// Smallest eigenvalue of the normal matrix (rad²): how well the
    /// rotations so far cover two or more axes.
    pub fn excitation(&self) -> f32 {
        sym3_min_eig(&self.a)
    }

    /// One magnetometer sample `m` (µT, magnetometer frame) and the IMU-frame
    /// rotation `theta` (rad, gyro integrated, bias removed) since the
    /// previous sample. Samples are paired across ~6-23° of rotation; a
    /// still board adds nothing.
    pub fn add(&mut self, m: Vec3, theta: Vec3) {
        let Some(p) = self.prev else {
            self.prev = Some(m);
            self.theta = Vec3::ZERO;
            return;
        };
        let theta = self.theta.add(theta);
        let t2 = theta.norm2();
        if t2 < MIN_PAIR_RAD * MIN_PAIR_RAD {
            self.theta = theta;
            return;
        }
        self.prev = Some(m);
        self.theta = Vec3::ZERO;
        if t2 > MAX_PAIR_RAD * MAX_PAIR_RAD {
            // Turned too far between samples (thrown, or a gap): restart the pair.
            return;
        }
        let dm = m.sub(p);
        let mid = m.add(p).scale(0.5);
        for i in 0..N_ROT {
            let r = axis_rot(i);
            let y = r.apply(dm).add(theta.cross(r.apply(mid)));
            let yt = y.cross(theta);
            self.b[i][0] += yt.x;
            self.b[i][1] += yt.y;
            self.b[i][2] += yt.z;
            self.c[i] += y.norm2();
        }
        self.a[0] += t2 - theta.x * theta.x;
        self.a[1] += t2 - theta.y * theta.y;
        self.a[2] += t2 - theta.z * theta.z;
        self.a[3] -= theta.x * theta.y;
        self.a[4] -= theta.x * theta.z;
        self.a[5] -= theta.y * theta.z;
        self.m1 = self.m1.add(mid);
        self.m2 += mid.norm2();
        self.n += 1;
    }

    /// The best alignment and offset, if the board has turned enough and one
    /// candidate clearly wins.
    pub fn solve(&self, gate: SolveGate) -> Option<Solution> {
        if self.n < 20 || self.excitation() < gate.min_excitation {
            return None;
        }
        let n = self.n as f32;
        let mut best: Option<(usize, [f32; 3], f32)> = None;
        let mut second = f32::INFINITY;
        for i in 0..N_ROT {
            let o = solve3(&self.a, self.b[i])?;
            let cost = (self.c[i] - (o[0] * self.b[i][0] + o[1] * self.b[i][1] + o[2] * self.b[i][2])).max(0.0) / n;
            match best {
                Some((_, _, c)) if cost >= c => second = second.min(cost),
                _ => {
                    if let Some((_, _, c)) = best {
                        second = second.min(c);
                    }
                    best = Some((i, o, cost));
                }
            }
        }
        let (i, o, cost) = best?;
        // A floor so a noiseless (simulated) fit can still pass the margin.
        if second < gate.min_margin * cost.max(1e-6) {
            return None;
        }
        let r = axis_rot(i);
        let offset = r.apply_inv(Vec3::from_array(o));
        // Mean |m − o|² = mean|m|² − 2·mean(m)·o + |o|².
        let field2 = (self.m2 / n - 2.0 * self.m1.scale(1.0 / n).dot(offset) + offset.norm2()).max(0.0);
        Some(Solution {
            cal: MagCal { rot: i as u8, offset, field_ut: sqrt(field2) },
            cost_best: cost,
            cost_second: second,
        })
    }
}
