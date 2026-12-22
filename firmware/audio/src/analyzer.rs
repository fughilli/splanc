//! Per-hop features from the 16 kHz analysis stream (docs/design/audio.md §3).
//!
//! Every [`HOP`] samples (10 ms) the last [`WIN`] samples (32 ms) are Hann
//! windowed and transformed (fft.rs); one pass over the 257 bins accumulates
//! the band powers and the spectral flux, so no spectrum is stored. Integer on
//! the per-sample and per-bin paths; ~40 f32 operations per hop.

use crate::fft::{self, M};
use crate::fmath::{clamp01, db_pow, exp2f, log2_q8};
use crate::tables::HANN_Q15;
use crate::{BANDS, BAND_EDGES_HZ, FS, HOP, LOW_FLUX_HZ, WIN};

/// Hz per FFT bin.
pub const BIN_HZ: f32 = FS as f32 / WIN as f32;

/// One hop's features. `level`, `peak`, `bands` and `onset` are 0..1 for
/// effects (adaptively normalised); the rest are the raw measurements.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Hop {
    /// Hops since start (wraps).
    pub seq: u32,
    /// Local µs (esp_timer) this hop describes: the capture time of its newest
    /// sample less one hop (where the onset its flux peaks on sits, on average),
    /// with the mic's and the decimator's delays removed; valid when `t_valid`.
    pub t_local_us: i64,
    pub t_valid: bool,
    /// RMS level above the noise floor, AGC'd: 0 = floor, 1 = the recent loud level.
    pub level: f32,
    /// The hop's sample peak, AGC'd the same way.
    pub peak: f32,
    /// 8 log-spaced band energies, each AGC'd on its own (a whitened spectrum).
    pub bands: [f32; BANDS],
    /// Onset strength: `flux` over its recent peak, 0..1.
    pub onset: f32,
    /// Spectral flux: mean positive log-power rise per bin since the last hop, dB
    /// (half-wave rectified, all bins 62 Hz..8 kHz). Gain-invariant.
    pub flux: f32,
    /// The same over the bins below [`LOW_FLUX_HZ`] (kick drum / bass).
    pub low_flux: f32,
    pub level_dbfs: f32,
    pub peak_dbfs: f32,
    /// Each band's absolute energy, dBFS (a band holding all of a full-scale white
    /// noise reads 0; the bands' powers sum to the level's).
    pub band_dbfs: [f32; BANDS],
    /// The level AGC's floor and ceiling, dBFS.
    pub floor_dbfs: f32,
    pub ceil_dbfs: f32,
    /// Any sample clipped (24-bit full scale) since the last hop.
    pub clipped: bool,
}

/// dB floor for silence (digital zero).
const MIN_DB: f32 = -120.0;

/// A level normaliser: a noise floor that follows quiet fast and rises slowly,
/// and a ceiling that follows loud fast and decays slowly, at least
/// [`Agc::MIN_RANGE_DB`] apart. out = (db − floor) / (ceil − floor).
#[derive(Clone, Copy, Debug)]
pub struct Agc {
    pub floor: f32,
    pub ceil: f32,
    init: bool,
}

impl Agc {
    pub const MIN_RANGE_DB: f32 = 24.0;
    /// Per hop (100 Hz): floor falls with τ ≈ 0.2 s, rises 1 dB/s.
    const FLOOR_DOWN: f32 = 0.05;
    const FLOOR_UP_DB: f32 = 0.01;
    /// Ceiling: attack τ ≈ 20 ms, release 2 dB/s.
    const CEIL_UP: f32 = 0.5;
    const CEIL_DOWN_DB: f32 = 0.02;
    /// The quietest floor (below any mic's self-noise).
    const ABS_FLOOR_DB: f32 = -100.0;

    pub const fn new() -> Self {
        Agc { floor: -100.0, ceil: -76.0, init: false }
    }

    pub fn update(&mut self, db: f32) -> f32 {
        if !self.init {
            self.init = true;
            self.floor = db.max(Self::ABS_FLOOR_DB);
            self.ceil = self.floor + Self::MIN_RANGE_DB;
        }
        if db < self.floor {
            self.floor += (db - self.floor) * Self::FLOOR_DOWN;
        } else {
            self.floor += (db - self.floor).min(Self::FLOOR_UP_DB);
        }
        self.floor = self.floor.max(Self::ABS_FLOOR_DB);
        if db > self.ceil {
            self.ceil += (db - self.ceil) * Self::CEIL_UP;
        } else {
            self.ceil -= Self::CEIL_DOWN_DB;
        }
        self.ceil = self.ceil.max(self.floor + Self::MIN_RANGE_DB);
        self.map(db)
    }

    /// Map without adapting.
    pub fn map(&self, db: f32) -> f32 {
        clamp01((db - self.floor) / (self.ceil - self.floor))
    }
}

impl Default for Agc {
    fn default() -> Self {
        Self::new()
    }
}

/// Bin range [lo, hi) of each band.
pub const fn band_bins() -> [(u16, u16); BANDS] {
    let mut out = [(0u16, 0u16); BANDS];
    let mut b = 0;
    while b < BANDS {
        let lo = ceil_bin(BAND_EDGES_HZ[b]);
        let hi = ceil_bin(BAND_EDGES_HZ[b + 1]);
        let hi = if hi > M as u16 { M as u16 } else { hi };
        out[b] = (lo, hi);
        b += 1;
    }
    out
}

const fn ceil_bin(hz: f32) -> u16 {
    let x = hz as f64 * WIN as f64 / FS as f64;
    let i = x as u16;
    if (i as f64) < x {
        i + 1
    } else {
        i
    }
}

pub static BAND_BINS: [(u16, u16); BANDS] = band_bins();
/// Bins counted in the flux: 62.5 Hz (bin 2; below is DC-blocker and window
/// leakage) to just under Nyquist.
const FLUX_LO: usize = 2;
const FLUX_HI: usize = M; // exclusive
const LOW_HI: usize = (LOW_FLUX_HZ as usize * WIN) / FS as usize + 1; // bins < 200 Hz → 2..=6

/// Sum of the squared normalised Hann window: E|X[k]|² = σ² · this for white noise.
const WIN_POW: f32 = WIN as f32 * 3.0 / 8.0;
/// Band power → dBFS (a band holding all of a full-scale white noise reads 0).
const BAND_REF: f32 = WIN as f32 * WIN_POW * 1_073_741_824.0 / 2.0; // 2^30 = 32768²

pub struct Analyzer {
    hist: [i16; WIN],
    pos: usize,
    fill: usize,
    primed: usize,
    sum_sq: u64,
    peak: u16,
    re: [i32; M],
    im: [i32; M],
    prev_log: [u16; M],
    have_prev: bool,
    level_agc: Agc,
    peak_agc: Agc,
    band_agc: [Agc; BANDS],
    /// A noise-floor estimate (dBFS) for the flux's per-bin floor: falls with
    /// τ ≈ 0.2 s, rises 0.5 dB/s.
    noise_db: f32,
    flux_env: f32,
    seq: u32,
}

impl Analyzer {
    pub const fn new() -> Self {
        Analyzer {
            hist: [0; WIN],
            pos: 0,
            fill: 0,
            primed: 0,
            sum_sq: 0,
            peak: 0,
            re: [0; M],
            im: [0; M],
            prev_log: [0; M],
            have_prev: false,
            level_agc: Agc::new(),
            peak_agc: Agc::new(),
            band_agc: [Agc::new(); BANDS],
            noise_db: -90.0,
            flux_env: 0.0,
            seq: 0,
        }
    }

    /// One 16 kHz sample; a hop's features every [`HOP`] samples once a full
    /// window has been seen. `clipped`: the front end clipped since the last hop.
    #[inline]
    pub fn push(&mut self, s: i16, clipped: bool) -> Option<Hop> {
        self.hist[self.pos] = s;
        self.pos = (self.pos + 1) % WIN;
        let a = s.unsigned_abs();
        self.sum_sq += a as u64 * a as u64;
        if a > self.peak {
            self.peak = a;
        }
        self.fill += 1;
        if self.fill < HOP {
            return None;
        }
        self.fill = 0;
        if self.primed < WIN {
            self.primed += HOP;
            if self.primed < WIN {
                self.sum_sq = 0;
                self.peak = 0;
                return None;
            }
        }
        Some(self.hop(clipped))
    }

    fn hop(&mut self, clipped: bool) -> Hop {
        let mut h = Hop { seq: self.seq, clipped, ..Hop::default() };
        self.seq = self.seq.wrapping_add(1);

        // Level and peak over the hop.
        let ms = self.sum_sq as f32 / (HOP as f32 * 1_073_741_824.0);
        h.level_dbfs = db_pow(ms).max(MIN_DB);
        let pk = self.peak as f32 / 32768.0;
        h.peak_dbfs = db_pow(pk * pk).max(MIN_DB);
        self.sum_sq = 0;
        self.peak = 0;
        h.level = self.level_agc.update(h.level_dbfs);
        h.peak = self.peak_agc.update(h.peak_dbfs);
        h.floor_dbfs = self.level_agc.floor;
        h.ceil_dbfs = self.level_agc.ceil;
        if self.seq == 1 {
            self.noise_db = h.level_dbfs.max(-100.0);
        } else if h.level_dbfs < self.noise_db {
            self.noise_db += (h.level_dbfs - self.noise_db) * 0.05;
        } else {
            self.noise_db += (h.level_dbfs - self.noise_db).min(0.005);
        }

        // Window the last WIN samples (oldest first) into the packed complex frame.
        for n in 0..M {
            let i0 = (self.pos + 2 * n) % WIN;
            let i1 = (self.pos + 2 * n + 1) % WIN;
            self.re[n] = (self.hist[i0] as i32 * HANN_Q15[2 * n] as i32 + (1 << 14)) >> 15;
            self.im[n] = (self.hist[i1] as i32 * HANN_Q15[2 * n + 1] as i32 + (1 << 14)) >> 15;
        }

        // Per-bin floor for the log spectrum: 6 dB over the white-noise bin power
        // at the noise estimate, so bins of pure noise add (almost) no flux.
        let sigma2 = 1_073_741_824.0 * exp2f(self.noise_db / 3.010_299_9);
        let p0 = (4.0 * WIN_POW * sigma2).max(1.0) as u64;

        let mut band_pow = [0u64; BANDS];
        let (mut flux_q8, mut low_q8) = (0u64, 0u64);
        let prev = &mut self.prev_log;
        let have_prev = self.have_prev;
        let mut band = 0usize;
        fft::real_fft_bins(&mut self.re, &mut self.im, |k, p| {
            while band < BANDS && k >= BAND_BINS[band].1 as usize {
                band += 1;
            }
            if band < BANDS && k >= BAND_BINS[band].0 as usize {
                band_pow[band] = band_pow[band].saturating_add(p);
            }
            if (FLUX_LO..FLUX_HI).contains(&k) {
                let l = log2_q8(p.saturating_add(p0)).min(u16::MAX as u32) as u16;
                if have_prev && l > prev[k] {
                    let d = (l - prev[k]) as u64;
                    flux_q8 += d;
                    if k < LOW_HI {
                        low_q8 += d;
                    }
                }
                prev[k] = l;
            }
        });
        self.have_prev = true;

        const Q8_DB: f32 = 3.010_299_9 / 256.0;
        h.flux = flux_q8 as f32 * Q8_DB / (FLUX_HI - FLUX_LO) as f32;
        h.low_flux = low_q8 as f32 * Q8_DB / (LOW_HI - FLUX_LO) as f32;
        for b in 0..BANDS {
            let db = db_pow(band_pow[b] as f32 / BAND_REF).max(MIN_DB);
            h.band_dbfs[b] = db;
            h.bands[b] = self.band_agc[b].update(db);
        }
        // Onset: flux over its decaying recent peak (τ ≈ 2 s), never amplifying
        // less than 0.5 dB/bin (quiet-room noise) to full scale.
        self.flux_env = (self.flux_env * 0.995).max(h.flux);
        h.onset = clamp01(h.flux / self.flux_env.max(0.5));
        h
    }
}

impl Default for Analyzer {
    fn default() -> Self {
        Self::new()
    }
}
