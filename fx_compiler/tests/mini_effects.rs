//! The splanc.mini demo effects (rock_follow, handoff) in the VM: never dark, one light, lost messages.
use ledmapper_fx_compiler::{compile, Compiled};
use ledmapper_fx_vm::{Frame, Led, Program, Vm};
const N: u32 = 200;
struct Lamp {
    c: Compiled,
    vm: Box<Vm>,
    n: u32,
}
impl Lamp {
    fn new(src: &str) -> Lamp {
        let c = compile(src).unwrap_or_else(|d| panic!("{d:?}"));
        assert!(c.warnings.is_empty(), "{:?}", c.warnings);
        let mut vm = Box::new(Vm::new());
        for u in &c.uniforms {
            vm.set_uniform(u.slot as usize, &u.default);
        }
        Lamp { c, vm, n: 0 }
    }
    fn set(&mut self, name: &str, v: &[f32]) {
        let s = self.c.uniforms.iter().find(|u| u.name == name).unwrap().slot;
        self.vm.set_uniform(s as usize, v);
    }
    /// One 20 ms frame: per LED the brightest channel.
    fn frame(&mut self) -> Vec<u8> {
        let p = Program::parse(&self.c.fxb).unwrap();
        let q = |x: f32| (x * 65536.0) as i32;
        let f = Frame {
            frame: self.n,
            time: self.n as f32 * 0.02,
            dt: 0.02,
            dt_fix: q(0.02),
            led_count: N,
            room_min: [-0.5; 3],
            room_max: [0.5; 3],
            room_min_fix: [q(-0.5); 3],
            room_max_fix: [q(0.5); 3],
            ..Default::default()
        };
        self.n += 1;
        self.vm.run_update(&p, &f);
        self.vm.run_prep(&p, &f, &Default::default());
        (0..N)
            .map(|i| {
                let a = i as f32 / N as f32 * 6.2831853;
                let pos = [0.4 * a.cos(), 0.4 * a.sin(), 0.0];
                let l = Led {
                    idx: i,
                    pos,
                    pos_fix: pos.map(q),
                    ..Default::default()
                };
                let c = self.vm.run_shade(&p, &f, &l);
                c.0.max(c.1).max(c.2)
            })
            .collect()
    }
}
fn peak(v: &[u8]) -> u8 {
    *v.iter().max().unwrap()
}
fn low(v: &[u8]) -> u8 {
    *v.iter().min().unwrap()
}
const A: &str = include_str!("mini_effects/handoff_A.fx");
const B: &str = include_str!("mini_effects/handoff_B.fx");
const FAINT: u8 = 20;

#[test]
fn never_dark_without_messages() {
    let (mut a, mut b, mut r) = (
        Lamp::new(A),
        Lamp::new(B),
        Lamp::new(include_str!("mini_effects/rock_follow.fx")),
    );
    for _ in 0..500 {
        let (x, y, z) = (a.frame(), b.frame(), r.frame());
        assert!(low(&x) > 0 && low(&y) > 0 && low(&z) > 0);
        assert!(
            peak(&x) > 200 && peak(&y) <= FAINT,
            "A holds the light: {} {}",
            peak(&x),
            peak(&y)
        );
        assert!(peak(&z) > 80);
    }
}
#[test]
fn a_tap_moves_the_light_and_it_is_always_somewhere() {
    let (mut a, mut b) = (Lamp::new(A), Lamp::new(B));
    for taps in 0..6 {
        for l in [&mut a, &mut b] {
            l.set("taps", &[taps as f32]);
            l.set("age", &[0.1]);
        }
        for k in 0..100 {
            let (x, y) = (a.frame(), b.frame());
            assert!(low(&x) > 0 && low(&y) > 0);
            assert!(peak(&x).max(peak(&y)) > 200, "taps {taps} frame {k}: both off");
            if k > 65 {
                let (on, off) = if taps % 2 == 0 { (&x, &y) } else { (&y, &x) };
                assert!(peak(on) > 200 && peak(off) <= FAINT, "taps {taps} frame {k}");
            }
        }
    }
}
#[test]
fn a_lost_message_is_made_good_and_a_restart_joins() {
    let (mut a, mut b) = (Lamp::new(A), Lamp::new(B));
    for l in [&mut a, &mut b] {
        l.set("age", &[0.1]);
    }
    for _ in 0..50 {
        a.frame();
        b.frame();
    }
    a.set("taps", &[1.0]); // B misses it and hears the repeat 0.5 s later
    let (mut both_on, mut both_off) = (0, 0);
    for k in 0..200 {
        if k == 25 {
            b.set("taps", &[1.0]);
        }
        let (x, y) = (peak(&a.frame()), peak(&b.frame()));
        both_on += (x > 128 && y > 128) as u32;
        both_off += (x < 128 && y < 128) as u32;
        if k > 90 {
            assert!(x <= FAINT && y > 200);
        }
    }
    println!("one lost message: both above half {both_on} frames, both below half {both_off} frames of 20 ms");
    let mut b2 = Lamp::new(B);
    b2.set("taps", &[1.0]);
    b2.set("age", &[0.1]);
    assert!(peak(&b2.frame()) > 200, "joins at once");
}
#[test]
fn the_rock_turns_the_light() {
    let mut r = Lamp::new(include_str!("mini_effects/rock_follow.fx"));
    r.set("age", &[0.1]);
    for (g, at) in [
        ([0.0, -1.0, 0.0], 50usize),
        ([0.0, 1.0, 0.0], 150),
        ([1.0, 0.0, 0.0], 100),
        ([-1.0, 0.0, 0.0], 0),
        ([0.0, 0.0, 0.0], 0),
    ] {
        r.set("g", &g);
        let v = r.frame();
        assert!(
            low(&v) > 0 && v[at] > 200 && v[(at + 100) % 200] <= FAINT,
            "{g:?}: {} {}",
            v[at],
            v[(at + 100) % 200]
        );
    }
}

#[test]
fn board_3_glows_calmly() {
    let mut l = Lamp::new(include_str!("mini_effects/board3_calm.fx"));
    let v: Vec<Vec<u8>> = (0..1000).map(|_| l.frame()).collect(); // 20 s
    let p: Vec<u8> = v.iter().map(|f| peak(f)).collect();
    println!("board 3: {}..{} of 255", low(&p), peak(&p));
    assert!(low(&p) >= 5 && peak(&p) <= 30, "faint, never dark");
    assert!(peak(&p) - low(&p) >= 8, "it breathes");
    assert!(p.windows(2).all(|w| w[0].abs_diff(w[1]) <= 1), "no jumps");
}

/// The handoff reads the count as a float: an int export crosses the mesh as raw bits
/// (5 taps read as 7e-45, seen on the owner's board 3), and the light would never move.
#[test]
fn the_touch_driver_sends_a_float() {
    let c = compile(include_str!("mini_effects/touch_driver.fx")).unwrap_or_else(|d| panic!("{d:?}"));
    let kinds: Vec<_> = c.exports.iter().map(|e| (e.name.clone(), format!("{:?}", e.ty))).collect();
    assert_eq!(kinds, [("taps".to_string(), "Float".to_string())]);
}
