//! Adaptive per-link TX power (owner decision D-906, docs/design/mesh-discovery-invite.md
//! §4.6): each Wi-Fi neighbour gets the lowest mesh TX power that holds the delivery target,
//! found from that link's own ACKs and RSSI.
//!
//! Why not just "full power": some C6 radios lose 11–16 % of mesh frames at the top power
//! code (0x14) and almost none at 0x12 and below. Delivery is not monotonic in power, so
//! this is not a "step up while losing" loop. It keeps a small per-level delivery estimate
//! and moves to the lowest level known to hold the target, probing unknown levels one step
//! at a time. Lower power also means less interference when lamps are dense.
//!
//! The loop is bounded:
//! - one decision per window of [`WINDOW`] unicast attempts to that neighbour;
//! - at most one level per decision, always inside `[min, max]`;
//! - a level that missed the target is not retried for [`RETRY_WINDOWS`] windows (estimates
//!   go stale and are forgotten, so a link that changed is re-learned);
//! - no estimate or no traffic: the link stays where it is.
//!
//! Scope: only the mesh's own frames (`ns_mac_send_p2p`). The station link to the AP, and so
//! the gateway's link to the phone, keeps the netstack's power. Broadcasts go at the highest
//! level any live neighbour needs ([`broadcast_level`]).

/// Unicast attempts per decision.
pub const WINDOW: u8 = 16;
/// The delivery target, per cent of first and retried attempts ACKed. 90 % per attempt is a
/// frame loss of 1e-4 with 4 tries. Measured on rig-2 (T7, 2026-12-20): healthy links sit at
/// 95-96 % per attempt at every level, a power-independent floor, so a 95 % target would chase
/// window noise (one window is 16 attempts: 15/16 = 93.75 %).
pub const TARGET_PCT: u8 = 90;
/// Windows before a level that missed the target may be probed again, and before any
/// estimate is forgotten.
pub const RETRY_WINDOWS: u8 = 32;
/// Above this average RSSI (dBm) the link has room to step down; below
/// [`RSSI_FLOOR_DBM`] it never steps down.
pub const RSSI_ROOM_DBM: i8 = -65;
pub const RSSI_FLOOR_DBM: i8 = -80;
/// A strong link that misses the target keeps probing down while its level's estimate is
/// within this many points of the best level known (window noise at 16 attempts is ~6).
pub const PROBE_MARGIN: u8 = 8;
/// The ESP32 PHY power codes (0.25 dBm units) the loop works in: 0x14 is the mesh's
/// historical fixed power, 0x12 the level the lossy boards are clean at.
pub const MAX_DEFAULT: u8 = 0x14;
pub const MIN_DEFAULT: u8 = 0x08;
pub const START_DEFAULT: u8 = 0x12;
/// Levels a link keeps estimates for (`max - min + 1` at most).
pub const LEVELS: usize = 16;

const UNKNOWN: u8 = 0xFF;

/// The loop's bounds, shared by every link (console `MESH SET 4/17/18`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PowerCfg {
    /// Off: every frame at `max` (the pre-D-906 behaviour).
    pub adaptive: bool,
    pub min: u8,
    pub max: u8,
    pub start: u8,
}

impl Default for PowerCfg {
    fn default() -> PowerCfg {
        PowerCfg { adaptive: true, min: MIN_DEFAULT, max: MAX_DEFAULT, start: START_DEFAULT }
    }
}

impl PowerCfg {
    fn clamp(&self, v: u8) -> u8 {
        v.clamp(self.min, self.max.max(self.min))
    }
    fn levels(&self) -> usize {
        ((self.max.max(self.min) - self.min) as usize + 1).min(LEVELS)
    }
    fn top(&self) -> u8 {
        self.min + self.levels() as u8 - 1
    }
}

/// What the last decision did (for MESH INFO and tests).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Move {
    #[default]
    Hold,
    Down,
    Up,
    /// Jumped to the lowest level known to hold the target.
    Best,
}

/// One link's controller state (32 bytes, kept in the neighbour slot).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LinkPower {
    /// The level this link transmits at (0: not chosen yet, use `cfg.start`).
    level: u8,
    /// This window's attempts and ACKs.
    n: u8,
    ok: u8,
    /// Delivery estimate per level (per cent, [`UNKNOWN`] if none), and its age in windows.
    est: [u8; LEVELS],
    age: [u8; LEVELS],
    pub last: Move,
    /// Decisions made, and level changes.
    pub windows: u16,
    pub changes: u16,
}

impl Default for LinkPower {
    fn default() -> LinkPower {
        LinkPower { level: 0, n: 0, ok: 0, est: [UNKNOWN; LEVELS], age: [0; LEVELS], last: Move::Hold, windows: 0, changes: 0 }
    }
}

impl LinkPower {
    /// The level to transmit at now.
    pub fn level(&self, cfg: &PowerCfg) -> u8 {
        if !cfg.adaptive {
            return cfg.max;
        }
        if self.level == 0 {
            cfg.clamp(cfg.start)
        } else {
            cfg.clamp(self.level)
        }
    }

    /// The delivery estimate at `level` (per cent), if known.
    pub fn estimate(&self, cfg: &PowerCfg, level: u8) -> Option<u8> {
        let i = level.checked_sub(cfg.min)? as usize;
        self.est.get(i).copied().filter(|&e| e != UNKNOWN)
    }

    /// One unicast attempt's outcome at the current level (ACKed or not). `rssi_avg`: the
    /// neighbour's average RSSI. Returns the decision when a window closes.
    pub fn on_attempt(&mut self, cfg: &PowerCfg, acked: bool, rssi_avg: i8) -> Option<Move> {
        if !cfg.adaptive {
            return None;
        }
        self.n += 1;
        self.ok += acked as u8;
        if self.n < WINDOW {
            return None;
        }
        let pct = (self.ok as u16 * 100 / self.n as u16) as u8;
        (self.n, self.ok) = (0, 0);
        Some(self.decide(cfg, pct, rssi_avg))
    }

    fn decide(&mut self, cfg: &PowerCfg, pct: u8, rssi_avg: i8) -> Move {
        let cur = self.level(cfg);
        let levels = cfg.levels();
        let idx = |l: u8| (l - cfg.min) as usize;
        // Age every estimate; forget stale ones.
        for i in 0..levels {
            if self.est[i] != UNKNOWN {
                self.age[i] = self.age[i].saturating_add(1);
                if self.age[i] > RETRY_WINDOWS {
                    self.est[i] = UNKNOWN;
                }
            }
        }
        // This window's estimate for the current level (half old, half new: one bad window
        // is not a verdict, two are).
        let i = idx(cur);
        self.est[i] = if self.est[i] == UNKNOWN { pct } else { ((self.est[i] as u16 + pct as u16) / 2) as u8 };
        self.age[i] = 0;
        self.windows = self.windows.wrapping_add(1);
        let good = |e: u8| e != UNKNOWN && e >= TARGET_PCT;
        let next = if self.est[i] >= TARGET_PCT {
            // Holding the target: one step down to save power and interference, if the link
            // has RSSI room and the level below is not known to fail.
            let below = cur.checked_sub(1).filter(|&b| b >= cfg.min);
            match below {
                Some(b) if rssi_avg >= RSSI_ROOM_DBM && rssi_avg > RSSI_FLOOR_DBM && (self.est[idx(b)] == UNKNOWN || good(self.est[idx(b)])) => (b, Move::Down),
                _ => (cur, Move::Hold),
            }
        } else if let Some(best) = (cfg.min..=cfg.top()).find(|&l| l != cur && good(self.est[idx(l)])) {
            // Missing the target, and a level is known to hold it: the lowest such.
            (best, Move::Best)
        } else {
            // Missing it, nothing known to hold it: probe a neighbouring unknown level. Up
            // first (range), then down (radios that lose frames near full power).
            // Down only on evidence that more power hurts (at the top, or the level above did
            // worse), or on a strong link while this level is within PROBE_MARGIN of the best
            // known one (a strong link does not lose frames for want of power: on rig-2's
            // c6-71226c 0x14 and 0x13 both lost 15-20 % at -52 dBm and 0x12 was clean; without
            // this the loop stopped at 0x13 and went back to the top). The margin ends the walk
            // where less power clearly costs frames. A weak link that is losing must not walk
            // itself out of range.
            let up = (cur < cfg.top()).then(|| cur + 1).filter(|&u| self.est[idx(u)] == UNKNOWN);
            let best_known = self.est[..levels].iter().filter(|&&e| e != UNKNOWN).max().copied().unwrap_or(0);
            let room = rssi_avg >= RSSI_ROOM_DBM && self.est[i].saturating_add(PROBE_MARGIN) >= best_known;
            let more_hurts = room || cur == cfg.top() || self.est[idx(cur + 1)] < self.est[i];
            let down = (cur > cfg.min && more_hurts).then(|| cur - 1).filter(|&d| self.est[idx(d)] == UNKNOWN);
            match (up, down) {
                (Some(u), _) => (u, Move::Up),
                (None, Some(d)) => (d, Move::Down),
                // Every neighbouring level is known and worse: the best estimate overall.
                _ => {
                    let best = (cfg.min..=cfg.top()).filter(|&l| self.est[idx(l)] != UNKNOWN).max_by_key(|&l| (self.est[idx(l)], u8::MAX - l)).unwrap_or(cur);
                    (best, if best == cur { Move::Hold } else { Move::Best })
                }
            }
        };
        if next.0 != cur {
            self.changes = self.changes.wrapping_add(1);
        }
        self.level = next.0;
        self.last = next.1;
        next.1
    }
}

/// The level for a broadcast: the highest any of `links` uses (so every neighbour hears it);
/// `cfg.start` with none.
pub fn broadcast_level<'a>(cfg: &PowerCfg, links: impl Iterator<Item = &'a LinkPower>) -> u8 {
    if !cfg.adaptive {
        return cfg.max;
    }
    links.map(|l| l.level(cfg)).max().unwrap_or(cfg.clamp(cfg.start))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Drive one link against a delivery curve (per cent by level), deterministically: each
    /// window of 16 attempts delivers `round(16 * pct / 100)` of them.
    fn run(cfg: &PowerCfg, curve: impl Fn(u8) -> u8, rssi: i8, windows: usize) -> (LinkPower, Vec<u8>) {
        let mut l = LinkPower::default();
        let mut trace = Vec::new();
        for _ in 0..windows {
            let lvl = l.level(cfg);
            let ok = (curve(lvl) as u32 * WINDOW as u32 + 50) / 100;
            for k in 0..WINDOW as u32 {
                l.on_attempt(cfg, k < ok, rssi);
            }
            trace.push(l.level(cfg));
        }
        (l, trace)
    }

    /// The c6-71226c shape: 85 % at 0x14, 92 % at 0x13, clean from 0x12 down to 0x0B,
    /// then falling off with range.
    fn lossy_top(l: u8) -> u8 {
        match l {
            0x14 => 80,
            0x13 => 86,
            0x0B..=0x12 => 100,
            0x0A => 85,
            _ => 60,
        }
    }

    #[test]
    fn a_link_lossy_at_full_power_settles_at_the_lowest_clean_level_and_stays() {
        // Started at full power (the old fixed setting), the loop leaves the lossy top.
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let (l, trace) = run(&cfg, lossy_top, -50, 60);
        let settled = *trace.last().unwrap();
        assert!((0x0B..=0x0C).contains(&settled), "settles near the lowest clean level: {trace:x?}");
        // Bounded: never outside [min, max], and few changes for 60 windows.
        assert!(trace.iter().all(|&v| (cfg.min..=cfg.max).contains(&v)));
        assert!(l.changes <= 14, "{} changes: {trace:x?}", l.changes);
        // Stable: in the last 20 windows it oscillates over at most two levels (the probe of
        // the failing level below, every RETRY_WINDOWS, and back).
        let tail: std::collections::BTreeSet<u8> = trace[40..].iter().copied().collect();
        assert!(tail.len() <= 2, "{trace:x?}");
        assert_eq!(&trace[..3], &[0x13, 0x12, 0x11], "leaves the top on evidence, then saves power");
        assert_eq!(l.last, Move::Hold);
    }

    /// T7's first run on c6-71226c (rig-2, -52 dBm): 0x14 and 0x13 both lossy, 0x13 no better
    /// than the top. The loop must keep probing down on a strong link, not settle on the top.
    #[test]
    fn a_strong_link_lossy_at_the_two_top_levels_still_finds_the_clean_ones() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let curve = |l: u8| match l {
            0x14 => 82,
            0x13 => 78,
            _ => 99,
        };
        let (l, trace) = run(&cfg, curve, -52, 60);
        assert_eq!(&trace[..2], &[0x13, 0x12], "{trace:x?}");
        let tail: std::collections::BTreeSet<u8> = trace[30..].iter().copied().collect();
        assert!(tail.iter().all(|&v| v <= 0x12), "{trace:x?}");
        assert!(tail.len() <= 2, "{trace:x?}");
        assert!(l.changes <= 16, "{} changes: {trace:x?}", l.changes);
    }

    #[test]
    fn a_weak_link_holds_its_power_and_climbs_when_losing() {
        // RSSI below the room threshold: never steps down even while delivering.
        let cfg = PowerCfg::default();
        let (_, trace) = run(&cfg, |_| 100, -75, 10);
        assert!(trace.iter().all(|&v| v == cfg.start), "{trace:x?}");
        // Losing at the start level and better above: climbs to where it holds.
        let (_, trace) = run(&cfg, |l| if l >= 0x13 { 99 } else { 70 }, -82, 10);
        assert_eq!(*trace.last().unwrap(), 0x13, "{trace:x?}");
    }

    #[test]
    fn a_link_that_fails_everywhere_picks_the_best_level_and_stays_bounded() {
        let cfg = PowerCfg::default();
        let (l, trace) = run(&cfg, |l| 40 + 2 * l, -60, 80);
        assert!(trace.iter().all(|&v| (cfg.min..=cfg.max).contains(&v)));
        let at_top = trace.iter().filter(|&&v| v == cfg.max).count();
        assert!(at_top * 4 >= trace.len() * 3, "mostly the best it has: {trace:x?}");
        assert!(trace.iter().all(|&v| v >= 0x0E), "the probe stops where less power costs frames: {trace:x?}");
        assert!(l.changes < 40, "no flapping: {} changes", l.changes);
    }

    #[test]
    fn fixed_power_when_adaptive_is_off_and_broadcasts_reach_every_link() {
        let off = PowerCfg { adaptive: false, ..PowerCfg::default() };
        let mut l = LinkPower::default();
        for _ in 0..64 {
            assert_eq!(l.on_attempt(&off, false, -40), None);
        }
        assert_eq!(l.level(&off), off.max);
        let cfg = PowerCfg::default();
        let near = run(&cfg, lossy_top, -45, 30).0;
        let far = run(&cfg, |l| if l >= 0x12 { 100 } else { 50 }, -70, 30).0;
        assert!(near.level(&cfg) < far.level(&cfg));
        assert_eq!(broadcast_level(&cfg, [near, far].iter()), far.level(&cfg));
        assert_eq!(broadcast_level(&cfg, [].iter()), cfg.start);
    }
}
