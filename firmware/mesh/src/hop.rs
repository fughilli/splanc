//! TEST ONLY (branch lab/mini-field): a timed walk of the ranging over channels 1, 6 and 11.
//!
//! Every lamp works the timetable out from mesh time, so nobody has to be told about a single
//! hop: 300 ms on the home channel, 100 ms on the next of the three, and so on until the end.
//! Outside the 100 ms, after the end, and without a plan the answer is always "home". A plan
//! rides on the ranging probes, so a lamp that missed the start joins from the next one it hears.

/// Channels allowed everywhere. A walk with channel responses takes all of 1 to 11 instead:
/// neighbours share carriers, which joins them to one wide band.
pub const CHANNELS: [u8; 3] = [1, 6, 11];
pub const HOME_MS: u32 = 300;
pub const AWAY_MS: u32 = 100;
/// The longest walk.
pub const MAX_MS: u32 = 600_000;
/// Room at both ends of a visit in which nothing is sent: clocks and retuning differ a little.
pub const EDGE_MS: u32 = 8;
/// A plan may start this far ahead, and is passed on at least this long (a stop is a plan
/// without length, and must get around too).
pub const SPREAD_MS: u32 = 10_000;

/// Mesh time in ms, wrapping. `len_ms` 0: a stop.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Plan {
    pub start_ms: u32,
    pub len_ms: u32,
    /// Every lamp also streams the channel response of what it hears on a visit.
    pub csi: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Visit {
    pub n: u32,
    pub ch: u8,
    pub into_ms: u32,
}

impl Visit {
    /// Far enough from both ends to send.
    pub fn open(&self) -> bool {
        (EDGE_MS..AWAY_MS - EDGE_MS).contains(&self.into_ms)
    }
}

impl Plan {
    /// Since the start (negative before it).
    fn since(&self, now_ms: u32) -> i32 {
        now_ms.wrapping_sub(self.start_ms) as i32
    }

    /// Could a lamp have made this plan just now or during its own length?
    pub fn valid(&self, now_ms: u32) -> bool {
        let t = self.since(now_ms);
        self.len_ms <= MAX_MS && t >= -(SPREAD_MS as i32) && t < (self.len_ms.max(SPREAD_MS)) as i32
    }

    pub fn newer_than(&self, other: &Plan) -> bool {
        self.start_ms.wrapping_sub(other.start_ms) as i32 > 0
    }

    /// The channel of visit `n`.
    pub fn channel(&self, n: u32) -> u8 {
        if self.csi {
            1 + (n % 11) as u8
        } else {
            CHANNELS[n as usize % CHANNELS.len()]
        }
    }

    /// Where to be: None is home.
    pub fn at(&self, now_ms: u32) -> Option<Visit> {
        let t = self.since(now_ms);
        if t < 0 || self.len_ms > MAX_MS || t as u32 >= self.len_ms {
            return None;
        }
        let (n, into) = (t as u32 / (HOME_MS + AWAY_MS), t as u32 % (HOME_MS + AWAY_MS));
        (into >= HOME_MS).then(|| Visit { n, ch: self.channel(n), into_ms: into - HOME_MS })
    }

    pub fn visits(&self) -> u32 {
        self.len_ms / (HOME_MS + AWAY_MS)
    }

    pub fn to_bytes(&self) -> [u8; 8] {
        let mut b = [0u8; 8];
        b[..4].copy_from_slice(&self.start_ms.to_be_bytes());
        b[4..].copy_from_slice(&(self.len_ms | (self.csi as u32) << 31).to_be_bytes());
        b
    }

    pub fn from_bytes(b: &[u8]) -> Option<Plan> {
        let w = |i: usize| b.get(i..i + 4).map(|x| u32::from_be_bytes([x[0], x[1], x[2], x[3]]));
        let l = w(4)?;
        Some(Plan { start_ms: w(0)?, len_ms: l & !(1 << 31), csi: l >> 31 != 0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_the_three_channels_and_is_home_between_them() {
        // Across the wrap of the clock.
        let p = Plan { start_ms: u32::MAX - 700, len_ms: 60_000, csi: false };
        let (mut away, mut seen) = (0u32, vec![]);
        for t in 0..60_000u32 {
            if let Some(v) = p.at(p.start_ms.wrapping_add(t)) {
                away += 1;
                assert_eq!(v.n, t / 400);
                if v.into_ms == 0 {
                    seen.push(v.ch);
                }
            }
        }
        assert_eq!(away, 15_000);
        assert_eq!(seen.len() as u32, p.visits());
        assert_eq!(&seen[..6], &[1, 6, 11, 1, 6, 11]);
    }

    #[test]
    fn with_responses_it_takes_every_channel_up_to_11() {
        let p = Plan { start_ms: 0, len_ms: 600_000, csi: true };
        let seen: Vec<u8> = (0..p.visits()).map(|n| p.at(n * 400 + 300).unwrap().ch).collect();
        assert_eq!(&seen[..12], &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 1]);
        assert!(seen.iter().all(|c| (1..=11).contains(c)));
    }

    #[test]
    fn home_before_the_start_after_the_end_and_for_a_bad_plan() {
        let p = Plan { start_ms: 5_000, len_ms: 4_000, csi: false };
        assert!((0..5_300).all(|t| p.at(t).is_none()));
        assert!((9_000..700_000).all(|t| p.at(t).is_none()));
        assert!(p.at(8_999).is_some());
        let long = Plan { len_ms: MAX_MS + 1, ..p };
        assert!((0..700_000).all(|t| long.at(t).is_none()) && !long.valid(5_000));
        assert!((0..700_000).all(|t| Plan { len_ms: 0, ..p }.at(t).is_none()));
    }

    #[test]
    fn only_a_current_plan_is_taken_over() {
        let p = Plan { start_ms: 100_000, len_ms: 60_000, csi: true };
        assert!(p.valid(95_000) && p.valid(159_999) && !p.valid(160_000) && !p.valid(80_000));
        let stop = Plan { start_ms: 120_000, len_ms: 0, csi: false };
        assert!(stop.newer_than(&p) && stop.valid(125_000) && !stop.valid(131_000) && !p.newer_than(&stop));
        assert_eq!(Plan::from_bytes(&p.to_bytes()), Some(p));
        assert_eq!(Plan::from_bytes(&[0; 7]), None);
    }
}
