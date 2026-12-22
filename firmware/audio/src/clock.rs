//! The capture clock: which local µs (esp_timer) each captured sample belongs to.
//!
//! The I2S clock is derived from the same crystal as esp_timer, so sample index
//! and time advance in a fixed ratio (the nominal rate; the divider's fractional
//! error is the only skew, and the window below absorbs it). The capture task
//! stamps each DMA buffer when its read RETURNS: that is at or after the
//! buffer's last sample was clocked in, never before. So
//! `offset = t_read − index·1e6/rate` is an upper bound on the true offset, and
//! the smallest offset over a recent window is the best estimate (the min-RTT
//! idea): reads the task got to late only raise it, and are ignored.
//!
//! A lost DMA buffer (the queue overflowed) makes the task's index fall behind
//! the hardware's, which raises every later offset by the lost time; the window
//! forgets the old minimum within [`WINDOW_US`] (and [`CaptureClock::reset`] at
//! once when the driver reports the overflow).

/// Each half of the sliding minimum spans this long.
pub const WINDOW_US: i64 = 1_000_000;

#[derive(Clone, Copy)]
pub struct CaptureClock {
    rate_hz: u32,
    /// Min offset in the current and the previous window; i64::MAX = none.
    cur: i64,
    prev: i64,
    cur_since: i64,
    have: bool,
    pub observations: u32,
}

impl CaptureClock {
    pub const fn new(rate_hz: u32) -> Self {
        CaptureClock { rate_hz, cur: i64::MAX, prev: i64::MAX, cur_since: 0, have: false, observations: 0 }
    }

    /// Nominal µs of `idx` samples.
    #[inline]
    pub fn idx_us(&self, idx: u64) -> i64 {
        (idx.saturating_mul(1_000_000) / self.rate_hz as u64) as i64
    }

    /// `end_idx` samples have been captured in all, the last one no later than `t_us`.
    pub fn observe(&mut self, end_idx: u64, t_us: i64) {
        let off = t_us - self.idx_us(end_idx);
        self.observations = self.observations.wrapping_add(1);
        if !self.have {
            self.have = true;
            self.cur = off;
            self.prev = i64::MAX;
            self.cur_since = t_us;
            return;
        }
        if t_us - self.cur_since >= WINDOW_US {
            self.prev = self.cur;
            self.cur = off;
            self.cur_since = t_us;
        } else if off < self.cur {
            self.cur = off;
        }
    }

    /// Forget everything (the driver dropped samples).
    pub fn reset(&mut self) {
        self.have = false;
        self.cur = i64::MAX;
        self.prev = i64::MAX;
    }

    /// The local µs at which sample `idx` (0-based) had been captured, once observed.
    pub fn time_of(&self, idx: u64) -> Option<i64> {
        if !self.have {
            return None;
        }
        Some(self.idx_us(idx + 1) + self.cur.min(self.prev))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn min_filter_rejects_late_reads() {
        let mut c = CaptureClock::new(32_000);
        let true_off = 5_000_000i64;
        let mut seed = 7u32;
        for k in 1..500u64 {
            let idx = k * 160;
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            // 30 µs wake-up plus up to 3 ms of scheduling delay, sometimes none.
            let late = if k % 7 == 0 { 0 } else { (seed >> 20) as i64 % 3000 };
            c.observe(idx, true_off + c.idx_us(idx) + 30 + late);
        }
        let t = c.time_of(1000).unwrap();
        assert!((t - (true_off + c.idx_us(1001) + 30)).abs() <= 1, "{t}");
    }

    #[test]
    fn a_dropped_buffer_is_forgotten_within_two_windows() {
        let mut c = CaptureClock::new(16_000);
        for k in 1..100u64 {
            c.observe(k * 160, 1000 + c.idx_us(k * 160));
        }
        // 10 ms lost: the hardware is 160 samples ahead of our count from here on.
        let mut last = 0;
        for k in 100..400u64 {
            let t = 1000 + c.idx_us(k * 160 + 160);
            c.observe(k * 160, t);
            last = k;
        }
        let want = 1000 + c.idx_us(last * 160 + 160);
        assert_eq!(c.time_of(last * 160 - 1).unwrap(), want);
    }
}
