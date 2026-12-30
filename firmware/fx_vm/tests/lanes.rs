//! The lane executor (src/lanes.rs) against the scalar VM, the reference: every
//! corpus effect, several frames, a helix fixture with a topology, the memo
//! cache bound, both compile modes. Every LED's colour must be bit-identical
//! whether it came from a lane pass or from the scalar fallback a bail takes,
//! and the test reports how often each effect bails (the device's lane
//! coverage). docs/design/p4-pie-simd.md.

use ledmapper_fx_vm::lanes::{k, Bail, LaneScratch, L};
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

#[derive(Default, Debug)]
struct Stats {
    batches: u32,
    lane_ok: u32,
    diverged: u32,
    unusual: u32,
    unsupported: u32,
}

fn budget() -> Budget {
    Budget {
        instructions: DEFAULT_BUDGET,
        deadline: None,
    }
}

/// Render `frames` frames both ways; panic on the first differing LED.
fn check(name: &str, fxb: &[u8], uniforms: &[(u16, Vec<f32>)], fx: &Fixture) -> Stats {
    check_w(name, fxb, uniforms, fx).0
}

fn check_simt(name: &str, fxb: &[u8], fx: &Fixture) -> (Stats, bool) {
    check_w(name, fxb, &[], fx)
}

/// Lanes vs scalar over FRAMES frames; also whether the program ended on the
/// SIMT executor.
fn check_w(name: &str, fxb: &[u8], uniforms: &[(u16, Vec<f32>)], fx: &Fixture) -> (Stats, bool) {
    let prog = Program::parse(fxb).unwrap();
    let mut a = deck(&prog, uniforms, fx);
    let mut b = deck(&prog, uniforms, fx);
    let mut sc = Box::new(LaneScratch::new());
    let mut st = Stats::default();
    let bud = budget();
    let mut lanes_off = false;
    for fi in 0..FRAMES {
        let f = frame(fi);
        a.vm.run_update_bounded(&prog, &f, &bud);
        b.vm.run_update_bounded(&prog, &f, &bud);
        let want: Vec<Rgb> = fx
            .leds
            .iter()
            .map(|led| a.vm.run_shade_bounded(&prog, &f, led, &bud).0)
            .collect();
        let mut got = vec![(0u8, 0u8, 0u8); N];
        for i0 in (0..N).step_by(L) {
            let n = (N - i0).min(L);
            let mut batch = [fx.leds[i0]; L];
            for l in 0..L {
                batch[l] = fx.leds[i0 + l.min(n - 1)];
            }
            st.batches += 1;
            let mut out = [(0u8, 0u8, 0u8); L];
            let r = if lanes_off {
                Err(Bail::Unsupported)
            } else {
                b.vm.run_shade_lanes(&prog, &f, &batch, &mut sc, &bud, &mut out)
            };
            match r {
                Ok(()) => {
                    st.lane_ok += 1;
                    got[i0..i0 + n].copy_from_slice(&out[..n]);
                }
                Err(e) => {
                    match e {
                        Bail::Diverged => st.diverged += 1,
                        Bail::Unusual => st.unusual += 1,
                        Bail::Unsupported => {
                            st.unsupported += 1;
                            lanes_off = true;
                        }
                    }
                    for i in i0..i0 + n {
                        got[i] = b.vm.run_shade_bounded(&prog, &f, &fx.leds[i], &bud).0;
                    }
                }
            }
        }
        for i in 0..N {
            assert_eq!(
                got[i], want[i],
                "{name}: frame {fi} LED {i}: lanes {:?} != scalar {:?}",
                got[i], want[i]
            );
        }
    }
    let simt = b.vm.lane_w().simt();
    (st, simt)
}

#[test]
fn lanes_match_scalar_over_the_corpus() {
    let fx = fixture();
    let corpus = corpus();
    assert!(
        corpus.len() >= 50,
        "corpus too small: {} (runfiles?)",
        corpus.len()
    );
    let (mut progs, mut ok_all, mut never) = (0, 0, 0);
    let mut total = Stats::default();
    for (name, src) in &corpus {
        for optimize in [true, false] {
            let Ok(c) = ledmapper_fx_compiler::compile_opts(src, optimize) else {
                continue;
            };
            let uniforms: Vec<(u16, Vec<f32>)> = c
                .uniforms
                .iter()
                .map(|u| (u.slot as u16, u.default.clone()))
                .collect();
            let st = check(name, &c.fxb, &uniforms, &fx);
            progs += 1;
            if st.lane_ok == st.batches {
                ok_all += 1;
            }
            if st.lane_ok == 0 {
                never += 1;
            }
            if optimize {
                println!(
                    "{name:40} batches {:4} lanes {:4} diverged {:4} unusual {:3} unsupported {}",
                    st.batches, st.lane_ok, st.diverged, st.unusual, st.unsupported
                );
            }
            total.batches += st.batches;
            total.lane_ok += st.lane_ok;
            total.diverged += st.diverged;
            total.unusual += st.unusual;
            total.unsupported += st.unsupported;
        }
    }
    println!("{progs} programs: {ok_all} all-lanes, {never} never in lanes; {total:?}");
    assert!(progs >= 100);
    // Coverage floor: most batches of the corpus must run in lanes (a lane
    // executor that bails on everything would pass the equality check).
    assert!(
        total.lane_ok * 10 >= total.batches * 7,
        "lane coverage fell: {total:?}"
    );
}

/// The portable kernels are the reference; on a host there are no PIE kernels,
/// so the self-test reports none.
#[test]
fn host_has_no_pie() {
    assert!(!k::HAS_PIE);
    assert_eq!(k::pie_selftest(8), 0);
}

/// Spare lanes of a partial batch copy a real LED, so a 1-LED batch equals the
/// scalar result.
#[test]
fn single_led_batch() {
    let fx = fixture();
    let c = ledmapper_fx_compiler::compile_opts(
        "uniform float speed : 0.0 .. 4.0 = 1.0;\nvoid update() {}\nvec3 shade(Led led) { float h = fract(led.pos.z + time * speed); return hsv2rgb(h, 1.0, 1.0); }",
        true,
    )
    .unwrap();
    let prog = Program::parse(&c.fxb).unwrap();
    let mut d = deck(&prog, &[], &fx);
    let f = frame(3);
    let bud = budget();
    d.vm.run_update_bounded(&prog, &f, &bud);
    let want = d.vm.run_shade_bounded(&prog, &f, &fx.leds[42], &bud).0;
    let mut sc = Box::new(LaneScratch::new());
    let mut out = [(0, 0, 0); L];
    d.vm.run_shade_lanes(&prog, &f, &[fx.leds[42]; L], &mut sc, &bud, &mut out)
        .unwrap();
    assert!(out.iter().all(|c| *c == want));
}

#[test]
fn lane_policy_backs_off_and_probes() {
    use ledmapper_fx_vm::lanes::{Bail, LanePolicy};
    let mut p = LanePolicy::new();
    p.begin_frame(7);
    assert!(p.want());
    // Diverged before any success: stop after EARLY batches this frame.
    for _ in 0..LanePolicy::EARLY {
        assert!(p.want());
        p.record(Err(Bail::Diverged));
    }
    assert!(!p.want());
    // Then BACKOFF scalar frames, then one probe frame.
    for _ in 0..LanePolicy::BACKOFF {
        p.begin_frame(7);
        assert!(!p.want());
    }
    p.begin_frame(7);
    assert!(p.want());
    // A good probe frame keeps the lanes on.
    p.record(Ok(()));
    p.record(Err(Bail::Diverged));
    p.record(Ok(()));
    p.begin_frame(7);
    assert!(p.want());
    // Unsupported: off until the program changes.
    p.record(Err(Bail::Unsupported));
    for _ in 0..100 {
        p.begin_frame(7);
        assert!(!p.want());
    }
    p.begin_frame(8);
    assert!(p.want());
}

/// Hand-written programs for the masked-divergence and owned-write paths: each
/// must stay bit-exact (lanes or fallback), and the ones the lanes can run must
/// run in lanes.
#[test]
fn divergence_and_owned_writes() {
    let fx = fixture();
    let cases: [(&str, &str, bool); 7] = [
        (
            "early return + nested ifs",
            r#"vec3 shade(Led led) {
  int i = led.idx;
  if (mod(i, 3) == 0) { return vec3(0.1, 0.2, 0.3); }
  float v = led.pos.x;
  if (led.pos.y > 0.1) {
    if (mod(i, 2) == 0) { v = v * 2.0; } else { v = sin(v + time); }
  } else {
    v = v + 0.25;
  }
  return vec3(fract(v), v * 0.5, 0.2);
}"#,
            true,
        ),
        (
            "per-LED loop trip count",
            r#"vec3 shade(Led led) {
  float acc = 0.0;
  int n = mod(led.idx, 5);
  for (int k = 0; k < n; k = k + 1) { acc = acc + sin(float(k) + time); }
  return vec3(fract(acc), 0.3, 0.1);
}"#,
            false,
        ),
        (
            "owned buffer cache filled under a branch",
            r#"buffer float c;
vec3 shade(Led led) {
  float a = c[led.idx];
  if (a == 0.0) { a = atan2(led.pos.z, led.pos.x) + 8.0; c[led.idx] = a; }
  return vec3(fract(a + time), 0.5, 0.0);
}"#,
            true,
        ),
        (
            "owned state array, clamped tail falls back",
            r#"state float tr[100];
vec3 shade(Led led) {
  float v = tr[led.idx] * 0.9;
  if (hash(float(led.idx) + floor(time * 30.0)) > 0.8) { v = 1.0; tr[led.idx] = v; }
  return vec3(v, v * 0.5, 0.1);
}"#,
            false,
        ),
        (
            "neighbour read of a written buffer (falls back)",
            r#"buffer float b;
vec3 shade(Led led) {
  float v = b[led.idx + 1];
  b[led.idx] = v * 0.5 + led.pos.x;
  return vec3(fract(v), 0.1, 0.2);
}"#,
            false,
        ),
        (
            "scalar state accumulator (unsupported)",
            r#"state float acc;
vec3 shade(Led led) {
  acc = fract(acc + led.pos.x * 0.01 + 0.003);
  return vec3(acc, 0.5, 0.1);
}"#,
            false,
        ),
        (
            "write then read back own element",
            r#"buffer vec2 p;
vec3 shade(Led led) {
  vec2 q = p[led.idx];
  p[led.idx] = vec2(q.x + 0.01, led.pos.y);
  vec2 r = p[led.idx];
  if (r.x > 0.03) { return vec3(r.x, r.y, 0.0); }
  return vec3(0.0, r.y, r.x);
}"#,
            true,
        ),
    ];
    for (name, src, must_lane) in cases {
        let c = ledmapper_fx_compiler::compile_opts(src, true)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        let (st, simt) = check_simt(name, &c.fxb, &fx);
        println!("{name:50} simt={simt} {st:?}");
        // Uniform programs keep the fast (non-SIMT) executor.
        if name.starts_with("write then read") {
            assert!(!simt, "{name}: switched to SIMT without diverging");
        }
        if name.starts_with("early return") || name.starts_with("per-LED loop") {
            assert!(
                simt,
                "{name}: diverging program never got the SIMT executor"
            );
        }
        if must_lane {
            assert!(
                st.lane_ok + FRAMES * 2 >= st.batches,
                "{name}: expected lanes: {st:?}"
            );
        }
    }
}
