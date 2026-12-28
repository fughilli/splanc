//! Splanc audio core (docs/design/audio.md): microphone samples → per-hop
//! features → effect uniforms (`audio_*`) and the mesh beat tracker's onset feed.
//!
//! `no_std`, zero-dependency, never allocates: linked into the player app
//! (//firmware/player_app audio_ffi.rs places one [`Pipeline`] in a heap block
//! the capture side allocates, so boards without a mic pay no RAM), and
//! host-tested with synthetic signals in `tests/`.
//!
//! Data path: raw 32-bit I2S slots at the capture rate (32 kHz on splanc.mini's
//! T5848, 16 kHz where the mic allows it) → [`frontend::Frontend`] (24-bit
//! sample, 2:1 halfband, DC block, i16) → [`analyzer::Analyzer`] (512-point
//! FFT every 160 samples) → [`analyzer::Hop`], stamped by the
//! [`clock::CaptureClock`] with the local µs its window centre was captured.

#![cfg_attr(not(test), no_std)]

pub mod analyzer;
pub mod clock;
pub mod fft;
pub mod fmath;
pub mod frontend;
pub mod ring;
pub mod tables;

pub use analyzer::{Agc, Analyzer, Hop};
pub use clock::CaptureClock;
pub use frontend::Frontend;

/// Analysis rate (Hz). Bands and onsets need nothing above 8 kHz.
pub const FS: u32 = 16_000;
/// Hop: 10 ms.
pub const HOP: usize = 160;
/// FFT window: 32 ms (31.25 Hz bins: two bins in the lowest band).
pub const WIN: usize = 512;
pub const BANDS: usize = 8;
/// Band edges (Hz): log-spaced, a ratio of ~1.88 (≈ 0.9 octave) per band.
pub const BAND_EDGES_HZ: [f32; BANDS + 1] = [50.0, 94.0, 177.0, 333.0, 625.0, 1175.0, 2210.0, 4160.0, 8000.0];
/// `low_flux` covers the bins below this.
pub const LOW_FLUX_HZ: u32 = 200;
/// Side taps of the 2:1 halfband (47-tap filter).
pub const HALFBAND_TAPS: usize = 12;

/// The whole capture-side state, owned by the capture task.
pub struct Pipeline {
    fe: Frontend,
    clock: CaptureClock,
    an: Analyzer,
    /// Capture-rate samples consumed.
    cap_idx: u64,
    ratio: u64,
    clipped_seen: u32,
    /// The mic's own latency (its internal decimation filter), µs, subtracted
    /// from every stamp. Per part; see the design doc.
    pub mic_delay_us: i64,
}

impl Pipeline {
    /// `capture_hz`: 32 000 (decimated 2:1) or 16 000 (taken as is).
    pub const fn new(capture_hz: u32, mic_delay_us: i64) -> Self {
        let decimate = capture_hz == 2 * FS;
        Pipeline {
            fe: Frontend::new(decimate),
            clock: CaptureClock::new(capture_hz),
            an: Analyzer::new(),
            cap_idx: 0,
            ratio: if decimate { 2 } else { 1 },
            clipped_seen: 0,
            mic_delay_us,
        }
    }

    /// Re-target a fresh pipeline (one built by the `const` [`Pipeline::new`] in
    /// place) to another capture rate and mic delay, before any samples.
    pub fn configure(&mut self, capture_hz: u32, mic_delay_us: i64) {
        let decimate = capture_hz == 2 * FS;
        self.fe = Frontend::new(decimate);
        self.clock = CaptureClock::new(capture_hz);
        self.ratio = if decimate { 2 } else { 1 };
        self.mic_delay_us = mic_delay_us;
    }

    /// One DMA buffer of raw slots, read at local µs `t_read_us` (None: unknown);
    /// `on_hop` gets each hop it completes.
    pub fn feed(&mut self, slots: &[i32], t_read_us: Option<i64>, on_hop: impl FnMut(&Hop)) {
        self.feed_tapped(slots, t_read_us, on_hop, |_| {});
    }

    /// [`Pipeline::feed`], also handing each analysis-rate sample (FS, after the front
    /// end: DC-blocked, decimated) to `on_sample` before it is analysed: the raw-audio
    /// capture (record_audio) and the audio-level tests see what the analyser sees.
    pub fn feed_tapped(
        &mut self,
        slots: &[i32],
        t_read_us: Option<i64>,
        mut on_hop: impl FnMut(&Hop),
        mut on_sample: impl FnMut(i16),
    ) {
        if let Some(t) = t_read_us {
            self.clock.observe(self.cap_idx + slots.len() as u64, t);
        }
        for &x in slots {
            self.cap_idx += 1;
            let Some(s) = self.fe.push_slot(x) else { continue };
            on_sample(s);
            let clipped = self.fe.clipped != self.clipped_seen;
            if let Some(mut h) = self.an.push(s, clipped) {
                self.clipped_seen = self.fe.clipped;
                // The stamp: the newest sample less the decimator's delay, less one
                // hop. A transient enters the window's newest edge at Hann weight ~0,
                // so the flux peaks on the NEXT hop, which holds it 10..20 ms back
                // (tests/audio.rs `click_times_are_recovered`: mean error ~0, ±HOP/2).
                let back = self.stamp_back();
                let centre = (self.cap_idx - 1).saturating_sub(back);
                if let Some(t) = self.clock.time_of(centre) {
                    h.t_local_us = t - self.mic_delay_us;
                    h.t_valid = true;
                }
                on_hop(&h);
            }
        }
    }

    /// The driver lost samples: re-anchor the clock.
    pub fn resync(&mut self) {
        self.clock.reset();
    }

    pub fn clipped_samples(&self) -> u32 {
        self.fe.clipped
    }

    /// Capture samples from the newest sample of a hop back to its stamp.
    fn stamp_back(&self) -> u64 {
        self.fe.delay_capture_samples() as u64 + HOP as u64 * self.ratio
    }

    /// Fixed analysis latency: from a hop's stamp to its newest sample, µs (the
    /// earliest a hop can be known after the instant it describes).
    pub fn analysis_delay_us(&self) -> i64 {
        self.clock.idx_us(self.stamp_back())
    }
}
