//! Host tests for the effects VM: hand-assembled `.fxb` → expected LED colors.

use ledmapper_fx_vm::*;

/// Minimal `.fxb` assembler for tests.
fn fxb(n_state: u8, n_uniform_slots: u8, update: u16, shade: u16, consts: &[f32], code: &[u8]) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&MAGIC);
    b.push(1); // version
    b.push(0); // flags
    b.push(n_state);
    b.push(n_uniform_slots);
    b.extend_from_slice(&0u16.to_le_bytes()); // manifest_len
    b.extend_from_slice(&(consts.len() as u16).to_le_bytes());
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&update.to_le_bytes());
    b.extend_from_slice(&shade.to_le_bytes());
    for c in consts {
        b.extend_from_slice(&c.to_le_bytes());
    }
    b.extend_from_slice(code);
    b
}

/// Like [`fxb`] but with a trailing buffer descriptor table (FLAG_BUFFERS). Each
/// entry is (kind, elem, comp, w, h): kind 0 = LED-arity buffer, 1 = WxH 2D
/// texture; `comp` is the packed component precision (see fx_vm::comp).
fn fxb_buffers(
    n_state: u8,
    n_uniform_slots: u8,
    update: u16,
    shade: u16,
    consts: &[f32],
    code: &[u8],
    buffers: &[(u8, u8, u8, u16, u16)],
) -> Vec<u8> {
    let mut b = Vec::new();
    b.extend_from_slice(&MAGIC);
    b.push(1); // version
    b.push(FLAG_BUFFERS);
    b.push(n_state);
    b.push(n_uniform_slots);
    b.extend_from_slice(&0u16.to_le_bytes()); // manifest_len
    b.extend_from_slice(&(consts.len() as u16).to_le_bytes());
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&update.to_le_bytes());
    b.extend_from_slice(&shade.to_le_bytes());
    for c in consts {
        b.extend_from_slice(&c.to_le_bytes());
    }
    b.extend_from_slice(code);
    b.push(buffers.len() as u8);
    for &(kind, elem, comp, w, h) in buffers {
        b.push(kind);
        b.push(elem);
        b.push(comp);
        b.extend_from_slice(&w.to_le_bytes());
        b.extend_from_slice(&h.to_le_bytes());
    }
    b
}

#[test]
fn texture_rgba_written_into_arena_is_sampled() {
    // The offline video preview (FUG-39) writes a full-res RGBA frame straight
    // into a texture's arena region (wasm FxPreview::set_texture), which shade()
    // then reads via sample(). This locks in the contract that binding sample()
    // depends on: buf_base/arena_bytes line up with SampleTex's byte indexing,
    // and the RGBA->packed->sample conversion round-trips. One vec3 F32 texture,
    // 2x1, no other buffers.
    //
    // shade: return sample(tex0, led.uv)
    #[rustfmt::skip]
    let code = [
        Op::LoadCtx as u8, C_LED_UV, // push led.uv (u, v)
        Op::SampleTex as u8, 0,      // pop uv -> push 3 (bilinear, edge-clamped)
        Op::Ret as u8, 3,
    ];
    let buf = fxb_buffers(0, 0, NO_ENTRY, 0, &[], &code, &[(1, 3, comp::F32, 2, 1)]);
    let prog = Program::parse(&buf).expect("parse");

    // Texel 0 = red, texel 1 = green — written exactly as set_texture does now:
    // each RGBA channel /255, packed at the texture's precision (F32) into the
    // byte-addressed arena at buf_base + texel*elem_bytes + k*comp_bytes.
    let led_count = 4usize;
    let rgba: [u8; 8] = [255, 0, 0, 255, /* */ 0, 255, 0, 255];
    let mut arena = vec![0u8; prog.arena_bytes(led_count)];
    let base = prog.buf_base(0, led_count);
    assert_eq!(prog.arena_bytes(led_count), 6 * 4, "2 texels * vec3 * 4 B (f32), led_count-independent");
    let d = prog.buf_desc(0).unwrap();
    let (eb, cb) = (d.elem_bytes(), comp_bytes(d.comp));
    for t in 0..2 {
        for k in 0..3 {
            let o = base + t * eb + k * cb;
            comp_store_num(d.comp, rgba[t * 4 + k] as f32 / 255.0, &mut arena[o..o + cb]);
        }
    }

    let mut vm = Vm::new();
    vm.set_arena(&mut arena);
    let frame = Frame { led_count: led_count as u32, ..Default::default() };
    let mut sample = |u: f32, v: f32| vm.run_shade(&prog, &frame, &Led { uv: [u, v], ..Default::default() });
    assert_eq!(sample(0.0, 0.0), (255, 0, 0), "u=0 samples texel 0 (red)");
    assert_eq!(sample(1.0, 0.0), (0, 255, 0), "u=1 samples texel 1 (green)");
    // Midpoint bilinearly blends the two texels (red+green -> ~half each).
    let (r, g, b) = sample(0.5, 0.0);
    assert!((r as i32 - 127).abs() <= 1 && (g as i32 - 127).abs() <= 1 && b == 0, "mid blend {r},{g},{b}");
}

#[test]
fn parses_and_shades_uniform_const_ctx() {
    // shade: return vec3(uniform0, const0(=0.5), led.pos.x)
    #[rustfmt::skip]
    let code = [
        Op::LoadUniform as u8, 0, 1,      // push uniforms[0]
        Op::PushConst as u8, 0, 0,        // push consts[0] = 0.5
        Op::LoadCtx as u8, C_LED_POS,     // push led.pos (3)
        Op::Swizzle as u8, 3, 1, 0,       // -> .x
        Op::Ret as u8, 3,
    ];
    let buf = fxb(0, 1, NO_ENTRY, 0, &[0.5], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    vm.set_uniform(0, &[0.8]);
    let frame = Frame { led_count: 10, ..Default::default() };
    let led = Led { pos: [0.4, 0.1, 0.2], idx: 0, ..Default::default() };
    let (r, g, b) = vm.run_shade(&prog, &frame, &led);
    assert_eq!(r, 204); // 0.8 * 255
    assert_eq!(g, 127); // 0.5 * 255 -> 127 (trunc)
    assert_eq!(b, 102); // 0.4 * 255
}

#[test]
fn update_state_and_shade_reads_it() {
    // state phase; update: phase = phase + 0.25 ; shade: return vec3(phase,0,0)
    #[rustfmt::skip]
    let update = [
        Op::LoadState as u8, 0, 1,        // phase
        Op::PushConst as u8, 0, 0,        // 0.25
        Op::Add as u8, 1,
        Op::StoreState as u8, 0, 1,
        Op::Ret as u8, 0,
    ];
    let shade_off = update.len();
    #[rustfmt::skip]
    let shade = [
        Op::LoadState as u8, 0, 1,        // phase
        Op::PushConst as u8, 1, 0,        // 0.0
        Op::PushConst as u8, 1, 0,        // 0.0
        Op::Ret as u8, 3,
    ];
    let mut code = Vec::new();
    code.extend_from_slice(&update);
    code.extend_from_slice(&shade);
    let buf = fxb(1, 0, 0, shade_off as u16, &[0.25, 0.0], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led::default();
    // two frames -> phase = 0.5
    vm.run_update(&prog, &frame);
    vm.run_update(&prog, &frame);
    let (r, _g, _b) = vm.run_shade(&prog, &frame, &led);
    assert_eq!(r, 127); // 0.5 * 255
}

#[test]
fn indexed_state_store_load_and_clamp() {
    // update: xs[0]=0.2, xs[1]=0.7, xs[2]=0.3 (dynamic StoreStateIdx over an
    // int index built via F2I). shade: return vec3(xs[int(led.idx)], 0, 0).
    // consts: [0]=0.0 [1]=1.0 [2]=2.0 [3]=0.2 [4]=0.7 [5]=0.3
    let write = |ci: u8, cv: u8| {
        [
            Op::PushConst as u8, ci, 0,  // index (float)
            Op::F2I as u8,               // -> int
            Op::PushConst as u8, cv, 0,  // value
            Op::StoreStateIdx as u8, 0, 1, 0, 1, 3, // base,stride,off,n,count
        ]
    };
    let mut update = Vec::new();
    update.extend_from_slice(&write(0, 3));
    update.extend_from_slice(&write(1, 4));
    update.extend_from_slice(&write(2, 5));
    update.extend_from_slice(&[Op::Ret as u8, 0]);
    let shade_off = update.len();
    #[rustfmt::skip]
    let shade = [
        Op::LoadCtx as u8, C_LED_IDX,          // float led.idx
        Op::F2I as u8,                         // -> int index
        Op::LoadStateIdx as u8, 0, 1, 0, 1, 3, // xs[idx] (clamped to 0..2)
        Op::PushConst as u8, 0, 0,             // 0.0
        Op::PushConst as u8, 0, 0,             // 0.0
        Op::Ret as u8, 3,
    ];
    let mut code = update.clone();
    code.extend_from_slice(&shade);
    let buf = fxb(3, 0, 0, shade_off as u16, &[0.0, 1.0, 2.0, 0.2, 0.7, 0.3], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    vm.run_update(&prog, &frame);
    // idx 1 -> xs[1] = 0.7
    assert_eq!(vm.run_shade(&prog, &frame, &Led { idx: 1, ..Default::default() }).0, 178);
    // idx 0 -> xs[0] = 0.2
    assert_eq!(vm.run_shade(&prog, &frame, &Led { idx: 0, ..Default::default() }).0, 51);
    // idx 9 (out of range) clamps to the last element xs[2] = 0.3
    assert_eq!(vm.run_shade(&prog, &frame, &Led { idx: 9, ..Default::default() }).0, 76);
}

#[test]
fn math_and_palette() {
    // shade: return palette(2 /*rainbow*/, fract(led.pos.x))
    #[rustfmt::skip]
    let code = [
        Op::LoadCtx as u8, C_LED_POS,
        Op::Swizzle as u8, 3, 1, 0,        // .x
        Op::UnMath as u8, F_FRACT, 1,
        Op::Palette as u8, 2,              // rainbow -> vec3
        Op::Ret as u8, 3,
    ];
    let buf = fxb(0, 0, NO_ENTRY, 0, &[], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    // t=0 rainbow (hsv h=0) => pure red
    let led = Led { pos: [0.0, 0.0, 0.0], ..Default::default() };
    let (r, g, b) = vm.run_shade(&prog, &frame, &led);
    assert!(r > 200 && g < 40 && b < 40, "expected red, got {r},{g},{b}");
}

#[test]
fn branch_control_flow() {
    // shade: if (uniform0 > 0.5) return vec3(1,0,0); else return vec3(0,1,0);
    // layout: [cmp/br][red ret][green ret]
    // We compute the branch offsets by hand.
    #[rustfmt::skip]
    let red = [
        Op::PushConst as u8, 0, 0, // 1.0
        Op::PushConst as u8, 1, 0, // 0.0
        Op::PushConst as u8, 1, 0, // 0.0
        Op::Ret as u8, 3,
    ];
    #[rustfmt::skip]
    let green = [
        Op::PushConst as u8, 1, 0, // 0.0
        Op::PushConst as u8, 0, 0, // 1.0
        Op::PushConst as u8, 1, 0, // 0.0
        Op::Ret as u8, 3,
    ];
    // prologue: load u0, push 0.5, Cmp gt -> bool; BrFalse -> green
    let prologue_len = 3 + 3 + 2 + 3; // LoadUniform(3) PushConst(3) Cmp(2) BrFalse(3)
    let br_to_green = red.len() as i16; // after BrFalse, skip `red` to reach green
    #[rustfmt::skip]
    let mut code = vec![
        Op::LoadUniform as u8, 0, 1,
        Op::PushConst as u8, 2, 0,     // 0.5
        Op::Cmp as u8, 2,              // gt
        Op::BrFalse as u8,
    ];
    code.extend_from_slice(&br_to_green.to_le_bytes());
    assert_eq!(code.len(), prologue_len);
    code.extend_from_slice(&red);
    code.extend_from_slice(&green);
    let buf = fxb(0, 1, NO_ENTRY, 0, &[1.0, 0.0, 0.5], &code);
    let prog = Program::parse(&buf).expect("parse");
    let frame = Frame::default();
    let led = Led::default();

    let mut vm = Vm::new();
    vm.set_uniform(0, &[0.9]); // > 0.5 -> red
    assert_eq!(vm.run_shade(&prog, &frame, &led), (255, 0, 0));

    vm.set_uniform(0, &[0.1]); // <= 0.5 -> green
    assert_eq!(vm.run_shade(&prog, &frame, &led), (0, 255, 0));
}

#[test]
fn budget_trips_on_pathological_loop() {
    // shade: `for (;;) {}` — an unconditional back-branch with no exit. Layout:
    //   [0] Jmp -3   (rel is applied AFTER reading the 2 offset bytes at pc=1..3,
    //                 so pc=3 + (-3) = 0: an infinite self-loop)
    // The VM must trip the instruction budget deterministically rather than hang.
    #[rustfmt::skip]
    let mut code = vec![Op::Jmp as u8];
    code.extend_from_slice(&(-3i16).to_le_bytes());
    let buf = fxb(0, 0, NO_ENTRY, 0, &[], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led::default();

    // A tiny budget trips fast and deterministically.
    let (rgb, outcome) = vm.run_shade_bounded(&prog, &frame, &led, &Budget::instructions(1000));
    assert_eq!(outcome, Outcome::Budget, "runaway loop must exhaust the budget");
    assert!(outcome.timed_out());
    assert_eq!(rgb, (0, 0, 0), "a cancelled shade yields black");

    // Determinism: the same program + budget always stops the same way. And a
    // 10x budget still trips (the loop never exits on its own).
    let (_r2, o2) = vm.run_shade_bounded(&prog, &frame, &led, &Budget::instructions(1000));
    assert_eq!(o2, Outcome::Budget);
    let (_r3, o3) = vm.run_shade_bounded(&prog, &frame, &led, &Budget::instructions(10_000));
    assert_eq!(o3, Outcome::Budget);
}

#[test]
fn budget_leaves_normal_programs_untouched() {
    // A normal, short shade completes well under the budget → Outcome::Ok.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, // 1.0
        Op::PushConst as u8, 1, 0, // 0.0
        Op::PushConst as u8, 1, 0, // 0.0
        Op::Ret as u8, 3,
    ];
    let buf = fxb(0, 0, NO_ENTRY, 0, &[1.0, 0.0], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led::default();
    let (rgb, outcome) = vm.run_shade_bounded(&prog, &frame, &led, &Budget::instructions(1000));
    assert_eq!(outcome, Outcome::Ok);
    assert_eq!(rgb, (255, 0, 0));
}

#[test]
fn deadline_flag_cancels_execution() {
    // Same infinite loop, but here a pre-raised wall-time deadline flag (as a
    // hardware timer would set) cancels it → Outcome::Timeout.
    use core::sync::atomic::AtomicBool;
    #[rustfmt::skip]
    let mut code = vec![Op::Jmp as u8];
    code.extend_from_slice(&(-3i16).to_le_bytes());
    let buf = fxb(0, 0, NO_ENTRY, 0, &[], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led::default();

    let flag = AtomicBool::new(true); // deadline already passed
    let budget = Budget { instructions: 1_000_000, deadline: Some(&flag as *const _) };
    let (_rgb, outcome) = vm.run_shade_bounded(&prog, &frame, &led, &budget);
    assert_eq!(outcome, Outcome::Timeout, "raised deadline flag must cancel");
}

#[test]
fn rejects_bad_magic() {
    let mut buf = fxb(0, 0, NO_ENTRY, 0, &[], &[Op::Ret as u8, 0]);
    buf[0] = b'X';
    assert!(matches!(Program::parse(&buf), Err(ParseErr::BadMagic)));
}

#[test]
fn counters_report_instr_and_stack_high_water() {
    // shade: push led.pos(3), swizzle to .x, then build vec3(x, const0, x) and
    // return. Exercises a handful of ops so the instruction count is a stable,
    // hand-countable number and the stack rises above the 3-slot return.
    #[rustfmt::skip]
    let code = [
        Op::LoadCtx as u8, C_LED_POS,     // +3   (sp: 0 -> 3)
        Op::PushConst as u8, 0, 0,        // +1   (sp: 3 -> 4)  const0 = 0.25
        Op::LoadCtx as u8, C_LED_POS,     // +3   (sp: 4 -> 7)  high-water here
        Op::Swizzle as u8, 3, 1, 0,       // 7 -> 5 (.x of the last vec3)
        Op::Ret as u8, 3,                 // return top 3
    ];
    let buf = fxb(0, 0, NO_ENTRY, 0, &[0.25], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led { pos: [0.5, 0.1, 0.2], ..Default::default() };
    let (_rgb, outcome, c) =
        vm.run_shade_counted(&prog, &frame, &led, &Budget::default());
    assert_eq!(outcome, Outcome::Ok);
    // 5 opcodes retired (LoadCtx, PushConst, LoadCtx, Swizzle, Ret).
    assert_eq!(c.instrs, 5);
    // High-water is the 7 slots pushed before the swizzle collapses them.
    assert_eq!(c.stack_max, 7);
}

#[test]
fn counters_count_budget_exhaustion() {
    // An infinite Jmp loop trips the instruction budget; the counter reports as
    // many opcodes as the budget allowed (the Jmp executed budget times).
    #[rustfmt::skip]
    let mut code = vec![Op::Jmp as u8];
    code.extend_from_slice(&(-3i16).to_le_bytes());
    let buf = fxb(0, 0, NO_ENTRY, 0, &[], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let (_rgb, outcome, c) =
        vm.run_shade_counted(&prog, &Frame::default(), &Led::default(), &Budget::instructions(50));
    assert_eq!(outcome, Outcome::Budget);
    assert_eq!(c.instrs, 50, "every budgeted opcode is counted before the cap");
}

#[test]
fn update_counted_reports_counters() {
    // update: state[0] += 0.25 (LoadState, PushConst, Add, StoreState, Ret) = 5 ops.
    #[rustfmt::skip]
    let update = [
        Op::LoadState as u8, 0, 1,
        Op::PushConst as u8, 0, 0,
        Op::Add as u8, 1,
        Op::StoreState as u8, 0, 1,
        Op::Ret as u8, 0,
    ];
    let buf = fxb(1, 0, 0, NO_ENTRY, &[0.25], &update);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let (outcome, c) = vm.run_update_counted(&prog, &Frame::default(), &Budget::default());
    assert_eq!(outcome, Outcome::Ok);
    assert_eq!(c.instrs, 5);
    assert!(vm.state[0] > 0.24 && vm.state[0] < 0.26);
}

// --- reduced-precision fixed-point / transcendentals (FUG-10) ----------------

/// Push a raw fixed-point word (its i32 bits) onto the const pool. `.fxb` consts
/// are stored as raw 32-bit words the VM reads back with `to_bits()`, so a
/// scaled-integer value rides in as `f32::from_bits`.
fn fx_const(raw: i32) -> f32 {
    f32::from_bits(raw as u32)
}

/// Run a scalar-producing program and return its first output channel (0..255).
/// The `code` must push exactly ONE float in [0,1] then two zeros and `Ret 3`.
fn run_scalar(consts: &[f32], code: &[u8]) -> u8 {
    let buf = fxb(0, 0, NO_ENTRY, 0, consts, code);
    let prog = Program::parse(&buf).expect("parse");
    Vm::new().run_shade(&prog, &Frame::default(), &Led::default()).0
}

#[test]
fn fixed16_sin_cos_match_f32() {
    // sin/cos in Q1.14, angle in turns. Check a few angles against a soft-float
    // reference through the 8-bit output channel (tolerance ±2 codes).
    for &(turn, want) in &[
        (0.0f32, 0.0f32),   // sin 0
        (0.25, 1.0),        // sin 90° = 1
        (0.125, 0.70710677), // sin 45°
    ] {
        let raw = (turn * (1 << 14) as f32) as i32;
        #[rustfmt::skip]
        let code = [
            Op::PushConst as u8, 0, 0,   // angle (Q1.14 turns)
            Op::SinFix as u8, 14,
            Op::FixToF as u8, 14,        // -> float in [-1,1]
            Op::PushConst as u8, 1, 0,   // 0.0
            Op::PushConst as u8, 1, 0,   // 0.0
            Op::Ret as u8, 3,
        ];
        let got = run_scalar(&[fx_const(raw), 0.0], &code);
        let expect = (want.clamp(0.0, 1.0) * 255.0) as i32;
        assert!((got as i32 - expect).abs() <= 2, "sin({turn} turn): got {got}, want ~{expect}");
    }
    // cos(0) = 1.0 -> 255.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0,
        Op::CosFix as u8, 14,
        Op::FixToF as u8, 14,
        Op::PushConst as u8, 0, 0,
        Op::PushConst as u8, 0, 0,
        Op::Ret as u8, 3,
    ];
    let got = run_scalar(&[fx_const(0)], &code);
    assert!((got as i32 - 255).abs() <= 2, "cos(0): got {got}");
}

#[test]
fn fixed8_sin_coarser_but_correct() {
    // Same sin(90°)=1 in Q1.6 (frac=6). Coarser quantization, wider tolerance.
    let raw = (0.25f32 * (1 << 6) as f32) as i32; // 0.25 turn in Q1.6
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0,
        Op::SinFix as u8, 6,
        Op::FixToF as u8, 6,
        Op::PushConst as u8, 1, 0,
        Op::PushConst as u8, 1, 0,
        Op::Ret as u8, 3,
    ];
    let got = run_scalar(&[fx_const(raw), 0.0], &code);
    assert!((got as i32 - 255).abs() <= 6, "fixed8 sin(90°): got {got}");
}

#[test]
fn exp_fix_decay_and_saturation() {
    // exp(0) = 1.0 -> 255; exp(-1) = 0.3679 -> ~93; exp(1) saturates (>= +2) -> 255.
    let one = (1 << 14) as f32;
    for &(x, want) in &[(0.0f32, 1.0f32), (-1.0, 0.36787945)] {
        let raw = (x * one) as i32;
        #[rustfmt::skip]
        let code = [
            Op::PushConst as u8, 0, 0,
            Op::ExpFix as u8, 14,
            Op::FixToF as u8, 14,
            Op::PushConst as u8, 1, 0,
            Op::PushConst as u8, 1, 0,
            Op::Ret as u8, 3,
        ];
        let got = run_scalar(&[fx_const(raw), 0.0], &code);
        let expect = (want.clamp(0.0, 1.0) * 255.0) as i32;
        assert!((got as i32 - expect).abs() <= 3, "exp({x}): got {got}, want ~{expect}");
    }
}

#[test]
fn mul_fix_n_and_rescale() {
    // Q1.14: 0.5 * 1.5 = 0.75 -> 191. Then rescale that Q1.14 down to Q1.6 and
    // back up, confirming FixRescale round-trips through the narrower format.
    let one14 = (1i32 << 14) as f32;
    let half = (0.5 * one14) as i32;
    let onefive = (1.5 * one14) as i32;
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0,   // 0.5  (Q1.14)
        Op::PushConst as u8, 1, 0,   // 1.5  (Q1.14)
        Op::MulFixN as u8, 14,       // -> 0.75 (Q1.14)
        Op::FixRescale as u8, (-8i8) as u8, // Q1.14 -> Q1.6 (>>8)
        Op::FixRescale as u8, 8u8,          // Q1.6 -> Q1.14 (<<8)
        Op::FixToF as u8, 14,        // -> 0.75 float
        Op::PushConst as u8, 2, 0,   // 0.0
        Op::PushConst as u8, 2, 0,
        Op::Ret as u8, 3,
    ];
    let got = run_scalar(&[fx_const(half), fx_const(onefive), 0.0], &code);
    // 0.75 * 255 = 191 (round-trip through Q1.6 keeps it within a code or two).
    assert!((got as i32 - 191).abs() <= 3, "0.5*1.5 via Q1.14: got {got}");
}

// --- packed narrow storage helpers (FUG-10) ----------------------------------

#[test]
fn comp_pack_unpack_round_trips() {
    let mut b = [0u8; 4];
    // Raw fixed8: the Q1.6 scaled-int stack word survives 1-byte storage.
    comp_store(comp::FIX8, f32::from_bits(32u32), &mut b); // 0.5 in Q1.6 = 32
    assert_eq!(b[0], 32);
    assert_eq!(comp_load(comp::FIX8, &b).to_bits() as i32, 32);
    // Raw fixed16: 0.5 in Q1.14 = 8192, stored little-endian in 2 bytes.
    comp_store(comp::FIX16, f32::from_bits(8192u32), &mut b);
    assert_eq!(i16::from_le_bytes([b[0], b[1]]), 8192);
    assert_eq!(comp_load(comp::FIX16, &b).to_bits() as i32, 8192);
    // Float-presenting FIX8F: 0.75 quantizes to 48 and dequantizes back.
    comp_store_num(comp::FIX8F, 0.75, &mut b);
    assert_eq!(b[0] as i8, 48);
    assert!((comp_load_num(comp::FIX8F, &b) - 0.75).abs() < 1e-6);
    // Narrow int clamps out-of-range instead of wrapping wildly.
    comp_store(comp::I8, f32::from_bits(999i32 as u32), &mut b);
    assert_eq!(b[0] as i8, 127);
    comp_store(comp::I16, f32::from_bits(-40000i32 as u32), &mut b);
    assert_eq!(i16::from_le_bytes([b[0], b[1]]), i16::MIN);
    // f32 stays exact; widths are as declared.
    comp_store(comp::F32, 0.3, &mut b);
    assert!((comp_load(comp::F32, &b) - 0.3).abs() < 1e-6);
    assert_eq!((comp_bytes(comp::F32), comp_bytes(comp::FIX16), comp_bytes(comp::FIX8)), (4, 2, 1));
}

#[test]
fn lut_sin_cos_match_libm_within_tolerance() {
    // The flash-LUT sinf/cosf must track the real trig closely enough to be
    // invisible on 8-bit LEDs (< ~1/255). Sweep a few periods, incl. negatives.
    let mut max_err = 0.0f32;
    let mut x = -20.0f32;
    while x < 20.0 {
        max_err = max_err.max((sinf(x) - x.sin()).abs());
        max_err = max_err.max((cosf(x) - x.cos()).abs());
        x += 0.001;
    }
    assert!(max_err < 2.0e-3, "LUT trig error {max_err} too large");
}

#[test]
fn integer_hash_uniform_and_no_fixed_point() {
    // No soft-float sin, no 0->0 fixed point, output in [0,1), roughly uniform.
    assert!(hash1(0.0) > 0.0, "hash(0) must not be a fixed point");
    let mut buckets = [0u32; 10];
    let mut i = 0;
    while i < 10_000 {
        let h = hash1(i as f32 * 0.123 - 500.0);
        assert!((0.0..1.0).contains(&h), "hash out of range: {h}");
        buckets[((h * 10.0) as usize).min(9)] += 1;
        i += 1;
    }
    for b in buckets {
        assert!(b > 700 && b < 1300, "hash decile non-uniform: {b}");
    }
    // hash3 in range and sensitive to each argument.
    assert!((0.0..1.0).contains(&hash3(0.5, 0.25, 0.75)));
    assert!(hash3(1.0, 2.0, 3.0) != hash3(1.0, 2.0, 4.0));
    assert!(hash3(1.0, 2.0, 3.0) != hash3(2.0, 1.0, 3.0));
}

// --- FUG-122: fixed/int variants of the vector/transcendental/colour/I/O ops --
//
// These hand-assembled programs exercise each new opcode. Where a program's
// result is a fixed value we convert it back to float (Fix2F, Q16.16) before the
// float Ret so the shade RGB reflects the number; the RetRgb8/RetRgbFix and
// LoadCtxFix tests exercise the strictly-integer I/O path directly.

const F16: u8 = 16; // Q16.16 frac operand

/// Run a shade program returning its (r,g,b).
fn shade(code: &[u8], consts: &[f32], led: Led, frame: Frame) -> Rgb {
    let buf = fxb(0, 0, NO_ENTRY, 0, consts, code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    vm.run_shade(&prog, &frame, &led)
}

#[test]
fn sqrt_fix_matches_float() {
    // sqrt(0.25) = 0.5 -> R = 127. Build 0.25 as Q16.16, SqrtFix, back to float.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0,   // 0.25 (float)
        Op::F2Fix as u8,             // -> Q16.16 0.25
        Op::SqrtFix as u8, F16,      // -> Q16.16 0.5
        Op::Fix2F as u8,             // -> 0.5 float
        Op::Swizzle as u8, 1, 3, 0, 0, 0, // broadcast to vec3
        Op::Ret as u8, 3,
    ];
    let (r, g, b) = shade(&code, &[0.25], Led::default(), Frame::default());
    assert_eq!((r, g, b), (127, 127, 127));
}

#[test]
fn length_fix_matches_float() {
    // |(0.6, 0.8, 0)| = 1.0 -> R = 255.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // 0.6
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 0.8
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8, // 0.0
        Op::LengthFix as u8, F16, 3,                // -> Q16.16 1.0
        Op::Fix2F as u8,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    let (r, _, _) = shade(&code, &[0.6, 0.8, 0.0], Led::default(), Frame::default());
    assert!((r as i32 - 255).abs() <= 1, "|(0.6,0.8,0)|=1 -> ~255, got {r}");
}

#[test]
fn dot_and_distance_fix() {
    // dot((0.5,0,0),(0.5,0,0)) = 0.25 -> 63 ; distance((0.6,0,0),(0,0.8,0)) = 1.0.
    #[rustfmt::skip]
    let dot = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // 0.5
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 0
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 0
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // 0.5
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 0
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 0
        Op::DotFix as u8, F16, 3,
        Op::Fix2F as u8,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    assert_eq!(shade(&dot, &[0.5, 0.0], Led::default(), Frame::default()).0, 63);

    #[rustfmt::skip]
    let dist = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // a=(0.6,0,0)
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8,
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8,
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8, // b=(0,0.8,0)
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8,
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8,
        Op::DistanceFix as u8, F16, 3,
        Op::Fix2F as u8,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    let dr = shade(&dist, &[0.6, 0.8, 0.0], Led::default(), Frame::default()).0;
    assert!((dr as i32 - 255).abs() <= 1, "distance=1 -> ~255, got {dr}");
}

#[test]
fn normalize_fix_unit_length() {
    // normalize((3,4,0)).x = 0.6 -> 153. Uses Q16.16 range (values > 1).
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // 3
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // 4
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8, // 0
        Op::NormalizeFix as u8, F16, 3,
        Op::Swizzle as u8, 3, 1, 0,   // take .x
        Op::Fix2F as u8,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    let (r, _, _) = shade(&code, &[3.0, 4.0, 0.0], Led::default(), Frame::default());
    assert!((r as i32 - 153).abs() <= 1, "normalize .x = 0.6 -> ~153, got {r}");
}

#[test]
fn hsv2rgb_fix_red() {
    // hsv(h=0, s=1, v=1) = pure red, via the strictly-integer path + RetRgbFix.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // h=0
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // s=1
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // v=1
        Op::Hsv2RgbFix as u8, F16,
        Op::RetRgbFix as u8, F16,
    ];
    assert_eq!(shade(&code, &[0.0, 1.0], Led::default(), Frame::default()), (255, 0, 0));
}

#[test]
fn palette_fix_rainbow_t0_is_red() {
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // t=0
        Op::PaletteFix as u8, 2, F16,               // rainbow
        Op::RetRgbFix as u8, F16,
    ];
    assert_eq!(shade(&code, &[0.0], Led::default(), Frame::default()), (255, 0, 0));
}

#[test]
fn atan2_fix_quarter_turn() {
    // atan2(1, 0) = 0.25 turn -> 0.25 * 255 = 63.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // y = 1
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // x = 0
        Op::Atan2Fix as u8, F16,
        Op::Fix2F as u8,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    let (r, _, _) = shade(&code, &[1.0, 0.0], Led::default(), Frame::default());
    assert!((r as i32 - 63).abs() <= 2, "atan2(1,0)=0.25turn -> ~63, got {r}");
}

#[test]
fn tan_log_pow_fix_smoke() {
    // tan(0.125 turn) = tan(45deg) = 1.0.
    #[rustfmt::skip]
    let tan = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // 0.125 turn
        Op::TanFix as u8, F16,
        Op::Fix2F as u8, Op::Swizzle as u8, 1, 3, 0, 0, 0, Op::Ret as u8, 3,
    ];
    let (r, _, _) = shade(&tan, &[0.125], Led::default(), Frame::default());
    assert!((r as i32 - 255).abs() <= 3, "tan(45deg)=1 -> ~255, got {r}");

    // pow(0.5, 2) = 0.25 -> 63.
    #[rustfmt::skip]
    let pow = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // base 0.5
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8, // exp 2
        Op::PowFix as u8, F16,
        Op::Fix2F as u8, Op::Swizzle as u8, 1, 3, 0, 0, 0, Op::Ret as u8, 3,
    ];
    let (r, _, _) = shade(&pow, &[0.5, 2.0], Led::default(), Frame::default());
    assert!((r as i32 - 63).abs() <= 4, "pow(0.5,2)=0.25 -> ~63, got {r}");
}

#[test]
fn ret_rgb8_direct() {
    // int channels 255, 0, 128 -> RGB directly (float-free output).
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2I as u8, // 255
        Op::PushConst as u8, 1, 0, Op::F2I as u8, // 0
        Op::PushConst as u8, 2, 0, Op::F2I as u8, // 128
        Op::RetRgb8 as u8,
    ];
    assert_eq!(shade(&code, &[255.0, 0.0, 128.0], Led::default(), Frame::default()), (255, 0, 128));
}

#[test]
fn ret_rgb_fix_scales() {
    // Q16.16 channels 1.0, 0.5, 0.25 -> 255, 127, 63.
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8,
        Op::PushConst as u8, 1, 0, Op::F2Fix as u8,
        Op::PushConst as u8, 2, 0, Op::F2Fix as u8,
        Op::RetRgbFix as u8, F16,
    ];
    assert_eq!(shade(&code, &[1.0, 0.5, 0.25], Led::default(), Frame::default()), (255, 127, 63));
}

#[test]
fn load_ctx_fix_reads_cache_and_rescales() {
    // led.pos.x cached as Q16.16 0.5 -> loaded as Q16.16 (frac 16) then Q1.14
    // (frac 14) both yield 0.5 after FixToF; proves the cache read + rescale.
    let led = Led { pos_fix: [(0.5 * 65536.0) as i32, 0, 0], ..Default::default() };

    #[rustfmt::skip]
    let q16 = [
        Op::LoadCtxFix as u8, C_LED_POS, 0, F16, // pos.x as Q16.16
        Op::FixToF as u8, F16,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    assert_eq!(shade(&q16, &[], led, Frame::default()).0, 127);

    #[rustfmt::skip]
    let q14 = [
        Op::LoadCtxFix as u8, C_LED_POS, 0, 14, // pos.x rescaled to Q1.14
        Op::FixToF as u8, 14,
        Op::Swizzle as u8, 1, 3, 0, 0, 0,
        Op::Ret as u8, 3,
    ];
    assert_eq!(shade(&q14, &[], led, Frame::default()).0, 127);
}

#[test]
fn all_fixed_shade_has_no_float_boundary() {
    // A shade() written end-to-end in fixed: read led.pos.x from the fixed cache,
    // hue = pos.x, hsv->rgb, output — no LoadCtx/Ret float epilogue anywhere.
    let led = Led { pos_fix: [(0.0 * 65536.0) as i32, 0, 0], ..Default::default() };
    #[rustfmt::skip]
    let code = [
        Op::LoadCtxFix as u8, C_LED_POS, 0, F16, // h = pos.x (0)
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // s = 1
        Op::PushConst as u8, 0, 0, Op::F2Fix as u8, // v = 1
        Op::Hsv2RgbFix as u8, F16,
        Op::RetRgbFix as u8, F16,
    ];
    assert_eq!(shade(&code, &[1.0], led, Frame::default()), (255, 0, 0));
}

// --- FUG-122: opcode-coverage audit ------------------------------------------
//
// The issue asks us to be "extremely diligent in ensuring that all supported fx
// VM opcodes have a variant that operates strictly on fixed/integer." This test
// classifies EVERY `Op` into one of four buckets via an exhaustive match, so a
// newly-added opcode fails to compile until it is deliberately classified:
//
//   IntFixedNative  — the op reads/writes the raw scaled-integer slot word; no
//                     soft-float ever runs (the integer/fixed ISA itself).
//   TypeAgnostic    — moves/branches on raw slots regardless of type (stack &
//                     control flow, packed buffer/graph access).
//   FloatWithTwin   — a soft-float op whose strictly-integer/fixed counterpart
//                     is the named Op (this is the completeness guarantee).
//   FloatBoundary   — the float<->fixed conversion ops; float by definition, and
//                     each has an all-integer sibling for staying off the FPU.

#[derive(Debug)]
enum Cov {
    IntFixedNative,
    TypeAgnostic,
    FloatWithTwin(Op),
    FloatBoundary,
}

fn classify(op: Op) -> Cov {
    use Cov::*;
    use Op::*;
    match op {
        // stack / control / typed-storage — operate on raw slots, any type.
        PushConst | LoadUniform | LoadState | StoreState | LoadLocal | StoreLocal | Swizzle
        | Swap | Pop | BrFalse | Jmp | Logic | Call | RetFn | LoadStateIdx | StoreStateIdx
        | LoadLocalIdx | StoreLocalIdx | GraphQuery | LoadBuf | StoreBuf | FloodFrom
        | FillLocal => TypeAgnostic,
        // Wide-slot forms (format 3) of the typed-storage moves above.
        LoadUniformW | LoadStateW | StoreStateW | LoadStateIdxW | StoreStateIdxW => TypeAgnostic,
        // FUG-125 superinstructions: fusions of existing sequences. TeeLocal is a
        // typed-storage move; IncLocalI/BrCmpI are strictly-integer (no soft-float).
        TeeLocal | IncLocalI | BrCmpI => TypeAgnostic,
        // FUG-125 JitCall: dispatches to a firmware-compiled native segment for a
        // hot integer/fixed block — control-flow/dispatch, no soft-float.
        JitCall => TypeAgnostic,
        // FUG-107 I2C driver intrinsics: integer bus I/O, no soft-float.
        I2cWrite | I2cRead => TypeAgnostic,
        // Per-LED memo bracket (raw-slot cache load/store, any type, no soft-float).
        LoadLedCache | StoreLedCache => TypeAgnostic,
        // sampling always yields a float colour by design (packed storage detail).
        SampleTex | PaintTex => TypeAgnostic,

        // Float compute ops, each paired with its strictly-fixed/integer twin.
        Add => FloatWithTwin(AddI),
        Sub => FloatWithTwin(SubI),
        Mul => FloatWithTwin(MulFix), // also MulI / MulFixN by frac
        Div => FloatWithTwin(DivFix), // also DivI / DivFixN
        Neg => FloatWithTwin(NegI),
        Scale => FloatWithTwin(ScaleFix),
        Clamp => FloatWithTwin(ClampVFix), // scalar: ClampI
        Mix => FloatWithTwin(MixVFix),     // scalar: MixFix
        Smoothstep => FloatWithTwin(SmoothstepFix),
        Dot => FloatWithTwin(DotFix),
        Cross => FloatWithTwin(CrossFix),
        Length => FloatWithTwin(LengthFix),
        Normalize => FloatWithTwin(NormalizeFix),
        Distance => FloatWithTwin(DistanceFix),
        Cmp => FloatWithTwin(CmpI),
        // R8 operand-fused float arithmetic (fused PushConst/Load + Add..Div).
        BinTop | BinPair => FloatWithTwin(AddI),
        MulAdd => FloatWithTwin(AddI),
        PushConsts => TypeAgnostic,
        LoadCtxLanes => FloatWithTwin(LoadCtxFix),
        Hash1 => FloatWithTwin(HashFix),
        Hash3 => FloatWithTwin(Hash3Fix),
        Hsv2Rgb => FloatWithTwin(Hsv2RgbFix),
        Palette => FloatWithTwin(PaletteFix),
        // UnMath/BinMath are dispatch-by-fn: every fn id has a fixed opcode
        // (sin/cos/exp/sqrt/log/tan/abs/floor/ceil/fract/sign and
        // min/max/pow/mod/step/atan2). Representative twins:
        UnMath => FloatWithTwin(SinFix),
        BinMath => FloatWithTwin(Atan2Fix),
        // float I/O boundary of shade()/context — float-free replacements:
        Ret => FloatWithTwin(RetRgbFix),   // also RetRgb8
        LoadCtx => FloatWithTwin(LoadCtxFix),

        // The float<->fixed boundary conversions (float by definition).
        I2F | F2I | Fix2F | F2Fix | FixToF | FixFromF => FloatBoundary,

        // The strictly-integer/fixed ISA itself (no soft-float in any of these).
        AddI | SubI | MulI | DivI | ModI | NegI | CmpI | MulFix | DivFix | I2Fix | Fix2I
        | MulFixN | DivFixN | FixRescale | SinFix | CosFix | ExpFix | AbsI | MinI | MaxI
        | ClampI | SignI | StepI | FloorFix | CeilFix | FractFix | MixFix | SqrtFix | ScaleFix
        | DotFix | LengthFix | DistanceFix | NormalizeFix | CrossFix | SmoothstepFix | ClampVFix
        | MixVFix | Hsv2RgbFix | PaletteFix | Atan2Fix | LogFix | TanFix | PowFix | HashFix
        | Hash3Fix | RetRgb8 | RetRgbFix | LoadCtxFix => IntFixedNative,
        // D-678 exact phase step: wrapping integer maths on the Q0.32 phase (a
        // float phase only converts its 24-bit visible slot, bit-exactly).
        PhaseStep => IntFixedNative,
        // D-684: the same maths, seeded from the integer Frame::ticks.
        PhaseSync => IntFixedNative,
        // LED groups: pushes a linked import's pre-decoded word (a lane read, a
        // constant, or the module's integer mini-interpreter): no soft-float.
        CallImport => TypeAgnostic,
    }
}

#[test]
fn every_opcode_has_a_fixed_or_integer_path() {
    // Walk the whole contiguous opcode space; classify() is exhaustive so this
    // also proves no Op is unaccounted for.
    let mut float_with_twin = 0;
    for b in (0..=(Op::StoreLedCache as u8)).chain(Op::BinTop as u8..=LAST_OP) {
        let op = Op::from_u8(b).unwrap_or_else(|| panic!("opcode {b} missing from Op"));
        match classify(op) {
            // The completeness guarantee: the twin is itself a fixed/int-native op.
            Cov::FloatWithTwin(twin) => {
                assert!(
                    matches!(classify(twin), Cov::IntFixedNative),
                    "twin {twin:?} of float op {op:?} must be integer/fixed-native"
                );
                float_with_twin += 1;
            }
            Cov::IntFixedNative | Cov::TypeAgnostic | Cov::FloatBoundary => {}
        }
    }
    // Every soft-float compute/I-O op is paired; sanity-check we covered them all.
    assert_eq!(
        float_with_twin, 27,
        "expected 27 float ops each mapped to a fixed/integer twin"
    );
}

#[test]
fn fill_local_zeros_locals_each_invocation() {
    // FUG-122 framing hill-climb reuses the Vm's stack/locals scratch across
    // shade() calls WITHOUT the old per-invocation blanket clear. Array/struct
    // locals (which used to rely on that clear) are now zeroed by an explicit
    // FillLocal the compiler emits at their declaration. Verify FillLocal reads
    // back as 0 even after a prior invocation wrote the slot to 1.0.
    #[rustfmt::skip]
    let code = [
        Op::FillLocal as u8, 0, 1,   // local[0] = 0 (the compiler's array/struct init)
        Op::LoadLocal as u8, 0, 1,   // push local[0] (must be 0)
        Op::PushConst as u8, 1, 0,   // 1.0
        Op::StoreLocal as u8, 0, 1,  // local[0] = 1.0 (persists in the resident scratch)
        Op::PushConst as u8, 0, 0,   // 0.0
        Op::PushConst as u8, 0, 0,   // 0.0
        Op::Ret as u8, 3,            // vec3(loaded, 0, 0)
    ];
    let buf = fxb(0, 0, NO_ENTRY, 0, &[0.0, 1.0], &code);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let frame = Frame::default();
    let led = Led::default();
    assert_eq!(vm.run_shade(&prog, &frame, &led), (0, 0, 0), "1st: FillLocal zeroed");
    // Without FillLocal re-zeroing, this would read the stale 1.0 -> (255,0,0).
    assert_eq!(vm.run_shade(&prog, &frame, &led), (0, 0, 0), "2nd: FillLocal re-zeroed");
}

// --- FUG-125: on-device JIT dispatch (JitCall) -------------------------------

/// A stand-in native segment for the block `PushConst 0 ; PushConst 1 ; AddI`
/// (writes `consts[0] + consts[1]` to the entry top-of-stack). On the device the
/// firmware compiles the real RV32 for this; on the host we can't execute RV32,
/// so this Rust `extern "C"` fn exercises the interpreter's JitCall dispatch +
/// sp/pc bookkeeping with the SAME ABI the generated segment uses. (`fx_jit`'s
/// own tests separately prove the emitted machine code matches these semantics.)
unsafe extern "C" fn seg_add_consts(stack: *mut i32, _locals: *mut i32, consts: *const i32, _state: *mut i32) {
    *stack = (*consts).wrapping_add(*consts.add(1));
}

#[test]
fn jitcall_renders_identically_to_the_interpreter() {
    // shade(): (consts[0] + consts[1]) as the red channel via RetRgb8.
    let consts = [f32::from_bits(150), f32::from_bits(37), f32::from_bits(0)];
    #[rustfmt::skip]
    let code = [
        Op::PushConst as u8, 0, 0, // consts[0] = 150 (int)
        Op::PushConst as u8, 1, 0, // consts[1] = 37  (int)
        Op::AddI as u8,            // -> 187            [block ends here @ byte 7]
        Op::PushConst as u8, 2, 0, // g = 0
        Op::PushConst as u8, 2, 0, // b = 0
        Op::RetRgb8 as u8,         // (r,g,b) = (187,0,0)
    ];

    // Interpreter baseline.
    let buf = fxb(0, 0, NO_ENTRY, 0, &consts, &code);
    let prog = Program::parse(&buf).expect("parse");
    let base = Vm::new().run_shade(&prog, &Frame::default(), &Led::default());
    assert_eq!(base, (187, 0, 0));

    // Patch the first block (PushConst;PushConst;AddI, bytes 0..7) to JitCall #0;
    // the trailing operand bytes are dead — dispatch resumes at block.end (7).
    let mut jcode = code;
    jcode[0] = Op::JitCall as u8;
    jcode[1] = 0;
    jcode[2] = 0;
    let bufj = fxb(0, 0, NO_ENTRY, 0, &consts, &jcode);
    let progj = Program::parse(&bufj).expect("parse jit");
    let jit_consts: [i32; 3] = [150, 37, 0];
    let blocks = [JitBlock { func: seg_add_consts, end: 7, net_delta: 1, reach: 0x02 }];
    let mut vm = Vm::new();
    unsafe { vm.set_jit(&blocks, jit_consts.as_ptr()) };
    let got = vm.run_shade(&progj, &Frame::default(), &Led::default());
    assert_eq!(got, base, "JIT segment must render identically to the interpreter");

    // A segment whose reach isn't accepted isn't called: a fault, like
    // the interpreter's own.
    let shade = |reach: u8, code: &[u8]| {
        let b = fxb(0, 0, NO_ENTRY, 0, &consts, code);
        let p = Program::parse(&b).expect("parse");
        let blocks = [JitBlock { func: seg_add_consts, end: code.len() as u16 - 7, net_delta: 1, reach }];
        let mut vm = Vm::new();
        unsafe { vm.set_jit(&blocks, jit_consts.as_ptr()) };
        vm.run_shade_bounded(&p, &Frame::default(), &Led::default(), &Budget::default()).1
    };
    assert_eq!(shade(0x02, &jcode), Outcome::Ok);
    assert_eq!(shade(0x12, &jcode), Outcome::Fault);
    let mut deep = [Op::PushConst as u8, 0, 0].repeat(MAX_STACK - 1);
    deep.extend(jcode);
    assert_eq!(shade(0x02, &deep), Outcome::Fault);

    // With the JIT cleared, the patched program still has JitCall but an empty
    // table -> the dispatch is a no-op that just skips to block.end; the red
    // channel is then whatever the (dead) path leaves — prove clear_jit is safe
    // (no crash) rather than asserting a specific colour.
    vm.clear_jit();
    let _ = vm.run_shade(&progj, &Frame::default(), &Led::default());
}

// --- per-LED memo cache (LoadLedCache / StoreLedCache) -----------------------

/// `.fxb` with a memo trailer (FLAG_MEMO): no prep entry, `words`, then the
/// group boundaries.
fn fxb_memo(consts: &[f32], code: &[u8], words: u8, groups: &[u8]) -> Vec<u8> {
    let mut b = fxb(0, 0, NO_ENTRY, 0, consts, code);
    b[5] |= FLAG_MEMO;
    b.extend_from_slice(&NO_ENTRY.to_le_bytes());
    b.push(words);
    b.push(groups.len() as u8);
    b.extend_from_slice(groups);
    b
}

/// shade(): red = hash1(led.idx), memoized in slot 0 (one word). Layout:
///    0: LoadLedCache 0,1,+6  (cached -> push + jump to 11, past the store)
///    5: LoadCtx idx ; Hash1   (the memoized expression)
///    8: StoreLedCache 0,1     (records the top word, no pop)
///   11: g, b = 0 ; Ret 3
fn memo_prog() -> Vec<u8> {
    #[rustfmt::skip]
    let code = vec![
        Op::LoadLedCache as u8, 0, 1, 6, 0,   // 0: rel +6 from byte 5 -> 11
        Op::LoadCtx as u8, C_LED_IDX,         // 5
        Op::Hash1 as u8,                      // 7
        Op::StoreLedCache as u8, 0, 1,        // 8..10 (ends at 11)
        Op::PushConst as u8, 0, 0,            // 11: g = 0
        Op::PushConst as u8, 0, 0,            // 14: b = 0
        Op::Ret as u8, 3,                     // 17
    ];
    code
}

#[test]
fn led_cache_parse_and_fit() {
    let buf = fxb_memo(&[0.0], &memo_prog(), 3, &[1, 3]);
    let prog = Program::parse(&buf).expect("parse");
    assert_eq!(prog.led_cache_words(), 3);
    // record = 1 mask byte + 4*words.
    assert_eq!(led_cache_stride(1), 5);
    assert_eq!(led_cache_stride(3), 13);
    assert_eq!(led_cache_bytes(3, 100), 1300);
    // Fit picks the largest GROUP boundary that fits, never a split group.
    assert_eq!(prog.led_cache_fit(100, 1300), 3);
    assert_eq!(prog.led_cache_fit(100, 1299), 1);
    assert_eq!(prog.led_cache_fit(100, 499), 0);
    // No trailer -> no cache.
    let plain_buf = fxb(0, 0, NO_ENTRY, 0, &[0.0], &memo_prog());
    let plain = Program::parse(&plain_buf).unwrap();
    assert_eq!(plain.led_cache_words(), 0);
    assert_eq!(plain.led_cache_fit(100, 1 << 20), 0);
}

#[test]
fn led_cache_is_bit_identical_and_skips_the_body() {
    let code = memo_prog();
    let buf = fxb_memo(&[0.0], &code, 1, &[1]);
    let prog = Program::parse(&buf).expect("parse");
    let frame = Frame::default();
    let leds: Vec<Led> = (0..16).map(|i| Led { idx: i, ..Default::default() }).collect();
    let big = Budget::instructions(10_000);

    // Uncached reference (no cache bound: the bracket ops are no-ops).
    let mut plain = Vm::new();
    let want: Vec<(Rgb, u32)> = leds
        .iter()
        .map(|l| {
            let (c, _, k) = plain.run_shade_counted(&prog, &frame, l, &big);
            (c, k.instrs)
        })
        .collect();

    let mut vm = Vm::new();
    let mut mem = vec![0u8; led_cache_bytes(1, 16)];
    vm.set_led_cache(&mut mem, 1, 16);
    assert_eq!(vm.led_cache_words_bound(), 1);
    for frame_no in 0..3 {
        for (l, (rgb, ops)) in leds.iter().zip(&want) {
            let (c, oc, k) = vm.run_shade_counted(&prog, &frame, l, &big);
            assert_eq!(oc, Outcome::Ok);
            assert_eq!(c, *rgb, "led {} frame {frame_no}: cached != computed", l.idx);
            if frame_no == 0 {
                assert_eq!(k.instrs, *ops, "first visit computes (same op count)");
            } else {
                assert_eq!(k.instrs, *ops - 3, "cached visit skips LoadCtx+Hash1+Store");
            }
        }
    }
    // Invalidate -> recompute once, still identical.
    vm.invalidate_led_cache();
    let (c, _, k) = vm.run_shade_counted(&prog, &frame, &leds[3], &big);
    assert_eq!((c, k.instrs), want[3]);
    // An idx past the bound LED count just computes (no out-of-bounds).
    let far = Led { idx: 999, ..Default::default() };
    let (c, _, _) = vm.run_shade_counted(&prog, &frame, &far, &big);
    assert_eq!(c, plain.run_shade(&prog, &frame, &far));
    // Too-small memory binds nothing (graceful fallback).
    let mut tiny = vec![0u8; 4];
    vm.set_led_cache(&mut tiny, 1, 16);
    assert_eq!(vm.led_cache_words_bound(), 0);
    assert_eq!(vm.run_shade(&prog, &frame, &leds[5]), want[5].0);
}

#[test]
fn led_cache_slot_outside_bound_words_falls_through() {
    // Slot 1 of a 1-word binding is not cached: identical output, no skip.
    let mut code = memo_prog();
    code[1] = 1; // LoadLedCache slot 1
    code[9] = 1; // StoreLedCache slot 1
    let buf = fxb_memo(&[0.0], &code, 2, &[1, 2]);
    let prog = Program::parse(&buf).expect("parse");
    let mut vm = Vm::new();
    let mut mem = vec![0u8; led_cache_bytes(1, 4)];
    vm.set_led_cache(&mut mem, 1, 4);
    let led = Led { idx: 2, ..Default::default() };
    let big = Budget::instructions(10_000);
    let a = vm.run_shade_counted(&prog, &Frame::default(), &led, &big);
    let b = vm.run_shade_counted(&prog, &Frame::default(), &led, &big);
    assert_eq!(a.0, b.0);
    assert_eq!(a.2.instrs, b.2.instrs, "never cached -> never skips");
}

#[test]
fn prep_entry_runs_once_per_frame_and_on_uniform_change() {
    // prep (at 11): state[0] = uniform[0] * 2 ; shade (at 0): r = state[0].
    // The VM runs prep itself before the first shade of a frame, and again only
    // when the frame, a uniform, or update() changes what it may read.
    #[rustfmt::skip]
    let code = [
        Op::LoadState as u8, 0, 1,     // 0
        Op::PushConst as u8, 0, 0,     // 3
        Op::PushConst as u8, 0, 0,     // 6
        Op::Ret as u8, 3,              // 9
        Op::LoadUniform as u8, 0, 1,   // 11: prep
        Op::PushConst as u8, 1, 0,     // 14: 2.0
        Op::Mul as u8, 1,              // 17
        Op::StoreState as u8, 0, 1,    // 19
        Op::Ret as u8, 0,              // 22
    ];
    let mut buf = fxb(1, 1, NO_ENTRY, 0, &[0.0, 2.0], &code);
    buf[5] |= FLAG_MEMO;
    buf.extend_from_slice(&11u16.to_le_bytes());
    buf.push(0);
    buf.push(0);
    let prog = Program::parse(&buf).expect("parse");
    assert_eq!(prog.prep_entry(), 11);
    let mut vm = Vm::new();
    vm.set_uniform(0, &[0.25]);
    let big = Budget::instructions(10_000);
    let f0 = Frame { frame: 0, ..Default::default() };
    let (c, _, k0) = vm.run_shade_counted(&prog, &f0, &Led::default(), &big);
    assert_eq!(c, (127, 0, 0), "prep ran before the first shade");
    let (_, _, k1) = vm.run_shade_counted(&prog, &f0, &Led::default(), &big);
    assert_eq!(k0.instrs, k1.instrs + 5, "prep runs once per frame, not per LED");
    vm.set_uniform(0, &[0.5]);
    assert_eq!(vm.run_shade(&prog, &f0, &Led::default()), (255, 0, 0), "uniform change re-preps");
    vm.state[0] = 0.0; // a host poking state directly is only seen next frame...
    assert_eq!(vm.run_shade(&prog, &f0, &Led::default()), (0, 0, 0));
    let f1 = Frame { frame: 1, ..Default::default() };
    assert_eq!(vm.run_shade(&prog, &f1, &Led::default()), (255, 0, 0), "...a new frame re-preps");
}

/// The integer RGB epilogue == the float one, for every f32 in [0, 1.5]
/// (stride 1) plus specials.
#[test]
fn unit_u8_matches_float_epilogue() {
    use ledmapper_fx_vm::{clamp01, unit_u8};
    let f = |x: f32| (clamp01(x) * 255.0) as u8;
    let lo = 0u32;
    let hi = 0x3fc0_0000u32; // 1.5
    let mut bad = 0u64;
    let mut b = lo;
    while b <= hi {
        let x = f32::from_bits(b);
        if unit_u8(x) != f(x) {
            bad += 1;
        }
        b += 1;
    }
    for x in [-0.0f32, -1e-30, -0.5, f32::NAN, -f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 1.0, 2.0e30] {
        assert_eq!(unit_u8(x), f(x), "{x}");
    }
    assert_eq!(bad, 0);
}

/// The integer float<->fixed conversions are bit-exact with the float forms
/// they replace (`(x * 2^frac) as i32`, `a as f32 / 2^frac`) for every frac the
/// VM can see. Strided over all f32 bit patterns plus every exponent edge.
#[test]
fn fix_conversions_match_float_forms() {
    let check = |b: u32| {
        let x = f32::from_bits(b);
        for frac in [0u32, 6, 14, 16, 24, 30, 31] {
            let want = (x * (1u32 << frac) as f32) as i32;
            assert_eq!(f32_to_fix(x, frac), want, "f32_to_fix({x:e} = {b:#x}, {frac})");
        }
    };
    let mut b: u32 = 0;
    loop {
        check(b);
        match b.checked_add(4099) {
            Some(n) => b = n,
            None => break,
        }
    }
    for e in 0u32..256 {
        for m in [0u32, 1, 2, 0x3f_ffff, 0x40_0000, 0x7f_fffe, 0x7f_ffff] {
            check((e << 23) | m);
            check(0x8000_0000 | (e << 23) | m);
        }
    }
    let mut a: i32 = i32::MIN;
    loop {
        for frac in [0u32, 6, 14, 16, 24, 30, 31] {
            let want = a as f32 / (1u32 << frac) as f32;
            assert_eq!(fix_to_f32(a, frac).to_bits(), want.to_bits(), "fix_to_f32({a}, {frac})");
        }
        match a.checked_add(65_521) {
            Some(n) => a = n,
            None => break,
        }
    }
    for a in [-1, 0, 1, i32::MAX, i32::MIN + 1, 1 << 24, (1 << 24) + 1, -(1 << 24) - 1] {
        assert_eq!(fix_to_f32(a, 16).to_bits(), (a as f32 / 65536.0).to_bits());
    }
}

/// The bit-level floorf is bit-exact with the float form it replaced
/// (`t = x as i32 as f32; if t > x { t - 1.0 } else { t }`), saturation and
/// NaN included. Strided here; checked exhaustively over all 2^32 inputs when
/// it was written (as were sinf, fractf, expf and hsv2rgb against the old VM).
#[test]
fn floorf_matches_float_form() {
    let old = |x: f32| {
        let t = x as i32 as f32;
        if t > x {
            t - 1.0
        } else {
            t
        }
    };
    let mut b: u32 = 0;
    loop {
        let x = f32::from_bits(b);
        assert_eq!(floorf(x).to_bits(), old(x).to_bits(), "floorf({x:e} = {b:#x})");
        match b.checked_add(997) {
            Some(n) => b = n,
            None => break,
        }
    }
    for x in [-0.0f32, 0.0, -0.5, 0.5, -1.0, 1.0, -1.5, 2147483520.0, 2147483648.0, -2147483648.0, -2147483904.0, f32::INFINITY, f32::NEG_INFINITY, f32::NAN] {
        assert_eq!(floorf(x).to_bits(), old(x).to_bits(), "floorf({x:e})");
    }
}

/// `logf` builds `t = m - 1` and `e as f32` from the bits; both are exact, so it
/// is bit-identical to the float form (checked exhaustively when written).
#[test]
fn logf_matches_float_form() {
    let old = |x: f32| {
        if x <= 0.0 {
            return -87.0;
        }
        let bits = x.to_bits();
        let e = ((bits >> 23) & 0xff) as i32 - 127;
        let t = f32::from_bits((bits & 0x007f_ffff) | 0x3f80_0000) - 1.0;
        let p = t * (1.441_966_3 + t * (-0.709_670_9 + t * (0.417_625_8 + t * (-0.196_311_97 + t * 0.046_405_36))));
        ((e as f32) + p) * core::f32::consts::LN_2
    };
    let mut b: u32 = 0;
    loop {
        let x = f32::from_bits(b);
        assert_eq!(logf(x).to_bits(), old(x).to_bits(), "logf({x:e} = {b:#x})");
        match b.checked_add(997) {
            Some(n) => b = n,
            None => break,
        }
    }
}

/// `logf` is ln, not "log2-ish + e*ln2" (fx-perf-study: ln 1.5 came out 0.276
/// and pow(x, 8) was off by up to 2.8x). Bounds: |logf - ln| < 2e-5 over the
/// whole normal range, expf within 1e-4 relative, and pow(x, 8) within 0.2% on
/// [0.05, 2] (8x logf's error through expf).
#[test]
fn logf_and_powf_are_accurate() {
    let mut x = 1.0e-30f32;
    while x < 1.0e30 {
        let err = (logf(x) as f64 - (x as f64).ln()).abs();
        assert!(err < 2e-5, "logf({x:e}) = {} vs {}", logf(x), (x as f64).ln());
        x *= 1.013;
    }
    assert!((logf(1.5) - 0.405_465).abs() < 2e-5);
    let mut a = 0.05f32;
    while a < 2.0 {
        let want = (a as f64).powi(8);
        let got = powf(a, 8.0) as f64;
        assert!((got / want - 1.0).abs() < 2e-3, "pow({a}, 8) = {got} vs {want}");
        a += 0.0137;
    }
    let mut x = -80.0f32;
    while x < 80.0 {
        let rel = (expf(x) as f64 / (x as f64).exp() - 1.0).abs();
        assert!(rel < 1e-4, "expf({x}) = {} vs {}", expf(x), (x as f64).exp());
        x += 0.0173;
    }
}

/// `Vm::flood_from` / `Vm::led_dist` / `Vm::graph_query` (the native-code
/// helpers' entry points, firmware/fx_aot) agree with the opcodes they mirror.
#[test]
fn pub_graph_helpers_match_opcodes() {
    let seg_len = [0.5f32, 1.25, 0.75, 2.0];
    let seg_a = [0i32, 1, 2, 1];
    let seg_b = [1i32, 2, 3, 4];
    let src = f32::from_bits(2u32);
    // update: flood_from(2); state[0] = led.dist (default led); state[1] = seg_len(1)
    let mut code = vec![Op::PushConst as u8, 0, 0, Op::FloodFrom as u8];
    code.extend_from_slice(&[Op::LoadCtx as u8, C_LED_DIST, Op::StoreState as u8, 0, 1]);
    code.extend_from_slice(&[Op::PushConst as u8, 1, 0, Op::GraphQuery as u8, gq::SEG_LEN]);
    code.extend_from_slice(&[Op::StoreState as u8, 1, 1, Op::Ret as u8, 0]);
    let bytes = fxb(2, 0, 0, NO_ENTRY, &[src, f32::from_bits(1)], &code);
    let prog = Program::parse(&bytes).unwrap();
    let mut a = Vm::new();
    a.set_graph(&seg_len, &seg_a, &seg_b);
    let mut b = Vm::new();
    b.set_graph(&seg_len, &seg_a, &seg_b);
    a.run_update(&prog, &Frame::default());
    b.flood_from(2);
    assert_eq!(a.state[0].to_bits(), b.led_dist(&Led::default()).to_bits());
    assert_eq!(a.state[1].to_bits(), b.graph_query(gq::SEG_LEN, 1, 0).to_bits());
    for seg in -1..5 {
        for k in 0..8 {
            let led = Led { seg, s: k as f32 / 7.0, dist: 0.3, ..Default::default() };
            assert_eq!(a.led_dist(&led).to_bits(), b.led_dist(&led).to_bits());
        }
    }
    let fresh = Vm::new();
    let led = Led { dist: 0.42, ..Default::default() };
    assert_eq!(fresh.led_dist(&led), 0.42);
}

// -- FUG-107 driver I2C: only the polling VM reaches the bus ----------------------

/// `i2c_read8(0x68, 0x3B)` into state[0], as `poll()` (driver) or `update()`.
fn i2c_read_prog(driver: bool) -> Vec<u8> {
    let code = [
        Op::PushConst as u8, 0, 0,
        Op::PushConst as u8, 1, 0,
        Op::I2cRead as u8, 1,
        Op::StoreState as u8, 0, 1,
        Op::Ret as u8, 0,
    ];
    let consts = [fx_const(0x68), fx_const(0x3B)];
    let mut b = if driver { fxb(1, 0, NO_ENTRY, 0, &consts, &code) } else { fxb(1, 0, 0, NO_ENTRY, &consts, &code) };
    if driver {
        b[5] = FLAG_DRIVER;
    }
    b
}

/// A bus that, inside the poll's transaction, runs ANOTHER VM's i2c read — what a
/// render frame preempting the driver task mid-poll looks like on the device.
struct PreemptingBus {
    reads: u32,
    other: Box<Vm>,
    other_prog: Vec<u8>,
    other_saw: Option<i32>,
}

impl I2cBus for PreemptingBus {
    fn write(&mut self, _addr: u8, _bytes: &[u8]) -> bool {
        true
    }
    fn read_reg(&mut self, addr: u8, reg: u8, out: &mut [u8]) -> bool {
        assert_eq!((addr, reg), (0x68, 0x3B));
        self.reads += 1;
        if self.other_saw.is_none() {
            self.other_saw = Some(i32::MIN); // (unguarded, the inner read re-enters here once)
            let prog = self.other_prog.clone();
            let p = Program::parse(&prog).expect("parse");
            self.other.run_update(&p, &Frame::default());
            let mut v = [0.0f32];
            self.other.export(0, &mut v);
            self.other_saw = Some(v[0].to_bits() as i32);
        }
        out[0] = 0x2A;
        true
    }
}

#[test]
fn poll_bus_is_reachable_only_from_the_polling_vm() {
    let drv = i2c_read_prog(true);
    let prog = Program::parse(&drv).expect("parse");
    let mut bus = PreemptingBus { reads: 0, other: Box::new(Vm::new()), other_prog: i2c_read_prog(false), other_saw: None };
    let mut vm = Box::new(Vm::new());
    let (outcome, _) = vm.run_poll(&prog, &Frame::default(), &mut bus, &Budget::instructions(10_000));
    assert_eq!(outcome, Outcome::Ok);
    let mut v = [0.0f32];
    vm.export(0, &mut v);
    assert_eq!(v[0].to_bits() as i32, 0x2A, "the driver's poll reads the bus");
    assert_eq!(bus.other_saw, Some(-1), "another VM's i2c read mid-poll stays inert");
    assert_eq!(bus.reads, 1, "only the polling VM reached the bus");
    // And with no poll in flight at all, the same read is inert too.
    let mut other = Vm::new();
    let p = i2c_read_prog(false);
    other.run_update(&Program::parse(&p).unwrap(), &Frame::default());
    other.export(0, &mut v);
    assert_eq!(v[0].to_bits() as i32, -1);
}
