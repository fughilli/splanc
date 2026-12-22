//! The per-node renderer: the beat clock's segments in, `audio_bpm`, `audio_beat_phase`,
//! `audio_beat` and `audio_beat_conf` out, at any instant the render task asks for.
//!
//! - **Deterministic.** The output is a pure function of the segments held and the mesh
//!   time asked about ([`Renderer::out`]), in integers. Two fixtures holding the same
//!   segments flash on the same microsecond; the only cross-fixture error left is mesh
//!   time itself (47 µs measured, mesh-m4.md) and the render frame (one frame, as for
//!   every synced effect).
//! - **Smooth when it must change course.** A segment that does not continue the clock
//!   this node is rendering (a segment missed to packet loss, the coupling pulling it onto a
//!   neighbour's clock after a join or a partition healing, a mesh clock step) is blended in: the
//!   difference is eased out over at least 200 ms, never faster than half the tempo, so the
//!   phase never runs backwards and the counter never repeats or skips a beat on its own.
//! - **Small and `Copy`.** ~130 B: the loop task publishes a copy for the render task.

use crate::conductor::{Seg, FRAC};

pub const QUEUE: usize = 4;
/// The clock is fresh while its newest segment is at most this old...
pub const FRESH_US: i64 = 1_000_000;
/// ...and its confidence fades to 0 over this long after that (it keeps running).
pub const FADE_US: i64 = 4_000_000;
/// Blends: no shorter than this, no longer than `BLEND_MAX_US`.
pub const BLEND_MIN_US: i64 = 200_000;
pub const BLEND_MAX_US: i64 = 4_000_000;
/// Differences below this are not blended (1/4096 beat: ~0.1 ms at 120 BPM).
const BLEND_EPS: i64 = FRAC / 4096;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Slot {
    seg: Seg,
    /// Phase offset eased out from `seg.at` over `blend_us`.
    blend: i64,
    blend_us: u32,
}

/// What the effects see.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BeatOut {
    pub bpm: f32,
    /// 0..1 through the current beat (0 = on the beat).
    pub phase: f32,
    /// The beat counter (increments on each beat; shared by every fixture on one clock).
    pub count: u32,
    pub conf: f32,
    /// The full phase in 1/FRAC beats (tests, diagnostics).
    pub raw: i64,
}

/// Zeroed is a valid, empty renderer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Renderer {
    q: [Slot; QUEUE],
    n: u8,
    has_seq: bool,
    seq: u16,
    src: u32,
}

impl Renderer {
    pub const fn new() -> Renderer {
        const E: Slot = Slot { seg: Seg { at: 0, phase: 0, period_us: 0, conf: 0 }, blend: 0, blend_us: 0 };
        Renderer { q: [E; QUEUE], n: 0, has_seq: false, seq: 0, src: 0 }
    }

    pub fn is_empty(&self) -> bool {
        self.n == 0
    }

    /// The source of the segments held (see [`crate::node`]).
    pub fn source(&self) -> Option<u32> {
        (self.n > 0).then_some(self.src)
    }

    fn slots(&self) -> &[Slot] {
        &self.q[..self.n as usize]
    }

    fn active(&self, t: i64) -> Option<&Slot> {
        let s = self.slots();
        s.iter().rev().find(|x| x.seg.at <= t).or(s.first())
    }

    /// The rendered phase at mesh time `t`, 1/FRAC beats.
    pub fn phase(&self, t: i64) -> Option<i64> {
        let s = self.active(t)?;
        let mut ph = s.seg.phase_at(t);
        let k = t - s.seg.at;
        if s.blend != 0 && k >= 0 && k < s.blend_us as i64 {
            let left = s.blend_us as i64 - k;
            ph -= s.blend * left / s.blend_us as i64;
        }
        Some(ph)
    }

    /// The rendered clock at `t` as one segment (to seed a conductor taking over).
    pub fn current(&self, t: i64) -> Option<Seg> {
        let s = self.active(t)?;
        Some(Seg { at: t, phase: self.phase(t)?, period_us: s.seg.period_us, conf: s.seg.conf })
    }

    /// Mesh time of the newest segment held.
    pub fn newest_at(&self) -> Option<i64> {
        self.slots().last().map(|s| s.seg.at)
    }

    /// Take a segment from `src` (its `seq` orders and de-duplicates it). Returns false if
    /// it was a duplicate or older than one already taken from the same source.
    pub fn push(&mut self, now: i64, seg: Seg, src: u32, seq: u16) -> bool {
        if !seg.is_some() {
            return false;
        }
        if self.n > 0 && self.has_seq && src == self.src && (seq.wrapping_sub(self.seq) as i16) <= 0 {
            return false;
        }
        // A segment that should already be in force takes over now, on its own clock.
        let seg = if seg.at < now { Seg { at: now, phase: seg.phase_at(now), ..seg } } else { seg };
        // Drop what can no longer be active (everything before the slot in force at `now`).
        let n = self.n as usize;
        if let Some(i) = self.q[..n].iter().rposition(|x| x.seg.at <= now) {
            self.q.copy_within(i..n, 0);
            self.n = (n - i) as u8;
        }
        // How far the new segment is from what this node will be rendering at its start.
        // Whole beats are the counter's business (a counter catching up with its group
        // jumps); only the phase within the beat is eased.
        let mut blend = match self.phase(seg.at) {
            Some(r) => {
                let d = seg.phase - r;
                d - (d + FRAC / 2).div_euclid(FRAC) * FRAC
            }
            None => 0,
        };
        // A plan made later replaces any later part of the old plan.
        let n = self.n as usize;
        let keep = self.q[..n].iter().position(|x| x.seg.at >= seg.at).unwrap_or(n);
        self.n = keep as u8;
        let mut blend_us = 0;
        if blend.abs() <= BLEND_EPS {
            blend = 0;
        } else {
            // Ease it out at no more than half the tempo: the phase keeps moving forward.
            let t = (blend.abs() as f32 / (0.5 * seg.rate())) as i64;
            blend_us = t.clamp(BLEND_MIN_US, BLEND_MAX_US) as u32;
        }
        if self.n as usize == QUEUE {
            self.q.copy_within(1..QUEUE, 0);
            self.n -= 1;
        }
        self.q[self.n as usize] = Slot { seg, blend, blend_us };
        self.n += 1;
        self.src = src;
        self.seq = seq;
        self.has_seq = true;
        true
    }

    /// The node's mesh clock stepped by `delta_us`: shift every segment so the rendered
    /// clock continues unbroken in local time (the coupling then eases it back in mesh time).
    pub fn clock_step(&mut self, delta_us: i64) {
        for s in self.q[..self.n as usize].iter_mut() {
            s.seg.at += delta_us;
        }
    }

    /// Forget everything (no beat source at all).
    pub fn clear(&mut self) {
        *self = Renderer::new();
    }

    /// The outputs at mesh time `t`.
    pub fn out(&self, t: i64) -> Option<BeatOut> {
        let s = self.active(t)?;
        let ph = self.phase(t)?;
        let newest = self.newest_at()?;
        let age = t - newest;
        let fade = if age <= FRESH_US { 1.0 } else { 1.0 - ((age - FRESH_US) as f32 / FADE_US as f32) };
        let fade = if fade < 0.0 { 0.0 } else { fade };
        Some(BeatOut {
            bpm: 60e6 / s.seg.period_us as f32,
            phase: ph.rem_euclid(FRAC) as f32 / FRAC as f32,
            count: ph.div_euclid(FRAC) as u32,
            conf: s.seg.conf as f32 / 255.0 * fade,
            raw: ph,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(at: i64, phase: i64, period_us: u32) -> Seg {
        Seg { at, phase, period_us, conf: 200 }
    }

    #[test]
    fn same_segments_same_output_and_blends_are_monotonic() {
        let mut a = Renderer::new();
        let mut b = Renderer::new();
        let s1 = seg(0, 0, 500_000);
        a.push(0, s1, 1, 1);
        b.push(0, s1, 1, 1);
        // b misses seq 2 (a slower clock from 250 ms); both get seq 3 at 500 ms.
        let s2 = seg(250_000, s1.phase_at(250_000), 520_000);
        a.push(100_000, s2, 1, 2);
        let s3 = seg(500_000, s2.phase_at(500_000), 480_000);
        a.push(350_000, s3, 1, 3);
        b.push(350_000, s3, 1, 3);
        let mut prev = i64::MIN;
        for t in (0..3_000_000).step_by(1000) {
            let (pa, pb) = (a.phase(t).unwrap(), b.phase(t).unwrap());
            assert!(pb >= prev, "monotonic at {t}");
            prev = pb;
            if t >= 500_000 + BLEND_MIN_US {
                assert_eq!(pa, pb, "converged at {t}");
            }
        }
        // Duplicates and old segments are refused.
        assert!(!a.push(400_000, s2, 1, 2));
    }

    #[test]
    fn fades_when_stale() {
        let mut r = Renderer::new();
        r.push(0, seg(0, 0, 500_000), 7, 1);
        assert!(r.out(500_000).unwrap().conf > 0.7);
        assert_eq!(r.out(500_000).unwrap().count, 1);
        assert!(r.out(FRESH_US + FADE_US + 1).unwrap().conf == 0.0);
    }
}
