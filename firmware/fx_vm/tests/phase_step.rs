//! D-678: `phase_step(ph, speed)` is exact over unbounded time.
//!
//! The device's dt on the shared time base is a whole number of Q16.16 ticks
//! (firmware/player_app/ffi.rs `time_base_frame`): the difference of the shared
//! time's tick counts, so it telescopes. `PhaseStep` adds `dt_fix * speed_fix`
//! (wrapping, Q0.32 turns) to a 32-bit phase, so after any number of frames the
//! phase is exactly `speed_fix * ticks(now)` mod one turn: no drift, and the same
//! at every frame rate. These tests simulate a day at 24/30/60 fps with frame
//! jitter and check that bit for bit, against the interpreter too.

use ledmapper_fx_vm::*;

/// Q16.16 ticks of `ms` milliseconds, floored (time_base_frame's `ticks`).
fn ticks(ms: i64) -> i64 {
    (ms << 16).div_euclid(1000)
}

/// xorshift, for frame jitter.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    /// Uniform integer in [-j, j].
    fn jitter(&mut self, j: i64) -> i64 {
        if j == 0 {
            0
        } else {
            (self.next() % (2 * j as u64 + 1)) as i64 - j
        }
    }
}

/// The shared-time ms at which each frame renders: `fps` frames a second for
/// `secs`, each up to ±`jitter_ms` late or early (monotonic, like millis()).
fn frame_times(fps: i64, secs: i64, jitter_ms: i64, seed: u64) -> Vec<i64> {
    let mut r = Rng(seed);
    let mut last = 0i64;
    (1..=fps * secs)
        .map(|k| {
            let t = (k * 1000 / fps + r.jitter(jitter_ms)).max(last);
            last = t;
            t
        })
        .collect()
}

fn speed_fix(speed: f32) -> i32 {
    f32_to_fix(speed, 16) // what `phase_step(ph, speed)` does to a float speed
}

/// The ideal phase (Q0.32) at shared time `ms`, for a phase that started at 0
/// at time 0: speed_fix * ticks(ms), mod one turn.
fn ideal(sf: i32, ms: i64) -> u32 {
    (sf as i64).wrapping_mul(ticks(ms)) as u32
}

/// Run a fixed Q16.16 phase through `phase_step` over the frames; returns the
/// final (vis, hidden) and checks every frame against the ideal phase.
fn run_fixed(times: &[i64], sf: i32) -> (u32, u32) {
    let (mut vis, mut hid) = (0u32, 0u32);
    let mut prev = 0i64;
    for &t in times {
        let dt = (ticks(t) - ticks(prev)) as i32;
        prev = t;
        (vis, hid) = phase_step(vis, hid, 16, dt.wrapping_mul(sf) as u32);
        assert_eq!(hid, ideal(sf, t), "phase drifted at t={t} ms");
        assert_eq!(vis, hid >> 16);
    }
    (vis, hid)
}

const SPEEDS: [f32; 8] = [0.25, 0.3, 0.5, 0.7, 1.3, -0.3, 2.7, 17.123];

#[test]
fn a_day_at_24_30_60_fps_with_jitter_is_exact() {
    for (i, &speed) in SPEEDS.iter().enumerate() {
        let sf = speed_fix(speed);
        for (fps, jitter) in [(24, 0), (30, 0), (60, 0), (24, 5), (30, 2), (60, 5)] {
            let times = frame_times(fps, 86_400, jitter, 1 + i as u64 * 7 + fps as u64);
            run_fixed(&times, sf);
        }
    }
}

#[test]
fn fixtures_at_30_and_60_fps_hold_the_same_phase_at_the_same_time() {
    // Two fixtures on one time base, one at 30 fps and one at 60 (with
    // different jitter). Whenever both render on the same shared millisecond
    // their phases are identical, bit for bit, a day in.
    let sf = speed_fix(0.7);
    let collect = |times: &[i64]| {
        let (mut vis, mut hid) = (0u32, 0u32);
        let mut prev = 0i64;
        let mut at = std::collections::HashMap::new();
        for &t in times {
            let dt = (ticks(t) - ticks(prev)) as i32;
            prev = t;
            (vis, hid) = phase_step(vis, hid, 16, dt.wrapping_mul(sf) as u32);
            at.insert(t, vis);
        }
        at
    };
    let a = collect(&frame_times(30, 86_400, 3, 11));
    let b = collect(&frame_times(60, 86_400, 3, 12));
    let mut common = 0;
    for (t, va) in &a {
        if let Some(vb) = b.get(t) {
            assert_eq!(va, vb, "30 vs 60 fps fixtures disagree at t={t} ms");
            common += 1;
        }
    }
    assert!(common > 10_000, "only {common} common frames");
}

#[test]
fn the_documented_fixed_form_drifts_where_phase_step_does_not() {
    // `ph = fract(ph + fixed(dt) * fixed(speed))` truncates every product, and
    // since dt takes only a few values the error never averages out: turns per
    // day, and different at each frame rate (the D-678 study). phase_step is
    // exact on the same inputs.
    let sf = speed_fix(0.3);
    let mut drift = Vec::new();
    for fps in [24, 30, 60] {
        let times = frame_times(fps, 86_400, 2, 5 + fps as u64);
        let mut ph: i64 = 0; // Q16.16 turns, unwrapped so the drift is visible
        let mut prev = 0i64;
        for &t in &times {
            let dt = ticks(t) - ticks(prev);
            prev = t;
            ph += (dt * sf as i64) >> 16; // MulFix
        }
        let exact = (sf as i64 * ticks(*times.last().unwrap())) as f64 / 65536.0;
        drift.push((ph as f64 - exact) / 65536.0);
        run_fixed(&times, sf); // exact on the very same frames
    }
    assert!(drift.iter().all(|d| d.abs() > 1.0), "fixed form drift {drift:?} turns/day");
    let spread = drift.iter().cloned().fold(f64::MIN, f64::max) - drift.iter().cloned().fold(f64::MAX, f64::min);
    assert!(spread > 1.0, "fixtures at 24/30/60 fps should diverge under the fixed form: {drift:?}");
}

#[test]
fn narrow_and_float_phases_are_the_top_bits_of_the_same_exact_phase() {
    let sf = speed_fix(1.3);
    let times = frame_times(30, 3_600, 4, 3);
    let (mut v14, mut h14) = (0u32, 0u32);
    let (mut v6, mut h6) = (0u32, 0u32);
    let (mut vf, mut hf) = (0f32.to_bits(), 0u32);
    let mut prev = 0i64;
    for &t in &times {
        let inc = ((ticks(t) - ticks(prev)) as i32).wrapping_mul(sf) as u32;
        prev = t;
        (v14, h14) = phase_step(v14, h14, 14, inc);
        (v6, h6) = phase_step(v6, h6, 6, inc);
        (vf, hf) = phase_step(vf, hf, PHASE_F32, inc);
        let want = ideal(sf, t);
        assert_eq!((h14, h6, hf), (want, want, want), "t={t}");
        assert_eq!(v14, want >> 18);
        assert_eq!(v6, want >> 26);
        let f = f32::from_bits(vf);
        assert!((0.0..1.0).contains(&f));
        assert_eq!(f, (want >> 8) as f32 / 16_777_216.0);
    }
}

#[test]
fn a_value_the_effect_writes_is_taken_up_modulo_one_turn() {
    // A reset or an init() seed writes the visible slot; the next step starts
    // from it (the hidden slot only contributes the bits below it).
    let inc = 0x0100_0000; // 1/256 turn
    // fixed: 0.25, 1.25 and -0.75 are the same phase.
    for raw in [0x4000i32, 0x1_4000, -0xC000] {
        let (v, h) = phase_step(raw as u32, 0xdead_beef, 16, inc);
        assert_eq!(h, 0x4000_0000 + 0xbeef + inc, "raw {raw:#x}");
        assert_eq!(v, h >> 16);
    }
    // float: 0.25 and 3.25 and -0.75.
    for x in [0.25f32, 3.25, -0.75] {
        let (v, h) = phase_step(x.to_bits(), 0x0000_00ff, PHASE_F32, inc);
        assert_eq!(h, 0x4000_00ff + inc, "{x}");
        assert_eq!(f32::from_bits(v), 0.25 + 1.0 / 256.0);
    }
    // Negative speed runs backwards and wraps below zero.
    let (v, h) = phase_step(0, 0, 16, (-(inc as i32)) as u32);
    assert_eq!(h, 0xff00_0000);
    assert_eq!(v, 0xff00);
}

// -- through the interpreter ---------------------------------------------------

/// A format-4 program: `uniform float speed; state fixed ph (slot 0) + hidden
/// (slot 1); update() { phase_step(ph, speed); }`, written by hand.
fn phase_prog(frac: u8) -> Vec<u8> {
    #[rustfmt::skip]
    let code = [
        // update @0: speed -> Q16.16, dt_fix, PhaseStep frac slot=0 hidden=1
        Op::LoadUniform as u8, 0, 1,
        Op::F2Fix as u8,
        Op::LoadCtxFix as u8, C_DT, 0, 16,
        Op::PhaseStep as u8, frac, 0, 0, 1, 0,
        Op::Ret as u8, 0,
        // shade @16
        Op::LoadState as u8, 0, 1, Op::LoadState as u8, 0, 1, Op::LoadState as u8, 0, 1,
        Op::Ret as u8, 3,
    ];
    let mut b = Vec::new();
    b.extend_from_slice(&MAGIC);
    b.push(FORMAT_PHASE);
    b.push(0); // flags
    b.push(2); // n_state (u8 mirror)
    b.push(1); // n_uniform_slots (u8 mirror)
    b.extend_from_slice(&0u16.to_le_bytes()); // manifest_len
    b.extend_from_slice(&0u16.to_le_bytes()); // n_consts
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&0u16.to_le_bytes()); // update
    b.extend_from_slice(&16u16.to_le_bytes()); // shade
    b.extend_from_slice(&2u16.to_le_bytes()); // n_state (format >= 3)
    b.extend_from_slice(&1u16.to_le_bytes()); // n_uniform_slots
    b.extend_from_slice(&code);
    b
}

#[test]
fn the_interpreter_runs_phase_step_exactly() {
    for (frac, speed) in [(16u8, 0.7f32), (PHASE_F32, -1.3), (14, 0.3)] {
        let bytes = phase_prog(frac);
        let prog = Program::parse(&bytes).expect("format 4 parses");
        let mut vm = Vm::new();
        vm.set_uniform(0, &[speed]);
        let sf = speed_fix(speed);
        let mut prev = 0i64;
        for &t in &frame_times(30, 600, 4, 9) {
            let dt_ticks = ticks(t) - ticks(prev);
            prev = t;
            let dt = dt_ticks as f32 / 65536.0;
            let frame = Frame { time: t as f32 / 1000.0, dt, dt_fix: f32_to_fix(dt, 16), ..Default::default() };
            vm.run_update(&prog, &frame);
        }
        let want = ideal(sf, prev);
        let st = &vm.state;
        assert_eq!(st[1].to_bits(), want, "frac {frac}");
        let vis = st[0].to_bits();
        match frac {
            PHASE_F32 => assert_eq!(f32::from_bits(vis), (want >> 8) as f32 / 16_777_216.0),
            f => assert_eq!(vis, want >> (32 - f as u32)),
        }
    }
}

#[test]
fn older_formats_still_parse_and_a_newer_one_is_refused() {
    let mut bytes = phase_prog(16);
    assert!(Program::parse(&bytes).is_ok());
    bytes[4] = FORMAT_VERSION + 1;
    assert!(matches!(Program::parse(&bytes), Err(ParseErr::BadVersion)));
}
