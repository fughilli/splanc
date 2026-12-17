//! Dual-core shading (src/smp.rs, docs/design/p4-dual-core.md): the purity scan
//! and a two-thread render of every corpus effect it passes, against the
//! one-thread scalar VM. Each thread takes 16-LED batches from a shared counter
//! (the device's work split), runs them in lanes on the shared read-only VM
//! (`run_shade_lanes_ro`) and falls back to its own VM copy's scalar shade, all
//! with the memo cache bound. Every LED of every frame must match.

use std::sync::atomic::{AtomicUsize, Ordering};

use ledmapper_fx_vm::lanes::{Bail, LaneScratch, LaneW, L};
use ledmapper_fx_vm::smp::{op_len, seen_words, shade_parallel_safe};
use ledmapper_fx_vm::{Budget, Frame, Led, Program, Rgb, Vm, DEFAULT_BUDGET};

const N: usize = 300;
const FRAMES: u32 = 6;

/// The corpus: every `.fx` under the given repo dirs (runfiles-relative).
fn corpus() -> Vec<(String, String)> {
    let mut out = Vec::new();
    for dir in [
        "firmware/fx_perf_bench/effects",
        "firmware/fx_perf_bench/agent",
        "firmware/fx_perf_bench/optimized",
        "pi/hitl/harness/benchmarks",
        "pi/hitl/harness/benchmarks_groups",
    ] {
        let Ok(rd) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut v: Vec<_> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "fx"))
            .collect();
        v.sort();
        for p in v {
            let name = format!(
                "{}/{}",
                dir.rsplit('/').next().unwrap(),
                p.file_stem().unwrap().to_string_lossy()
            );
            out.push((name, std::fs::read_to_string(&p).unwrap()));
        }
    }
    out
}

struct Fixture {
    leds: Vec<Led>,
    seg_len: Vec<f32>,
    seg_a: Vec<i32>,
    seg_b: Vec<i32>,
}

fn q16(x: f32) -> i32 {
    ledmapper_fx_vm::f32_to_fix(x, 16)
}

/// A 3-turn helix, three chained segments, uv over the XY bounds.
fn fixture() -> Fixture {
    let mut leds = Vec::with_capacity(N);
    let nseg = 3usize;
    let per = N.div_ceil(nseg);
    for i in 0..N {
        let t = i as f32 / N as f32;
        let a = t * 6.0 * core::f32::consts::PI;
        let pos = [0.3 * a.cos(), 0.3 * a.sin(), t * 2.0 - 1.0];
        let seg = (i / per) as i32;
        let s = (i % per) as f32 / per as f32;
        let uv = [
            ((pos[0] + 0.3) / 0.6).clamp(0.0, 1.0),
            ((pos[1] + 0.3) / 0.6).clamp(0.0, 1.0),
        ];
        let room = [pos[0] + 1.0, pos[2], -pos[1]];
        leds.push(Led {
            pos,
            idx: i as u32,
            seg,
            s,
            branch: i % 7 == 0,
            dist: t,
            uv,
            pos_fix: [q16(pos[0]), q16(pos[1]), q16(pos[2])],
            uv_fix: [q16(uv[0]), q16(uv[1])],
            s_fix: q16(s),
            dist_fix: q16(t),
            room,
            room_fix: [q16(room[0]), q16(room[1]), q16(room[2])],
        });
    }
    Fixture {
        leds,
        seg_len: vec![0.7; nseg],
        seg_a: vec![0, 1, 2],
        seg_b: vec![1, 2, 3],
    }
}

fn frame(fi: u32) -> Frame {
    let time = 10.0 + fi as f32 * (1.0 / 30.0);
    let dt = 1.0 / 30.0;
    Frame {
        time,
        dt,
        frame: fi,
        led_count: N as u32,
        time_fix: q16(time),
        dt_fix: q16(dt),
        ticks: (fi + 1).wrapping_mul(q16(dt) as u32),
        imu_accel: [0.1, -0.2, 9.8],
        imu_accel_fix: [q16(0.1), q16(-0.2), q16(9.8)],
        ..Default::default()
    }
}

/// A VM loaded with the program the way the firmware binds it: uniform
/// defaults, the topology, a zeroed buffer arena and the memo cache.
struct Deck {
    vm: Box<Vm>,
    _arena: Vec<u8>,
    _cache: Vec<u8>,
}

fn deck(prog: &Program, uniforms: &[(u16, Vec<f32>)], fx: &Fixture) -> Deck {
    let mut vm = Box::new(Vm::default());
    for (slot, v) in uniforms {
        vm.set_uniform(*slot as usize, v);
    }
    vm.set_graph(&fx.seg_len, &fx.seg_a, &fx.seg_b);
    let mut arena = vec![0u8; prog.arena_bytes(N).max(1)];
    vm.set_arena(&mut arena);
    let words = prog.led_cache_words();
    let mut cache = vec![0u8; ledmapper_fx_vm::led_cache_bytes(words, N).max(1)];
    if words > 0 {
        vm.set_led_cache(&mut cache, words, N);
    }
    Deck {
        vm,
        _arena: arena,
        _cache: cache,
    }
}

fn budget() -> Budget {
    Budget {
        instructions: DEFAULT_BUDGET,
        deadline: None,
    }
}


/// Raw pointer to the output, shared by the two threads (disjoint LEDs).
#[derive(Clone, Copy)]
struct OutPtr(*mut Rgb);
unsafe impl Send for OutPtr {}
unsafe impl Sync for OutPtr {}

/// The VM holds raw pointers (arena, cache), so it is neither Send nor Sync;
/// the device shares it between cores the same way, by hand.
struct Shared<'a>(&'a Vm);
unsafe impl Send for Shared<'_> {}
unsafe impl Sync for Shared<'_> {}
struct Own<'a>(&'a mut Vm);
unsafe impl Send for Own<'_> {}

/// One thread's share of a frame: claim batches, lanes on the shared VM, the
/// scalar fallback on `own`. Returns (lane batches, unsupported bails).
fn worker(
    shared: &Vm,
    own: &mut Vm,
    prog: &Program,
    f: &Frame,
    fx: &Fixture,
    next: &AtomicUsize,
    out: OutPtr,
) -> (u32, u32) {
    let bud = budget();
    let mut sc = Box::new(LaneScratch::new());
    let mut w = LaneW::new();
    let (mut ok, mut unsup) = (0, 0);
    loop {
        let i0 = next.fetch_add(L, Ordering::Relaxed);
        if i0 >= N {
            break;
        }
        let n = (N - i0).min(L);
        let mut batch = [fx.leds[i0]; L];
        for l in 0..L {
            batch[l] = fx.leds[i0 + l.min(n - 1)];
        }
        let mut o = [(0u8, 0u8, 0u8); L];
        let r = shared.run_shade_lanes_ro(&mut w, prog, f, &batch, &mut sc, &bud, &mut o);
        if r == Err(Bail::Unsupported) {
            unsup += 1;
        }
        for j in 0..n {
            let c = if r.is_ok() {
                o[j]
            } else {
                own.run_shade_bounded(prog, f, &fx.leds[i0 + j], &bud).0
            };
            // SAFETY: batch i0..i0+n belongs to this thread alone.
            unsafe { *out.0.add(i0 + j) = c };
        }
        if r.is_ok() {
            ok += 1;
        }
    }
    (ok, unsup)
}

#[test]
fn two_threads_match_one_over_the_corpus() {
    let fx = fixture();
    let corpus = corpus();
    assert!(corpus.len() >= 50, "corpus too small: {}", corpus.len());
    let (mut progs, mut safe, mut lane_batches) = (0, 0, 0u32);
    let mut seen = vec![0u32; 4096];
    for (name, src) in &corpus {
        for optimize in [true, false] {
            let Ok(c) = ledmapper_fx_compiler::compile_opts(src, optimize) else {
                continue;
            };
            progs += 1;
            let prog = Program::parse(&c.fxb).unwrap();
            assert!(seen_words(&prog) <= seen.len());
            if !shade_parallel_safe(&prog, &mut seen) {
                continue;
            }
            safe += 1;
            let uniforms: Vec<(u16, Vec<f32>)> = c
                .uniforms
                .iter()
                .map(|u| (u.slot as u16, u.default.clone()))
                .collect();
            let mut a = deck(&prog, &uniforms, &fx);
            let mut b = deck(&prog, &uniforms, &fx);
            let bud = budget();
            for fi in 0..FRAMES {
                let f = frame(fi);
                a.vm.run_update_bounded(&prog, &f, &bud);
                b.vm.run_update_bounded(&prog, &f, &bud);
                let want: Vec<Rgb> = fx
                    .leds
                    .iter()
                    .map(|led| a.vm.run_shade_bounded(&prog, &f, led, &bud).0)
                    .collect();
                // The device's frame: prep once, then a per-frame copy for core 1.
                b.vm.prep_frame(&prog, &f, &bud);
                let mut own0: Box<Vm> = Box::new((*b.vm).clone());
                let mut own1: Box<Vm> = Box::new((*b.vm).clone());
                let mut got = vec![(0u8, 0u8, 0u8); N];
                let out = OutPtr(got.as_mut_ptr());
                let next = AtomicUsize::new(0);
                let shared = Shared(&b.vm);
                let own1 = Own(&mut own1);
                let (r0, r1) = std::thread::scope(|s| {
                    let (sh, (pr, fr, fxr, nx)) = (&shared, (&prog, &f, &fx, &next));
                    let h = s.spawn(move || {
                        let own1 = own1;
                        worker(sh.0, own1.0, pr, fr, fxr, nx, out)
                    });
                    let r0 = worker(shared.0, &mut own0, &prog, &f, &fx, &next, out);
                    (r0, h.join().unwrap())
                });
                assert_eq!(r0.1 + r1.1, 0, "{name}: the scan passed a program the lanes call side-effecting");
                lane_batches += r0.0 + r1.0;
                for i in 0..N {
                    assert_eq!(
                        got[i], want[i],
                        "{name} (opt={optimize}): frame {fi} LED {i}: two threads {:?} != one {:?}",
                        got[i], want[i]
                    );
                }
            }
        }
    }
    println!("{progs} programs, {safe} parallel-safe, {lane_batches} lane batches");
    assert!(progs >= 100);
    // Most of the corpus is pure; a scan that refused everything would pass.
    assert!(safe * 10 >= progs * 8, "too few parallel-safe programs: {safe}/{progs}");
}

/// The scan refuses a shade() that writes state, directly or in a called
/// function or on one side of a branch, and accepts the same program without it.
#[test]
fn scan_sees_writes_on_every_path() {
    let pure = "state float acc;\nvoid update() { acc = acc + dt; }\nvec3 shade(Led led) { float v = fract(led.pos.z + acc); if (v > 0.5) { v = 1.0 - v; } return vec3(v, v, v); }";
    let c = ledmapper_fx_compiler::compile_opts(pure, true).unwrap();
    let mut seen = vec![0u32; 1024];
    assert!(shade_parallel_safe(&Program::parse(&c.fxb).unwrap(), &mut seen));
    for (what, src) in [
        (
            "branch",
            "state float acc;\nvoid update() { acc = acc + dt; }\nvec3 shade(Led led) { float v = fract(led.pos.z + acc); if (v > 0.5) { acc = v; } return vec3(v, v, v); }",
        ),
        (
            "call",
            "state float acc;\nvoid bump(float v) { acc = acc + v; }\nvoid update() { acc = acc + dt; }\nvec3 shade(Led led) { float v = fract(led.pos.z + acc); bump(v); return vec3(v, v, v); }",
        ),
    ] {
        match ledmapper_fx_compiler::compile_opts(src, true) {
            Ok(c) => assert!(
                !shade_parallel_safe(&Program::parse(&c.fxb).unwrap(), &mut seen),
                "{what}: a state write in shade() passed the scan"
            ),
            // The compiler may refuse state writes in shade(): then nothing to scan.
            Err(e) => println!("{what}: compiler refuses it ({e:?})"),
        }
    }
    // Scratch too small: no.
    let mut tiny = [0u32; 0];
    assert!(!shade_parallel_safe(&Program::parse(&c.fxb).unwrap(), &mut tiny));
}

/// smp::op_len must size every byte exactly as fx_jit::op_len (the instruction
/// decoder the JIT planner relies on): the scan walks the same instruction
/// boundaries the VM executes.
#[test]
fn op_len_matches_fx_jit() {
    for b in 0..=255u8 {
        for k in 0..4u8 {
            let code = [b, k, k, k, k, k, k, k, k, k];
            assert_eq!(op_len(&code, 0), ledmapper_fx_jit::op_len(&code, 0), "opcode {b} k {k}");
        }
    }
}
