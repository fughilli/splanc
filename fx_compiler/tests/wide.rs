//! Wide slots (`.fxb` format 3): a target with `Limits::WIDE` (the P4, the host
//! player, the web preview) takes up to 512 state and uniform slots. Slots past
//! 255 use the wide opcodes and the format-3 header; everything that fits in 255
//! is byte-identical to a C6 compile. Checked on the real fx_vm (host builds have
//! `fx_wide`), with the optimizer on and off.

use ledmapper_fx_compiler::{compile, compile_with, disassemble, CompileOptions, Compiled, Limits, FXB_FORMAT_WIDE};
use ledmapper_fx_vm::{Frame, Led, Program, Vm, MAX_STATE, MAX_UNIFORM_SLOTS};

/// 20 mat4 uniforms (320 slots), then three uniforms past slot 255; 260 slots of
/// padding state, then an array whose base is past 255.
fn wide_src() -> String {
    let mut s = String::new();
    for i in 0..20 {
        s += &format!("uniform mat4 m{i};\n");
    }
    s += "uniform float tail : 0.0 .. 1.0 = 0.25;\n";
    s += "uniform float which : 0.0 .. 49.0 = 7.0;\n";
    s += "uniform vec3 col = 1.0, 0.5, 1.0;\n";
    s += "state float pad[200];\nstate float pad2[60];\nstate float arr[50];\nstate float last;\n";
    s += r#"
void update() {
    for (int i = 0; i < 50; i = i + 1) {
        arr[i] = float(i) * 0.02;
    }
    last = tail + m19[3][0];
    pad[0] = 1.0;
    pad2[0] = 1.0;
}
vec3 shade(Led led) {
    float a = arr[int(which)];
    float b = arr[10];
    return vec3(a, b, last) * col;
}
"#;
    s
}

fn wide_opts(optimize: bool) -> CompileOptions {
    CompileOptions { optimize, limits: Limits::WIDE, ..Default::default() }
}

fn render(c: &Compiled) -> (u8, u8, u8) {
    let prog = Program::parse(&c.fxb).expect("parse a format-3 fxb");
    let mut vm = Vm::new();
    for u in &c.uniforms {
        vm.set_uniform(u.slot as usize, &u.default);
    }
    // m19's translation x (column 3, row 0) adds to `tail`.
    let m19 = c.uniforms.iter().find(|u| u.name == "m19").unwrap();
    let mut m = m19.default.clone();
    m[12] = 0.25;
    vm.set_uniform(m19.slot as usize, &m);
    vm.run_update(&prog, &Frame { dt: 0.02, ..Default::default() });
    vm.run_shade(&prog, &Frame::default(), &Led::default())
}

#[test]
fn the_host_vm_is_wide() {
    assert_eq!(MAX_STATE, 512);
    assert_eq!(MAX_UNIFORM_SLOTS, 512);
}

#[test]
fn a_c6_target_refuses_past_128_slots_and_names_the_limit() {
    let e = compile(&wide_src()).err().expect("too many for a C6");
    assert!(e[0].msg.contains("128 uniform slots"), "{:?}", e[0].msg);
    let state_only = "state float a[100];\nstate float b[100];\nvoid update() { a[0] = 1.0; b[0] = 1.0; }\nvec3 shade(Led led) { return vec3(a[0]); }\n";
    let e = compile(state_only).err().expect("too much state for a C6");
    assert!(e[0].msg.contains("128 state slots"), "{:?}", e[0].msg);
    assert!(compile_with(state_only, &wide_opts(true)).is_ok());
}

#[test]
fn a_wide_effect_is_format_3_and_renders_the_same_optimized_or_not() {
    let mut out = Vec::new();
    for optimize in [false, true] {
        let c = compile_with(&wide_src(), &wide_opts(optimize)).unwrap_or_else(|d| panic!("{d:?}"));
        assert_eq!(c.fxb[4], FXB_FORMAT_WIDE);
        let p = Program::parse(&c.fxb).unwrap();
        assert!(p.n_uniform_slots > 255 && p.n_state > 255, "{} {}", p.n_uniform_slots, p.n_state);
        assert!(c.uniforms.iter().any(|u| u.slot > 255));
        let dis = disassemble(&c.fxb);
        assert!(dis.contains("_W "), "uses the wide opcodes:\n{dis}");
        out.push(render(&c));
    }
    assert_eq!(out[0], out[1], "optimizer preserves output");
    // a = arr[7] = 0.14, b = arr[10] = 0.2 (x col.g 0.5), last = 0.25 + 0.25.
    let (r, g, b) = out[0];
    let near = |got: u8, want: f32| (got as f32 - want * 255.0).abs() <= 2.0;
    assert!(near(r, 0.14) && near(g, 0.1) && near(b, 0.5), "{:?}", out[0]);
}

#[test]
fn an_effect_that_fits_compiles_byte_identically_for_either_target() {
    let src = "uniform vec3 c = 1.0, 0.0, 0.5;\nstate float t;\nvoid update() { t = t + dt; }\nvec3 shade(Led led) { return c * fract(t); }\n";
    let c6 = compile(src).unwrap();
    let wide = compile_with(src, &wide_opts(true)).unwrap();
    assert_eq!(c6.fxb, wide.fxb);
    assert!(c6.fxb[4] < FXB_FORMAT_WIDE);
}

#[test]
fn shared_state_must_stay_in_the_first_255_slots() {
    let src = "state float pad[200];\nstate float pad2[60];\nshared state float phase;\nvoid update() { phase = phase + dt; pad[0] = 1.0; pad2[0] = 1.0; }\nvec3 shade(Led led) { return vec3(phase); }\n";
    let e = compile_with(src, &wide_opts(true)).err().expect("shared state past 255");
    assert!(e[0].msg.contains("shared state"), "{:?}", e[0].msg);
}
