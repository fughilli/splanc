//! D-678 `phase_step(ph, speed)`: the compiler side of the exact phase step —
//! typecheck, the hidden slot, the format-4 stamp — and the compiled program
//! run through the real VM matching the exact phase on a simulated device
//! clock (whole Q16.16 ticks of shared time, telescoping).

use ledmapper_fx_compiler::{compile, compile_opts, FXB_FORMAT_PHASE, FXB_FORMAT_V1, FXB_FORMAT_VERSION};
use ledmapper_fx_vm::{f32_to_fix, Frame, Program, Vm, FLAG_SHARED_STATE, FLAG_USES_CTXFIX, FORMAT_PHASE, FORMAT_VERSION};

fn ticks(ms: i64) -> i64 {
    (ms << 16).div_euclid(1000)
}

/// The device's frame on the shared time base at `ms`, after `prev`.
fn frame(prev: i64, ms: i64) -> Frame {
    let dt = (ticks(ms) - ticks(prev)) as f32 / 65536.0;
    Frame {
        time: ms as f32 / 1000.0,
        dt,
        time_fix: f32_to_fix(ms as f32 / 1000.0, 16),
        dt_fix: f32_to_fix(dt, 16),
        ..Default::default()
    }
}

/// Frame times in ms: `fps` a second for `secs`, jittered by a fixed pattern.
fn times(fps: i64, secs: i64) -> Vec<i64> {
    let mut last = 0;
    (1..=fps * secs)
        .map(|k| {
            let t = (k * 1000 / fps + [0, 3, -2, 5, -4, 1][(k % 6) as usize]).max(last);
            last = t;
            t
        })
        .collect()
}

fn src(ty: &str) -> String {
    format!(
        "uniform float speed : -4.0 .. 4.0 = 0.7;\nstate {ty} ph;\nvoid update() {{ phase_step(ph, speed); }}\nvec3 shade(Led led) {{ return vec3(float(ph)); }}"
    )
}

/// Run `fxb` over `ts`; returns the state array.
fn run(fxb: &[u8], speed: f32, ts: &[i64]) -> Vec<u32> {
    let p = Program::parse(fxb).expect("parses");
    let mut vm = Vm::new();
    vm.set_uniform(0, &[speed]);
    let mut prev = 0;
    for &t in ts {
        vm.run_update(&p, &frame(prev, t));
        prev = t;
    }
    vm.state.iter().map(|s| s.to_bits()).collect()
}

#[test]
fn phase_step_compiles_to_format_4_and_is_exact() {
    for (ty, frac) in [("float", 0u32), ("fixed", 16), ("fixed16", 14), ("fixed8", 6)] {
        let c = compile(&src(ty)).unwrap_or_else(|e| panic!("{ty}: {e:?}"));
        assert!(c.warnings.is_empty(), "{ty}: {:?}", c.warnings);
        assert_eq!(c.fxb[4], FXB_FORMAT_PHASE, "{ty}");
        let p = Program::parse(&c.fxb).unwrap();
        // dt comes from the frame mirror: no per-LED fixed cache needed.
        assert_eq!(p.flags & FLAG_USES_CTXFIX, 0, "{ty}");
        let ts = times(30, 3_600);
        for speed in [0.7f32, -1.3, 0.25] {
            let st = run(&c.fxb, speed, &ts);
            let sf = f32_to_fix(speed, 16) as i64;
            let want = sf.wrapping_mul(ticks(*ts.last().unwrap())) as u32;
            // slot 0 = ph, slot 1 = the hidden low bits (here: the whole phase).
            assert_eq!(st[1], want, "{ty} speed {speed}");
            if frac == 0 {
                assert_eq!(f32::from_bits(st[0]), (want >> 8) as f32 / 16_777_216.0, "{ty}");
            } else {
                assert_eq!(st[0], want >> (32 - frac), "{ty}");
            }
        }
    }
}

#[test]
fn fixtures_at_different_frame_rates_agree() {
    let c = compile(&src("float")).unwrap();
    let a = times(30, 600);
    let b = times(60, 600);
    // Both at the same final instant (the last frames land on t = 600 s).
    assert_eq!(a.last(), b.last());
    assert_eq!(run(&c.fxb, 0.37, &a)[..2], run(&c.fxb, 0.37, &b)[..2]);
}

#[test]
fn the_optimizer_keeps_it_identical() {
    let s = "uniform float speed : 0.0 .. 2.0 = 0.5;\nstate fixed ph;\nstate float g;\nvoid update() { phase_step(ph, speed * 2.0 + 0.125); g = sin(float(ph) * 6.2832); }\nvec3 shade(Led led) { return vec3(g, float(ph), 0.0); }";
    let o = compile_opts(s, true).unwrap();
    let u = compile_opts(s, false).unwrap();
    let ts = times(24, 120);
    assert_eq!(run(&o.fxb, 0.3, &ts), run(&u.fxb, 0.3, &ts));
}

#[test]
fn constant_speeds_fold_and_ints_convert() {
    for s in ["phase_step(ph, 0.25);", "phase_step(ph, 1);", "phase_step(ph, 0.25fx);"] {
        let full = format!("state float ph;\nvoid update() {{ {s} }}\nvec3 shade(Led led) {{ return vec3(ph); }}");
        let c = compile(&full).unwrap_or_else(|e| panic!("{s}: {e:?}"));
        let st = run(&c.fxb, 0.0, &times(30, 10));
        let sf = if s.contains('1') && !s.contains("0.") { 65536i64 } else { 16384 };
        assert_eq!(st[1], sf.wrapping_mul(ticks(10_000)) as u32, "{s}");
    }
}

#[test]
fn a_reset_and_a_seed_are_taken_up() {
    let s = "uniform float speed : 0.0 .. 2.0 = 0.5;\nuniform trigger tap;\nstate float ph = 0.5;\nvoid update() { if (fired(tap)) { ph = 0.0; } phase_step(ph, speed); }\nvec3 shade(Led led) { return vec3(ph); }";
    let c = compile(s).unwrap();
    let p = Program::parse(&c.fxb).unwrap();
    let ph = c.symbols.iter().find(|s| s.name == "ph").unwrap().slot as usize;
    let mut vm = Vm::new();
    vm.set_uniform(0, &[0.5]);
    vm.run_update(&p, &frame(0, 1000)); // init seeds 0.5, then one second at 0.5/s
    assert_eq!(vm.state[ph], 0.0, "0.5 + 0.5 wraps to 0");
    vm.run_update(&p, &frame(1000, 1500));
    assert_eq!(vm.state[ph], 0.25);
    // A tap resets it to 0 before the step: 0 + 0.25.
    vm.set_uniform(1, &[1.0]);
    vm.run_update(&p, &frame(1500, 2000));
    assert_eq!(vm.state[ph], 0.25);
}

#[test]
fn shared_phases_share_their_low_bits_too() {
    let s = "uniform float speed : 0.0 .. 2.0 = 0.5;\nshared state float ph;\nvoid update() { phase_step(ph, speed); }\nvec3 shade(Led led) { return vec3(ph); }";
    let c = compile(s).unwrap();
    let p = Program::parse(&c.fxb).unwrap();
    assert_ne!(p.flags & FLAG_SHARED_STATE, 0);
    let ph = c.symbols.iter().find(|s| s.name == "ph").unwrap().slot as usize;
    let got: Vec<_> = p.shared_state().collect();
    assert_eq!(got.len(), 2);
    assert_eq!(got[0], (ph, 1));
}

#[test]
fn errors_name_the_fix() {
    let bad = [
        (
            "state float ph;\nvec3 shade(Led led) { phase_step(ph, 1.0); return vec3(ph); }",
            "only valid in update()",
        ),
        (
            "uniform float speed : 0.0 .. 1.0 = 0.5;\nvoid update() { phase_step(speed, 1.0); }\nvec3 shade(Led led) { return vec3(0.0); }",
            "not a `state` variable",
        ),
        (
            "state vec2 ph;\nvoid update() { phase_step(ph, 1.0); }\nvec3 shade(Led led) { return vec3(0.0); }",
            "scalar float or fixed",
        ),
        (
            "state float ph;\nvoid update() { phase_step(ph + 0.5, 1.0); }\nvec3 shade(Led led) { return vec3(0.0); }",
            "pass the state variable itself",
        ),
        (
            "state float ph;\nvoid update() { phase_step(ph, vec2(1.0)); }\nvec3 shade(Led led) { return vec3(0.0); }",
            "must be a number",
        ),
    ];
    for (s, want) in bad.iter() {
        let e = compile(s).err().unwrap_or_else(|| panic!("should fail: {s}"));
        assert!(e.iter().any(|d| d.msg.contains(want)), "{s}: {:?}", e);
    }
}

#[test]
fn effects_without_it_keep_their_old_format() {
    let s = "uniform float speed : 0.0 .. 2.0 = 0.5;\nstate float ph;\nvoid update() { ph = fract(ph + dt * speed); }\nvec3 shade(Led led) { return vec3(ph); }";
    assert_eq!(compile(s).unwrap().fxb[4], FXB_FORMAT_V1);
    assert_eq!(FXB_FORMAT_VERSION, FORMAT_VERSION);
    assert_eq!(FXB_FORMAT_PHASE, FORMAT_PHASE);
}

#[test]
fn phase_step_retires_fewer_ops_than_the_hand_written_forms() {
    // update() cost per frame (host VM retired-op counter; the C6 pays one
    // dispatch per op plus the soft-float of the float forms).
    use ledmapper_fx_vm::Budget;
    let forms = [
        ("float fract(ph + dt * speed)", "state float ph;\nvoid update() { ph = fract(ph + dt * speed); }"),
        ("fixed fract(ph + fixed(dt) * fixed(speed))", "state fixed ph;\nvoid update() { ph = fract(ph + fixed(dt) * fixed(speed)); }"),
        ("float phase_step", "state float ph;\nvoid update() { phase_step(ph, speed); }"),
        ("fixed phase_step", "state fixed ph;\nvoid update() { phase_step(ph, speed); }"),
    ];
    let mut n = Vec::new();
    for (name, body) in forms {
        let s = format!("uniform float speed : 0.0 .. 2.0 = 0.5;\n{body}\nvec3 shade(Led led) {{ return vec3(float(ph)); }}");
        let c = compile(&s).unwrap();
        let p = Program::parse(&c.fxb).unwrap();
        let mut vm = Vm::new();
        vm.set_uniform(0, &[0.5]);
        let (_, k) = vm.run_update_counted(&p, &frame(0, 33), &Budget::default());
        println!("{name}: {} ops\n{}", k.instrs, ledmapper_fx_compiler::disassemble(&c.fxb));
        n.push(k.instrs);
    }
    assert!(n[2] <= n[0] && n[3] <= n[1], "{n:?}");
}
