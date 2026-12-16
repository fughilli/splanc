//! D-684: `phase_sync(ph, speed)` — `PhaseStep` locked to the effect clock's
//! tick count `Frame::ticks`. While the clock runs on (`ticks - dt` is the last
//! frame's ticks) it steps exactly like `PhaseStep`; on any break it re-seeds
//! to `speed * ticks` mod one turn, which is where a phase that has been
//! stepping since tick 0 is. These check the shared helper and the interpreter.

use ledmapper_fx_vm::*;

#[test]
fn a_continuing_clock_steps_and_a_broken_one_seeds() {
    let (speed, dt) = (f32_to_fix(0.37, 16), 2_185); // ~1/30 s
    // Continues: last == ticks - dt -> phase_step by dt * speed.
    let (v, h, l) = phase_sync(0x1234, 0xdead_beef, 10_000 - dt as u32, 16, speed, dt, 10_000);
    let (sv, sh) = phase_step(0x1234, 0xdead_beef, 16, dt.wrapping_mul(speed) as u32);
    assert_eq!((v, h, l), (sv, sh, 10_000));
    // Breaks: seeded from the ticks alone, whatever the phase held.
    let want = (speed as u32).wrapping_mul(10_000);
    for last in [0u32, 9_999, 123_456] {
        let (v, h, l) = phase_sync(0x1234, 0xdead_beef, last, 16, speed, dt, 10_000);
        assert_eq!((v, h, l), (want >> 16, want, 10_000), "last {last}");
    }
    // A float phase seeds to the top 24 bits.
    let (v, h, _) = phase_sync(0, 0, 1, PHASE_F32, speed, dt, 10_000);
    assert_eq!(f32::from_bits(v), (want >> 8) as f32 / 16_777_216.0);
    assert_eq!(h, want);
}

#[test]
fn the_seed_only_needs_the_ticks_mod_2_32() {
    // ticks wraps every 65536 s; the seed is a wrapping product, so the wrapped
    // count gives the phase of the unwrapped one exactly (any speed, any sign).
    for speed in [0.37f32, -1.3, 2.718, 0.25, 7.9] {
        let sf = f32_to_fix(speed, 16) as i64;
        for since_ms in [3_600_000i64, 86_400_000, 2_592_000_777, 31_557_600_123] {
            let t = (since_ms << 16).div_euclid(1000);
            let (_, h, _) = phase_sync(0, 0, 1, 16, sf as i32, 1, t as u32);
            assert_eq!(h, sf.wrapping_mul(t) as u32, "{speed} {since_ms}");
        }
    }
}

/// A format-5 program: `uniform float speed; state fixed/float ph (slot 0) +
/// hidden (1) + last (2); update() { phase_sync(ph, speed); }`, by hand.
fn sync_prog(frac: u8) -> Vec<u8> {
    #[rustfmt::skip]
    let code = [
        Op::LoadUniform as u8, 0, 1,
        Op::F2Fix as u8,
        Op::LoadCtxFix as u8, C_DT, 0, 16,
        Op::PhaseSync as u8, frac, 0, 0, 1, 0, 2, 0,
        Op::Ret as u8, 0,
        // shade @18
        Op::LoadState as u8, 0, 1, Op::LoadState as u8, 0, 1, Op::LoadState as u8, 0, 1,
        Op::Ret as u8, 3,
    ];
    let mut b = Vec::new();
    b.extend_from_slice(&MAGIC);
    b.push(FORMAT_SYNC);
    b.push(0); // flags
    b.push(3); // n_state (u8 mirror)
    b.push(1); // n_uniform_slots (u8 mirror)
    b.extend_from_slice(&0u16.to_le_bytes()); // manifest_len
    b.extend_from_slice(&0u16.to_le_bytes()); // n_consts
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&0u16.to_le_bytes()); // update
    b.extend_from_slice(&18u16.to_le_bytes()); // shade
    b.extend_from_slice(&3u16.to_le_bytes()); // n_state (format >= 3)
    b.extend_from_slice(&1u16.to_le_bytes()); // n_uniform_slots
    b.extend_from_slice(&code);
    b
}

fn run(vm: &mut Vm, prog: &Program, dt_ticks: i32, ticks: u32) {
    let dt = dt_ticks as f32 / 65536.0;
    vm.run_update(prog, &Frame { dt, dt_fix: f32_to_fix(dt, 16), ticks, ..Default::default() });
}

#[test]
fn the_interpreter_seeds_then_steps() {
    for (frac, speed) in [(16u8, 0.7f32), (PHASE_F32, -1.3), (14, 0.3)] {
        let bytes = sync_prog(frac);
        let prog = Program::parse(&bytes).expect("format 5 parses");
        let sf = f32_to_fix(speed, 16) as u32;
        // Joins 1 h into the show, then 10 min of ~30 fps frames.
        let mut vm = Vm::new();
        vm.set_uniform(0, &[speed]);
        let mut t: u32 = (3_600i64 * 65_536) as u32;
        run(&mut vm, &prog, 2_185, t);
        for k in 0..18_000u32 {
            let d = 2_184 + (k % 3);
            t = t.wrapping_add(d);
            run(&mut vm, &prog, d as i32, t);
            assert_eq!(vm.state[1].to_bits(), sf.wrapping_mul(t), "frac {frac} frame {k}");
            assert_eq!(vm.state[2].to_bits(), t);
        }
        let want = sf.wrapping_mul(t);
        match frac {
            PHASE_F32 => assert_eq!(vm.state[0], (want >> 8) as f32 / 16_777_216.0),
            f => assert_eq!(vm.state[0].to_bits(), want >> (32 - f as u32)),
        }
    }
}

#[test]
fn format_4_firmware_would_refuse_it() {
    // A VM that only knew format 4 rejects the header (BadVersion), never
    // reaching the unknown opcode; this VM accepts 5 and refuses anything past
    // its newest format (format 6, LED groups, came after 5).
    let mut bytes = sync_prog(16);
    assert!(FORMAT_VERSION > FORMAT_SYNC);
    assert!(Program::parse(&bytes).is_ok());
    bytes[4] = FORMAT_VERSION + 1;
    assert!(matches!(Program::parse(&bytes), Err(ParseErr::BadVersion)));
}
