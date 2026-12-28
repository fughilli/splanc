//! The mesh wall clock (RTC plan §3, PR-8; owner decision D-564: each lamp fires its own
//! rules on mesh-shared wall time).
//!
//! **One record** ([`WallRecord`]): `wall_minus_mesh_us` (UTC µs minus mesh µs at the same
//! instant), a generation, the node that sent it, the sender's clock source and error, and
//! the zone (a POSIX TZ rule and its IANA name, so a rule written for 07:00 fires at the same
//! local time on every member). Mesh time is shared by every member (tens of µs), so every
//! member that maps the same record through its own mesh-time fit agrees on wall time to
//! mesh-time accuracy, whatever the record's absolute error. A schedule then fires on the
//! same frame everywhere.
//!
//! **Origin.** Like the show epoch (desk #79), the gateway's admin session originates it, on
//! the admin-class port `CLOCK` (signed per receiver like `TIME_BASE`; envelope framing on a
//! dev mesh with no admin key). Only a gateway whose own clock came from somewhere other than
//! the mesh (SNTP, the app, a hardware RTC, a soft-reset carry-over) sends one: a record
//! never comes back around as its own source. [`WallMesh::due`] decides when: at once, again
//! when the gateway's wall clock has moved against mesh time by [`MOVE_US`] (its crystal
//! against the mesh's, or a new sample; at most every [`MIN_GAP_US`]), when its source or
//! zone changes, and every [`REFRESH_US`] for members that joined or rebooted since.
//!
//! **Members** keep the newest signed record of one origin ([`WallMesh::take`]: two gateways
//! can originate at once, and a member then keeps the better-ranked one instead of
//! alternating between them); the firmware offers it to
//! its software RTC as source `Mesh` (a member with a better source of its own, SNTP say,
//! keeps that for its display clock) and converts schedule instants through it, so every
//! member, the gateway included, fires a rule at the same mesh instant.

use crate::backhaul::NodeId;
use crate::codec::{R, W};
use crate::timesync::STEP_US;

/// Longest POSIX rule / IANA name carried (the player's own limit).
pub const TZ_MAX: usize = 64;
/// The record's wire version.
pub const VERSION: u8 = 1;
/// The largest encoded record.
pub const RECORD_MAX: usize = 1 + 4 + 2 + 8 + 4 + 1 + 1 + TZ_MAX + 1 + TZ_MAX + LATER;
/// What firmware after 1.19 appends: when it was sent, and who set it ([`WallRecord::encode`]).
pub const LATER: usize = 4 + 1 + 4 + 4;
/// The `ledmapper_clock::Source` wire value of a mesh-relayed sample (never re-originated).
pub const SOURCE_MESH: u8 = 2;
/// Re-send when the gateway's wall clock moved this far against mesh time.
pub const MOVE_US: i64 = 500;
/// ... but no more often than this.
pub const MIN_GAP_US: i64 = 2_000_000;
/// Re-send this often regardless (members that joined or rebooted since).
pub const REFRESH_US: i64 = 30_000_000;
/// A record whose sender's mesh time was further behind ours than this was made in another mesh
/// time, or it was long on its way ([`WallMesh::to_ours`]).
pub const LATE_US: i64 = 3_000_000;
/// The device's own wall-clock report older than this is not used to originate.
pub const LOCAL_STALE_US: i64 = 1_000_000;
/// How fast a held record's error grows, ppm (the sender's crystal against mesh time).
pub const DRIFT_PPM: i64 = 40;
/// A stated error from here up: the user went back to automatic, and this is still the time picked
/// before. It moves no other lamp's clock, and any automatic time replaces it.
pub const LEFT_US: u32 = 1 << 31;
/// A node that sent a record this recently ignores another gateway's (its own source is
/// at hand; members could otherwise see two gateways' records alternate).
pub const OWN_HOLD_US: i64 = 2 * REFRESH_US;
/// A record without a stamp that is older than the one held this shortly after it is a late one.
const LATE_OLD_US: i64 = 10_000_000;

/// `STATUS` port tag of a [`ClockStatus`] (next to the status `0x23` and topology `0x24`).
pub const T_CLOCK_STATUS: u8 = 0x25;
/// `STATUS` port tag of a [`WallRecord`] a member sends a gateway that knew less.
pub const T_CLOCK_TELL: u8 = 0x2a;
/// A member's clock status goes out this often, and on a change (at most every
/// [`MIN_GAP_US`]).
pub const STATUS_EVERY_US: i64 = 60_000_000;

/// A member's wall clock as the gateway lists it (`MeshMember.clock_*`): its own small
/// message, so an older gateway still decodes the 27-byte status.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ClockStatus {
    /// `ClockSource` (0 = not set, 2 = the mesh's record).
    pub source: u8,
    /// Its error bound, ms (saturating; 0 while not set).
    pub err_ms: u32,
    /// The mesh record it maps schedules through (generation, sender; 0 = none).
    pub gen: u32,
    pub origin: NodeId,
}

impl ClockStatus {
    pub const LEN: usize = 1 + 1 + 4 + 4 + 2;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let mut w = W::new(out);
        w.u8(T_CLOCK_STATUS).u8(self.source).u32(self.err_ms).u32(self.gen).u16(self.origin);
        w.done()
    }

    /// Later versions may append fields: ignored.
    pub fn decode(b: &[u8]) -> Option<ClockStatus> {
        let mut r = R::new(b);
        if r.u8()? != T_CLOCK_STATUS {
            return None;
        }
        Some(ClockStatus { source: r.u8()?, err_ms: r.u32()?, gen: r.u32()?, origin: r.u16()? })
    }

    /// Worth an early broadcast: the source or the record changed, or the error moved by
    /// more than a factor of two.
    pub fn differs(&self, o: &ClockStatus) -> bool {
        let (a, b) = (self.err_ms.max(1), o.err_ms.max(1));
        self.source != o.source || self.gen != o.gen || self.origin != o.origin || a > 2 * b || b > 2 * a
    }
}

/// A time zone: the POSIX rule (`""` = UTC) and its IANA name (display only).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Zone {
    rule: [u8; TZ_MAX],
    rule_len: u8,
    name: [u8; TZ_MAX],
    name_len: u8,
}

impl Default for Zone {
    fn default() -> Self {
        Self::UTC
    }
}

impl Zone {
    pub const UTC: Zone = Zone { rule: [0; TZ_MAX], rule_len: 0, name: [0; TZ_MAX], name_len: 0 };

    /// None if either part is longer than [`TZ_MAX`].
    pub fn new(rule: &[u8], name: &[u8]) -> Option<Zone> {
        if rule.len() > TZ_MAX || name.len() > TZ_MAX {
            return None;
        }
        let mut z = Zone::UTC;
        z.rule[..rule.len()].copy_from_slice(rule);
        z.rule_len = rule.len() as u8;
        z.name[..name.len()].copy_from_slice(name);
        z.name_len = name.len() as u8;
        Some(z)
    }

    pub fn rule(&self) -> &[u8] {
        &self.rule[..self.rule_len as usize]
    }

    pub fn name(&self) -> &[u8] {
        &self.name[..self.name_len as usize]
    }

    /// FNV-1a over both parts (what a sent record remembers of its zone).
    pub fn hash(&self) -> u32 {
        let mut h = 2_166_136_261u32;
        for &b in self.rule().iter().chain([0xffu8].iter()).chain(self.name()) {
            h = (h ^ u32::from(b)).wrapping_mul(16_777_619);
        }
        h
    }
}

/// Which of two gateways' records counts: the smaller error, in classes (up to 100 ms, up to 1 s,
/// more, [`LEFT_US`]), then the lower node id. In classes, because the errors change with every record: two
/// good clocks a little apart would take turns.
fn rank(r: &WallRecord) -> (u8, NodeId) {
    (u8::from(r.err_us > 100_000) + u8::from(r.err_us > 1_000_000) + u8::from(r.err_us >= LEFT_US), r.origin)
}

/// What the user last decided about the time, or about the zone.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum By {
    /// Nothing known: the app's own sync, SNTP, an RTC chip, or firmware that doesn't say.
    #[default]
    Unstated = 0,
    /// Picked by the user: beats everything but a later decision.
    Picked = 1,
    /// Back to the automatic one: beats what was picked before, itself gives way to any.
    Automatic = 2,
}

/// A decision and which one it was. No clock is involved: the user may just have changed it.
///
/// `stamp`: a count in the upper 16 bits, one more than the highest known on the lamp it was made
/// on, and that lamp's id in the lower 16. So a choice made where the earlier ones are known is
/// the later one, and of two made at once (or on lamps that couldn't hear each other) with the same
/// count, every lamp takes the one made on the lamp with the higher id. The count wraps: only the
/// distance between two counts matters. 0: none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Decision {
    pub by: By,
    pub stamp: u32,
}

/// Whether stamp `a` is the later one. A count goes on from 65535 to 1.
fn later(a: u32, b: u32) -> core::cmp::Ordering {
    let ahead = ((a >> 16) as u16).wrapping_sub((b >> 16) as u16) as i16;
    ahead.cmp(&0).then((a as u16).cmp(&(b as u16)))
}

impl Decision {
    fn new(by: u8, stamp: u32) -> Decision {
        match by & 3 {
            1 if stamp != 0 => Decision { by: By::Picked, stamp },
            2 if stamp != 0 => Decision { by: By::Automatic, stamp },
            _ => Decision::default(),
        }
    }

    /// From the firmware's stored form.
    pub fn from_parts(by: u8, stamp: u32) -> Decision {
        Decision::new(by, stamp)
    }

    /// The stamp of the choice made now on lamp `me`, which knows `a` and `b`.
    pub fn next(a: &Decision, b: &Decision, me: NodeId) -> u32 {
        let last = if later(a.stamp, b.stamp).is_gt() { a.stamp } else { b.stamp };
        ((last >> 16) as u16).checked_add(1).map_or(1 << 16, |n| u32::from(n) << 16) | u32::from(me)
    }

    /// Both, folded: differs when either changed.
    fn mark(time: &Decision, place: &Decision) -> u32 {
        (time.stamp ^ time.by as u32).wrapping_mul(16_777_619) ^ place.stamp ^ (place.by as u32) << 30
    }

    /// Made after `o` (Greater), before it (Less: `o` wins over it), or neither.
    pub fn after(&self, o: &Decision) -> core::cmp::Ordering {
        match (self.by, o.by) {
            (By::Unstated, By::Unstated | By::Automatic) => core::cmp::Ordering::Equal,
            (By::Unstated, By::Picked) => core::cmp::Ordering::Less,
            (_, By::Unstated) => core::cmp::Ordering::Greater,
            _ => later(self.stamp, o.stamp),
        }
    }
}

/// The wall clock on mesh time (module docs). Body of the `CLOCK` port.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WallRecord {
    pub gen: u32,
    pub origin: NodeId,
    /// UTC µs minus mesh µs.
    pub wall_minus_mesh_us: i64,
    /// The sender's error bound when it sent it (its wall clock's plus its mesh time's), µs.
    pub err_us: u32,
    /// The sender's clock source (`ledmapper_clock::Source` wire value; never [`SOURCE_MESH`]).
    pub source: u8,
    pub zone: Zone,
    /// What the user decided about the time and about the zone.
    pub time: Decision,
    pub place: Decision,
}

impl WallRecord {
    /// `ver ‖ gen ‖ origin ‖ wall−mesh ‖ err ‖ source ‖ rule_len ‖ rule ‖ name_len ‖ name ‖
    /// sent_ms ‖ set_by ‖ time_set ‖ zone_set`.
    ///
    /// The last four ([`LATER`]) are not in firmware up to 1.19, which ignores them.
    ///
    /// - `sent_ms` (u32): the sender's mesh time now, ms (wraps), so a member with another mesh
    ///   time can tell ([`WallMesh::to_ours`]).
    ///
    /// The other three say what the user decided ([`Decision`]); 1.20 before that sent 0.
    ///
    /// - `set_by` (u8): bits 0..1 the user's last decision about the time, bits 2..3 about the
    ///   zone: 0 not stated, 1 picked by the user, 2 back to automatic, 3 reserved (read as 0).
    ///   Bits 4..7 are sent as 0 and ignored.
    /// - `time_set`, `zone_set` (u32): their stamps. 0: not stated.
    pub fn encode(&self, sent_mesh_us: i64, out: &mut [u8]) -> Option<usize> {
        let mut w = W::new(out);
        w.u8(VERSION).u32(self.gen).u16(self.origin).i64(self.wall_minus_mesh_us).u32(self.err_us).u8(self.source);
        w.u8(self.zone.rule_len).put(self.zone.rule()).u8(self.zone.name_len).put(self.zone.name()).u32((sent_mesh_us / 1000) as u32).u8(self.time.by as u8 | (self.place.by as u8) << 2).u32(self.time.stamp).u32(self.place.stamp);
        w.done()
    }

    /// The record, and when it was sent (the sender's mesh time, ms) if it says so. A later
    /// version may append fields: they are ignored.
    pub fn decode(b: &[u8]) -> Option<(WallRecord, Option<u32>)> {
        let mut r = R::new(b);
        if r.u8()? < VERSION {
            return None;
        }
        let (gen, origin, wmm, err_us, source) = (r.u32()?, r.u16()?, r.i64()?, r.u32()?, r.u8()?);
        let n = r.u8()? as usize;
        let rule = r.take(n)?;
        let m = r.u8()? as usize;
        let name = r.take(m)?;
        let zone = Zone::new(rule, name)?;
        let sent_ms = r.u32();
        let mut later = || Some((r.u8()?, r.u32()?, r.u32()?));
        let (by, time_s, zone_s) = later().unwrap_or_default();
        let (time, place) = (Decision::new(by, time_s), Decision::new(by >> 2, zone_s));
        (source != SOURCE_MESH).then_some((WallRecord { gen, origin, wall_minus_mesh_us: wmm, err_us, source, zone, time, place }, sent_ms))
    }

    /// UTC µs at mesh instant `mesh_us`.
    pub fn wall_at(&self, mesh_us: i64) -> i64 {
        mesh_us.saturating_add(self.wall_minus_mesh_us)
    }

    /// The mesh instant of UTC µs `unix_us`.
    pub fn mesh_at(&self, unix_us: i64) -> i64 {
        unix_us.saturating_sub(self.wall_minus_mesh_us)
    }
}

/// The device's own wall clock, as the firmware reports it each pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocalWall {
    /// UTC µs at local (device clock) µs `at_us`.
    pub unix_us: i64,
    pub at_us: i64,
    /// Its error bound now, µs.
    pub err_us: i64,
    /// `ledmapper_clock::Source` wire value.
    pub source: u8,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WallStats {
    /// Records this node sent (gateway).
    pub sent: u32,
    /// Signed records taken (member), and ones ignored because this node is originating.
    pub taken: u32,
    pub ignored: u32,
    /// `CLOCK` bodies that did not decode.
    pub bad: u32,
}

/// What a sent record was, to judge when the next is due.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Sent {
    at_us: i64,
    wmm: i64,
    source: u8,
    zone: u32,
    /// How many members it was signed for.
    to: u8,
    /// The decisions in it ([`Decision::mark`]).
    decided: u32,
}

/// The mesh wall clock's state on one node (in the stack; ~0.5 KB).
#[derive(Clone, Copy, Debug, Default)]
pub struct WallMesh {
    /// The record in force: the newest signed one, or the one this node sent.
    pub rec: Option<WallRecord>,
    /// Local µs `rec` was taken or sent.
    pub rec_us: i64,
    /// `rec` is this node's own.
    pub own: bool,
    /// The device's wall clock (firmware report) and zone; whether the firmware reports one
    /// at all (a device without a wall clock sends no clock status).
    pub local: Option<LocalWall>,
    pub reported: bool,
    pub zone: Zone,
    sent: Option<Sent>,
    /// The record sent last moved the clock by more than [`STEP_US`]: once more, soon.
    again: bool,
    /// How late (µs) a record came that waits for a second one ([`WallMesh::to_ours`]; 0: none).
    doubt_us: i64,
    /// `sent_ms` of the record in force (None: from firmware up to 1.19).
    stamp: Option<u32>,
    /// The user's decisions known here, with the time and zone in `rec` (the firmware keeps the
    /// zone's over a restart, next to the zone).
    pub time: Decision,
    pub place: Decision,
    /// The time that was picked was picked on this lamp: its own clock runs on it.
    picked_here: bool,
    /// A record that lost to what is known here came from this gateway: tell it.
    tell: Option<NodeId>,
    /// When it was last told (local ms, never 0; 0: not yet).
    told_ms: u32,
    /// The clock status last broadcast, and when.
    status_sent: Option<(ClockStatus, i64)>,
    pub stats: WallStats,
    /// Simulator: sends and reads records as firmware up to 1.19 does.
    #[cfg(feature = "host")]
    pub v1: bool,
    /// Records sent to a gateway that knew less ([`WallMesh::tells`]).
    #[cfg(feature = "host")]
    pub told: u32,
}

impl WallMesh {
    pub const fn new() -> WallMesh {
        WallMesh { rec: None, rec_us: 0, own: false, local: None, reported: false, zone: Zone::UTC, sent: None, again: false, doubt_us: 0, stamp: None, time: Decision { by: By::Unstated, stamp: 0 }, place: Decision { by: By::Unstated, stamp: 0 }, picked_here: false, tell: None, told_ms: 0, status_sent: None, stats: WallStats { sent: 0, taken: 0, ignored: 0, bad: 0 }, #[cfg(feature = "host")] v1: false, #[cfg(feature = "host")] told: 0 }
    }

    /// Forget everything (left the mesh).
    pub fn clear(&mut self) {
        *self = WallMesh { stats: self.stats, #[cfg(feature = "host")] v1: self.v1, ..WallMesh::new() };
    }

    /// The device's wall clock now (None: invalid) and its zone.
    pub fn set_local(&mut self, l: Option<LocalWall>, zone: Zone) {
        self.local = l;
        self.zone = zone;
        self.reported = true;
    }

    /// What this node would send at local `now_us` with mesh time `mesh_us`, if it may
    /// originate (its own clock is valid, fresh, and not from the mesh).
    pub fn candidate(&self, now_us: i64, mesh_us: i64, mesh_err_us: i64) -> Option<WallRecord> {
        let own = |l: &LocalWall| l.source != SOURCE_MESH && l.source != 0;
        let left = self.left();
        if let (true, false, Some(r)) = (left || self.time.by == By::Picked, self.local.as_ref().is_some_and(own), self.rec) {
            // Picked through another lamp: that time, until an automatic one close to it keeps this
            // lamp's clock right. Automatic again, but none has come yet: the others hear so.
            let err = self.err_now(now_us, mesh_err_us)?.max(if left { LEFT_US.into() } else { 0 });
            return Some(WallRecord { gen: 0, origin: 0, err_us: err.clamp(0, u32::MAX as i64) as u32, zone: self.zone_known(), time: self.time, place: self.place, ..r });
        }
        let l = self.local.filter(|_| left || !self.on_left())?;
        if l.source == SOURCE_MESH || l.source == 0 || now_us.saturating_sub(l.at_us).abs() > LOCAL_STALE_US {
            return None;
        }
        let unix_now = l.unix_us.saturating_add(now_us - l.at_us);
        let err = l.err_us.saturating_add(mesh_err_us.clamp(0, 1_000_000)).clamp(0, u32::MAX as i64) as u32;
        Some(WallRecord { gen: 0, origin: 0, wall_minus_mesh_us: unix_now - mesh_us, err_us: err, source: l.source, zone: self.zone_known(), time: self.time, place: self.place })
    }

    /// Automatic again, and this lamp's clock still runs on the time picked before.
    fn on_left(&self) -> bool {
        self.time.by == By::Automatic && self.local.is_some_and(|l| l.err_us >= LEFT_US.into())
    }

    /// ... and no automatic time has come. (The firmware's clock takes one from the record a pass
    /// after it came: what is left on it until then, its zone too, is not to go out any more.)
    fn left(&self) -> bool {
        self.on_left() && (self.own || self.rec.is_none_or(|r| r.err_us >= LEFT_US))
    }

    /// The zone in force: the picked one, else the device's.
    fn zone_known(&self) -> Zone {
        self.rec.filter(|_| self.place.by == By::Picked).map_or(self.zone, |r| r.zone)
    }

    /// Whether `c` (from [`WallMesh::candidate`]) should go out now.
    /// `to`: how many members it would be signed for: ones that came into the session since the
    /// last record don't wait for the refresh.
    pub fn due(&self, now_us: i64, c: &WallRecord, to: u8) -> bool {
        let Some(s) = self.sent else { return true };
        let since = now_us - s.at_us;
        if !(0..REFRESH_US).contains(&since) {
            return true;
        }
        if s.decided != Decision::mark(&c.time, &c.place) {
            return true; // the user's: at once
        }
        let changed = s.source != c.source || s.zone != c.zone.hash() || (c.wall_minus_mesh_us - s.wmm).abs() > MOVE_US;
        (changed || self.again || to > s.to) && since >= MIN_GAP_US
    }

    /// Mesh time jumped here by `d_us` ([`crate::meshtime::MeshTime::take_yielded`]): the
    /// record in force was made in the old one. It keeps its instant, so the lamp's clock (and
    /// its schedules) don't jump along until the next record.
    pub fn rebase(&mut self, d_us: i64) {
        if let Some(r) = self.rec.as_mut() {
            r.wall_minus_mesh_us = r.wall_minus_mesh_us.saturating_sub(d_us);
        }
    }

    /// `c` went out (or there was nobody to send it to) at `now_us`: it is the record in
    /// force here. Returns it with its generation and origin.
    pub fn sent(&mut self, now_us: i64, me: NodeId, mut c: WallRecord, to: u8) -> WallRecord {
        c.gen = self.rec.map_or(0, |r| r.gen).wrapping_add(1);
        c.origin = me;
        self.again = self.sent.is_some_and(|s| (c.wall_minus_mesh_us - s.wmm).abs() > STEP_US || s.zone != c.zone.hash());
        self.sent = Some(Sent { at_us: now_us, wmm: c.wall_minus_mesh_us, source: c.source, zone: c.zone.hash(), to, decided: Decision::mark(&c.time, &c.place) });
        self.rec = Some(c);
        self.rec_us = now_us;
        self.own = true;
        self.stats.sent += 1;
        c
    }

    /// `r` left its gateway before the record in force did (it took a longer way): it must not
    /// undo a newer choice. A gateway that restarted counts from 1 again, but sends later. A
    /// record without a stamp (firmware up to 1.19) can only be late shortly after the newer one.
    pub fn late(&mut self, now_us: i64, r: &WallRecord, sent_ms: Option<u32>) -> bool {
        let since = now_us - self.rec_us;
        let late = !self.own
            && since < OWN_HOLD_US
            && self.rec.is_some_and(|h| h.origin == r.origin && (r.gen.wrapping_sub(h.gen) as i32) < 0)
            && match (sent_ms, self.stamp) {
                (Some(s), Some(h)) => (s.wrapping_sub(h) as i32) < 0,
                _ => since < LATE_OLD_US,
            };
        self.stats.ignored += u32::from(late);
        late
    }

    /// The record just taken was sent at `sent_ms` ([`WallMesh::late`]).
    pub fn stamped(&mut self, sent_ms: Option<u32>) {
        self.stamp = sent_ms;
    }

    /// A record on its way in, turned into this member's mesh time. The sender's can be another
    /// one: two parts of a mesh that just met, not settled yet. Taken as it is, the record would
    /// move the clock by the gap between the two; refused, a clock the user sets would not take
    /// effect. Its stamp `sent_ms` tells them apart.
    ///
    /// `mesh_us`: our mesh time now; `gap_us`: the other time heard minus ours
    /// ([`crate::meshtime::MeshTime::gap_us`]; 0: none). None: wait for the second copy, which
    /// the gateway sends after [`MIN_GAP_US`]; only while no other time is heard and the sender's
    /// is well behind ours, which one long on its way looks like too. Its zone is taken already.
    pub fn to_ours(&mut self, mesh_us: i64, gap_us: i64, mut r: WallRecord, sent_ms: Option<u32>) -> Option<WallRecord> {
        let waited = core::mem::take(&mut self.doubt_us);
        // Firmware up to 1.19 doesn't say: as it always was.
        let Some(sent_ms) = sent_ms else { return Some(r) };
        // On its way for this long if made in our time, for `late + gap` if in the other.
        let late = i64::from(((mesh_us / 1000) as u32).wrapping_sub(sent_ms) as i32) * 1000;
        let fits = |l: i64| (-STEP_US..=LATE_US).contains(&l);
        let had = self.rec.filter(|_| !self.own).map(|h| h.wall_minus_mesh_us);
        let shift = if gap_us.abs() > STEP_US {
            match (fits(late), fits(late + gap_us)) {
                (false, true) => gap_us,
                (true, true) => {
                    // The times are close together: a refresh is the reading that leaves the
                    // clock where it is, else the one that was faster here.
                    let near = |d: i64| had.is_some_and(|h| (r.wall_minus_mesh_us + d - h).abs() < gap_us.abs() / 4);
                    if near(gap_us) || !near(0) && gap_us < 0 {
                        gap_us
                    } else {
                        0
                    }
                }
                _ => 0,
            }
        } else if late < -STEP_US {
            -late // from the future: another time, not heard yet; exact with the next record
        } else if late > LATE_US && had.is_some_and(|h| (r.wall_minus_mesh_us - h).abs() > STEP_US) {
            if waited == 0 {
                self.doubt_us = late;
                self.stamp = Some(sent_ms);
                if let Some(h) = self.rec.as_mut() {
                    h.gen = r.gen; // (the firmware looks at a new generation)
                    if r.place.after(&self.place).is_ge() {
                        h.zone = r.zone;
                        if r.place.by != By::Unstated {
                            self.place = r.place;
                        }
                    }
                }
                return None;
            }
            // As late again: that is no delay.
            if (late - waited).abs() < LATE_US / 2 {
                -late
            } else {
                0
            }
        } else {
            0
        };
        r.wall_minus_mesh_us = r.wall_minus_mesh_us.saturating_add(shift);
        Some(r)
    }

    /// The user decided something on this lamp, `me`: the time (`Picked`:
    /// [`WallMesh::set_local`] has it, or back to `Automatic`), the zone, or both.
    pub fn decide(&mut self, me: NodeId, time: Option<By>, zone: Option<Zone>) {
        let stamp = Decision::next(&self.time, &self.place, me);
        if let Some(by) = time {
            self.leaves(by);
            self.time = Decision { by, stamp };
            self.picked_here = by == By::Picked;
        }
        if let Some(z) = zone {
            self.place = Decision { by: By::Picked, stamp };
            self.zone = z;
            if let Some(r) = self.rec.as_mut() {
                r.zone = z;
            }
        }
        self.tell_gateway();
    }

    /// What the user decided on this lamp, stamped by its clock ([`WallMesh::decide`]'s rule), or
    /// what it kept over a restart: in force here where it is later than what the mesh knows.
    pub fn load(&mut self, time: Decision, place: Decision, zone: Zone) {
        if time.after(&self.time).is_gt() {
            self.leaves(time.by);
            self.time = time;
            self.picked_here = time.by == By::Picked;
        }
        if place.after(&self.place).is_gt() {
            (self.place, self.zone) = (place, zone);
            if let Some(r) = self.rec.as_mut() {
                r.zone = zone;
            }
        }
        self.tell_gateway();
    }

    /// The time is `by`'s from now on. Automatic after a picked one: the record in force still
    /// has that, and must not go out as an automatic one. Nor must the firmware's last report of
    /// a clock that runs on it: it knows only from the next pass on that this one is over.
    fn leaves(&mut self, by: By) {
        if self.picked_here && by == By::Automatic {
            self.local = None;
        }
        if let (By::Picked, By::Automatic, Some(r)) = (self.time.by, by, self.rec.as_mut()) {
            r.err_us = r.err_us.max(LEFT_US);
        }
    }

    /// Decided on this lamp: the gateway whose record is in force here hears it at once, not only in
    /// answer to its next one (up to 30 s).
    fn tell_gateway(&mut self) {
        if let Some(r) = self.rec.filter(|_| !self.own) {
            self.tell = Some(r.origin);
        }
    }

    /// While the picked time runs on this lamp's clock, but another gateway's record is in force
    /// here: that one says the picked time too, for this lamp's schedules and for
    /// [`WallMesh::tells`].
    pub fn follow_pick(&mut self, now_us: i64, mesh_us: i64, mesh_err_us: i64) {
        if !self.picked_here || self.own {
            return;
        }
        if let (Some(c), Some(h)) = (self.candidate(now_us, mesh_us, mesh_err_us), self.rec.as_mut()) {
            (h.wall_minus_mesh_us, h.source, h.err_us, h.time) = (c.wall_minus_mesh_us, c.source, c.err_us, c.time);
        }
    }

    /// The user's decisions known here: about the time, about the zone, and the zone.
    pub fn decided(&self) -> (Decision, Decision, Zone) {
        (self.time, self.place, self.zone_known())
    }

    /// A signed record from the admin session (members), or one a member told this gateway. True
    /// if anything of it is now in force. The time and the zone are judged one by one: the later
    /// decision of the user wins; without one on either side, the better-ranked origin.
    pub fn take(&mut self, now_us: i64, me: NodeId, r: WallRecord) -> bool {
        use core::cmp::Ordering::{Equal, Greater, Less};
        if r.origin == me {
            return false;
        }
        let have = self.rec;
        let (time, zone) = (r.time.after(&self.time), r.place.after(&self.place));
        // Also what is automatic again: the next choice made there has to count on from it.
        let unheard = |a: &Decision, b: &Decision| a.by == By::Unstated && b.by == By::Automatic;
        if time == Less || zone == Less || unheard(&r.time, &self.time) || unheard(&r.place, &self.place) {
            self.tell = Some(r.origin);
        }
        let ranks = self.ranks(now_us, &r);
        let newer = |o| o == Greater || o == Equal && ranks;
        let (time, zone) = (newer(time), newer(zone));
        if !time && !zone {
            self.stats.ignored += 1;
            return false;
        }
        let mut n = r;
        // Back to automatic, decided on a lamp that told this gateway: its time is no better,
        // unless what this gateway has is left of a picked one.
        let left = self.time.by == By::Picked || have.is_some_and(|h| h.err_us >= LEFT_US);
        let keep = time && self.own && r.time.by == By::Automatic && (!left || r.err_us >= LEFT_US);
        if time {
            if self.picked_here && r.time.by == By::Automatic {
                self.local = None; // (see `leaves`)
            }
            self.picked_here = false;
            if r.time.by != By::Unstated {
                if r.time != self.time && !keep {
                    self.local = None; // the firmware's clock is still on what was before
                }
                self.time = r.time;
            }
        }
        if let Some(h) = have.filter(|_| keep || !time) {
            (n.wall_minus_mesh_us, n.source, n.time) = (h.wall_minus_mesh_us, h.source, self.time);
            n.err_us = self.err_now(now_us, 0).unwrap_or(0).clamp(if keep && left { LEFT_US.into() } else { 0 }, u32::MAX as i64) as u32;
        }
        if zone {
            if r.place.by != By::Unstated {
                self.place = r.place;
            }
        } else {
            (n.zone, n.place) = (have.map_or(self.zone, |h| h.zone), self.place);
        }
        self.rec = Some(n);
        self.rec_us = now_us;
        self.own = false;
        self.stats.taken += 1;
        true
    }

    /// Between records without a decision: whether `r` replaces the one in force.
    fn ranks(&self, now_us: i64, r: &WallRecord) -> bool {
        // An automatic time ends what was left of a picked one, this node's own word too.
        if r.err_us < LEFT_US && self.rec.is_some_and(|h| h.err_us >= LEFT_US) {
            return true;
        }
        if self.own && self.sent.is_some_and(|s| now_us - s.at_us < OWN_HOLD_US) {
            return false;
        }
        // Two gateways can originate at once (one kept its grant after the app moved on,
        // D-534): a member keeps one origin's records instead of taking each in turn. A
        // different origin's record replaces the one in force only when it ranks better
        // ([`rank`]: every member picks the same one, whatever it heard first) or the
        // held origin went quiet (no refresh for `OWN_HOLD_US`: its gateway is gone).
        self.rec.filter(|_| !self.own).is_none_or(|h| {
            let quiet = now_us - self.rec_us >= OWN_HOLD_US;
            h.origin == r.origin || quiet || rank(&h) > rank(&r)
        })
    }

    /// The picked time runs on this lamp's own clock.
    pub fn picked_here(&self) -> bool {
        self.picked_here
    }

    /// `r` holds a decision later than those known here.
    pub fn knows_less(&self, r: &WallRecord) -> bool {
        r.time.by != By::Unstated && r.time.after(&self.time).is_gt() || r.place.by != By::Unstated && r.place.after(&self.place).is_gt()
    }

    /// The gateway to tell what the user decided, and the record that says it: its own knew less.
    pub fn tells(&mut self, now_us: i64, me: NodeId) -> Option<(NodeId, WallRecord)> {
        let (to, r) = (self.tell?, self.rec?);
        let now = (now_us / 1000) as u32 | 1;
        if self.told_ms != 0 && now.wrapping_sub(self.told_ms) < (MIN_GAP_US / 1000) as u32 {
            return None; // kept: a bit later
        }
        self.tell = None;
        self.told_ms = now;
        #[cfg(feature = "host")]
        {
            self.told += 1;
        }
        let err_us = r.err_us.max(if self.left() { LEFT_US } else { 0 });
        Some((to, WallRecord { origin: me, err_us, time: self.time, place: self.place, ..r }))
    }

    /// A lamp's status: one that has no record at all (it restarted) can't show what it missed.
    pub fn heard(&mut self, from: NodeId, s: &ClockStatus) {
        if s.gen == 0 && (self.time.by != By::Unstated || self.place.by != By::Unstated) {
            self.tell = Some(from);
        }
    }

    /// This node's clock status (from the firmware's last report and the record in force).
    pub fn status(&self) -> ClockStatus {
        let (source, err_ms) = self.local.map_or((0, 0), |l| (l.source, (l.err_us / 1000).clamp(1, u32::MAX as i64) as u32));
        let (gen, origin) = self.rec.map_or((0, 0), |r| (r.gen, r.origin));
        ClockStatus { source, err_ms, gen, origin }
    }

    /// Whether the clock status should go out now.
    pub fn status_due(&self, now_us: i64, st: &ClockStatus) -> bool {
        match self.status_sent {
            None => true,
            Some((s, at)) => {
                let since = now_us - at;
                !(0..STATUS_EVERY_US).contains(&since) || (since >= MIN_GAP_US && st.differs(&s))
            }
        }
    }

    pub fn status_went(&mut self, now_us: i64, st: ClockStatus) {
        self.status_sent = Some((st, now_us));
    }

    /// The record's error at local `now_us`: as sent, grown with its age, plus this node's
    /// mesh-time error.
    pub fn err_now(&self, now_us: i64, mesh_err_us: i64) -> Option<i64> {
        let r = self.rec?;
        let age = (now_us - self.rec_us).max(0);
        Some(i64::from(r.err_us) + age / 1_000_000 * DRIFT_PPM + mesh_err_us.clamp(0, 1_000_000))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn back_to_automatic_keeps_the_gateways_own_time() {
        let at = |t: i64, off: i64| Some(LocalWall { unix_us: 5_000_000_000_000 + t + off, at_us: t, err_us: 10_000, source: 1 });
        let mut g = WallMesh::new();
        g.set_local(at(1_000_000, 0), Zone::UTC);
        let c = g.candidate(1_000_000, 1_000_000, 0).unwrap();
        let mine = g.sent(1_000_000, 0x1001, c, 1);
        // A member whose clock is 5 s off says: automatic again.
        let told = WallRecord { origin: 0x1002, wall_minus_mesh_us: mine.wall_minus_mesh_us + 5_000_000, time: Decision::from_parts(2, 3 << 16 | 0x1002), ..mine };
        assert!(g.knows_less(&told) && g.take(2_000_000, 0x1001, told));
        assert_eq!(g.rec.unwrap().wall_minus_mesh_us, mine.wall_minus_mesh_us);
        g.set_local(at(2_000_000, 0), Zone::UTC);
        let c = g.candidate(2_000_000, 2_000_000, 0).unwrap();
        assert_eq!((c.wall_minus_mesh_us, c.time), (mine.wall_minus_mesh_us, told.time));
        assert!(g.due(2_000_000, &c, 1), "the others hear of it at once");
        // Left of a picked one: neither keeps an automatic one out, nor goes out as one.
        let mut l = WallMesh::new();
        assert!(l.take(1_000_000, 0x1003, WallRecord { time: Decision::from_parts(1, 3 << 16 | 0x1002), ..mine }));
        l.set_local(at(1_000_000, 0), Zone::UTC); // (it has the internet's time)
        l.load(Decision::from_parts(2, 4 << 16 | 0x1003), Decision::default(), Zone::UTC);
        let (to, r) = l.tells(1_000_000, 0x1003).expect("the gateway hears of it");
        assert!(to == 0x1001 && r.err_us >= LEFT_US);
        let mut l = WallMesh::new();
        l.sent(1_000_000, 0x1003, WallRecord { err_us: LEFT_US, time: told.time, ..mine }, 1);
        let good = WallRecord { wall_minus_mesh_us: mine.wall_minus_mesh_us - 9_000_000, time: told.time, ..mine };
        assert!(l.take(1_500_000, 0x1003, good));
        assert_eq!((l.rec.unwrap().wall_minus_mesh_us, l.rec.unwrap().err_us), (good.wall_minus_mesh_us, good.err_us));
        // The firmware's clock reports what is left for one more pass: not sent, nor its zone.
        for source in [3, SOURCE_MESH] {
            l.set_local(Some(LocalWall { source, err_us: LEFT_US.into(), ..at(1_550_000, 0).unwrap() }), Zone::new(b"JST-9", b"").unwrap());
            assert_eq!(l.candidate(1_550_000, 1_550_000, 0), None);
        }
        // Picked on this gateway, automatic again on another lamp: what its clock reported before
        // it knew does not go out as an automatic time.
        let mut l = WallMesh::new();
        l.set_local(at(1_000_000, 0), Zone::UTC);
        l.decide(0x1001, Some(By::Picked), None);
        let c = l.candidate(1_000_000, 1_000_000, 0).unwrap();
        l.sent(1_000_000, 0x1001, c, 1);
        let auto = WallRecord { origin: 0x1002, err_us: LEFT_US, time: Decision::from_parts(2, 9 << 16 | 0x1002), ..c };
        assert!(l.take(2_000_000, 0x1001, auto));
        assert_eq!(l.candidate(2_000_000, 2_000_000, 0), None);
        l.set_local(at(2_050_000, 0).map(|x| LocalWall { err_us: LEFT_US.into(), ..x }), Zone::UTC);
        assert!(l.candidate(2_050_000, 2_050_000, 0).unwrap().err_us >= LEFT_US);
        // A new zone alone leaves the picked time what it is.
        let mut l = WallMesh::new();
        assert!(l.take(1_000_000, 0x1003, WallRecord { time: Decision::from_parts(1, 3 << 16 | 0x1002), ..mine }));
        assert!(l.take(1_000_000, 0x1003, WallRecord { place: Decision::from_parts(1, 4 << 16 | 0x1002), ..mine }));
        assert!(l.rec.unwrap().err_us < LEFT_US && l.time.by == By::Picked);
        // A time picked elsewhere, then kept right here by an automatic one: that goes out.
        let picked = WallRecord { time: Decision::from_parts(1, 4 << 16 | 0x1002), ..told };
        assert!(g.take(3_000_000, 0x1001, picked));
        assert_eq!(g.candidate(3_000_000, 3_000_000, 0).unwrap().wall_minus_mesh_us, picked.wall_minus_mesh_us);
        g.set_local(at(4_000_000, 5_020_000), Zone::UTC);
        assert_eq!(g.candidate(4_000_000, 4_000_000, 0).unwrap().wall_minus_mesh_us, picked.wall_minus_mesh_us + 20_000);
    }

    #[test]
    fn choices_are_ordered_by_count_then_by_lamp() {
        use core::cmp::Ordering::{Equal, Greater, Less};
        let d = |by: u8, n: u32, id: u32| Decision::from_parts(by, n << 16 | id);
        let none = Decision::default();
        // One more than the higher one known, also across the wrap; never 0.
        assert_eq!(Decision::next(&none, &none, 7), 1 << 16 | 7);
        assert_eq!(Decision::next(&d(1, 3, 9), &d(1, 5, 2), 7), 6 << 16 | 7);
        assert_eq!(Decision::next(&d(1, 65_535, 9), &none, 7), 1 << 16 | 7);
        assert_eq!(Decision::next(&d(1, 65_535, 9), &d(1, 2, 9), 7), 3 << 16 | 7);
        // Exactly one side wins, whichever asks.
        for (a, b) in [(d(1, 2, 1), d(1, 1, 9)), (d(1, 2, 9), d(1, 2, 1)), (d(2, 2, 9), d(1, 2, 1)), (d(1, 1, 1), d(1, 65_535, 9)), (d(1, 1, 1), none), (d(1, 40_000, 1), none)] {
            assert_eq!((a.after(&b), b.after(&a)), (Greater, Less), "{a:?} {b:?}");
            assert_eq!(a.after(&a), Equal);
        }
        // Not stated gives way to a pick, whatever its count, and takes turns with automatic.
        assert_eq!(none.after(&d(2, 4, 1)), Equal);
    }

    #[test]
    fn a_pick_here_replaces_the_old_time_of_another_gateway() {
        // Its record says the time from before; this lamp's clock has the picked one.
        let mut w = WallMesh::new();
        let old = WallRecord { time: Decision::default(), place: Decision::default(), ..rec() };
        assert!(w.take(1_000_000, 0x1002, old));
        let unix = 5_000_000_000_000;
        w.set_local(Some(LocalWall { unix_us: unix, at_us: 2_000_000, err_us: 40_000, source: 1 }), Zone::UTC);
        w.load(Decision::from_parts(1, 5 << 16 | 0x1002), Decision::default(), Zone::UTC);
        w.follow_pick(2_000_000, 7_000_000, 1_000);
        assert_eq!(w.rec.unwrap().wall_minus_mesh_us, unix - 7_000_000);
        // The gateway's next one is from before the pick: its time stays out (its zone may count,
        // nobody chose one), and it is told the picked time.
        w.take(3_000_000, 0x1002, WallRecord { gen: 8, ..old });
        assert_eq!(w.rec.unwrap().wall_minus_mesh_us, unix - 7_000_000);
        let (to, told) = w.tells(3_000_000, 0x1002).unwrap();
        assert_eq!((to, told.wall_minus_mesh_us, told.time), (0x1001, unix - 7_000_000, Decision { by: By::Picked, stamp: 5 << 16 | 0x1002 }));
        // There it is the later one, and its own clock's time stays in until that has it.
        let mut g = WallMesh::new();
        g.set_local(Some(LocalWall { unix_us: 1, at_us: 3_000_000, err_us: 1, source: 1 }), Zone::UTC);
        assert!(g.knows_less(&told) && g.take(3_000_000, 0x1001, told));
        assert_eq!(g.decided().0, told.time);
        assert_eq!(g.candidate(3_000_000, 0, 0).unwrap().wall_minus_mesh_us, unix - 7_000_000);
        // Back to automatic elsewhere: nothing of its own goes out before its clock knows.
        assert!(g.take(4_000_000, 0x1001, WallRecord { time: Decision::from_parts(2, 6 << 16 | 0x1001), ..told }));
        assert!(g.candidate(4_000_000, 0, 0).is_none());
    }

    fn rec() -> WallRecord {
        WallRecord {
            gen: 7,
            origin: 0x1001,
            wall_minus_mesh_us: 1_764_000_000_000_000,
            err_us: 4_000,
            source: 3,
            zone: Zone::new(b"CET-1CEST,M3.5.0,M10.5.0/3", b"Europe/Berlin").unwrap(),
            time: Decision::default(),
            place: Decision::default(),
        }
    }

    /// `WallRecord::decode` of firmware 1.19.5 and 1.19.6, word for word.
    fn decode_1_19(b: &[u8]) -> Option<WallRecord> {
        let mut r = R::new(b);
        if r.u8()? < VERSION {
            return None;
        }
        let (gen, origin, wmm, err_us, source) = (r.u32()?, r.u16()?, r.i64()?, r.u32()?, r.u8()?);
        let n = r.u8()? as usize;
        let rule = r.take(n)?;
        let m = r.u8()? as usize;
        let name = r.take(m)?;
        let zone = Zone::new(rule, name)?;
        (source != SOURCE_MESH).then_some(WallRecord { gen, origin, wall_minus_mesh_us: wmm, err_us, source, zone, ..rec() })
    }

    #[test]
    fn record_round_trip_and_forward_compat() {
        let r = rec();
        let mut b = [0u8; RECORD_MAX + 4];
        let n = r.encode(77_000_000, &mut b).unwrap();
        assert_eq!(n, 1 + 4 + 2 + 8 + 4 + 1 + 1 + 26 + 1 + 13 + LATER);
        assert_eq!(b[n - 9..n], [0; 9], "who set it and when: not stated");
        assert_eq!(decode_1_19(&b[..n]), Some(r), "firmware up to 1.19 reads the same record");
        assert_eq!(WallRecord::decode(&b[..n]), Some((r, Some(77_000))));
        // A later version's extra fields are ignored.
        b[0] = 2;
        b[n] = 0xaa;
        assert_eq!(WallRecord::decode(&b[..n + 1]), Some((r, Some(77_000))));
        // Firmware up to 1.19 ends after the zone.
        b[0] = VERSION;
        assert_eq!(WallRecord::decode(&b[..n - LATER]), Some((r, None)));
        // Truncated, or a mesh-sourced record (never re-originated): refused.
        assert_eq!(WallRecord::decode(&b[..n - LATER - 1]), None);
        let mut m = r;
        m.source = SOURCE_MESH;
        let k = m.encode(0, &mut b).unwrap();
        assert_eq!(WallRecord::decode(&b[..k]), None);
        // The largest fits the stated bound.
        let big = WallRecord { zone: Zone::new(&[b'x'; TZ_MAX], &[b'y'; TZ_MAX]).unwrap(), ..r };
        assert_eq!(big.encode(0, &mut b), Some(RECORD_MAX));
        assert!(Zone::new(&[b'x'; TZ_MAX + 1], b"").is_none());
    }

    #[test]
    fn clock_status_round_trip_and_due() {
        let c = ClockStatus { source: 2, err_ms: 5, gen: 9, origin: 0x1001 };
        let mut b = [0u8; 16];
        let n = c.encode(&mut b).unwrap();
        assert_eq!(n, ClockStatus::LEN);
        assert_eq!(ClockStatus::decode(&b[..n]), Some(c));
        assert_eq!(ClockStatus::decode(&b[..n + 2]), Some(c), "appended fields ignored");
        assert_eq!(ClockStatus::decode(&b[..n - 1]), None);
        assert!(c.differs(&ClockStatus { source: 3, ..c }));
        assert!(c.differs(&ClockStatus { err_ms: 11, ..c }));
        assert!(!c.differs(&ClockStatus { err_ms: 9, ..c }));
        let mut w = WallMesh::new();
        assert_eq!(w.status(), ClockStatus::default());
        assert!(w.status_due(0, &c));
        w.status_went(0, c);
        assert!(!w.status_due(1_000_000, &ClockStatus { source: 3, ..c }), "min gap");
        assert!(w.status_due(MIN_GAP_US, &ClockStatus { source: 3, ..c }));
        assert!(!w.status_due(MIN_GAP_US, &c));
        assert!(w.status_due(STATUS_EVERY_US, &c));
    }

    #[test]
    fn mapping_is_exact_both_ways() {
        let r = rec();
        let mesh = 123_456_789;
        assert_eq!(r.mesh_at(r.wall_at(mesh)), mesh);
    }

    #[test]
    fn only_a_fresh_non_mesh_local_clock_originates() {
        let mut w = WallMesh::new();
        assert!(w.candidate(10, 5, 0).is_none(), "no local clock");
        w.set_local(Some(LocalWall { unix_us: 1_000_000_000, at_us: 0, err_us: 3_000, source: 3 }), Zone::UTC);
        let c = w.candidate(500_000, 40_000_000, 50).unwrap();
        assert_eq!(c.wall_minus_mesh_us, 1_000_500_000 - 40_000_000);
        assert_eq!(c.err_us, 3_050);
        assert!(w.candidate(2_000_001, 0, 0).is_none(), "stale report");
        w.set_local(Some(LocalWall { unix_us: 1, at_us: 0, err_us: 0, source: SOURCE_MESH }), Zone::UTC);
        assert!(w.candidate(0, 0, 0).is_none(), "a mesh-sourced clock never re-originates");
    }

    #[test]
    fn due_rules() {
        let mut w = WallMesh::new();
        let c = WallRecord { gen: 0, origin: 0, ..rec() };
        assert!(w.due(0, &c, 3), "first");
        let s = w.sent(0, 0x1001, c, 3);
        assert_eq!((s.gen, s.origin), (1, 0x1001));
        assert!(!w.due(1_000_000, &c, 3), "unchanged");
        let moved = WallRecord { wall_minus_mesh_us: c.wall_minus_mesh_us + MOVE_US + 1, ..c };
        assert!(!w.due(1_000_000, &moved, 3), "moved, but within the minimum gap");
        assert!(w.due(MIN_GAP_US, &moved, 3), "moved");
        let small = WallRecord { wall_minus_mesh_us: c.wall_minus_mesh_us + MOVE_US, ..c };
        assert!(!w.due(MIN_GAP_US, &small, 3), "within the move threshold");
        let zone = WallRecord { zone: Zone::UTC, ..c };
        assert!(w.due(MIN_GAP_US, &zone, 3), "zone changed");
        let src = WallRecord { source: 1, ..c };
        assert!(w.due(MIN_GAP_US, &src, 3), "source changed");
        assert!(w.due(REFRESH_US, &c, 3), "refresh");
        assert!(w.due(-1, &c, 3), "the local clock went back past the send");
        assert_eq!(w.sent(REFRESH_US, 0x1001, c, 3).gen, 2);
    }

    #[test]
    fn members_take_signed_records_and_an_originator_keeps_its_own() {
        let mut m = WallMesh::new();
        assert!(m.take(0, 0x2002, rec()));
        assert_eq!(m.rec, Some(rec()));
        assert!(!m.take(0, 0x1001, rec()), "its own, looped back");
        assert_eq!(m.err_now(10_000_000, 30), Some(4_000 + 400 + 30));
        let mut g = WallMesh::new();
        g.sent(0, 0x3003, rec(), 3);
        assert!(!g.take(1_000, 0x3003, rec()), "originating: another gateway's is ignored");
        assert_eq!(g.stats.ignored, 1);
        assert!(g.take(OWN_HOLD_US, 0x3003, rec()), "stopped originating long ago");
        g.clear();
        assert!(g.rec.is_none() && g.stats.taken == 1);
    }

    #[test]
    fn a_member_keeps_one_origin_when_two_gateways_send() {
        // HITL mesh_sync_fight run 2: the old gateway (err 50 ms) and the new one (err 21 ms)
        // both sent every 30 s; members took each in turn, gen 23, 25, 24, 26. (Errors here
        // times ten: under 100 ms they count the same.)
        let a = |gen, at_err| WallRecord { gen, origin: 0x1a1a, err_us: at_err, ..rec() };
        let b = |gen, at_err| WallRecord { gen, origin: 0x2b2b, err_us: at_err, wall_minus_mesh_us: rec().wall_minus_mesh_us + 3_500, ..rec() };
        let mut m = WallMesh::new();
        assert!(m.take(0, 0x2002, a(25, 506_930)));
        assert!(m.take(1_000, 0x2002, b(23, 21_278)), "a better record replaces the one in force");
        assert!(!m.take(30_000_000, 0x2002, a(26, 518_930)), "the worse origin no longer flips it");
        assert!(m.take(31_000_000, 0x2002, b(24, 22_478)), "its own origin's refresh");
        assert_eq!(m.rec.map(|r| r.origin), Some(0x2b2b));
        // The same pair the other way round ends on the same origin.
        let mut n = WallMesh::new();
        assert!(n.take(0, 0x2003, b(23, 21_278)));
        assert!(!n.take(1_000, 0x2003, a(25, 506_930)));
        assert_eq!(n.rec.map(|r| r.origin), Some(0x2b2b));
        // The better origin goes quiet (its gateway left): the other takes over.
        assert!(n.take(1_000 + OWN_HOLD_US, 0x2003, a(27, 520_000)));
        assert_eq!(n.rec.map(|r| r.origin), Some(0x1a1a));
    }

    /// A member of the mesh time that is `gap` behind the sender's, holding [`rec`]; the record
    /// `wall + d` (as in the sender's time) comes `late` after it was sent. What it then holds.
    fn takes(gap: i64, known: bool, d: i64, late: i64) -> Option<i64> {
        const NOW: i64 = 900_000_000; // the sender's
        let mut m = WallMesh::new();
        let base = rec().wall_minus_mesh_us;
        assert!(m.take(0, 0x2002, WallRecord { wall_minus_mesh_us: base + gap, ..rec() }));
        let r = WallRecord { wall_minus_mesh_us: base + d, zone: Zone::UTC, gen: 8, ..rec() };
        let out = m.to_ours(NOW + late - gap, if known { gap } else { 0 }, r, Some((NOW / 1000) as u32));
        if out.is_none() {
            let h = m.rec.unwrap();
            assert_eq!((h.zone, h.gen), (Zone::UTC, 8), "the zone doesn't wait");
            // The second copy, as late as the first.
            let r = m.to_ours(NOW + MIN_GAP_US + late - gap, 0, r, Some(((NOW + MIN_GAP_US) / 1000) as u32)).expect("the second one is taken");
            return Some(r.wall_minus_mesh_us - (base + gap));
        }
        out.map(|r| r.wall_minus_mesh_us - (base + gap))
    }

    #[test]
    fn a_clock_set_in_another_mesh_time_is_the_same_clock_here() {
        for set in [0i64, 400_000, -400_000, 3_600_000_000, -86_400_000_000] {
            for late in [0i64, 30_000, 900_000] {
                // Our own time, whether or not another one is heard.
                assert_eq!(takes(0, false, set, late), Some(set));
                for gap in [20_000_000i64, -20_000_000, 7_000_000, -7_000_000] {
                    assert_eq!(takes(gap, true, set, late), Some(set), "gap {gap}, {late} us on its way");
                    // Not heard yet: right but for the time it took to get here.
                    let off = takes(gap, false, set, late).unwrap() - set;
                    assert!(off.abs() <= late, "gap {gap}, {late} us on its way: {off}");
                }
            }
        }
        // Close together: by the clock held (a refresh), or by the way it took.
        for gap in [300_000i64, -300_000] {
            for late in [0i64, 30_000, 900_000] {
                assert_eq!(takes(gap, true, 0, late), Some(0), "a refresh, gap {gap}, {late}");
            }
            assert_eq!(takes(gap, true, 3_600_000_000, 30_000), Some(3_600_000_000), "gap {gap}");
        }
    }

    #[test]
    fn a_record_long_on_its_way_is_not_taken_for_another_time() {
        let mut m = WallMesh::new();
        assert!(m.take(0, 0x2002, rec()));
        let set = |d: i64| WallRecord { wall_minus_mesh_us: rec().wall_minus_mesh_us + d, ..rec() };
        // A refresh: taken as ever. A new time: with the next record, which was fast.
        assert_eq!(m.to_ours(20_000_000, 0, set(100), Some(10_000)), Some(set(100)));
        assert_eq!(m.to_ours(20_000_000, 0, set(60_000_000), Some(10_000)), None);
        assert_eq!(m.to_ours(22_000_000, 0, set(60_000_000), Some(21_970)), Some(set(60_000_000)));
        // Firmware up to 1.19 doesn't say when it sent one: taken as it is.
        assert_eq!(m.to_ours(20_000_000, 9_000_000, set(60_000_000), None), Some(set(60_000_000)));
        // The stamp wraps.
        let wrap = (1i64 << 32) * 1000;
        assert_eq!(m.to_ours(wrap + 20_000, 0, set(5_000_000), Some(u32::MAX - 9)), Some(set(5_000_000)));
    }

    #[test]
    fn a_late_old_record_does_not_undo_a_newer_one() {
        let r = |gen| WallRecord { gen, origin: 0x1001, ..rec() };
        for (new, old) in [(Some(9_000), Some(6_900)), (Some(5), Some(u32::MAX - 40)), (None, None)] {
            let mut m = WallMesh::new();
            assert!(!m.late(0, &r(7), new) && m.take(0, 0x2002, r(7)));
            m.stamped(new);
            assert!(m.late(2_000_000, &r(6), old), "an older one, on its way for longer");
            assert!(!m.late(2_000_000, &r(8), new) && !m.late(2_000_000, &r(7), new), "the next one, and a copy");
            assert!(!m.late(2_000_000, &WallRecord { origin: 0x1002, ..r(6) }, old), "another gateway's: ranked");
            // The gateway restarted and counts from 1 again: not late.
            assert!(!m.late(20_000_000, &r(1), new.map(|s| s + 20_000)), "{new:?}");
            assert!(!m.late(OWN_HOLD_US, &r(6), old), "the held one went quiet");
        }
    }

    #[test]
    fn two_good_clocks_do_not_take_turns() {
        // Errors as a phone and internet time have them; they change with every record.
        let g = |origin, err_us| WallRecord { origin, err_us, ..rec() };
        for first in [0x1a1a, 0x2b2b] {
            let mut m = WallMesh::new();
            let mut changes = 0;
            for (k, e) in [16_041, 18_041, 15_040, 2_300, 39_000, 17_000, 16_000, 97_000].into_iter().enumerate() {
                let from = if k % 2 == 0 { first } else { 0x1a1a + 0x2b2b - first };
                let had = m.rec.map(|r| r.origin);
                m.take(k as i64 * 15_000_000, 0x2002, g(from, e));
                changes += u32::from(had.is_some() && m.rec.map(|r| r.origin) != had);
            }
            assert_eq!((m.rec.map(|r| r.origin), changes), (Some(0x1a1a), u32::from(first == 0x2b2b)));
        }
    }

    #[test]
    fn members_that_come_into_the_session_get_it_without_waiting_for_the_refresh() {
        let mut w = WallMesh::new();
        let c = WallRecord { gen: 0, origin: 0, ..rec() };
        w.sent(0, 0x1001, c, 0);
        assert!(!w.due(MIN_GAP_US - 1, &c, 2) && w.due(MIN_GAP_US, &c, 2));
        w.sent(MIN_GAP_US, 0x1001, c, 2);
        assert!(!w.due(3 * MIN_GAP_US, &c, 2) && !w.due(3 * MIN_GAP_US, &c, 1) && w.due(3 * MIN_GAP_US, &c, 3));
    }

    #[test]
    fn a_changed_clock_or_zone_goes_out_twice() {
        let mut w = WallMesh::new();
        let c = WallRecord { gen: 0, origin: 0, ..rec() };
        w.sent(0, 0x1001, c, 3);
        assert!(!w.due(MIN_GAP_US, &c, 3), "the first one: nobody holds another");
        for n in [WallRecord { wall_minus_mesh_us: c.wall_minus_mesh_us + STEP_US + 1, ..c }, WallRecord { zone: Zone::UTC, ..c }] {
            let mut w = w;
            assert!(w.due(MIN_GAP_US, &n, 3));
            w.sent(MIN_GAP_US, 0x1001, n, 3);
            assert!(!w.due(2 * MIN_GAP_US - 1, &n, 3) && w.due(2 * MIN_GAP_US, &n, 3));
            w.sent(2 * MIN_GAP_US, 0x1001, n, 3);
            assert!(!w.due(3 * MIN_GAP_US, &n, 3), "twice, then the refresh");
        }
    }
}
