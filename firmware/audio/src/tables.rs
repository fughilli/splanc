//! Compile-time tables (flash, no RAM): the Hann window, the FFT twiddles, the
//! halfband decimator's taps and the log2 mantissa table. Built by `const fn`
//! f64 math (Taylor series), so nothing is computed at boot and nothing needs
//! libm.

use crate::{HALFBAND_TAPS, WIN};

const PI: f64 = core::f64::consts::PI;

/// sin(x) for x in [-2π, 2π]: reduced to [-π, π], then the Taylor series to x^25
/// (error < 1e-12 there).
pub const fn sin(x: f64) -> f64 {
    let mut x = x;
    while x > PI {
        x -= 2.0 * PI;
    }
    while x < -PI {
        x += 2.0 * PI;
    }
    let x2 = x * x;
    let mut term = x;
    let mut sum = x;
    let mut n = 1.0;
    let mut i = 0;
    while i < 12 {
        term = -term * x2 / ((n + 1.0) * (n + 2.0));
        sum += term;
        n += 2.0;
        i += 1;
    }
    sum
}

pub const fn cos(x: f64) -> f64 {
    sin(x + PI / 2.0)
}

/// ln(m) for m in [1, 2]: 2·atanh((m-1)/(m+1)), s ≤ 1/3, to s^31.
const fn ln_mant(m: f64) -> f64 {
    let s = (m - 1.0) / (m + 1.0);
    let s2 = s * s;
    let mut p = s;
    let mut sum = 0.0;
    let mut k = 1.0;
    while k < 32.0 {
        sum += p / k;
        p *= s2;
        k += 2.0;
    }
    2.0 * sum
}

const fn round_i32(x: f64) -> i32 {
    if x >= 0.0 {
        (x + 0.5) as i32
    } else {
        (x - 0.5) as i32
    }
}

/// Periodic Hann window over [`WIN`] samples, Q15 (0 ..= 32767).
pub static HANN_Q15: [i16; WIN] = {
    let mut w = [0i16; WIN];
    let mut n = 0;
    while n < WIN {
        let v = 0.5 - 0.5 * cos(2.0 * PI * n as f64 / WIN as f64);
        w[n] = round_i32(v * 32767.0) as i16;
        n += 1;
    }
    w
};

/// cos / sin of 2πk/512 for k = 0..=256, Q15. The 256-point complex FFT's
/// twiddles are the even entries; the real-FFT split uses all of them.
pub static COS512_Q15: [i16; WIN / 2 + 1] = {
    let mut t = [0i16; WIN / 2 + 1];
    let mut k = 0;
    while k <= WIN / 2 {
        t[k] = round_i32(cos(2.0 * PI * k as f64 / WIN as f64) * 32767.0) as i16;
        k += 1;
    }
    t
};
pub static SIN512_Q15: [i16; WIN / 2 + 1] = {
    let mut t = [0i16; WIN / 2 + 1];
    let mut k = 0;
    while k <= WIN / 2 {
        t[k] = round_i32(sin(2.0 * PI * k as f64 / WIN as f64) * 32767.0) as i16;
        k += 1;
    }
    t
};

/// log2(1 + f/256) · 256 for f = 0..256 (the Q8 mantissa of [`crate::fmath::log2_q8`]).
pub static LOG2_MANT_Q8: [u8; 256] = {
    let mut t = [0u8; 256];
    let mut f = 0;
    while f < 256 {
        let l = ln_mant(1.0 + f as f64 / 256.0) / core::f64::consts::LN_2;
        t[f] = round_i32(l * 256.0) as u8;
        f += 1;
    }
    t
};

/// The 2:1 halfband low-pass (capture rate → analysis rate): a Blackman-windowed
/// sinc with its cutoff at a quarter of the input rate. Every even tap but the
/// centre is zero, so only the odd taps are stored: `HALFBAND_Q15[i]` is the tap
/// at offset ±(2i+1) from the centre; the centre tap is exactly 0.5.
/// Normalised so the DC gain is exactly 1 (sum of all taps = 32768).
pub static HALFBAND_Q15: [i32; HALFBAND_TAPS] = {
    let len = 4 * HALFBAND_TAPS + 1; // total taps incl. the zero ends
    let mid = (len / 2) as f64;
    let mut raw = [0f64; HALFBAND_TAPS];
    let mut sum = 0.0;
    let mut i = 0;
    while i < HALFBAND_TAPS {
        let n = (2 * i + 1) as f64;
        let x = PI * n / 2.0;
        let sinc = sin(x) / x;
        let pos = (mid + n) / (len as f64 - 1.0); // Blackman, 0..1 across the span
        let w = 0.42 - 0.5 * cos(2.0 * PI * pos) + 0.08 * cos(4.0 * PI * pos);
        raw[i] = 0.5 * sinc * w;
        sum += 2.0 * raw[i];
        i += 1;
    }
    // Centre 0.5 + side taps sum to 1: scale the side taps so they sum to 0.5.
    let k = 0.5 / sum;
    let mut q = [0i32; HALFBAND_TAPS];
    let mut acc = 0i32;
    i = 0;
    while i < HALFBAND_TAPS {
        q[i] = round_i32(raw[i] * k * 32768.0);
        acc += 2 * q[i];
        i += 1;
    }
    // Put the rounding residue on the tap nearest the centre: exact unity DC gain.
    q[0] += (16384 - acc) / 2;
    q
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn const_trig_matches_std() {
        for i in 0..1000 {
            let x = -6.0 + 12.0 * i as f64 / 1000.0;
            assert!((sin(x) - x.sin()).abs() < 1e-9, "{x}");
            assert!((cos(x) - x.cos()).abs() < 1e-9, "{x}");
        }
    }

    #[test]
    fn halfband_has_unity_dc_gain() {
        let s: i32 = HALFBAND_Q15.iter().map(|t| 2 * t).sum::<i32>() + 16384;
        assert_eq!(s, 32768);
    }

    #[test]
    fn log_table_endpoints() {
        assert_eq!(LOG2_MANT_Q8[0], 0);
        assert!(LOG2_MANT_Q8[255] >= 254);
    }
}
