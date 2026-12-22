//! The beat clock every fixture renders: piecewise-constant-tempo segments on mesh time,
//! and the conductor that turns a tracker's (jittery) estimates into them.
//!
//! A [`Seg`] says "at mesh time `at` the beat phase is `phase`, and it advances one beat
//! per `period_us`". The conductor emits one every [`SEG_EVERY_US`] (250 ms), `LEAD_US`
//! (150 ms, the mesh's one-or-two-hop `apply_at` lead, mesh.md §6.3) in the future, and
//! makes each new segment start exactly where the previous one is at that instant: the
//! phase is continuous by construction and the counter never runs backwards. Tracker
//! corrections become small tempo changes (a phase-locked loop on the broadcast clock,
//! correcting ~25 % of the phase error per segment), never jumps.
//!
//! The phase is fixed point, [`FRAC`] per beat, and every member evaluates it with the
//! same integer arithmetic ([`Seg::phase_at`]): members holding the same segments render
//! the same phase to the microsecond, whatever their render rate.

use crate::fmath::clamp;
use crate::tracker::Estimate;

/// Phase units per beat.
pub const FRAC: i64 = 1 << 16;
/// A new segment every 250 ms (4 Hz)...
pub const SEG_EVERY_US: i64 = 250_000;
/// ...taking effect 150 ms after it is made (mesh.md §6.3's lead for one or two hops).
pub const LEAD_US: i64 = 150_000;
/// Estimates below this confidence do not steer the clock (it freewheels).
pub const STEER_CONF: f32 = 0.08;
/// The integral gain (per segment) and the tempo bias it may learn.
const KI: f32 = 0.05;
const INTEG_MAX: f32 = 0.08;
/// Tempo range the clock may run at (µs per beat): 40..240 BPM.
pub const PERIOD_MIN_US: u32 = 250_000;
pub const PERIOD_MAX_US: u32 = 1_500_000;

/// One segment of the beat clock. Plain integers: zeroed means "none" (`period_us == 0`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Seg {
    /// Mesh µs at which this segment starts.
    pub at: i64,
    /// Beat phase at `at`, in 1/[`FRAC`] beats (the integer part is the beat counter).
    pub phase: i64,
    /// µs per beat.
    pub period_us: u32,
    /// The steering estimate's confidence, 0..=255.
    pub conf: u8,
}

impl Seg {
    pub fn is_some(&self) -> bool {
        self.period_us != 0
    }

    /// The phase at mesh time `t` (also before `at`: extrapolated backwards).
    pub fn phase_at(&self, t: i64) -> i64 {
        if self.period_us == 0 {
            return self.phase;
        }
        self.phase + ((t - self.at) * FRAC).div_euclid(self.period_us as i64)
    }

    /// Phase units per µs, as f32 (for blend durations).
    pub fn rate(&self) -> f32 {
        FRAC as f32 / self.period_us as f32
    }
}

/// Zeroed is a valid, empty conductor.
#[derive(Clone, Copy, Debug, Default)]
pub struct Conductor {
    last: Seg,
    next_at: i64,
    /// The loop's integral term: a tempo correction (fraction) that absorbs a steady
    /// tempo bias (a DJ's ramp, a tracker whose tempo lags), so the phase error goes to 0.
    integ: f32,
}

impl Conductor {
    pub const fn new() -> Conductor {
        Conductor { last: Seg { at: 0, phase: 0, period_us: 0, conf: 0 }, next_at: 0, integ: 0.0 }
    }

    /// Continue from `s`: a node joining a group adopts its neighbour's clock and starts
    /// exactly where the room's clock is.
    pub fn seed(&mut self, s: Seg) {
        self.last = s;
        self.integ = 0.0;
    }

    /// A segment is due at `now` (callers compute the steering target only then).
    pub fn due(&self, now: i64) -> bool {
        now >= self.next_at
    }

    /// Move the beat counter forward by `n` beats (the max-consensus on the counter, node.rs);
    /// the phase within the beat is untouched.
    pub fn advance_beats(&mut self, n: i64) {
        if self.last.is_some() {
            self.last.phase += n * FRAC;
        }
    }

    /// The node's mesh clock stepped by `delta_us`: keep the clock where it is in local time.
    pub fn clock_step(&mut self, delta_us: i64) {
        if self.last.is_some() {
            self.last.at += delta_us;
        }
        self.next_at += delta_us;
    }

    pub fn last(&self) -> Option<Seg> {
        self.last.is_some().then_some(self.last)
    }

    /// Emit the next segment when one is due (every [`SEG_EVERY_US`]).
    pub fn step(&mut self, now: i64, est: Option<Estimate>) -> Option<Seg> {
        if now < self.next_at {
            return None;
        }
        self.next_at = now + SEG_EVERY_US;
        let at = now + LEAD_US;
        let est = est.filter(|e| e.conf >= STEER_CONF && e.period_us > 0.0);
        let seg = match (self.last(), est) {
            (None, None) => return None,
            // The first segment: start on the estimate's phase, counter 0.
            (None, Some(e)) => {
                let x = (at - e.beat_us) as f32 / e.period_us;
                let f = x - crate::fmath::floor(x);
                Seg { at, phase: (f * FRAC as f32) as i64, period_us: period(e.period_us), conf: conf_u8(e.conf) }
            }
            // Freewheel: same tempo; the confidence decays.
            (Some(l), None) => Seg { at, phase: l.phase_at(at), period_us: l.period_us, conf: (l.conf as u32 * 7 / 8) as u8 },
            (Some(l), Some(e)) => {
                let cur = l.phase_at(at);
                let x = (at - e.beat_us) as f32 / e.period_us;
                let tf = x - crate::fmath::floor(x);
                let cf = (cur.rem_euclid(FRAC)) as f32 / FRAC as f32;
                let mut err = tf - cf;
                if err >= 0.5 {
                    err -= 1.0;
                } else if err < -0.5 {
                    err += 1.0;
                }
                // Absorb the phase error over ~2 beats (1 beat while acquiring), within a
                // tempo deviation of 12 % (50 % while acquiring).
                // A PI loop on the phase: the proportional part absorbs a phase error over
                // ~2 beats (1 while acquiring); the integral part learns a tempo bias.
                // Per segment (~0.4 beat) the loop is z² − 1.8z + 0.82: |z| = 0.91, damped.
                let acquiring = e.conf < 0.3 || l.conf < 64;
                let (horizon, dmax) = if acquiring { (1.0, 0.5) } else { (2.0, 0.12) };
                if acquiring {
                    self.integ = 0.0;
                } else {
                    self.integ = clamp(self.integ + KI * err, -INTEG_MAX, INTEG_MAX);
                }
                let mult = 1.0 + clamp(err / horizon + self.integ, -dmax, dmax);
                Seg { at, phase: cur, period_us: period(e.period_us / mult), conf: conf_u8(e.conf) }
            }
        };
        self.last = seg;
        Some(seg)
    }
}

fn period(p: f32) -> u32 {
    clamp(p, PERIOD_MIN_US as f32, PERIOD_MAX_US as f32) as u32
}

fn conf_u8(c: f32) -> u8 {
    (clamp(c, 0.0, 1.0) * 255.0 + 0.5) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn continuous_and_converges() {
        let mut c = Conductor::new();
        // Truth: 120 BPM, beats at 0.1 s + k * 0.5 s. The first estimate is 40 % off phase.
        let truth = Estimate { period_us: 500_000.0, beat_us: 100_000, conf: 0.9 };
        let mut prev: Option<Seg> = None;
        let mut t = 0;
        let mut last_err = 1.0;
        while t < 20_000_000 {
            let est = if t < 2_000_000 { Estimate { beat_us: 300_000, ..truth } } else { truth };
            if let Some(s) = c.step(t, Some(est)) {
                if let Some(p) = prev {
                    assert_eq!(p.phase_at(s.at), s.phase, "continuity");
                }
                let x = (s.at - 100_000) as f64 / 500_000.0;
                let ph = s.phase as f64 / FRAC as f64;
                let mut e = (x - ph).rem_euclid(1.0);
                if e > 0.5 {
                    e -= 1.0;
                }
                last_err = e.abs();
                prev = Some(s);
            }
            t += 10_000;
        }
        assert!(last_err < 0.01, "phase error {last_err} beats");
    }
}
