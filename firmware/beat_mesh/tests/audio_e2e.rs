//! Audio to beat, end to end: a signal at the microphone through the firmware's audio
//! pipeline (//firmware/audio: front end, analyser) into the beat node, the way the player
//! wires them (audio_ffi.rs `beat_feed`: flux, low flux, level at each hop's stamp).
//!
//! The background is real: 4 s of the room as splanc.mini's T5848 heard it
//! (tests/data/room_noise_mini_16k.s16le: board 3, record_audio, 2026-12-27; -46 dBFS RMS,
//! nearly all below 2 kHz, steady and near-Gaussian), looped. The foreground is knocks on
//! the case: eight real ones from the same board (tap_kernels_mini_16k.s16le: low thumps,
//! most energy under 125 Hz, -20 dB in 4 ms), rescaled to a peak level, at a tempo, with
//! human timing jitter. And one real take: 12 s of a person tapping 105.8 BPM (±14.5 ms)
//! on the case, peaks ~-11 dBFS (real_taps_mini_16k.s16le).
//!
//! What this guards: the tracker locks onto someone tapping a steady rhythm on the board
//! (the bring-up's "tap on the case" test). It once read 0 % confidence there because the
//! mic task lost ~half the audio (audio_i2s.cpp kTaskPrio); `capture_loss_breaks_lock`
//! shows the tracker can't survive that, so a capture that loses samples must be fixed at
//! the capture, not tuned around here.

use ledmapper_audio::Pipeline;
use splanc_beat::node::Node;
use splanc_beat::pool::FW_STREAMS;

const FS: usize = 16_000;
const NOISE: &[u8] = include_bytes!("data/room_noise_mini_16k.s16le");
const KERNELS: &[u8] = include_bytes!("data/tap_kernels_mini_16k.s16le");
const REAL_TAPS: &[u8] = include_bytes!("data/real_taps_mini_16k.s16le");
/// Samples per tap kernel (60 ms, from 2 ms before the onset).
const KERNEL: usize = 960;

fn s16(b: &[u8]) -> Vec<f64> {
    b.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64 / 32768.0).collect()
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn gauss(&mut self) -> f64 {
        (0..4).map(|_| self.next()).sum::<f64>() * 3f64.sqrt() - 2.0 * 3f64.sqrt()
    }
}

/// `n` samples of the room: random 250 ms pieces of the 4 s recording, 10 ms crossfades.
/// Never a plain loop: a 4 s period is a rhythm, and the tracker rightly hears one.
fn room_noise(n: usize, rng: &mut Rng) -> Vec<f64> {
    let s = s16(NOISE);
    const PIECE: usize = FS / 4;
    const FADE: usize = FS / 100;
    let mut out = vec![0f64; n + PIECE];
    let mut at = 0;
    while at < n {
        let from = (rng.next() * (s.len() - PIECE - FADE) as f64) as usize;
        for i in 0..PIECE + FADE {
            // Equal-power-ish linear fades at both ends (the next piece overlaps the tail).
            let g = if i < FADE { i as f64 / FADE as f64 } else if i >= PIECE { (PIECE + FADE - i) as f64 / FADE as f64 } else { 1.0 };
            if at + i < out.len() {
                out[at + i] += s[from + i] * g;
            }
        }
        at += PIECE;
    }
    out.truncate(n);
    out
}

/// One of the recorded knocks (picked at random), rescaled to `peak` full-scale.
fn knock(peak: f64, rng: &mut Rng) -> Vec<f64> {
    let all = s16(KERNELS);
    let i = (rng.next() * (all.len() / KERNEL) as f64) as usize;
    let mut k = all[i * KERNEL..(i + 1) * KERNEL].to_vec();
    let m = k.iter().fold(0f64, |a, v| a.max(v.abs()));
    k.iter_mut().for_each(|v| *v *= peak / m);
    k
}

struct Case {
    bpm: f64,
    peak_dbfs: f64,
    jitter_ms: f64,
    secs: f64,
    /// Lose this share of the 5 ms capture buffers, in runs (the old mic-task starvation).
    loss: f64,
}

/// The signal, then the node's output at the end: (bpm, conf) or None.
fn run(c: &Case, seed: u64) -> Option<(f32, f32)> {
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let sig = taps(c, &mut rng);
    track(&sig, c.loss, &mut rng)
}

/// Room noise with knocks at the case's tempo, level and jitter.
fn taps(c: &Case, rng: &mut Rng) -> Vec<f64> {
    let n = (c.secs * FS as f64) as usize;
    let mut sig = room_noise(n, rng);
    let peak = 10f64.powf(c.peak_dbfs / 20.0);
    let period = 60.0 / c.bpm;
    let mut t = 1.0;
    while t < c.secs - 0.1 {
        let at = ((t + rng.gauss() * c.jitter_ms / 1000.0) * FS as f64) as usize;
        for (i, v) in knock(peak, rng).into_iter().enumerate() {
            if at + i < n {
                sig[at + i] += v;
            }
        }
        t += period;
    }
    sig
}

/// The signal through the pipeline (5 ms buffers read on time, `loss` of them lost in
/// 80 ms runs) into a node: its output at the end.
fn track(sig: &[f64], loss: f64, rng: &mut Rng) -> Option<(f32, f32)> {
    let mut pipe = Pipeline::new(FS as u32, 0);
    let mut node: Box<Node<FW_STREAMS>> = Box::new(Node::new(1));
    node.set_mesh(false);
    const T0: i64 = 1_000_000_000;
    let mut idx = 0u64;
    let mut lose = 0usize;
    let mut hops = Vec::new();
    for chunk in sig.chunks(80) {
        // 5 ms DMA buffers, read on time.
        idx += chunk.len() as u64;
        let t_read = T0 + (idx * 1_000_000 / FS as u64) as i64 + 25;
        if lose > 0 {
            lose -= 1;
            continue;
        }
        if loss > 0.0 && rng.next() < loss / 16.0 {
            // A loop pass of ~80 ms: 16 buffers overwritten.
            lose = 15;
            continue;
        }
        let slots: Vec<i32> = chunk.iter().map(|&x| ((x.clamp(-1.0, 1.0) * 8_388_607.0) as i32) << 8).collect();
        pipe.feed(&slots, Some(t_read), |h| hops.push(*h));
        for h in hops.drain(..) {
            if h.t_valid {
                node.feed(h.t_local_us, h.flux, h.low_flux, h.level);
            }
        }
        node.tick(t_read);
    }
    let end = T0 + (sig.len() as i64 * 1_000_000 / FS as i64);
    node.renderer().out(end).map(|o| (o.bpm, o.conf))
}

fn verbose() -> bool {
    std::env::var("AUDIO_E2E_VERBOSE").is_ok()
}

/// Locked: BPM within 4 % of the taps' and confident, in at least `need` of `seeds` runs.
fn locks(c: &Case, seeds: u64, need: u64, min_conf: f32) -> bool {
    let mut ok = 0;
    for s in 0..seeds {
        let r = run(c, s + 1);
        let hit = matches!(r, Some((b, q)) if ((b as f64 - c.bpm) / c.bpm).abs() < 0.04 && q >= min_conf);
        if verbose() {
            eprintln!("{} BPM {:.0} dBFS ±{} ms loss {:.0}% seed {s}: {:?}{}", c.bpm, c.peak_dbfs, c.jitter_ms, c.loss * 100.0, r, if hit { "" } else { "  MISS" });
        }
        ok += hit as u64;
    }
    ok >= need
}

// Where it stands (level_sweep with the real knocks, 2026-12-27; lock = BPM within 4 % and
// conf >= 0.3, 24 runs per cell over 90/120/150 BPM):
//
//   jitter    -16   -20   -24   -27   -30   -33 dBFS peak
//   ± 5 ms   100%  100%   95%   95%   95%   83%
//   ±15 ms    91%   91%   91%   91%   66%   45%
//   ±30 ms    66%   70%   62%   62%   45%   33%
//
// The room's own peaks reach -34 dBFS; the recorded take peaked at ~-11 dBFS with ±14.5 ms
// timing. Loose timing costs more than level does. (A synthetic broadband knock fared far
// worse below -27 dBFS: these thumps sit in the low band the onset function weights.)

#[test]
fn locks_onto_taps_over_the_room() {
    for bpm in [90.0, 120.0, 150.0] {
        for peak_dbfs in [-20.0, -24.0] {
            let c = Case { bpm, peak_dbfs, jitter_ms: 10.0, secs: 12.0, loss: 0.0 };
            assert!(locks(&c, 4, 3, 0.3), "no lock: {bpm} BPM taps at {peak_dbfs} dBFS");
        }
    }
}

#[test]
fn sloppy_taps_lock_sometimes() {
    // ±25 ms: a casual tapper. The floor the level_sweep table shows; a tracker change that
    // makes it worse fails here.
    let c = Case { bpm: 110.0, peak_dbfs: -20.0, jitter_ms: 25.0, secs: 15.0, loss: 0.0 };
    assert!(locks(&c, 8, 3, 0.3));
}

#[test]
fn locks_onto_a_real_take() {
    // 12 s of a person tapping 105.8 BPM on board 3's case, as recorded.
    let (b, q) = track(&s16(REAL_TAPS), 0.0, &mut Rng(1)).expect("no beat");
    assert!((b - 105.8).abs() / 105.8 < 0.04 && q >= 0.3, "read {b} BPM at conf {q}");
}

#[test]
fn the_room_alone_is_not_a_beat() {
    for seed in 1..=4 {
        let c = Case { bpm: 120.0, peak_dbfs: -200.0, jitter_ms: 0.0, secs: 12.0, loss: 0.0 };
        if let Some((b, q)) = run(&c, seed) {
            assert!(q < 0.3, "room noise read as {b} BPM at conf {q}");
        }
    }
}

#[test]
fn capture_loss_breaks_lock() {
    // The bug this file was written for: ~45 % of the audio lost in 80 ms runs.
    let lossy = Case { bpm: 120.0, peak_dbfs: -20.0, jitter_ms: 10.0, secs: 12.0, loss: 0.45 };
    assert!(!locks(&lossy, 4, 3, 0.3), "the tracker survived 45 % capture loss: revisit the note above");
}

/// Characterisation, not a gate: lock rate by tap level and timing jitter (8 seeds, 3
/// tempos). `bazel test :audio_e2e_test --test_arg=--ignored --test_arg=--nocapture`.
#[test]
#[ignore]
fn level_sweep() {
    eprintln!("lock rate (BPM within 4 %, conf >= 0.3) over 8 seeds x 90/120/150 BPM, 12 s of taps");
    for jitter_ms in [5.0, 15.0, 30.0] {
        let mut line = format!("jitter ±{jitter_ms:>2} ms:");
        for peak_dbfs in [-16.0, -20.0, -24.0, -27.0, -30.0, -33.0] {
            let mut ok = 0;
            for bpm in [90.0, 120.0, 150.0] {
                let c = Case { bpm, peak_dbfs, jitter_ms, secs: 12.0, loss: 0.0 };
                for s in 0..8 {
                    ok += matches!(run(&c, s + 1), Some((b, q)) if ((b as f64 - bpm) / bpm).abs() < 0.04 && q >= 0.3) as u32;
                }
            }
            line += &format!("  {peak_dbfs} dBFS {:>3}%", ok * 100 / 24);
        }
        eprintln!("{line}");
    }
}
