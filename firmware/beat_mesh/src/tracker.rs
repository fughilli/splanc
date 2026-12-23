//! The beat tracker: an OSS stream (one byte per 10 ms hop) in, a tempo and a beat phase out.
//!
//! The same code tracks one microphone and the pooled envelope of many (crate::pool). Every [`ANALYZE_EVERY`] hops (250 ms):
//!
//! 1. **Autocorrelation** of the last [`RING`] hops (7.68 s), mean removed, lags
//!    [`LAG_MIN`]..=[`LAG_MAX`], in integers (the C6 and C3 have no FPU; ~170 k MACs).
//! 2. **Tempo**: a comb over the ACF's harmonics, `S(τ) = A(τ) + A(2τ)/2 + A(3τ)/3` for
//!    beat periods τ of 60..180 BPM, times a broad tempo prior centred on 120 BPM. The
//!    argmax (parabolically refined) is the candidate period.
//! 3. **Octave handling**: the current period is kept unless a candidate beats it in score
//!    for several analyses in a row; a candidate related by 2, 3, 1/2, 1/3, 3/2 or 2/3
//!    must win by more and for longer (1.5 s) than an unrelated one (0.75 s). This is the
//!    "tempo state with hysteresis" of the literature: octave flips are the commonest
//!    tracker error and the most visible on lights (flashes at double or half speed).
//! 4. **Phase**: a comb template over the last six beats (newer beats weigh more, each
//!    tap smoothed over ±1 hop) picks where in the beat period the onsets line up.
//! 5. **PLL**: that measured beat corrects the predicted beat by 30 %; four misses in a
//!    row (> 0.3 period off) re-acquire.
//! 6. **Confidence**: tempo clarity (how far the comb peak stands above its mean) × phase
//!    clarity × phase consistency, smoothed.

use crate::fmath::{abs, clamp01, floor, log2, parabolic, round};
use crate::HOP_US;

pub const RING: usize = 768;
pub const LAG_MIN: usize = 16;
pub const LAG_MAX: usize = 300;
pub const NLAG: usize = LAG_MAX - LAG_MIN + 1;
/// Beat periods in hops: 33 (181.8 BPM) ..= 100 (60 BPM).
pub const TAU_MIN: usize = 33;
pub const TAU_MAX: usize = 100;
pub const NTAU: usize = TAU_MAX - TAU_MIN + 1;
/// Hops between analyses (250 ms).
pub const ANALYZE_EVERY: u16 = 25;
/// Hops of history before the first estimate (4 s).
pub const MIN_FILL: usize = 400;
/// The tempo prior: centre (hops; 120 BPM) and width (octaves).
const PRIOR_TAU: f32 = 50.0;
const PRIOR_OCT: f32 = 1.0;
/// Phase comb: beats back, and their weights (Q8).
const COMB_W: [i32; 6] = [256, 218, 186, 158, 134, 114];

/// Work buffers shared by every tracker on a node (only one analyses at a time) and the
/// pool's lag estimator. ~3.4 KB; kept out of the trackers so a node holds one copy.
pub struct Scratch {
    pub lin: [i16; RING],
    pub acf: [i32; NLAG],
    pub score: [f32; NTAU],
    pub comb: [i32; TAU_MAX + 2],
}

impl Scratch {
    pub const fn new() -> Scratch {
        Scratch { lin: [0; RING], acf: [0; NLAG], score: [0.0; NTAU], comb: [0; TAU_MAX + 2] }
    }
}

impl Default for Scratch {
    fn default() -> Self {
        Self::new()
    }
}

/// A tracker's current belief.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Estimate {
    /// Beat period, µs.
    pub period_us: f32,
    /// The time of a beat (the latest measured or predicted one), on the stream's clock.
    pub beat_us: i64,
    /// 0..1.
    pub conf: f32,
}

impl Estimate {
    pub fn bpm(&self) -> f32 {
        60e6 / self.period_us
    }
}

/// Zeroed is a valid, empty tracker.
#[derive(Clone)]
pub struct Tracker {
    ring: [u8; RING],
    head: u16,
    fill: u16,
    since: u16,
    have: bool,
    has_beat: bool,
    cand_n: u8,
    miss: u8,
    t_last: i64,
    beat_us: i64,
    /// Beat period in hops; 0 = none yet.
    period: f32,
    cand: f32,
    /// EMA of |phase error| / period.
    err: f32,
    conf: f32,
    /// Last tempo clarity and phase clarity (diagnostics).
    pub tc: f32,
    pub pc: f32,
}

impl Default for Tracker {
    fn default() -> Self {
        Self::new()
    }
}

impl Tracker {
    pub const fn new() -> Tracker {
        Tracker {
            ring: [0; RING],
            head: 0,
            fill: 0,
            since: 0,
            have: false,
            has_beat: false,
            cand_n: 0,
            miss: 0,
            t_last: 0,
            beat_us: 0,
            period: 0.0,
            cand: 0.0,
            err: 0.0,
            conf: 0.0,
            tc: 0.0,
            pc: 0.0,
        }
    }

    pub fn reset(&mut self) {
        *self = Tracker::new();
    }

    /// This node's mesh clock stepped by `delta_us`: the samples held are re-expressed in
    /// the new mesh time (the ring is hop-relative; only its anchors move).
    pub fn clock_step(&mut self, delta_us: i64) {
        self.t_last += delta_us;
        self.beat_us += delta_us;
    }

    /// The time of the newest sample.
    pub fn t_last(&self) -> Option<i64> {
        self.have.then_some(self.t_last)
    }

    fn write(&mut self, v: u8) {
        self.ring[self.head as usize] = v;
        self.head = ((self.head as usize + 1) % RING) as u16;
        if (self.fill as usize) < RING {
            self.fill += 1;
        }
    }

    /// One hop at time `t_us`. Missing hops (a gap in `t_us`) count as silence; a hop at
    /// or before the last one is ignored. Runs the analysis when due (every 250 ms).
    pub fn push(&mut self, t_us: i64, v: u8, s: &mut Scratch) {
        if self.have {
            let gap = (t_us - self.t_last + HOP_US / 2).div_euclid(HOP_US);
            if gap <= 0 {
                return;
            }
            if gap as usize > RING {
                let keep = (self.period, self.beat_us, self.has_beat);
                self.reset();
                (self.period, self.beat_us, self.has_beat) = keep;
            } else {
                for _ in 1..gap {
                    self.write(0);
                    self.since += 1;
                }
            }
        }
        self.write(v);
        self.t_last = t_us;
        self.have = true;
        self.since += 1;
        if self.since >= ANALYZE_EVERY {
            self.since = 0;
            self.analyze(s);
        }
    }

    pub fn estimate(&self) -> Option<Estimate> {
        (self.period > 0.0 && self.has_beat).then(|| Estimate {
            period_us: self.period * HOP_US as f32,
            beat_us: self.beat_us,
            conf: self.conf,
        })
    }

    pub fn conf(&self) -> f32 {
        self.conf
    }

    fn analyze(&mut self, s: &mut Scratch) {
        let n = self.fill as usize;
        if n < MIN_FILL {
            return;
        }
        // Linearize, oldest first, mean removed.
        let start = (self.head as usize + RING - n) % RING;
        let mut sum: u32 = 0;
        for i in 0..n {
            sum += self.ring[(start + i) % RING] as u32;
        }
        let mean = ((sum + n as u32 / 2) / n as u32) as i16;
        for i in 0..n {
            s.lin[i] = self.ring[(start + i) % RING] as i16 - mean;
        }
        let x = &s.lin[..n];
        // 1. ACF (unbiased).
        for lag in LAG_MIN..=LAG_MAX {
            if lag + 8 >= n {
                s.acf[lag - LAG_MIN] = 0;
                continue;
            }
            let mut acc: i32 = 0;
            for (a, b) in x[lag..].iter().zip(x.iter()) {
                acc += *a as i32 * *b as i32;
            }
            s.acf[lag - LAG_MIN] = acc / (n - lag) as i32;
        }
        // 2. Tempo comb with the prior.
        let a = |lag: usize, tol: usize| -> i32 {
            let mut best = i32::MIN;
            for l in lag.saturating_sub(tol)..=lag + tol {
                if (LAG_MIN..=LAG_MAX).contains(&l) {
                    best = best.max(s.acf[l - LAG_MIN]);
                }
            }
            if best == i32::MIN {
                0
            } else {
                best
            }
        };
        let (mut smax, mut imax, mut ssum) = (0.0f32, 0usize, 0.0f32);
        let mut score = [0.0f32; NTAU];
        for (i, sc) in score.iter_mut().enumerate() {
            let tau = TAU_MIN + i;
            let raw = a(tau, 0) as f32 + 0.5 * a(2 * tau, 1) as f32 + (1.0 / 3.0) * a(3 * tau, 2) as f32;
            let o = log2(tau as f32 / PRIOR_TAU) / PRIOR_OCT;
            let v = if raw > 0.0 { raw / (1.0 + o * o) } else { 0.0 };
            *sc = v;
            ssum += v;
            if v > smax {
                smax = v;
                imax = i;
            }
        }
        s.score = score;
        if smax <= 0.0 {
            self.decay();
            return;
        }
        let mean_s = ssum / NTAU as f32;
        self.tc = (smax - mean_s) / smax;
        let l = if imax > 0 { score[imax - 1] } else { score[imax] };
        let r = if imax + 1 < NTAU { score[imax + 1] } else { score[imax] };
        let cand = (TAU_MIN + imax) as f32 + parabolic(l, smax, r);
        // 3. Tempo state with octave hysteresis.
        let mut reacq = false;
        if self.period <= 0.0 {
            self.period = cand;
            reacq = true;
        } else {
            let ratio = cand / self.period;
            if near(ratio, 1.0, 0.05) {
                self.period += 0.25 * (cand - self.period);
                self.cand_n = 0;
            } else {
                let cur = score_at(&score, self.period);
                let octave = [2.0, 0.5, 3.0, 1.0 / 3.0, 1.5, 2.0 / 3.0].iter().any(|&k| near(ratio, k, 0.06));
                let (k, need) = if octave { (1.3, 6) } else { (1.1, 3) };
                if smax > k * cur {
                    if self.cand > 0.0 && near(cand / self.cand, 1.0, 0.05) {
                        self.cand_n += 1;
                    } else {
                        self.cand = cand;
                        self.cand_n = 1;
                    }
                    if self.cand_n >= need {
                        self.period = cand;
                        self.cand_n = 0;
                        reacq = true;
                    }
                } else {
                    self.cand_n = 0;
                }
            }
        }
        // 4. Phase comb over the last beats.
        let p = self.period;
        let nb = ((n - 2) as f32 / p) as usize;
        let taps = nb.min(COMB_W.len());
        let span = (p as usize + 1).min(TAU_MAX + 1);
        let sm = |i: isize| -> i32 {
            if i < 1 || i as usize + 1 >= n {
                if i >= 0 && (i as usize) < n {
                    return 2 * x[i as usize] as i32;
                }
                return 0;
            }
            let i = i as usize;
            x[i - 1] as i32 + 2 * x[i] as i32 + x[i + 1] as i32
        };
        let (mut cmax, mut cmin, mut csum, mut tmax) = (i32::MIN, i32::MAX, 0i64, 0usize);
        for th in 0..span {
            let mut c: i32 = 0;
            for (j, w) in COMB_W.iter().enumerate().take(taps) {
                let i = n as isize - 1 - th as isize - round(j as f32 * p) as isize;
                c += w * sm(i) >> 4;
            }
            s.comb[th] = c;
            csum += c as i64;
            if c > cmax {
                cmax = c;
                tmax = th;
            }
            cmin = cmin.min(c);
        }
        let cmean = csum as f32 / span as f32;
        self.pc = if cmax > cmin { (cmax as f32 - cmean) / (cmax - cmin) as f32 } else { 0.0 };
        // While locked, prefer the comb peak near the predicted beat (mildly: half weight
        // half a beat away), so equal peaks (half-time feel, a strong off-beat) cannot make
        // the phase flip between them.
        if self.has_beat && !reacq && cmax > cmin {
            let back = (self.t_last - self.beat_us) as f32 / HOP_US as f32;
            let pred = back - floor(back / p) * p;
            let mut best = f32::MIN;
            for th in 0..span {
                let mut d = abs(th as f32 - pred);
                if d > p - d {
                    d = p - d;
                }
                let k = d / (0.5 * p);
                let v = (s.comb[th] - cmin) as f32 * (1.0 - 0.5 * k * k);
                if v > best {
                    best = v;
                    tmax = th;
                }
            }
            cmax = s.comb[tmax];
        }
        let cl = s.comb[if tmax == 0 { span - 1 } else { tmax - 1 }] as f32;
        let cr = s.comb[if tmax + 1 >= span { 0 } else { tmax + 1 }] as f32;
        let th = tmax as f32 + parabolic(cl, cmax as f32, cr);
        let t_m = self.t_last - (th * HOP_US as f32) as i64;
        // 5. PLL on the measured beat.
        let pu = p * HOP_US as f32;
        if !self.has_beat || reacq {
            self.beat_us = t_m;
            self.has_beat = true;
            self.miss = 0;
            self.err = 0.25;
        } else {
            let k = round((t_m - self.beat_us) as f32 / pu);
            let pred = self.beat_us + (k as f32 * pu) as i64;
            let e = (t_m - pred) as f32;
            if abs(e) < 0.3 * pu {
                self.beat_us = pred + (0.3 * e) as i64;
                // Type-2 loop: a steady phase error is a tempo error (a ramping DJ set, an
                // ACF that lags it); nudge the period too.
                self.period += 0.08 * e / HOP_US as f32;
                self.miss = 0;
                self.err += 0.2 * (abs(e) / pu - self.err);
            } else {
                self.miss += 1;
                self.err += 0.2 * (0.5 - self.err);
                if self.miss >= 4 {
                    self.beat_us = t_m;
                    self.miss = 0;
                } else {
                    self.beat_us = pred;
                }
            }
        }
        // 6. Confidence.
        let raw = clamp01(self.tc * 1.4) * clamp01(self.pc * 1.2) * clamp01(1.0 - self.err / 0.15);
        self.conf += 0.3 * (raw - self.conf);
    }

    fn decay(&mut self) {
        self.conf *= 0.8;
    }
}

fn near(r: f32, k: f32, tol: f32) -> bool {
    abs(r / k - 1.0) < tol
}

/// The comb score at a fractional period (linear between integer periods; 0 outside).
fn score_at(score: &[f32; NTAU], p: f32) -> f32 {
    let x = p - TAU_MIN as f32;
    if x < 0.0 || x > (NTAU - 1) as f32 {
        return 0.0;
    }
    let i = x as usize;
    let f = x - i as f32;
    if i + 1 < NTAU {
        score[i] * (1.0 - f) + score[i + 1] * f
    } else {
        score[i]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clean click track at `bpm` with a weak off-beat, from t = 0.
    fn click(bpm: f32, hops: usize, t0: i64) -> impl Iterator<Item = (i64, u8)> {
        let p = 6000.0 / bpm; // hops
        (0..hops).map(move |i| {
            let ph = (i as f32 / p) % 1.0;
            let v = if ph < 1.0 / p {
                200
            } else if (ph - 0.5).abs() < 0.5 / p {
                60
            } else {
                ((i * 37) % 11) as u8
            };
            (t0 + i as i64 * HOP_US, v)
        })
    }

    #[test]
    fn locks_tempo_and_phase() {
        for &bpm in &[72.0f32, 96.0, 120.0, 128.0, 150.0, 174.0] {
            let mut t = Tracker::new();
            let mut s = Scratch::new();
            for (ts, v) in click(bpm, 1500, 1_000_000) {
                t.push(ts, v, &mut s);
            }
            let e = t.estimate().expect("estimate");
            // Drum & bass at 174 is as often felt at half time: the prior (120) may pick 87.
            let ok = (e.bpm() / bpm - 1.0).abs() < 0.02 || (bpm > 170.0 && (2.0 * e.bpm() / bpm - 1.0).abs() < 0.02);
            assert!(ok, "bpm {bpm}: got {}", e.bpm());
            // Beats of the click are at t0 + k * period.
            let p = 60e6 / bpm;
            let off = ((e.beat_us - 1_000_000) as f32 / p).rem_euclid(1.0);
            let off = off.min(1.0 - off) * p;
            assert!(off < 15_000.0, "bpm {bpm}: phase off {off} us");
            assert!(e.conf > 0.4, "bpm {bpm}: conf {}", e.conf);
        }
    }

    #[test]
    fn noise_has_low_confidence() {
        let mut t = Tracker::new();
        let mut s = Scratch::new();
        let mut r: u32 = 12345;
        for i in 0..1500 {
            r = r.wrapping_mul(1_103_515_245).wrapping_add(12345);
            let v = if (r >> 16) % 9 == 0 { ((r >> 8) % 200) as u8 } else { ((r >> 4) % 20) as u8 };
            t.push(i * HOP_US, v, &mut s);
        }
        assert!(t.conf() < 0.25, "conf {}", t.conf());
    }
}
