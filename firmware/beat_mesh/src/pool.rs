//! The pool: this node's own onset stream and its neighbours', fused into one envelope and
//! tracked. Every node runs one (there is no central fuser): a node alone pools one stream,
//! its own; a node without a microphone pools its neighbours'.
//!
//! Fuse envelopes, not decisions: a tracker on the pooled envelope sees every microphone's
//! evidence for the same beat at once, where voting between trackers only sees each one's
//! conclusion (and a tracker that is wrong is usually wrong with confidence).
//!
//! 1. **Align on mesh time.** Each stream's hops are stamped on the shared mesh clock by
//!    their node (latency-compensated capture time), so hop `i` of a batch lands on the
//!    10 ms mesh grid at `round((t0 + i·10 ms) / 10 ms)`. Its sub-hop remainder starts as
//!    the stream's shift.
//! 2. **Remove each stream's lag.** Sound reaches a mic ~2.9 ms per metre from the source,
//!    and each node's latency compensation and clock carry a residual. Every second each
//!    stream is cross-correlated (Pearson, ±60 ms) against the leave-one-out pooled
//!    envelope over the last 3 s; the parabolically refined peak is its lag (fractional
//!    hops, smoothed). Lags are relative: the weighted mean lag is pinned at 0.
//! 3. **Weight by measured SNR.** If a stream is `s + n` (the music common to every mic plus
//!    that mic's own noise), its correlation with the music is `ρ = sqrt(SNR / (1 + SNR))`,
//!    so `SNR = ρ² / (1 − ρ²)`; the leave-one-out pool stands in for the music. A stream is
//!    weighted by that SNR (maximal-ratio combining). An occluded mic, one next to a loud
//!    talker, one hearing other music in the next room, correlates poorly with the rest and
//!    fades out of the mix on its own. Before its first measurement a stream gets a prior
//!    from its sender's self-reported quality.
//! 4. **Age out.** A stream silent for 2 s leaves the pool (a fixture that left, a lost
//!    link); a newcomer joins at its prior weight and is measured within a second.
//! 5. **Cap.** At most `S` streams (own + `S − 1` neighbours, firmware: 1 + 6): a newcomer
//!    replaces the weakest neighbour that has had 5 s to prove itself, if it promises
//!    clearly more.
//! 6. **Fuse** each grid hop 400 ms after it happened (late batches have arrived by then):
//!    the weighted mean of the lag-shifted streams present, into the ordinary [`Tracker`].

use crate::fmath::{clamp, floor, inv_sqrt, parabolic};
use crate::tracker::{Estimate, Scratch, Tracker};
use crate::wire::{Onsets, MISSING};
use crate::HOP_US;

/// Hops of history per contributor (3.84 s).
pub const CRING: usize = 384;
/// A hop is fused this long after it happened.
pub const WAIT_US: i64 = 400_000;
/// A stream silent this long leaves the pool.
pub const EXPIRE_US: i64 = 2_000_000;
/// A newcomer keeps its slot at least this long before a better stream may replace it.
pub const TENURE_US: i64 = 5_000_000;
/// Streams per node on the firmware: its own + 6 neighbours.
pub const FW_STREAMS: usize = 7;
/// Lag and weight estimation: every second, over 3 s, lags within ±6 hops.
pub const LAG_EVERY_US: i64 = 1_000_000;
pub const LAG_WIN: usize = 300;
pub const LAG_RANGE: i32 = 6;
/// SNR (weight) bounds.
const SNR_MIN: f32 = 0.02;
const SNR_MAX: f32 = 10.0;

/// One contributor's stream. Zeroed is a free slot.
#[derive(Clone, Copy)]
pub struct Contrib {
    pub node: u16,
    pub active: bool,
    /// This node's own microphone (never evicted).
    pub own: bool,
    pub measured: bool,
    started: bool,
    pub quality: u8,
    ring: [u8; CRING],
    /// One past the newest grid index written.
    k_head: i64,
    last_heard: i64,
    joined: i64,
    /// Read position offset, hops: the stream's sample for grid hop `k` is at `k + shift`.
    pub shift: f32,
    /// SNR-based weight.
    pub weight: f32,
    /// Smoothed peak correlation with the rest of the room.
    pub rho: f32,
}

impl Contrib {
    fn get(&self, k: i64) -> Option<u8> {
        if k >= self.k_head || k < self.k_head - CRING as i64 {
            return None;
        }
        let v = self.ring[k.rem_euclid(CRING as i64) as usize];
        (v != MISSING).then_some(v)
    }

    /// The stream at grid hop `k` shifted by `shift` (linear interpolation).
    fn at(&self, k: i64, shift: f32) -> Option<f32> {
        let fl = floor(shift);
        let a = shift - fl;
        let k0 = k + fl as i64;
        match (self.get(k0), self.get(k0 + 1)) {
            (Some(x), Some(y)) => Some(x as f32 * (1.0 - a) + y as f32 * a),
            (Some(x), None) => Some(x as f32),
            (None, Some(y)) => Some(y as f32),
            _ => None,
        }
    }

    fn write(&mut self, k: i64, v: u8) {
        if k < self.k_head - CRING as i64 {
            return;
        }
        if k >= self.k_head {
            // Mark the hops skipped as missing (at most a ring's worth).
            let from = self.k_head.max(k - CRING as i64 + 1);
            for j in from..k {
                self.ring[j.rem_euclid(CRING as i64) as usize] = MISSING;
            }
            self.k_head = k + 1;
        }
        self.ring[k.rem_euclid(CRING as i64) as usize] = v;
    }

    fn eff_weight(&self) -> f32 {
        if self.measured {
            self.weight
        } else {
            prior(self.quality)
        }
    }
}

/// A stream's weight before it has been measured, from its sender's quality byte.
fn prior(q: u8) -> f32 {
    0.1 + 1.0 * q as f32 / 255.0
}

/// Zeroed is a valid, empty pool of up to `S` streams.
pub struct Pool<const S: usize> {
    pub c: [Contrib; S],
    pub tracker: Tracker,
    k_next: i64,
    started: bool,
    next_lag: i64,
    /// Hops fused with no stream present (diagnostics).
    pub empty_hops: u32,
}

impl<const S: usize> Default for Pool<S> {
    fn default() -> Self {
        Self::new()
    }
}

impl<const S: usize> Pool<S> {
    pub fn new() -> Pool<S> {
        // SAFETY: every field is an integer, float, bool or array of them: zero is valid.
        unsafe { core::mem::zeroed() }
    }

    /// Initialize in place (firmware: a heap block, no stack temporary).
    ///
    /// # Safety
    /// `p` is valid for writes of a `Pool`.
    pub unsafe fn init_in_place(p: *mut Pool<S>) {
        core::ptr::write_bytes(p, 0, 1);
    }

    pub fn reset(&mut self) {
        // SAFETY: as in `new`.
        unsafe { Self::init_in_place(self) }
    }

    pub fn active(&self) -> impl Iterator<Item = &Contrib> {
        self.c.iter().filter(|c| c.active)
    }

    pub fn n_active(&self) -> usize {
        self.active().count()
    }

    fn slot_for(&mut self, now: i64, node: u16, own: bool, quality: u8) -> Option<usize> {
        if let Some(i) = self.c.iter().position(|c| c.active && c.node == node && c.own == own) {
            return Some(i);
        }
        let i = match self.c.iter().position(|c| !c.active) {
            Some(i) => i,
            None => {
                // Full: replace the weakest tenured neighbour if this one promises clearly more
                // (the own stream always has a place: it replaces the weakest neighbour).
                let mut worst: Option<(usize, f32)> = None;
                for (i, c) in self.c.iter().enumerate() {
                    if !c.own && (own || now - c.joined >= TENURE_US) && worst.is_none_or(|(_, w)| c.eff_weight() < w) {
                        worst = Some((i, c.eff_weight()));
                    }
                }
                match worst {
                    Some((i, w)) if own || prior(quality) > 1.5 * w => i,
                    _ => return None,
                }
            }
        };
        // SAFETY: zero is a valid Contrib.
        self.c[i] = Contrib { node, own, joined: now, ..unsafe { core::mem::zeroed() } };
        Some(i)
    }

    /// A batch from `origin` (`own`: this node's microphone).
    pub fn on_onsets(&mut self, now: i64, origin: u16, own: bool, o: &Onsets<'_>) -> bool {
        let Some(i) = self.slot_for(now, origin, own, o.quality) else { return false };
        let c = &mut self.c[i];
        let k0 = (o.t0_us + HOP_US / 2).div_euclid(HOP_US);
        if !c.started {
            c.started = true;
            c.k_head = k0;
            // The grid read for hop k is at the stream's k - (sub-hop remainder).
            c.shift = -((o.t0_us - k0 * HOP_US) as f32 / HOP_US as f32);
        }
        c.active = true;
        for (j, &v) in o.hops.iter().enumerate() {
            c.write(k0 + j as i64, v);
        }
        c.quality = o.quality;
        c.last_heard = now;
        true
    }

    /// This node's mesh clock stepped by `delta_us` (new = old + delta). Re-express what
    /// was in the old time: the fused timeline and its tracker, this node's own stream
    /// (stamped by its own, stepped clock), and every arrival time. The neighbours' streams
    /// were stamped by their clocks and stay where they are. Nothing restarts.
    pub fn clock_step(&mut self, delta_us: i64) {
        let d = (delta_us + HOP_US / 2).div_euclid(HOP_US);
        self.k_next += d;
        self.next_lag += delta_us;
        self.tracker.clock_step(delta_us);
        for c in self.c.iter_mut() {
            c.last_heard += delta_us;
            c.joined += delta_us;
            if c.own {
                c.ring.rotate_right(d.rem_euclid(CRING as i64) as usize);
                c.k_head += d;
            }
        }
    }

    /// Fuse every hop that is due, and re-estimate lags and weights when due.
    pub fn tick(&mut self, now: i64, s: &mut Scratch) {
        for c in self.c.iter_mut() {
            if c.active && now - c.last_heard > EXPIRE_US {
                c.active = false;
            }
        }
        if self.n_active() == 0 {
            return;
        }
        let k_end = (now - WAIT_US).div_euclid(HOP_US);
        if !self.started || k_end - self.k_next > 200 {
            self.k_next = k_end;
            self.started = true;
        }
        while self.k_next < k_end {
            let k = self.k_next;
            let v = match self.fuse_at(k) {
                Some(v) => v,
                None => {
                    self.empty_hops = self.empty_hops.wrapping_add(1);
                    0.0
                }
            };
            let q = if v >= 254.0 { 254 } else { (v + 0.5) as u8 };
            self.tracker.push(k * HOP_US, q, s);
            self.k_next += 1;
        }
        if now >= self.next_lag {
            self.next_lag = now + LAG_EVERY_US;
            self.estimate_lags(s);
        }
    }

    fn fuse_at(&self, k: i64) -> Option<f32> {
        let (mut num, mut den) = (0.0f32, 0.0f32);
        for c in self.active() {
            if let Some(x) = c.at(k, c.shift) {
                let w = c.eff_weight();
                num += w * x;
                den += w;
            }
        }
        (den > 0.0).then(|| num / den)
    }

    fn estimate_lags(&mut self, s: &mut Scratch) {
        if self.n_active() < 2 {
            for c in self.c.iter_mut().filter(|c| c.active) {
                c.shift = clamp(c.shift, -1.0, 1.0);
            }
            return;
        }
        let k1 = self.k_next;
        let k0 = k1 - LAG_WIN as i64;
        for i in 0..S {
            if !self.c[i].active {
                continue;
            }
            // Leave-one-out pool, ×16 fixed point, i16::MIN = missing.
            for (j, k) in (k0..k1).enumerate() {
                let (mut num, mut den) = (0.0f32, 0.0f32);
                for (m, c) in self.c.iter().enumerate() {
                    if m == i || !c.active {
                        continue;
                    }
                    if let Some(x) = c.at(k, c.shift) {
                        let w = c.eff_weight();
                        num += w * x;
                        den += w;
                    }
                }
                s.lin[j] = if den > 0.0 { (num / den * 16.0) as i16 } else { i16::MIN };
            }
            let me = &self.c[i];
            let mut rho = [0.0f32; (2 * LAG_RANGE + 1) as usize];
            for (di, d) in (-LAG_RANGE..=LAG_RANGE).enumerate() {
                let (mut n, mut sx, mut sy, mut sxy, mut sxx, mut syy) = (0i64, 0i64, 0i64, 0i64, 0i64, 0i64);
                for (j, k) in (k0..k1).enumerate() {
                    let y = s.lin[j];
                    if y == i16::MIN {
                        continue;
                    }
                    let Some(x) = me.get(k + d as i64) else { continue };
                    let (x, y) = (x as i64, y as i64);
                    n += 1;
                    sx += x;
                    sy += y;
                    sxy += x * y;
                    sxx += x * x;
                    syy += y * y;
                }
                rho[di] = if n < LAG_WIN as i64 / 2 {
                    0.0
                } else {
                    let cov = (n * sxy - sx * sy) as f32;
                    let vx = (n * sxx - sx * sx) as f32;
                    let vy = (n * syy - sy * sy) as f32;
                    if vx <= 0.0 || vy <= 0.0 {
                        0.0
                    } else {
                        cov * inv_sqrt(vx) * inv_sqrt(vy)
                    }
                };
            }
            let (mut bi, mut bv) = (0usize, f32::MIN);
            for (k, &v) in rho.iter().enumerate() {
                if v > bv {
                    bv = v;
                    bi = k;
                }
            }
            let c = &mut self.c[i];
            if bv <= 0.0 {
                c.rho = if c.measured { 0.7 * c.rho } else { 0.0 };
            } else {
                let edge = bi == 0 || bi + 1 == rho.len();
                if bv > 0.1 && !edge {
                    let d = (bi as i32 - LAG_RANGE) as f32 + parabolic(rho[bi - 1], bv, rho[bi + 1]);
                    c.shift += if c.measured { 0.35 } else { 1.0 } * (d - c.shift);
                }
                c.rho = if c.measured { c.rho + 0.3 * (bv - c.rho) } else { bv };
            }
            let r2 = clamp(c.rho * c.rho, 0.0, 0.99);
            let snr = clamp(r2 / (1.0 - r2), SNR_MIN, SNR_MAX);
            c.weight = if c.measured { c.weight + 0.3 * (snr - c.weight) } else { snr };
            c.measured = true;
        }
        // Gauge: the weighted mean lag is 0 (the fused timeline is the room's mean arrival).
        let (mut num, mut den) = (0.0f32, 0.0f32);
        for c in self.active() {
            num += c.weight * c.shift;
            den += c.weight;
        }
        if den > 0.0 {
            let m = num / den;
            for c in self.c.iter_mut().filter(|c| c.active) {
                c.shift -= m;
            }
        }
    }

    pub fn estimate(&self) -> Option<Estimate> {
        self.tracker.estimate()
    }
}
