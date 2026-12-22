//! Raw I2S slots → 16 kHz i16 analysis samples.
//!
//! 1. The slot: an I2S MEMS mic (T5848, ICS-43434) sends a 24-bit two's
//!    complement word MSB-first in a 32-bit slot, so the slot read as i32 is the
//!    sample · 2^8 (the low byte is zero / tri-stated); `>> 8` gives the 24-bit
//!    sample. A 20-bit part (the T5848's "20-bit precision") is the same word with
//!    four more zero LSBs: full scale is unchanged.
//! 2. 2:1 halfband decimation when the capture rate is 32 kHz (the T5848's
//!    high-quality mode needs SCK ≥ 2.0 MHz = 32 kHz × 64; see the design doc).
//! 3. A one-pole DC blocker (≈ 5 Hz): MEMS mics carry a DC offset.
//! 4. Down to i16 (the top 16 of 24 bits), saturating.
//!
//! All integer. Clipping is flagged on the 24-bit input (|x| ≥ 2^23 − 2^12).

use crate::tables::HALFBAND_Q15;
use crate::HALFBAND_TAPS;

/// Input history the halfband needs, rounded up to a power of two.
const HB_LEN: usize = 64;
const HB_SPAN: usize = 4 * HALFBAND_TAPS - 1; // the filter's support in input samples
const _: () = assert!(HB_SPAN <= HB_LEN);

/// |24-bit sample| at or above this counts as clipped.
pub const CLIP_24: i32 = (1 << 23) - (1 << 12);

/// The front end's state.
pub struct Frontend {
    decimate: bool,
    hist: [i32; HB_LEN],
    pos: usize,
    phase: bool,
    // DC blocker (24-bit scale, Q8 state for precision).
    dc_x1: i32,
    dc_y1_q8: i64,
    pub clipped: u32,
}

impl Frontend {
    pub const fn new(decimate: bool) -> Self {
        Frontend { decimate, hist: [0; HB_LEN], pos: 0, phase: false, dc_x1: 0, dc_y1_q8: 0, clipped: 0 }
    }

    /// Capture samples of group delay the decimator adds (0 without it).
    pub const fn delay_capture_samples(&self) -> u32 {
        if self.decimate {
            (HB_SPAN / 2) as u32
        } else {
            0
        }
    }

    /// One raw slot in; `Some(sample)` when an analysis sample comes out.
    #[inline]
    pub fn push_slot(&mut self, slot: i32) -> Option<i16> {
        let x = slot >> 8;
        if x >= CLIP_24 || x <= -CLIP_24 {
            self.clipped = self.clipped.wrapping_add(1);
        }
        let y = if self.decimate {
            self.hist[self.pos] = x;
            let newest = self.pos;
            self.pos = (self.pos + 1) % HB_LEN;
            self.phase = !self.phase;
            if self.phase {
                return None; // keep every second output
            }
            // Centre tap at newest − (HB_SPAN/2); side taps at ±(2i+1).
            let at = |back: usize| self.hist[(newest + HB_LEN - back) % HB_LEN] as i64;
            let c = HB_SPAN / 2;
            let mut acc = at(c) << 14; // 0.5 in Q15
            for (i, &h) in HALFBAND_Q15.iter().enumerate() {
                let o = 2 * i + 1;
                acc += h as i64 * (at(c - o) + at(c + o));
            }
            ((acc + (1 << 14)) >> 15) as i32
        } else {
            x
        };
        // DC blocker: y[n] = x[n] − x[n−1] + a·y[n−1], a = 1 − 2^-10 (≈ 2.5 Hz at 16 kHz).
        let y1 = self.dc_y1_q8;
        let out_q8 = ((y - self.dc_x1) as i64) * 256 + y1 - (y1 >> 10);
        self.dc_x1 = y;
        self.dc_y1_q8 = out_q8;
        let s = (out_q8 >> 16) as i32; // Q8 → 24-bit → top 16 bits
        Some(s.clamp(i16::MIN as i32, i16::MAX as i32) as i16)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone_gain(f: f64, fs: f64, decimate: bool) -> f64 {
        let mut fe = Frontend::new(decimate);
        let amp = 0.25 * (1 << 23) as f64;
        let mut out = std::vec::Vec::new();
        for n in 0..(fs as usize / 2) {
            let x = amp * (2.0 * std::f64::consts::PI * f * n as f64 / fs).sin();
            if let Some(s) = fe.push_slot((x as i32) << 8) {
                out.push(s as f64);
            }
        }
        let tail = &out[out.len() / 2..];
        let rms = (tail.iter().map(|v| v * v).sum::<f64>() / tail.len() as f64).sqrt();
        rms / (amp / 256.0 / std::f64::consts::SQRT_2)
    }

    #[test]
    fn halfband_passes_the_band_and_stops_the_image() {
        for f in [100.0, 1000.0, 5000.0] {
            let g = tone_gain(f, 32_000.0, true);
            assert!((g - 1.0).abs() < 0.05, "{f} Hz: {g}");
        }
        for f in [10_000.0, 12_000.0, 15_000.0] {
            let g = tone_gain(f, 32_000.0, true);
            assert!(g < 0.01, "{f} Hz leaks {g}");
        }
    }

    #[test]
    fn dc_is_removed() {
        let mut fe = Frontend::new(false);
        let mut last = 0;
        for _ in 0..32_000 {
            last = fe.push_slot(1_000_000 << 8).unwrap();
        }
        assert!(last.abs() <= 2, "{last}");
    }

    #[test]
    fn clipping_is_counted() {
        let mut fe = Frontend::new(true);
        fe.push_slot(i32::MAX);
        fe.push_slot(i32::MIN);
        fe.push_slot(0);
        assert_eq!(fe.clipped, 2);
    }
}
