//! A synthetic Vive tracker for the P4's bench (dev only): two Lighthouse 1.0 base
//! stations (sync flashes with OOTX, alternating sweeps), a tracker with 24 sensors and a
//! 1 kHz IMU (biased, noisy) moving on a slow circle, as kernel inputs in device-time
//! order. A P4 without a tracker runs the tracker task and its kernel on these
//! (lh_synth_start / lh_synth_step in lh_p4.rs), so the task's speed and its start can be
//! measured on the rigs, none of which has a tracker.
//!
//! The same rig as tests/reacquire.rs (station placement, OOTX frames, sensor dome, pulse
//! timing), in f32 on the kernel's own types so it runs on the P4 (no doubles in its FPU).
//! Time is kept in integer ticks (48 MHz): only offsets within a cycle or the circle's
//! period become floats.
#![no_std]

extern crate alloc;

use alloc::collections::VecDeque;
use alloc::vec;
use alloc::vec::Vec;
use lh_kernel::kernel::Input;
use lh_kernel::lh1::{SyncCode, CYCLE_TICKS, SLOT_TICKS};
use lh_kernel::linalg::Mat;
use lh_kernel::math::{cos, sin, Pose, Quat, Vec3};
use lh_kernel::model::{faces, predict, StationModel, TrackerModel};
use lh_kernel::solve::look_at;
use lh_kernel::timing::Pulse;
use lh_kernel::Real;

/// The device id the inputs carry.
pub const DEV: u32 = 1;
/// Device ticks per second.
pub const TPS: u64 = 48_000_000;
const PI: Real = core::f32::consts::PI as Real;
const G: Real = 9.80665;
/// The circle: centre, radius (m) and period (ticks); the tracker turns with it (yaw).
const CENTRE: [Real; 3] = [0.0, 0.0, 1.0];
const RADIUS: Real = 0.10;
const PERIOD: u64 = 6 * TPS;
const IMU_TICKS: u64 = TPS / 1000;

pub const STATION_A: u32 = 0x1111_2222;
pub const STATION_B: u32 = 0x3333_4444;

struct Station {
    id: u32,
    model: StationModel,
    ootx: Vec<bool>,
}

/// One OOTX packet from station `id` (zero factory calibration), the bits per cycle.
fn ootx_frame(id: u32, mode: u8) -> Vec<bool> {
    let mut payload = [0u8; 33];
    payload[2..6].copy_from_slice(&id.to_le_bytes());
    payload[21] = 127; // gravity along station +y
    payload[31] = mode;
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    bytes.extend_from_slice(&payload);
    bytes.push(0);
    bytes.extend_from_slice(&lh_kernel::ootx::crc32(&payload).to_le_bytes());
    let mut bits = vec![false; 17];
    bits.push(true);
    for w in bytes.chunks(2) {
        let word = ((w[0] as u16) << 8) | w[1] as u16;
        for i in (0..16).rev() {
            bits.push(word >> i & 1 != 0);
        }
        bits.push(true);
    }
    bits
}

/// A Vive-tracker-ish dome: three rings of 8 sensors, normals out and up.
pub fn tracker_model() -> TrackerModel {
    let mut sensors = Vec::new();
    let mut normals = Vec::new();
    for ring in 0..3 {
        let (r, z, tilt) = [(0.045, 0.0, 0.2), (0.035, 0.015, 0.7), (0.02, 0.025, 1.5)][ring];
        for i in 0..8 {
            let a = (i as Real + 0.5 * ring as Real) * PI / 4.0;
            sensors.push(Vec3::new(r * cos(a), r * sin(a), z));
            normals.push(Vec3::new(cos(a), sin(a), tilt).normalized());
        }
    }
    TrackerModel { sensors, normals, body_from_head: Pose::IDENTITY }
}

pub struct Synth {
    stations: [Station; 2],
    model: TrackerModel,
    /// The device clock at tick 0 (it wraps ~6 s in, as a real one does).
    base: u32,
    /// The next cycle to generate, and the next IMU sample (ticks).
    cycle: u64,
    next_imu: u64,
    /// Generated, not yet handed out: (ticks, input), in time order.
    pending: VecDeque<(u64, Input)>,
    rng: u64,
}

impl Default for Synth {
    fn default() -> Self {
        Self::new()
    }
}

impl Synth {
    pub fn new() -> Synth {
        let target = Vec3::new(0.0, 0.0, 1.0);
        let st = |id: u32, pos: Vec3, mode: u8| Station {
            id,
            model: StationModel { cal: Default::default(), world_from_station: look_at(pos, target) },
            ootx: ootx_frame(id, mode),
        };
        Synth {
            stations: [
                st(STATION_A, Vec3::new(2.0, -1.0, 2.2), 1),
                st(STATION_B, Vec3::new(-1.5, 2.0, 2.0), 2),
            ],
            model: tracker_model(),
            base: 4_000_000_000,
            cycle: 0,
            next_imu: 0,
            pending: VecDeque::new(),
            rng: 0x2545_f491_4f6c_dd1d,
        }
    }

    /// What goes into the kernel first: the stations as priors (as if adopted from lhd)
    /// and the device.
    pub fn setup(&self) -> Vec<Input> {
        let mut v = Vec::new();
        for s in &self.stations {
            let mut cov = Mat::zeros(6, 6);
            for k in 0..6 {
                cov[(k, k)] = 4e-6;
            }
            v.push(Input::StationPrior { id: s.id, world_from_station: s.model.world_from_station, cov, cal: None });
        }
        v.push(Input::DeviceAdded { dev: DEV, model: self.model.clone(), wireless: false });
        v
    }

    /// The tracker's pose `ticks` after the start.
    pub fn truth(&self, ticks: u64) -> Pose {
        let psi = 2.0 * PI * (ticks % PERIOD) as Real / PERIOD as Real;
        Pose {
            pos: Vec3::new(CENTRE[0] + RADIUS * cos(psi), CENTRE[1] + RADIUS * sin(psi), CENTRE[2]),
            rot: Quat::new(cos(psi * 0.5), 0.0, 0.0, sin(psi * 0.5)),
        }
    }

    /// The IMU at `ticks`: accelerometer (g) and gyro (rad/s), body frame, ideal.
    fn imu(&self, ticks: u64) -> (Vec3, Vec3) {
        let w = 2.0 * PI * TPS as Real / PERIOD as Real;
        let pose = self.truth(ticks);
        let psi = 2.0 * PI * (ticks % PERIOD) as Real / PERIOD as Real;
        let a = Vec3::new(-RADIUS * w * w * cos(psi), -RADIUS * w * w * sin(psi), G);
        (pose.rot.conj().rotate(a).scale(1.0 / G), Vec3::new(0.0, 0.0, w))
    }

    /// Roughly N(0, 1), deterministic (an LCG).
    fn gauss(&mut self) -> Real {
        let mut sum = 0.0;
        for _ in 0..4 {
            self.rng = self.rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            sum += (self.rng >> 40) as Real / (1u64 << 24) as Real;
        }
        (sum - 2.0) * 1.732_050_8
    }

    fn noise(&mut self, sigma: Real) -> Vec3 {
        Vec3::new(self.gauss() * sigma, self.gauss() * sigma, self.gauss() * sigma)
    }

    fn raw(&self, ticks: u64) -> u32 {
        self.base.wrapping_add(ticks as u32)
    }

    /// Sensors station `si` lights at `ticks` (facing it).
    fn lit(&self, si: usize, ticks: u64) -> Vec<usize> {
        let pose = self.truth(ticks);
        let st = &self.stations[si].model;
        (0..self.model.sensors.len()).filter(|&k| faces(&pose, self.model.sensors[k], self.model.normals[k], st)).collect()
    }

    /// One 8.33 ms cycle: slot 0 (A) and slot 1 (B) syncs, the sweep of whichever doesn't
    /// skip, and the IMU samples and clock ticks (every ms) up to its end, in time order.
    fn gen_cycle(&mut self) {
        let k = self.cycle;
        self.cycle += 1;
        let t0 = k * CYCLE_TICKS as u64;
        let t_end = t0 + CYCLE_TICKS as u64;
        let seq = [[4u8, 5, 0, 1], [0u8, 1, 4, 5]];
        let mut ev: Vec<(u64, Input)> = Vec::new();
        let mut sweeper = None;
        for slot in 0..2usize {
            let st = &self.stations[slot];
            let bit = st.ootx[(k as usize) % st.ootx.len()];
            let code = SyncCode::from_bits(seq[slot][(k % 4) as usize] | (bit as u8) << 1);
            let ts = t0 + (slot as u32 * SLOT_TICKS) as u64;
            for (n, s) in self.lit(slot, ts).into_iter().enumerate() {
                let start = self.raw(ts).wrapping_add(n as u32 * 3);
                let pulse = Pulse { sensor: s as u8, start, len: code.nominal_ticks() + 40 };
                ev.push((ts, Input::Pulse { dev: DEV, pulse }));
            }
            if !code.skip {
                sweeper = Some((slot, ts, code.axis));
            }
        }
        if let Some((slot, ts, axis)) = sweeper {
            // The rotor crosses the tracker about a quarter turn after the sync.
            let t_hit = ts + CYCLE_TICKS as u64 / 4;
            for s in self.lit(slot, t_hit) {
                // The angle at the hit's own time (the tracker moves during the sweep).
                let mut off: Real = (t_hit - ts) as Real;
                for _ in 0..3 {
                    let pose = self.truth(ts + off as u64);
                    let ang = predict(&self.stations[slot].model, &pose, self.model.sensors[s], axis).angle;
                    off = (ang + PI / 2.0) / PI * CYCLE_TICKS as Real;
                }
                let th = ts + off.max(0.0) as u64;
                // ~0.1 mrad of jitter per hit (13 ticks at the sweep's rate).
                let jitter = (self.gauss() * 13.0) as i32;
                let center = self.raw(th).wrapping_add(jitter as u32);
                let pulse = Pulse { sensor: s as u8, start: center.wrapping_sub(400), len: 800 };
                ev.push((th, Input::Pulse { dev: DEV, pulse }));
            }
        }
        while self.next_imu < t_end {
            let t = self.next_imu;
            // A real IMU: biases (0.02 g, 5 mrad/s) and white noise per sample.
            let (f, w) = self.imu(t);
            let f = f.add(Vec3::new(0.02, -0.01, 0.015)).add(self.noise(0.002));
            let w = w.add(Vec3::new(0.005, -0.003, 0.004)).add(self.noise(0.003));
            let raw = self.raw(t);
            ev.push((t, Input::Imu { dev: DEV, time: raw, accel_g: f, gyro: w }));
            ev.push((t, Input::Clock { dev: DEV, time: raw }));
            self.next_imu += IMU_TICKS;
        }
        // Stable: an IMU sample stays before its clock tick, pulses keep their order.
        ev.sort_by_key(|e| e.0);
        self.pending.extend(ev);
    }

    /// The inputs up to `ticks` after the start, in device-time order, appended to `out`.
    pub fn run_until(&mut self, ticks: u64, out: &mut Vec<Input>) {
        while self.cycle * (CYCLE_TICKS as u64) <= ticks {
            self.gen_cycle();
        }
        while self.pending.front().map_or(false, |e| e.0 <= ticks) {
            out.push(self.pending.pop_front().unwrap().1);
        }
    }

    /// The device clock's reading `ticks` after the start.
    pub fn device_time(&self, ticks: u64) -> u32 {
        self.raw(ticks)
    }
}
