//! LED groups linker (docs/design/led-groups.md §3, §10.3): FXM1 module
//! parsing (fuzzed), link regions (lanes / constants / live / defaults), and
//! `CallImport` through the VM, checked against the compiler's reference
//! semantics.

use ledmapper_fx_compiler::groups::{resolve, GroupDef, GroupFn, Groups};
use ledmapper_fx_compiler::link::group_module;
use ledmapper_fx_compiler::{compile, ImportInfo};
use ledmapper_fx_vm::link::{self, decode, link_forced, read_slot, FORCE_AUTO, FORCE_DEFAULT, FORCE_LIVE};
use ledmapper_fx_vm::{led_cache_bytes, Frame, Led, LinkState, ModErr, Module, Program, Vm};

struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 33) as u32
    }
    fn below(&mut self, n: u32) -> u32 {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }
}

/// The radiolarian of the spec's worked example: core.face1..6 = 30 LEDs each
/// over 0..179, tips.tip1..12 = 10 each over 180..299.
fn radiolarian() -> Groups {
    let mut g = Groups { map_id: "rad".into(), groups: Vec::new() };
    for k in 0..6u32 {
        g.groups.push(GroupDef { path: format!("core.face{}", k + 1), ranges: vec![k * 30, 30], color: 0 });
    }
    for k in 0..12u32 {
        g.groups.push(GroupDef { path: format!("tips.tip{}", k + 1), ranges: vec![180 + k * 10, 10], color: 0 });
    }
    g
}

const RAD_FX: &str = "float tip_glow() { return group_child_t(\"tips\"); }
vec3 shade(Led led) {
  float h = float(group_index(\"tips\")) / float(max(group_count(\"tips\"), 1));
  if (in_group(\"tips\")) { return vec3(1.0, h, tip_glow()); }
  return vec3(group_t(\"core\"), group_t(\"tips.tip3\"), 0.25);
}";

fn core(src: &str) -> (Vec<u8>, Vec<ImportInfo>) {
    let c = compile(src).unwrap_or_else(|e| panic!("{e:?}\n{src}"));
    (c.fxb, c.imports)
}

fn frame(n: u32, k: u32) -> Frame {
    Frame { led_count: n, frame: k, time: 0.25 * k as f32, dt: 0.25, ..Default::default() }
}

/// Render every LED for 3 frames with the given link region (None = unbound)
/// and memo cache on/off.
fn render(fxb: &[u8], n: u32, region: Option<&[u8]>, memo: bool) -> Vec<(u8, u8, u8)> {
    let prog = Program::parse(fxb).unwrap();
    let mut vm = Vm::default();
    let words = prog.led_cache_words();
    let mut cache = vec![0u8; led_cache_bytes(words, n as usize)];
    if memo && words > 0 {
        vm.set_led_cache(&mut cache, words, n as usize);
    }
    if let Some(r) = region {
        vm.set_link(r);
    }
    let mut out = Vec::new();
    for k in 0..3 {
        let f = frame(n, k);
        vm.run_update(&prog, &f);
        for i in 0..n {
            out.push(vm.run_shade(&prog, &f, &Led { idx: i, ..Default::default() }));
        }
    }
    out
}

fn link_region(fxb: &[u8], fxm: &[u8], n: u32, gh: u32, force: u8, cap: usize) -> (Vec<u8>, link::LinkReport) {
    let prog = Program::parse(fxb).unwrap();
    let m = if fxm.is_empty() { None } else { Some(Module::parse(fxm).expect("generated module parses")) };
    let mut mem = vec![0u8; cap];
    let r = link_forced(&prog, m.as_ref(), n as usize, gh, &mut mem, force);
    mem.truncate(r.bytes);
    (mem, r)
}

#[test]
fn radiolarian_worked_example_through_the_vm() {
    let (fxb, imps) = core(RAD_FX);
    assert_eq!(fxb[4], 6);
    let prog = Program::parse(&fxb).unwrap();
    assert_eq!(prog.n_imports() as usize, imps.len());
    let g = radiolarian();
    let m = group_module(&fxb, Some(&g), 300, 0, 4096).unwrap();
    assert!(m.missing.is_empty() && m.warnings.is_empty(), "{m:?}");
    let (mem, r) = link_region(&fxb, &m.fxm, 300, 0, FORCE_AUTO, 16384);
    assert_eq!(r.state, LinkState::Ok as u8);
    assert_eq!(r.live, 0);
    let slot = |sym: &str| imps.iter().find(|i| i.sym() == sym).unwrap().slot;
    let rd = |sym: &str, i: u32| read_slot(&prog, &mem, slot(sym), i);
    // §1.3 worked example.
    assert_eq!(rd("in_group:tips", 185), 1.0);
    assert_eq!(rd("in_group:tips", 5), 0.0);
    let gi = |i| rd("group_index:tips", i).to_bits() as i32;
    assert_eq!((gi(185), gi(299), gi(5)), (0, 11, -1));
    assert_eq!(rd("group_count:tips", 0).to_bits() as i32, 12);
    assert_eq!(rd("group_t:tips.tip3", 200), 0.0);
    assert_eq!(rd("group_t:tips.tip3", 209), 1.0);
    assert_eq!(rd("group_t:tips.tip3", 205), 36408.0 / 65535.0);
    assert_eq!(rd("group_child_t:tips", 205), 36408.0 / 65535.0);
    assert_eq!(rd("group_child_t:tips", 180), 0.0);
    assert_eq!(rd("group_child_t:tips", 5), 0.0);
    // Lanes, live and memo agree on the rendered output.
    let lanes = render(&fxb, 300, Some(&mem), true);
    assert_eq!(lanes, render(&fxb, 300, Some(&mem), false));
    let (live, rl) = link_region(&fxb, &m.fxm, 300, 0, FORCE_LIVE, 16384);
    assert_eq!(rl.lanes, 0);
    assert!(rl.live > 0 && rl.module_resident);
    assert_eq!(lanes, render(&fxb, 300, Some(&live), true));
    assert_eq!(lanes, render(&fxb, 300, Some(&live), false));
    // A tip LED is red-dominant, a core LED is not.
    assert_eq!(lanes[185].0, 255);
    assert!(lanes[5].0 < 255);
}

#[test]
fn unbound_and_mismatched_modules_read_defaults() {
    let (fxb, imps) = core(RAD_FX);
    let prog = Program::parse(&fxb).unwrap();
    let g = radiolarian();
    let n = 300;
    // Defaults: false, -1, 0, 0.
    let want_default = |s: u8| {
        let i = &imps[s as usize];
        decode(i.ret, i.default_raw()).to_bits()
    };
    let check_defaults = |mem: &[u8]| {
        for s in 0..prog.n_imports() {
            for i in [0, 185, 299] {
                assert_eq!(read_slot(&prog, mem, s, i).to_bits(), want_default(s), "slot {s} led {i}");
            }
        }
    };
    let unbound = render(&fxb, n, None, true);
    // An unbound format-6 program renders its defaults.
    check_defaults(&[]);
    // A stale groups hash: not bound (NoModule), defaults.
    let m = group_module(&fxb, Some(&g), n, 0x1234_5678, 4096).unwrap();
    let (mem, r) = link_region(&fxb, &m.fxm, n, 0x9999_9999, FORCE_AUTO, 16384);
    assert_eq!(r.state, LinkState::NoModule as u8);
    check_defaults(&mem);
    assert_eq!(render(&fxb, n, Some(&mem), true), unbound);
    // ...and with the matching hash it binds.
    let (_, r) = link_region(&fxb, &m.fxm, n, 0x1234_5678, FORCE_AUTO, 16384);
    assert_eq!(r.state, LinkState::Ok as u8);
    // An import_hash mismatch (a module for another core): defaults.
    let (other, _) = core("vec3 shade(Led led) { if (in_group(\"tips\")) { return vec3(1.0); } return vec3(0.0); }");
    let mo = group_module(&other, Some(&g), n, 0, 4096).unwrap();
    let (mem, r) = link_region(&fxb, &mo.fxm, n, 0, FORCE_AUTO, 16384);
    assert_eq!(r.state, LinkState::NoModule as u8);
    check_defaults(&mem);
    // Forced DEFAULT: NoModule, defaults.
    let (mem, r) = link_region(&fxb, &m.fxm, n, 0x1234_5678, FORCE_DEFAULT, 16384);
    assert_eq!(r.state, LinkState::NoModule as u8);
    check_defaults(&mem);
    // A core with no imports: state None, nothing written.
    let (plain, _) = core("vec3 shade(Led led) { return vec3(0.5); }");
    let p = Program::parse(&plain).unwrap();
    assert_eq!((p.n_imports(), p.import_hash()), (0, 0));
    let mut buf = [0u8; 64];
    let r = link::link(&p, None, 10, 0, &mut buf);
    assert_eq!((r.state, r.bytes), (LinkState::None as u8, 0));
}

#[test]
fn partial_when_mem_is_short_keeps_what_fits() {
    let (fxb, imps) = core(RAD_FX);
    let prog = Program::parse(&fxb).unwrap();
    let g = radiolarian();
    let n = 300u32;
    let m = group_module(&fxb, Some(&g), n, 0, 4096).unwrap();
    let res = resolve(&g, n);
    let hdr = 8 + 8 * imps.len();
    // Room for the header and the first lane only (in_group: a 38-byte bitmap).
    let (mem, r) = link_region(&fxb, &m.fxm, n, 0, FORCE_AUTO, hdr + 40);
    assert_eq!(r.state, LinkState::Partial as u8, "{r:?}");
    assert!(r.lanes >= 1 && r.empty >= 1, "{r:?}");
    for imp in &imps {
        let f = GroupFn::from_name(&imp.func).unwrap();
        for i in 0..n {
            let got = read_slot(&prog, &mem, imp.slot, i).to_bits();
            let full = decode(imp.ret, res.eval(f, &imp.path, i)).to_bits();
            let dflt = decode(imp.ret, imp.default_raw()).to_bits();
            assert!(got == full || got == dflt, "{} led {i}", imp.sym());
        }
    }
    // in_group (slot order first, a 1-bit lane) is bound and correct.
    let s = imps.iter().find(|i| i.func == "group_index").unwrap().slot;
    let _ = s;
    let ig = imps.iter().find(|i| i.func == "in_group").unwrap();
    for i in 0..n {
        assert_eq!(read_slot(&prog, &mem, ig.slot, i), res.eval(GroupFn::InGroup, "tips", i) as f32);
    }
    // Too small for even the slot table: nothing written, all defaults.
    let (mem, r) = link_region(&fxb, &m.fxm, n, 0, FORCE_AUTO, 4);
    assert_eq!((r.bytes, r.state), (0, LinkState::Partial as u8));
    assert!(mem.is_empty());
    // link never writes past mem.
    let mut big = vec![0xAAu8; 4096];
    let r = link::link(&prog, Some(&Module::parse(&m.fxm).unwrap()), n as usize, 0, &mut big[..100]);
    assert!(r.bytes <= 100);
    assert!(big[100..].iter().all(|&b| b == 0xAA));
}

#[test]
fn update_reads_fixture_constants_and_led_zero() {
    // group_count in update() (a FIXTURE_CONST) and a helper's per-LED query
    // at LED 0 read the linked region in frame code too.
    let src = "state float k;\nstate float z;\nfloat first() { return float(group_index(\"tips\")); }\nvoid update() { k = float(group_count(\"tips\")); }\nvec3 shade(Led led) { return vec3(k / 16.0, first() / 16.0, 0.0); }";
    let (fxb, _) = core(src);
    let mut g = radiolarian();
    // Make LED 0 a tip so the helper's LED-0 read is visible.
    g.groups.push(GroupDef { path: "tips.tip13".into(), ranges: vec![0, 1], color: 0 });
    let m = group_module(&fxb, Some(&g), 300, 0, 4096).unwrap();
    let (mem, _) = link_region(&fxb, &m.fxm, 300, 0, FORCE_AUTO, 16384);
    let prog = Program::parse(&fxb).unwrap();
    let mut vm = Vm::default();
    vm.set_link(&mem);
    vm.run_update(&prog, &frame(300, 0));
    assert_eq!(vm.state[0], 13.0);
    vm.clear_link();
    vm.run_update(&prog, &frame(300, 1));
    assert_eq!(vm.state[0], 0.0);
}

#[test]
fn relink_invalidates_the_memo_cache() {
    let src = "vec3 shade(Led led) { float h = float(group_index(\"tips\")) / 16.0; return vec3(hsv2rgb(h, 1.0, 1.0).x, h, 0.0); }";
    let (fxb, _) = core(src);
    let prog = Program::parse(&fxb).unwrap();
    assert!(prog.led_cache_words() > 0, "the expression around the query is memoized");
    let g1 = radiolarian();
    let mut g2 = radiolarian();
    g2.groups.reverse(); // tips in the opposite order
    let m1 = group_module(&fxb, Some(&g1), 300, 0, 4096).unwrap();
    let m2 = group_module(&fxb, Some(&g2), 300, 0, 4096).unwrap();
    let (r1, _) = link_region(&fxb, &m1.fxm, 300, 0, FORCE_AUTO, 16384);
    let (r2, _) = link_region(&fxb, &m2.fxm, 300, 0, FORCE_AUTO, 16384);
    let words = prog.led_cache_words();
    let mut cache = vec![0u8; led_cache_bytes(words, 300)];
    let mut vm = Vm::default();
    vm.set_led_cache(&mut cache, words, 300);
    let led = Led { idx: 185, ..Default::default() };
    vm.set_link(&r1);
    let a = vm.run_shade(&prog, &frame(300, 0), &led);
    vm.set_link(&r2);
    let b = vm.run_shade(&prog, &frame(300, 1), &led);
    assert_ne!(a, b, "relinking must not serve the old memoized value");
    assert_eq!(b, render(&fxb, 300, Some(&r2), false)[185]);
}

// --- module parsing ------------------------------------------------------------

fn hand_module(code: &[u8], consts: &[i32], data: &[u8], slots: &[(u16, u8)]) -> Vec<u8> {
    let mut b = b"FXM1".to_vec();
    b.extend_from_slice(&[1, 0, slots.len() as u8, 0]);
    b.extend_from_slice(&0u32.to_le_bytes());
    b.extend_from_slice(&0u32.to_le_bytes());
    b.extend_from_slice(&(consts.len() as u16).to_le_bytes());
    b.extend_from_slice(&(code.len() as u16).to_le_bytes());
    b.extend_from_slice(&(data.len() as u16).to_le_bytes());
    b.extend_from_slice(&[0, 0]);
    for &(e, bits) in slots {
        b.extend_from_slice(&e.to_le_bytes());
        b.extend_from_slice(&[bits, 0]);
    }
    for c in consts {
        b.extend_from_slice(&c.to_le_bytes());
    }
    b.extend_from_slice(code);
    b.extend_from_slice(data);
    b
}

#[test]
fn module_static_validation_rejects_bad_code() {
    // led < 5 ? 1 : 2
    let ok = [0x04, 0, 1, 0x00, 0, 0, 0x68, 0, 5, 0, 0x00, 1, 0, 0x21, 1, 0x00, 2, 0, 0x21, 1];
    let m = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    let p = Module::parse(&m).expect("valid");
    assert_eq!((p.eval(0, 3), p.eval(0, 7)), (Some(1), Some(2)));
    // backward branch
    let mut bad = ok;
    bad[8..10].copy_from_slice(&(-4i16).to_le_bytes());
    assert_eq!(Module::parse(&hand_module(&bad, &[5, 1, 2], &[], &[(0, 8)])).err(), Some(ModErr::BadCode));
    // branch into the middle of an instruction
    let mut bad = ok;
    bad[8] = 4;
    assert_eq!(Module::parse(&hand_module(&bad, &[5, 1, 2], &[], &[(0, 8)])).err(), Some(ModErr::BadCode));
    // const index out of range
    assert_eq!(Module::parse(&hand_module(&ok, &[5, 1], &[], &[(0, 8)])).err(), Some(ModErr::BadCode));
    // LoadLocal operands other than 0, 1
    for ops in [[1u8, 1], [0, 2]] {
        let mut bad = ok;
        bad[1..3].copy_from_slice(&ops);
        assert_eq!(Module::parse(&hand_module(&bad, &[5, 1, 2], &[], &[(0, 8)])).err(), Some(ModErr::BadCode));
    }
    // Ret operand, BrCmpI kind, unknown opcode
    for (at, v) in [(14usize, 2u8), (7, 6), (0, 0x99)] {
        let mut bad = ok;
        bad[at] = v;
        assert!(Module::parse(&hand_module(&bad, &[5, 1, 2], &[], &[(0, 8)])).is_err());
    }
    // slot entry mid-instruction / past the code; bad lane bits
    assert_eq!(Module::parse(&hand_module(&ok, &[5, 1, 2], &[], &[(1, 8)])).err(), Some(ModErr::BadSlot));
    assert_eq!(Module::parse(&hand_module(&ok, &[5, 1, 2], &[], &[(99, 8)])).err(), Some(ModErr::BadSlot));
    assert_eq!(Module::parse(&hand_module(&ok, &[5, 1, 2], &[], &[(0, 7)])).err(), Some(ModErr::BadSlot));
    // LoadTab past the data
    let tab = [0x04, 0, 1, 0xF0, 0, 0, 9, 0, 0, 0x21, 1];
    assert_eq!(Module::parse(&hand_module(&tab, &[], &[0xFF], &[(0, 1)])).err(), Some(ModErr::BadData));
    let m = hand_module(&tab, &[], &[0b1010_0101, 1], &[(0, 1)]);
    let p = Module::parse(&m).unwrap();
    let got: Vec<_> = (0..10).map(|i| p.eval(0, i).unwrap()).collect();
    assert_eq!(got, vec![1, 0, 1, 0, 0, 1, 0, 1, 1, 0]);
    // header: flags, reserved, size mismatch, magic, version
    let mut h = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    h[5] = 1;
    assert_eq!(Module::parse(&h).err(), Some(ModErr::BadHeader));
    let mut h = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    h.push(0);
    assert_eq!(Module::parse(&h).err(), Some(ModErr::BadHeader));
    let mut h = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    h.pop();
    assert_eq!(Module::parse(&h).err(), Some(ModErr::TooShort));
    let mut h = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    h[0] = b'X';
    assert_eq!(Module::parse(&h).err(), Some(ModErr::BadMagic));
    let mut h = hand_module(&ok, &[5, 1, 2], &[], &[(0, 8)]);
    h[4] = 2;
    assert_eq!(Module::parse(&h).err(), Some(ModErr::BadVersion));
    // Empty slot
    let e = hand_module(&ok, &[5, 1, 2], &[], &[(0xFFFF, 0)]);
    assert_eq!(Module::parse(&e).unwrap().eval(0, 1), None);
    // Runtime: stack overflow / underflow / running off the end -> None.
    let push9: Vec<u8> = (0..9).flat_map(|_| [0x00u8, 0, 0]).chain([0x21, 1]).collect();
    assert_eq!(Module::parse(&hand_module(&push9, &[1], &[], &[(0, 8)])).unwrap().eval(0, 0), None);
    let under = [0x23u8, 0x21, 1];
    assert_eq!(Module::parse(&hand_module(&under, &[], &[], &[(0, 8)])).unwrap().eval(0, 0), None);
    let off = [0x00u8, 0, 0];
    assert_eq!(Module::parse(&hand_module(&off, &[1], &[], &[(0, 8)])).unwrap().eval(0, 0), None);
}

#[test]
fn module_parse_never_panics_fuzz() {
    // 100k random and mutated modules: parse never panics, and a module that
    // parses evaluates (and links) without panicking for any LED.
    let (fxb, _) = core(RAD_FX);
    let prog = Program::parse(&fxb).unwrap();
    let seeds: Vec<Vec<u8>> =
        [radiolarian()].iter().map(|g| group_module(&fxb, Some(g), 300, 0, 4096).unwrap().fxm).collect();
    let mut rng = Lcg(0x5eed_1234);
    let mut parsed = 0;
    let mut mem = vec![0u8; 4096];
    for it in 0..100_000u32 {
        let b: Vec<u8> = if it % 3 == 0 {
            let n = rng.below(96) as usize;
            let mut b: Vec<u8> = (0..n).map(|_| rng.next() as u8).collect();
            if b.len() >= 8 && rng.below(2) == 0 {
                b[..4].copy_from_slice(b"FXM1");
                b[4] = 1;
            }
            b
        } else {
            let mut b = seeds[0].clone();
            for _ in 0..1 + rng.below(4) {
                let i = rng.below(b.len() as u32) as usize;
                match rng.below(3) {
                    0 => b[i] = rng.next() as u8,
                    1 => b[i] ^= 1 << rng.below(8),
                    _ => {
                        b.truncate(i.max(1));
                    }
                }
            }
            b
        };
        if let Ok(m) = Module::parse(&b) {
            parsed += 1;
            for s in 0..m.n_slots().min(8) {
                for led in [0u32, 1, 185, 299, 70000] {
                    let _ = m.eval(s, led);
                }
            }
            if it % 50 == 0 {
                let r = link::link(&prog, Some(&m), 300, 0, &mut mem);
                assert!(r.bytes <= mem.len());
            }
        }
    }
    assert!(parsed > 100, "mutations should keep some modules valid ({parsed})");
}

// --- random differential --------------------------------------------------------

const SEGS: &[&str] = &["a", "b", "c", "t1", "t2", "t10", "x_y"];

fn random_groups(rng: &mut Lcg, n: u32) -> Groups {
    let mut g = Groups { map_id: "m".into(), groups: Vec::new() };
    let count = 1 + rng.below(64);
    for _ in 0..count {
        let depth = 1 + rng.below(4);
        let path: Vec<&str> = (0..depth).map(|_| SEGS[rng.below(SEGS.len() as u32) as usize]).collect();
        let path = path.join(".");
        if g.groups.iter().any(|d| d.path == path) {
            continue;
        }
        let mut ranges = Vec::new();
        for _ in 0..rng.below(5) {
            let s = rng.below(n);
            let span = 1 + rng.below(300);
            let c = 1 + rng.below((n - s).min(span));
            ranges.extend([s, c]);
        }
        g.groups.push(GroupDef { path, ranges, color: 0 });
    }
    g
}

fn random_path(rng: &mut Lcg, g: &Groups) -> String {
    if rng.below(8) == 0 {
        return "nope.missing".into();
    }
    let d = &g.groups[rng.below(g.groups.len() as u32) as usize];
    let segs: Vec<&str> = d.path.split('.').collect();
    segs[..1 + rng.below(segs.len() as u32) as usize].join(".")
}

#[test]
fn lanes_live_and_reference_agree_on_random_groups() {
    let mut rng = Lcg(0xfeed_beef);
    for case in 0..24 {
        let n = 1 + rng.below(2048);
        let g = random_groups(&mut rng, n);
        let p: Vec<String> = (0..5).map(|_| random_path(&mut rng, &g)).collect();
        let src = format!(
            "float helper() {{ return group_t(\"{p3}\") + float(group_index(\"{p4}\")); }}
vec3 shade(Led led) {{
  float a = group_t(\"{p0}\");
  float b = float(group_index(\"{p1}\") + 1) / float(group_count(\"{p1}\") + 1);
  if (in_group(\"{p2}\")) {{ return vec3(a, b, group_child_t(\"{p1}\")); }}
  return vec3(b, fract(a * 7.0 + time), fract(helper() * 0.37));
}}",
            p0 = p[0],
            p1 = p[1],
            p2 = p[2],
            p3 = p[3],
            p4 = p[4]
        );
        let (fxb, imps) = core(&src);
        let prog = Program::parse(&fxb).unwrap();
        let gh = 0xC0FF_EE00 ^ case;
        let m = group_module(&fxb, Some(&g), n, gh, 1 << 20).unwrap();
        let res = resolve(&g, n);
        let (lanes, rl) = link_region(&fxb, &m.fxm, n, gh, FORCE_AUTO, 1 << 20);
        let (live, rv) = link_region(&fxb, &m.fxm, n, gh, FORCE_LIVE, 1 << 20);
        if !m.fxm.is_empty() {
            assert_eq!(rl.state, LinkState::Ok as u8, "case {case}: {rl:?}");
            assert_eq!(rv.lanes, 0);
        }
        // (c) every slot, every LED: lanes == live == reference (decoded).
        for imp in &imps {
            let f = GroupFn::from_name(&imp.func).unwrap();
            for i in 0..n {
                let want = decode(imp.ret, res.eval(f, &imp.path, i)).to_bits();
                assert_eq!(
                    read_slot(&prog, &lanes, imp.slot, i).to_bits(),
                    want,
                    "case {case} {} led {i} (lanes)",
                    imp.sym()
                );
                assert_eq!(
                    read_slot(&prog, &live, imp.slot, i).to_bits(),
                    want,
                    "case {case} {} led {i} (live)",
                    imp.sym()
                );
            }
        }
        // (a)/(b)/(d) the rendered frames: lanes / live, memo bound / unbound.
        let a = render(&fxb, n, Some(&lanes), true);
        assert_eq!(a, render(&fxb, n, Some(&lanes), false), "case {case}: memo");
        assert_eq!(a, render(&fxb, n, Some(&live), true), "case {case}: live");
        assert_eq!(a, render(&fxb, n, Some(&live), false), "case {case}: live, no memo");
    }
}

// --- run-length bake == per-LED evaluation --------------------------------------

/// A random module function over the id: a tree of id/constant compares (every kind,
/// both operand orders, some on a derived value) with constant, linear and table leaves.
fn rand_func(rng: &mut Lcg, depth: u32, n: u32, consts: &mut Vec<i32>, data: &mut Vec<u8>) -> Vec<u8> {
    let k = |v: i32, consts: &mut Vec<i32>| -> [u8; 3] {
        consts.push(v);
        let i = (consts.len() - 1) as u16;
        [0x00, i as u8, (i >> 8) as u8]
    };
    let local = [0x04u8, 0, 1];
    if depth == 0 || rng.below(4) == 0 {
        let mut c = Vec::new();
        match rng.below(4) {
            0 => {
                c.extend(k(rng.below(5) as i32 - 2, consts));
            }
            1 => {
                // ((id + a) * b) / d
                c.extend(local);
                c.extend(k(rng.below(64) as i32 - 32, consts));
                c.push(0x23);
                c.extend(k(1 + rng.below(70000) as i32, consts));
                c.push(0x25);
                c.extend(k(rng.below(9) as i32, consts));
                c.push(0x26);
            }
            2 => {
                // table[id - lo]
                let count = 1 + rng.below(200) as u16;
                let enc = rng.below(4) as u8;
                let off = data.len() as u16;
                let bytes = match enc {
                    0 => (count as usize).div_ceil(8),
                    1 => count as usize,
                    _ => 2 * count as usize,
                };
                data.extend((0..bytes).map(|_| rng.next() as u8));
                c.extend(local);
                c.extend(k(rng.below(n) as i32, consts));
                c.push(0x24);
                c.extend([0xF0, off as u8, (off >> 8) as u8, count as u8, (count >> 8) as u8, enc]);
            }
            _ => {
                c.extend(local);
            }
        }
        c.extend([0x21, 1]);
        return c;
    }
    let left = rand_func(rng, depth - 1, n, consts, data);
    let right = rand_func(rng, depth - 1, n, consts, data);
    let kind = rng.below(6) as u8;
    let pivot = rng.below(n + 2) as i32 - 1;
    let mut c = Vec::new();
    match rng.below(6) {
        0 => {
            c.extend(k(pivot, consts));
            c.extend(local);
        }
        1 => {
            c.extend(local);
            c.extend(k(1, consts));
            c.push(0x23);
            c.extend(k(pivot, consts));
        }
        _ => {
            c.extend(local);
            c.extend(k(pivot, consts));
        }
    }
    let rel = left.len() as u16;
    c.extend([0x68, kind, rel as u8, (rel >> 8) as u8]);
    c.extend(left);
    c.extend(right);
    c
}

#[test]
fn run_length_bake_matches_per_led_eval() {
    // Lanes come from a run-length bake (one traced evaluation per run): every LED of
    // every lane must equal the module run LED by LED (the LIVE region), for compiled
    // modules (above) and for random trees over every compare kind and leaf shape.
    let (fxb, imps) = core(
        "vec3 shade(Led led) {
  float a = float(group_index(\"a\"));
  if (in_group(\"b\")) { return vec3(group_t(\"a\"), a, 0.0); }
  return vec3(a, group_t(\"b\"), float(group_index(\"b\")));
}",
    );
    let prog = Program::parse(&fxb).unwrap();
    let ns = prog.n_imports();
    let mut rng = Lcg(0xba4e_0001);
    let mut checked = 0;
    for case in 0..400 {
        let n = 1 + rng.below(1500);
        let mut consts = Vec::new();
        let mut data = Vec::new();
        let mut code = Vec::new();
        let mut slots = Vec::new();
        for _ in 0..ns {
            let depth = rng.below(7);
            let f = rand_func(&mut rng, depth, n, &mut consts, &mut data);
            let bits = [8u8, 16, 32, 1][rng.below(4) as usize];
            slots.push((code.len() as u16, bits));
            code.extend(f);
        }
        let mut m = hand_module(&code, &consts, &data, &slots);
        m[8..12].copy_from_slice(&prog.import_hash().to_le_bytes());
        let Ok(module) = Module::parse(&m) else { panic!("case {case}: generated module must parse") };
        let mut lanes = vec![0u8; 1 << 16];
        let mut live = vec![0u8; 1 << 16];
        let rl = link_forced(&prog, Some(&module), n as usize, 0, &mut lanes, FORCE_AUTO);
        let rv = link_forced(&prog, Some(&module), n as usize, 0, &mut live, FORCE_LIVE);
        assert_eq!(rl.state, LinkState::Ok as u8, "case {case}");
        assert_eq!((rl.live, rv.lanes), (0, 0), "case {case}");
        for imp in &imps {
            for i in 0..n {
                assert_eq!(
                    read_slot(&prog, &lanes[..rl.bytes], imp.slot, i).to_bits(),
                    read_slot(&prog, &live[..rv.bytes], imp.slot, i).to_bits(),
                    "case {case} slot {} led {i}",
                    imp.slot
                );
                checked += 1;
            }
        }
    }
    assert!(checked > 100_000, "{checked}");
}
