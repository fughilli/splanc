//! Work shared by the HP core and the LP core in the LP-core study
//! (docs/design/lp-core.md): the SAME Rust, compiled once for each core's image,
//! so any output difference between the cores would be a real non-determinism.
//!
//! - `fusion`: the sensor core's full per-sample path (`Hub::ingest`: scaling,
//!   calibration, rest learning, Mahony, gestures + a snapshot), fed a
//!   deterministic synthetic MPU-6050 register stream.
//! - `plasma`: the fx_perf_bench native f32 twin of effects/plasma.fx (the
//!   VM's own LUT sinf / sqrtf, compiler-builtins soft-float), over a slice of
//!   LEDs: the per-LED shading an FX split across the cores would divide.
#![no_std]

use ledmapper_fx_vm::{clamp01, sinf, sqrtf};
use ledmapper_sensor::mpu6050::{Config, Raw};
use ledmapper_sensor::Hub;

/// A deterministic synthetic IMU sample: gravity on +Z (±8 g: 4096 LSB/g), a
/// slow triangle tilt + spin, and xorshift noise of a few LSB.
pub fn gen(i: u32) -> Raw {
    let mut s = i.wrapping_mul(2_654_435_761).wrapping_add(0x9E37_79B9) | 1;
    let mut n = || {
        s ^= s << 13;
        s ^= s >> 17;
        s ^= s << 5;
        ((s >> 26) as i16) - 32
    };
    let ph = (i % 400) as i16;
    let tri = if ph < 200 { ph } else { 400 - ph } - 100;
    Raw {
        accel: [tri * 12 + n(), n(), 4096 + n()],
        gyro: [n(), tri * 2 + n(), 40 + n()],
        temp: None,
    }
}

/// `n` samples through a fresh hub at 100 Hz. Returns an FNV hash over every
/// sample's quaternion + linear-accel bits (any 1-ulp difference changes it).
pub fn fusion(n: u32) -> u32 {
    let mut hub = Hub::new(Config::default());
    let mut h = 0x811c_9dc5u32;
    for i in 0..n {
        hub.ingest(&gen(i), 0.01);
        let s = hub.snapshot();
        for v in s.quat.iter().chain(s.linear_accel.iter()) {
            h = (h ^ v.to_bits()).wrapping_mul(16_777_619);
        }
    }
    h
}

/// LED `i`'s position on a 1 m helix-ish test fixture (computed, so neither
/// core needs a table).
#[inline(always)]
pub fn led_pos(i: u32) -> [f32; 3] {
    let a = i as f32 * 0.05;
    [0.5 + 0.4 * sinf(a), 0.5 + 0.4 * sinf(a + 1.5708), i as f32 * (1.0 / 2048.0)]
}

#[inline(always)]
fn rgb(r: f32, g: f32, b: f32) -> [u8; 3] {
    [(clamp01(r) * 255.0) as u8, (clamp01(g) * 255.0) as u8, (clamp01(b) * 255.0) as u8]
}

/// plasma.fx's shade() for LEDs [from, to) at `time`, into out[3*i..].
///
/// # Safety
/// `out` must be valid for writes of 3*to bytes.
pub unsafe fn plasma(out: *mut u8, from: u32, to: u32, time: f32) {
    let (speed, scale) = (1.0f32, 12.0f32);
    let t = time * speed;
    for i in from..to {
        let l = led_pos(i);
        let p = [l[0] * scale, l[1] * scale, l[2] * scale];
        let len = sqrtf(0.0 + p[0] * p[0] + p[1] * p[1]);
        let mut v = sinf(p[0] + t) + sinf(p[1] * 0.8 - t * 1.3) + sinf((p[0] + p[2]) * 0.7 + t * 0.7)
            + sinf(len * 1.1 - t);
        v *= 0.25;
        let c = rgb(
            0.5 + 0.5 * sinf(v * 3.1416),
            0.5 + 0.5 * sinf(v * 3.1416 + 2.094),
            0.5 + 0.5 * sinf(v * 3.1416 + 4.188),
        );
        let o = out.add(3 * i as usize);
        core::ptr::write_volatile(o, c[0]);
        core::ptr::write_volatile(o.add(1), c[1]);
        core::ptr::write_volatile(o.add(2), c[2]);
    }
}

/// A pure-integer loop (no memory traffic, no soft-float): the cores' raw
/// clock ratio. Returns a value so it isn't optimised away.
pub fn spin(n: u32) -> u32 {
    let mut a = 1u32;
    for i in 0..n {
        a = a.wrapping_mul(1_103_515_245).wrapping_add(i);
    }
    a
}

/// The HP<->LP mailbox, at a fixed address at the top of the LP image region
/// (lp.ld `shared`; the HP side mirrors the address in bench_main.cpp).
#[repr(C)]
pub struct Mailbox {
    pub magic: u32,
    /// HP writes a new seq to start a command; LP echoes it into `done`.
    pub seq: u32,
    pub done: u32,
    pub cmd: u32,
    pub arg0: u32,
    pub arg1: u32,
    pub arg2: u32,
    pub ptr: u32,
    pub result: u32,
    pub cycles: u32,
    pub heartbeat: u32,
}

pub const MAGIC: u32 = 0x4C50_4231; // "LPB1"
pub const CMD_SPIN: u32 = 1;
pub const CMD_FUSION: u32 = 2;
pub const CMD_PLASMA: u32 = 3;
