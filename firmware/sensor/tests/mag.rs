//! Host tests for the magnetometer path: the 24 axis rotations, the
//! gyro-aided calibration on synthetic motion, the heading correction in the
//! hub, disturbance rejection, the calibration record, and the barometer.

use ledmapper_sensor::fusion::heading_error;
use ledmapper_sensor::hub::baro_height_m;
use ledmapper_sensor::mag::{axis_rot, sym3_min_eig, MagCal, MagLearner, SolveGate, MAG_RECORD_LEN, N_ROT};
use ledmapper_sensor::math::{Quat, Vec3, GRAVITY};
use ledmapper_sensor::mpu6050::{Config, Raw};
use ledmapper_sensor::Hub;

const DEG: f32 = core::f32::consts::PI / 180.0;
const LSB_G: f32 = 4096.0;
const LSB_DPS: f32 = 32.8;
/// A mid-latitude field (µT, world z up): 20 north, 40 down.
const EARTH: Vec3 = Vec3::new(20.0, 0.0, -40.0);

/// Deterministic noise in [-1, 1).
struct Lcg(u32);
impl Lcg {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (self.0 >> 8) as f32 / (1u32 << 23) as f32 - 1.0
    }
}

fn det3(r: &ledmapper_sensor::mag::AxisRot) -> f32 {
    let c = |v: Vec3| r.apply(v);
    let (x, y, z) = (c(Vec3::new(1.0, 0.0, 0.0)), c(Vec3::new(0.0, 1.0, 0.0)), c(Vec3::new(0.0, 0.0, 1.0)));
    x.dot(y.cross(z))
}

#[test]
fn axis_rotations_are_the_24_proper_ones() {
    let mut seen = Vec::new();
    for i in 0..N_ROT {
        let r = axis_rot(i);
        assert_eq!(det3(&r), 1.0, "rotation {i} is a reflection");
        let v = Vec3::new(1.0, 2.0, 3.0);
        let back = r.apply_inv(r.apply(v));
        assert_eq!(back.to_array(), v.to_array(), "rotation {i} inverse");
        let img = r.apply(v).to_array();
        assert!(!seen.contains(&img), "rotation {i} repeats");
        seen.push(img);
    }
    assert_eq!(axis_rot(0).apply(Vec3::new(1.0, 2.0, 3.0)).to_array(), [1.0, 2.0, 3.0]);
}

#[test]
fn min_eigenvalue() {
    // diag(1, 4, 9) rotated is still {1, 4, 9}; check a diagonal and a coupled one.
    assert!((sym3_min_eig(&[4.0, 1.0, 9.0, 0.0, 0.0, 0.0]) - 1.0).abs() < 1e-4);
    // [[2,1,0],[1,2,0],[0,0,5]]: eigenvalues 1, 3, 5.
    assert!((sym3_min_eig(&[2.0, 2.0, 5.0, 1.0, 0.0, 0.0]) - 1.0).abs() < 1e-4);
    // Rank 2 (rotation about z only): 0.
    assert_eq!(sym3_min_eig(&[1.0, 1.0, 0.0, 0.0, 0.0, 0.0]), 0.0);
}

/// Simulate `steps` magnetometer samples at 20 Hz while the board turns with
/// angular rate `w(i)` (body frame), mag in its own frame = R⁻¹(body field) + offset.
fn simulate(
    rot: usize,
    offset: Vec3,
    noise_ut: f32,
    steps: usize,
    w: impl Fn(usize) -> Vec3,
    mut each: impl FnMut(Vec3, Vec3),
) {
    let r = axis_rot(rot);
    let dt = 0.05;
    let mut q = Quat::IDENTITY;
    let mut rng = Lcg(7);
    for i in 0..steps {
        let wi = w(i);
        let theta = wi.scale(dt);
        let ang = theta.norm();
        if ang > 0.0 {
            q = q.mul(Quat::from_axis_angle(theta, ang)).normalized();
        }
        let body = q.rotate_inv(EARTH);
        let m = r
            .apply_inv(body)
            .add(offset)
            .add(Vec3::new(rng.next(), rng.next(), rng.next()).scale(noise_ut));
        each(m, theta);
    }
}

/// Tumble about x, then y, then z (one turn-ish each), like turning a board in hand.
fn tumble(i: usize) -> Vec3 {
    match (i / 60) % 3 {
        0 => Vec3::new(1.2, 0.2, 0.0),
        1 => Vec3::new(0.1, -1.0, 0.3),
        _ => Vec3::new(0.0, 0.3, 1.1),
    }
}

#[test]
fn learner_finds_alignment_and_offset() {
    for &(rot, noise) in &[(13usize, 0.3f32), (5, 0.6), (22, 0.3), (0, 0.3), (9, 1.0)] {
        let offset = Vec3::new(30.0, -12.0, 55.0);
        let mut l = MagLearner::new();
        simulate(rot, offset, noise, 360, tumble, |m, th| l.add(m, th));
        let sol = l.solve(SolveGate::default()).unwrap_or_else(|| panic!("rot {rot}: no solution"));
        assert_eq!(sol.cal.rot as usize, rot, "rot {rot}: picked {} ({:?})", sol.cal.rot, sol);
        let e = sol.cal.offset.sub(offset).norm();
        assert!(e < 2.0, "rot {rot}: offset off by {e} µT: {:?}", sol.cal.offset);
        assert!((sol.cal.field_ut - EARTH.norm()).abs() < 3.0, "field {}", sol.cal.field_ut);
        eprintln!("rot {rot} noise {noise}: best {:.4} second {:.4} ratio {:.1}", sol.cost_best, sol.cost_second, sol.cost_second / sol.cost_best);
        let need = if noise <= 0.6 { 10.0 } else { SolveGate::default().min_margin };
        assert!(sol.cost_second > need * sol.cost_best);
    }
}

#[test]
fn learner_waits_for_two_axes() {
    let mut l = MagLearner::new();
    simulate(9, Vec3::new(10.0, 0.0, 0.0), 0.3, 400, |_| Vec3::new(0.0, 0.0, 1.0), |m, th| l.add(m, th));
    assert!(l.excitation() < 0.01, "z-only rotation can't observe the z offset");
    assert!(l.solve(SolveGate::default()).is_none());
}

#[test]
fn learner_ignores_a_still_board() {
    let mut l = MagLearner::new();
    simulate(3, Vec3::ZERO, 0.3, 200, |_| Vec3::ZERO, |m, th| l.add(m, th));
    assert_eq!(l.samples(), 0);
    assert!(l.solve(SolveGate::default()).is_none());
}

#[test]
fn record_roundtrip_and_corruption() {
    let cal = MagCal { rot: 17, offset: Vec3::new(1.5, -2.25, 40.0), field_ut: 47.0 };
    let b = cal.encode();
    assert_eq!(b.len(), MAG_RECORD_LEN);
    assert_eq!(MagCal::decode(&b), Some(cal));
    let mut bad = b;
    bad[7] ^= 1;
    assert_eq!(MagCal::decode(&bad), None);
    assert_eq!(MagCal::decode(&b[..10]), None);
}

fn raw_rest(q: Quat) -> Raw {
    let a = q.rotate_inv(Vec3::UP.scale(GRAVITY));
    let k = LSB_G / GRAVITY;
    Raw { accel: [(a.x * k) as i16, (a.y * k) as i16, (a.z * k) as i16], gyro: [0; 3], temp: None }
}

fn raw_turning(q: Quat, w: Vec3) -> Raw {
    let mut r = raw_rest(q);
    let k = LSB_DPS / DEG;
    r.gyro = [(w.x * k).round() as i16, (w.y * k).round() as i16, (w.z * k).round() as i16];
    r
}

fn yaw(q: [f32; 4]) -> f32 {
    Quat::from_array(q).to_euler()[2]
}

#[test]
fn hub_heading_locks_to_north_and_rejects_disturbances() {
    let mut hub = Hub::new(Config::default());
    hub.start_external(0x68, 0x67, 0);
    // The board lies flat, physically turned 30° from north; an identity
    // magnetometer calibration.
    let truth = Quat::from_axis_angle(Vec3::UP, 30.0 * DEG);
    hub.load_mag_cal(Some(MagCal { rot: 0, offset: Vec3::ZERO, field_ut: EARTH.norm() }));
    let mut t = 0u64;
    for i in 0..400 {
        t += 5_000;
        hub.ingest_external(&raw_rest(truth), t);
        if i % 10 == 9 {
            hub.ingest_mag(truth.rotate_inv(EARTH).to_array(), t);
        }
    }
    let s = hub.snapshot();
    assert_eq!(s.mag_state, 2);
    // World +x is north, so the fused yaw equals the true 30°.
    let y = yaw(s.quat);
    assert!((y - 30.0 * DEG).abs() < 1.0 * DEG, "yaw {} deg", y / DEG);
    assert!(heading_error(Quat::from_array(s.quat), Vec3::from_array(s.mag_ut)).unwrap().abs() < 1.0 * DEG);

    // A magnet next to the board: double the field, pointing elsewhere. Rejected.
    let rejected0 = s.mag_rejected;
    for i in 0..200 {
        t += 5_000;
        hub.ingest_external(&raw_rest(truth), t);
        if i % 10 == 9 {
            hub.ingest_mag([0.0, 90.0, 0.0], t);
        }
    }
    let s = hub.snapshot();
    assert_eq!(s.mag_state, 3);
    assert_eq!(s.mag_rejected, rejected0 + 20);
    assert!((yaw(s.quat) - 30.0 * DEG).abs() < 1.0 * DEG);
}

#[test]
fn hub_learns_the_calibration_from_motion() {
    // The IMU and magnetometer are on one rigid board; the hub sees gyro at
    // 200 Hz and mag at 20 Hz while the board tumbles, and persists the result.
    let rot = 14usize;
    let offset = Vec3::new(-25.0, 8.0, 31.0);
    let r = axis_rot(rot);
    let mut hub = Hub::new(Config::default());
    hub.start_external(0x68, 0x67, 0);
    let mut q = Quat::IDENTITY;
    let mut t = 0u64;
    let dt = 0.005;
    for i in 0..(240 * 10) {
        let w = tumble(i / 10);
        let ang = w.norm() * dt;
        q = q.mul(Quat::from_axis_angle(w, ang)).normalized();
        t += 5_000;
        hub.ingest_external(&raw_turning(q, w), t);
        if i % 10 == 9 {
            let m = r.apply_inv(q.rotate_inv(EARTH)).add(offset);
            hub.ingest_mag(m.to_array(), t);
        }
    }
    let cal = hub.mag_cal().expect("calibrated from motion");
    assert_eq!(cal.rot as usize, rot);
    // The gyro is quantized to 1/32.8 °/s here: a few µT is expected.
    assert!(cal.offset.sub(offset).norm() < 4.0, "{:?}", cal.offset);
    assert!(hub.take_mag_dirty());
    assert!(!hub.take_mag_dirty());
}

#[test]
fn baro_height() {
    let p0 = 101_325.0;
    // ~12 Pa per metre near sea level at 20 °C.
    let h = baro_height_m(p0, p0 - 12.0, 20.0);
    assert!((h - 1.0).abs() < 0.03, "{h}");
    assert_eq!(baro_height_m(p0, p0, 20.0), 0.0);
    assert!(baro_height_m(p0, p0 + 120.0, 20.0) < -9.0);
    let mut hub = Hub::new(Config::default());
    hub.ingest_baro(p0, 25.0);
    for _ in 0..200 {
        hub.ingest_baro(p0 - 24.0, 25.0);
    }
    let s = hub.snapshot();
    assert_eq!(s.baro_ok, 1);
    assert!((s.baro_alt_m - 2.0).abs() < 0.1, "{}", s.baro_alt_m);
}
