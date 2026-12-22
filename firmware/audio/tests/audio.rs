//! The audio core against synthetic signals, through the whole pipeline the
//! firmware runs: raw 32-bit I2S slots at 32 kHz → features per 10 ms hop.

use ledmapper_audio::analyzer::BAND_BINS;
use ledmapper_audio::{Hop, Pipeline, BANDS, BAND_EDGES_HZ};
use std::f64::consts::PI;

const CAP: f64 = 32_000.0;
/// Where the fake capture clock starts (local µs).
const T0: i64 = 7_000_000;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64 * 2.0 - 1.0
    }
    /// Roughly Gaussian (sum of 4 uniforms), unit variance.
    fn gauss(&mut self) -> f64 {
        (self.next() + self.next() + self.next() + self.next()) * (3.0f64 / 4.0).sqrt() * 1.0
    }
}

/// Full-scale float signal at 32 kHz → slots, fed in 5 ms DMA buffers read on time.
fn run(sig: &[f64]) -> Vec<Hop> {
    let mut p = Pipeline::new(32_000, 0);
    let mut hops = Vec::new();
    let mut idx = 0u64;
    for chunk in sig.chunks(160) {
        let slots: Vec<i32> = chunk
            .iter()
            .map(|&x| (x.clamp(-1.0, 1.0) * 8_388_607.0) as i32 * 256)
            .collect();
        idx += slots.len() as u64;
        let t = T0 + (idx * 1_000_000 / 32_000) as i64 + 25;
        p.feed(&slots, Some(t), |h| hops.push(*h));
    }
    hops
}

fn noise(n: usize, rms: f64, seed: u64) -> Vec<f64> {
    let mut r = Rng(seed);
    (0..n).map(|_| r.gauss() * rms).collect()
}

fn db(x: f64) -> f64 {
    20.0 * x.log10()
}

#[test]
fn silence_is_quiet_and_finite() {
    // Digital zero stays finite.
    for h in run(&vec![0.0; 32_000]) {
        assert!(h.level == 0.0 && h.onset == 0.0 && h.flux == 0.0, "{h:?}");
    }
    // A mic's self-noise (−90 dBFS).
    let hops = run(&noise(128_000, 10f64.powf(-90.0 / 20.0), 1));
    assert!(hops.len() > 380, "{}", hops.len());
    for h in &hops {
        for v in [h.level, h.peak, h.onset, h.flux, h.low_flux] {
            assert!(v.is_finite(), "{h:?}");
        }
        assert!(h.bands.iter().all(|b| b.is_finite() && (0.0..=1.0).contains(b)));
    }
    for h in &hops[150..] {
        assert!(h.level < 0.25, "level {}", h.level);
        assert!(h.flux < 0.6, "flux {}", h.flux);
        assert!(!h.clipped);
    }
    let last = hops.last().unwrap();
    assert!((last.level_dbfs + 90.0).abs() < 2.0, "{}", last.level_dbfs);
    assert!((last.floor_dbfs + 90.0).abs() < 3.0, "{}", last.floor_dbfs);
}

#[test]
fn tones_land_in_their_band() {
    for b in 0..BANDS {
        let f = (BAND_EDGES_HZ[b] as f64 * BAND_EDGES_HZ[b + 1] as f64).sqrt();
        let sig: Vec<f64> = (0..16_000).map(|n| 0.25 * (2.0 * PI * f * n as f64 / CAP).sin()).collect();
        let h = *run(&sig).last().unwrap();
        let (arg, top) = h
            .band_dbfs
            .iter()
            .enumerate()
            .fold((0, f32::MIN), |a, (i, &v)| if v > a.1 { (i, v) } else { a });
        assert_eq!(arg, b, "{f:.0} Hz: {:?}", h.band_dbfs);
        // A sine of amplitude 0.25 is −15 dBFS RMS: nearly all of it in its band.
        assert!((top as f64 - db(0.25 / 2f64.sqrt())).abs() < 1.5, "{f:.0} Hz: {top}");
        for (i, &v) in h.band_dbfs.iter().enumerate() {
            if i != b {
                assert!(v < top - 6.0, "{f:.0} Hz leaks into band {i}: {:?}", h.band_dbfs);
            }
        }
        assert!((h.level_dbfs as f64 - db(0.25 / 2f64.sqrt())).abs() < 0.5);
    }
}

#[test]
fn a_sweep_walks_up_the_bands() {
    // Log sweep 50 Hz → 7.5 kHz over 4 s.
    let n = 4 * 32_000;
    let (f0, f1) = (50.0f64, 7_500.0f64);
    let k = (f1 / f0).ln() / (n as f64 / CAP);
    let sig: Vec<f64> = (0..n)
        .map(|i| {
            let t = i as f64 / CAP;
            0.3 * (2.0 * PI * f0 * ((k * t).exp() - 1.0) / k).sin()
        })
        .collect();
    let hops = run(&sig);
    let mut last = 0;
    let mut seen = [false; BANDS];
    for h in &hops {
        let arg = h
            .band_dbfs
            .iter()
            .enumerate()
            .fold((0, f32::MIN), |a, (i, &v)| if v > a.1 { (i, v) } else { a })
            .0;
        assert!(arg + 1 >= last, "went back from band {last} to {arg}");
        last = last.max(arg);
        seen[arg] = true;
    }
    assert!(seen.iter().all(|&s| s), "{seen:?}");
}

/// A click train: `bpm` clicks (a 3 ms burst of noise + a 60 Hz kick) over noise
/// 50 dB down; returns the signal and the click times (local µs on the fake clock).
fn clicks(bpm: f64, secs: f64, amp: f64, phase_s: f64, seed: u64) -> (Vec<f64>, Vec<i64>) {
    let n = (secs * CAP) as usize;
    let mut sig = noise(n, amp * 10f64.powf(-50.0 / 20.0), seed);
    let mut r = Rng(seed ^ 0xABCD);
    let mut times = Vec::new();
    let period = 60.0 / bpm;
    let mut t = phase_s;
    while t < secs - 0.2 {
        let i0 = (t * CAP) as usize;
        for j in 0..(0.12 * CAP) as usize {
            let tt = j as f64 / CAP;
            let kick = (2.0 * PI * 60.0 * tt).sin() * (-tt / 0.04).exp();
            let click = if tt < 0.003 { r.gauss() * 0.5 } else { 0.0 };
            sig[i0 + j] += amp * (0.6 * kick + click);
        }
        // Sample i0 (0-based) is captured at T0 + (i0 + 1) / CAP.
        times.push(T0 + ((i0 as f64 + 1.0) * 1e6 / CAP) as i64);
        t += period;
    }
    (sig, times)
}

/// Hops at the local maxima of onset above `thr`.
fn peaks(hops: &[Hop], thr: f32) -> Vec<Hop> {
    let mut out = Vec::new();
    for i in 1..hops.len() - 1 {
        let h = hops[i];
        if h.onset >= thr && h.onset >= hops[i - 1].onset && h.onset > hops[i + 1].onset {
            out.push(h);
        }
    }
    out
}

#[test]
fn clicks_at_120_bpm_give_onsets_every_500_ms() {
    let (sig, times) = clicks(120.0, 10.0, 0.3, 0.25, 3);
    let hops = run(&sig);
    let p = peaks(&hops[100..], 0.5);
    assert_eq!(p.len(), times.iter().filter(|&&t| t > hops[100].t_local_us).count(), "{:?}", p.iter().map(|h| h.seq).collect::<Vec<_>>());
    for w in p.windows(2) {
        let d = w[1].seq - w[0].seq;
        assert!((49..=51).contains(&d), "interval {d} hops");
    }
    // Between clicks the onset strength stays low.
    let quiet = hops[100..].iter().filter(|h| h.onset < 0.2).count();
    assert!(quiet > (hops.len() - 100) * 8 / 10, "{quiet}");
}

#[test]
fn click_times_are_recovered() {
    // Click phases across a hop: the stamp's error is bounded by ±HOP/2 plus a little,
    // and centred near zero.
    let mut errs = Vec::new();
    for k in 0..10 {
        let phase = 0.25 + k as f64 * 0.00113;
        let (sig, times) = clicks(100.0, 6.0, 0.3, phase, 10 + k);
        let hops = run(&sig);
        for h in peaks(&hops[60..], 0.5) {
            let near = times.iter().map(|&t| h.t_local_us - t).min_by_key(|e| e.abs()).unwrap();
            errs.push(near);
        }
    }
    assert!(errs.len() > 40, "{}", errs.len());
    let mean = errs.iter().sum::<i64>() as f64 / errs.len() as f64;
    let worst = errs.iter().map(|e| e.abs()).max().unwrap();
    assert!(mean.abs() < 3_000.0, "mean stamp error {mean:.0} µs ({errs:?})");
    assert!(worst <= 8_000, "worst stamp error {worst} µs ({errs:?})");
}

#[test]
fn flux_is_gain_invariant() {
    let (sig, _) = clicks(120.0, 6.0, 0.5, 0.3, 5);
    let quiet: Vec<f64> = sig.iter().map(|x| x * 0.05).collect(); // −26 dB, noise included
    let a: Vec<f32> = peaks(&run(&sig)[100..], 0.5).iter().map(|h| h.flux).collect();
    let b: Vec<f32> = peaks(&run(&quiet)[100..], 0.5).iter().map(|h| h.flux).collect();
    assert_eq!(a.len(), b.len());
    let (ma, mb) = (a.iter().sum::<f32>() / a.len() as f32, b.iter().sum::<f32>() / b.len() as f32);
    assert!((ma / mb - 1.0).abs() < 0.2, "{ma} vs {mb}");
}

#[test]
fn low_flux_hears_kicks_not_hats() {
    // Over a bed of music-like sound (a held bass note and noise), as a kick or a
    // hat would be heard: low bins already full, so a hat's onset splatter can't
    // raise them by much.
    let n = 6 * 32_000;
    let mut kick = noise(n, 1e-3, 8);
    for (i, v) in kick.iter_mut().enumerate() {
        *v += 0.05 * (2.0 * PI * 110.0 * i as f64 / CAP).sin();
    }
    let mut hat = kick.clone();
    let mut r = Rng(99);
    // A hi-hat: 24 partials between 5 and 7.5 kHz with random phases (inside the
    // analysis band: a real mic's own filter band-limits what the halfband sees).
    let partials: Vec<(f64, f64)> = (0..24).map(|i| (5_000.0 + 2_500.0 * i as f64 / 24.0, PI * (r.next() + 1.0))).collect();
    for beat in 1..11 {
        let i0 = beat * 16_000;
        for j in 0..4000 {
            let tt = j as f64 / CAP;
            kick[i0 + j] += 0.4 * (2.0 * PI * 70.0 * tt).sin() * (-tt / 0.05).exp();
            let s: f64 = partials.iter().map(|&(f, ph)| (2.0 * PI * f * tt + ph).sin()).sum();
            let attack = (tt / 0.001).min(1.0);
            hat[i0 + j] += 0.05 * s * attack * (-tt / 0.01).exp();
        }
    }
    // At each event: the largest flux and low flux in the hops that hold it.
    let at_events = |hops: &[Hop]| -> (f32, f32) {
        let (mut low, mut all) = (0.0, 0.0);
        for beat in 1..11 {
            let i0 = beat as u64 * 16_000;
            let t = T0 + (i0 * 1_000_000 / 32_000) as i64;
            let near = hops.iter().filter(|h| (h.t_local_us - t).abs() <= 15_000);
            let (l, f) = near.fold((0.0f32, 0.0f32), |a, h| (a.0.max(h.low_flux), a.1.max(h.flux)));
            low += l / 10.0;
            all += f / 10.0;
        }
        (low, all)
    };
    let (kl, kf) = at_events(&run(&kick));
    let (hl, hf) = at_events(&run(&hat));
    assert!(kl > 2.0 * kf && kl > 3.0, "kick: low {kl} vs all {kf}");
    assert!(hl < 0.5 * hf && hf > 1.0, "hat: low {hl} vs all {hf}");
}

#[test]
fn clipping_is_flagged_and_reads_full_scale() {
    let sig: Vec<f64> = (0..32_000).map(|n| if (n / 40) % 2 == 0 { 1.5 } else { -1.5 }).collect();
    let hops = run(&sig);
    let h = hops.last().unwrap();
    assert!(h.clipped);
    assert!(h.peak_dbfs > -0.2, "{}", h.peak_dbfs);
    assert!(h.level_dbfs > -1.0, "{}", h.level_dbfs);
    assert!(hops.iter().all(|h| h.level.is_finite() && h.peak <= 1.0));
}

#[test]
fn level_follows_a_step_up() {
    let mut sig = noise(3 * 32_000, 1e-4, 4);
    sig.extend((0..32_000).map(|n| 0.3 * (2.0 * PI * 440.0 * n as f64 / CAP).sin()));
    let hops = run(&sig);
    let step = hops.iter().position(|h| h.level_dbfs > -40.0).unwrap();
    // Within 3 hops of the step the level is near full; peak reads at least as high.
    assert!(hops[step + 3].level > 0.8, "{:?}", &hops[step..step + 4]);
    assert!(hops[step + 3].peak >= 0.8);
    // And it stays up on a steady tone (the ceiling releases only 2 dB/s).
    assert!(hops.last().unwrap().level > 0.7);
}

#[test]
fn stamps_advance_by_one_hop() {
    let hops = run(&noise(32_000, 0.01, 6));
    assert!(hops.iter().all(|h| h.t_valid));
    for w in hops.windows(2) {
        let d = w[1].t_local_us - w[0].t_local_us;
        assert!((9_999..=10_001).contains(&d), "{d}");
    }
}

#[test]
fn bands_cover_the_spectrum_without_gaps() {
    for b in 0..BANDS {
        let (lo, hi) = BAND_BINS[b];
        assert!(hi > lo, "band {b} empty");
        if b > 0 {
            assert_eq!(BAND_BINS[b - 1].1, lo, "gap before band {b}");
        }
    }
}
