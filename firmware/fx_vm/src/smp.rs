//! Shading one frame on more than one core (the ESP32-P4's two HP cores;
//! docs/design/p4-dual-core.md).
//!
//! Splitting a frame's LEDs between cores gives the same colours as one core
//! only when every LED's `shade()` is a pure function of the frame's inputs:
//! nothing one LED's shade does may be seen by another LED's. The VM's
//! per-invocation scratch is per core (each core has its own [`Vm`] copy or
//! [`crate::lanes::LaneScratch`]), and the per-LED memo cache is keyed by LED, so
//! those are fine. What is not fine is an opcode that writes shared memory:
//! `state`, buffers, textures, the `flood_from` field, phase accumulators, the
//! I2C bus, or a JIT block (which gets `state`). [`shade_parallel_safe`] walks
//! every instruction `shade()` can reach (branches, both sides; calls) and says
//! no if any of those is there. A program it rejects renders on one core,
//! exactly as before.

use super::*;

/// The byte length of the instruction at `pc` (opcode + operands), or `None`
/// for a byte that is not an opcode. Mirrors `fx_jit::op_len` (kept equal by
/// `//firmware/fx_vm:fx_vm_smp_test`).
pub fn op_len(code: &[u8], pc: usize) -> Option<usize> {
    use Op::*;
    let op = Op::from_u8(*code.get(pc)?)?;
    Some(match op {
        Swizzle => 3 + *code.get(pc + 2).unwrap_or(&0) as usize,
        Hash1 | Hash3 | Hsv2Rgb | AddI | SubI | MulI | DivI | ModI | NegI | MulFix | DivFix | I2F
        | F2I | Fix2F | F2Fix | I2Fix | Fix2I | RetFn | FloodFrom | AbsI | MinI | MaxI | ClampI
        | RetRgb8 | I2cWrite => 1,
        LoadCtx | Add | Sub | Mul | Div | Neg | Scale | Clamp | Mix | Smoothstep | Dot | Cross
        | Length | Normalize | Distance | Cmp | Logic | Palette | Pop | Ret | CmpI | GraphQuery
        | LoadBuf | StoreBuf | SampleTex | PaintTex | MulFixN | DivFixN | FixRescale | FixToF
        | FixFromF | SinFix | CosFix | ExpFix | SignI | StepI | FloorFix | CeilFix | FractFix
        | MixFix | SqrtFix | CrossFix | ClampVFix | Hsv2RgbFix | Atan2Fix | LogFix | TanFix
        | PowFix | HashFix | Hash3Fix | RetRgbFix | I2cRead => 2,
        PushConst | LoadUniform | LoadState | StoreState | LoadLocal | StoreLocal | UnMath
        | BinMath | BrFalse | Jmp | Swap | Call | ScaleFix | DotFix | LengthFix | DistanceFix
        | NormalizeFix | SmoothstepFix | MixVFix | PaletteFix | FillLocal | TeeLocal | JitCall
        | StoreLedCache => 3,
        LoadCtxFix | IncLocalI | BrCmpI | BinTop => 4,
        LoadLedCache | LoadCtxLanes => 5,
        BinPair => 6,
        MulAdd => 2,
        PushConsts => 2 + 2 * *code.get(pc + 1).unwrap_or(&0) as usize,
        LoadStateIdx | StoreStateIdx | LoadLocalIdx | StoreLocalIdx => 6,
        LoadUniformW | LoadStateW | StoreStateW => 4,
        LoadStateIdxW | StoreStateIdxW => 7,
        PhaseStep => 6,
        PhaseSync => 8,
        CallImport => 2,
    })
}

/// An opcode whose effect another LED's shade() could observe.
fn shared_write(op: Op) -> bool {
    use Op::*;
    matches!(
        op,
        StoreState
            | StoreStateW
            | StoreStateIdx
            | StoreStateIdxW
            | StoreBuf
            | PaintTex
            | FloodFrom
            | PhaseStep
            | PhaseSync
            | I2cWrite
            | I2cRead
            | JitCall
    )
}

/// Bits of `seen` needed for `prog` (one per code byte).
pub fn seen_words(prog: &Program) -> usize {
    prog.code.len().div_ceil(32)
}

/// Can `prog`'s `shade()` run on several cores at once, LEDs split between
/// them, and give exactly the one-core colours? True when no instruction
/// `shade()` can reach (following both sides of every branch, and into every
/// called function) writes anything shared (see the module doc). Conservative:
/// a byte that doesn't decode, a jump out of the code or a `seen` smaller than
/// [`seen_words`] says no. `seen` is caller scratch (no allocation, and the
/// render task's stack is small); it is cleared here.
pub fn shade_parallel_safe(prog: &Program, seen: &mut [u32]) -> bool {
    let code = prog.code;
    let n = code.len();
    if seen.len() < n.div_ceil(32) {
        return false;
    }
    for w in seen.iter_mut() {
        *w = 0;
    }
    // Pending branch / call targets. A program has few; running out says no.
    let mut todo = [0u16; 64];
    let mut nt = 0usize;
    todo[nt] = prog.shade_entry;
    nt += 1;
    while nt > 0 {
        nt -= 1;
        let mut pc = todo[nt] as usize;
        loop {
            if pc >= n {
                return false; // ran off the end of the code
            }
            if seen[pc / 32] & (1 << (pc % 32)) != 0 {
                break;
            }
            seen[pc / 32] |= 1 << (pc % 32);
            let Some(op) = Op::from_u8(code[pc]) else { return false };
            if shared_write(op) {
                return false;
            }
            let Some(len) = op_len(code, pc) else { return false };
            if pc + len > n {
                return false;
            }
            let rd16 = |at: usize| u16::from_le_bytes([code[at], code[at + 1]]);
            let rel_target = |after: usize, rel: u16| after as isize + rel as i16 as isize;
            let mut target: Option<isize> = None;
            let mut falls = true;
            match op {
                Op::Jmp => {
                    target = Some(rel_target(pc + len, rd16(pc + 1)));
                    falls = false;
                }
                Op::BrFalse => target = Some(rel_target(pc + len, rd16(pc + 1))),
                Op::BrCmpI => target = Some(rel_target(pc + len, rd16(pc + 2))),
                Op::LoadLedCache => target = Some(rel_target(pc + len, rd16(pc + 3))),
                Op::Call => target = Some(rd16(pc + 1) as isize),
                Op::Ret | Op::RetFn | Op::RetRgb8 | Op::RetRgbFix => falls = false,
                _ => {}
            }
            if let Some(t) = target {
                if t < 0 || t as usize >= n {
                    return false;
                }
                if nt == todo.len() {
                    return false;
                }
                todo[nt] = t as u16;
                nt += 1;
            }
            if !falls {
                break;
            }
            pc += len;
        }
    }
    true
}
