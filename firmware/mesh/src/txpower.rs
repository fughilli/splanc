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
/// Hysteresis below the target (points): a level that held the target (or was probed from one
/// that did) and whose estimate then dips into `[TARGET_PCT - HOLD_BAND_PCT, TARGET_PCT)` keeps
/// the link where it is (no retreat, no step down); it fails only below the band. A level probed
/// from a failing one must reach the target on its own. One 16-attempt window on a 95 % link
/// reads 87.5 % one time in five (14/16), so without the band window noise alone moved healthy
/// links every few windows (main 2026-12-23: `mesh_txpower` failed 3/3 three runs in a row on
/// "level changes while held", on rig-1/2/4/5 pairs at 94-97 % per attempt).
pub const HOLD_BAND_PCT: u8 = 4;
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
    /// The estimate of the level the link last moved away from ([`UNKNOWN`] before any move):
    /// a newly visited level's first window is averaged with it, so one window at a new level
    /// is not a verdict on its own.
    prior: u8,
}

impl Default for LinkPower {
    fn default() -> LinkPower {
        LinkPower { level: 0, n: 0, ok: 0, est: [UNKNOWN; LEVELS], age: [0; LEVELS], last: Move::Hold, windows: 0, changes: 0, prior: UNKNOWN }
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
        // is not a verdict, two are). A level probed from one that held the target gets its
        // first window averaged with that level's estimate, for the same reason (a probe from a
        // failing level stands on its own window: it must not inherit the failure).
        let i = idx(cur);
        let old = match self.est[i] {
            UNKNOWN if self.prior != UNKNOWN && self.prior >= TARGET_PCT => self.prior,
            e => e,
        };
        // Did this level hold the target before this window (or, on a first window, did the
        // level it was probed from)? Only such a level gets the hysteresis band below.
        let held_before = old != UNKNOWN && old >= TARGET_PCT;
        self.est[i] = if old == UNKNOWN { pct } else { ((old as u16 + pct as u16) / 2) as u8 };
        self.age[i] = 0;
        self.windows = self.windows.wrapping_add(1);
        let good = |e: u8| e != UNKNOWN && e >= TARGET_PCT;
        let next = if held_before && self.est[i] < TARGET_PCT && self.est[i] >= TARGET_PCT - HOLD_BAND_PCT {
            // A level that held the target and is now inside the hysteresis band: within window
            // noise of the target. Stay (it must fall below the band to count as failing).
            (cur, Move::Hold)
        } else if self.est[i] >= TARGET_PCT {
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
            self.prior = self.est[i];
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
        assert!(l.changes <= 18, "{} changes: {trace:x?}", l.changes);
        // Stable: in the last 20 windows it oscillates over at most three levels (the probe of
        // the levels below, every RETRY_WINDOWS, and back). 0x0A delivers 87.5 % here: probed
        // from the clean 0x0B, its first window is averaged with 0x0B's estimate and passes, so
        // the probe reaches 0x09 before the loop returns (one more hop per probe than before
        // the first-window prior: 17 changes in 60 windows, was 13).
        let tail: std::collections::BTreeSet<u8> = trace[40..].iter().copied().collect();
        assert!(tail.len() <= 3, "{trace:x?}");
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

    /// A tiny deterministic PRNG (xorshift32) for the noisy tests: real links deliver each
    /// attempt with some probability, so a 16-attempt window is binomial, not `round(16 * p)`.
    struct Rng(u32);
    impl Rng {
        fn chance(&mut self, pct: u8) -> bool {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            self.0 % 1000 < pct as u32 * 10
        }
    }

    /// The HITL T7 shape (hitl_mesh_txpower.py): start at the top, ~462 attempts converging,
    /// then ~530 held. Returns (level changes while held, level at the end).
    fn t7(curve: impl Fn(u8) -> u8, rssi: i8, seed: u32) -> (u16, u8) {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let mut l = LinkPower::default();
        let mut rng = Rng(seed.wrapping_mul(2654435761).max(1));
        let mut drive = |l: &mut LinkPower, n: usize| {
            for _ in 0..n {
                let ok = rng.chance(curve(l.level(&cfg)));
                l.on_attempt(&cfg, ok, rssi);
            }
        };
        drive(&mut l, 462);
        let before = l.changes;
        drive(&mut l, 530);
        (l.changes - before, l.level(&cfg))
    }

    /// main 2026-12-23: healthy C6 pairs deliver 94-97 % per attempt at every level, and the
    /// loop flapped on window noise (5-13 changes while held; T7 allows 4). Seeded, so this is
    /// deterministic. Seeds (of 200) with more than 4 changes while held, before -> after
    /// HOLD_BAND_PCT and the first-window prior: 94 % 113 -> 31, 95 % 87 -> 21, 96 % 63 -> 6,
    /// 97 % 58 -> 3 (lossy_top: 5 -> 9, every seed still settling at or below 0x12).
    #[test]
    fn a_healthy_flat_link_does_not_flap_on_window_noise() {
        for (pct, max_flappy) in [(94u8, 40usize), (95, 25), (96, 10), (97, 6)] {
            let flappy = (0..200).filter(|&s| t7(|_| pct, -47, s).0 > 4).count();
            assert!(flappy <= max_flappy, "{pct} %: {flappy}/200 seeds changed level more than 4 times while held");
        }
    }

    #[test]
    fn a_noisy_link_lossy_at_full_power_still_leaves_the_top_and_settles_clean() {
        let mut flappy = 0;
        for s in 0..200 {
            let (changes, end) = t7(lossy_top, -47, s);
            assert!(end <= 0x12, "seed {s}: settled at 0x{end:02x}");
            flappy += (changes > 4) as usize;
        }
        assert!(flappy <= 12, "{flappy}/200 seeds changed level more than 4 times while held");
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
