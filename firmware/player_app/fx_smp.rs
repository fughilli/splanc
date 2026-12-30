//! The P4 shades one frame on both HP cores (docs/design/p4-dual-core.md).
//!
//! After update() the render task (core 0) calls [`lm_fx_smp_begin`]. When every
//! live deck's `shade()` is pure (`fx_vm::smp::shade_parallel_safe`: nothing it
//! can reach writes state, buffers, textures, the flood field, phases or I2C),
//! it runs each deck's per-frame prepare once and says yes. The render task then
//! wakes a worker task on core 1, and both take 16-LED chunks from a shared
//! counter and call [`lm_fx_smp_batch`] with their core number. Each core has
//! its own lane scratch, lane LEDs and lane policy, and runs the lanes on the
//! deck's VM read only (`Vm::run_shade_lanes_ro`). A batch the lanes refuse runs
//! on the scalar VM: a per-core copy of the deck's VM, taken on that core's
//! first refusal of the frame, so the two cores never write the same VM. The
//! render task waits for the worker before it touches the LEDs or releases the
//! player mutex, so the worker runs only inside the render task's critical
//! section.
//!
//! Colours are exactly lm_fx_shade's: a pure shade() gives the same colour for
//! an LED whichever core runs it and in whatever order, and the blend per LED is
//! lm_fx_shade_batch's. A program that isn't pure (or PERF_FULL, or lanes off)
//! renders on core 0 alone, exactly as before.

use core::sync::atomic::{AtomicU32, Ordering};

use ledmapper_fx_vm::lanes::{LanePolicy, LaneScratch, LaneW, L};
use ledmapper_fx_vm::smp::shade_parallel_safe;

use super::*;

pub const CORES: usize = 2;

/// lm_fx_smp(on): use the second core when the effect allows it (default on).
static mut ON: bool = true;
/// Per deck: the verdict below is for the loaded program (fx_load resets it),
/// and whether its shade() may run on both cores.
static mut KNOWN: [bool; N_DECKS] = [false; N_DECKS];
static mut SAFE: [bool; N_DECKS] = [false; N_DECKS];
/// Words of the purity scan's visited bits, one per code byte (in the bound memory).
const SEEN_WORDS: usize = FX_MAX_BYTES / 32 + 1;

/// Bumped by every split frame: per-core state from an older frame is stale.
static EPOCH: AtomicU32 = AtomicU32::new(0);

/// One core's scratch for split frames.
struct Core {
    led: [FxLed; N_DECKS],
    pol: [LanePolicy; N_DECKS],
    /// This core's learned write set / SIMT switch, per deck (fx_vm keeps the
    /// single-core one in the VM, which the cores share read-only here).
    w: [LaneW; N_DECKS],
    /// The epoch `pol[d]` last started a frame in.
    pol_epoch: [u32; N_DECKS],
    /// The epoch this core's scalar-fallback VM copies ([`own_vm`]) were taken in.
    own_epoch: [u32; N_DECKS],
    lanes: u32,
    scalar: u32,
}

const W0: LaneW = LaneW::new();
const LED0: FxLed = FxLed {
    pos: [0.0; 3],
    idx: 0,
    seg: 0,
    s: 0.0,
    branch: false,
    dist: 0.0,
    uv: [0.0; 2],
    pos_fix: [0; 3],
    uv_fix: [0; 2],
    s_fix: 0,
    dist_fix: 0,
    room: [0.0; 3],
    room_fix: [0; 3],
};

const CORE0: Core = Core {
    led: [LED0; N_DECKS],
    pol: [LanePolicy::new(); N_DECKS],
    w: [W0; N_DECKS],
    pol_epoch: [0; N_DECKS],
    own_epoch: [0; N_DECKS],
    lanes: 0,
    scalar: 0,
};
static mut CORE: [Core; CORES] = [CORE0, CORE0];
/// Core 1's lane scratch. Core 0 uses fx_lanes' own: a frame is either split or not, so
/// the two never run at once, and internal RAM is what the P4 is shortest of.
static mut SC1: LaneScratch = LaneScratch::new();
/// ...and its lane LEDs (core 0: fx_lanes' again).
static mut LEDS1: [[FxLed; L]; N_DECKS] = [[LED0; L]; N_DECKS];
/// The scalar fallback's VM copies, one per core and deck: `CORES * N_DECKS` FxVm in
/// memory the player binds (PSRAM: ~32 KB, touched only by batches the lanes refuse).
static mut OWN: *mut FxVm = core::ptr::null_mut();

/// Bytes [`lm_fx_smp_bind`] wants.
#[no_mangle]
pub extern "C" fn lm_fx_smp_bytes() -> usize {
    core::mem::size_of::<[FxVm; CORES * N_DECKS]>() + core::mem::size_of::<[u32; SEEN_WORDS]>()
}

/// Bind the VM copies' memory. Until this succeeds every frame renders on one core.
///
/// # Safety
/// `mem` must be null or point to `len` writable bytes that stay valid for good; call
/// before the render task starts.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_smp_bind(mem: *mut u8, len: usize) -> bool {
    let ok = !mem.is_null() && len >= lm_fx_smp_bytes() && mem as usize % core::mem::align_of::<FxVm>() == 0;
    if ok {
        OWN = mem as *mut FxVm;
    }
    ok
}

/// The purity scan's visited bits, behind the VM copies.
unsafe fn seen() -> &'static mut [u32] {
    core::slice::from_raw_parts_mut(OWN.add(CORES * N_DECKS) as *mut u32, SEEN_WORDS)
}

/// Core `c`'s copy of deck `d`'s VM.
unsafe fn own_vm(c: usize, d: usize) -> *mut FxVm {
    OWN.add(c * N_DECKS + d)
}
/// Frames split across the cores, and frames that could not be.
static mut N_SPLIT: u32 = 0;
static mut N_ONE: u32 = 0;

/// A new program on deck `d` (fx_load): scan it again, fresh lane policies.
pub unsafe fn reset(d: usize) {
    if d < N_DECKS {
        KNOWN[d] = false;
        for c in (*addr_of_mut!(CORE)).iter_mut() {
            c.pol[d] = LanePolicy::new();
        }
    }
}

/// Is deck `p` (index `d`)'s program pure? Scanned once per load.
unsafe fn deck_safe(p: *mut DeckState, d: usize) -> bool {
    if !KNOWN[d] {
        KNOWN[d] = true;
        SAFE[d] = match (*p).prog.as_ref() {
            Some(prog) => shade_parallel_safe(prog, seen()),
            None => false,
        };
    }
    SAFE[d]
}

/// The decks this frame shades, as lm_fx_shade_batch picks them: (A, B).
unsafe fn live_decks() -> (bool, bool) {
    if FX_AUX_OWNER != AuxOwner::DeckB {
        return ((*addr_of!(DECK_A)).loaded(), false);
    }
    let t = FX_XF_POS;
    let a = (*addr_of!(DECK_A)).renders();
    let b = deck_renders(DECK_B_IDX);
    (a && !(b && t >= 1.0), b && !(a && t <= 0.0))
}

/// Start a frame: 1 when the render task should split this frame's shade
/// across both cores (then every [`lm_fx_smp_batch`] call until the next
/// begin is for this frame), 0 to shade on core 0 alone as before. Call after
/// lm_fx_update, under the player mutex, on the render task.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_smp_begin() -> u32 {
    let split = smp_begin();
    if split {
        N_SPLIT = N_SPLIT.wrapping_add(1);
    } else {
        N_ONE = N_ONE.wrapping_add(1);
    }
    split as u32
}

unsafe fn smp_begin() -> bool {
    if !ON || OWN.is_null() || !fx_lanes::ON || PERF_MODE == PERF_FULL || (*addr_of!(FX_SHADE_FRAME)).is_none() {
        return false;
    }
    let (a, b) = live_decks();
    let mut any = false;
    for (d, live) in [(DECK_A_IDX, a), (DECK_B_IDX, b)] {
        if !live {
            continue;
        }
        let Some(p) = deck(d) else { return false };
        if (*p).vm.is_none() || (*p).prog.is_none() || !deck_safe(p, d) {
            return false;
        }
        any = true;
    }
    if !any {
        return false;
    }
    // The PIE self-test runs on the render task, before core 1 uses a kernel.
    let _ = fx_lanes::pie_mask();
    // The hoisted per-frame prepare, once, before the VMs are shared.
    let f: &FxFrame = (*addr_of!(FX_SHADE_FRAME)).as_ref().unwrap();
    for (d, live) in [(DECK_A_IDX, a), (DECK_B_IDX, b)] {
        if live {
            if let Some(p) = deck(d) {
                if let (Some(vm), Some(prog)) = ((*p).vm.as_mut(), (*p).prog.as_ref()) {
                    vm.prep_frame(prog, f, &fx_budget());
                }
            }
        }
    }
    // Release: the worker's Acquire load sees everything above.
    EPOCH.fetch_add(1, Ordering::Release);
    true
}

/// Shade LEDs `idx0 .. idx0 + n` of deck `p` (index `d`) on core `c`. Returns how
/// many are done (none after the first one a guard cancelled, long_frame.h) and whether
/// there was one. One LED alone skips the lanes: they compute all 16 either way.
unsafe fn shade_deck(c: usize, p: *mut DeckState, d: usize, idx0: u32, n: usize, xyz: *const f32, out: &mut [Option<Rgb8>; L]) -> (usize, bool) {
    let epoch = EPOCH.load(Ordering::Acquire);
    let core = &mut (*addr_of_mut!(CORE))[c];
    let (Some(f), Some(vm), Some(prog)) = (
        (*addr_of!(FX_SHADE_FRAME)).as_ref(),
        (*p).vm.as_ref(),
        (*p).prog.as_ref(),
    ) else {
        return (n, false);
    };
    let u = fx_uses(p);
    if core.pol_epoch[d] != epoch {
        core.pol_epoch[d] = epoch;
        core.pol[d].begin_frame(1);
    }
    if core.pol[d].want() && n > 1 {
        let sc = if c == 0 { &mut *addr_of_mut!(fx_lanes::SC) } else { &mut *addr_of_mut!(SC1) };
        let leds = if c == 0 { &mut (*addr_of_mut!(fx_lanes::LEDS))[d] } else { &mut (*addr_of_mut!(LEDS1))[d] };
        // A short batch pads with its last LED (shaded twice, discarded).
        for (lane, led) in leds.iter_mut().enumerate() {
            let j = lane.min(n - 1);
            let q = xyz.add(3 * j);
            fx_frame_led(u, led, idx0 + j as u32, *q, *q.add(1), *q.add(2));
        }
        let mut rgb: [Rgb8; L] = [(0, 0, 0); L];
        let r = vm.run_shade_lanes_ro(&mut core.w[d], prog, f, leds, sc, &fx_budget(), &mut rgb);
        core.pol[d].record(r);
        if r.is_ok() {
            core.lanes = core.lanes.wrapping_add(1);
            for j in 0..n {
                out[j] = Some(rgb[j]);
            }
            return (n, false);
        }
    }
    core.scalar = core.scalar.wrapping_add(1);
    // This core's own copy of the deck's VM, taken once per frame: shade() of a
    // pure program writes only the VM's scratch, so the copy shades exactly as
    // the deck's VM would. Copied in place (a stack temporary of ~8 KB would not
    // fit the render task's stack).
    let own = own_vm(c, d);
    if core.own_epoch[d] != epoch {
        core::ptr::copy_nonoverlapping(vm as *const FxVm, own, 1);
        core.own_epoch[d] = epoch;
    }
    let own = &mut *own;
    let led = &mut core.led[d];
    for j in 0..n {
        let q = xyz.add(3 * j);
        fx_frame_led(u, led, idx0 + j as u32, *q, *q.add(1), *q.add(2));
        let (rgb, oc) = own.run_shade_bounded(prog, f, led, &fx_budget());
        out[j] = (oc == Outcome::Ok).then_some(rgb);
        if out[j].is_none() {
            return (j + 1, true);
        }
    }
    (n, false)
}

/// lm_fx_shade_batch for a split frame, on core `core` (0 = the render task,
/// 1 = the worker): LEDs `idx0 .. idx0 + n` (n <= 16) at `xyz[3 * j ..]`,
/// colours to `rgb[3 * j ..]`, the same return value and the same colours.
///
/// # Safety
/// Only between a [`lm_fx_smp_begin`] that returned 1 and the render task's
/// join, at most one caller per core; `xyz` must point to 3n floats and `rgb`
/// to 3n writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_smp_batch(core: u32, idx0: u32, n: u32, xyz: *const f32, rgb: *mut u8) -> u32 {
    let c = (core as usize).min(CORES - 1);
    let all = (n as usize).min(L);
    let mut n = all;
    let (mut cut_a, mut cut_b) = (false, false);
    let (a, b) = live_decks();
    let mut ca: [Option<Rgb8>; L] = [None; L];
    let mut cb: [Option<Rgb8>; L] = [None; L];
    if a {
        (n, cut_a) = shade_deck(c, addr_of_mut!(DECK_A), DECK_A_IDX, idx0, n, xyz, &mut ca);
    }
    if b {
        if let Some(p) = deck(DECK_B_IDX) {
            (n, cut_b) = shade_deck(c, p, DECK_B_IDX, idx0, n, xyz, &mut cb);
        }
    }
    let one = FX_AUX_OWNER != AuxOwner::DeckB;
    let (t, mode) = (FX_XF_POS, FX_XF_MODE);
    let mut mask = 0u32;
    for j in 0..n {
        let (r, g, bl) = match (ca[j], cb[j]) {
            (Some(x), Some(y)) if !one => kp::blend_rgb8(x, y, t, mode),
            (Some(c), _) | (None, Some(c)) => c,
            (None, None) => continue,
        };
        *rgb.add(3 * j) = r;
        *rgb.add(3 * j + 1) = g;
        *rgb.add(3 * j + 2) = bl;
        mask |= 1 << j;
    }
    mask | (((all - n) as u32) << 16) | (((cut_a | cut_b) as u32) << 31)
}

/// Switch the second core (`on` = 1, the default; 0 = core 0 only), or with
/// `on` < 0 just report. Writes a status line to `out`.
///
/// # Safety
/// `out` must point to `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_fx_smp(on: i32, out: *mut u8, cap: usize) -> usize {
    use core::fmt::Write as _;
    struct W<'a>(&'a mut [u8], usize);
    impl core::fmt::Write for W<'_> {
        fn write_str(&mut self, s: &str) -> core::fmt::Result {
            let n = s.len().min(self.0.len() - self.1);
            self.0[self.1..self.1 + n].copy_from_slice(&s.as_bytes()[..n]);
            self.1 += n;
            Ok(())
        }
    }
    if on >= 0 {
        ON = on != 0;
    }
    if out.is_null() || cap == 0 {
        return 0;
    }
    let mut w = W(core::slice::from_raw_parts_mut(out, cap), 0);
    let cs = &*addr_of!(CORE);
    let _ = write!(
        w,
        "fx smp={} frames split={} one={} batches lanes={}/{} scalar={}/{} safe={}/{}",
        addr_of!(ON).read() as u8,
        addr_of!(N_SPLIT).read(),
        addr_of!(N_ONE).read(),
        cs[0].lanes,
        cs[1].lanes,
        cs[0].scalar,
        cs[1].scalar,
        addr_of!(SAFE).read()[0] as u8,
        addr_of!(SAFE).read()[1] as u8
    );
    w.1
}
