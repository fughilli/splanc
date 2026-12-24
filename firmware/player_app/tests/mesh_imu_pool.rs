//! Another member's IMU as effect uniforms (uniform_pool.rs MESH_ENTRIES) through the C ABI
//! the mesh tick drives: an effect declaring `mesh_imu_*` keeps its UI values until a sample
//! arrives (`lm_imu_share_rx`), then sees it, with `mesh_imu_age` growing on this fixture's
//! clock; the mesh going off forgets it (the age says "none"). The sending side (`lm_imu_share_sample`) is this
//! fixture's running IMU in the map frame, as the local `imu_*` uniforms see it.
//!
//! Own binary: the player, the clock and the sensor core are process-global.

#[path = "../../sensor/tests/fake_mpu.rs"]
mod fake_mpu;

use core::ffi::c_void;
use fake_mpu::{FakeBus, FakeMpu};
use ledmapper_player_ffi::clock_ffi::lm_clock_test_set_mono_us;
use ledmapper_player_ffi::{
    lm_fx_load, lm_fx_set_active, lm_fx_shade, lm_fx_update, lm_imu_share_rx, lm_imu_share_sample, lm_player_init,
    lm_sensor_begin, lm_sensor_poll, LmI2cOps,
};
use ledmapper_sensor::{BusError, I2cBus};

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
uniform vec3 mesh_imu_gyro = 50.0, 500.0, 0.5;
uniform float mesh_imu_tap : 0.0 .. 1000.0 = 100.0;
uniform float mesh_imu_shake : 0.0 .. 1.0 = 0.25;
uniform vec4 mesh_imu_quat = 0.5, 0.0, 0.0, 0.0;
uniform vec3 mesh_imu_gravity = 0.0, 0.0, 0.0;
uniform float mesh_imu_age : 0.0 .. 1000000.0 = 0.0;
vec3 shade(Led led) {
  float w = led.pos.x;
  float v = min(mesh_imu_age, 1.0);
  if (w < 6.5) { v = 0.5 - 0.5 * mesh_imu_gravity.y; }
  if (w < 5.5) { v = mesh_imu_quat.x; }
  if (w < 4.5) { v = mesh_imu_shake; }
  if (w < 3.5) { v = mesh_imu_tap / 200.0; }
  if (w < 2.5) { v = mesh_imu_gyro.z; }
  if (w < 1.5) { v = mesh_imu_gyro.y / 1000.0; }
  if (w < 0.5) { v = mesh_imu_gyro.x / 100.0; }
  return vec3(v, v, v);
}
"#;
const N: usize = 8;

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

/// A sample's floats (splanc_mesh::sensor::VALS order).
fn sample(seq: f32) -> [f32; 16] {
    let mut v = [0.0f32; 16];
    v[0] = 0.75; // quat.w
    v[5] = -1.0; // gravity.y: down
    v[10] = seq;
    v[11] = 400.0;
    v[12] = 0.875;
    v[13] = 0.625;
    v[14] = 150.0;
    v
}

#[test]
fn mesh_imu_uniforms_follow_the_newest_member_sample() {
    lm_player_init(16);
    let fxb = ledmapper_fx_compiler::compile(EFFECT).expect("compiles").fxb;
    assert!(unsafe { lm_fx_load(fxb.as_ptr(), fxb.len()) });
    unsafe { lm_fx_set_active(true) };

    // No sample: the UI values, and an age that says "none" (min(age, 1) = 1).
    let ui = [0.5, 0.5, 0.5, 0.5, 0.25, 0.5, 0.5, 1.0];
    let v = read(10_000_000);
    assert!(near(&v, &ui), "UI values kept: {v:?}");

    // A member's sample, read on its fixture 250 ms ago (this fixture's clock).
    let s = sample(25.0);
    unsafe { lm_imu_share_rx(0x3170, s.as_ptr(), 16, 9_750_000) };
    let v = read(10_000_000);
    let want = [0.25, 0.4, 0.875, 0.75, 0.625, 0.75, 1.0, 0.25];
    assert!(near(&v, &want), "the sample: {v:?}");
    // Half a second later, nothing new: the same values, older.
    let v = read(10_500_000);
    assert!(near(&v[..7], &want[..7]) && near(&v[7..], &[0.75]), "aging: {v:?}");
    // A newer one wins.
    let s = sample(75.0);
    unsafe { lm_imu_share_rx(0x3170, s.as_ptr(), 16, 10_500_000) };
    let v = read(10_500_000);
    assert!(near(&v[..1], &[0.75]) && near(&v[7..], &[0.0]), "newest: {v:?}");
    // A NaN never reaches a uniform (the sample is ignored).
    let mut bad = sample(10.0);
    bad[3] = f32::NAN;
    unsafe { lm_imu_share_rx(0x3170, bad.as_ptr(), 16, 10_600_000) };
    assert!(near(&read(10_600_000)[..1], &[0.75]));
    // The mesh went off: the age says "none" again; the values hold the last sample (as the
    // local imu_* do when a sensor stops: the pool stops writing, the uniform keeps it).
    unsafe { lm_imu_share_rx(0, core::ptr::null(), 0, 0) };
    let v = read(11_000_000);
    assert!(near(&v[..1], &[0.75]) && near(&v[7..], &[1.0]), "forgotten: {v:?}");

    // The sending side: nothing without a running IMU...
    let mut out = [0f32; 16];
    assert_eq!(unsafe { lm_imu_share_sample(out.as_mut_ptr(), 16) }, 0);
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
    assert_eq!(unsafe { lm_imu_share_sample(out.as_mut_ptr(), 8) }, 0, "too small");
    assert_eq!(unsafe { lm_imu_share_sample(out.as_mut_ptr(), 16) }, 16);
    assert!((out[4] + 1.0).abs() < 1e-3 && out[5].abs() < 1e-3 && out[6].abs() < 1e-3, "gravity {out:?}");
    let q = &out[0..4];
    assert!((q.iter().map(|x| x * x).sum::<f32>() - 1.0).abs() < 1e-3, "unit quat {q:?}");
    assert!(out[10..13].iter().all(|g| g.abs() < 0.05), "at rest {out:?}");
    assert!(out[13] < 0.01 && out[14] == 0.0 && out[15] == 0.0, "at rest: no shake, tap or shake episode {out:?}");
}
