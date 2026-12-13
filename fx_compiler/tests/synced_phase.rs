//! Fixtures that must stay in step (`align_time`) keep bounded state too: the two
//! recipes the effect guide teaches for them (agent/skill/effect-language.md,
//! "Fixtures in step"), run on the real VM. On a shared time base the firmware's
//! `dt` is a whole number of Q16.16 ticks of the SHARED clock
//! (firmware/player_app/ffi.rs `time_base_frame`), so:
//!
//! 1. a phase whose rate is rounded to 1/128 turn/s (the guide's format-3 fallback
//!    for recipe 1, which is now `phase_step(ph, speed)`: see phase_step.rs)
//!    integrates with no rounding at
//!    all (`dt * s` and `ph + dt * s` are exact multiples of 2^-23 below 2), so it
//!    is bit-identical on every fixture that started it together, whatever their
//!    frame rates, for as long as they run;
//! 2. a clock wrapped at 128 s and seeded from `time` in init() is the exact shared
//!    time mod 128 s from its first frame on, off only by the f32 rounding of
//!    `time` at the seed (about one f32 step of the show's age: ~8 ms a day in,
//!    0.25 s a month in), which never grows.
//!
//! Raw `time` instead judders after days (f32 seconds), and a plain
//! `ph = fract(ph + dt * speed)` with an arbitrary rate rounds every frame, so two
//! fixtures at different frame rates walk apart (tenths of a turn per month).

use ledmapper_fx_compiler::{compile_opts, Compiled};
use ledmapper_fx_vm::{Budget, Frame, Program, Vm};

const KNOB: &str = r#"
uniform float speed : 0.0 .. 2.0 = 0.37;
state float ph;
void update() {
    float s = floor(speed * 128.0) / 128.0;
    ph = fract(ph + dt * s);
}
vec3 shade(Led led) { return hsv2rgb(fract(led.s - ph), 0.9, 1.0); }
"#;

const CLOCK: &str = r#"
state float clk;
void init() { clk = floor(mod(time, 128.0) * 65536.0) / 65536.0; }
void update() {
    clk = clk + dt;
    if (clk >= 128.0) { clk = clk - 128.0; }
}
vec3 shade(Led led) { return hsv2rgb(fract(led.s - clk * (32.0 / 128.0)), 0.9, 1.0); }
"#;

fn build(src: &str, optimize: bool) -> Compiled {
    let c = compile_opts(src, optimize).unwrap_or_else(|d| panic!("compile error: {d:?}"));
    assert!(c.warnings.is_empty(), "the recipe compiles clean: {:?}", c.warnings);
    c
}

fn slot(c: &Compiled, name: &str) -> usize {
    c.symbols.iter().find(|s| s.name == name).unwrap().slot as usize
}

/// Q16.16 ticks of `ms` milliseconds of shared time, floored (as the firmware).
fn ticks(ms: i64) -> i64 {
    (ms << 16).div_euclid(1000)
}

/// A fixture's frame clock: `period_ms` ± `jitter_ms` (a tiny LCG, deterministic).
struct Fixture {
    now: i64,
    prev: i64,
    period: i64,
    jitter: i64,
    rng: u32,
}

impl Fixture {
    fn new(start_ms: i64, period: i64, jitter: i64, seed: u32) -> Self {
        Fixture { now: start_ms, prev: start_ms, period, jitter, rng: seed }
    }
    /// Advance one frame: (since_ms, dt) as `time_base_frame` gives them.
    fn step(&mut self) -> (i64, f32) {
        self.rng = self.rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let j = if self.jitter > 0 { (self.rng >> 8) as i64 % (2 * self.jitter + 1) - self.jitter } else { 0 };
        self.now += self.period + j;
        let dt = (ticks(self.now) - ticks(self.prev)) as f32 / 65536.0;
        self.prev = self.now;
        (self.now, dt)
    }
}

fn vm_for(c: &Compiled) -> (Program<'_>, Vm) {
    let prog = Program::parse(&c.fxb).unwrap();
    let mut vm = Vm::new();
    for u in &c.uniforms {
        vm.set_uniform(u.slot as usize, &u.default);
    }
    (prog, vm)
}

#[test]
fn a_quantized_rate_phase_is_exact_on_the_shared_dt() {
    for opt in [false, true] {
        let c = build(KNOB, opt);
        let ph = slot(&c, "ph");
        let speed = c.uniforms.iter().find(|u| u.name == "speed").unwrap().slot as usize;
        // Three fixtures at different, jittery frame rates; the speed knob moves at
        // the same shared instants on all of them (apply_at), every 10 simulated minutes.
        for (period, jitter, seed) in [(33, 0, 1), (50, 9, 2), (27, 6, 3)] {
            let (prog, mut vm) = vm_for(&c);
            let mut fx = Fixture::new(0, period, jitter, seed);
            let mut exact: i64 = 0; // the phase in 2^-23 turns, integer
            while fx.now < 6 * 3_600_000 {
                let (since, dt) = fx.step();
                let knob = 0.05 + 1.9 * ((since / 600_000) % 17) as f32 / 16.0;
                vm.set_uniform(speed, &[knob]);
                vm.run_update(&prog, &Frame { time: since as f32 / 1000.0, dt, ..Default::default() });
                let m = ((knob * 128.0).floor()) as i64; // s = m / 128
                exact = (exact + (dt * 65536.0) as i64 * m).rem_euclid(1 << 23);
                assert_eq!(
                    vm.state[ph],
                    exact as f32 / 8_388_608.0,
                    "opt={opt} {period}±{jitter} ms: ph left the exact sum of the shared dt at {since} ms"
                );
            }
        }
    }
}

#[test]
fn a_seeded_wrapped_clock_is_the_shared_time_mod_128s() {
    for opt in [false, true] {
        let c = build(CLOCK, opt);
        let clk = slot(&c, "clk");
        // Fixtures that load the effect at different show ages: fresh, a day in, a
        // month in (2.59e6 s: f32 `time` resolution 0.25 s there; the firmware's
        // `since_ms as f32 / 1000.0` rounds twice).
        for (start_ms, bound_s, period, jitter, seed) in [
            (0i64, 0.0f64, 33, 0, 1),
            (86_400_777, 0.008, 50, 9, 2),
            (2_591_999_123, 0.25, 27, 6, 3),
        ] {
            let (prog, mut vm) = vm_for(&c);
            let t0 = start_ms as f32 / 1000.0;
            assert!(vm.run_init(&prog, &Frame { time: t0, ..Default::default() }, &Budget::default()));
            let mut fx = Fixture::new(start_ms, period, jitter, seed);
            let offset = vm.state[clk] as f64 - (ticks(start_ms) % (128 << 16)) as f64 / 65536.0;
            assert!(offset.abs() <= bound_s, "seed off by {offset} s at {start_ms} ms (bound {bound_s})");
            for _ in 0..200_000 {
                let (since, dt) = fx.step();
                vm.run_update(&prog, &Frame { time: since as f32 / 1000.0, dt, ..Default::default() });
                let exact = (ticks(since) % (128 << 16)) as f64 / 65536.0;
                let mut d = vm.state[clk] as f64 - exact - offset;
                d -= 128.0 * (d / 128.0).round();
                assert!(d.abs() < 1e-9, "clk drifted {d} s from the shared clock at {since} ms (opt={opt})");
            }
        }
    }
}
