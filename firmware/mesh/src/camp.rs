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
//! Two lamps that both sweep, in the same order at the same pace, could miss each other for
//! ever. So after a full round without finding the mesh a lamp either sweeps again or stays
//! on home for a whole round ([`STAY_US`]), by a coin of its own ([`stays`]): as soon as one
//! stays while the other sweeps, they meet. The first round always sweeps, so a mesh that
//! stands still (on an AP's channel) is found as fast as ever.
//!
//! The same search serves a lamp that has no AP although it may join one (the transport says
//! so, [`crate::MeshStack::search`]): no Wi-Fi credentials, or its router has been away.
//!
//! Lamps that hear each other are not lost, but the mesh may have moved without them: their
//! router took another channel and nobody heard the gateway go. So every advert says how old
//! its sender's last **contact** with a lamp on a router is, straight or through others
//! ([`CONTACT_UNIT_US`]). A lamp that has known a router in this mesh and whose contact is
//! [`STALE_US`] old looks around ([`Camp::scout`]): one dwell on another channel, then home
//! again, in its own slot, so one lamp of the group is away at a time and together they cover
//! the channels: for four minutes on end ([`FIRST_US`]), then once every ten minutes. The one
//! that finds fresher contact comes back first, announces the channel ([`TELL_US`]), and the
//! others follow. A mesh that never had a router never does any of this.
//!
//! Only time the radio listens counts (train 1227-485 mesh_invite: a camped member's own
//! Bluetooth connects kept it deaf for 7 s, it swept off the mesh's channel, and the sweep
//! cost every control for the rest of the phase): while this lamp's own Bluetooth connect
//! is pending the lost clock stands still, and a sweep's dwell starts again after it.

/// No frame of our mesh this long: the mesh moved (or this lamp did): sweep.
pub const CAMP_LOST_US: i64 = 8_000_000;
/// Dwell per channel while sweeping (just over one advert period).
pub const SWEEP_DWELL_US: i64 = 1_100_000;
/// A sweep's dwell from the first advert of our mesh that names a later key on: this lamp can't
/// read the beacons there yet, asks for the key every half second and waits for the answer (at 40 %
/// loss one pair in three gets through). Once per dwell, so that a sweep goes
/// on.
pub const ASK_DWELL_US: i64 = 6_000_000;
/// How long a waiting lamp stays on a channel: it stays where it
/// hears its mesh this long, then goes on to the next one where it does, once round in 13 s.
/// Shorter than an approval holds (membership.rs ADMITTED_US), so it is back in time for one.
pub const WAIT_US: i64 = 90_000_000;
/// A look at another channel while the group is at home. Shorter than a dwell: a lamp in contact
/// answers at once ([`ASK_US`]), and one on 1.19.5 sends an advert at least this often.
pub const LOOK_US: i64 = 1_000_000;
/// A sweep's first dwell, on home itself (two advert periods).
pub const HOME_DWELL_US: i64 = 2 * SWEEP_DWELL_US;
/// How long a lamp stays on home between two sweeps, when its coin says so: a round of the
/// other twelve channels and one dwell more, so another lamp's whole sweep falls inside it.
pub const STAY_US: i64 = 13 * SWEEP_DWELL_US;
/// Sweep order after home: the non-overlapping channels first (home skipped).
pub const SWEEP_ORDER: [u8; 13] = [1, 6, 11, 2, 3, 4, 5, 7, 8, 9, 10, 12, 13];

/// The age of a lamp's contact: 0 = on a router itself, then this much a step, rounded up (so
/// it only grows from lamp to lamp).
pub const CONTACT_UNIT_US: i64 = 4_300_000;
/// The age that says: older than any step, or never.
pub const NO_CONTACT: u8 = 14;
/// A lamp that doesn't say (up to 1.19.5). It must not keep the others from looking, and gets no
/// answer ([`answer`]).
pub const NOT_SAID: u8 = 15;
/// Taken off a contact at every hop, for the time an advert waits before it is sent: so what a
/// lamp takes from another is always older than what that one has, and lamps out of touch can't
/// keep each other's contact fresh.
pub const HOP_US: i64 = 500_000;
/// Contact older than this: look around.
pub const STALE_US: i64 = NO_CONTACT as i64 * CONTACT_UNIT_US;
/// One lamp's turn to look around: a dwell, and time to be back.
pub const SLOT_US: i64 = 1_500_000;
/// At least this many turns to a cycle, so a lamp is home three quarters of the time.
pub const MIN_CYCLE: i64 = 4;
/// The search after the last contact: three rounds of all channels even for one lamp whose
/// partner never looks (six for two lamps), since a look can miss the mesh. Then a short one
/// every [`AGAIN_US`], in which two lamps cover 12 of the 13 channels, another 12 each time.
pub const FIRST_US: i64 = 3 * SWEEP_ORDER.len() as i64 * MIN_CYCLE * SLOT_US;
pub const PASS_US: i64 = 6 * MIN_CYCLE * SLOT_US;
pub const AGAIN_US: i64 = 600_000_000;
/// How long the finder announces the channel at home before it goes there: one advert at once
/// and four more, since the next lamp may be away on its own look for the first ones.
pub const TELL_US: i64 = 4_000_000;

/// The group counts as driven this long after a control, an effect or a visitor's play came over
/// the mesh (topics don't count): with the router away the user drives it through one lamp.
pub const DRIVEN_US: i64 = 20_000_000;
/// How much later the search starts in a driven group. After that, and in the short searches later,
/// a lamp looks whatever comes over the mesh, or a program that sends for hours would keep the
/// group off the router. A control sent meanwhile comes again (`MeshStack::keep_again`).
pub const DRIVEN_MAX_US: i64 = 120_000_000;

/// The newest advert of the mesh.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Near {
    pub at_us: i64,
    pub channel: u8,
    /// Its sender's contact ([`CONTACT_UNIT_US`]).
    pub contact: u8,
}

/// Whose turn it is ([`Camp::scout`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Turn {
    /// The clock the group shares (mesh time; its own until synced).
    pub clock_us: i64,
    /// This lamp's place among the lamps that hear each other, and how many they are.
    pub rank: u8,
    pub of: u8,
    /// Not now: an app is connected here, or a timed change is close.
    pub hold: bool,
    /// Someone drives the group through another lamp ([`DRIVEN_US`]): the first looks wait, but no
    /// longer than [`DRIVEN_MAX_US`].
    pub driven: bool,
}

/// Whether to look around, `t` after the last contact.
fn in_burst(t: i64, driven: bool) -> bool {
    let from = STALE_US + if driven { DRIVEN_MAX_US } else { 0 };
    (from..from + FIRST_US).contains(&t) || t >= AGAIN_US && t % AGAIN_US < PASS_US
}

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
    /// Looks at another channel while the group is at home, and those that found the mesh.
    pub scouts: u16,
    pub scouted: u16,
}

/// No time yet ([`Camp`]'s packed `Option<i64>`s: this state lives in MESH ON's block,
/// mesh_ffi.rs BLOCK_MAX).
const NEVER: i64 = i64::MIN;
/// Not sweeping.
const NO_SWEEP: u8 = u8::MAX;
/// Sweeping: the first dwell, on home.
const HOME_SWEEP: u8 = u8::MAX - 1;
/// [`Camp::pos`]: a round goes through [`SWEEP_ORDER`] as it stands.
const LAST: u8 = SWEEP_ORDER.len() as u8 - 1;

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
    /// Full rounds swept since the mesh was lost (wraps).
    round: u8,
    /// Looking around: the channel the radio is on ([`NOWHERE`]: at home). Telling: home still.
    out: u8,
    telling: bool,
    /// Last contact with a lamp on a router ([`NEVER`]).
    contact_us: i64,
    /// When this look, or the telling, began. Sweeping: until when [`Camp::ask_here`] stays. Waiting to
    /// be let in, at home: when it began to wait here.
    leg_us: i64,
    /// Waiting to be let in ([`Camp::set_waiting`]).
    waiting: bool,
    /// It asked for a later key at home ([`Camp::ask_here`]): this sweep's rounds end there.
    asked_home: bool,
    /// Where a round starts and ends, an index into [`SWEEP_ORDER`]: its last channel; waiting to
    /// be let in: where this lamp waited last.
    pos: u8,
}

/// [`Camp::out`]: at home.
const NOWHERE: u8 = 0;

impl Default for Camp {
    fn default() -> Camp {
        Camp { started_us: NEVER, since_us: NEVER, stats: CampStats::default(), sweep_i: NO_SWEEP, round: 0, out: NOWHERE, telling: false, contact_us: NEVER, leg_us: NEVER, waiting: false, asked_home: false, pos: LAST }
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

/// Lamp `who`'s coin for round `round`: stay on home for it?
fn stays(who: u16, round: u8) -> bool {
    let mut x = ((who as u32) << 8 | round as u32).wrapping_add(1).wrapping_mul(0x9E37_79B1);
    x ^= x >> 15;
    x = x.wrapping_mul(0x85EB_CA77);
    (x >> 31) != 0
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
        self.end_look(NEVER);
    }

    /// Before every pass: whether this lamp still waits to be let into its mesh.
    /// [`Camp::step`] then stays for [`WAIT_US`].
    pub fn set_waiting(&mut self, waiting: bool) {
        if waiting != self.waiting {
            (self.waiting, self.pos) = (waiting, LAST);
            self.end_look(NEVER);
        }
    }

    fn end_look(&mut self, leg_us: i64) {
        self.out = NOWHERE;
        self.telling = false;
        self.leg_us = leg_us;
    }

    /// A lamp whose contact is `age` steps old was heard (0: this lamp is on its router now).
    pub fn contact(&mut self, now_us: i64, age: u8) {
        if age < NO_CONTACT {
            let hop = if age == 0 { 0 } else { HOP_US };
            self.contact_us = self.contact_us.max(now_us - i64::from(age) * CONTACT_UNIT_US - hop);
        }
    }

    /// This lamp's contact, as its adverts say it.
    pub fn contact_age(&self, now_us: i64, on_router: bool) -> u8 {
        match self.contact_us {
            _ if on_router => 0,
            NEVER => NO_CONTACT,
            t => ((now_us - t + CONTACT_UNIT_US - 1) / CONTACT_UNIT_US).clamp(1, i64::from(NO_CONTACT)) as u8,
        }
    }

    /// As a lamp of 1.19.5 or older, which knows no contact (the simulator's mixed mesh).
    #[doc(hidden)]
    pub fn forget_contact(&mut self) {
        self.contact_us = NEVER;
    }

    /// The channel the radio was on at `us`, up to a dwell ago (a frame waits a moment before it
    /// is read).
    pub fn channel_at(&self, us: i64, home: u8) -> u8 {
        if self.looking() && us >= self.leg_us {
            self.out
        } else if self.sweeping() && us >= self.since_us {
            self.sweep_channel(home).unwrap_or(home)
        } else {
            home
        }
    }

    /// On a look at another channel.
    pub fn looking(&self) -> bool {
        self.out != NOWHERE && !self.telling
    }

    /// The channel this lamp is about to leave for, announced at home.
    pub fn telling(&self) -> bool {
        self.telling
    }

    /// Look around while the group is at home but out of touch with the router. Some: the radio
    /// is this one's. `near`: the newest advert; `home`: where the group is (while telling: where
    /// it goes).
    pub fn scout(&mut self, now_us: i64, home: u8, near: Option<Near>, listening: bool, turn: Turn) -> Option<CampStep> {
        if self.sweeping() {
            (self.out, self.telling) = (NOWHERE, false);
            return None;
        }
        if self.telling {
            if now_us - self.leg_us < TELL_US {
                return Some(CampStep { channel: self.out, home: None });
            }
            self.end_look(NEVER);
            self.started_us = now_us; // (nothing heard there yet)
            return None;
        }
        // Remembered over a start: the clock runs from then.
        if self.contact_us == NEVER {
            self.contact_us = now_us - STALE_US;
        }
        if self.out != NOWHERE {
            let ch = self.out;
            if let Some(n) = near.filter(|n| n.at_us >= self.leg_us) {
                let to = if valid(n.channel) { n.channel } else { ch };
                // Fresher contact, or another group without: the lower channel gathers them.
                if to != home && (n.contact < NO_CONTACT || to < home) {
                    self.stats.scouted = self.stats.scouted.saturating_add(1);
                    self.out = home;
                    self.telling = true;
                    self.leg_us = now_us;
                    return Some(CampStep { channel: home, home: Some(to) });
                }
            }
            // By the clock, deaf or not (its own Bluetooth connect, a router sweep): one that waits
            // for the radio would still be away in the next lamp's turn. The next look makes up.
            if !turn.hold && now_us - self.leg_us < LOOK_US {
                return Some(CampStep { channel: ch, home: None });
            }
            self.end_look(now_us);
            // The time away is not time without the mesh.
            self.started_us = now_us;
            return None;
        }
        let t = now_us - self.contact_us;
        if !(in_burst(t, turn.driven) && listening && turn.of >= 2 && near.is_some_and(|n| now_us - n.at_us < CAMP_LOST_US / 2)) {
            return None;
        }
        let of = i64::from(turn.of).max(MIN_CYCLE);
        if turn.hold || (turn.clock_us.div_euclid(SLOT_US)).rem_euclid(of) != i64::from(turn.rank) || turn.clock_us.rem_euclid(SLOT_US) > SLOT_US - LOOK_US - 200_000 {
            return None;
        }
        // By the clock they share, not by a count of their own: a turn missed here or there would
        // set two lamps on the same channels. All 13, home too (then this turn is not used): the
        // odd number moves the list on by itself, so one lamp sees every channel though its
        // partner never looks, and no channel is left out where one round meets the next.
        let k = turn.clock_us.div_euclid(SLOT_US * of) * i64::from(turn.of) + i64::from(turn.rank);
        let to = SWEEP_ORDER[k.rem_euclid(SWEEP_ORDER.len() as i64) as usize];
        if to == home {
            return None;
        }
        self.leg_us = now_us;
        self.out = to;
        self.stats.scouts = self.stats.scouts.saturating_add(1);
        Some(CampStep { channel: to, home: None })
    }

    pub fn sweeping(&self) -> bool {
        self.sweep_i != NO_SWEEP
    }

    /// The channel the radio is on in a sweep, None when not sweeping. Adverts sent meanwhile
    /// announce this one: whoever hears them is on it too, and the lamp's home is where it
    /// just did not find anyone.
    pub fn sweep_channel(&self, home: u8) -> Option<u8> {
        self.sweeping().then(|| if self.sweep_i == HOME_SWEEP { home } else { SWEEP_ORDER[self.sweep_i as usize] })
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

    /// Sweeping, and an advert heard on this channel names a later key than this
    /// lamp's: stay for the answer ([`ASK_DWELL_US`]). False: not sweeping.
    pub fn ask_here(&mut self, now_us: i64) -> bool {
        if self.sweeping() && self.leg_us <= self.since_us {
            self.leg_us = now_us + ASK_DWELL_US;
            self.asked_home |= self.sweep_i == HOME_SWEEP;
        }
        self.sweeping()
    }

    /// Staying for that answer.
    pub fn asking(&self, now_us: i64) -> bool {
        self.sweeping() && !self.waiting && now_us < self.leg_us
    }

    /// The next channel of the sweep after index `i` (or after home: `None`), skipping home; None
    /// at the end of the round (`pos`).
    fn next(&self, home: u8, i: Option<usize>) -> Option<usize> {
        let (n, pos) = (SWEEP_ORDER.len(), usize::from(self.pos));
        let done = i.map_or(0, |i| (i + n - pos - 1) % n + 1);
        (done + 1..=n).map(|k| (pos + k) % n).find(|&j| SWEEP_ORDER[j] != home)
    }

    /// A lamp waits here now; the time it may do so runs on if it was here last.
    fn wait_at(&mut self, now_us: i64, ch: u8) {
        let pos = SWEEP_ORDER.iter().position(|&c| c == ch).map_or(LAST, |p| p as u8);
        if self.waiting && (self.leg_us == NEVER || pos != self.pos) {
            (self.pos, self.leg_us) = (pos, now_us);
        }
    }

    /// One pass. `home`: the persisted mesh channel; `heard_us`: the newest frame or advert
    /// of our mesh (any channel the radio was on); `announced`: the channel the freshest
    /// advert announces; `listening`: the radio listens on its channel this pass (false while
    /// this lamp's own Bluetooth connect holds it).
    /// `who`: this lamp's node id (its coin).
    pub fn step(&mut self, now_us: i64, who: u16, home: u8, heard_us: Option<i64>, announced: Option<u8>, listening: bool) -> CampStep {
        if self.started_us == NEVER {
            self.started_us = now_us;
        }
        if self.sweeping() {
            let since = self.since_us;
            let on = if self.sweep_i == HOME_SWEEP { home } else { SWEEP_ORDER[self.sweep_i as usize] };
            if heard_us.is_some_and(|t| t >= since) {
                // Found on the channel the radio is on (or the one its adverts announce).
                let ch = announced.filter(|&a| valid(a)).unwrap_or(on);
                self.wait_at(now_us, on);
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
            let dwell = match (self.sweep_i, self.round) {
                (HOME_SWEEP, 0) => HOME_DWELL_US,
                (HOME_SWEEP, r) if !self.waiting && !stays(who, r) => HOME_DWELL_US, // here to ask again
                (HOME_SWEEP, _) => STAY_US,
                _ => SWEEP_DWELL_US,
            };
            let dwell = if self.leg_us > since { dwell.max(self.leg_us - since) } else { dwell };
            if now_us - since >= dwell {
                self.stats.dwells = self.stats.dwells.saturating_add(1);
                let i = self.next(home, (self.sweep_i != HOME_SWEEP).then_some(self.sweep_i as usize)).or_else(|| {
                    if self.waiting {
                        // Nowhere else: home, for as long again if it hears any there.
                        (self.round, self.leg_us) = (1, NEVER);
                        return None;
                    }
                    // The round is over and nothing was heard: stay on home for one, or sweep on.
                    self.round = self.round.checked_add(1).unwrap_or(1);
                    if self.asked_home || stays(who, self.round) { None } else { self.next(home, None) }
                });
                let Some(i) = i else {
                    self.sweep_i = HOME_SWEEP;
                    self.since_us = now_us;
                    return CampStep { channel: home, home: None };
                };
                if self.waiting && i == usize::from(self.pos) {
                    self.leg_us = NEVER;
                }
                self.set_sweep(Some((i, now_us)));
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
        if self.leg_us == NEVER {
            self.wait_at(now_us, home);
        }
        let waited = self.waiting && now_us - self.leg_us >= WAIT_US;
        if now_us - last >= CAMP_LOST_US || waited {
            // Lost: sweep, home first (one missed advert is not a lost mesh). Waited long enough
            // where it hears adverts: on to the next channel.
            self.end_look(if self.waiting { self.leg_us } else { NEVER });
            self.sweep_i = HOME_SWEEP;
            self.asked_home = false;
            self.round = 0;
            self.since_us = now_us;
            if let Some(i) = self.next(home, None).filter(|_| waited) {
                // (+ 1: what this pass heard was still here.)
                self.set_sweep(Some((i, now_us + 1)));
                self.stats.sweeps = self.stats.sweeps.saturating_add(1);
                return CampStep { channel: SWEEP_ORDER[i], home: None };
            }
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
            assert_eq!(c.step(t, 7, 6, Some(t), Some(6), true), CampStep { channel: 6, home: None });
        }
        assert_eq!(c.stats, CampStats::default());
    }

    #[test]
    fn a_later_key_named_on_a_channel_lengthens_its_dwell() {
        let mut c = Camp::default();
        c.step(0, 7, 1, None, None, true);
        assert!(!c.ask_here(0), "not sweeping");
        let t0 = CAMP_LOST_US;
        c.step(t0, 7, 1, None, None, true);
        let t1 = t0 + HOME_DWELL_US;
        assert_eq!(c.step(t1, 7, 1, None, None, true).channel, 6);
        // Adverts all the time: 6 s from the first one, not from each.
        for k in 0..9 {
            assert!(c.ask_here(t1 + 500_000 + k * 600_000));
        }
        assert_eq!(c.step(t1 + 500_000 + ASK_DWELL_US - 1, 7, 1, None, None, true).channel, 6);
        let t2 = t1 + 500_000 + ASK_DWELL_US;
        assert_eq!(c.step(t2, 7, 1, None, None, true).channel, 11);
        assert_eq!(c.step(t2 + SWEEP_DWELL_US, 7, 1, None, None, true).channel, 2, "a dwell without one is as short as ever");
        // The key came: the beacons there can be read, and it is home.
        c.ask_here(t2 + SWEEP_DWELL_US + 100);
        let t3 = t2 + SWEEP_DWELL_US + 200;
        assert_eq!(c.step(t3 + 1, 7, 1, Some(t3), Some(2), true), CampStep { channel: 2, home: Some(2) });
    }

    #[test]
    fn asking_in_vain_is_short_and_the_round_ends_at_home() {
        // The adverts are on home and on 6 all the time; nobody answers.
        let (mut c, mut on, mut stays) = (Camp::default(), 0u8, [(0u8, 0i64); 80]);
        let mut n = 0;
        for t in (0..120_000_000i64).step_by(20_000) {
            let ch = c.step(t, 7, 1, None, None, true).channel;
            if (ch == 1 || ch == 6) && t % 1_000_000 == 0 {
                c.ask_here(t);
            }
            if c.sweeping() && ch != on {
                (on, n) = (ch, n + 1);
                stays[n].0 = ch;
            }
            stays[n].1 += 20_000;
        }
        let of = |ch: u8| stays[1..n].iter().filter(move |s| s.0 == ch).map(|s| s.1 / 1_000_000);
        for ch in [1, 6] {
            assert!(of(ch).count() >= 4 && of(ch).all(|s| s <= if ch == 1 { 15 } else { 7 }) && of(ch).filter(|&s| s <= 7).count() >= 3, "{ch}: {stays:?}");
        }
    }

    /// Adverts on `on(channel)` name what it returns, all the time. How long each channel was
    /// listened on until `until`, and the longest stretch away from `real`.
    fn waits(on: impl Fn(u8) -> Option<u8>, real: u8, until: i64) -> (i64, i64) {
        let mut c = Camp::default();
        let (mut home, mut ch, mut heard, mut said) = (6u8, 6u8, None, None);
        let (mut away, mut longest, mut there) = (0i64, 0i64, 0i64);
        for t in (0..until).step_by(20_000) {
            if t % 900_000 == 0 && on(ch).is_some() {
                (heard, said) = (Some(t), on(ch));
            }
            c.set_waiting(true);
            let s = c.step(t, 7, home, heard, said, true);
            home = s.home.unwrap_or(home);
            ch = s.channel;
            if ch == real {
                (away, there) = (0, there + 20_000);
            } else {
                away += 20_000;
            }
            longest = longest.max(away);
        }
        (there, longest)
    }

    #[test]
    fn a_waiting_lamp_stays_with_its_mesh_and_looks_elsewhere_now_and_then() {
        let hour = 3_600_000_000;
        let (there, longest) = waits(|c| (c == 6).then_some(6), 6, hour);
        assert!(longest <= 15_000_000, "{longest}");
        assert!(there * 100 / hour >= 84, "{there}");
    }

    #[test]
    fn a_waiting_lamp_goes_on_after_a_time() {
        let hour = 3_600_000_000;
        // The mesh is on 11. Others on one channel, naming it or another; on three; on all others.
        for (what, on, most) in [
            ("one", (|c| (c == 6 || c == 11).then_some(c)) as fn(u8) -> Option<u8>, 110),
            ("one, naming another", |c| if c == 6 { Some(5) } else { (c == 11).then_some(11) }, 110),
            ("one, naming one before it", |c| if c == 1 { Some(5) } else { (c == 11).then_some(11) }, 110),
            ("three", |c| [1, 6, 2, 11].contains(&c).then_some(c), 330),
            ("all", Some, 1_200),
        ] {
            let (there, longest) = waits(on, 11, hour);
            assert!(longest <= most * 1_000_000, "{what}: {} s away", longest / 1_000_000);
            assert!(there >= 2 * WAIT_US, "{what}: {} s there", there / 1_000_000);
        }
    }

    #[test]
    fn follows_the_channel_its_adverts_announce() {
        let mut c = Camp::default();
        assert_eq!(c.step(0, 7, 1, Some(0), Some(11), true), CampStep { channel: 11, home: Some(11) });
        assert_eq!(c.step(100, 7, 11, Some(100), Some(11), true), CampStep { channel: 11, home: None });
        assert_eq!(c.stats.followed, 1);
        // A stale advert never moves it.
        let mut d = Camp::default();
        assert_eq!(d.step(CAMP_LOST_US - 1, 7, 1, Some(-1), Some(11), true).home, None);
    }

    #[test]
    fn sweeps_when_lost_home_first_and_adopts_the_channel_it_finds() {
        let mut c = Camp::default();
        assert_eq!(c.step(0, 7, 1, None, None, true).channel, 1);
        // Nothing heard for CAMP_LOST_US: the sweep starts with two advert periods on home.
        assert_eq!(c.step(CAMP_LOST_US, 7, 1, None, None, true), CampStep { channel: 1, home: None });
        assert!(c.sweeping());
        assert_eq!(c.step(CAMP_LOST_US + HOME_DWELL_US - 1, 7, 1, None, None, true).channel, 1);
        let t1 = CAMP_LOST_US + HOME_DWELL_US;
        assert_eq!(c.step(t1, 7, 1, None, None, true).channel, 6, "then the others, home skipped");
        let t2 = t1 + SWEEP_DWELL_US;
        assert_eq!(c.step(t2, 7, 1, None, None, true).channel, 11);
        // An advert of our mesh heard on 11: home is 11.
        assert_eq!(c.step(t2 + 300_000, 7, 1, Some(t2 + 200_000), Some(11), true), CampStep { channel: 11, home: Some(11) });
        assert!(!c.sweeping());
        assert_eq!((c.stats.sweeps, c.stats.found), (1, 1));
        // A frame heard before the dwell began does not count as found.
        let mut d = Camp::default();
        d.step(0, 7, 1, None, None, true);
        d.step(CAMP_LOST_US, 7, 1, Some(0), None, true);
        assert!(d.sweeping());
        assert_eq!(d.step(CAMP_LOST_US + 1, 7, 1, Some(0), None, true).home, None);
    }

    #[test]
    fn a_wrong_guess_costs_only_the_home_dwell() {
        // Lost by mistake: the mesh is still on home and answers within the home dwell.
        let mut c = Camp::default();
        c.step(0, 7, 11, Some(0), Some(11), true);
        assert_eq!(c.step(CAMP_LOST_US, 7, 11, Some(0), Some(11), true).channel, 11);
        let t = CAMP_LOST_US + SWEEP_DWELL_US + 100_000; // one advert missed, the next heard
        assert_eq!(c.step(t, 7, 11, Some(t - 50_000), Some(11), true), CampStep { channel: 11, home: None });
        assert!(!c.sweeping());
        assert_eq!((c.stats.sweeps, c.stats.found, c.stats.dwells), (1, 1, 1), "never left home");
    }

    /// Two lamps that both lost the mesh meet, whatever their ids and however far apart
    /// their sweeps started: on one channel at once for a whole advert period (1 s).
    #[test]
    fn two_lamps_that_both_sweep_meet() {
        let (mut worst, mut slow) = (0, 0);
        for pair in 0..400u16 {
            let (ida, idb) = (pair.wrapping_mul(40_503) | 1, pair.wrapping_mul(25_173).wrapping_add(13_849));
            let late = pair as i64 * 73_000 % 20_000_000;
            let (ha, hb) = [(6, 1), (11, 6), (3, 9), (1, 11)][pair as usize % 4];
            let (mut a, mut b) = (Camp::default(), Camp::default());
            let (mut t, mut same) = (0i64, 0i64);
            while same < 1_000_000 {
                t += 20_000;
                assert!(t < 600_000_000, "pair {pair} ({ida:#x}, {idb:#x}) never met");
                let ca = a.step(t, ida, ha, None, None, true).channel;
                let cb = if t < late { 0 } else { b.step(t, idb, hb, None, None, true).channel };
                same = if ca == cb { same + 20_000 } else { 0 };
            }
            worst = worst.max(t);
            slow += (t > 120_000_000) as u32;
        }
        eprintln!("400 pairs: worst {} s, {slow} over 120 s", worst / 1_000_000);
        assert!(worst <= 300_000_000 && slow <= 20, "worst {worst} us, {slow} over 120 s");
    }

    #[test]
    fn a_sweep_announces_the_channel_it_is_on() {
        let mut c = Camp::default();
        c.step(0, 7, 11, None, None, true);
        assert_eq!(c.sweep_channel(11), None, "not sweeping: home");
        c.step(CAMP_LOST_US, 7, 11, None, None, true);
        assert_eq!(c.sweep_channel(11), Some(11));
        let on = c.step(CAMP_LOST_US + HOME_DWELL_US, 7, 11, None, None, true).channel;
        assert_eq!((on, c.sweep_channel(11)), (1, Some(1)));
    }

    #[test]
    fn the_sweep_visits_every_channel_and_wraps() {
        let mut c = Camp::default();
        let who = (0..).find(|&w| !stays(w, 1)).unwrap(); // sweeps again after the first round
        c.step(0, who, 1, None, None, true);
        let mut t = CAMP_LOST_US;
        let mut seen = std::vec::Vec::new();
        seen.push(c.step(t, who, 1, None, None, true).channel);
        t += HOME_DWELL_US;
        seen.push(c.step(t, who, 1, None, None, true).channel);
        for _ in 0..12 {
            t += SWEEP_DWELL_US;
            seen.push(c.step(t, who, 1, None, None, true).channel);
        }
        let mut u = seen.clone();
        u.sort();
        u.dedup();
        assert_eq!(u, (1..=13).collect::<std::vec::Vec<u8>>());
        assert_eq!(&seen[..4], &[1, 6, 11, 2]);
        assert_eq!(seen.iter().skip(1).filter(|&&ch| ch == 1).count(), 0, "home only once per round: {seen:?}");
        // Another lamp's coin says: stay on home for the second round.
        let (mut d, who) = (Camp::default(), (0..).find(|&w| stays(w, 1)).unwrap());
        d.step(0, who, 1, None, None, true);
        let mut t = CAMP_LOST_US;
        d.step(t, who, 1, None, None, true);
        t += HOME_DWELL_US;
        for _ in 0..12 {
            assert_ne!(d.step(t, who, 1, None, None, true).channel, 1);
            t += SWEEP_DWELL_US;
        }
        assert_eq!(d.step(t, who, 1, None, None, true).channel, 1);
        assert_eq!(d.step(t + STAY_US - 1, who, 1, None, None, true).channel, 1);
        assert_eq!(d.step(t + STAY_US, who, 1, None, None, true).channel, 6, "then it sweeps");
    }

    /// Train 1227-485 mesh_invite: a camped member's own Bluetooth connects (two, ~7 s) kept
    /// its radio deaf; the lost clock ran through them and it swept off the mesh's channel.
    #[test]
    fn its_own_bluetooth_connects_do_not_count_as_a_lost_mesh() {
        let mut c = Camp::default();
        let mut t = 0;
        while t <= 1_000_000 {
            c.step(t, 7, 11, Some(t), Some(11), true);
            t += 100_000;
        }
        let heard = t - 100_000;
        // 7 s deaf in its own connects, then 7 s of listening with nothing heard yet.
        while t < heard + 7_000_000 {
            assert_eq!(c.step(t, 7, 11, Some(heard), Some(11), false).channel, 11);
            t += 100_000;
        }
        while t < heard + 14_000_000 {
            assert_eq!(c.step(t, 7, 11, Some(heard), Some(11), true).channel, 11);
            assert!(!c.sweeping(), "swept at {t} µs: deaf time counted");
            t += 100_000;
        }
        // 8 s of listening without a frame: lost after all.
        while !c.sweeping() {
            c.step(t, 7, 11, Some(heard), Some(11), true);
            t += 100_000;
        }
        assert!(t - heard >= 7_000_000 + CAMP_LOST_US && t - heard <= 7_000_000 + CAMP_LOST_US + 300_000, "{}", t - heard);
    }

    #[test]
    fn a_dwell_starts_again_after_its_own_connect() {
        let mut c = Camp::default();
        c.step(0, 7, 1, None, None, true);
        c.step(CAMP_LOST_US, 7, 1, None, None, true);
        let t1 = CAMP_LOST_US + HOME_DWELL_US;
        assert_eq!(c.step(t1, 7, 1, None, None, true).channel, 6);
        // Deaf for most of the dwell on 6: it stays on 6 for a whole dwell of listening.
        assert_eq!(c.step(t1 + 1_000_000, 7, 1, None, None, false).channel, 6);
        assert_eq!(c.step(t1 + 1_000_000 + SWEEP_DWELL_US - 1, 7, 1, None, None, true).channel, 6);
        assert_eq!(c.step(t1 + 1_000_000 + SWEEP_DWELL_US, 7, 1, None, None, true).channel, 11);
    }

    fn turn(clock_us: i64, rank: u8, of: u8) -> Turn {
        Turn { clock_us, rank, of, hold: false, driven: false }
    }

    fn near(at_us: i64, channel: u8, contact: u8) -> Option<Near> {
        Some(Near { at_us, channel, contact })
    }

    /// Lamps out of touch tell each other their contact in a ring, each advert up to 0.4 s late:
    /// all of them are stale on time, none is kept fresh.
    #[test]
    fn a_ring_of_stale_lamps_cannot_refresh_itself() {
        let mut c = [Camp::default(); 5];
        c.iter_mut().for_each(|c| c.contact(1, 0));
        let mut late: Vec<(i64, usize, u8)> = Vec::new();
        for k in 1..4_000i64 {
            let now = 1 + k * 20_000;
            for i in 0..5usize {
                if (k + i as i64 * 7) % 40 == 0 {
                    late.push((now + (k * 37 % 21) * 20_000, (i + 1) % 5, c[i].contact_age(now, false)));
                }
            }
            late.retain(|&(at, to, age)| {
                if at <= now {
                    c[to].contact(now, age);
                }
                at > now
            });
            let real = now - 1;
            for l in &c {
                assert!(l.contact_us <= 1, "{} us newer than the last real contact, after {} s", l.contact_us - 1, real / 1_000_000);
                assert!(real <= STALE_US || l.contact_age(now, false) == NO_CONTACT);
            }
        }
    }

    /// A gateway that loses its router ages like any other lamp.
    #[test]
    fn a_gateway_without_its_router_ages() {
        let mut c = Camp::default();
        c.contact(5_000_000, 0);
        assert_eq!(c.contact_age(5_000_000, true), 0);
        assert_eq!(c.contact_age(6_000_000, false), 1);
        assert_eq!(c.contact_age(5_000_000 + STALE_US, false), NO_CONTACT);
    }

    /// Runs `c` at home on 6 with a neighbour as stale as itself; the looks begun, with their times.
    fn looks(c: &mut Camp, from: i64, to: i64, of: u8, hold: impl Fn(i64) -> bool) -> Vec<(i64, u8)> {
        let (mut v, mut out) = (Vec::new(), false);
        let mut now = from;
        while now < to {
            let t = Turn { hold: hold(now), ..turn(now, 0, of) };
            let s = c.scout(now, 6, near(now - 500_000, 6, NO_CONTACT).filter(|_| !out), true, t);
            if s.is_some() && !out {
                v.push((now, s.unwrap().channel));
            }
            out = s.is_some();
            now += 20_000;
        }
        v
    }

    /// Bursts get rarer down to one in ten minutes; an hour costs under 2 % of the time.
    #[test]
    fn looks_get_rarer_while_the_router_stays_away() {
        let mut c = Camp::default();
        c.contact(1, 0);
        let v = looks(&mut c, 1, 3_600_000_000, 2, |_| false);
        assert!(v[0].0 >= STALE_US, "first look after {} us", v[0].0);
        assert!(v.len() as i64 * LOOK_US < 3_600_000_000 / 50, "{} looks", v.len());
        assert!(v.iter().all(|x| x.0 < STALE_US + FIRST_US + 2 || (x.0 - 1) % AGAIN_US < PASS_US));
        // Contact again, and lost again: it looks again as soon as the first time.
        c.contact(3_600_000_000, 0);
        let v = looks(&mut c, 3_600_020_000, 3_700_000_000, 2, |_| false);
        assert!((STALE_US..STALE_US + 10_000_000).contains(&(v[0].0 - 3_600_000_000)));
    }

    /// Every group covers all other channels in the first passes, and so does one lamp whose
    /// partner never looks.
    #[test]
    fn the_looks_cover_every_channel() {
        for (of, lookers) in [(2u8, 2u8), (3, 3), (5, 5), (8, 8), (2, 1), (3, 1), (4, 1)] {
            let mut seen = [0u8; 14];
            for rank in 0..lookers {
                let mut c = Camp::default();
                c.contact(1, 0);
                let (mut now, mut out) = (1, false);
                while now < STALE_US + FIRST_US {
                    now += 20_000;
                    let s = c.scout(now, 6, near(now - 500_000, 6, NO_CONTACT).filter(|_| !out), true, turn(now, rank, of));
                    if let Some(s) = s.filter(|_| !out) {
                        seen[usize::from(s.channel)] += 1;
                    }
                    out = s.is_some();
                }
            }
            let least = (1..14).filter(|&c| c != 6).map(|c| seen[c]).min().unwrap();
            assert!(least >= if lookers == of { 4 } else { 1 }, "{lookers} of {of} look: {seen:?}");
            assert_eq!(seen[6], 0);
        }
    }

    /// An app connected or a timed change close: none begins, and one that is on ends at once.
    #[test]
    fn no_look_while_held() {
        let mut c = Camp::default();
        c.contact(1, 0);
        assert!(looks(&mut c, 1, 300_000_000, 2, |_| true).is_empty());
        let mut c = Camp::default();
        c.contact(1, 0);
        let first = looks(&mut c, 1, 200_000_000, 2, |_| false)[0].0;
        let mut c = Camp::default();
        c.contact(1, 0);
        let _ = looks(&mut c, 1, first + 40_000, 2, |_| false);
        assert!(c.scout(first + 60_000, 6, None, true, Turn { hold: true, ..turn(first + 60_000, 0, 2) }).is_none());
    }

    /// Driven all the time, a group looks two minutes later, as often as any, and again every ten
    /// minutes. Driven now and then, it does not miss its search.
    #[test]
    fn a_driven_group_looks_all_the_same() {
        let run = |driven: fn(i64) -> bool| {
            let mut c = Camp::default();
            c.contact(1, 0);
            let (mut v, mut out, mut now) = (Vec::new(), false, 1);
            while now < 3_600_000_000 {
                now += 20_000;
                let t = Turn { driven: driven(now), ..turn(now, 0, 2) };
                let s = c.scout(now, 6, near(now - 500_000, 6, NO_CONTACT).filter(|_| !out), true, t).is_some();
                if s && !out {
                    v.push(now);
                }
                out = s;
            }
            v
        };
        let (free, always) = (run(|_| false), run(|_| true));
        assert!((STALE_US + DRIVEN_MAX_US..STALE_US + DRIVEN_MAX_US + 13_000_000).contains(&always[0]), "first look after {} us", always[0]);
        assert!(always.len().abs_diff(free.len()) <= 4, "{} looks, {} undriven", always.len(), free.len());
        assert!(always.windows(2).all(|w| w[1] - w[0] < AGAIN_US));
        let on_and_off = run(|t| t % 90_000_000 < 45_000_000);
        assert!(on_and_off.iter().filter(|&&t| t < STALE_US + DRIVEN_MAX_US + FIRST_US).count() >= 13, "{on_and_off:?}");
    }

    /// The finder comes home and announces the channel before it goes there itself.
    #[test]
    fn the_finder_tells_the_others_first() {
        let mut c = Camp::default();
        c.contact(1, 0);
        let mut now = 1;
        let ch = loop {
            now += 20_000;
            if let Some(s) = c.scout(now, 6, near(now - 500_000, 6, NO_CONTACT), true, turn(now, 0, 2)) {
                break s.channel;
            }
        };
        let s = c.scout(now + 100_000, 6, near(now + 90_000, ch, 2), true, turn(now, 0, 2)).unwrap();
        assert_eq!(s, CampStep { channel: 6, home: Some(ch) });
        assert_eq!(c.scout(now + 1_000_000, ch, None, true, turn(now, 0, 2)), Some(CampStep { channel: 6, home: None }));
        assert_eq!(c.scout(now + 100_000 + TELL_US, ch, None, true, turn(now, 0, 2)), None);
        assert!(!c.telling());
    }

    /// Its radio deaf for 5 s in the middle of a look (#2342 review): the look ends on time all the
    /// same, before the next lamp's turn, and the lamp looks again later.
    #[test]
    fn a_deaf_radio_does_not_make_a_look_longer() {
        for deaf_after in [0, 100_000, 600_000, 1_000_000] {
            let mut c = Camp::default();
            c.contact(1, 0);
            let (mut now, mut began, mut first, mut looks) = (1, None, None, 0);
            while now < 200_000_000 {
                now += 20_000;
                let deaf = first.is_some_and(|f| (f + deaf_after..f + 5_000_000).contains(&now));
                let out = c.scout(now, 6, near(now - 500_000, 6, NO_CONTACT).filter(|_| began.is_none()), !deaf, turn(now, 0, 2)).is_some();
                match (out, began) {
                    (true, None) => {
                        began = Some(now);
                        first = first.or(Some(now));
                        looks += 1;
                    }
                    (true, Some(b)) => assert!(now - b < LOOK_US, "away for {} us, deaf after {deaf_after}", now - b),
                    (false, _) => began = None,
                }
            }
            assert!(looks > 5, "{looks} looks");
        }
    }

    /// Alone it is lost, not out of touch: the sweep's business.
    #[test]
    fn a_lone_lamp_does_not_look_around() {
        let mut c = Camp::default();
        c.contact(1, 0);
        assert!(looks(&mut c, 1, 300_000_000, 1, |_| false).is_empty());
    }
}
