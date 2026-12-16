//! D-684 `phase_sync(ph, speed)`: a fixture that joins mid-show lands exactly
//! in step with the fixtures that ran all along.
//!
//! The compiled program runs on the real VM against a model of the C6's effect
//! clock on a shared time base (firmware/player_app/ffi.rs `lm_fx_clock`):
//! `dt` = `time_base_frame` (whole Q16.16 ticks of shared time, a re-align
//! clamped to the wall period, a step back held at 0) and `Frame::ticks` =
//! `time_base_ticks` (the shared elapsed ticks, wrapping at 2^32). An early
//! fixture that starts with the show and a late one that starts an hour or a
//! day in, at 24/30/60 fps with frame jitter, hold the same phase bit for bit at
//! every common instant — and both equal the closed form
//! `speed_fix * ticks(since)` mod 2^32.

use ledmapper_fx_compiler::{compile, FXB_FORMAT_SYNC, FXB_FORMAT_VERSION};
use ledmapper_fx_vm::{f32_to_fix, Frame, Program, Vm, FLAG_SHARED_STATE, FORMAT_SYNC};

const TB_JUMP_SLACK_MS: i64 = 250; // ffi.rs

/// Q16.16 ticks of `ms` milliseconds, floored.
fn ticks(ms: i64) -> i64 {
    (ms << 16).div_euclid(1000)
}

/// ffi.rs `time_base_ticks`.
fn tb_ticks(since_ms: i64) -> u32 {
    if since_ms <= 0 {
        0
    } else {
        ticks(since_ms) as u32
    }
}

/// ffi.rs `time_base_frame`'s dt, in ticks.
fn tb_dt(prev: Option<i64>, since: i64, wall: i64) -> i64 {
    if since <= 0 {
        return 0;
    }
    match prev {
        None => ticks(since) - ticks(since - wall.min(since)),
        Some(p) => {
            let p = p.max(0);
            let d = since - p;
            if d < 0 {
                0
            } else if d > wall + TB_JUMP_SLACK_MS {
                ticks(wall)
            } else {
                ticks(since) - ticks(p)
            }
        }
    }
}

/// One fixture: the compiled effect on a VM plus the C6's clock state.
struct Fixture {
    prog: Vec<u8>,
    vm: Vm,
    prev_since: Option<i64>,
    prev_now: Option<i64>,
    local_ticks: u32,
    local_rem: u64,
}

impl Fixture {
    fn new(fxb: &[u8], speed: f32) -> Self {
        let mut vm = Vm::new();
        vm.set_uniform(0, &[speed]);
        Fixture { prog: fxb.to_vec(), vm, prev_since: None, prev_now: None, local_ticks: 0, local_rem: 0 }
    }

    fn run(&mut self, time: f32, dt_ticks: i64, ticks: u32) {
        let p = Program::parse(&self.prog).unwrap();
        let dt = dt_ticks as f32 / 65536.0;
        let f = Frame { time, dt, time_fix: f32_to_fix(time, 16), dt_fix: f32_to_fix(dt, 16), ticks, ..Default::default() };
        self.vm.run_update(&p, &f);
    }

    /// A frame at device time `now` with the time base `epoch` (lm_fx_clock).
    fn frame_on(&mut self, now: i64, epoch: i64) {
        let wall = self.prev_now.map_or(33, |p| now - p);
        self.prev_now = Some(now);
        let since = now - epoch;
        let dt = tb_dt(self.prev_since, since, wall);
        self.prev_since = Some(since.max(0));
        self.run(since.max(0) as f32 / 1000.0, dt, tb_ticks(since));
    }

    /// A frame at device time `now` on the local clock (no time base).
    fn frame_local(&mut self, now: i64) {
        let wall = self.prev_now.map_or(33, |p| now - p) as u64;
        self.prev_now = Some(now);
        self.prev_since = None;
        let x = wall * 65_536 + self.local_rem;
        let t = (x / 1000) as u32;
        self.local_rem = x % 1000;
        self.local_ticks = self.local_ticks.wrapping_add(t);
        self.run(0.0, t as i64, self.local_ticks);
    }

    /// (ph, hidden, last) raw bits.
    fn st(&self) -> [u32; 3] {
        [self.vm.state[0].to_bits(), self.vm.state[1].to_bits(), self.vm.state[2].to_bits()]
    }
}

fn src(ty: &str) -> String {
    format!(
        "uniform float speed : -4.0 .. 4.0 = 0.37;\nstate {ty} ph;\nvoid update() {{ phase_sync(ph, speed); }}\nvec3 shade(Led led) {{ return vec3(float(ph)); }}"
    )
}

fn fxb(ty: &str) -> Vec<u8> {
    let c = compile(&src(ty)).unwrap_or_else(|e| panic!("{ty}: {e:?}"));
    assert!(c.warnings.is_empty(), "{ty}: {:?}", c.warnings);
    assert_eq!(c.symbols.iter().find(|s| s.name == "ph").unwrap().slot, 0);
    c.fxb
}

/// The closed form: the Q0.32 phase at shared time `since`, as `ph` (+ the
/// hidden slot = the whole Q0.32 phase).
fn ideal(ty: &str, speed: f32, since: i64) -> [u32; 2] {
    let acc = (f32_to_fix(speed, 16) as u32).wrapping_mul(tb_ticks(since));
    let vis = match ty {
        "float" => ((acc >> 8) as f32 / 16_777_216.0).to_bits(),
        "fixed" => acc >> 16,
        "fixed16" => acc >> 18,
        "fixed8" => acc >> 26,
        _ => unreachable!(),
    };
    [vis, acc]
}

/// Device times (ms) of `fps` frames a second over [from, to), ±3 ms of jitter,
/// but exactly on every whole second (the instants fixtures are compared at).
fn frame_times(fps: i64, from: i64, to: i64) -> impl Iterator<Item = i64> {
    let k0 = from * fps / 1000;
    (k0..).map(move |k| k * 1000 / fps + if k % fps == 0 { 0 } else { [0, 3, -2, 1, -3, 2][(k % 6) as usize] }).take_while(move |&t| t < to).filter(move |&t| t >= from)
}

const EPOCH: i64 = 5_000; // the device's clock at the show's epoch

/// An early fixture (from the show's start) and a late one (from `join_s`
/// into the show), each at its own frame rate, compared over `window_s` after
/// the join at every whole second, and against the closed form.
fn early_vs_late(ty: &str, speed: f32, fps_early: i64, fps_late: i64, join_s: i64, window_s: i64) {
    let code = fxb(ty);
    let end = EPOCH + (join_s + window_s) * 1000;
    let join = EPOCH + join_s * 1000;
    // The early fixture: whole seconds from the join on.
    let mut early = Fixture::new(&code, speed);
    let mut seen = Vec::new();
    for t in frame_times(fps_early, EPOCH - 500, end + 1) {
        early.frame_on(t, EPOCH);
        if t >= join && (t - EPOCH) % 1000 == 0 {
            seen.push((t, early.st()));
        }
    }
    assert_eq!(seen.len() as i64, window_s + 1);
    // The late fixture: booted on its own clock a few seconds before, the time
    // base arrives at the join (a reboot, then the room's align).
    let mut late = Fixture::new(&code, speed);
    for t in frame_times(fps_late, join - 3_000, join) {
        late.frame_local(t);
    }
    let mut it = seen.iter().peekable();
    for t in frame_times(fps_late, join, end + 1) {
        late.frame_on(t, EPOCH);
        let since = t - EPOCH;
        assert_eq!(late.st()[..2], ideal(ty, speed, since), "{ty} {speed}: late fixture off the closed form at {since} ms");
        if let Some(&&(te, se)) = it.peek() {
            if te == t {
                assert_eq!(late.st(), se, "{ty} {speed} {fps_early}/{fps_late} fps: late != early at {since} ms");
                it.next();
            }
        }
    }
    assert!(it.next().is_none(), "every whole second compared");
    let [ev, eh, _] = seen.last().unwrap().1;
    assert_eq!([ev, eh], ideal(ty, speed, end - EPOCH), "early fixture off the closed form");
}

#[test]
fn a_late_starter_an_hour_in_matches_the_early_one_bit_for_bit() {
    for (fe, fl) in [(24, 30), (30, 60), (60, 24), (30, 30)] {
        for (ty, speed) in [("float", 0.37f32), ("fixed", -1.3), ("fixed16", 2.71828), ("float", 0.25)] {
            early_vs_late(ty, speed, fe, fl, 3_600, 120);
        }
    }
}

#[test]
fn a_late_starter_a_day_in_matches_the_early_one_bit_for_bit() {
    // A day is past the 2^32-tick (65536 s) wrap of Frame::ticks.
    early_vs_late("float", 0.37, 24, 60, 86_400, 60);
    early_vs_late("fixed", 1.7, 60, 30, 86_400, 60);
}

#[test]
fn a_month_in_the_seed_is_still_exact() {
    // No early fixture (2.6e6 s of frames); the closed form is what the early
    // one holds (the day-long run above and phase_step.rs prove that).
    for (ty, speed) in [("float", 0.37f32), ("fixed", -0.9), ("fixed8", 0.5)] {
        let code = fxb(ty);
        let join = EPOCH + 2_592_000_777;
        let mut late = Fixture::new(&code, speed);
        for t in frame_times(30, join, join + 30_000) {
            late.frame_on(t, EPOCH);
            assert_eq!(late.st()[..2], ideal(ty, speed, t - EPOCH), "{ty} at {t}");
        }
    }
}

#[test]
fn a_re_align_snaps_back_onto_the_shared_clock() {
    // A re-align jumps (now - epoch) 5 s ahead: phase_step's dt is clamped to the
    // frame (the phase falls 5 s behind shared time), phase_sync re-seeds and
    // stays on it. A step back (epoch moved later) likewise.
    let code = fxb("float");
    let mut f = Fixture::new(&code, 0.37);
    let mut epoch = EPOCH;
    for t in frame_times(30, EPOCH, EPOCH + 20_000) {
        if t >= EPOCH + 10_000 && epoch == EPOCH {
            epoch -= 5_000;
        }
        if t >= EPOCH + 15_000 && epoch == EPOCH - 5_000 {
            epoch += 2_000;
        }
        f.frame_on(t, epoch);
        assert_eq!(f.st()[..2], ideal("float", 0.37, t - epoch), "at {t} (epoch {epoch})");
    }
}

#[test]
fn a_knob_move_integrates_and_never_jumps() {
    // While the clock runs on, phase_sync is phase_step: a speed change moves
    // the rate, not the phase.
    let code = fxb("fixed");
    let mut f = Fixture::new(&code, 0.5);
    let mut acc_prev = None;
    for t in frame_times(30, EPOCH + 3_600_000, EPOCH + 3_610_000) {
        if t >= EPOCH + 3_605_000 {
            f.vm.set_uniform(0, &[1.5]);
        }
        f.frame_on(t, EPOCH);
        let acc = f.st()[1];
        if let Some(p) = acc_prev {
            let step = acc.wrapping_sub(p) as i32;
            // One frame at <= 1.5 turns/s and <= 40 ms: under 0.06 turn.
            assert!(step >= 0 && (step as i64) < (0.06 * 4_294_967_296.0) as i64, "jump {step} at {t}");
        }
        acc_prev = Some(acc);
    }
}

#[test]
fn on_the_local_clock_it_is_phase_step_from_zero() {
    // No time base: the effect's first frame continues the local tick count, so
    // phase_sync steps from 0 like phase_step.
    let s = "uniform float speed : -4.0 .. 4.0 = 0.37;\nstate float a;\nstate float b;\nvoid update() { phase_sync(a, speed); phase_step(b, speed); }\nvec3 shade(Led led) { return vec3(a, b, 0.0); }";
    let c = compile(s).unwrap();
    let p = Program::parse(&c.fxb).unwrap();
    let mut vm = Vm::new();
    vm.set_uniform(0, &[0.37]);
    let (a, b) = (0, 1);
    let mut sum = 0u32;
    for k in 0..3_000u32 {
        let dt_ticks = 2_162 + (k % 3 == 0) as u32;
        sum = sum.wrapping_add(dt_ticks);
        let dt = dt_ticks as f32 / 65536.0;
        vm.run_update(&p, &Frame { dt, dt_fix: f32_to_fix(dt, 16), ticks: sum, ..Default::default() });
        assert_eq!(vm.state[a].to_bits(), vm.state[b].to_bits(), "frame {k}");
    }
}

#[test]
fn it_needs_format_5_and_names_its_errors() {
    let c = compile(&src("float")).unwrap();
    assert_eq!(c.fxb[4], FXB_FORMAT_SYNC);
    assert_eq!(FXB_FORMAT_SYNC, FORMAT_SYNC);
    // The newest format moved on (format 6, LED groups); 5 is still stamped.
    assert!(FXB_FORMAT_VERSION > FORMAT_SYNC);
    for (s, want) in [
        ("state float ph;\nvec3 shade(Led led) { phase_sync(ph, 1.0); return vec3(ph); }", "phase_sync() is only valid in update()"),
        ("state vec2 ph;\nvoid update() { phase_sync(ph, 1.0); }\nvec3 shade(Led led) { return vec3(0.0); }", "phase_sync(): 'ph' must be a scalar"),
        ("uniform float k : 0.0 .. 1.0 = 0.5;\nvoid update() { phase_sync(k, 1.0); }\nvec3 shade(Led led) { return vec3(0.0); }", "not a `state` variable"),
    ] {
        let e = compile(s).err().unwrap_or_else(|| panic!("should fail: {s}"));
        assert!(e.iter().any(|d| d.msg.contains(want)), "{s}: {e:?}");
    }
}

#[test]
fn a_shared_phase_hands_over_its_bits_but_not_its_clock() {
    let s = "uniform float speed : 0.0 .. 2.0 = 0.5;\nshared state float ph;\nvoid update() { phase_sync(ph, speed); }\nvec3 shade(Led led) { return vec3(ph); }";
    let c = compile(s).unwrap();
    let p = Program::parse(&c.fxb).unwrap();
    assert_ne!(p.flags & FLAG_SHARED_STATE, 0);
    // ph and its hidden low bits; the last-ticks slot is this fixture's own.
    let got: Vec<_> = p.shared_state().collect();
    assert_eq!(got, vec![(0, 1), (1, 1)]);
}
