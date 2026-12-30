//! Host run of the SIMD bench engine: every effect, scalar vs lanes, same
//! digests; prints `fxsb-host <name> <digest>` for comparison with the P4 log.

use crate::simd_bench::{fixture_for, plan, render, Mode};
use crate::EFFECTS;

fn zero() -> u32 {
    0
}

#[test]
fn host_digests() {
    let mut n_fx = 0;
    for d in EFFECTS.iter() {
        let Some((kind, n)) = plan(d) else { continue };
        if !d.err.is_empty() {
            continue;
        }
        unsafe { fixture_for(kind, n) };
        let Ok(s) = (unsafe { render(d, n, Mode::Scalar, 0, zero) }) else {
            continue;
        };
        let l = unsafe { render(d, n, Mode::Lanes, 0, zero) }.unwrap();
        assert_eq!(s.digest, l.digest, "{}: lanes digest differs", d.name);
        println!("fxsb-host {} {:08x}", d.name, s.digest);
        n_fx += 1;
    }
    assert!(n_fx > 50);
}
