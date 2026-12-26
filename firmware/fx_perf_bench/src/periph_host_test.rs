//! Host run of the peripheral bench engine: every effect on one thread and on
//! two (the second thread stands in for the P4's core 1), same digests; prints
//! `fxpb-host <name> <digest> safe=<0|1>` for comparison with the P4 log (and
//! with simd_digest_test's `fxsb-host` lines: the same frames, so the same
//! digests).

use std::sync::Mutex;
use std::thread::JoinHandle;

use crate::periph_bench::{fixture_for, plan, render, share};
use crate::EFFECTS;

static WORKER: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

fn zero() -> u32 {
    0
}
fn kick() {
    *WORKER.lock().unwrap() = Some(std::thread::spawn(|| unsafe { share(1) }));
}
fn join() {
    if let Some(h) = WORKER.lock().unwrap().take() {
        h.join().unwrap();
    }
}

#[test]
fn host_one_core_equals_two() {
    let (mut n_fx, mut n_safe) = (0, 0);
    for d in EFFECTS.iter() {
        let Some((kind, n)) = plan(d) else { continue };
        if !d.err.is_empty() {
            continue;
        }
        unsafe { fixture_for(kind, n) };
        let Ok(one) = (unsafe { render(d, n, false, 0, zero, kick, join) }) else {
            continue;
        };
        let two = unsafe { render(d, n, true, 0, zero, kick, join) }.unwrap();
        assert_eq!(one.digest, two.digest, "{}: two-core digest differs", d.name);
        println!("fxpb-host {} {:08x} safe={}", d.name, one.digest, two.safe as u8);
        n_fx += 1;
        n_safe += two.safe as u32;
    }
    println!("fxpb-host total fx={n_fx} safe={n_safe}");
    assert!(n_fx > 50);
}
