//! Topics as effect uniforms (uniform_pool.rs, docs/design/mesh-messaging.md §2.3-2.5)
//! through the C ABI the mesh tick drives: a uniform declared `: topic "imu/gyro"` keeps its
//! UI value until a value arrives (`lm_topic_post`, drained at the frame boundary), then
//! follows it, with `: topic "..." age` growing on this fixture's clock; the mesh going off
//! forgets them (the age says "none"). A local driver's topic export wins over the mesh's
//! copy and is offered to the mesh (`lm_topic_local`); this fixture's own running IMU
//! answers `imu/*` itself. The IMU publisher's sample (`lm_topic_imu_sample`) is the running
//! IMU in the map frame, as the local `imu_*` uniforms see it.
//!
//! Own binary: the player, the clock and the sensor core are process-global.

#[path = "../../sensor/tests/fake_mpu.rs"]
mod fake_mpu;

use core::ffi::c_void;
use fake_mpu::{FakeBus, FakeMpu};
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{
    lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_player_init, lm_sensor_begin, lm_sensor_poll,
    lm_topic_forget_mesh, lm_topic_imu_sample, lm_topic_local, lm_topic_post, lm_topic_reads, LmI2cOps,
};
use ledmapper_sensor::{BusError, I2cBus};

extern "C" {
    fn lm_pool_publish(name: *const u8, name_len: usize, vals: *const f32, n: usize) -> bool;
}

unsafe extern "C" fn wr(ctx: *mut c_void, addr: u8, w: *const u8, wn: usize, r: *mut u8, rn: usize) -> i32 {
    let bus = &mut *(ctx as *mut FakeBus);
    match bus.write_read(addr, core::slice::from_raw_parts(w, wn), core::slice::from_raw_parts_mut(r, rn)) {
        Ok(()) => 0,
        Err(BusError::Nack) => 1,
        Err(_) => 2,
    }
}

unsafe extern "C" fn w(ctx: *mut c_void, addr: u8, b: *const u8, n: usize) -> i32 {
    let bus = &mut *(ctx as *mut FakeBus);
    match bus.write(addr, core::slice::from_raw_parts(b, n)) {
        Ok(()) => 0,
        Err(BusError::Nack) => 1,
        Err(_) => 2,
    }
}

/// One value per LED (led.pos.x = which), each scaled into 0..1.
const EFFECT: &str = r#"
uniform vec3 g3 : topic "imu/gyro" = 50.0, 500.0, 0.5;
uniform float taps : 0.0 .. 1000.0 topic "imu/tap" = 100.0;
uniform float shake : 0.0 .. 1.0 topic "imu/shake" = 0.25;
uniform vec4 q : topic "imu/quat" = 0.5, 0.0, 0.0, 0.0;
uniform vec3 grav : topic "imu/gravity" = 0.0, 0.0, 0.0;
uniform float age : 0.0 .. 1000000.0 topic "imu/gyro" age = 0.0;
uniform float spin : 0.0 .. 1.0 topic "rock/spin" = 0.125;
vec3 shade(Led led) {
  float w = led.pos.x;
  float v = spin;
  if (w < 7.5) { v = min(age, 1.0); }
  if (w < 6.5) { v = 0.5 - 0.5 * grav.y; }
  if (w < 5.5) { v = q.x; }
  if (w < 4.5) { v = shake; }
  if (w < 3.5) { v = taps / 200.0; }
  if (w < 2.5) { v = g3.z; }
  if (w < 1.5) { v = g3.y / 1000.0; }
  if (w < 0.5) { v = g3.x / 100.0; }
  return vec3(v, v, v);
}
"#;
const N: usize = 9;

fn read(now_us: i64) -> [f32; N] {
    unsafe { lm_clock_test_set_mono_us(now_us) };
    assert!(unsafe { lm_fx_update(0.0, 0.033, 0, N as u32) });
    let mut o = [0f32; N];
    for (i, v) in o.iter_mut().enumerate() {
        let mut rgb = [0u8; 3];
        assert!(unsafe { lm_fx_shade(i as u32, i as f32, 0.0, 0.0, rgb.as_mut_ptr()) });
        *v = rgb[0] as f32 / 255.0;
    }
    o
}

fn near(a: &[f32], b: &[f32]) -> bool {
    a.iter().zip(b).all(|(x, y)| (x - y).abs() <= 1.5 / 255.0)
}

fn post(name: &str, vals: &[f32], origin: u16, at_us: i64) {
    assert!(unsafe { lm_topic_post(name.as_ptr(), name.len(), vals.as_ptr(), vals.len(), origin, at_us) });
}

/// The IMU publisher's topics from a member (splanc_mesh::topic::imu order).
fn imu_from(origin: u16, seq: f32, at_us: i64) {
    post("imu/quat", &[0.75, 0.0, 0.0, 0.0], origin, at_us);
    post("imu/gravity", &[0.0, -1.0, 0.0], origin, at_us);
    post("imu/gyro", &[seq, 400.0, 0.875], origin, at_us);
    post("imu/shake", &[0.625], origin, at_us);
    post("imu/tap", &[150.0], origin, at_us);
    post("imu/lin_accel", &[0.0, 0.0, 0.0], origin, at_us);
    post("imu/shake_count", &[0.0], origin, at_us);
}

fn publish(name: &str, vals: &[f32]) -> bool {
    unsafe { lm_pool_publish(name.as_ptr(), name.len(), vals.as_ptr(), vals.len()) }
}

fn load(src: &str) {
    let fxb = ledmapper_fx_compiler::compile(src).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };
}

#[test]
fn topic_uniforms_follow_the_mesh_and_local_publishers() {
    lm_player_init(16);
    load(EFFECT);
    // It reads topics from the mesh (no sensor here yet), none of the neighbour topics.
    assert_eq!(lm_topic_reads(), 1);

    // Nothing yet: the UI values, and an age that says "none" (min(age, 1) = 1).
    let ui = [0.5, 0.5, 0.5, 0.5, 0.25, 0.5, 0.5, 1.0, 0.125];
    let v = read(10_000_000);
    assert!(near(&v, &ui), "UI values kept: {v:?}");

    // A member's IMU topics, produced on its fixture 250 ms ago (this fixture's clock).
    imu_from(0x3170, 25.0, 9_750_000);
    let v = read(10_000_000);
    let want = [0.25, 0.4, 0.875, 0.75, 0.625, 0.75, 1.0, 0.25, 0.125];
    assert!(near(&v, &want), "the topics: {v:?}");
    // Half a second later, nothing new: the same values, older.
    let v = read(10_500_000);
    assert!(near(&v[..7], &want[..7]) && near(&v[7..8], &[0.75]), "aging: {v:?}");
    // A newer value wins.
    imu_from(0x3170, 75.0, 10_500_000);
    let v = read(10_500_000);
    assert!(near(&v[..1], &[0.75]) && near(&v[7..8], &[0.0]), "newest: {v:?}");
    // A NaN never reaches a uniform (the post is ignored).
    post("imu/gyro", &[f32::NAN, 0.0, 0.0], 0x3170, 10_600_000);
    assert!(near(&read(10_600_000)[..1], &[0.75]));
    // A topic no effect subscribes to is dropped at the drain (no pool entry for it).
    post("nobody/listens", &[1.0], 0x3170, 10_600_000);
    let _ = read(10_600_000);

    // A local driver's topic export: the uniform follows it, and the mesh is offered it.
    assert!(publish("rock/spin", &[0.5]));
    assert!(near(&read(10_700_000)[8..], &[0.5]), "local publication");
    let (mut name, mut nl, mut vals, mut gen) = ([0u8; 24], 0u8, [0f32; 16], 0u32);
    let width = unsafe { lm_topic_local(0, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) };
    assert_eq!((width, &name[..nl as usize], vals[0], gen), (1, &b"rock/spin"[..], 0.5, 1));
    assert_eq!(unsafe { lm_topic_local(1, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) }, 0);
    // Every poll publishes: the counter the mesh sends on moves with the value only.
    let mut gen_after = |v: f32| {
        assert!(publish("rock/spin", &[v]));
        assert_eq!(unsafe { lm_topic_local(0, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) }, 1);
        gen
    };
    assert_eq!([gen_after(0.5), gen_after(0.75), gen_after(0.75), gen_after(0.5)], [1, 2, 2, 3]);
    // ...and holds the topic against the mesh's copy for a second.
    post("rock/spin", &[1.0], 0x4242, 10_800_000);
    assert!(near(&read(10_800_000)[8..], &[0.5]), "local first");
    post("rock/spin", &[1.0], 0x4242, 11_800_000);
    assert!(near(&read(11_800_000)[8..], &[1.0]), "the mesh's once the local one is a second old");
    // A plain (non-topic) driver export is not offered to the mesh.
    assert!(publish("imu_ok", &[1.0]));
    assert_eq!(unsafe { lm_topic_local(1, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) }, 0);

    // The mesh went off: the age says "none" again; the values hold the last ones (as the
    // local imu_* do when a sensor stops: the pool stops writing, the uniform keeps it).
    lm_topic_forget_mesh();
    let v = read(12_000_000);
    assert!(near(&v[..1], &[0.75]) && near(&v[7..8], &[1.0]), "forgotten: {v:?}");

    // The IMU publisher: nothing without a running IMU...
    let mut out = [0f32; 16];
    assert_eq!(unsafe { lm_topic_imu_sample(out.as_mut_ptr(), 16) }, 0);
    // ...then a fake MPU-6050 lying on its side (sensor +x up): gravity (down) is -x in the
    // sensor frame and in the map frame ((x, y, z) -> (x, z, -y)), at rest.
    let bus = Box::leak(Box::new(FakeBus::with(FakeMpu::new(0x68, 0x68))));
    let ops = Box::leak(Box::new(LmI2cOps {
        ctx: bus as *mut FakeBus as *mut c_void,
        write_read: Some(wr),
        write: Some(w),
        cycles: None,
    }));
    assert_eq!(unsafe { lm_sensor_begin(ops, 6, 7, 21, 0, core::ptr::null(), 0) }, 3);
    let mut t = 100_000u64;
    unsafe { lm_sensor_poll(t) };
    for _ in 0..150 {
        bus.dev().produce([4096, 0, 0], [0; 3], 0);
        t += 10_000;
        unsafe { lm_sensor_poll(t) };
    }
    assert_eq!(unsafe { lm_topic_imu_sample(out.as_mut_ptr(), 8) }, 0, "too small");
    assert_eq!(unsafe { lm_topic_imu_sample(out.as_mut_ptr(), 16) }, 16);
    assert!((out[4] + 1.0).abs() < 1e-3 && out[5].abs() < 1e-3 && out[6].abs() < 1e-3, "gravity {out:?}");
    let q = &out[0..4];
    assert!((q.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-3, "unit quat {q:?}");
    assert!(out[10..13].iter().all(|g| g.abs() < 0.05), "at rest {out:?}");
    assert!(out[13] < 0.01 && out[14] == 0.0 && out[15] == 0.0, "at rest: no shake, tap or shake episode {out:?}");

    // With its own IMU running, `topic "imu/gravity"` reads this fixture's sensor (bound at
    // load) and ignores the mesh's copy: gravity -x here, so 0.5 - 0.5 * grav.y = 0.5.
    load(EFFECT);
    post("imu/gravity", &[0.0, 1.0, 0.0], 0x3170, 12_000_000);
    let v = read(12_000_000);
    assert!(near(&v[6..7], &[0.5]), "own sensor first: {v:?}");
    // What the loaded effect reads from the mesh (the mesh makes topic state and posts the
    // neighbour topics only for a reader): `rock/spin` still; then the neighbour topics; then
    // nothing.
    assert_eq!(lm_topic_reads(), 1);
    load("uniform float p : 0.0 .. 8.0 topic \"mesh/peers\" = 0.0;\nuniform vec4 n : topic \"mesh/nearest\" = 0.0, 0.0, 0.0, 0.0;\nvec3 shade(Led led) { return vec3(p / 8.0, n.w, 0.0); }\n");
    assert_eq!(lm_topic_reads(), 2 | 4);
    load("vec3 shade(Led led) { return vec3(0.5, 0.5, 0.5); }\n");
    assert_eq!(lm_topic_reads(), 0);
}
