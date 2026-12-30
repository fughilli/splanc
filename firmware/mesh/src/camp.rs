//! Mesh-only ("camp") members (docs/design/mesh-discovery-invite.md §18).
//!
//! A camped member never associates with an AP: its radio sits on the mesh channel. It
//! follows our mesh's adverts when they announce another channel, and when it hears no
//! frame of its mesh for [`CAMP_LOST_US`] of listening it sweeps the 2.4 GHz channels for
//! it: first [`HOME_DWELL_US`] more on home (two advert periods: one missed advert is not a
//! lost mesh), then [`SWEEP_DWELL_US`] on each other channel (adverts are 1 s), 1/6/11 first.
//! The first advert of its mesh ends the sweep: that channel becomes home (the caller
//! persists it).
//!
//! Only time the radio listens counts (train 1227-485 mesh_invite: a camped member's own
//! Bluetooth connects kept it deaf for 7 s, it swept off the mesh's channel, and the sweep
//! cost every control for the rest of the phase): while this lamp's own Bluetooth connect
//! is pending the lost clock stands still, and a sweep's dwell starts again after it.

/// No frame of our mesh this long: the mesh moved (or this lamp did): sweep.
pub const CAMP_LOST_US: i64 = 8_000_000;
/// Dwell per channel while sweeping (just over one advert period).
pub const SWEEP_DWELL_US: i64 = 1_100_000;
/// A sweep's first dwell, on home itself (two advert periods).
pub const HOME_DWELL_US: i64 = 2 * SWEEP_DWELL_US;
/// Sweep order after home: the non-overlapping channels first (home skipped).
pub const SWEEP_ORDER: [u8; 13] = [1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13];

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CampStats {
    /// Sweeps started (the mesh was lost).
    pub sweeps: u16,
    /// Sweeps that found the mesh.
    pub found: u16,
    /// Moves to the channel our mesh's adverts announce.
    pub followed: u16,
    /// Channels dwelt on while sweeping.
    pub dwells: u16,
}

/// No time yet ([`Camp`]'s packed `Option<i64>`s: this state lives in MESH ON's block,
/// mesh_ffi.rs BLOCK_MAX).
const NEVER: i64 = i64::MIN;
/// Not sweeping.
const NO_SWEEP: u8 = u8::MAX;
/// Sweeping: the first dwell, on home.
const HOME_SWEEP: u8 = u8::MAX - 1;

#[derive(Clone, Copy, Debug)]
pub struct Camp {
    /// When camping (re)started ([`NEVER`]: not yet): the lost clock runs from here until a
    /// frame is heard.
    started_us: i64,
    /// Sweeping: when this dwell began. Not sweeping: the previous pass ([`NEVER`]: none).
    since_us: i64,
    pub stats: CampStats,
    /// Sweeping: the index into [`SWEEP_ORDER`] ([`HOME_SWEEP`]: on home first; [`NO_SWEEP`]:
    /// not sweeping).
    sweep_i: u8,
}

impl Default for Camp {
    fn default() -> Camp {
        Camp { started_us: NEVER, since_us: NEVER, stats: CampStats::default(), sweep_i: NO_SWEEP }
    }
}

/// What [`Camp::step`] wants.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CampStep {
    /// Tune the radio here.
    pub channel: u8,
    /// The mesh is on this channel now: the new home (persist it).
    pub home: Option<u8>,
}

fn valid(ch: u8) -> bool {
    (1..=13).contains(&ch)
}

impl Camp {
    /// Camping stopped (not a member, or camp turned off): forget the sweep.
    pub fn reset(&mut self) {
        self.started_us = NEVER;
        self.since_us = NEVER;
        self.sweep_i = NO_SWEEP;
    }

    pub fn sweeping(&self) -> bool {
        self.sweep_i != NO_SWEEP
    }

    fn set_sweep(&mut self, s: Option<(usize, i64)>) {
        match s {
            Some((i, t)) => {
                self.sweep_i = i as u8;
                self.since_us = t;
            }
            None => {
                self.sweep_i = NO_SWEEP;
                self.since_us = NEVER;
            }
        }
    }

    /// The next channel of the sweep after index `i` (or after home: `None`), skipping home.
    fn next(home: u8, i: Option<usize>) -> usize {
        let mut j = i.map_or(0, |i| (i + 1) % SWEEP_ORDER.len());
        for _ in 0..SWEEP_ORDER.len() {
            if SWEEP_ORDER[j] != home {
                return j;
            }
            j = (j + 1) % SWEEP_ORDER.len();
        }
        j
    }

    /// One pass. `home`: the persisted mesh channel; `heard_us`: the newest frame or advert
    /// of our mesh (any channel the radio was on); `announced`: the channel the freshest
    /// advert announces; `listening`: the radio listens on its channel this pass (false while
    /// this lamp's own Bluetooth connect holds it).
    pub fn step(&mut self, now_us: i64, home: u8, heard_us: Option<i64>, announced: Option<u8>, listening: bool) -> CampStep {
        if self.started_us == NEVER {
            self.started_us = now_us;
        }
        if self.sweeping() {
            let since = self.since_us;
            let on = if self.sweep_i == HOME_SWEEP { home } else { SWEEP_ORDER[self.sweep_i as usize] };
            if heard_us.is_some_and(|t| t >= since) {
                // Found on the channel the radio is on (or the one its adverts announce).
                let ch = announced.filter(|&a| valid(a)).unwrap_or(on);
                self.set_sweep(None);
                self.started_us = now_us;
                self.stats.found = self.stats.found.saturating_add(1);
                return CampStep { channel: ch, home: (ch != home).then_some(ch) };
            }
            if !listening {
                // Deaf to this channel: its dwell starts again once the radio listens.
                self.since_us = now_us;
                return CampStep { channel: on, home: None };
            }
            let dwell = if self.sweep_i == HOME_SWEEP { HOME_DWELL_US } else { SWEEP_DWELL_US };
            if now_us - since >= dwell {
                let i = Self::next(home, (self.sweep_i != HOME_SWEEP).then_some(self.sweep_i as usize));
                self.set_sweep(Some((i, now_us)));
                self.stats.dwells = self.stats.dwells.saturating_add(1);
                return CampStep { channel: SWEEP_ORDER[i], home: None };
            }
            return CampStep { channel: on, home: None };
        }
        // Not sweeping: `since_us` is the previous pass. A pass the radio did not listen
        // does not count toward the lost clock.
        let prev = self.since_us;
        self.since_us = now_us;
        let last = heard_us.map_or(self.started_us, |t| t.max(self.started_us));
        if !listening && prev != NEVER && now_us > prev {
            self.started_us = (last + (now_us - prev)).min(now_us);
        }
        let last = heard_us.map_or(self.started_us, |t| t.max(self.started_us));
        if now_us - last >= CAMP_LOST_US {
            // Lost: sweep, home first (one missed advert is not a lost mesh).
            self.sweep_i = HOME_SWEEP;
            self.since_us = now_us;
            self.stats.sweeps = self.stats.sweeps.saturating_add(1);
            self.stats.dwells = self.stats.dwells.saturating_add(1);
            return CampStep { channel: home, home: None };
        }
        match announced {
            Some(a) if valid(a) && a != home && heard_us.is_some_and(|t| now_us - t < CAMP_LOST_US) => {
                self.stats.followed = self.stats.followed.saturating_add(1);
                CampStep { channel: a, home: Some(a) }
            }
            _ => CampStep { channel: home, home: None },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_home_while_the_mesh_is_heard() {
        let mut c = Camp::default();
        for t in (0..20_000_000).step_by(500_000) {
            assert_eq!(c.step(t, 6, Some(t), Some(6), true), CampStep { channel: 6, home: None });
        }
        assert_eq!(c.stats, CampStats::default());
    }

    #[test]
    fn follows_the_channel_its_adverts_announce() {
        let mut c = Camp::default();
        assert_eq!(c.step(0, 1, Some(0), Some(11), true), CampStep { channel: 11, home: Some(11) });
        assert_eq!(c.step(100, 11, Some(100), Some(11), true), CampStep { channel: 11, home: None });
        assert_eq!(c.stats.followed, 1);
        // A stale advert never moves it.
        let mut d = Camp::default();
        assert_eq!(d.step(CAMP_LOST_US - 1, 1, Some(-1), Some(11), true).home, None);
    }

    #[test]
    fn sweeps_when_lost_home_first_and_adopts_the_channel_it_finds() {
        let mut c = Camp::default();
        assert_eq!(c.step(0, 1, None, None, true).channel, 1);
        // Nothing heard for CAMP_LOST_US: the sweep starts with two advert periods on home.
        assert_eq!(c.step(CAMP_LOST_US, 1, None, None, true), CampStep { channel: 1, home: None });
        assert!(c.sweeping());
        assert_eq!(c.step(CAMP_LOST_US + HOME_DWELL_US - 1, 1, None, None, true).channel, 1);
        let t1 = CAMP_LOST_US + HOME_DWELL_US;
        assert_eq!(c.step(t1, 1, None, None, true).channel, 6, "then the others, home skipped");
        let t2 = t1 + SWEEP_DWELL_US;
        assert_eq!(c.step(t2, 1, None, None, true).channel, 11);
        // An advert of our mesh heard on 11: home is 11.
        assert_eq!(c.step(t2 + 300_000, 1, Some(t2 + 200_000), Some(11), true), CampStep { channel: 11, home: Some(11) });
        assert!(!c.sweeping());
        assert_eq!((c.stats.sweeps, c.stats.found), (1, 1));
        // A frame heard before the dwell began does not count as found.
        let mut d = Camp::default();
        d.step(0, 1, None, None, true);
        d.step(CAMP_LOST_US, 1, Some(0), None, true);
        assert!(d.sweeping());
        assert_eq!(d.step(CAMP_LOST_US + 1, 1, Some(0), None, true).home, None);
    }

    #[test]
    fn a_wrong_guess_costs_only_the_home_dwell() {
        // Lost by mistake: the mesh is still on home and answers within the home dwell.
        let mut c = Camp::default();
        c.step(0, 11, Some(0), Some(11), true);
        assert_eq!(c.step(CAMP_LOST_US, 11, Some(0), Some(11), true).channel, 11);
        let t = CAMP_LOST_US + SWEEP_DWELL_US + 100_000; // one advert missed, the next heard
        assert_eq!(c.step(t, 11, Some(t - 50_000), Some(11), true), CampStep { channel: 11, home: None });
        assert!(!c.sweeping());
        assert_eq!((c.stats.sweeps, c.stats.found, c.stats.dwells), (1, 1, 1), "never left home");
    }

    #[test]
    fn the_sweep_visits_every_channel_and_wraps() {
        let mut c = Camp::default();
        c.step(0, 1, None, None, true);
        let mut t = CAMP_LOST_US;
        let mut seen = std::vec::Vec::new();
        seen.push(c.step(t, 1, None, None, true).channel);
        t += HOME_DWELL_US;
        seen.push(c.step(t, 1, None, None, true).channel);
        for _ in 0..12 {
            t += SWEEP_DWELL_US;
            seen.push(c.step(t, 1, None, None, true).channel);
        }
        let mut u = seen.clone();
        u.sort();
        u.dedup();
        assert_eq!(u, (1..=13).collect::<std::vec::Vec<u8>>());
        assert_eq!(&seen[..4], &[1, 6, 11, 2]);
        assert_eq!(seen.iter().skip(1).filter(|&&ch| ch == 1).count(), 0, "home only once per round: {seen:?}");
    }

    /// Train 1227-485 mesh_invite: a camped member's own Bluetooth connects (two, ~7 s) kept
    /// its radio deaf; the lost clock ran through them and it swept off the mesh's channel.
    #[test]
    fn its_own_bluetooth_connects_do_not_count_as_a_lost_mesh() {
        let mut c = Camp::default();
        let mut t = 0;
        while t <= 1_000_000 {
            c.step(t, 11, Some(t), Some(11), true);
            t += 100_000;
        }
        let heard = t - 100_000;
        // 7 s deaf in its own connects, then 7 s of listening with nothing heard yet.
        while t < heard + 7_000_000 {
            assert_eq!(c.step(t, 11, Some(heard), Some(11), false).channel, 11);
            t += 100_000;
        }
        while t < heard + 14_000_000 {
            assert_eq!(c.step(t, 11, Some(heard), Some(11), true).channel, 11);
            assert!(!c.sweeping(), "swept at {t} µs: deaf time counted");
            t += 100_000;
        }
        // 8 s of listening without a frame: lost after all.
        while !c.sweeping() {
            c.step(t, 11, Some(heard), Some(11), true);
            t += 100_000;
        }
        assert!(t - heard >= 7_000_000 + CAMP_LOST_US && t - heard <= 7_000_000 + CAMP_LOST_US + 300_000, "{}", t - heard);
    }

    #[test]
    fn a_dwell_starts_again_after_its_own_connect() {
        let mut c = Camp::default();
        c.step(0, 1, None, None, true);
        c.step(CAMP_LOST_US, 1, None, None, true);
        let t1 = CAMP_LOST_US + HOME_DWELL_US;
        assert_eq!(c.step(t1, 1, None, None, true).channel, 6);
        // Deaf for most of the dwell on 6: it stays on 6 for a whole dwell of listening.
        assert_eq!(c.step(t1 + 1_000_000, 1, None, None, false).channel, 6);
        assert_eq!(c.step(t1 + 1_000_000 + SWEEP_DWELL_US - 1, 1, None, None, true).channel, 6);
        assert_eq!(c.step(t1 + 1_000_000 + SWEEP_DWELL_US, 1, None, None, true).channel, 11);
    }
}
