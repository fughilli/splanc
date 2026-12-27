//! Mesh-only ("camp") members (docs/design/mesh-discovery-invite.md §18).
//!
//! A camped member never associates with an AP: its radio sits on the mesh channel. It
//! follows our mesh's adverts when they announce another channel, and when it hears no
//! frame of its mesh for [`CAMP_LOST_US`] it sweeps the 2.4 GHz channels for it, dwelling
//! [`SWEEP_DWELL_US`] on each (adverts are 1 s), 1/6/11 first. The first advert of its mesh
//! ends the sweep: that channel becomes home (the caller persists it).

/// No frame of our mesh this long: the mesh moved (or this lamp did): sweep.
pub const CAMP_LOST_US: i64 = 8_000_000;
/// Dwell per channel while sweeping (just over one advert period).
pub const SWEEP_DWELL_US: i64 = 1_100_000;
/// Sweep order: the non-overlapping channels first.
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

#[derive(Clone, Copy, Debug)]
pub struct Camp {
    /// When camping (re)started ([`NEVER`]: not yet): the lost clock runs from here until a
    /// frame is heard.
    started_us: i64,
    /// Sweeping: when this dwell began.
    since_us: i64,
    pub stats: CampStats,
    /// Sweeping: the index into [`SWEEP_ORDER`] ([`NO_SWEEP`]: not sweeping).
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

    fn sweep(&self) -> Option<(usize, i64)> {
        self.sweeping().then_some((self.sweep_i as usize, self.since_us))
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

    /// One pass. `home`: the persisted mesh channel; `heard_us`: the newest frame or advert
    /// of our mesh (any channel the radio was on); `announced`: the channel the freshest
    /// advert announces.
    pub fn step(&mut self, now_us: i64, home: u8, heard_us: Option<i64>, announced: Option<u8>) -> CampStep {
        if self.started_us == NEVER {
            self.started_us = now_us;
        }
        let start = self.started_us;
        if let Some((i, since)) = self.sweep() {
            if heard_us.is_some_and(|t| t >= since) {
                // Found on the channel the radio is on (or the one its adverts announce).
                let here = SWEEP_ORDER[i];
                let ch = announced.filter(|&a| valid(a)).unwrap_or(here);
                self.set_sweep(None);
                self.stats.found = self.stats.found.saturating_add(1);
                return CampStep { channel: ch, home: (ch != home).then_some(ch) };
            }
            if now_us - since >= SWEEP_DWELL_US {
                let i = (i + 1) % SWEEP_ORDER.len();
                self.set_sweep(Some((i, now_us)));
                self.stats.dwells = self.stats.dwells.saturating_add(1);
                return CampStep { channel: SWEEP_ORDER[i], home: None };
            }
            return CampStep { channel: SWEEP_ORDER[i], home: None };
        }
        let last = heard_us.map_or(start, |t| t.max(start));
        if now_us - last >= CAMP_LOST_US {
            // Lost: sweep, starting with the first channel that is not home.
            let i = SWEEP_ORDER.iter().position(|&c| c != home).unwrap_or(0);
            self.set_sweep(Some((i, now_us)));
            self.stats.sweeps = self.stats.sweeps.saturating_add(1);
            self.stats.dwells = self.stats.dwells.saturating_add(1);
            return CampStep { channel: SWEEP_ORDER[i], home: None };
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
            assert_eq!(c.step(t, 6, Some(t), Some(6)), CampStep { channel: 6, home: None });
        }
        assert_eq!(c.stats, CampStats::default());
    }

    #[test]
    fn follows_the_channel_its_adverts_announce() {
        let mut c = Camp::default();
        assert_eq!(c.step(0, 1, Some(0), Some(11)), CampStep { channel: 11, home: Some(11) });
        assert_eq!(c.step(100, 11, Some(100), Some(11)), CampStep { channel: 11, home: None });
        assert_eq!(c.stats.followed, 1);
        // A stale advert never moves it.
        let mut d = Camp::default();
        assert_eq!(d.step(CAMP_LOST_US - 1, 1, Some(-1), Some(11)).home, None);
    }

    #[test]
    fn sweeps_when_lost_and_adopts_the_channel_it_finds() {
        let mut c = Camp::default();
        // Boot: nothing heard for CAMP_LOST_US: the sweep starts (not on home, 1).
        assert_eq!(c.step(0, 1, None, None).channel, 1);
        let s = c.step(CAMP_LOST_US, 1, None, None);
        assert_eq!(s, CampStep { channel: 6, home: None });
        assert!(c.sweeping());
        let t1 = CAMP_LOST_US + SWEEP_DWELL_US;
        assert_eq!(c.step(t1, 1, None, None).channel, 11);
        // An advert of our mesh heard on 11: home is 11.
        assert_eq!(c.step(t1 + 300_000, 1, Some(t1 + 200_000), Some(11)), CampStep { channel: 11, home: Some(11) });
        assert!(!c.sweeping());
        assert_eq!((c.stats.sweeps, c.stats.found), (1, 1));
        // A frame heard before the dwell began does not count as found.
        let mut d = Camp::default();
        d.step(0, 1, None, None);
        d.step(CAMP_LOST_US, 1, Some(0), None);
        assert!(d.sweeping());
        assert_eq!(d.step(CAMP_LOST_US + 1, 1, Some(0), None).home, None);
    }

    #[test]
    fn the_sweep_visits_every_channel_and_wraps() {
        let mut c = Camp::default();
        c.step(0, 1, None, None);
        let mut t = CAMP_LOST_US;
        let mut seen = std::vec::Vec::new();
        seen.push(c.step(t, 1, None, None).channel);
        for _ in 0..13 {
            t += SWEEP_DWELL_US;
            seen.push(c.step(t, 1, None, None).channel);
        }
        let mut u = seen.clone();
        u.sort();
        u.dedup();
        assert_eq!(u, (1..=13).collect::<std::vec::Vec<u8>>());
        assert_eq!(&seen[..3], &[6, 11, 2]);
    }
}
