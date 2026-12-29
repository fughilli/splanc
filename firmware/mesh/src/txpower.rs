//! Adaptive per-link TX power (owner decision D-906, docs/design/mesh-discovery-invite.md
//! §4.6): each Wi-Fi neighbour gets the lowest mesh TX power that holds the delivery target,
//! found from that link's own ACKs and RSSI.
//!
//! Why not just "full power": some C6 radios lose 11–16 % of mesh frames at the top power
//! code (0x14) and almost none at 0x12 and below. Delivery is not monotonic in power, so
//! this is not a "step up while losing" loop. It keeps a small per-level delivery estimate
//! and moves to the lowest level known to hold the target, probing unknown levels a step
//! at a time. Lower power also means less interference when lamps are dense.
//!
//! Losing frames is handled at once, not walked out of: a window in which a frame was given up
//! after every try fails its level, and with no level known to hold the target the link jumps
//! straight to the highest level not known to fail; the walk down brings the power back. A
//! level failed by the sequential test alone (no frame lost) still probes up, [`PROBE_UP`] units.
//! Train 1226-484 (rig-1): after a channel dip the loop climbed one 0.25 dB unit per window
//! from 0x08 (its higher levels' estimates had aged out) and gave up 6 frames on the way where
//! 0x14 gave up none. A lost mesh frame costs users more than a few seconds of extra power.
//!
//! After losing a level the link comes back in one move, not a walk: it stays up until the
//! level it is on has earned [`LLR_CAP`] (about 42 clean attempts), then returns to the lowest
//! level not known to fail. A link that has held a level for 32 windows has forgotten the levels
//! above it, so one frame lost to a passing disturbance used to cost a jump and eleven one-unit
//! steps (#1408: 4 of 7 rig runs that lost a frame made 11-13 changes; the 20 that lost none
//! made at most 2). Delivery comes before a low level: when a level fails while the last failure
//! is still remembered, the link stays up for 32 to 64 windows (64 to 96 after a third)
//! first. So one lost frame costs at most 4 moves: up, back, one retry of the
//! level that failed, up again; each further frame lost in the same disturbance at most 2.
//! (`mesh_txpower_core.py` holds the board to the same numbers.)
//!
//! The loop is bounded:
//! - one decision per window of [`WINDOW`] unicast attempts to that neighbour;
//! - at most one level per decision walking (a jump on a given-up frame goes straight up), always inside
//!   `[min, max]`;
//! - after leaving a failing level (a jump, or a move to a level known to hold) the walk down
//!   stops above it until its estimate is fresh and good again; its failure is remembered
//!   [`RETRY_WINDOWS`] windows, doubled on each further failure up to [`MAX_BACKOFF`]
//!   doublings, and the back-off resets once the link has gone [`BACKOFF_RESET_WINDOWS`]
//!   windows without one (so a link that keeps dipping is not walked back into the dip every
//!   32 windows);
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
/// Units (0.25 dB each) a probe up climbs when the sequential test fails a level and nothing
/// is known to hold the target (a given-up frame jumps to the top instead).
pub const PROBE_UP: u8 = 2;
/// Doublings of a failed level's memory after repeated failures (32 -> 128 windows).
pub const MAX_BACKOFF: u8 = 2;
/// Windows without a failure that reset the back-off.
pub const BACKOFF_RESET_WINDOWS: u16 = 7 * 32;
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
/// When a level counts as FAILING: a sequential probability ratio test over the attempts made
/// at the current level, healthy (H0: 95 % ACKed per attempt, the floor every rig measures) vs
/// lossy (H1: 85 %, the radios that lose frames near full power). Log-likelihood ratio in
/// 1/1024 units: an ACK adds ln(0.95/0.85), a miss adds ln(0.05/0.15). The level fails once the
/// ratio reaches ln(1/1000): a healthy level is failed by window noise in <= 0.1 % of tests, an
/// 85 % level after ~97 attempts and an 80 % one after ~53 on average. Below the target without
/// that evidence, the link holds (#1511: a single 16-attempt window reads 87.5 % on a 95 % link
/// one time in five, and one-window verdicts flapped healthy links).
pub const LLR_ACK: i16 = 114; // 1024 * ln(0.95 / 0.85)
pub const LLR_MISS: i16 = -1125; // 1024 * ln(0.05 / 0.15)
pub const LLR_FAIL: i16 = -7074; // 1024 * ln(1 / 1000)
/// The ratio is clamped to [LLR_FLOOR, LLR_CAP] (LLR_CAP = ln 100): a long-healthy level still
/// fails within ~11 misses net. A failed level the link stays on (nothing better known) recovers
/// once the ratio climbs back to LLR_CAP; a failed level re-entered starts at LLR_FAIL.
pub const LLR_CAP: i16 = 4716;
pub const LLR_FLOOR: i16 = 2 * LLR_FAIL;
/// Levels a link keeps estimates for (`max - min + 1` at most).
pub const LEVELS: usize = 16;

const UNKNOWN: u8 = 0xFF;
/// An estimate forgotten while its level had failed: unknown for every decision, but a jump on
/// a given-up frame doesn't land there (the radios that lose 11-16 % at 0x14), until the
/// back-off resets. Costs no state: it lives in the estimate byte.
const LOST_LEVEL: u8 = 0xFE;
/// `LinkPower::bits`: the link went up from a failing level and has not come back down yet.
const RECOVERING: u8 = 1 << 6;

/// A level's estimate is known (not UNKNOWN or LOST_LEVEL).
fn known(e: u8) -> bool {
    e < LOST_LEVEL
}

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
    /// A frame was given up and nothing is known to hold the target: jumped up to the highest
    /// level not known to fail.
    Jump,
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
    /// bit 0: a frame was given up this window ([`LinkPower::on_given_up`]); bits 1-2: the
    /// back-off doublings now (0..=MAX_BACKOFF); bits 3-5: time since a failed level was last
    /// left, in units of 32 windows (7: none within BACKOFF_RESET_WINDOWS); bit 6: [`RECOVERING`].
    bits: u8,
    /// The sequential test at the current level (see [`LLR_FAIL`]); reset on every level change.
    llr: i16,
    /// Levels that failed the test (bit per level), forgotten with their estimate.
    failed: u16,
    /// A frame to this neighbour was given up after every try in the current window.
    /// Jumps on a given-up frame (host tests; the firmware counts them in P2pStats).
    #[cfg(test)]
    pub jumps: u16,
}

impl Default for LinkPower {
    fn default() -> LinkPower {
        LinkPower { level: 0, n: 0, ok: 0, est: [UNKNOWN; LEVELS], age: [0; LEVELS], last: Move::Hold, windows: 0, changes: 0, prior: UNKNOWN, llr: 0, failed: 0, bits: 7 << 3, #[cfg(test)] jumps: 0 }
    }
}

impl LinkPower {
    /// The back-off doublings now (0..=MAX_BACKOFF).
    pub fn backoff(&self) -> u8 {
        (self.bits >> 1) & 3
    }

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
        self.est.get(i).copied().filter(|&e| known(e))
    }

    /// A unicast frame to this neighbour was given up after every try: the window it falls in
    /// fails the current level at once (see the module doc).
    pub fn on_given_up(&mut self, cfg: &PowerCfg) {
        if cfg.adaptive {
            self.bits |= 1;
        }
    }

    /// The lowest level the link can come down to from `cur` without passing one that failed
    /// (`cur` itself: none).
    fn lowest_open(&self, cfg: &PowerCfg, cur: u8) -> u8 {
        let failed = |l: u8| {
            let i = (l - cfg.min) as usize;
            self.failed & (1 << i) != 0 || self.est[i] == LOST_LEVEL
        };
        (cfg.min..cur).rev().take_while(|&l| !failed(l)).last().unwrap_or(cur)
    }

    /// One unicast attempt's outcome at the current level (ACKed or not). `rssi_avg`: the
    /// neighbour's average RSSI. Returns the decision when a window closes.
    pub fn on_attempt(&mut self, cfg: &PowerCfg, acked: bool, rssi_avg: i8) -> Option<Move> {
        if !cfg.adaptive {
            return None;
        }
        self.n += 1;
        self.ok += acked as u8;
        self.llr = (self.llr.saturating_add(if acked { LLR_ACK } else { LLR_MISS })).clamp(LLR_FLOOR, LLR_CAP);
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
        // Age every estimate; forget stale ones (a failed level later, after jumps on loss).
        // Time since the last failure, coarse (32-window units, on the link's own window count).
        let since = (self.bits >> 3) & 7;
        if self.windows % 32 == 31 && since < 7 {
            self.bits = (self.bits & !(7 << 3)) | ((since + 1) << 3);
        }
        if (self.bits >> 3) & 7 == 7 {
            self.bits &= !(3 << 1); // back-off 0
            for e in self.est.iter_mut().filter(|e| **e == LOST_LEVEL) {
                *e = UNKNOWN;
            }
        }
        let backoff = self.backoff();
        // The back-off only holds a failed level that has a level known to hold the target above
        // it (the walk down would re-enter it); a link with nothing good (a radio lossy at the
        // top two levels) keeps forgetting at RETRY_WINDOWS, so it still probes its way out.
        let good_above = |j: usize, est: &[u8; LEVELS], failed: u16| ((j + 1)..levels).any(|k| known(est[k]) && est[k] >= TARGET_PCT && failed & (1 << k) == 0);
        for i in 0..levels {
            if known(self.est[i]) {
                self.age[i] = self.age[i].saturating_add(1);
                let held_off = self.failed & (1 << i) != 0 && good_above(i, &self.est, self.failed);
                let keep = if held_off { (RETRY_WINDOWS as u16) << backoff } else { RETRY_WINDOWS as u16 };
                if self.age[i] as u16 > keep.min(u8::MAX as u16) {
                    self.est[i] = if self.failed & (1 << i) != 0 { LOST_LEVEL } else { UNKNOWN };
                    self.failed &= !(1 << i);
                }
            }
        }
        // This window's estimate for the current level (half old, half new: one bad window
        // is not a verdict, two are). A level probed from one that held the target gets its
        // first window averaged with that level's estimate, for the same reason (a probe from a
        // failing level stands on its own window: it must not inherit the failure).
        let i = idx(cur);
        let old = if !known(self.est[i]) && known(self.prior) && self.prior >= TARGET_PCT { self.prior } else { self.est[i] };
        self.est[i] = if !known(old) { pct } else { ((old as u16 + pct as u16) / 2) as u8 };
        self.age[i] = 0;
        self.windows = self.windows.wrapping_add(1);
        let lost = self.bits & 1 != 0;
        self.bits &= !1;
        if self.llr <= LLR_FAIL || lost {
            self.failed |= 1 << i;
            if lost {
                self.llr = self.llr.min(LLR_FAIL);
            }
        } else if self.llr >= LLR_CAP {
            // Strong healthy evidence again: the level recovered.
            self.failed &= !(1 << i);
        }
        let failing = self.failed & (1 << i) != 0;
        let failed = self.failed;
        let good_at = |j: usize, e: u8| known(e) && e >= TARGET_PCT && failed & (1 << j) == 0;
        let next = if !failing && self.est[i] < TARGET_PCT {
            // Below the target on this window's estimate, but no evidence the level is lossy:
            // window noise until the sequential test says otherwise. Stay.
            (cur, Move::Hold)
        } else if !failing {
            // Holding the target: one step down to save power and interference, if the link
            // has RSSI room and the level below is not known to fail.
            let below = if self.bits & RECOVERING != 0 {
                // Come back in one move once this level has proved itself, and after a repeated
                // failure only after a longer stay.
                let waited = backoff == 0 || (self.bits >> 3) & 7 > backoff;
                Some(self.lowest_open(cfg, cur)).filter(|&l| l < cur && waited && self.llr >= LLR_CAP)
            } else {
                cur.checked_sub(1).filter(|&b| b >= cfg.min)
            };
            match below {
                Some(b) if rssi_avg >= RSSI_ROOM_DBM && rssi_avg > RSSI_FLOOR_DBM && (!known(self.est[idx(b)]) || good_at(idx(b), self.est[idx(b)])) => (b, Move::Down),
                _ => (cur, Move::Hold),
            }
        } else if let Some(best) = (cfg.min..=cfg.top()).find(|&l| l != cur && good_at(idx(l), self.est[idx(l)])) {
            // Missing the target, and a level is known to hold it: the lowest such.
            (best, Move::Best)
        } else if let Some(up) = (lost && cur < cfg.top()).then(|| ((cur + 1)..=cfg.top()).rev().find(|&l| failed & (1 << idx(l)) == 0 && self.est[idx(l)] != LOST_LEVEL)).flatten() {
            // A frame was given up, nothing is known to hold the target, and more power is not
            // known to fail: jump to the highest level not known to fail on this link at once
            // (a failure from the sequential test alone keeps the one-level probe below, so a
            // healthy link's window noise moves it no more than before) (the walk down brings the power back), and
            // remember this failure longer each time it happens again.
            #[cfg(test)]
            {
                self.jumps = self.jumps.wrapping_add(1);
            }
            (up, Move::Jump)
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
            let up = (cur < cfg.top()).then(|| (cur + PROBE_UP).min(cfg.top())).filter(|&u| !known(self.est[idx(u)]));
            let best_known = self.est[..levels].iter().filter(|&&e| known(e)).max().copied().unwrap_or(0);
            let room = rssi_avg >= RSSI_ROOM_DBM && self.est[i].saturating_add(PROBE_MARGIN) >= best_known;
            let more_hurts = room || cur == cfg.top() || self.est[idx(cur + 1)] < self.est[i];
            let down = (cur > cfg.min && more_hurts).then(|| cur - 1).filter(|&d| !known(self.est[idx(d)]));
            match (up, down) {
                (Some(u), _) => (u, Move::Up),
                (None, Some(d)) => (d, Move::Down),
                // Every neighbouring level is known and worse: the best estimate overall.
                _ => {
                    let best = (cfg.min..=cfg.top()).filter(|&l| known(self.est[idx(l)])).max_by_key(|&l| (self.est[idx(l)], u8::MAX - l)).unwrap_or(cur);
                    (best, if best == cur { Move::Hold } else { Move::Best })
                }
            }
        };
        let recovering = self.bits & RECOVERING != 0;
        if failing && next.0 > cur {
            self.bits |= RECOVERING;
        } else if next.0 < cur && !failing && self.lowest_open(cfg, cur) >= next.0 {
            self.bits &= !RECOVERING; // back down
        }
        if next.0 != cur && failing {
            // Left a failing level: if one failed before within BACKOFF_RESET_WINDOWS, remember
            // failures longer (the walk down stops above them that much longer).
            // A failure while still recovering is the same disturbance, not one more.
            let b = if (self.bits >> 3) & 7 < 7 && !recovering { (self.backoff() + 1).min(MAX_BACKOFF) } else { self.backoff() };
            self.bits = (self.bits & (1 | RECOVERING)) | (b << 1); // since = 0
        }
        if next.0 != cur {
            self.changes = self.changes.wrapping_add(1);
            self.prior = self.est[i];
            // A level that already failed starts from the floor: it must earn its way back.
            self.llr = if self.failed & (1 << idx(next.0)) != 0 { LLR_FAIL } else { 0 };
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
        // Stable: in the last 20 windows it stays on at most two levels. (0x0A delivers 87.5 %
        // here: below the target but never failed by the sequential test, so the link holds
        // where it is instead of probing back and forth.)
        let tail: std::collections::BTreeSet<u8> = trace[40..].iter().copied().collect();
        assert!(tail.len() <= 2, "{trace:x?}");
        // Leaves the top after the sequential test fails it (3 windows at 80 %), then saves power.
        assert_eq!(trace.iter().position(|&v| v < 0x14), Some(3), "leaves the top on evidence: {trace:x?}");
        assert!(trace[3..].windows(2).take(4).all(|w| w[1] <= w[0]), "then walks down: {trace:x?}");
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
        // Leaves the two lossy levels on evidence (3 windows each at these rates), then saves power.
        assert_eq!(&trace[..7], &[0x14, 0x14, 0x14, 0x13, 0x13, 0x13, 0x12], "{trace:x?}");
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
        assert!(*trace.last().unwrap() >= 0x13, "{trace:x?}");
    }

    #[test]
    fn a_link_that_fails_everywhere_picks_the_best_level_and_stays_bounded() {
        let cfg = PowerCfg::default();
        let (l, trace) = run(&cfg, |l| 40 + 2 * l, -60, 80);
        assert!(trace.iter().all(|&v| (cfg.min..=cfg.max).contains(&v)));
        let at_top = trace.iter().filter(|&&v| v == cfg.max).count();
        // Each probe now waits for the sequential test (~3 windows at these rates, not 1), so
        // the share at the best level is 55/80 here (was >= 3/4 with one-window verdicts); the
        // changes drop from up to 40 to 10.
        assert!(at_top * 3 >= trace.len() * 2, "mostly the best it has: {trace:x?}");
        assert!(trace.iter().all(|&v| v >= 0x0E), "the probe stops where less power costs frames: {trace:x?}");
        assert!(l.changes <= 12, "no flapping: {} changes", l.changes);
    }

    /// A tiny deterministic PRNG (xorshift32) for the noisy tests: real links deliver each
    /// attempt with some probability, so a 16-attempt window is binomial, not `round(16 * p)`.
    struct Rng(u32);
    impl Rng {
        fn next(&mut self) -> u32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 17;
            self.0 ^= self.0 << 5;
            self.0
        }
        fn chance(&mut self, pct: u8) -> bool {
            self.next() % 1000 < pct as u32 * 10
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
    /// deterministic. Share of seeds with more than 4 changes while held (Python port of
    /// decide(), 1000 seeds): one-window verdicts (pre-#1510) / #1510's band / this sequential
    /// test (#1511): 93 % 73 / 30 / 1.7 %, 94 % 58 / 16 / 0.4 %, 95 % 46 / 8.6 / 0.1 %,
    /// 96 % 40 / 3.3 / 0.1 %. This Rust test measures 15, 2, 1, 0, 0 of 1000 at 93-97 %.
    #[test]
    fn a_healthy_flat_link_does_not_flap_on_window_noise() {
        for (pct, max_flappy) in [(93u8, 20usize), (94, 5), (95, 2), (96, 1), (97, 1)] {
            let flappy = (0..1000).filter(|&s| t7(|_| pct, -47, s).0 > 4).count();
            assert!(flappy <= max_flappy, "{pct} %: {flappy}/1000 seeds changed level more than 4 times while held");
        }
    }

    #[test]
    fn a_noisy_link_lossy_at_full_power_still_leaves_the_top_and_settles_clean() {
        let mut flappy = 0;
        for s in 0..1000 {
            let (changes, end) = t7(lossy_top, -47, s);
            assert!(end <= 0x12, "seed {s}: settled at 0x{end:02x}");
            flappy += (changes > 4) as usize;
        }
        assert!(flappy <= 20, "{flappy}/200 seeds changed level more than 4 times while held");
    }

    /// The HITL T7 shape with frames: every frame takes up to `tries` attempts (MESH TRIES 4),
    /// each delivered with `curve(level, frame)` per cent; a frame whose every try misses is
    /// given up. Returns (frames given up, the level per frame).
    fn frames(cfg: &PowerCfg, l: &mut LinkPower, curve: impl Fn(u8, usize) -> u8, rssi: i8, seed: u32, n: usize, from: usize) -> (u32, Vec<u8>) {
        let mut rng = Rng(seed.wrapping_mul(2654435761).max(1));
        let (mut lost, mut levels) = (0, Vec::with_capacity(n));
        for f in from..from + n {
            levels.push(l.level(cfg));
            let mut ok = false;
            for t in 0..4 {
                ok = rng.chance(curve(l.level(cfg), f));
                if !ok && t == 3 {
                    l.on_given_up(cfg);
                    lost += 1;
                }
                l.on_attempt(cfg, ok, rssi);
                if ok {
                    break;
                }
            }
            let _ = ok;
        }
        (lost, levels)
    }

    /// Train 1226-484 (rig-1, -26 dBm, sender c6-107950): converged to 0x08 on a 95 % channel and
    /// held it; then the channel dipped and 0x08-0x09 lost about half their attempts (5 frames given
    /// up in one ~100-frame block there, so ~55 % per attempt), 0x0a ~88 %, 0x14 ~95 %. The loop climbed one unit a window (its higher levels
    /// had aged out) and gave up 6 frames where 0x14 gave up none. Now: one window at the
    /// failing level, then the top when a frame is given up (two units per probe when the
    /// sequential test alone fails it); the walk down stops above the level that failed.
    #[test]
    fn a_dip_on_a_held_low_level_jumps_to_the_top_and_loses_few_frames() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let dip_at = 900;
        let curve = |lvl: u8, f: usize| match (f >= dip_at, lvl) {
            (false, _) => 95,
            (true, 0x08..=0x09) => 55,
            (true, 0x0A..=0x0B) => 88,
            (true, _) => 95,
        };
        let mut worst = 0;
        let mut recover = Vec::new();
        let mut lost_all = Vec::new();
        for seed in 0..200 {
            let mut l = LinkPower::default();
            let (_, before) = frames(&cfg, &mut l, curve, -26, seed, dip_at, 0);
            assert!(*before.last().unwrap() <= 0x0A, "seed {seed}: held low before the dip: {before:x?}");
            let (lost, after) = frames(&cfg, &mut l, curve, -26, seed ^ 0x5a5a, 900, dip_at);
            worst = worst.max(lost);
            lost_all.push(lost);
            // Frames until the link is out of the dipped levels (0x08-0x09).
            recover.push(after.iter().position(|&v| v >= 0x0A).unwrap_or(after.len()));
            // The walk down stops above the level that failed while its failure is remembered
            // (RETRY_WINDOWS, ~500 frames here): it may probe 0x09, never 0x08 again that soon.
            let r = recover[recover.len() - 1];
            let back = after.iter().take(r + 480).skip(r).filter(|&&v| v == 0x08).count();
            assert_eq!(back, 0, "seed {seed}: walked back onto the failed level: {after:x?}");
        }
        recover.sort();
        let median = recover[recover.len() / 2];
        // main's loop on the same replay (200 seeds): out of the dip in a median 35 frames (worst
        // 63), 2 frames given up (worst 5). This one: 16 (worst 43), 1 (worst 4).
        assert!(median <= 20, "median frames out of the dip {median}: {recover:?}");
        assert!(*recover.last().unwrap() <= 50, "worst frames out of the dip: {recover:?}");
        lost_all.sort();
        assert!(lost_all[lost_all.len() / 2] <= 1 && worst <= 4, "frames given up after the dip: median {} worst {worst}", lost_all[lost_all.len() / 2]);
    }

    /// The four rig runs of #1408 whose loop changed level more than 4 times while held, as the
    /// sender's counters recorded them (runs 52205038405, 52272102849 twice, 52347717874): per
    /// block, frames delivered, given up, retries, and where in the block the loss fell (per
    /// cent). First the converge block, then the 8 held ones. The counters don't say in which
    /// frame each retry was, so every run is played with 200 placements of its retries.
    #[test]
    fn the_recorded_runs_that_lost_a_frame_come_back_without_a_walk() {
        type Block = (usize, usize, usize, usize);
        // (changes the board made while held, the blocks)
        let runs: [(u16, [Block; 9]); 4] = [
            (11, [(404, 0, 16, 0), (101, 0, 8, 0), (101, 0, 5, 0), (102, 0, 4, 0), (101, 0, 4, 0), (102, 0, 4, 0), (102, 0, 2, 0), (103, 1, 8, 30), (103, 0, 3, 0)]),
            (13, [(406, 0, 29, 0), (101, 0, 6, 0), (103, 0, 9, 0), (101, 0, 4, 0), (101, 1, 2, 25), (103, 0, 8, 0), (104, 0, 10, 0), (101, 2, 12, 50), (102, 0, 10, 0)]),
            (11, [(404, 0, 47, 0), (102, 0, 20, 0), (100, 0, 20, 0), (102, 0, 8, 0), (103, 0, 8, 0), (102, 0, 14, 0), (102, 2, 23, 90), (103, 0, 10, 0), (103, 0, 12, 0)]),
            (12, [(407, 0, 16, 0), (101, 0, 6, 0), (100, 0, 3, 0), (103, 0, 4, 0), (105, 2, 2, 98), (102, 1, 8, 2), (101, 0, 4, 0), (103, 0, 4, 0), (101, 0, 2, 0)]),
        ];
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        for (recorded, blocks) in runs {
            let mut held = Vec::new();
            for seed in 1..=200u32 {
                let mut rng = Rng(seed.wrapping_mul(2654435761).max(1));
                let mut l = LinkPower::default();
                let mut converged = 0;
                for (b, &(ok, lost, retries, at)) in blocks.iter().enumerate() {
                    let frames = ok + lost;
                    let first_lost = (frames * at / 100).min(frames - lost);
                    let mut tries = vec![1u8; frames];
                    let mut left = retries;
                    while left > 0 {
                        let f = rng.next() as usize % frames;
                        if !(first_lost..first_lost + lost).contains(&f) && tries[f] < 4 {
                            tries[f] += 1;
                            left -= 1;
                        }
                    }
                    for (f, &n) in tries.iter().enumerate() {
                        let gone = (first_lost..first_lost + lost).contains(&f);
                        for t in 1..=if gone { 4 } else { n } {
                            if gone && t == 4 {
                                l.on_given_up(&cfg);
                            }
                            l.on_attempt(&cfg, !gone && t == n, -30);
                        }
                    }
                    if b == 0 {
                        converged = l.changes;
                    }
                }
                held.push(l.changes - converged);
            }
            held.sort();
            // The one-unit walk replays at 10, 14, 10 and 12.
            // Run 3 lost 11 % of its attempts at 0x14 too (the board test doesn't grade such a
            // link): the sequential test rightly moves it more.
            assert!(held[100] <= if recorded == 11 { 5 } else { 4 }, "recorded {recorded} changes while held; replayed: {held:?}");
        }
    }

    /// One frame lost at any power (the peer was busy for 15 ms) on a link that has held 0x08
    /// long enough to forget the levels above it: up, back, and at most one step more.
    #[test]
    fn one_lost_frame_on_a_long_held_link_costs_a_few_moves_not_a_walk() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let mut many = 0;
        for seed in 0..1000 {
            let mut l = LinkPower::default();
            frames(&cfg, &mut l, |_, _| 95, -26, seed, 1400, 0);
            frames(&cfg, &mut l, |_, _| 0, -26, seed, 1, 0);
            let before = l.changes;
            frames(&cfg, &mut l, |_, _| 95, -26, seed ^ 0x33, 800, 0);
            many += (l.changes - before > 4) as usize;
        }
        // The one-unit walk: 990 of 1000 and more.
        assert!(many <= 20, "{many}/1000 links changed level more than 4 times after one lost frame");
    }

    /// Coming back must not cost frames on a channel that stays bad: frames given up per link
    /// over 800 frames, against what the one-unit walk gave up (20000 seeds, standard error under
    /// 0.01): 0x08-0x09 at 55 % 1.36, 0x08-0x0b 1.60, 0x08-0x0f 1.82, 0x08-0x12 1.90.
    #[test]
    fn a_lasting_dip_costs_no_more_frames_than_the_walk_did() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        for (top, walk) in [(0x09u8, 1.364f64), (0x0B, 1.601), (0x0F, 1.821), (0x12, 1.900)] {
            let n = 2000;
            let mut lost = 0;
            for seed in 0..n {
                let mut l = LinkPower::default();
                frames(&cfg, &mut l, |_, _| 95, -26, seed, 1400, 0);
                lost += frames(&cfg, &mut l, |lvl, _| if lvl <= top { 55 } else { 95 }, -26, seed ^ 0x7777, 800, 0).0;
            }
            let avg = lost as f64 / n as f64;
            assert!(avg <= walk, "dip up to 0x{top:02x}: {avg:.2} frames lost per link, the walk {walk}");
        }
    }

    /// The bound the board test applies: one lost frame costs at most 4 moves, each further one
    /// in the same disturbance at most 2, wherever the disturbances fall.
    #[test]
    fn moves_after_lost_frames_stay_within_the_design_bound() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        for gaps in [vec![0usize], vec![0, 2, 2], vec![0, 6], vec![0, 230, 280], vec![0, 159, 159], vec![0, 60, 60, 60]] {
            let mut over = 0;
            for seed in 0..1000u32 {
                let mut l = LinkPower::default();
                frames(&cfg, &mut l, |_, _| 95, -26, seed, 1000, 0);
                // `most`: the bound since `before`, for the disturbance under way.
                let (mut before, mut most, mut bad) = (l.changes, 0, false);
                for (k, &gap) in gaps.iter().enumerate() {
                    frames(&cfg, &mut l, |_, _| 95, -26, seed ^ ((k as u32 + 1) << 12), gap, 0);
                    if k > 0 && gap <= 100 {
                        most += 2;
                    } else {
                        bad |= l.changes - before > most;
                        (before, most) = (l.changes, 4);
                    }
                    frames(&cfg, &mut l, |_, _| 0, -26, seed, 1, 0);
                }
                frames(&cfg, &mut l, |_, _| 95, -26, seed ^ 0x9900, 900, 0);
                over += (bad || l.changes - before > most) as usize;
            }
            assert!(over <= 5, "{over}/1000 links over the bound, losses at {gaps:?}");
        }
    }

    /// A steady clean channel (95 % per attempt at every level, the rigs' healthy floor): no
    /// jump, and the power the loop settles at is today's (the lowest level, 0x08), so the
    /// average power is no higher than before.
    #[test]
    fn a_steady_clean_channel_never_jumps_and_settles_as_low_as_before() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let mut total_jumps = 0u32;
        let mut avg_tail = 0f64;
        for seed in 0..200 {
            let mut l = LinkPower::default();
            let (lost, levels) = frames(&cfg, &mut l, |_, _| 95, -26, seed, 3000, 0);
            total_jumps += l.jumps as u32;
            let tail = &levels[1000..];
            avg_tail += tail.iter().map(|&v| v as f64).sum::<f64>() / tail.len() as f64;
            assert!(lost <= 1, "seed {seed}: {lost} frames given up on a clean channel");
        }
        avg_tail /= 200.0;
        // A given-up frame (0.05^4 = 6 in a million) is the only jump trigger here: over 600k
        // frames that is a handful of jumps at most.
        assert!(total_jumps <= 10, "{total_jumps} jumps over 200 clean runs");
        assert!(avg_tail <= 0x08 as f64 + 0.25, "average level after settling: {avg_tail:.2}");
    }

    /// A link that keeps dipping is not walked back into the dip every RETRY_WINDOWS: the failed
    /// level is remembered longer after each failure, up to MAX_BACKOFF doublings, and the
    /// back-off resets after BACKOFF_RESET_WINDOWS windows without one.
    #[test]
    fn repeated_jumps_back_off_and_the_back_off_resets() {
        let cfg = PowerCfg { start: 0x14, ..PowerCfg::default() };
        let mut l = LinkPower::default();
        // 0x08 always lossy (75 %), everything else clean.
        let curve = |lvl: u8, _f: usize| if lvl == 0x08 { 75 } else { 99 };
        let (_, levels) = frames(&cfg, &mut l, curve, -26, 7, 20_000, 0);
        let visits = levels.windows(2).filter(|w| w[1] == 0x08 && w[0] != 0x08).count();
        // Without a back-off the walk would re-enter 0x08 every ~33 windows (~40 visits here);
        // a recovering link leaves it alone until the back-off resets.
        assert!(visits <= 12, "{visits} visits to the lossy level");
        assert!(visits >= 4, "{visits} visits: the level is still retried");
        // A clean spell resets it.
        let (_, _) = frames(&cfg, &mut l, |_, _| 99, -26, 9, 12_000, 20_000);
        assert_eq!(l.backoff(), 0);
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
