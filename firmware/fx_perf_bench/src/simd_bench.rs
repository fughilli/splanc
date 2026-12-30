//! The SIMD bench engine (host + P4) and the P4 driver. See simd_lib.rs.

use core::ptr::{addr_of, addr_of_mut};

use ledmapper_fx_vm::lanes::{k, Bail, LanePolicy, LaneScratch, L};
use ledmapper_fx_vm::{Budget, Frame, Led, Outcome, Program, Rgb, Vm, DEFAULT_BUDGET};

use crate::fixture::{self, q16, Kind, FIX, LEDS, MAX_LEDS};
use crate::EffectDesc;

pub const MAX_FXB: usize = 16384;
pub const ARENA_BYTES: usize = 65536;
/// The memo cache: the firmware sizes it from what the arena leaves; here a
/// fixed region, cut down to the program's best-fitting group (led_cache_fit).
pub const CACHE_BYTES: usize = 96 * 1024;
/// Frames rendered per effect and mode; the first (memo cache cold) is not timed.
pub const FRAMES: u32 = 5;

static mut BYTES: [u8; MAX_FXB] = [0; MAX_FXB];
static mut BYTES_LEN: usize = 0;
static mut ARENA: [u8; ARENA_BYTES] = [0; ARENA_BYTES];
static mut CACHE: [u8; CACHE_BYTES] = [0; CACHE_BYTES];
pub static mut OUT: [Rgb; MAX_LEDS] = [(0, 0, 0); MAX_LEDS];
static mut VM: Option<Vm> = None;
static mut LSC: LaneScratch = LaneScratch::new();
static mut LEDB: [Led; L] = [Led {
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
}; L];
static mut SCRATCH: Option<Led> = None;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Mode {
    Scalar,
    Lanes,
    Pie,
}

/// One effect × mode result.
#[derive(Clone, Copy, Default, Debug)]
pub struct Run {
    /// Cycles over the timed frames (all but the first).
    pub update: u64,
    pub shade: u64,
    /// FNV-1a over every LED's RGB of every frame (first included).
    pub digest: u32,
    pub batches: u32,
    pub lane_ok: u32,
    pub diverged: u32,
    pub unusual: u32,
    pub unsupported: u32,
    /// LEDs whose scalar shade wasn't Outcome::Ok (budget/timeout/fault).
    pub bad: u32,
}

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

/// Load `d` for `n` LEDs of the current fixture: fresh VM, uniform defaults,
/// topology, zeroed arena, the memo cache bound (empty).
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
    v.set_graph(
        &f.seg_len[..f.n_seg],
        &f.seg_a[..f.n_seg],
        &f.seg_b[..f.n_seg],
    );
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

/// The per-LED framing exactly as ffi.rs `fx_shade_one` (and fx_perf_bench's
/// engine) builds it.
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

/// Render `d` over `n` LEDs of the current fixture in `mode`, FRAMES frames.
/// `pie_mask` is the PIE kernel mask for `Mode::Pie` (Lanes runs with 0).
///
/// # Safety
/// Single-threaded bench; uses the statics.
pub unsafe fn render(
    d: &EffectDesc,
    n: usize,
    mode: Mode,
    pie_mask: u32,
    cyc: fn() -> u32,
) -> Result<Run, &'static str> {
    let l = load(d, n)?;
    k::set_pie_mask(if mode == Mode::Pie { pie_mask } else { 0 });
    let p = prog();
    let v = (*addr_of_mut!(VM)).as_mut().unwrap();
    let out = &mut *addr_of_mut!(OUT);
    let sc = &mut *addr_of_mut!(LSC);
    let ledb = &mut *addr_of_mut!(LEDB);
    let scratch = (*addr_of_mut!(SCRATCH)).get_or_insert_with(Led::default);
    let b = budget();
    let mut r = Run {
        digest: 0x811c_9dc5,
        ..Default::default()
    };
    // The player's policy (LanePolicy): diverging programs back off to scalar.
    let mut pol = LanePolicy::new();
    for fi in 0..FRAMES {
        pol.begin_frame(1);
        let fr = frame(fi, n);
        let t0 = cyc();
        v.run_update_bounded(&p, &fr, &b);
        let t1 = cyc();
        if mode == Mode::Scalar {
            for i in 0..n {
                fill_led(scratch, i, &l);
                let (c, oc) = v.run_shade_bounded(&p, &fr, scratch, &b);
                if oc != Outcome::Ok {
                    r.bad += 1;
                }
                out[i] = c;
            }
        } else {
            let mut i = 0;
            while i < n {
                let m = (n - i).min(L);
                r.batches += 1;
                let tried = pol.want();
                let res = if !tried {
                    Err(Bail::Unusual)
                } else {
                    for (lane, led) in ledb.iter_mut().enumerate() {
                        fill_led(led, i + lane.min(m - 1), &l);
                    }
                    let o: &mut [Rgb; L] = &mut *(out.as_mut_ptr().add(i) as *mut [Rgb; L]);
                    if m == L {
                        v.run_shade_lanes(&p, &fr, ledb, sc, &b, o)
                    } else {
                        let mut tmp = [(0, 0, 0); L];
                        let rr = v.run_shade_lanes(&p, &fr, ledb, sc, &b, &mut tmp);
                        if rr.is_ok() {
                            out[i..i + m].copy_from_slice(&tmp[..m]);
                        }
                        rr
                    }
                };
                if tried {
                    pol.record(res);
                }
                match res {
                    Ok(()) => r.lane_ok += 1,
                    Err(e) => {
                        if tried {
                            match e {
                                Bail::Diverged => r.diverged += 1,
                                Bail::Unusual => r.unusual += 1,
                                Bail::Unsupported => r.unsupported += 1,
                            }
                        }
                        for j in i..i + m {
                            fill_led(scratch, j, &l);
                            let (c, oc) = v.run_shade_bounded(&p, &fr, scratch, &b);
                            if oc != Outcome::Ok {
                                r.bad += 1;
                            }
                            out[j] = c;
                        }
                    }
                }
                i += m;
            }
        }
        let t2 = cyc();
        if fi > 0 {
            r.update += t1.wrapping_sub(t0) as u64;
            r.shade += t2.wrapping_sub(t1) as u64;
        }
        r.digest = fnv(r.digest, &out[..n]);
    }
    k::set_pie_mask(0);
    Ok(r)
}

/// Which effects the bench runs, and at how many LEDs: the study and agent
/// effects on the helix at 1024 LEDs, the fx_bench calibration programs on
/// their own linear map and LED count.
pub fn plan(d: &EffectDesc) -> Option<(Kind, usize)> {
    match d.group {
        crate::GROUP_STUDY | crate::GROUP_AGENT | crate::GROUP_USER => Some((Kind::Helix, 1024)),
        crate::GROUP_VALID => Some((
            Kind::Linear,
            if d.leds == 0 { 128 } else { d.leds as usize },
        )),
        _ => None,
    }
}

/// Build the fixture for `kind`/`n` (cached across effects).
///
/// # Safety
/// Single-threaded bench.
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
    use core::ptr::addr_of_mut;

    use super::*;
    use crate::EFFECTS;

    extern "C" {
        fn fxsb_cycles() -> u32;
        fn fxsb_write(p: *const u8, n: usize);
        fn fxsb_yield();
        /// PPA prototypes (simd_main.cpp): each returns 0 on success.
        fn fxsb_ppa_blend(
            w: u32,
            h: u32,
            alpha: u32,
            a: *const u8,
            b: *const u8,
            out: *mut u8,
            cyc: *mut u32,
        ) -> i32;
        fn fxsb_ppa_fill(w: u32, h: u32, rgb: u32, out: *mut u8, cyc: *mut u32) -> i32;
        fn fxsb_ppa_scale(sw: u32, sh: u32, dw: u32, dh: u32, cyc: *mut u32) -> i32;
        fn fxl_scale8_64(buf: *mut u8, scale: u32);
    }

    fn cyc() -> u32 {
        unsafe { fxsb_cycles() }
    }

    struct Out;
    impl core::fmt::Write for Out {
        fn write_str(&mut self, s: &str) -> core::fmt::Result {
            unsafe { fxsb_write(s.as_ptr(), s.len()) };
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

    /// Price every lane kernel: cycles per call, portable vs PIE.
    unsafe fn kernel_micro(mask: u32) {
        #[repr(C, align(64))]
        struct T([[f32; L]; 3]);
        static mut T3: T = T([[1.0; L]; 3]);
        let t = &mut *addr_of_mut!(T3);
        const N: u32 = 1000;
        for id in 0..k::N_KERNELS {
            let mut c = [0u32; 2];
            for (pass, m) in [0u32, mask].iter().enumerate() {
                k::set_pie_mask(*m);
                let (a, rest) = t.0.split_at_mut(1);
                let (bb, cc) = rest.split_at_mut(1);
                let (a, bb, cc) = (a[0].as_mut_ptr(), bb[0].as_ptr(), cc[0].as_ptr());
                let t0 = cyc();
                for _ in 0..N {
                    k::bench_call(id, a, bb, cc);
                }
                c[pass] = cyc().wrapping_sub(t0);
            }
            say!(
                "fxsb kernel {} portable_cyc={} pie_cyc={} pie_on={}",
                k::NAMES[id as usize],
                c[0] / N,
                c[1] / N,
                (mask >> id) & 1
            );
        }
        k::set_pie_mask(0);
    }

    /// The output stage the player runs per LED after shade(): the colour-
    /// correction LUT (3 × 256 gather) and the brightness nscale8 (main.cpp
    /// cc_apply), scalar; the brightness on PIE (fxl_scale8_64); the crossfade
    /// blend (keypoint::blend_rgb8) per LED; the PPA's blend / fill / scale.
    unsafe fn output_stage() {
        const N: usize = 1024;
        static mut LUT: [[u8; 256]; 3] = [[0; 256]; 3];
        #[repr(C, align(64))]
        struct Buf([u8; N * 3]);
        static mut A: Buf = Buf([0; N * 3]);
        static mut B: Buf = Buf([0; N * 3]);
        static mut C: Buf = Buf([0; N * 3]);
        let lut = &mut *addr_of_mut!(LUT);
        for (ch, t) in lut.iter_mut().enumerate() {
            for (i, x) in t.iter_mut().enumerate() {
                *x = ((i * i) / 255 + ch) as u8;
            }
        }
        let (a, b, c) = (
            &mut (*addr_of_mut!(A)).0,
            &mut (*addr_of_mut!(B)).0,
            &mut (*addr_of_mut!(C)).0,
        );
        let mut s = 0x2468_ace1u32;
        for i in 0..N * 3 {
            s ^= s << 13;
            s ^= s >> 17;
            s ^= s << 5;
            a[i] = s as u8;
            b[i] = (s >> 8) as u8;
        }
        // cc_apply: LUT + nscale8, per LED.
        let scale = 200u8;
        let t0 = cyc();
        for i in 0..N {
            let r = lut[0][a[3 * i] as usize];
            let g = lut[1][a[3 * i + 1] as usize];
            let bl = lut[2][a[3 * i + 2] as usize];
            c[3 * i] = ((r as u16 * scale as u16) >> 8) as u8;
            c[3 * i + 1] = ((g as u16 * scale as u16) >> 8) as u8;
            c[3 * i + 2] = ((bl as u16 * scale as u16) >> 8) as u8;
            core::hint::black_box(&c[3 * i]);
        }
        let cc = cyc().wrapping_sub(t0);
        // Brightness alone: scalar vs PIE over the same bytes.
        let t0 = cyc();
        for x in c.iter_mut() {
            *x = ((*x as u16 * scale as u16) >> 8) as u8;
        }
        core::hint::black_box(&c);
        let br_s = cyc().wrapping_sub(t0);
        b.copy_from_slice(c);
        for x in b.iter_mut() {
            *x = ((*x as u16 * scale as u16) >> 8) as u8;
        }
        let t0 = cyc();
        for chunk in c.chunks_exact_mut(64) {
            fxl_scale8_64(chunk.as_mut_ptr(), scale as u32);
        }
        let br_p = cyc().wrapping_sub(t0);
        let br_ok = b[..N * 3 / 64 * 64] == c[..N * 3 / 64 * 64];
        say!(
            "fxsb output leds={} cc_apply_cyc_per_led={} bright_scalar_cyc_per_led={} bright_pie_cyc_per_led={} bright_pie_exact={}",
            N,
            cc as usize / N,
            br_s as usize / N,
            br_p as usize / N,
            br_ok as u8
        );
        // Crossfade (keypoint::blend_rgb8, linear RGB and HSV) per LED.
        for (mode, name) in [(0u32, "rgb"), (1, "hsv")] {
            let tt = 0.37f32;
            let t0 = cyc();
            for i in 0..N {
                let (r, g, bl) = ledmapper_keypoint::blend_rgb8(
                    (a[3 * i], a[3 * i + 1], a[3 * i + 2]),
                    (b[3 * i], b[3 * i + 1], b[3 * i + 2]),
                    tt,
                    mode,
                );
                c[3 * i] = r;
                c[3 * i + 1] = g;
                c[3 * i + 2] = bl;
            }
            let x = cyc().wrapping_sub(t0);
            say!(
                "fxsb crossfade mode={} cpu_cyc_per_led={}",
                name,
                x as usize / N
            );
        }
        // PPA blend of the same two 1024-LED buffers (32 x 32 RGB888) at a
        // fixed alpha, against the CPU blend (keypoint, linear RGB, t = a/255).
        for alpha in [0u32, 64, 128, 200, 255] {
            let mut pc = 0u32;
            let rc = fxsb_ppa_blend(
                32,
                32,
                alpha,
                b.as_ptr(),
                a.as_ptr(),
                c.as_mut_ptr(),
                &mut pc,
            );
            let t = alpha as f32 / 255.0;
            let (mut diff, mut maxd) = (0u32, 0i32);
            for i in 0..N {
                let (r, g, bl) = ledmapper_keypoint::blend_rgb8(
                    (a[3 * i], a[3 * i + 1], a[3 * i + 2]),
                    (b[3 * i], b[3 * i + 1], b[3 * i + 2]),
                    t,
                    0,
                );
                for (k, want) in [r, g, bl].iter().enumerate() {
                    let d = (c[3 * i + k] as i32 - *want as i32).abs();
                    if d != 0 {
                        diff += 1;
                    }
                    maxd = maxd.max(d);
                }
            }
            say!(
                "fxsb ppa_blend leds={} alpha={} rc={} cyc={} cyc_per_led={} channels_differ={} max_diff={}",
                N,
                alpha,
                rc,
                pc,
                pc as usize / N,
                diff,
                maxd
            );
        }
        let mut pc = 0u32;
        let rc = fxsb_ppa_fill(32, 32, 0x00102030, c.as_mut_ptr(), &mut pc);
        let t0 = cyc();
        for px in c.chunks_exact_mut(3) {
            px.copy_from_slice(&[0x10, 0x20, 0x30]);
        }
        core::hint::black_box(&c);
        let cf = cyc().wrapping_sub(t0);
        say!(
            "fxsb ppa_fill leds={} rc={} ppa_cyc={} cpu_cyc={}",
            N,
            rc,
            pc,
            cf
        );
        for (sw, sh, dw, dh) in [
            (64u32, 64u32, 32u32, 32u32),
            (256, 256, 32, 32),
            (640, 480, 64, 48),
        ] {
            let mut pc = 0u32;
            let rc = fxsb_ppa_scale(sw, sh, dw, dh, &mut pc);
            say!(
                "fxsb ppa_scale src={}x{} dst={}x{} rc={} cyc={}",
                sw,
                sh,
                dw,
                dh,
                rc,
                pc
            );
        }
    }

    /// The whole bench; prints `fxsb ...` lines and ends with `fxsb done`.
    #[no_mangle]
    pub unsafe extern "C" fn fxsb_run() {
        say!("fxsb begin lanes={} has_pie={}", L, k::HAS_PIE as u8);
        let mask = k::pie_selftest(256);
        say!(
            "fxsb pie_selftest mask={:#06x} of {:#06x}",
            mask,
            (1u32 << k::N_KERNELS) - 1
        );
        for id in 0..k::N_KERNELS {
            let mut w = [0u32; 6];
            if mask & (1 << id) == 0 && k::pie_first_mismatch(id, 256, &mut w) {
                say!(
                    "fxsb pie_mismatch {} a={:#010x} b={:#010x} portable={:#010x} pie={:#010x} sh={} kind={}",
                    k::NAMES[id as usize],
                    w[0],
                    w[1],
                    w[2],
                    w[3],
                    w[4],
                    w[5]
                );
            }
        }
        kernel_micro(mask);
        output_stage();
        let mut tot = [0u64; 3];
        let mut leds_tot = 0u64;
        for d in EFFECTS.iter() {
            let Some((kind, n)) = plan(d) else { continue };
            if !d.err.is_empty() {
                say!("fxsb fx {} skip={}", d.name, "compile_error");
                continue;
            }
            fixture_for(kind, n);
            let mut rs = [Run::default(); 3];
            let mut err = None;
            for (mi, mode) in [Mode::Scalar, Mode::Lanes, Mode::Pie].iter().enumerate() {
                match render(d, n, *mode, mask, cyc) {
                    Ok(r) => rs[mi] = r,
                    Err(e) => err = Some(e),
                }
                fxsb_yield();
            }
            if let Some(e) = err {
                say!("fxsb fx {} skip={}", d.name, e);
                continue;
            }
            let tf = FRAMES - 1;
            let same = rs[0].digest == rs[1].digest && rs[0].digest == rs[2].digest;
            say!(
                "fxsb fx {} g={} leds={} upd={} scalar={} lanes={} pie={} dg={:08x}/{:08x}/{:08x} exact={} batches={} lane_ok={} div={} unusual={} unsup={} bad={}",
                d.name,
                d.group,
                n,
                rs[0].update / tf as u64,
                per_led(rs[0].shade, n, tf),
                per_led(rs[1].shade, n, tf),
                per_led(rs[2].shade, n, tf),
                rs[0].digest,
                rs[1].digest,
                rs[2].digest,
                same as u8,
                rs[2].batches,
                rs[2].lane_ok,
                rs[2].diverged,
                rs[2].unusual,
                rs[2].unsupported,
                rs[0].bad
            );
            for (t, r) in tot.iter_mut().zip(rs.iter()) {
                *t += r.shade;
            }
            leds_tot += (n as u64) * tf as u64;
        }
        say!(
            "fxsb total scalar={} lanes={} pie={} (cycles per LED, all effects)",
            tot[0] / leds_tot.max(1),
            tot[1] / leds_tot.max(1),
            tot[2] / leds_tot.max(1)
        );
        say!("fxsb done");
    }
}
