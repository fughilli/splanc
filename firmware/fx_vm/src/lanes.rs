//! Lane execution of `shade()`: one interpreter pass over [`L`] LEDs at once
//! (docs/design/p4-pie-simd.md).
//!
//! The scalar VM ([`Vm::run_shade_bounded`]) decodes and dispatches every opcode
//! once per LED. On a core with a hardware FPU (the ESP32-P4) that dispatch, not
//! the arithmetic, is most of the cost. Here the operand stack and the locals
//! are structure-of-arrays rows of `L` lanes (one LED per lane), so each opcode
//! is decoded once per batch and its arithmetic runs as a tight loop over the
//! lanes; type-agnostic data movement and integer/fixed ops go through the
//! [`k`] kernels, which the P4 build backs with PIE (128-bit SIMD) assembly.
//!
//! **Bit-exact by construction.** Every lane computes with the same helper
//! functions and the same expression order as the scalar arm it mirrors, and
//! anything the lane path cannot reproduce exactly ends the batch with a
//! [`Bail`] instead: the caller then shades those LEDs with the scalar VM, the
//! reference. Bails are:
//! - [`Bail::Unsupported`]: an opcode with side effects outside the lane
//!   (state/buffer/texture writes, `flood_from`, phase accumulators, I2C, JIT).
//!   shade() never writes state, so in practice this is a buffer-writing shader;
//!   the caller should stop trying lanes for the program.
//! - [`Bail::Diverged`]: a branch the lanes disagree on (a per-LED `if`).
//! - [`Bail::Unusual`]: whatever the scalar VM would treat as a fault, a budget
//!   or deadline stop, or a stack overflow; the scalar VM produces the outcome.
//!
//! Nothing here runs on the C6/C3 players: the module is compiled only with
//! `--cfg fx_lanes`, so the scalar interpreter's code (and its fx_bench goldens)
//! is untouched.

use super::*;

/// Lanes per batch.
pub const L: usize = 16;
/// One stack slot / local across the lanes (raw 32-bit words: f32, or i32 bits).
pub type Row = [f32; L];

/// Why a batch went back to the scalar VM.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Bail {
    /// An opcode with side effects outside the lane: the program never runs in lanes.
    Unsupported,
    /// The lanes took different sides of a branch.
    Diverged,
    /// A fault, budget/deadline stop or stack overflow: the scalar VM decides.
    Unusual,
}

/// When to try the lanes, per program: the caller's per-deck policy, shared by
/// the player and the bench so the bench prices what the player does.
///
/// - `Unsupported` turns the lanes off for the program (until `key` changes);
/// - a frame where most batches diverged (data-dependent branches: rain-style
///   effects) runs the next [`LanePolicy::BACKOFF`] frames scalar, then probes
///   one frame again;
/// - within a probe frame, [`LanePolicy::EARLY`] diverged batches before any
///   success stop the lanes for the rest of that frame.
///
/// So a program the lanes can't help costs at most a few wasted batches every
/// BACKOFF frames, and one they can is never held back.
#[derive(Clone, Copy, Debug)]
pub struct LanePolicy {
    key: u32,
    off: bool,
    skip: u32,
    /// This frame started in lanes (a probe, if after a backoff).
    tried: bool,
    try_now: bool,
    ok: u32,
    div: u32,
}

impl Default for LanePolicy {
    fn default() -> Self {
        Self::new()
    }
}

impl LanePolicy {
    pub const BACKOFF: u32 = 30;
    pub const EARLY: u32 = 3;

    pub const fn new() -> Self {
        LanePolicy {
            key: 0,
            off: false,
            skip: 0,
            tried: false,
            try_now: true,
            ok: 0,
            div: 0,
        }
    }

    /// Start a frame for the program identified by `key` (any value that changes
    /// when the loaded program does).
    pub fn begin_frame(&mut self, key: u32) {
        if key != self.key {
            *self = LanePolicy::new();
            self.key = key;
        } else if self.tried && self.div > self.ok {
            self.skip = Self::BACKOFF;
        }
        self.ok = 0;
        self.div = 0;
        self.try_now = !self.off && self.skip == 0;
        self.tried = self.try_now;
        self.skip = self.skip.saturating_sub(1);
    }

    /// Run the next batch in lanes?
    #[inline]
    pub fn want(&self) -> bool {
        self.try_now
    }

    /// The outcome of a batch run in lanes.
    #[inline]
    pub fn record(&mut self, r: Result<(), Bail>) {
        match r {
            Ok(()) => self.ok += 1,
            Err(Bail::Diverged) => {
                self.div += 1;
                if self.ok == 0 && self.div >= Self::EARLY {
                    self.try_now = false;
                }
            }
            Err(Bail::Unsupported) => {
                self.off = true;
                self.try_now = false;
            }
            Err(Bail::Unusual) => {}
        }
    }
}

/// The lane interpreter's resident scratch (16 KB at L = 16). Rows are 64-byte
/// aligned so the PIE kernels' 128-bit loads and stores are always aligned.
#[repr(C, align(64))]
pub struct LaneScratch {
    stack: [Row; MAX_STACK],
    locals: [Row; MAX_LOCALS],
    call_stack: [usize; 16],
    /// Divergence (masked if/else) entries, innermost last; see `run_lanes`.
    div: [Div; DIV_MAX],
    /// Per entry: the operand stack at the branch (rows `0..sp0`) while the
    /// fall-through path runs, then (swapped with the live stack) that path's
    /// stack at the reconvergence point (rows `0..sp_t`).
    snap: [[Row; SNAP_ROWS]; DIV_MAX],
    /// Per lane: the deferred owned writes (state / buffer), committed in lane
    /// order when the batch succeeds; see [`LaneW`].
    wl: [[WEnt; WL_MAX]; L],
    wl_n: [u8; L],
}

/// Nesting depth of divergent branches the lanes run masked (deeper bails).
const DIV_MAX: usize = 6;
/// Operand-stack rows a divergent branch may carry across (more bails).
const SNAP_ROWS: usize = 12;
/// Deferred writes per lane per batch (more bails).
const WL_MAX: usize = 16;
const FULL: u32 = (1u32 << L) - 1;
const NO_PC: usize = usize::MAX;
/// WEnt::addr bit: a state word (else an arena byte offset).
const W_STATE: u32 = 1 << 31;

#[derive(Clone, Copy)]
struct Div {
    reconv: usize,
    csp: usize,
    else_pc: usize,
    then_mask: u32,
    else_mask: u32,
    outer: u32,
    sp0: usize,
    sp_t: usize,
    else_phase: bool,
}

// All zero, so a static LaneScratch is .bss, not 24 KB of initialised data in the image
// (the P4's fx_lanes SC). An entry is read only below `depth`, after a push wrote it whole.
const DIV0: Div = Div {
    reconv: 0,
    csp: 0,
    else_pc: 0,
    then_mask: 0,
    else_mask: 0,
    outer: 0,
    sp0: 0,
    sp_t: 0,
    else_phase: false,
};

/// One deferred write: `len` bytes (`val`, little-endian) at `addr`.
#[derive(Clone, Copy)]
struct WEnt {
    addr: u32,
    len: u8,
    val: u32,
}

const WENT0: WEnt = WEnt {
    addr: 0,
    len: 0,
    val: 0,
};

/// What a program's `shade()` writes besides its colour, learned as the lanes
/// meet it (per [`Vm`], reset when the program changes): the buffers and the
/// state words. Writes and reads of these are **owned** when a lane indexes its
/// own LED (`buf[led.idx]`, `arr[led.idx]`): then no other lane of the batch can
/// touch that element, so each lane reads memory plus its own earlier writes,
/// exactly what the scalar VM shows it, and the writes are committed after the
/// batch in lane order. Any other access to a written region bails the batch.
/// The first write to a region not yet learned also bails (that batch's earlier
/// reads weren't checked); later batches run.
#[derive(Clone, Copy)]
pub struct LaneW {
    key: (usize, usize),
    bufs: u64,
    any_state: bool,
    /// Its branches split batches (two in a row): run the SIMT executor.
    simt: bool,
    streak: u8,
    /// Bumped whenever something is learned (a retry is then worth it).
    gen: u32,
    state: [u32; MAX_STATE.div_ceil(32)],
}

impl LaneW {
    pub const fn new() -> LaneW {
        LaneW {
            key: (0, 0),
            bufs: 0,
            any_state: false,
            simt: false,
            streak: 0,
            gen: 0,
            state: [0; MAX_STATE.div_ceil(32)],
        }
    }
    #[inline(always)]
    fn has_state(&self, slot: usize) -> bool {
        self.any_state && slot < MAX_STATE && self.state[slot / 32] & (1 << (slot % 32)) != 0
    }
    /// Any of `[lo, hi)` written.
    fn has_state_range(&self, lo: usize, hi: usize) -> bool {
        self.any_state && (lo..hi.min(MAX_STATE)).any(|i| self.state[i / 32] & (1 << (i % 32)) != 0)
    }
    /// Any word of the array field `base + i*stride + off + [0, n)`, i < count.
    fn has_state_arr(
        &self,
        base: usize,
        stride: usize,
        off: usize,
        n: usize,
        count: usize,
    ) -> bool {
        self.any_state
            && (0..count)
                .any(|i| self.has_state_range(base + i * stride + off, base + i * stride + off + n))
    }
    /// Mark that array field; true if anything was new.
    fn mark_state_arr(
        &mut self,
        base: usize,
        stride: usize,
        off: usize,
        n: usize,
        count: usize,
    ) -> bool {
        let mut new = false;
        for i in 0..count {
            new |= self.mark_state(base + i * stride + off, base + i * stride + off + n);
        }
        new
    }
    /// Mark `[lo, hi)`; true if anything was new.
    fn mark_state(&mut self, lo: usize, hi: usize) -> bool {
        let mut new = false;
        for i in lo..hi.min(MAX_STATE) {
            if self.state[i / 32] & (1 << (i % 32)) == 0 {
                self.state[i / 32] |= 1 << (i % 32);
                new = true;
            }
        }
        self.any_state |= new;
        self.gen += new as u32;
        new
    }
    /// Whether this program runs on the SIMT (masked divergence) executor.
    pub fn simt(&self) -> bool {
        self.simt
    }
    /// Whether shade() writes anything (else no write log is kept).
    #[inline(always)]
    fn writes(&self) -> bool {
        self.bufs != 0 || self.any_state
    }
    #[inline(always)]
    fn has_buf(&self, id: usize) -> bool {
        id < 64 && self.bufs & (1 << id) != 0
    }
}

impl Default for LaneW {
    fn default() -> Self {
        Self::new()
    }
}

impl LaneScratch {
    pub const fn new() -> LaneScratch {
        LaneScratch {
            stack: [[0.0; L]; MAX_STACK],
            locals: [[0.0; L]; MAX_LOCALS],
            call_stack: [0; 16],
            div: [DIV0; DIV_MAX],
            snap: [[[0.0; L]; SNAP_ROWS]; DIV_MAX],
            wl: [[WENT0; WL_MAX]; L],
            wl_n: [0; L],
        }
    }
}

impl Default for LaneScratch {
    fn default() -> Self {
        Self::new()
    }
}

#[inline(always)]
fn ri(r: &Row) -> &[i32; L] {
    // SAFETY: same size and alignment; every bit pattern is a valid i32.
    unsafe { &*(r as *const Row as *const [i32; L]) }
}
#[inline(always)]
fn ri_mut(r: &mut Row) -> &mut [i32; L] {
    // SAFETY: as in ri.
    unsafe { &mut *(r as *mut Row as *mut [i32; L]) }
}

/// The lane kernels: the type-agnostic and integer row operations. Each has a
/// portable body (the reference: the scalar VM's exact expression per lane);
/// on the P4 (`--cfg fx_pie`) a PIE assembly twin (`pie_kernels.S`) runs
/// instead, per kernel, once [`k::pie_selftest`] has proven it equal to the
/// portable body on this chip. Rows are 64-byte aligned (see [`LaneScratch`]).
pub mod k {
    use super::{Row, L};
    use core::sync::atomic::{AtomicU32, Ordering};

    /// Kernel ids (bit positions in the PIE enable mask).
    pub const COPY: u32 = 0;
    pub const BCAST: u32 = 1;
    pub const ADD_I: u32 = 2;
    pub const SUB_I: u32 = 3;
    pub const MIN_I: u32 = 4;
    pub const MAX_I: u32 = 5;
    pub const CMP_I: u32 = 6;
    pub const NEG_F: u32 = 7;
    pub const ABS_F: u32 = 8;
    pub const NEG_I: u32 = 9;
    pub const ABS_I: u32 = 10;
    pub const AND: u32 = 11;
    pub const SHL: u32 = 12;
    pub const SAR: u32 = 13;
    pub const CLAMP_I: u32 = 14;
    pub const N_KERNELS: u32 = 15;
    pub const NAMES: [&str; N_KERNELS as usize] = [
        "copy", "bcast", "add_i", "sub_i", "min_i", "max_i", "cmp_i", "neg_f", "abs_f", "neg_i",
        "abs_i", "and", "shl", "sar", "clamp_i",
    ];

    /// Which kernels run on PIE (bit per id). 0 = all portable (the default;
    /// [`pie_selftest`] sets the bits of the kernels it verified).
    static PIE_MASK: AtomicU32 = AtomicU32::new(0);

    /// Override the PIE enable mask (bench A/B; 0 = portable only).
    pub fn set_pie_mask(m: u32) {
        PIE_MASK.store(m, Ordering::Relaxed);
    }
    pub fn pie_mask() -> u32 {
        PIE_MASK.load(Ordering::Relaxed)
    }
    /// Whether this build carries the PIE kernels at all.
    pub const HAS_PIE: bool = cfg!(fx_pie);

    #[cfg(fx_pie)]
    #[inline(always)]
    fn on(id: u32) -> bool {
        PIE_MASK.load(Ordering::Relaxed) & (1 << id) != 0
    }

    #[cfg(fx_pie)]
    mod pie {
        extern "C" {
            pub fn fxl_copy(d: *mut f32, s: *const f32);
            pub fn fxl_bcast(d: *mut f32, v: *const u32);
            pub fn fxl_add_i(a: *mut f32, b: *const f32);
            pub fn fxl_sub_i(a: *mut f32, b: *const f32);
            pub fn fxl_min_i(a: *mut f32, b: *const f32);
            pub fn fxl_max_i(a: *mut f32, b: *const f32);
            pub fn fxl_cmp_i(a: *mut f32, b: *const f32, kind: u32);
            pub fn fxl_xor_c(a: *mut f32, m: u32);
            pub fn fxl_and_c(a: *mut f32, m: u32);
            pub fn fxl_neg_i(a: *mut f32);
            pub fn fxl_abs_i(a: *mut f32);
            pub fn fxl_shl(a: *mut f32, s: u32);
            pub fn fxl_sar(a: *mut f32, s: u32);
            pub fn fxl_clamp_i(x: *mut f32, lo: *const f32, hi: *const f32);
        }
    }

    // --- portable bodies (the reference) -----------------------------------
    // Each takes raw row pointers: the stack VM writes results in place over
    // an operand (`a`), and `a`/`b` may be the same row.

    #[inline(always)]
    unsafe fn ia<'a>(p: *mut f32) -> &'a mut [i32; L] {
        &mut *(p as *mut [i32; L])
    }
    #[inline(always)]
    unsafe fn ib<'a>(p: *const f32) -> &'a [i32; L] {
        &*(p as *const [i32; L])
    }

    pub mod portable {
        use super::{ia, ib, L};
        pub unsafe fn copy(d: *mut f32, s: *const f32) {
            core::ptr::copy(s, d, L);
        }
        pub unsafe fn bcast(d: *mut f32, v: u32) {
            let d = ia(d);
            for x in d.iter_mut() {
                *x = v as i32;
            }
        }
        pub unsafe fn add_i(a: *mut f32, b: *const f32) {
            let (a, b) = (ia(a), ib(b));
            for l in 0..L {
                a[l] = a[l].wrapping_add(b[l]);
            }
        }
        pub unsafe fn sub_i(a: *mut f32, b: *const f32) {
            let (a, b) = (ia(a), ib(b));
            for l in 0..L {
                a[l] = a[l].wrapping_sub(b[l]);
            }
        }
        pub unsafe fn min_i(a: *mut f32, b: *const f32) {
            let (a, b) = (ia(a), ib(b));
            for l in 0..L {
                a[l] = if a[l] < b[l] { a[l] } else { b[l] };
            }
        }
        pub unsafe fn max_i(a: *mut f32, b: *const f32) {
            let (a, b) = (ia(a), ib(b));
            for l in 0..L {
                a[l] = if a[l] > b[l] { a[l] } else { b[l] };
            }
        }
        /// CmpI kinds 0lt 1le 2gt 3ge 4eq 5ne -> 1.0 / 0.0 (f32 bits).
        pub unsafe fn cmp_i(a: *mut f32, b: *const f32, kind: u32) {
            let (a, b) = (ia(a), ib(b));
            for l in 0..L {
                let (x, y) = (a[l], b[l]);
                let r = match kind {
                    0 => x < y,
                    1 => x <= y,
                    2 => x > y,
                    3 => x >= y,
                    4 => x == y,
                    _ => x != y,
                };
                a[l] = if r { 1.0f32.to_bits() as i32 } else { 0 };
            }
        }
        pub unsafe fn xor_c(a: *mut f32, m: u32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x ^= m as i32;
            }
        }
        pub unsafe fn and_c(a: *mut f32, m: u32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x &= m as i32;
            }
        }
        pub unsafe fn neg_i(a: *mut f32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x = x.wrapping_neg();
            }
        }
        pub unsafe fn abs_i(a: *mut f32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x = x.wrapping_abs();
            }
        }
        /// `wrapping_shl(s)`, s in 0..32.
        pub unsafe fn shl(a: *mut f32, s: u32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x = x.wrapping_shl(s);
            }
        }
        /// Arithmetic `wrapping_shr(s)`, s in 0..32.
        pub unsafe fn sar(a: *mut f32, s: u32) {
            let a = ia(a);
            for x in a.iter_mut() {
                *x = x.wrapping_shr(s);
            }
        }
        /// `if x < lo { lo } else if x > hi { hi } else { x }` (ClampI order).
        pub unsafe fn clamp_i(x: *mut f32, lo: *const f32, hi: *const f32) {
            let (x, lo, hi) = (ia(x), ib(lo), ib(hi));
            for l in 0..L {
                x[l] = if x[l] < lo[l] {
                    lo[l]
                } else if x[l] > hi[l] {
                    hi[l]
                } else {
                    x[l]
                };
            }
        }
    }

    // --- dispatch ------------------------------------------------------------
    macro_rules! kern {
        ($(#[$m:meta])* $name:ident ($($a:ident : $t:ty),*) => $id:expr, $pie:expr) => {
            $(#[$m])*
            #[inline(always)]
            pub(crate) unsafe fn $name($($a: $t),*) {
                #[cfg(fx_pie)]
                if on($id) {
                    return $pie;
                }
                portable::$name($($a),*)
            }
        };
    }
    kern!(copy(d: *mut f32, s: *const f32) => COPY, pie::fxl_copy(d, s));
    kern!(bcast(d: *mut f32, v: u32) => BCAST, pie::fxl_bcast(d, &v));
    kern!(add_i(a: *mut f32, b: *const f32) => ADD_I, pie::fxl_add_i(a, b));
    kern!(sub_i(a: *mut f32, b: *const f32) => SUB_I, pie::fxl_sub_i(a, b));
    kern!(min_i(a: *mut f32, b: *const f32) => MIN_I, pie::fxl_min_i(a, b));
    kern!(max_i(a: *mut f32, b: *const f32) => MAX_I, pie::fxl_max_i(a, b));
    kern!(cmp_i(a: *mut f32, b: *const f32, kind: u32) => CMP_I, pie::fxl_cmp_i(a, b, kind));
    kern!(neg_i(a: *mut f32) => NEG_I, pie::fxl_neg_i(a));
    kern!(abs_i(a: *mut f32) => ABS_I, pie::fxl_abs_i(a));
    kern!(shl(a: *mut f32, s: u32) => SHL, pie::fxl_shl(a, s));
    kern!(sar(a: *mut f32, s: u32) => SAR, pie::fxl_sar(a, s));
    kern!(clamp_i(x: *mut f32, lo: *const f32, hi: *const f32) => CLAMP_I, pie::fxl_clamp_i(x, lo, hi));

    /// Float negate: flip the sign bit (exactly what `-x` does to an f32, NaN too).
    #[inline(always)]
    pub(crate) unsafe fn neg_f(a: *mut f32) {
        #[cfg(fx_pie)]
        if on(NEG_F) {
            return pie::fxl_xor_c(a, 0x8000_0000);
        }
        portable::xor_c(a, 0x8000_0000)
    }
    /// Float abs: clear the sign bit (exactly `f32::abs`).
    #[inline(always)]
    pub(crate) unsafe fn abs_f(a: *mut f32) {
        #[cfg(fx_pie)]
        if on(ABS_F) {
            return pie::fxl_and_c(a, 0x7fff_ffff);
        }
        portable::and_c(a, 0x7fff_ffff)
    }
    /// Bitwise and with a constant mask.
    #[inline(always)]
    pub(crate) unsafe fn and_c(a: *mut f32, m: u32) {
        #[cfg(fx_pie)]
        if on(AND) {
            return pie::fxl_and_c(a, m);
        }
        portable::and_c(a, m)
    }

    /// Call kernel `id` once on rows `a` (in/out), `b`, `c` through the normal
    /// dispatch (the bench's per-kernel cycle count).
    ///
    /// # Safety
    /// Each pointer is a valid, 64-byte aligned row.
    pub unsafe fn bench_call(id: u32, a: *mut f32, b: *const f32, c: *const f32) {
        match id {
            COPY => copy(a, b),
            BCAST => bcast(a, 7),
            ADD_I => add_i(a, b),
            SUB_I => sub_i(a, b),
            MIN_I => min_i(a, b),
            MAX_I => max_i(a, b),
            CMP_I => cmp_i(a, b, 1),
            NEG_F => neg_f(a),
            ABS_F => abs_f(a),
            NEG_I => neg_i(a),
            ABS_I => abs_i(a),
            AND => and_c(a, 0xffff_0000),
            SHL => shl(a, 3),
            SAR => sar(a, 3),
            _ => clamp_i(a, b, c),
        }
    }

    /// A deterministic xorshift for the self-test vectors.
    #[cfg_attr(not(fx_pie), allow(dead_code))]
    fn next(s: &mut u32) -> u32 {
        *s ^= *s << 13;
        *s ^= *s >> 17;
        *s ^= *s << 5;
        *s
    }

    /// Words the self-test feeds every kernel: the edges (0, ±1, i32 limits,
    /// float specials) then pseudo-random words, some small.
    #[cfg_attr(not(fx_pie), allow(dead_code))]
    fn fill(r: &mut Row, s: &mut u32, round: u32) {
        const EDGE: [u32; 16] = [
            0,
            1,
            0xffff_ffff,
            0x7fff_ffff,
            0x8000_0000,
            0x8000_0001,
            0x7fff_fffe,
            0x3f80_0000,
            0xbf80_0000,
            0x7fc0_0000,
            0xff80_0000,
            0x0001_0000,
            0xffff_0000,
            0x0000_8000,
            0x4000_0000,
            0xc000_0000,
        ];
        let w: &mut [u32; L] = unsafe { &mut *(r as *mut Row as *mut [u32; L]) };
        for (l, x) in w.iter_mut().enumerate() {
            *x = match round % 4 {
                0 => EDGE[(l + round as usize / 4) % 16],
                1 => next(s),
                2 => next(s) >> (next(s) & 31),
                _ => (next(s) as i32 >> 20) as u32,
            };
        }
    }

    /// Kernel `id` on its portable body into `x` and on PIE into `y` (both hold
    /// the same input row), with the self-test's operands. One copy of each body
    /// for the self-test and the mismatch report.
    #[cfg(fx_pie)]
    #[inline(never)]
    #[allow(clippy::too_many_arguments)]
    unsafe fn run_pair(
        id: u32,
        x: *mut f32,
        y: *mut f32,
        bp: *const f32,
        cp: *const f32,
        v: u32,
        kind: u32,
        m: u32,
        sh: u32,
    ) {
        match id {
            COPY => (portable::copy(x, bp), pie::fxl_copy(y, bp)),
            BCAST => (portable::bcast(x, v), pie::fxl_bcast(y, &v)),
            ADD_I => (portable::add_i(x, bp), pie::fxl_add_i(y, bp)),
            SUB_I => (portable::sub_i(x, bp), pie::fxl_sub_i(y, bp)),
            MIN_I => (portable::min_i(x, bp), pie::fxl_min_i(y, bp)),
            MAX_I => (portable::max_i(x, bp), pie::fxl_max_i(y, bp)),
            CMP_I => (portable::cmp_i(x, bp, kind), pie::fxl_cmp_i(y, bp, kind)),
            NEG_F => (
                portable::xor_c(x, 0x8000_0000),
                pie::fxl_xor_c(y, 0x8000_0000),
            ),
            ABS_F => (
                portable::and_c(x, 0x7fff_ffff),
                pie::fxl_and_c(y, 0x7fff_ffff),
            ),
            NEG_I => (portable::neg_i(x), pie::fxl_neg_i(y)),
            ABS_I => (portable::abs_i(x), pie::fxl_abs_i(y)),
            AND => (portable::and_c(x, m), pie::fxl_and_c(y, m)),
            SHL => (portable::shl(x, sh), pie::fxl_shl(y, sh)),
            SAR => (portable::sar(x, sh), pie::fxl_sar(y, sh)),
            _ => (portable::clamp_i(x, bp, cp), pie::fxl_clamp_i(y, bp, cp)),
        };
    }

    /// Run every PIE kernel against its portable body over `rounds` batches of
    /// test vectors (edges + random), on this chip. Returns the mask of kernels
    /// that matched bit for bit every time; the caller installs it with
    /// [`set_pie_mask`]. Builds without PIE return 0.
    pub fn pie_selftest(rounds: u32) -> u32 {
        #[cfg(not(fx_pie))]
        {
            let _ = rounds;
            0
        }
        #[cfg(fx_pie)]
        {
            #[repr(C, align(64))]
            struct T([Row; 5]);
            let mut t = T([[0.0; L]; 5]);
            let mut ok = (1u32 << N_KERNELS) - 1;
            let mut s = 0x1234_5678u32;
            for round in 0..rounds {
                let [a, b, c, pa, pb] = &mut t.0;
                fill(a, &mut s, round);
                fill(b, &mut s, round + 1);
                fill(c, &mut s, round + 2);
                let sh = next(&mut s) & 31;
                let kind = next(&mut s) % 6;
                let m = next(&mut s);
                let v = next(&mut s);
                for id in 0..N_KERNELS {
                    *pa = *a;
                    *pb = *a;
                    unsafe {
                        run_pair(id, pa.as_mut_ptr(), pb.as_mut_ptr(), b.as_ptr(), c.as_ptr(), v, kind, m, sh);
                    }
                    if pa.iter().zip(pb.iter()).any(|(p, q)| p.to_bits() != q.to_bits()) {
                        ok &= !(1 << id);
                    }
                }
            }
            ok
        }
    }

    /// Per-kernel mismatch report for the bench: for kernel `id`, run one
    /// round of the self-test vectors and write (input a, input b, portable,
    /// pie) of the first mismatching lane into `out`. False = no mismatch.
    #[cfg(fx_pie)]
    pub fn pie_first_mismatch(id: u32, rounds: u32, out: &mut [u32; 6]) -> bool {
        #[repr(C, align(64))]
        struct T([Row; 5]);
        let mut t = T([[0.0; L]; 5]);
        let mut s = 0x1234_5678u32;
        for round in 0..rounds {
            let [a, b, c, pa, pb] = &mut t.0;
            fill(a, &mut s, round);
            fill(b, &mut s, round + 1);
            fill(c, &mut s, round + 2);
            let sh = next(&mut s) & 31;
            let kind = next(&mut s) % 6;
            let m = next(&mut s);
            let v = next(&mut s);
            *pa = *a;
            *pb = *a;
            unsafe {
                run_pair(id, pa.as_mut_ptr(), pb.as_mut_ptr(), b.as_ptr(), c.as_ptr(), v, kind, m, sh);
            }
            for l in 0..L {
                if pa[l].to_bits() != pb[l].to_bits() {
                    *out = [
                        a[l].to_bits(),
                        b[l].to_bits(),
                        pa[l].to_bits(),
                        pb[l].to_bits(),
                        sh,
                        kind,
                    ];
                    return true;
                }
            }
        }
        false
    }
}

/// `link::region_word` for the bound link region, else the import's default
/// (what `import_word` returns, without the invocation static).
#[inline(never)]
fn import_word_direct(
    prog: &Program,
    slot: u8,
    idx: u32,
    link_ptr: *const u8,
    link_len: usize,
) -> f32 {
    if !link_ptr.is_null() {
        // SAFETY: bound via set_link with `link_len` live bytes.
        let mem = unsafe { core::slice::from_raw_parts(link_ptr, link_len) };
        if let Some(w) = link::region_word(mem, slot, idx) {
            return w;
        }
    }
    prog.import_default_word(slot)
}

impl Vm {
    /// What the lane executor learned about the loaded program (see [`LaneW`]).
    pub fn lane_w(&self) -> &LaneW {
        &self.lane_w
    }

    /// Shade `leds` (one per lane) in one pass and write their colours to `out`.
    /// `Ok` means every lane finished with `Outcome::Ok` and `out` holds exactly
    /// what [`Vm::run_shade_bounded`] returns for each LED; `Err` means nothing
    /// was written and the caller must shade these LEDs with the scalar VM
    /// (see [`Bail`]). A partial batch fills the spare lanes with copies of a
    /// real LED and ignores their outputs.
    pub fn run_shade_lanes(
        &mut self,
        prog: &Program,
        frame: &Frame,
        leds: &[Led; L],
        sc: &mut LaneScratch,
        budget: &Budget,
        out: &mut [Rgb; L],
    ) -> Result<(), Bail> {
        self.prep_frame(prog, frame, budget);
        // The learned write set lives in the VM; lend it to the read-only pass.
        let mut w = core::mem::replace(&mut self.lane_w, LaneW::new());
        let r = self.lanes_pass(&mut w, prog, frame, leds, sc, budget, out);
        self.lane_w = w;
        r?;
        // Commit the owned writes in lane order (a padded lane repeats its twin's
        // identical writes).
        if !self.lane_w.writes() {
            return Ok(());
        }
        for l in 0..L {
            for e in &sc.wl[l][..sc.wl_n[l] as usize] {
                if e.addr & W_STATE != 0 {
                    self.state[(e.addr & !W_STATE) as usize] = f32::from_bits(e.val);
                } else {
                    let (o, n) = (e.addr as usize, e.len as usize);
                    if !self.arena_ptr.is_null() && o + n <= self.arena_len {
                        // SAFETY: in bounds of the bound arena.
                        let a = unsafe {
                            core::slice::from_raw_parts_mut(self.arena_ptr, self.arena_len)
                        };
                        a[o..o + n].copy_from_slice(&e.val.to_le_bytes()[..n]);
                    }
                }
            }
        }
        Ok(())
    }

    /// The per-frame work hoisted out of the LED loop (the memo prepare), exactly
    /// as run_shade_counted does it. [`Vm::run_shade_lanes`] runs it itself; two
    /// cores sharing one VM through [`Vm::run_shade_lanes_ro`] run it once first
    /// (docs/design/p4-dual-core.md).
    pub fn prep_frame(&mut self, prog: &Program, frame: &Frame, budget: &Budget) {
        if prog.flags & FLAG_MEMO != 0 {
            self.prep_if_stale(prog, frame, budget);
        }
    }

    /// [`Vm::run_shade_lanes`] on a VM shared read-only between cores
    /// (`fx_vm::smp`). [`Vm::prep_frame`] must already have run for this frame,
    /// and `w` is the calling core's own learned set. Only for programs that write
    /// nothing a later LED can see (`smp::shade_parallel_safe`): a batch that
    /// would write anyway bails with `Unsupported` and commits nothing (`out` is
    /// then unspecified; the caller reshades the batch).
    #[allow(clippy::too_many_arguments)]
    pub fn run_shade_lanes_ro(
        &self,
        w: &mut LaneW,
        prog: &Program,
        frame: &Frame,
        leds: &[Led; L],
        sc: &mut LaneScratch,
        budget: &Budget,
        out: &mut [Rgb; L],
    ) -> Result<(), Bail> {
        self.lanes_pass(w, prog, frame, leds, sc, budget, out)?;
        if w.writes() {
            return Err(Bail::Unsupported);
        }
        Ok(())
    }

    /// One lane pass with learning and retries; the writes stay in `sc`'s logs.
    #[allow(clippy::too_many_arguments)]
    fn lanes_pass(
        &self,
        w: &mut LaneW,
        prog: &Program,
        frame: &Frame,
        leds: &[Led; L],
        sc: &mut LaneScratch,
        budget: &Budget,
        out: &mut [Rgb; L],
    ) -> Result<(), Bail> {
        let key = (prog.code.as_ptr() as usize, prog.code.len());
        if w.key != key {
            *w = LaneW::new();
            w.key = key;
        }
        let arena: &[u8] = if self.arena_ptr.is_null() || self.arena_len == 0 {
            &[]
        } else {
            // SAFETY: bound via set_arena; read-only during the pass (writes
            // are deferred to the commit below).
            unsafe { core::slice::from_raw_parts(self.arena_ptr, self.arena_len) }
        };
        let memo = if self.memo_ptr.is_null() {
            None
        } else {
            Some(Memo {
                owner: core::ptr::null(),
                ptr: self.memo_ptr,
                len: led_cache_bytes(self.memo_words, self.memo_leds),
                words: self.memo_words,
                leds: self.memo_leds,
                link_ptr: self.link_ptr,
                link_len: self.link_len,
            })
        };
        let g = GraphRef {
            n_seg: self.n_seg,
            seg_len: &self.seg_len,
            seg_node: &self.seg_node,
            node_deg: &self.node_deg,
            node_seg: &self.node_seg,
            node_side: &self.node_side,
        };
        let cx = Cx {
            prog,
            uniforms: &self.uniforms,
            state: &self.state,
            frame,
            leds,
            graph: &g,
            dist: &self.dist_src,
            arena,
            memo,
            link_ptr: self.link_ptr,
            link_len: self.link_len,
        };
        // A bail that taught `w` something (a newly written region, or the
        // switch to SIMT) had no effects (writes commit only on success):
        // rerun the batch with what it learned, so the caller's policy only
        // sees real fallbacks. Bounded: each retry adds to `w`.
        let mut tries = 0;
        let r = loop {
            let before = w.gen;
            let r = if w.simt {
                run_lanes::<true>(&cx, sc, w, budget, out)
            } else {
                let r = run_lanes::<false>(&cx, sc, w, budget, out);
                if r.is_ok() {
                    w.streak = 0;
                }
                r
            };
            match r {
                Err(Bail::Diverged) if tries < 8 && w.gen != before => {
                    tries += 1;
                }
                r => break r,
            }
        };
        r
    }
}

/// Everything a lane pass reads (read-only).
struct Cx<'a> {
    prog: &'a Program<'a>,
    uniforms: &'a [f32; MAX_UNIFORM_SLOTS],
    state: &'a [f32; MAX_STATE],
    frame: &'a Frame,
    leds: &'a [Led; L],
    graph: &'a GraphRef<'a>,
    dist: &'a DistSrc,
    arena: &'a [u8],
    memo: Option<Memo>,
    link_ptr: *const u8,
    link_len: usize,
}

#[inline(never)]
fn run_lanes<const SIMT: bool>(
    cx: &Cx,
    sc: &mut LaneScratch,
    w: &mut LaneW,
    guard: &Budget,
    out: &mut [Rgb; L],
) -> Result<(), Bail> {
    use core::sync::atomic::Ordering;
    let prog = cx.prog;
    let code = prog.code;
    let st: *mut Row = sc.stack.as_mut_ptr();
    let lo: *mut Row = sc.locals.as_mut_ptr();
    let mut sp: usize = 0;
    let mut pc: usize = prog.shade_entry as usize;
    let mut budget: u32 = guard.instructions;
    let mut csp: usize = 0;
    // Divergence (SIMT): `active` = lanes executing now, `done` = lanes that
    // returned (their colour is in `res`). A branch the active lanes disagree on
    // pushes a `Div` entry and runs the fall-through lanes first, then the
    // taken lanes from a stack snapshot, and merges the two at the
    // reconvergence point (same pc and call depth: from there both groups run
    // the same code, so running them together is exact). Every op still
    // computes all 16 lanes; only lane-visible state is masked: locals, the
    // memo cache, deferred writes, and the stack at the merge.
    let mut active: u32 = FULL;
    // The active mask: constant (all lanes) in the non-SIMT executor.
    macro_rules! act {
        () => {
            if SIMT {
                active
            } else {
                FULL
            }
        };
    }
    let mut done: u32 = 0;
    let mut res: [Rgb; L] = [(0, 0, 0); L];
    let mut depth: usize = 0;
    let mut reconv: usize = NO_PC;
    let mut rcsp: usize = 0;
    if w.writes() {
        sc.wl_n = [0; L];
    }

    macro_rules! bail {
        () => {
            return Err(Bail::Unusual)
        };
        ($b:expr) => {
            return Err($b)
        };
    }
    // Row `i` of the operand stack / locals (callers keep i < MAX_*).
    macro_rules! s {
        ($i:expr) => {
            // SAFETY: every index is checked against sp/MAX_STACK before use.
            unsafe { &mut *st.add($i) }
        };
    }
    macro_rules! sp_ {
        ($i:expr) => {
            st.wrapping_add($i) as *mut f32
        };
    }
    macro_rules! loc {
        ($i:expr) => {
            unsafe { &mut *lo.add($i) }
        };
    }
    macro_rules! need {
        ($k:expr) => {
            if sp < $k {
                bail!();
            }
        };
    }
    macro_rules! room {
        ($k:expr) => {
            if sp + $k > MAX_STACK {
                bail!();
            }
        };
    }
    macro_rules! frac {
        ($e:expr) => {{
            let f = $e as u32;
            if f > 30 {
                bail!();
            }
            f
        }};
    }
    macro_rules! cb {
        ($o:expr) => {
            *code.get($o).unwrap_or(&0)
        };
    }
    macro_rules! rd16 {
        ($o:expr) => {{
            let o = $o;
            u16::from_le_bytes([cb!(o), cb!(o + 1)])
        }};
    }
    macro_rules! poll_deadline {
        () => {{
            if let Some(flag) = guard.deadline {
                // SAFETY: as in run().
                if unsafe { (*flag).load(Ordering::Relaxed) } {
                    bail!();
                }
            }
        }};
    }
    // Push a row computed per lane by `$f(l) -> f32`.
    macro_rules! push_f {
        (|$l:ident| $e:expr) => {{
            room!(1);
            let r = s!(sp);
            for $l in 0..L {
                r[$l] = $e;
            }
            sp += 1;
        }};
    }
    macro_rules! push_i {
        (|$l:ident| $e:expr) => {{
            room!(1);
            let r = ri_mut(s!(sp));
            for $l in 0..L {
                r[$l] = $e;
            }
            sp += 1;
        }};
    }
    macro_rules! bcast {
        ($v:expr) => {{
            room!(1);
            unsafe { k::bcast(sp_!(sp), ($v as f32).to_bits()) };
            sp += 1;
        }};
    }
    // Unary in place on the top row: f32 / i32.
    macro_rules! un_f {
        (|$x:ident| $e:expr) => {{
            need!(1);
            let r = s!(sp - 1);
            for l in 0..L {
                let $x = r[l];
                r[l] = $e;
            }
        }};
    }
    macro_rules! un_i {
        (|$x:ident| $e:expr) => {{
            need!(1);
            let r = ri_mut(s!(sp - 1));
            for l in 0..L {
                let $x = r[l];
                r[l] = $e;
            }
        }};
    }
    // The same, through an out-of-line row function (`row_*` below): for the long
    // math ops, so their 16-lane bodies exist once in flash, not once per expansion.
    macro_rules! un_i_out {
        ($f:ident, $($arg:expr),*) => {{
            need!(1);
            $f(ri_mut(s!(sp - 1)), $($arg),*);
        }};
    }
    macro_rules! bin_i_out {
        ($f:ident, $($arg:expr),*) => {{
            need!(2);
            let b = *ri(s!(sp - 1));
            $f(ri_mut(s!(sp - 2)), &b, $($arg),*);
            sp -= 1;
        }};
    }
    // Binary: pop b, a; push f(a, b). i32 view.
    macro_rules! bin_i {
        (|$a:ident, $b:ident| $e:expr) => {{
            need!(2);
            let b = *ri(s!(sp - 1));
            let r = ri_mut(s!(sp - 2));
            for l in 0..L {
                let ($a, $b) = (r[l], b[l]);
                r[l] = $e;
            }
            sp -= 1;
        }};
    }

    // A path ended (its lanes returned, or it reached the reconvergence
    // point): run the next path, or merge, or finish. Leaves `active` != 0 and
    // `pc` at the next instruction, or returns.
    macro_rules! advance {
        () => {{
            loop {
                if depth == 0 {
                    if done == FULL {
                        *out = res;
                        return Ok(());
                    }
                    if active != 0 {
                        break;
                    }
                    bail!();
                }
                let d = depth - 1;
                let e = sc.div[d];
                if !e.else_phase {
                    // The fall-through path is over: swap its stack with the
                    // snapshot (parking it), run the taken path from there.
                    if sp > SNAP_ROWS {
                        bail!(Bail::Diverged);
                    }
                    for i in 0..sp.max(e.sp0) {
                        core::mem::swap(s!(i), &mut sc.snap[d][i]);
                    }
                    sc.div[d].sp_t = sp;
                    sp = e.sp0;
                    csp = e.csp;
                    pc = e.else_pc;
                    sc.div[d].else_phase = true;
                    active = e.else_mask & !done;
                    if active != 0 {
                        break;
                    }
                } else {
                    // Both paths over: merge at the reconvergence point.
                    let tl = e.then_mask & !done;
                    let el = e.else_mask & !done;
                    if tl != 0 && el != 0 {
                        if sp != e.sp_t {
                            bail!();
                        }
                        for i in 0..sp {
                            let (t, r) = (&sc.snap[d][i], s!(i));
                            for l in 0..L {
                                if tl >> l & 1 != 0 {
                                    r[l] = t[l];
                                }
                            }
                        }
                    } else if tl != 0 {
                        for i in 0..e.sp_t {
                            *s!(i) = sc.snap[d][i];
                        }
                        sp = e.sp_t;
                    }
                    pc = e.reconv;
                    csp = e.csp;
                    active = e.outer & !done;
                    depth -= 1;
                    if depth > 0 {
                        reconv = sc.div[depth - 1].reconv;
                        rcsp = sc.div[depth - 1].csp;
                    } else {
                        reconv = NO_PC;
                    }
                    if active != 0 {
                        break;
                    }
                }
            }
        }};
    }
    // The active lanes return `$e` (per lane `$l`). Not diverged: that's the
    // batch. Else this path is over: go to its end (the loop top runs
    // `advance!`, kept to one expansion: run_lanes is I-cache bound).
    macro_rules! finish {
        (|$l:ident| $e:expr) => {{
            if !SIMT || depth == 0 {
                for $l in 0..L {
                    if !SIMT || done >> $l & 1 == 0 {
                        out[$l] = $e;
                    } else {
                        out[$l] = res[$l];
                    }
                }
                return Ok(());
            }
            for $l in 0..L {
                if act!() >> $l & 1 != 0 {
                    res[$l] = $e;
                }
            }
            done |= active;
            active = 0;
            pc = reconv;
            csp = rcsp;
            continue;
        }};
    }
    // A branch: `fall` lanes continue at pc, `jump` lanes go to `target`.
    macro_rules! branch {
        ($fall:expr, $jump:expr, $target:expr, $rel:expr) => {{
            let (fall, jump, target): (u32, u32, usize) = ($fall, $jump, $target);
            if fall == 0 {
                if $rel < 0 {
                    poll_deadline!();
                }
                pc = target;
            } else if jump != 0 {
                if !SIMT {
                    // Split: the scalar VM runs this batch; two in a row and
                    // this program gets the SIMT executor.
                    w.streak += 1;
                    if w.streak >= 2 {
                        w.simt = true;
                        w.gen += 1;
                    }
                    bail!(Bail::Diverged);
                }
                if depth == DIV_MAX || sp > SNAP_ROWS {
                    bail!(Bail::Diverged);
                }
                let rc = if $rel > 0 {
                    reconv_of(code, target)
                } else {
                    NO_PC
                };
                for i in 0..sp {
                    sc.snap[depth][i] = *s!(i);
                }
                sc.div[depth] = Div {
                    reconv: rc,
                    csp,
                    else_pc: target,
                    then_mask: fall,
                    else_mask: jump,
                    outer: active,
                    sp0: sp,
                    sp_t: 0,
                    else_phase: false,
                };
                depth += 1;
                reconv = rc;
                rcsp = csp;
                active = fall;
            }
        }};
    }
    // Local row write `dst <- src` (rows), active lanes only.
    macro_rules! mcopy {
        ($dst:expr, $src:expr) => {{
            let (d, sr): (*mut f32, *const f32) = ($dst, $src);
            if act!() == FULL {
                unsafe { k::copy(d, sr) };
            } else {
                for l in 0..L {
                    if act!() >> l & 1 != 0 {
                        unsafe { *d.add(l) = *sr.add(l) };
                    }
                }
            }
        }};
    }
    // Append a deferred write for lane `$l`.
    macro_rules! wlog {
        ($l:expr, $addr:expr, $len:expr, $val:expr) => {{
            let n = sc.wl_n[$l] as usize;
            if n >= WL_MAX {
                bail!();
            }
            sc.wl[$l][n] = WEnt {
                addr: $addr,
                len: $len,
                val: $val,
            };
            sc.wl_n[$l] += 1;
        }};
    }
    // Lane `$l`'s view of `len` bytes at `addr`: its own latest write, or `$cur`.
    macro_rules! fwd {
        ($l:expr, $addr:expr, $len:expr, $cur:expr) => {{
            let (a, n): (u32, u8) = ($addr, $len);
            let mut v: u32 = $cur;
            for e in sc.wl[$l][..sc.wl_n[$l] as usize].iter().rev() {
                if e.addr == a && e.len == n {
                    v = e.val;
                    break;
                }
                if (e.addr as u64) < a as u64 + n as u64
                    && (a as u64) < e.addr as u64 + e.len as u64
                {
                    bail!();
                }
            }
            v
        }};
    }
    // Lane `$l` indexes its own LED (`$i == led.idx`, in `[0, $count)`).
    macro_rules! owned {
        ($l:expr, $i:expr, $count:expr) => {{
            let i: i32 = $i;
            i >= 0 && (i as usize) < $count && i as u32 == cx.leds[$l].idx
        }};
    }

    loop {
        if SIMT && pc == reconv && csp == rcsp {
            advance!();
            continue;
        }
        if pc >= code.len() {
            // Fell off the code: the scalar VM returns black with Outcome::Ok.
            finish!(|_l| (0, 0, 0));
        }
        if budget == 0 {
            bail!();
        }
        budget -= 1;
        let Some(op) = Op::from_u8(code[pc]) else {
            bail!()
        };
        pc += 1;
        match op {
            Op::PushConst => {
                let idx = rd16!(pc) as usize;
                pc += 2;
                bcast!(prog.const_f32(idx));
            }
            Op::LoadUniform | Op::LoadState | Op::LoadUniformW | Op::LoadStateW => {
                let (slot, n) = if matches!(op, Op::LoadUniform | Op::LoadState) {
                    let r = (cb!(pc) as usize, cb!(pc + 1) as usize);
                    pc += 2;
                    r
                } else {
                    let r = (rd16!(pc) as usize, cb!(pc + 2) as usize);
                    pc += 3;
                    r
                };
                room!(n);
                let src: &[f32] = if matches!(op, Op::LoadUniform | Op::LoadUniformW) {
                    cx.uniforms
                } else {
                    // A word shade() writes, read without an owned index.
                    if w.any_state && w.has_state_range(slot, slot + n) {
                        bail!(Bail::Diverged);
                    }
                    cx.state
                };
                for i in 0..n {
                    bcast!(*src.get(slot + i).unwrap_or(&0.0));
                }
            }
            Op::LoadLocal => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                pc += 2;
                room!(n);
                for i in 0..n {
                    if slot + i < MAX_LOCALS {
                        unsafe { k::copy(sp_!(sp), lo.add(slot + i) as *const f32) };
                    } else {
                        unsafe { k::bcast(sp_!(sp), 0) };
                    }
                    sp += 1;
                }
            }
            Op::StoreLocal => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(n);
                for i in (0..n).rev() {
                    sp -= 1;
                    if slot + i < MAX_LOCALS {
                        mcopy!(unsafe { lo.add(slot + i) as *mut f32 }, sp_!(sp));
                    }
                }
            }
            Op::LoadCtx => {
                let id = cb!(pc);
                pc += 1;
                match id {
                    C_LED_POS => {
                        room!(3);
                        for c in 0..3 {
                            let r = s!(sp + c);
                            for l in 0..L {
                                r[l] = cx.leds[l].pos[c];
                            }
                        }
                        sp += 3;
                    }
                    C_LED_UV => {
                        room!(2);
                        for c in 0..2 {
                            let r = s!(sp + c);
                            for l in 0..L {
                                r[l] = cx.leds[l].uv[c];
                            }
                        }
                        sp += 2;
                    }
                    C_TIME => bcast!(cx.frame.time),
                    _ => {
                        let mut v = [0.0f32; 3];
                        let n = load_ctx(id, cx.frame, &cx.leds[0], cx.graph, cx.dist, &mut v);
                        room!(n);
                        for c in 0..n {
                            s!(sp + c)[0] = v[c];
                        }
                        for l in 1..L {
                            load_ctx(id, cx.frame, &cx.leds[l], cx.graph, cx.dist, &mut v);
                            for c in 0..n {
                                s!(sp + c)[l] = v[c];
                            }
                        }
                        sp += n;
                    }
                }
            }
            Op::Add | Op::Sub | Op::Mul | Op::Div => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(2 * n);
                let base = sp - 2 * n;
                for i in 0..n {
                    let b = *s!(base + n + i);
                    let a = s!(base + i);
                    match op {
                        Op::Add => {
                            for l in 0..L {
                                a[l] += b[l];
                            }
                        }
                        Op::Sub => {
                            for l in 0..L {
                                a[l] -= b[l];
                            }
                        }
                        Op::Mul => {
                            for l in 0..L {
                                a[l] *= b[l];
                            }
                        }
                        _ => {
                            for l in 0..L {
                                a[l] = if b[l] == 0.0 { 0.0 } else { a[l] / b[l] };
                            }
                        }
                    }
                }
                sp = base + n;
            }
            Op::BinTop => {
                let mode = cb!(pc);
                let i = rd16!(pc + 1) as usize;
                pc += 3;
                need!(1);
                let src = (mode >> 2) & 3;
                if src == 1 {
                    // A local operand: per lane.
                    let b: Row = if i < MAX_LOCALS { *loc!(i) } else { [0.0; L] };
                    let a = s!(sp - 1);
                    for l in 0..L {
                        a[l] = bin_arith(mode, a[l], b[l]);
                    }
                } else {
                    if src == 2 && w.has_state(i) {
                        bail!(Bail::Diverged);
                    }
                    let b = bin_src(src, i, prog, cx.uniforms, cx.state, &[]);
                    let a = s!(sp - 1);
                    bin_top_bcast(mode, a, b);
                }
            }
            Op::BinPair => {
                let mode = cb!(pc);
                let ia = rd16!(pc + 1) as usize;
                let ib = rd16!(pc + 3) as usize;
                pc += 5;
                room!(1);
                let (sa, sb) = ((mode >> 2) & 3, (mode >> 4) & 3);
                if (sa == 2 && w.has_state(ia)) || (sb == 2 && w.has_state(ib)) {
                    bail!(Bail::Diverged);
                }
                let row_of = |src: u8, i: usize| -> Row {
                    if src == 1 {
                        if i < MAX_LOCALS {
                            // SAFETY: i < MAX_LOCALS.
                            unsafe { *lo.add(i) }
                        } else {
                            [0.0; L]
                        }
                    } else {
                        [bin_src(src, i, prog, cx.uniforms, cx.state, &[]); L]
                    }
                };
                let a = row_of(sa, ia);
                let b = row_of(sb, ib);
                let r = s!(sp);
                for l in 0..L {
                    r[l] = bin_arith(mode, a[l], b[l]);
                }
                sp += 1;
            }
            Op::PushConsts => {
                let n = cb!(pc) as usize;
                room!(n);
                for j in 0..n {
                    bcast!(prog.const_f32(rd16!(pc + 1 + 2 * j) as usize));
                }
                pc += 1 + 2 * n;
            }
            Op::LoadCtxLanes => {
                let id = cb!(pc);
                let src = cb!(pc + 1) as usize;
                let k0 = cb!(pc + 2) as usize;
                let m = cb!(pc + 3) as usize;
                pc += 4;
                let mut v = [[0.0f32; 3]; L];
                let mut kk = 0;
                for l in 0..L {
                    kk = load_ctx(id, cx.frame, &cx.leds[l], cx.graph, cx.dist, &mut v[l]);
                }
                if sp + kk > MAX_STACK {
                    bail!();
                }
                let top = sp + kk;
                let Some(base) = top.checked_sub(src) else {
                    bail!()
                };
                if m > 4 || base + m > MAX_STACK {
                    bail!();
                }
                let mut tmp = [[0.0f32; L]; 4];
                for (j, t) in tmp.iter_mut().enumerate().take(m) {
                    let at = base + k0 + j;
                    if at >= sp {
                        for l in 0..L {
                            t[l] = *v[l].get(at - sp).unwrap_or(&0.0);
                        }
                    } else {
                        *t = *s!(at);
                    }
                }
                for (j, t) in tmp.iter().enumerate().take(m) {
                    *s!(base + j) = *t;
                }
                sp = base + m;
            }
            Op::MulAdd => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(3 * n);
                let base = sp - 3 * n;
                for i in 0..n {
                    let b = *s!(base + n + i);
                    let c = *s!(base + 2 * n + i);
                    let a = s!(base + i);
                    for l in 0..L {
                        let bc = b[l] * c[l];
                        a[l] += bc;
                    }
                }
                sp = base + n;
            }
            Op::LoadStateIdx | Op::LoadStateIdxW | Op::LoadLocalIdx => {
                let (base, stride, off, n, count) = if op == Op::LoadStateIdxW {
                    let r = (
                        rd16!(pc) as usize,
                        cb!(pc + 2) as usize,
                        cb!(pc + 3) as usize,
                        cb!(pc + 4) as usize,
                        cb!(pc + 5) as usize,
                    );
                    pc += 6;
                    r
                } else {
                    let r = (
                        cb!(pc) as usize,
                        cb!(pc + 1) as usize,
                        cb!(pc + 2) as usize,
                        cb!(pc + 3) as usize,
                        cb!(pc + 4) as usize,
                    );
                    pc += 5;
                    r
                };
                need!(1);
                sp -= 1;
                let hi = count.saturating_sub(1) as i32;
                let mut p = [0usize; L];
                let ir = *ri(s!(sp));
                for l in 0..L {
                    p[l] = base + ir[l].clamp(0, hi) as usize * stride + off;
                }
                // An array shade() writes: owned reads only, forwarded.
                let wst = op != Op::LoadLocalIdx
                    && w.any_state
                    && w.has_state_arr(base, stride, off, n, count);
                if wst {
                    for l in 0..L {
                        if act!() >> l & 1 != 0 && !owned!(l, ir[l], count) {
                            bail!(Bail::Diverged);
                        }
                    }
                }
                room!(n);
                for kq in 0..n {
                    let r = s!(sp);
                    if op == Op::LoadLocalIdx {
                        for l in 0..L {
                            let q = p[l] + kq;
                            r[l] = if q < MAX_LOCALS { loc!(q)[l] } else { 0.0 };
                        }
                    } else if wst {
                        for l in 0..L {
                            let q = p[l] + kq;
                            let cur = cx.state.get(q).unwrap_or(&0.0).to_bits();
                            r[l] = if q < MAX_STATE {
                                f32::from_bits(fwd!(l, W_STATE | q as u32, 4, cur))
                            } else {
                                0.0
                            };
                        }
                    } else {
                        for l in 0..L {
                            r[l] = *cx.state.get(p[l] + kq).unwrap_or(&0.0);
                        }
                    }
                    sp += 1;
                }
            }
            Op::StoreLocalIdx => {
                let base = cb!(pc) as usize;
                let stride = cb!(pc + 1) as usize;
                let off = cb!(pc + 2) as usize;
                let n = cb!(pc + 3) as usize;
                let count = cb!(pc + 4) as usize;
                pc += 5;
                need!(n + 1);
                let hi = count.saturating_sub(1) as i32;
                let ir = *ri(s!(sp - n - 1));
                for l in 0..L {
                    if act!() >> l & 1 == 0 {
                        continue;
                    }
                    let p = base + ir[l].clamp(0, hi) as usize * stride + off;
                    for kq in 0..n {
                        if p + kq < MAX_LOCALS {
                            loc!(p + kq)[l] = s!(sp - n + kq)[l];
                        }
                    }
                }
                sp -= n + 1;
            }
            Op::Neg => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(n);
                for i in sp - n..sp {
                    unsafe { k::neg_f(sp_!(i)) };
                }
            }
            Op::Scale => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(n + 1);
                sp -= 1;
                let sv = *s!(sp);
                for i in sp - n..sp {
                    let a = s!(i);
                    for l in 0..L {
                        a[l] *= sv[l];
                    }
                }
            }
            Op::UnMath => {
                let f = cb!(pc);
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(n);
                for i in sp - n..sp {
                    if f == F_ABS {
                        unsafe { k::abs_f(sp_!(i)) };
                        continue;
                    }
                    row_un_math(f, s!(i));
                }
            }
            Op::BinMath => {
                let f = cb!(pc);
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(2 * n);
                let base = sp - 2 * n;
                for i in 0..n {
                    let b = *s!(base + n + i);
                    let a = s!(base + i);
                    for l in 0..L {
                        a[l] = bin_math(f, a[l], b[l]);
                    }
                }
                sp = base + n;
            }
            Op::Clamp => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(3 * n);
                let base = sp - 3 * n;
                for i in 0..n {
                    let lo_ = *s!(base + n + i);
                    let hi = *s!(base + 2 * n + i);
                    let x = s!(base + i);
                    for l in 0..L {
                        x[l] = if x[l] < lo_[l] {
                            lo_[l]
                        } else if x[l] > hi[l] {
                            hi[l]
                        } else {
                            x[l]
                        };
                    }
                }
                sp = base + n;
            }
            Op::Mix => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(2 * n + 1);
                sp -= 1;
                let t = *s!(sp);
                let base = sp - 2 * n;
                for i in 0..n {
                    let b = *s!(base + n + i);
                    let a = s!(base + i);
                    for l in 0..L {
                        a[l] += (b[l] - a[l]) * t[l];
                    }
                }
                sp = base + n;
            }
            Op::Smoothstep => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(3 * n);
                let base = sp - 3 * n;
                for i in 0..n {
                    let e1 = *s!(base + n + i);
                    let x = *s!(base + 2 * n + i);
                    let e0 = s!(base + i);
                    for l in 0..L {
                        let t = clamp01(if e1[l] == e0[l] {
                            0.0
                        } else {
                            (x[l] - e0[l]) / (e1[l] - e0[l])
                        });
                        e0[l] = t * t * (3.0 - 2.0 * t);
                    }
                }
                sp = base + n;
            }
            Op::Dot | Op::Length | Op::Distance => {
                let n = cb!(pc) as usize;
                pc += 1;
                let w = if op == Op::Length { n } else { 2 * n };
                need!(w);
                let base = sp - w;
                let mut acc = [0.0f32; L];
                for i in 0..n {
                    let a = *s!(base + i);
                    match op {
                        Op::Dot => {
                            let b = s!(base + n + i);
                            for l in 0..L {
                                acc[l] += a[l] * b[l];
                            }
                        }
                        Op::Length => {
                            for l in 0..L {
                                acc[l] += a[l] * a[l];
                            }
                        }
                        _ => {
                            let b = s!(base + n + i);
                            for l in 0..L {
                                let d = a[l] - b[l];
                                acc[l] += d * d;
                            }
                        }
                    }
                }
                if op != Op::Dot {
                    for x in acc.iter_mut() {
                        *x = sqrtf(*x);
                    }
                }
                *s!(base) = acc;
                sp = base + 1;
            }
            Op::Cross => {
                pc += 1;
                need!(6);
                let base = sp - 6;
                for l in 0..L {
                    let a = [s!(base)[l], s!(base + 1)[l], s!(base + 2)[l]];
                    let b = [s!(base + 3)[l], s!(base + 4)[l], s!(base + 5)[l]];
                    s!(base)[l] = a[1] * b[2] - a[2] * b[1];
                    s!(base + 1)[l] = a[2] * b[0] - a[0] * b[2];
                    s!(base + 2)[l] = a[0] * b[1] - a[1] * b[0];
                }
                sp = base + 3;
            }
            Op::Normalize => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(n);
                let base = sp - n;
                for l in 0..L {
                    let mut acc = 0.0f32;
                    for i in 0..n {
                        let v = s!(base + i)[l];
                        acc += v * v;
                    }
                    let len = sqrtf(acc);
                    if len > 1e-9 {
                        for i in 0..n {
                            s!(base + i)[l] /= len;
                        }
                    }
                }
            }
            Op::Swizzle => {
                let src_n = cb!(pc) as usize;
                let dst_n = cb!(pc + 1) as usize;
                pc += 2;
                need!(src_n);
                let base = sp - src_n;
                if dst_n > 4 || base + dst_n > MAX_STACK {
                    bail!();
                }
                #[repr(C, align(64))]
                struct Tmp([Row; 4]);
                let mut tmp = Tmp([[0.0; L]; 4]);
                for i in 0..dst_n {
                    let ci = cb!(pc + i) as usize;
                    if base + ci >= sp {
                        bail!(); // reads past the operands (stale in the scalar VM)
                    }
                    unsafe { k::copy(tmp.0[i].as_mut_ptr(), sp_!(base + ci)) };
                }
                pc += dst_n;
                for i in 0..dst_n {
                    unsafe { k::copy(sp_!(base + i), tmp.0[i].as_ptr()) };
                }
                sp = base + dst_n;
            }
            Op::Cmp => {
                let kind = cb!(pc);
                pc += 1;
                need!(2);
                let b = *s!(sp - 1);
                let a = s!(sp - 2);
                for l in 0..L {
                    let (x, y) = (a[l], b[l]);
                    let r = match kind {
                        0 => x < y,
                        1 => x <= y,
                        2 => x > y,
                        3 => x >= y,
                        4 => x == y,
                        _ => x != y,
                    };
                    a[l] = if r { 1.0 } else { 0.0 };
                }
                sp -= 1;
            }
            Op::Logic => {
                let kind = cb!(pc);
                pc += 1;
                if kind == 2 {
                    un_f!(|a| if a != 0.0 { 0.0 } else { 1.0 });
                } else {
                    need!(2);
                    let b = *s!(sp - 1);
                    let a = s!(sp - 2);
                    for l in 0..L {
                        let r = if kind == 0 {
                            (a[l] != 0.0) && (b[l] != 0.0)
                        } else {
                            (a[l] != 0.0) || (b[l] != 0.0)
                        };
                        a[l] = if r { 1.0 } else { 0.0 };
                    }
                    sp -= 1;
                }
            }
            Op::BrFalse => {
                let rel = rd16!(pc) as i16;
                pc += 2;
                need!(1);
                sp -= 1;
                let c = s!(sp);
                let mut nz = 0u32;
                for l in 0..L {
                    if c[l] != 0.0 {
                        nz |= 1 << l;
                    }
                }
                branch!(
                    act!() & nz,
                    act!() & !nz,
                    (pc as isize + rel as isize) as usize,
                    rel
                );
            }
            Op::Jmp => {
                let rel = rd16!(pc) as i16;
                pc += 2;
                if rel < 0 {
                    poll_deadline!();
                }
                pc = (pc as isize + rel as isize) as usize;
            }
            Op::BrCmpI => {
                let kind = cb!(pc);
                let rel = rd16!(pc + 1) as i16;
                pc += 3;
                need!(2);
                let b = ri(s!(sp - 1));
                let a = ri(s!(sp - 2));
                let t = |l: usize| match kind {
                    0 => a[l] < b[l],
                    1 => a[l] <= b[l],
                    2 => a[l] > b[l],
                    3 => a[l] >= b[l],
                    4 => a[l] == b[l],
                    _ => a[l] != b[l],
                };
                let mut tm = 0u32;
                for l in 0..L {
                    if t(l) {
                        tm |= 1 << l;
                    }
                }
                sp -= 2;
                branch!(
                    act!() & tm,
                    act!() & !tm,
                    (pc as isize + rel as isize) as usize,
                    rel
                );
            }
            Op::Hash1 => {
                need!(1);
                row_hash1(s!(sp - 1));
            }
            Op::Hash3 => {
                need!(3);
                let z = *s!(sp - 1);
                let y = *s!(sp - 2);
                let x = s!(sp - 3);
                for l in 0..L {
                    x[l] = hash3(x[l], y[l], z[l]);
                }
                sp -= 2;
            }
            Op::Hsv2Rgb => {
                need!(3);
                row_hsv2rgb(s!(sp - 3), s!(sp - 2), s!(sp - 1));
            }
            Op::Palette => {
                let id = cb!(pc);
                pc += 1;
                need!(1);
                room!(2);
                row_palette(id, s!(sp - 1), s!(sp), s!(sp + 1));
                sp += 2;
            }
            Op::Pop => {
                let n = cb!(pc) as usize;
                pc += 1;
                sp = sp.saturating_sub(n);
            }
            Op::Ret => {
                let n = cb!(pc) as usize;
                need!(n);
                let base = sp - n;
                let c = |i: usize, l: usize| if i < n.min(3) { s!(base + i)[l] } else { 0.0 };
                finish!(|l| (unit_u8(c(0, l)), unit_u8(c(1, l)), unit_u8(c(2, l))));
            }
            Op::RetRgb8 => {
                need!(3);
                let ch = |v: f32| (v.to_bits() as i32).clamp(0, 255) as u8;
                finish!(|l| (ch(s!(sp - 3)[l]), ch(s!(sp - 2)[l]), ch(s!(sp - 1)[l])));
            }
            Op::RetRgbFix => {
                let frac = frac!(cb!(pc));
                need!(3);
                let to8 = |v: f32| {
                    ((v.to_bits() as i32 as i64).wrapping_mul(255) >> frac).clamp(0, 255) as u8
                };
                finish!(|l| (to8(s!(sp - 3)[l]), to8(s!(sp - 2)[l]), to8(s!(sp - 1)[l])));
            }
            Op::Swap => {
                let an = cb!(pc) as usize;
                let bn = cb!(pc + 1) as usize;
                pc += 2;
                need!(an + bn);
                if an > 8 {
                    bail!();
                }
                let base = sp - an - bn;
                #[repr(C, align(64))]
                struct Tmp([Row; 8]);
                let mut tmp = Tmp([[0.0; L]; 8]);
                for i in 0..an {
                    unsafe { k::copy(tmp.0[i].as_mut_ptr(), sp_!(base + i)) };
                }
                for i in 0..bn {
                    unsafe { k::copy(sp_!(base + i), sp_!(base + an + i)) };
                }
                for i in 0..an {
                    unsafe { k::copy(sp_!(base + bn + i), tmp.0[i].as_ptr()) };
                }
            }
            Op::AddI | Op::SubI | Op::MinI | Op::MaxI => {
                need!(2);
                let (a, b) = (sp_!(sp - 2), sp_!(sp - 1) as *const f32);
                unsafe {
                    match op {
                        Op::AddI => k::add_i(a, b),
                        Op::SubI => k::sub_i(a, b),
                        Op::MinI => k::min_i(a, b),
                        _ => k::max_i(a, b),
                    }
                }
                sp -= 1;
            }
            Op::MulI => bin_i!(|a, b| a.wrapping_mul(b)),
            Op::DivI => bin_i!(|a, b| if b == 0 { 0 } else { a.wrapping_div(b) }),
            Op::ModI => bin_i!(|a, b| if b == 0 { 0 } else { a.wrapping_rem(b) }),
            Op::NegI => {
                need!(1);
                unsafe { k::neg_i(sp_!(sp - 1)) };
            }
            Op::CmpI => {
                let kind = cb!(pc);
                pc += 1;
                need!(2);
                unsafe { k::cmp_i(sp_!(sp - 2), sp_!(sp - 1), kind.min(5) as u32) };
                sp -= 1;
            }
            Op::MulFix => bin_i!(|a, b| ((a as i64 * b as i64) >> 16) as i32),
            Op::DivFix => bin_i!(|a, b| if b == 0 {
                0
            } else {
                (((a as i64) << 16) / b as i64) as i32
            }),
            Op::I2F => {
                need!(1);
                let r = s!(sp - 1);
                for l in 0..L {
                    r[l] = (r[l].to_bits() as i32) as f32;
                }
            }
            Op::F2I => {
                need!(1);
                let r = s!(sp - 1);
                for l in 0..L {
                    r[l] = f32::from_bits(f2i(r[l]) as u32);
                }
            }
            Op::Fix2F | Op::FixToF => {
                let frac = if op == Op::Fix2F {
                    16
                } else {
                    let f = frac!(cb!(pc));
                    pc += 1;
                    f & 31
                };
                need!(1);
                let r = s!(sp - 1);
                for l in 0..L {
                    r[l] = fix_to_f32(r[l].to_bits() as i32, frac);
                }
            }
            Op::F2Fix | Op::FixFromF => {
                let frac = if op == Op::F2Fix {
                    16
                } else {
                    let f = frac!(cb!(pc));
                    pc += 1;
                    f & 31
                };
                need!(1);
                let r = s!(sp - 1);
                for l in 0..L {
                    r[l] = f32::from_bits(f32_to_fix(r[l], frac) as u32);
                }
            }
            Op::I2Fix => {
                need!(1);
                unsafe { k::shl(sp_!(sp - 1), 16) };
            }
            Op::Fix2I => {
                need!(1);
                unsafe { k::sar(sp_!(sp - 1), 16) };
            }
            Op::FixRescale => {
                let sh = cb!(pc) as i8;
                pc += 1;
                need!(1);
                unsafe {
                    if sh >= 0 {
                        k::shl(sp_!(sp - 1), (sh as u32) & 31);
                    } else {
                        k::sar(sp_!(sp - 1), ((-(sh as i32)) as u32) & 31);
                    }
                }
            }
            Op::Call => {
                let target = rd16!(pc) as usize;
                pc += 2;
                poll_deadline!();
                if csp >= sc.call_stack.len() {
                    bail!();
                }
                sc.call_stack[csp] = pc;
                csp += 1;
                pc = target;
            }
            Op::RetFn => {
                if csp == 0 {
                    // The scalar VM stops here: black, Outcome::Ok.
                    finish!(|_l| (0, 0, 0));
                }
                csp -= 1;
                pc = sc.call_stack[csp];
            }
            Op::GraphQuery => {
                let kind = cb!(pc);
                pc += 1;
                let nargs = match kind {
                    gq::SEG_LEN | gq::NODE_DEG | gq::TERM => 1,
                    gq::SEG_NODE | gq::NODE_SEG | gq::NODE_SIDE => 2,
                    _ => 0,
                };
                need!(nargs);
                let mut r = [0.0f32; L];
                for (l, x) in r.iter_mut().enumerate() {
                    let (a, b) = match nargs {
                        1 => (s!(sp - 1)[l].to_bits() as i32, 0),
                        2 => (
                            s!(sp - 2)[l].to_bits() as i32,
                            s!(sp - 1)[l].to_bits() as i32,
                        ),
                        _ => (0, 0),
                    };
                    *x = cx.graph.query(kind, a, b);
                }
                sp -= nargs;
                room!(1);
                *s!(sp) = r;
                sp += 1;
            }
            Op::LoadBuf => {
                let id = cb!(pc) as usize;
                pc += 1;
                if let Some(d) = prog.buf_desc(id) {
                    let lc = cx.frame.led_count as usize;
                    let elem = d.elem as usize;
                    let cbs = comp_bytes(d.comp);
                    let count = if d.kind == 0 {
                        lc
                    } else {
                        d.w as usize * d.h as usize
                    };
                    need!(1);
                    sp -= 1;
                    let ir = *ri(s!(sp));
                    room!(elem);
                    let bb = prog.buf_base(id, lc);
                    if w.has_buf(id) {
                        // A buffer shade() writes: owned reads only, forwarded.
                        for l in 0..L {
                            if act!() >> l & 1 != 0 && !owned!(l, ir[l], count) {
                                bail!(Bail::Diverged);
                            }
                        }
                        for kq in 0..elem {
                            for l in 0..L {
                                let i = ir[l].clamp(0, count.saturating_sub(1) as i32) as usize;
                                let o = bb + i * d.elem_bytes() + kq * cbs;
                                let v = match cx.arena.get(o..o + cbs) {
                                    Some(b) => {
                                        let mut q = [0u8; 4];
                                        q[..cbs].copy_from_slice(b);
                                        let x = fwd!(l, o as u32, cbs as u8, u32::from_le_bytes(q));
                                        comp_load(d.comp, &x.to_le_bytes()[..cbs])
                                    }
                                    None => 0.0,
                                };
                                s!(sp + kq)[l] = v;
                            }
                        }
                    } else {
                        for kq in 0..elem {
                            let r = s!(sp + kq);
                            for l in 0..L {
                                let i = ir[l].clamp(0, count.saturating_sub(1) as i32) as usize;
                                let o = bb + i * d.elem_bytes() + kq * cbs;
                                r[l] = cx
                                    .arena
                                    .get(o..o + cbs)
                                    .map(|b| comp_load(d.comp, b))
                                    .unwrap_or(0.0);
                            }
                        }
                    }
                    sp += elem;
                }
            }
            Op::SampleTex => {
                let id = cb!(pc) as usize;
                pc += 1;
                if w.has_buf(id) {
                    bail!(Bail::Diverged);
                }
                let d = prog.buf_desc(id).unwrap_or_default();
                let elem = d.elem as usize;
                let cbs = comp_bytes(d.comp);
                need!(2);
                sp -= 2;
                let (ur, vr) = (*s!(sp), *s!(sp + 1));
                room!(elem);
                if d.kind == 1 && d.w > 0 && d.h > 0 {
                    let w = d.w as usize;
                    let h = d.h as usize;
                    let base = prog.buf_base(id, cx.frame.led_count as usize);
                    let eb = d.elem_bytes();
                    for l in 0..L {
                        let (u, v) = (ur[l], vr[l]);
                        let fx = u.clamp(0.0, 1.0) * (w as f32 - 1.0);
                        let fy = v.clamp(0.0, 1.0) * (h as f32 - 1.0);
                        let x0 = floorf(fx) as usize;
                        let y0 = floorf(fy) as usize;
                        let x1 = (x0 + 1).min(w - 1);
                        let y1 = (y0 + 1).min(h - 1);
                        let tx = fx - x0 as f32;
                        let ty = fy - y0 as f32;
                        for kq in 0..elem {
                            let tap = |x: usize, y: usize| {
                                let o = base + (y * w + x) * eb + kq * cbs;
                                cx.arena
                                    .get(o..o + cbs)
                                    .map(|b| comp_load_num(d.comp, b))
                                    .unwrap_or(0.0)
                            };
                            let a = tap(x0, y0) * (1.0 - tx) + tap(x1, y0) * tx;
                            let b = tap(x0, y1) * (1.0 - tx) + tap(x1, y1) * tx;
                            s!(sp + kq)[l] = a * (1.0 - ty) + b * ty;
                        }
                    }
                } else {
                    for kq in 0..elem {
                        *s!(sp + kq) = [0.0; L];
                    }
                }
                sp += elem;
            }
            Op::MulFixN => {
                let frac = frac!(cb!(pc));
                pc += 1;
                bin_i!(|a, b| ((a as i64 * b as i64) >> frac) as i32);
            }
            Op::DivFixN => {
                let frac = frac!(cb!(pc));
                pc += 1;
                bin_i!(|a, b| if b == 0 {
                    0
                } else {
                    (a as i64).wrapping_shl(frac).wrapping_div(b as i64) as i32
                });
            }
            Op::SinFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_sin_fix, frac, 0);
            }
            Op::CosFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_sin_fix, frac, 1i32.wrapping_shl(frac.wrapping_sub(2)));
            }
            Op::ExpFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_exp_fix, frac);
            }
            Op::AbsI => {
                need!(1);
                unsafe { k::abs_i(sp_!(sp - 1)) };
            }
            Op::ClampI => {
                need!(3);
                unsafe { k::clamp_i(sp_!(sp - 3), sp_!(sp - 2), sp_!(sp - 1)) };
                sp -= 2;
            }
            Op::SignI => {
                let frac = frac!(cb!(pc));
                pc += 1;
                let one = 1i32 << frac;
                un_i!(|x| if x > 0 {
                    one
                } else if x < 0 {
                    -one
                } else {
                    0
                });
            }
            Op::StepI => {
                let frac = frac!(cb!(pc));
                pc += 1;
                bin_i!(|edge, x| if x >= edge { 1i32 << frac } else { 0 });
            }
            Op::FloorFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(1);
                // (x >> f) << f == x & !((1 << f) - 1) in two's complement.
                unsafe { k::and_c(sp_!(sp - 1), !((1u32 << frac) - 1)) };
            }
            Op::CeilFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i!(|x| {
                    let fl = (x >> frac) << frac;
                    if fl != x {
                        fl.wrapping_add(1i32 << frac)
                    } else {
                        fl
                    }
                });
            }
            Op::FractFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(1);
                unsafe { k::and_c(sp_!(sp - 1), (1u32 << frac).wrapping_sub(1)) };
            }
            Op::MixFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(3);
                let t = *ri(s!(sp - 1));
                let b = *ri(s!(sp - 2));
                row_mix_fix(ri_mut(s!(sp - 3)), &b, &t, frac);
                sp -= 2;
            }
            Op::SqrtFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i!(|a| sqrt_fix(a, frac));
            }
            Op::ScaleFix => {
                let frac = frac!(cb!(pc));
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(n + 1);
                sp -= 1;
                let sv = *ri(s!(sp));
                for i in sp - n..sp {
                    row_scale_fix(ri_mut(s!(i)), &sv, frac);
                }
            }
            Op::DotFix | Op::LengthFix | Op::DistanceFix => {
                let frac = frac!(cb!(pc));
                let n = cb!(pc + 1) as usize;
                pc += 2;
                let w = if op == Op::LengthFix { n } else { 2 * n };
                need!(w);
                let base = sp - w;
                let kind = match op {
                    Op::DotFix => 0,
                    Op::LengthFix => 1,
                    _ => 2,
                };
                // SAFETY: rows base .. base + w are on the stack (need! above).
                unsafe { row_dot_fix(st.add(base), n, frac, kind) };
                sp = base + 1;
            }
            Op::NormalizeFix => {
                let frac = frac!(cb!(pc));
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(n);
                let base = sp - n;
                for l in 0..L {
                    let mut acc: i64 = 0;
                    for i in 0..n {
                        let a = ri(s!(base + i))[l] as i64;
                        acc = acc.wrapping_add(a.wrapping_mul(a) >> frac);
                    }
                    let len = sqrt_fix_i64(acc, frac);
                    if len > 0 {
                        for i in 0..n {
                            let r = ri_mut(s!(base + i));
                            r[l] = ((r[l] as i64).wrapping_shl(frac) / len) as i32;
                        }
                    }
                }
            }
            Op::CrossFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(6);
                let base = sp - 6;
                for l in 0..L {
                    let g = |i: usize| ri(s!(base + i))[l] as i64;
                    let (a, b) = ([g(0), g(1), g(2)], [g(3), g(4), g(5)]);
                    let cxv = ((a[1] * b[2]).wrapping_sub(a[2] * b[1]) >> frac) as i32;
                    let cy = ((a[2] * b[0]).wrapping_sub(a[0] * b[2]) >> frac) as i32;
                    let cz = ((a[0] * b[1]).wrapping_sub(a[1] * b[0]) >> frac) as i32;
                    ri_mut(s!(base))[l] = cxv;
                    ri_mut(s!(base + 1))[l] = cy;
                    ri_mut(s!(base + 2))[l] = cz;
                }
                sp = base + 3;
            }
            Op::SmoothstepFix => {
                let frac = frac!(cb!(pc));
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(3 * n);
                let one = 1i64 << frac;
                let base = sp - 3 * n;
                for i in 0..n {
                    let e1 = *ri(s!(base + n + i));
                    let x = *ri(s!(base + 2 * n + i));
                    row_smoothstep_fix(ri_mut(s!(base + i)), &e1, &x, frac, one);
                }
                sp = base + n;
            }
            Op::ClampVFix => {
                let n = cb!(pc) as usize;
                pc += 1;
                need!(3 * n);
                let base = sp - 3 * n;
                for i in 0..n {
                    unsafe {
                        k::clamp_i(sp_!(base + i), sp_!(base + n + i), sp_!(base + 2 * n + i))
                    };
                }
                sp = base + n;
            }
            Op::MixVFix => {
                let frac = frac!(cb!(pc));
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(2 * n + 1);
                sp -= 1;
                let t = *ri(s!(sp));
                let base = sp - 2 * n;
                for i in 0..n {
                    let b = *ri(s!(base + n + i));
                    row_mix_fix(ri_mut(s!(base + i)), &b, &t, frac);
                }
                sp = base + n;
            }
            Op::Hsv2RgbFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(3);
                row_hsv2rgb_fix(frac, ri_mut(s!(sp - 3)), ri_mut(s!(sp - 2)), ri_mut(s!(sp - 1)));
            }
            Op::PaletteFix => {
                let id = cb!(pc);
                let frac = frac!(cb!(pc + 1));
                pc += 2;
                need!(1);
                room!(2);
                row_palette_fix(id, frac, ri_mut(s!(sp - 1)), ri_mut(s!(sp)), ri_mut(s!(sp + 1)));
                sp += 2;
            }
            Op::Atan2Fix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                bin_i_out!(row_atan2_fix, frac);
            }
            Op::LogFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_log_fix, frac);
            }
            Op::TanFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_tan_fix, frac);
            }
            Op::PowFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                bin_i_out!(row_pow_fix, frac);
            }
            Op::HashFix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                un_i_out!(row_hash_fix, frac);
            }
            Op::Hash3Fix => {
                let frac = frac!(cb!(pc));
                pc += 1;
                need!(3);
                let z = *ri(s!(sp - 1));
                let y = *ri(s!(sp - 2));
                let x = ri_mut(s!(sp - 3));
                for l in 0..L {
                    x[l] = hash3_fix(x[l] as u32, y[l] as u32, z[l] as u32, frac);
                }
                sp -= 2;
            }
            Op::LoadCtxFix => {
                let id = cb!(pc);
                let comp = cb!(pc + 1) as usize;
                let frac = frac!(cb!(pc + 2));
                pc += 3;
                let f = cx.frame;
                let one = |raw: i32, canon: u32| -> i32 {
                    let sh = frac as i32 - canon as i32;
                    if sh >= 0 {
                        raw.wrapping_shl(sh as u32)
                    } else {
                        raw.wrapping_shr((-sh) as u32)
                    }
                };
                let per_led = matches!(
                    id,
                    C_LED_POS
                        | C_LED_IDX
                        | C_LED_SEG
                        | C_LED_S
                        | C_LED_BRANCH
                        | C_LED_DIST
                        | C_LED_UV
                        | C_LED_ROOM
                );
                if per_led {
                    push_i!(|l| {
                        let led = &cx.leds[l];
                        let (raw, canon): (i32, u32) = match id {
                            C_LED_POS => (led.pos_fix[comp.min(2)], CTX_FIX_FRAC),
                            C_LED_IDX => (led.idx as i32, 0),
                            C_LED_SEG => (led.seg, 0),
                            C_LED_S => (led.s_fix, CTX_FIX_FRAC),
                            C_LED_BRANCH => (if led.branch { 1 } else { 0 }, 0),
                            C_LED_DIST => (led.dist_fix, CTX_FIX_FRAC),
                            C_LED_UV => (led.uv_fix[comp.min(1)], CTX_FIX_FRAC),
                            _ if f.room_posed => (led.room_fix[comp.min(2)], CTX_FIX_FRAC),
                            _ => (led.pos_fix[comp.min(2)], CTX_FIX_FRAC),
                        };
                        one(raw, canon)
                    });
                } else {
                    let (raw, canon): (i32, u32) = match id {
                        C_TIME => (f.time_fix, CTX_FIX_FRAC),
                        C_DT => (f.dt_fix, CTX_FIX_FRAC),
                        C_FRAME => (f.frame as i32, 0),
                        C_LED_COUNT => (f.led_count as i32, 0),
                        C_IMU_ACCEL => (f.imu_accel_fix[comp.min(2)], CTX_FIX_FRAC),
                        C_IMU_GYRO => (f.imu_gyro_fix[comp.min(2)], CTX_FIX_FRAC),
                        C_ROOM_MIN => (f.room_min_fix[comp.min(2)], CTX_FIX_FRAC),
                        C_ROOM_MAX => (f.room_max_fix[comp.min(2)], CTX_FIX_FRAC),
                        _ => (0, 0),
                    };
                    room!(1);
                    unsafe { k::bcast(sp_!(sp), one(raw, canon) as u32) };
                    sp += 1;
                }
            }
            Op::FillLocal => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                pc += 2;
                for i in 0..n {
                    if slot + i < MAX_LOCALS {
                        if act!() == FULL {
                            unsafe { k::bcast(lo.add(slot + i) as *mut f32, 0) };
                        } else {
                            let r = loc!(slot + i);
                            for l in 0..L {
                                if act!() >> l & 1 != 0 {
                                    r[l] = 0.0;
                                }
                            }
                        }
                    }
                }
            }
            Op::TeeLocal => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                pc += 2;
                need!(n);
                for i in 0..n {
                    if slot + i < MAX_LOCALS {
                        mcopy!(unsafe { lo.add(slot + i) as *mut f32 }, sp_!(sp - n + i));
                    }
                }
            }
            Op::IncLocalI => {
                let slot = cb!(pc) as usize;
                let idx = rd16!(pc + 1) as usize;
                pc += 3;
                let kk = prog.const_f32(idx).to_bits() as i32;
                if slot < MAX_LOCALS {
                    let r = ri_mut(loc!(slot));
                    for (l, x) in r.iter_mut().enumerate() {
                        if act!() >> l & 1 != 0 {
                            *x = x.wrapping_add(kk);
                        }
                    }
                }
            }
            Op::LoadLedCache => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                let rel = rd16!(pc + 2) as i16;
                pc += 4;
                // All lanes cached: load and skip the expression. Otherwise every
                // lane computes it (a cached word is bit-identical to a computed
                // one, so a partly filled batch just recomputes).
                if let Some(m) = cx.memo {
                    if sp + n <= MAX_STACK && memo_all_hit(&m, cx.leds, slot, n) {
                        let mem = m.mem();
                        for l in 0..L {
                            let o = m.record(cx.leds[l].idx, slot, n).unwrap_or(0);
                            let w = o + led_cache_mask_bytes(m.words) + slot * 4;
                            for kq in 0..n {
                                let b = &mem[w + kq * 4..w + kq * 4 + 4];
                                s!(sp + kq)[l] =
                                    f32::from_bits(u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
                            }
                        }
                        sp += n;
                        pc = (pc as isize + rel as isize) as usize;
                    }
                }
            }
            Op::StoreLedCache => {
                let slot = cb!(pc) as usize;
                let n = cb!(pc + 1) as usize;
                pc += 2;
                if let Some(m) = cx.memo {
                    if sp >= n {
                        let mem = m.mem();
                        for l in 0..L {
                            if act!() >> l & 1 == 0 {
                                continue;
                            }
                            let Some(o) = m.record(cx.leds[l].idx, slot, n) else {
                                continue;
                            };
                            let w = o + led_cache_mask_bytes(m.words) + slot * 4;
                            for kq in 0..n {
                                let bits = s!(sp - n + kq)[l].to_bits().to_le_bytes();
                                mem[w + kq * 4..w + kq * 4 + 4].copy_from_slice(&bits);
                            }
                            mem[o + slot / 8] |= 1 << (slot % 8);
                        }
                    }
                }
            }
            Op::CallImport => {
                let slot = cb!(pc);
                pc += 1;
                push_f!(|l| import_word_direct(
                    prog,
                    slot,
                    cx.leds[l].idx,
                    cx.link_ptr,
                    cx.link_len
                ));
            }
            // Owned element writes (`buf[led.idx] = v`): deferred, see LaneW.
            Op::StoreBuf => {
                let id = cb!(pc) as usize;
                pc += 1;
                if let Some(d) = prog.buf_desc(id) {
                    let lc = cx.frame.led_count as usize;
                    let elem = d.elem as usize;
                    let cbs = comp_bytes(d.comp);
                    let count = if d.kind == 0 {
                        lc
                    } else {
                        d.w as usize * d.h as usize
                    };
                    #[allow(clippy::int_plus_one)]
                    if sp >= elem + 1 {
                        if id >= 64 {
                            bail!(Bail::Unsupported);
                        }
                        if !w.has_buf(id) {
                            w.bufs |= 1 << id;
                            w.gen += 1;
                            bail!(Bail::Diverged);
                        }
                        let ir = *ri(s!(sp - elem - 1));
                        let bb = prog.buf_base(id, lc);
                        for l in 0..L {
                            if act!() >> l & 1 == 0 {
                                continue;
                            }
                            if !owned!(l, ir[l], count) {
                                bail!(Bail::Diverged);
                            }
                            let base = bb + ir[l] as usize * d.elem_bytes();
                            for kq in 0..elem {
                                let o = base + kq * cbs;
                                if o + cbs <= cx.arena.len() {
                                    let mut q = [0u8; 4];
                                    comp_store(d.comp, s!(sp - elem + kq)[l], &mut q[..cbs]);
                                    wlog!(l, o as u32, cbs as u8, u32::from_le_bytes(q));
                                }
                            }
                        }
                        sp -= elem + 1;
                    }
                }
            }
            Op::StoreStateIdx | Op::StoreStateIdxW => {
                let (base, stride, off, n, count) = if op == Op::StoreStateIdxW {
                    let r = (
                        rd16!(pc) as usize,
                        cb!(pc + 2) as usize,
                        cb!(pc + 3) as usize,
                        cb!(pc + 4) as usize,
                        cb!(pc + 5) as usize,
                    );
                    pc += 6;
                    r
                } else {
                    let r = (
                        cb!(pc) as usize,
                        cb!(pc + 1) as usize,
                        cb!(pc + 2) as usize,
                        cb!(pc + 3) as usize,
                        cb!(pc + 4) as usize,
                    );
                    pc += 5;
                    r
                };
                #[allow(clippy::int_plus_one)]
                if sp >= n + 1 {
                    if w.mark_state_arr(base, stride, off, n, count) {
                        bail!(Bail::Diverged);
                    }
                    let ir = *ri(s!(sp - n - 1));
                    for l in 0..L {
                        if act!() >> l & 1 == 0 {
                            continue;
                        }
                        if !owned!(l, ir[l], count) {
                            bail!(Bail::Diverged);
                        }
                        let p = base + ir[l] as usize * stride + off;
                        for kq in 0..n {
                            if p + kq < MAX_STATE {
                                wlog!(
                                    l,
                                    W_STATE | (p + kq) as u32,
                                    4,
                                    s!(sp - n + kq)[l].to_bits()
                                );
                            }
                        }
                    }
                    sp -= n + 1;
                }
            }
            // Side effects outside the lane: never in lanes.
            Op::StoreState
            | Op::StoreStateW
            | Op::PaintTex
            | Op::FloodFrom
            | Op::PhaseStep
            | Op::PhaseSync
            | Op::I2cWrite
            | Op::I2cRead
            | Op::JitCall => bail!(Bail::Unsupported),
        }
    }
}

/// Where the two sides of a forward branch to `target` meet again: past the
/// else-block when the then-block ends in a forward `Jmp` (if/else), else the
/// target itself (if without else). Only a speed choice: a merge happens only
/// when both groups actually reach this pc at the same call depth.
fn reconv_of(code: &[u8], target: usize) -> usize {
    if target >= 3 && target <= code.len() && code[target - 3] == Op::Jmp as u8 {
        let rel = i16::from_le_bytes([code[target - 2], code[target - 1]]);
        let e = target as isize + rel as isize;
        if e > target as isize {
            return e as usize;
        }
    }
    target
}

/// Every lane's LED has `[slot, slot+n)` cached (see `memo_load`).
// Out-of-line row bodies for the long math opcodes (see `un_i_out!`): one copy
// each in flash, called once per 16 LEDs, the per-lane loop unchanged.
// One out-of-line copy of each long scalar body for the row loops above: a call
// per lane costs little next to these (log, exp, atan2, palette), and the row
// loops no longer unroll 16 copies of them.
#[inline(never)]
fn un_math1(f: u8, x: f32) -> f32 {
    un_math(f, x)
}

#[inline(never)]
fn palette1(id: u8, t: f32) -> (f32, f32, f32) {
    palette(id, t)
}

#[inline(never)]
fn pow_fix1(a: i32, b: i32, frac: u32) -> i32 {
    pow_fix(a, b, frac)
}

#[inline(never)]
fn atan2_fix1(y: i32, x: i32, frac: u32) -> i32 {
    atan2_fix(y, x, frac)
}

#[inline(never)]
fn log_fix1(x: i32, frac: u32) -> i32 {
    log_fix(x, frac)
}

#[inline(never)]
fn row_palette_fix(id: u8, frac: u32, t: &mut [i32; L], g: &mut [i32; L], b: &mut [i32; L]) {
    for l in 0..L {
        let (r, gg, bb) = palette_fix(id, t[l], frac);
        t[l] = r;
        g[l] = gg;
        b[l] = bb;
    }
}

#[inline(never)]
fn row_hsv2rgb(h: &mut Row, s: &mut Row, v: &mut Row) {
    for l in 0..L {
        let (r, g, b) = hsv2rgb(h[l], s[l], v[l]);
        h[l] = r;
        s[l] = g;
        v[l] = b;
    }
}

#[inline(never)]
fn row_hsv2rgb_fix(frac: u32, h: &mut [i32; L], s: &mut [i32; L], v: &mut [i32; L]) {
    for l in 0..L {
        let (r, g, b) = hsv2rgb_fix(h[l], s[l], v[l], frac);
        h[l] = r;
        s[l] = g;
        v[l] = b;
    }
}

#[inline(never)]
fn row_hash1(r: &mut Row) {
    for x in r.iter_mut() {
        *x = hash1(*x);
    }
}

/// a + (b - a) * t, per lane (MixFix and each component of MixVFix).
#[inline(never)]
fn row_mix_fix(a: &mut [i32; L], b: &[i32; L], t: &[i32; L], frac: u32) {
    for l in 0..L {
        let (x, y, tt) = (a[l] as i64, b[l] as i64, t[l] as i64);
        a[l] = x.wrapping_add((y - x).wrapping_mul(tt) >> frac) as i32;
    }
}

#[inline(never)]
fn row_scale_fix(a: &mut [i32; L], sv: &[i32; L], frac: u32) {
    for l in 0..L {
        a[l] = (a[l] as i64).wrapping_mul(sv[l] as i64).wrapping_shr(frac) as i32;
    }
}

#[inline(never)]
fn row_smoothstep_fix(e0: &mut [i32; L], e1: &[i32; L], x: &[i32; L], frac: u32, one: i64) {
    for l in 0..L {
        let (a0, a1, xx) = (e0[l] as i64, e1[l] as i64, x[l] as i64);
        let t = if a1 == a0 {
            0
        } else {
            (xx - a0)
                .wrapping_shl(frac)
                .wrapping_div(a1 - a0)
                .clamp(0, one)
        };
        let t2 = t.wrapping_mul(t) >> frac;
        e0[l] = (t2.wrapping_mul(3 * one - 2 * t) >> frac) as i32;
    }
}

/// DotFix (kind 0), LengthFix (1), DistanceFix (2) over the `n`-wide vectors at
/// `rows` (a, then b for dot and distance); the result goes to `rows[0]`.
///
/// # Safety
/// `rows` points at `n` (length) or `2 * n` stack rows.
#[inline(never)]
unsafe fn row_dot_fix(rows: *mut Row, n: usize, frac: u32, kind: u8) {
    let mut acc = [0i64; L];
    for i in 0..n {
        let a = *ri(&*rows.add(i));
        match kind {
            0 => {
                let b = ri(&*rows.add(n + i));
                for l in 0..L {
                    acc[l] = acc[l].wrapping_add((a[l] as i64).wrapping_mul(b[l] as i64) >> frac);
                }
            }
            1 => {
                for l in 0..L {
                    let x = a[l] as i64;
                    acc[l] = acc[l].wrapping_add(x.wrapping_mul(x) >> frac);
                }
            }
            _ => {
                let b = ri(&*rows.add(n + i));
                for l in 0..L {
                    let d = (a[l] as i64) - (b[l] as i64);
                    acc[l] = acc[l].wrapping_add(d.wrapping_mul(d) >> frac);
                }
            }
        }
    }
    let r = ri_mut(&mut *rows);
    for l in 0..L {
        r[l] = if kind == 0 {
            acc[l] as i32
        } else {
            sqrt_fix_i64_1(acc[l], frac) as i32
        };
    }
}

#[inline(never)]
fn sqrt_fix_i64_1(x: i64, frac: u32) -> i64 {
    sqrt_fix_i64(x, frac)
}

#[inline(never)]
fn row_un_math(f: u8, a: &mut Row) {
    match f {
        F_SIN => {
            for x in a.iter_mut() {
                *x = sinf(*x);
            }
        }
        F_FLOOR => {
            for x in a.iter_mut() {
                *x = floorf(*x);
            }
        }
        F_FRACT => {
            for x in a.iter_mut() {
                *x = fractf(*x);
            }
        }
        _ => {
            for x in a.iter_mut() {
                *x = un_math1(f, *x);
            }
        }
    }
}

#[inline(never)]
fn row_palette(id: u8, t: &mut Row, g: &mut Row, b: &mut Row) {
    for l in 0..L {
        let (r, gg, bb) = palette1(id, t[l]);
        t[l] = r;
        g[l] = gg;
        b[l] = bb;
    }
}

#[inline(never)]
fn row_pow_fix(r: &mut [i32; L], b: &[i32; L], frac: u32) {
    for l in 0..L {
        r[l] = pow_fix1(r[l], b[l], frac);
    }
}

#[inline(never)]
fn row_atan2_fix(r: &mut [i32; L], b: &[i32; L], frac: u32) {
    for l in 0..L {
        r[l] = atan2_fix1(r[l], b[l], frac);
    }
}

/// sin of each lane plus `phase` (0 for sin, a quarter turn for cos).
#[inline(never)]
fn row_sin_fix(r: &mut [i32; L], frac: u32, phase: i32) {
    for x in r.iter_mut() {
        *x = sin_fix(x.wrapping_add(phase), frac);
    }
}

#[inline(never)]
fn row_log_fix(r: &mut [i32; L], frac: u32) {
    for x in r.iter_mut() {
        *x = log_fix1(*x, frac);
    }
}

#[inline(never)]
fn row_tan_fix(r: &mut [i32; L], frac: u32) {
    for x in r.iter_mut() {
        *x = tan_fix(*x, frac);
    }
}

#[inline(never)]
fn row_exp_fix(r: &mut [i32; L], frac: u32) {
    for x in r.iter_mut() {
        *x = exp_fix(*x, frac);
    }
}

#[inline(never)]
fn row_hash_fix(r: &mut [i32; L], frac: u32) {
    for x in r.iter_mut() {
        *x = hash_fix(*x as u32, frac);
    }
}

#[inline(never)]
fn memo_all_hit(m: &Memo, leds: &[Led; L], slot: usize, n: usize) -> bool {
    let mem = m.mem();
    leds.iter().all(|led| match m.record(led.idx, slot, n) {
        Some(o) => mem[o + slot / 8] & (1 << (slot % 8)) != 0,
        None => false,
    })
}

/// `top = top OP b` for a broadcast operand `b` (BinTop with a const / state /
/// uniform source), with the integer add/sub on the kernels.
#[inline(always)]
fn bin_top_bcast(mode: u8, a: &mut Row, b: f32) {
    if mode & 0x40 != 0 {
        let y = b.to_bits() as i32;
        let x = ri_mut(a);
        match mode & 3 {
            0 => {
                for v in x.iter_mut() {
                    *v = v.wrapping_add(y);
                }
            }
            1 => {
                for v in x.iter_mut() {
                    *v = v.wrapping_sub(y);
                }
            }
            2 => {
                for v in x.iter_mut() {
                    *v = v.wrapping_mul(y);
                }
            }
            _ => {
                for v in x.iter_mut() {
                    *v = ((*v as i64 * y as i64) >> 16) as i32;
                }
            }
        }
        return;
    }
    match mode & 3 {
        0 => {
            for v in a.iter_mut() {
                *v += b;
            }
        }
        1 => {
            for v in a.iter_mut() {
                *v -= b;
            }
        }
        2 => {
            for v in a.iter_mut() {
                *v *= b;
            }
        }
        _ => {
            for v in a.iter_mut() {
                *v = if b == 0.0 { 0.0 } else { *v / b };
            }
        }
    }
}
