//! The brightness a lamp comes back with after a restart (#2256): the last one a user set
//! and left alone. Pure bookkeeping; the transport writes what [`KeptBrightness::due`] names
//! (the lamp: NVS, off the main loop; the host player: a file in its state directory) and
//! hands it back at the start, before the first frame.
//!
//! What counts is decided by who calls [`KeptBrightness::note`]: a user's `set_brightness`
//! without `commit = false`. A schedule, a loop, a power fade and the kiosk change the output
//! brightness without one; a kiosk visitor's is not passed on.

/// A value is written once it has stood this long: one write per slider drag, and none for a
/// lamp blinking to say which one it is (an app from before `commit` can't mark that).
pub const SETTLE_MS: i64 = 5_000;

/// The dimmest level a lamp comes back at, of 255: 5 %. Below 4 % the player holds the image
/// still (pdm.h kLo), so an effect looks stuck and the lamp broken.
pub const MIN_LEVEL: u8 = 13;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeptBrightness {
    /// What is stored, of 255; 0 = nothing (never written: dark is not a level to come back at).
    stored: u8,
    /// Set by a user and not stored yet; 0 = nothing waits.
    want: u8,
    since_ms: u32,
}

/// `level` (0..=1) as stored; 0 = not one to store.
fn to_stored(level: f64) -> u8 {
    if level > 0.0 {
        ((level.min(1.0) * 255.0 + 0.5) as u8).max(MIN_LEVEL)
    } else {
        0 // (also NaN)
    }
}

impl KeptBrightness {
    pub const NEW: Self = KeptBrightness { stored: 0, want: 0, since_ms: 0 };

    /// The stored value at the start: the level to show (0..=1), None = nothing usable.
    pub fn restore(&mut self, stored: u8) -> Option<f64> {
        *self = Self::NEW;
        (stored >= MIN_LEVEL).then(|| {
            self.stored = stored;
            f64::from(stored) / 255.0
        })
    }

    /// A user set `level`. Dark is never stored, and drops what hadn't settled yet: the dim
    /// end of a drag down to 0 is not where the lamp was left.
    pub fn note(&mut self, level: f64, now_ms: i64) {
        let v = to_stored(level);
        self.want = if v == self.stored { 0 } else { v };
        self.since_ms = now_ms as u32;
    }

    /// The value to write now, if one has settled. Stays due until [`Self::wrote`].
    pub fn due(&self, now_ms: i64) -> Option<u8> {
        (self.want != 0 && i64::from((now_ms as u32).wrapping_sub(self.since_ms)) >= SETTLE_MS).then_some(self.want)
    }

    pub fn wrote(&mut self, v: u8) {
        self.stored = v;
        if self.want == v {
            self.want = 0;
        }
    }

    /// Whether `level` is the user's own (else it is only for now: a fade, a blink).
    pub fn is_users(&self, level: f64) -> bool {
        let v = to_stored(level);
        v != 0 && v == if self.want != 0 { self.want } else { self.stored }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_stored_level_comes_back_exactly() {
        for v in MIN_LEVEL..=255 {
            let level = KeptBrightness::NEW.restore(v).unwrap();
            assert_eq!(to_stored(f64::from(level as f32)), v);
        }
        // Nothing stored, or nothing this firmware writes: the start goes on as before.
        for v in 0..MIN_LEVEL {
            assert_eq!(KeptBrightness::NEW.restore(v), None);
        }
    }

    #[test]
    fn dark_and_nonsense_are_never_stored() {
        let mut k = KeptBrightness::NEW;
        for level in [0.0, -1.0, f64::NAN, f64::NEG_INFINITY] {
            k.note(level, 0);
            assert_eq!(k.due(1_000_000), None, "{level}");
        }
        k.note(0.01, 0);
        assert_eq!(k.due(SETTLE_MS), Some(MIN_LEVEL));
        k.note(7.0, 0);
        assert_eq!(k.due(SETTLE_MS), Some(255));
    }

    #[test]
    fn the_clock_may_wrap() {
        let mut k = KeptBrightness::NEW;
        let t = i64::from(u32::MAX) - 1_000;
        k.note(0.5, t);
        assert_eq!(k.due(t + SETTLE_MS - 1), None);
        assert_eq!(k.due(t + SETTLE_MS), Some(128));
    }
}
