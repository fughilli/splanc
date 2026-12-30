//! The peripheral bench engine (host + P4) and the P4 driver. See periph_lib.rs.
//!
//! Dual-core shading, as the player does it (docs/design/p4-dual-core.md):
//! core 0 runs update() and the per-frame prepare, then both cores take 16-LED
//! batches from a shared counter. A batch runs in lanes on the deck's VM, read
//! only (`Vm::run_shade_lanes_ro`); a batch the lanes refuse runs on the core's
//! own copy of the VM (taken once per frame, on the first refusal) on the
//! scalar interpreter. Only programs `fx_vm::smp::shade_parallel_safe` passes
//! use the second core; the rest render on core 0 exactly as before.

use core::ptr::{addr_of, addr_of_mut};
use core::sync::atomic::{AtomicUsize, Ordering};

use ledmapper_fx_vm::lanes::{k, Bail, LanePolicy, LaneScratch, LaneW, L};
use ledmapper_fx_vm::smp::shade_parallel_safe;
use ledmapper_fx_vm::{Budget, Frame, Led, Outcome, Program, Rgb, Vm, DEFAULT_BUDGET};

use crate::fixture::{self, q16, Kind, FIX, LEDS, MAX_LEDS};
use crate::EffectDesc;

pub const MAX_FXB: usize = 16384;
pub const ARENA_BYTES: usize = 65536;
/// The memo cache (sized as in simd_bench.rs, so the digests are the same).
pub const CACHE_BYTES: usize = 96 * 1024;
/// Frames rendered per effect and mode; the first (memo cache cold) is not timed.
pub const FRAMES: u32 = 5;
/// Cores that shade.
pub const CORES: usize = 2;

static mut BYTES: [u8; MAX_FXB] = [0; MAX_FXB];
static mut BYTES_LEN: usize = 0;
static mut ARENA: [u8; ARENA_BYTES] = [0; ARENA_BYTES];
static mut CACHE: [u8; CACHE_BYTES] = [0; CACHE_BYTES];
static mut SEEN: [u32; MAX_FXB / 32] = [0; MAX_FXB / 32];
pub static mut OUT: [Rgb; MAX_LEDS] = [(0, 0, 0); MAX_LEDS];
static mut VM: Option<Vm> = None;

const LED0: Led = Led {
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

/// Per core: lane scratch, the lane LEDs, the scalar LED, the VM copy for
/// scalar fallbacks, the lane policy, counters.
struct Core {
    sc: LaneScratch,
    /// This core's learned write set / SIMT switch (the deck VM is shared).
    w: LaneW,
    ledb: [Led; L],
    scratch: Led,
    own: core::mem::MaybeUninit<Vm>,
    own_valid: bool,
    pol: LanePolicy,
    batches: u32,
    lane_ok: u32,
    scalar: u32,
    bad: u32,
}

const CORE0: Core = Core {
    sc: LaneScratch::new(),
    w: LaneW::new(),
    ledb: [LED0; L],
    scratch: LED0,
    own: core::mem::MaybeUninit::uninit(),
    own_valid: false,
    pol: LanePolicy::new(),
    batches: 0,
    lane_ok: 0,
    scalar: 0,
    bad: 0,
};
static mut CORE: [Core; CORES] = [CORE0, CORE0];

/// The frame both cores are shading.
#[derive(Clone, Copy)]
struct Job {
    n: usize,
    dual: bool,
    loaded: Loaded,
    frame: Frame,
}
static mut JOB: Option<Job> = None;
static NEXT: AtomicUsize = AtomicUsize::new(0);

pub fn budget() -> Budget {
    Budget {
        instructions: DEFAULT_BUDGET,
        deadline: None,
    }
}

#[derive(Clone, Copy, Default)]
struct Loaded {
    uses_ctxfix: bool,
    uses_uv: bool,
}

/// One effect × mode result.
#[derive(Clone, Copy, Default, Debug)]
pub struct Run {
    /// Cycles on core 0 over the timed frames (all but the first).
    pub update: u64,
    pub shade: u64,
    /// FNV-1a over every LED's RGB of every frame (first included).
    pub digest: u32,
    /// The program may use both cores (fx_vm::smp::shade_parallel_safe).
    pub safe: bool,
    /// Batches per core, in lanes per core, scalar batches per core.
    pub batches: [u32; CORES],
    pub lane_ok: [u32; CORES],
    pub scalar: [u32; CORES],
    pub bad: u32,
}

/// Load `d` for `n` LEDs of the current fixture (as simd_bench.rs `load`).
unsafe fn load(d: &EffectDesc, n: usize) -> Result<Loaded, &'static str> {
    if d.fxb.is_empty() {
        return Err("compile_error");
    }
    if d.fxb.len() > MAX_FXB {
        return Err("fxb_too_large");
    }
    let bytes = &mut *addr_of_mut!(BYTES);
    bytes[..d.fxb.len()].copy_from_slice(d.fxb);
    BYTES_LEN = d.fxb.len();
    let p = Program::parse(&bytes[..d.fxb.len()]).map_err(|_| "parse")?;
    let arena = p.arena_bytes(n);
    if arena > ARENA_BYTES {
        return Err("arena_too_large");
    }
    let v = (*addr_of_mut!(VM)).insert(Vm::default());
    for (slot, vals) in d.uniforms {
        v.set_uniform(*slot as usize, vals);
    }
    let f = &*addr_of!(FIX);
    v.set_graph(&f.seg_len[..f.n_seg], &f.seg_a[..f.n_seg], &f.seg_b[..f.n_seg]);
    let a = &mut *addr_of_mut!(ARENA);
    a.fill(0);
    v.set_arena(&mut a[..arena]);
    let c = &mut *addr_of_mut!(CACHE);
    let words = p.led_cache_fit(n, CACHE_BYTES);
    if words > 0 {
        let m = ledmapper_fx_vm::led_cache_bytes(words, n);
        c[..m].fill(0);
        v.set_led_cache(&mut c[..m], words, n);
    }
    Ok(Loaded {
        uses_ctxfix: p.uses_ctxfix(),
        uses_uv: p.uses_uv(),
    })
}

unsafe fn prog() -> Program<'static> {
    let b: &'static [u8] = &(*addr_of!(BYTES))[..BYTES_LEN];
    Program::parse(b).unwrap()
}

fn frame(fi: u32, n: usize) -> Frame {
    let time = 10.0 + fi as f32 * (1.0 / 30.0);
    let dt = 1.0 / 30.0;
    Frame {
        time,
        dt,
        frame: fi,
        led_count: n as u32,
        time_fix: q16(time),
        dt_fix: q16(dt),
        ticks: (fi + 1).wrapping_mul(q16(dt) as u32),
        ..Default::default()
    }
}

/// The per-LED framing exactly as simd_bench.rs `fill_led` (= ffi.rs).
#[inline(always)]
unsafe fn fill_led(led: &mut Led, i: usize, l: &Loaded) {
    let t = &(*addr_of!(LEDS))[i];
    let f = &*addr_of!(FIX);
    let [x, y, z] = t.pos;
    led.pos = [x, y, z];
    led.idx = i as u32;
    if t.seg < 0 {
        led.seg = -1;
        led.s = 0.0;
        led.branch = false;
        led.dist = 0.0;
    } else {
        led.seg = t.seg;
        led.s = t.s;
        led.branch = false;
        led.dist = t.dist;
    }
    led.uv = if l.uses_uv {
        [
            ((x - f.uv_min[0]) * f.uv_inv[0]).clamp(0.0, 1.0),
            ((y - f.uv_min[1]) * f.uv_inv[1]).clamp(0.0, 1.0),
        ]
    } else {
        [0.0, 0.0]
    };
    if l.uses_ctxfix {
        led.pos_fix = [q16(x), q16(y), q16(z)];
        led.uv_fix = [q16(led.uv[0]), q16(led.uv[1])];
        led.s_fix = q16(led.s);
        led.dist_fix = q16(led.dist);
    }
}

pub fn fnv(mut h: u32, rgb: &[Rgb]) -> u32 {
    for &(r, g, b) in rgb {
        for x in [r, g, b] {
            h ^= x as u32;
            h = h.wrapping_mul(0x0100_0193);
        }
    }
    h
}

/// Core `core`'s share of the current job: batches from NEXT until none left.
///
/// # Safety
/// Called by core 0 and (dual jobs only) by core 1 between `kick` and `join`;
/// core 0 owns everything else.
pub unsafe fn share(core: usize) {
    let j = (*addr_of!(JOB)).unwrap();
    let p = prog();
    let b = budget();
    let vm: *mut Vm = (*addr_of_mut!(VM)).as_mut().unwrap();
    let c = &mut (*addr_of_mut!(CORE))[core];
    let out = addr_of_mut!(OUT) as *mut Rgb;
    loop {
        let i = NEXT.fetch_add(L, Ordering::Relaxed);
        if i >= j.n {
            break;
        }
        let m = (j.n - i).min(L);
        c.batches += 1;
        let mut res = Err(Bail::Unusual);
        if c.pol.want() {
            for (lane, led) in c.ledb.iter_mut().enumerate() {
                fill_led(led, i + lane.min(m - 1), &j.loaded);
            }
            let mut tmp = [(0, 0, 0); L];
            // One core: the player's own path (#912/#922: it may commit state
            // writes). Two: the shared read-only pass with this core's learned set.
            res = if j.dual {
                (*vm).run_shade_lanes_ro(&mut c.w, &p, &j.frame, &c.ledb, &mut c.sc, &b, &mut tmp)
            } else {
                (*vm).run_shade_lanes(&p, &j.frame, &c.ledb, &mut c.sc, &b, &mut tmp)
            };
            c.pol.record(res);
            if res.is_ok() {
                c.lane_ok += 1;
                for q in 0..m {
                    *out.add(i + q) = tmp[q];
                }
                continue;
            }
        }
        let _ = res;
        c.scalar += 1;
        // The scalar fallback: on one core the deck's VM itself (exactly the
        // #912 path); on two, this core's copy (the deck's VM is shared).
        let fb: &mut Vm = if j.dual {
            if !c.own_valid {
                // In place: `Some(vm.clone())` would build the ~8 KB VM on this
                // core's stack first. Vm holds no heap or Drop state (the player
                // copies it the same way).
                core::ptr::copy_nonoverlapping(vm as *const Vm, c.own.as_mut_ptr(), 1);
                c.own_valid = true;
            }
            c.own.assume_init_mut()
        } else {
            &mut *vm
        };
        for q in i..i + m {
            fill_led(&mut c.scratch, q, &j.loaded);
            let (rgb, oc) = fb.run_shade_bounded(&p, &j.frame, &c.scratch, &b);
            if oc != Outcome::Ok {
                c.bad += 1;
            }
            *out.add(q) = rgb;
        }
    }
}

/// Render `d` over `n` LEDs, FRAMES frames, on one core or (`dual`, if the
/// program allows it) two. `kick` starts core 1 on `share(1)`, `join` waits for it.
///
/// # Safety
/// The bench's statics; `kick`/`join` must run `share(1)` on another thread.
pub unsafe fn render(
    d: &EffectDesc,
    n: usize,
    dual: bool,
    pie_mask: u32,
    cyc: fn() -> u32,
    kick: fn(),
    join: fn(),
) -> Result<Run, &'static str> {
    let l = load(d, n)?;
    k::set_pie_mask(pie_mask);
    let p = prog();
    let safe = shade_parallel_safe(&p, &mut *addr_of_mut!(SEEN));
    let dual = dual && safe;
    let b = budget();
    let mut r = Run {
        digest: 0x811c_9dc5,
        safe,
        ..Default::default()
    };
    let cores = &mut *addr_of_mut!(CORE);
    for c in cores.iter_mut() {
        c.pol = LanePolicy::new();
        c.batches = 0;
        c.lane_ok = 0;
        c.scalar = 0;
        c.bad = 0;
    }
    for fi in 0..FRAMES {
        let fr = frame(fi, n);
        let t0 = cyc();
        {
            let v = (*addr_of_mut!(VM)).as_mut().unwrap();
            v.run_update_bounded(&p, &fr, &b);
        }
        let t1 = cyc();
        {
            let v = (*addr_of_mut!(VM)).as_mut().unwrap();
            v.prep_frame(&p, &fr, &b);
        }
        for c in cores.iter_mut() {
            c.pol.begin_frame(1);
            c.own_valid = false;
        }
        *addr_of_mut!(JOB) = Some(Job {
            n,
            dual,
            loaded: l,
            frame: fr,
        });
        NEXT.store(0, Ordering::Release);
        if dual {
            kick();
        }
        share(0);
        if dual {
            join();
        }
        let t2 = cyc();
        if fi > 0 {
            r.update += t1.wrapping_sub(t0) as u64;
            r.shade += t2.wrapping_sub(t1) as u64;
        }
        r.digest = fnv(r.digest, &(*addr_of!(OUT))[..n]);
    }
    for (ci, c) in cores.iter().enumerate() {
        r.batches[ci] = c.batches;
        r.lane_ok[ci] = c.lane_ok;
        r.scalar[ci] = c.scalar;
        r.bad += c.bad;
    }
    k::set_pie_mask(0);
    Ok(r)
}

/// Which effects the bench runs, and at how many LEDs (as simd_bench.rs).
pub fn plan(d: &EffectDesc) -> Option<(Kind, usize)> {
    match d.group {
        crate::GROUP_STUDY | crate::GROUP_AGENT | crate::GROUP_USER => Some((Kind::Helix, 1024)),
        crate::GROUP_VALID => Some((Kind::Linear, if d.leds == 0 { 128 } else { d.leds as usize })),
        _ => None,
    }
}

/// Build the fixture for `kind`/`n` (cached across effects).
///
/// # Safety
/// Core 0 only, outside a frame.
pub unsafe fn fixture_for(kind: Kind, n: usize) {
    let f = &*addr_of!(FIX);
    if f.n != n || f.kind != kind {
        fixture::build(kind, n);
    }
}

// ---------------------------------------------------------------------------
// The P4 driver.
// ---------------------------------------------------------------------------
#[cfg(target_arch = "riscv32")]
pub mod device {
    use core::fmt::Write as _;

    use super::*;
    use crate::EFFECTS;

    extern "C" {
        fn fxpb_cycles() -> u32;
        fn fxpb_write(p: *const u8, n: usize);
        fn fxpb_yield();
        /// Wake the core-1 worker task (it calls `fxpb_share1`), and wait for it.
        fn fxpb_kick();
        fn fxpb_join();
    }

    fn cyc() -> u32 {
        unsafe { fxpb_cycles() }
    }
    fn kick() {
        unsafe { fxpb_kick() }
    }
    fn join() {
        unsafe { fxpb_join() }
    }

    struct Out;
    impl core::fmt::Write for Out {
        fn write_str(&mut self, s: &str) -> core::fmt::Result {
            unsafe { fxpb_write(s.as_ptr(), s.len()) };
            Ok(())
        }
    }

    macro_rules! say {
        ($($t:tt)*) => {{
            let _ = writeln!(Out, $($t)*);
        }};
    }

    fn per_led(c: u64, n: usize, frames: u32) -> u64 {
        c / (n as u64 * frames as u64).max(1)
    }

    /// The core-1 worker's entry (periph_main.cpp's task calls it per kick).
    #[no_mangle]
    pub unsafe extern "C" fn fxpb_share1() {
        share(1);
    }

    /// The whole bench; prints `fxpb ...` lines and ends with `fxpb done`.
    #[no_mangle]
    pub unsafe extern "C" fn fxpb_run() {
        say!("fxpb begin lanes={} cores={}", L, CORES);
        let mask = k::pie_selftest(256);
        say!("fxpb pie_selftest mask={:#06x}", mask);
        let (mut one_tot, mut two_tot, mut leds_tot) = (0u64, 0u64, 0u64);
        let (mut n_fx, mut n_safe, mut n_exact) = (0u32, 0u32, 0u32);
        for d in EFFECTS.iter() {
            let Some((kind, n)) = plan(d) else { continue };
            if !d.err.is_empty() {
                say!("fxpb fx {} skip=compile_error", d.name);
                continue;
            }
            fixture_for(kind, n);
            let one = render(d, n, false, mask, cyc, kick, join);
            fxpb_yield();
            let two = render(d, n, true, mask, cyc, kick, join);
            fxpb_yield();
            let (one, two) = match (one, two) {
                (Ok(a), Ok(b)) => (a, b),
                (Err(e), _) | (_, Err(e)) => {
                    say!("fxpb fx {} skip={}", d.name, e);
                    continue;
                }
            };
            let tf = FRAMES - 1;
            let exact = one.digest == two.digest;
            n_fx += 1;
            n_safe += two.safe as u32;
            n_exact += exact as u32;
            let (c1, c2) = (per_led(one.shade, n, tf), per_led(two.shade, n, tf));
            say!(
                "fxpb fx {} g={} leds={} safe={} upd={} one={} two={} x100={} dg={:08x}/{:08x} exact={} b={}/{} lanes={}/{} scalar={}/{} bad={}",
                d.name,
                d.group,
                n,
                two.safe as u8,
                one.update / tf as u64,
                c1,
                c2,
                (one.shade * 100) / two.shade.max(1),
                one.digest,
                two.digest,
                exact as u8,
                two.batches[0],
                two.batches[1],
                two.lane_ok[0],
                two.lane_ok[1],
                two.scalar[0],
                two.scalar[1],
                one.bad
            );
            one_tot += one.shade;
            two_tot += two.shade;
            leds_tot += n as u64 * tf as u64;
        }
        say!(
            "fxpb total fx={} safe={} exact={} one={} two={} (cycles per LED, all effects)",
            n_fx,
            n_safe,
            n_exact,
            one_tot / leds_tot.max(1),
            two_tot / leds_tot.max(1)
        );
        say!("fxpb done");
    }
}
