//! The onset-strength signal (OSS): the audio front end's per-hop flux, made comparable
//! between microphones and quantized to one byte per hop.
//!
//! Every node computes this from its own `feed_onset` stream; its own pool reads it, and
//! the same bytes go on the air to its neighbours' pools (wire::Onsets). Normalising here, on
//! the node, is what lets a pool average mics of different gain, distance and noise floor:
//!
//! 1. `c = onset + LOW_WEIGHT * low_flux`: the all-band flux with the kick band counted
//!    twice (kick drums carry the beat in most dance and pop music; the low band is also
//!    the least occluded by bodies and the least present in speech).
//! 2. `y = sqrt(c)`: compress loud transients so one clap cannot dominate.
//! 3. `(y - mean) / dev`, half-wave rectified: a running mean (~1.5 s) and a running mean
//!    absolute deviation (~3 s). The output is in "deviations above the local mean".
//! 4. Quantized at [`Q_SCALE`] counts per deviation, 0..=[`Q_MAX`] (255 is the wire's
//!    "missing" marker, never produced here).

use crate::fmath::sqrt;

/// The kick band's extra weight in the combined flux.
pub const LOW_WEIGHT: f32 = 1.0;
/// Quantizer counts per mean absolute deviation.
pub const Q_SCALE: f32 = 32.0;
/// The largest OSS value (255 marks a missing hop on the wire and in the pool).
pub const Q_MAX: u8 = 254;
/// Running mean and deviation rates per 10 ms hop (time constants 1.5 s and 3 s).
const MEAN_RATE: f32 = 1.0 / 150.0;
const DEV_RATE: f32 = 1.0 / 300.0;
/// Deviation floor (relative to the mean), so digital silence does not amplify dither.
const DEV_FLOOR_REL: f32 = 0.05;
const DEV_FLOOR_ABS: f32 = 1e-6;

/// Zero is a valid, empty state.
#[derive(Clone, Copy, Debug, Default)]
pub struct OssNorm {
    mean: f32,
    dev: f32,
    n: u32,
}

impl OssNorm {
    pub const fn new() -> OssNorm {
        OssNorm { mean: 0.0, dev: 0.0, n: 0 }
    }

    /// One hop in, one quantized OSS byte out.
    pub fn push(&mut self, onset: f32, low_flux: f32) -> u8 {
        let c = pos(onset) + LOW_WEIGHT * pos(low_flux);
        let y = sqrt(c);
        // Warm up with a plain running average so the first second is usable.
        self.n = self.n.saturating_add(1);
        let warm = 1.0 / self.n as f32;
        let mr = if warm > MEAN_RATE { warm } else { MEAN_RATE };
        let dr = if warm > DEV_RATE { warm } else { DEV_RATE };
        let d = y - self.mean;
        self.mean += mr * d;
        self.dev += dr * ((if d < 0.0 { -d } else { d }) - self.dev);
        let floor = DEV_FLOOR_ABS + DEV_FLOOR_REL * self.mean;
        let dev = if self.dev > floor { self.dev } else { floor };
        let z = (y - self.mean) / dev;
        quantize(z)
    }
}

fn pos(x: f32) -> f32 {
    if x > 0.0 {
        x
    } else {
        0.0
    }
}

/// Deviations above the mean -> one byte.
pub fn quantize(z: f32) -> u8 {
    if !(z > 0.0) {
        return 0;
    }
    let q = z * Q_SCALE + 0.5;
    if q >= Q_MAX as f32 {
        Q_MAX
    } else {
        q as u8
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scale_invariant_and_peaky() {
        // The same pattern at two gains quantizes (nearly) the same once warmed up.
        let (mut a, mut b) = (OssNorm::new(), OssNorm::new());
        let mut last = (0, 0);
        for i in 0..2000 {
            let x = if i % 50 == 0 { 10.0 } else { 1.0 + 0.1 * ((i * 7 % 13) as f32) };
            last = (a.push(x, 0.0), b.push(100.0 * x, 0.0));
            if i > 1000 && i % 50 == 0 {
                assert!(last.0 > 100, "peak {i}: {}", last.0);
            }
        }
        assert!((last.0 as i32 - last.1 as i32).abs() <= 1);
        // Silence stays at zero and never produces the missing marker.
        let mut s = OssNorm::new();
        for _ in 0..500 {
            assert!(s.push(0.0, 0.0) <= Q_MAX);
        }
    }
}
