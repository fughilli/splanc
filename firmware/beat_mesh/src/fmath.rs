//! The few float helpers `core` lacks on `no_std` (no libm): all cheap, all deterministic.

/// 1/sqrt(x) for x > 0 (0 otherwise): bit seed + two Newton steps (rel. error < 5e-6).
pub fn inv_sqrt(x: f32) -> f32 {
    if x <= 0.0 {
        return 0.0;
    }
    let mut y = f32::from_bits(0x5f37_59df - (x.to_bits() >> 1));
    y = y * (1.5 - 0.5 * x * y * y);
    y * (1.5 - 0.5 * x * y * y)
}

pub fn sqrt(x: f32) -> f32 {
    x * inv_sqrt(x)
}

pub fn abs(x: f32) -> f32 {
    if x < 0.0 {
        -x
    } else {
        x
    }
}

pub fn clamp(x: f32, lo: f32, hi: f32) -> f32 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}

pub fn clamp01(x: f32) -> f32 {
    clamp(x, 0.0, 1.0)
}

/// Largest integer <= x (|x| < 2^31).
pub fn floor(x: f32) -> f32 {
    let t = x as i32 as f32;
    if t > x {
        t - 1.0
    } else {
        t
    }
}

/// Nearest integer, halves away from zero (|x| < 2^31).
pub fn round(x: f32) -> i32 {
    if x >= 0.0 {
        (x + 0.5) as i32
    } else {
        (x - 0.5) as i32
    }
}

/// log2(x) for x > 0, absolute error < 0.01 (exponent + a quadratic on the mantissa).
pub fn log2(x: f32) -> f32 {
    if x <= 0.0 {
        return -126.0;
    }
    let b = x.to_bits();
    let e = ((b >> 23) & 0xFF) as i32 - 128;
    let m = f32::from_bits((b & 0x007F_FFFF) | 0x3F80_0000); // 1..2
    e as f32 + (-0.344_848_43 * m + 2.024_665_8) * m - 0.674_877_6
}

/// The peak offset in (-0.5, 0.5) of a parabola through three samples around a maximum.
pub fn parabolic(l: f32, c: f32, r: f32) -> f32 {
    let d = l - 2.0 * c + r;
    if d >= 0.0 {
        return 0.0;
    }
    clamp(0.5 * (l - r) / d, -0.5, 0.5)
}

/// sin(2π·x) for x in turns (any x with |x| < 2^31), absolute error < 0.001.
pub fn sin_turns(x: f32) -> f32 {
    // Reduce to [-0.5, 0.5), then Bhaskara-style parabola with a correction.
    let r = x - floor(x + 0.5);
    let y = 8.0 * r - 16.0 * r * abs(r); // ≈ sin(2πr), error ~0.056
    0.225 * (y * abs(y) - y) + y
}

pub fn cos_turns(x: f32) -> f32 {
    sin_turns(x + 0.25)
}

/// atan2(y, x) in turns, in (-0.5, 0.5]; error < 0.001 turn (0.36°).
pub fn atan2_turns(y: f32, x: f32) -> f32 {
    if x == 0.0 && y == 0.0 {
        return 0.0;
    }
    let (ax, ay) = (abs(x), abs(y));
    let (z, swap) = if ay > ax { (ax / ay, true) } else { (ay / ax, false) };
    // atan(z) for z in [0, 1], radians: z·(π/4 + 0.273·(1 − z)).
    let mut a = z * (core::f32::consts::FRAC_PI_4 + 0.273 * (1.0 - z)) / (2.0 * core::f32::consts::PI);
    if swap {
        a = 0.25 - a;
    }
    if x < 0.0 {
        a = 0.5 - a;
    }
    if y < 0.0 {
        -a
    } else {
        a
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert!((sqrt(2.0) - 1.414_213_5).abs() < 1e-5);
        assert_eq!(floor(-1.5), -2.0);
        assert_eq!(floor(1.5), 1.0);
        assert_eq!(round(-1.5), -2);
        assert_eq!(round(2.4), 2);
        for &x in &[0.3f32, 1.0, 1.7, 50.0, 100.0, 1e4] {
            let want = x.ln() / core::f32::consts::LN_2;
            assert!((log2(x) - want).abs() < 0.01, "{x}");
        }
        assert!((parabolic(1.0, 2.0, 1.0)).abs() < 1e-6);
        assert!(parabolic(1.0, 2.0, 1.5) > 0.0);
        for i in -200..200 {
            let t = i as f32 * 0.013;
            let w = 2.0 * core::f32::consts::PI * t;
            assert!((sin_turns(t) - w.sin()).abs() < 0.002, "sin {t}");
            assert!((cos_turns(t) - w.cos()).abs() < 0.002, "cos {t}");
            let a = atan2_turns(w.sin(), w.cos());
            let mut d = a - (t - (t + 0.5).floor());
            d -= d.round();
            assert!(d.abs() < 0.002, "atan2 {t}: {a}");
        }
    }
}
