//! A fixed-point 512-point real FFT: the windowed frame packed as 256 complex
//! samples (even → re, odd → im), a 256-point radix-2 DIT, then the split into
//! the 257 one-sided bins. Integer only (i32 data, Q15 twiddles, i64 products):
//! the C6 has no FPU.
//!
//! Scaling: none. Input samples are ≤ 2^15; the transform grows by at most the
//! length (2^9), so every value stays below 2^25 and every product below 2^41.
//! The output is the exact (unnormalised) DFT `X[k] = Σ x[n] e^{-2πikn/512}`
//! to within the twiddles' Q15 rounding.

use crate::tables::{COS512_Q15, SIN512_Q15};
use crate::WIN;

/// Complex points of the inner FFT.
pub const M: usize = WIN / 2;
const LOG2_M: u32 = 8;

/// (a · w) >> 15 with rounding, w in Q15.
#[inline(always)]
fn qmul(a: i32, w: i32) -> i32 {
    ((a as i64 * w as i64 + (1 << 14)) >> 15) as i32
}

/// In-place 256-point complex FFT (forward, e^{-iθ}).
pub fn fft256(re: &mut [i32; M], im: &mut [i32; M]) {
    // Bit-reversal permutation.
    for i in 0..M {
        let j = (i as u32).reverse_bits() >> (32 - LOG2_M);
        let j = j as usize;
        if j > i {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= M {
        let half = len / 2;
        // W_len^j = W_512^(j · 512/len)
        let stride = WIN / len;
        let mut start = 0;
        while start < M {
            for j in 0..half {
                let c = COS512_Q15[j * stride] as i32;
                let s = SIN512_Q15[j * stride] as i32;
                let (br, bi) = (re[start + j + half], im[start + j + half]);
                // (br + i·bi)(c − i·s)
                let tr = qmul(br, c) + qmul(bi, s);
                let ti = qmul(bi, c) - qmul(br, s);
                let (ar, ai) = (re[start + j], im[start + j]);
                re[start + j] = ar + tr;
                im[start + j] = ai + ti;
                re[start + j + half] = ar - tr;
                im[start + j + half] = ai - ti;
            }
            start += len;
        }
        len *= 2;
    }
}

/// The real 512-point FFT of the frame packed in `re`/`im` (even samples in
/// `re`, odd in `im`, |x| ≤ 2^15): runs the complex FFT in place, then calls
/// `bin(k, |X[k]|²)` for k = 0..=256 in order. No per-bin storage.
pub fn real_fft_bins(re: &mut [i32; M], im: &mut [i32; M], mut bin: impl FnMut(usize, u64)) {
    fft256(re, im);
    for k in 0..=M {
        let a = k % M;
        let b = (M - k) % M;
        // Z[k] and conj(Z[M-k])
        let (zr, zi) = (re[a], im[a]);
        let (cr, ci) = (re[b], -im[b]);
        // 2E = Z + conj ; 2O = −i (Z − conj)
        let er = zr + cr;
        let ei = zi + ci;
        let dr = zr - cr;
        let di = zi - ci;
        let or_ = di; // −i·(dr + i·di) = di − i·dr
        let oi = -dr;
        // 2X = 2E + W^k · 2O, W^k = c − i·s
        let c = COS512_Q15[k] as i32;
        let s = SIN512_Q15[k] as i32;
        let wr = qmul(or_, c) + qmul(oi, s);
        let wi = qmul(oi, c) - qmul(or_, s);
        let xr = ((er + wr) as i64) >> 1;
        let xi = ((ei + wi) as i64) >> 1;
        bin(k, (xr * xr + xi * xi) as u64);
    }
}

/// [`real_fft_bins`] of a plain frame into a power array (tests, tools).
pub fn real_fft_power(x: &[i32; WIN], re: &mut [i32; M], im: &mut [i32; M], pow: &mut [u64; M + 1]) {
    for n in 0..M {
        re[n] = x[2 * n];
        im[n] = x[2 * n + 1];
    }
    real_fft_bins(re, im, |k, p| pow[k] = p);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn naive_power(x: &[i32; WIN]) -> [f64; M + 1] {
        let mut p = [0.0; M + 1];
        for (k, pk) in p.iter_mut().enumerate() {
            let (mut r, mut i) = (0.0f64, 0.0f64);
            for (n, &v) in x.iter().enumerate() {
                let th = -2.0 * std::f64::consts::PI * (k * n) as f64 / WIN as f64;
                r += v as f64 * th.cos();
                i += v as f64 * th.sin();
            }
            *pk = r * r + i * i;
        }
        p
    }

    #[test]
    fn matches_a_naive_dft() {
        let mut x = [0i32; WIN];
        let mut seed = 12345u32;
        for (n, v) in x.iter_mut().enumerate() {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12345);
            let noise = ((seed >> 16) as i32 & 0x3FF) - 512;
            let tone = (8000.0 * (2.0 * std::f64::consts::PI * 37.3 * n as f64 / WIN as f64).sin()) as i32;
            *v = tone + noise;
        }
        let (mut re, mut im, mut pow) = ([0; M], [0; M], [0u64; M + 1]);
        real_fft_power(&x, &mut re, &mut im, &mut pow);
        let want = naive_power(&x);
        let total: f64 = want.iter().sum();
        for k in 0..=M {
            let err = (pow[k] as f64 - want[k]).abs();
            // Twiddle rounding: relative to the frame's energy, not the bin's.
            assert!(err < 1e-3 * total + 1e3, "bin {k}: {} vs {}", pow[k], want[k]);
        }
    }

    #[test]
    fn full_scale_does_not_overflow() {
        let mut x = [0i32; WIN];
        for (n, v) in x.iter_mut().enumerate() {
            *v = if n % 2 == 0 { 32767 } else { -32768 };
        }
        let (mut re, mut im, mut pow) = ([0; M], [0; M], [0u64; M + 1]);
        real_fft_power(&x, &mut re, &mut im, &mut pow);
        let nyq = (WIN as f64 * 32767.5).powi(2);
        assert!((pow[M] as f64 / nyq - 1.0).abs() < 1e-3, "{}", pow[M]);
    }
}
