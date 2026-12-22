//! The little math the features need, without libm: an integer log2 for the
//! per-bin spectrum (no float on the per-bin path — the C6 has no FPU) and a
//! float log2 for the dozen per-hop dB conversions.

use crate::tables::LOG2_MANT_Q8;

/// log2(x) in Q8 (256 = one octave = 3.0103 dB of power) for x ≥ 1; 0 for x ≤ 1.
/// Error < 1/256 octave (0.012 dB).
#[inline]
pub fn log2_q8(x: u64) -> u32 {
    if x <= 1 {
        return 0;
    }
    let msb = 63 - x.leading_zeros();
    let f = if msb >= 8 { (x >> (msb - 8)) as u32 & 0xFF } else { (x << (8 - msb)) as u32 & 0xFF };
    msb * 256 + LOG2_MANT_Q8[f as usize] as u32
}

/// log2(x) for x > 0 (≤ 1e-5 error); very negative for x ≤ 0.
pub fn log2f(x: f32) -> f32 {
    if !(x > 0.0) {
        return -200.0;
    }
    let bits = x.to_bits();
    let e = ((bits >> 23) & 0xFF) as i32 - 127;
    let m = f32::from_bits((bits & 0x007F_FFFF) | 0x3F80_0000); // [1, 2)
    let s = (m - 1.0) / (m + 1.0);
    let s2 = s * s;
    // 2·atanh(s) / ln 2
    let ln = 2.0 * s * (1.0 + s2 * (1.0 / 3.0 + s2 * (1.0 / 5.0 + s2 * (1.0 / 7.0 + s2 * (1.0 / 9.0)))));
    e as f32 + ln * core::f32::consts::LOG2_E
}

/// 10·log10(p): power ratio → dB.
#[inline]
pub fn db_pow(p: f32) -> f32 {
    3.010_299_9 * log2f(p)
}

#[inline]
pub fn clamp01(x: f32) -> f32 {
    if x > 1.0 {
        1.0
    } else if x > 0.0 {
        x
    } else {
        0.0
    }
}

/// 2^x for the dB → power conversions (x in about [-60, 60]); ~1e-4 relative.
pub fn exp2f(x: f32) -> f32 {
    let x = x.clamp(-120.0, 120.0);
    let i = if x >= 0.0 { x as i32 } else { x as i32 - 1 };
    let f = x - i as f32; // [0, 1)
    // 2^f on [0,1): degree-5 minimax-ish Taylor of e^(f ln2)
    let t = f * core::f32::consts::LN_2;
    let p = 1.0 + t * (1.0 + t * (0.5 + t * (1.0 / 6.0 + t * (1.0 / 24.0 + t * (1.0 / 120.0)))));
    f32::from_bits(((i + 127).clamp(1, 254) as u32) << 23) * p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn log2_q8_is_close() {
        for &x in &[2u64, 3, 7, 100, 1000, 65_535, 1 << 40, (1 << 50) + 12345] {
            let want = (x as f64).log2() * 256.0;
            let got = log2_q8(x) as f64;
            assert!((got - want).abs() <= 1.5, "{x}: {got} vs {want}");
        }
    }

    #[test]
    fn log2f_and_exp2f_are_close() {
        for &x in &[1e-9f32, 1e-3, 0.5, 1.0, 3.0, 1234.5, 1e12] {
            assert!((log2f(x) - x.log2()).abs() < 1e-4, "{x}");
        }
        for &x in &[-30.0f32, -1.5, 0.0, 0.25, 7.7, 30.0] {
            let r = exp2f(x) / x.exp2();
            assert!((r - 1.0).abs() < 2e-4, "{x}: {r}");
        }
    }
}
