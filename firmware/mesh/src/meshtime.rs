//! Mesh time on hardware (design §6.2, M4): time beacons, the per-neighbour clock fit, and
//! the show epoch, around [`crate::timesync`]'s robust aggregation.
//!
//! **The beacon** ([`TimeBeacon`], link `FRAME_TYPE_TIME`) is a one-hop broadcast under the
//! mesh envelope (members only; replays fail the envelope's counter window). It is never
//! flooded (relay delays ruin timestamps) and never retried (a retry would carry the first
//! attempt's stamp). Every member sends one every [`BEACON_US`] (jittered).
//!
//! **Two-step stamp.** The C6 has no hardware TX timestamp, and the MAC can hold an armed
//! frame ~10 ms while BLE has the radio, so a stamp taken when the frame is sealed is wrong
//! by the queueing and the hold. Instead the backhaul stamps each time beacon's *completion*
//! ([`crate::backhaul::TxStamp`]: the poll that saw it done and the poll before it bracket
//! the instant; the bracket's half-width is the stamp's error) and the *next* beacon carries
//! that stamp ([`TimeBeacon::prev`]). A receiver pairs it with the hardware RX timestamp it
//! kept for that sequence number: one sample of `peer clock - my clock - L` per beacon,
//! where `L` is the fixed delay between the sender's "done" and the receiver's RX stamp
//! (airtime, the RX vector's reference point, the done poll).
//!
//! **Two-way, over broadcasts.** Each beacon also carries the sender's own current fit of
//! each neighbour ([`TimeBeacon::rev`]). Summing the two directions cancels the offset and
//! leaves `-2L`; differencing them cancels `L` (NTP's four timestamps, without a unicast
//! exchange). So the constant delays drop out, whatever the RX vector's reference point is.
//!
//! **Fit** ([`Fit`]): per neighbour, a least-squares line (offset and drift) over the last
//! [`FIT_N`] samples, refitted without outliers; it predicts the neighbour's clock at any
//! instant. A jump (the neighbour rebooted) resets it after [`RESET_AFTER`] outliers in a
//! row.
//!
//! **More neighbours than slots** ([`PEERS`]): every lamp keeps the lowest ids it hears, and one
//! slot goes round among the rest. A slot is never taken by whoever sent last: with nine or more
//! in turn, nobody would keep one for the [`FIT_MIN`] samples a fit needs.
//!
//! **Sync states** ([`SyncState`]):
//! - *Unsynced* (booted, or just joined): adopts the aggregate of the synced neighbours it
//!   hears. If none is synced after [`LISTEN_US`], it founds mesh time: the latest of its
//!   own and every neighbour's (so time never steps back on anyone who already runs).
//! - *Forming* (the first [`FORM_US`] after that): nodes that founded at once converge on
//!   the latest of them (a step); a synced neighbourhood wins over a forming one.
//! - *Synced*: [`crate::timesync`]'s rules: Marzullo over itself and the synced neighbours,
//!   steps only with a quorum, slews otherwise (≤ 500 ppm).
//!
//! **What it reports** ([`TimeQuality`], [`MeshTime::report`]). The algorithm's own `err_us`
//! is the interval this node votes with: it is floored at [`MIN_ERR_US`] and the Marzullo
//! intersection never widens past it, so once it reaches 40 it says 40 forever, however far
//! the node is from its peers. And `state` is a latch: nothing demotes `Synced`. So every
//! update also measures, against its peers only (never itself): the peers' estimate of mesh
//! time minus ours before the correction (`offset_us`), its error (`|offset|` plus the peer
//! interval's half-width, unfloored), and the spread of the peer offsets. A synced node that
//! had peers and has gone [`DEGRADE_US`] without a quorum (a high-confidence estimate with at
//! least one peer in it) reports [`SyncReport::Degraded`]. Reports only: the beacon and the
//! algorithm are unchanged.
//!
//! **The show epoch** ([`ShowEpoch`]) rides in the beacon too: generation, origin and the
//! epoch in mesh time (or cleared). Members gossip the newest generation they know; each maps
//! it onto its own clock and applies it through the player's time base (design §6.3), so
//! `apply_at_ms` lands at one instant on every member. This is the non-admin time field M5
//! builds on: who may *originate* an epoch (any member here; the gateway's admin session in
//! M5) is a policy on [`MeshTime::originate`], not on the members.

use crate::backhaul::NodeId;
use crate::codec::{R, W};
use crate::timesync::{aggregate, Adjust, Confidence, Estimate, MeshClock, Sample, STEP_US};

/// A member's time beacon period (jittered down by up to a quarter).
pub const BEACON_US: i64 = 500_000;
/// Neighbours tracked. With more of them, each lamp keeps the lowest ids it hears, all but one slot:
/// lamps in one room follow the same ones, so they can't fall into groups that hear only each
/// other. The last slot goes round among the rest ([`VISIT_US`]), for a lamp that stands between
/// two rooms and is nobody's lowest.
pub const PEERS: usize = 8;
/// A time this far from ours shows in a single beacon, without a fit (its stamp is one jittered
/// period old): that neighbour gets the last slot soon, on every lamp that hears it, so they
/// settle it together ([`MeshTime::yields_to`]).
const FAR_US: i64 = 200_000;
/// How long a neighbour keeps the last slot, at least: a full fit and a verdict on its time
/// ([`YIELD_GROUP_US`]). One on another time keeps it until that is settled,
/// at most [`VISIT_MAX_US`].
pub const VISIT_US: i64 = FIT_N as i64 * BEACON_US + YIELD_GROUP_US + 2_000_000;
const VISIT_MAX_US: i64 = 4 * VISIT_US;
/// Before one [`FAR_US`] away takes the slot: the last one's first fit ([`FIT_MIN`]), beacons lost.
const VISIT_FAR_US: i64 = 3_000_000;
/// Samples per neighbour fit (6 s at 2 Hz).
pub const FIT_N: usize = 12;
/// Fits with fewer samples are not used.
pub const FIT_MIN: u8 = 3;
/// The most two lamps' clocks drift apart, and so the steepest line a [`Fit`] may draw. A 40 MHz
/// crystal is within 10 ppm when new (what Espressif asks for), typical parts move 20 ppm over
/// -40..85 °C and 3 ppm a year (10 ppm is allowed for here): 40 ppm a lamp, 80 for two, and a
/// quarter in reserve. It is also twice the 50 ppm Bluetooth allows a radio. A steeper line comes
/// from late packets: one connection event (50 ms) over the first three readings (1 s) looks like
/// tens of thousands of ppm, and lamps stepped to where such a line pointed.
pub const MAX_DRIFT_PPM: i64 = 100;
/// A reading this far from the last one is another clock: the neighbour restarted. (No packet is
/// that late.) From four readings on, [`RESET_AFTER`] tells a restart too.
const OTHER_CLOCK_US: i64 = 1_000_000;
/// A neighbour not heard for this long is not a source.
pub const PEER_STALE_US: i64 = 3_000_000;
/// A completion stamp coarser than this (half-width) is not used: the poll that saw the
/// frame done was preempted, or the MAC reported it a loop pass late.
pub const MAX_STAMP_ERR_US: i64 = 150;
/// A sample this far from its fit's prediction is an outlier.
pub const OUTLIER_US: i64 = 2_000;
/// Outliers in a row that reset a fit (the neighbour's clock jumped: a reboot).
pub const RESET_AFTER: u8 = 3;
/// How long a node that founded (or joined) mesh time stays *forming*.
pub const FORM_US: i64 = 10_000_000;
/// A time taken from peers is *confirmed* once it agrees with them to this, from a source with
/// [`CONFIRM_FIT`] samples, at most a quarter of them outliers (packets late by exactly one
/// connection event can outnumber the good ones, and then the fit looks perfect), and a
/// plausible link delay from both directions (or a full fit of a peer that never reported us
/// back). Until then the node
/// stays *forming* however long that takes: the first few stamps over a BLE link can be tens
/// of ms late (each packet waits for a connection event, and Wi-Fi may hold the radio). It
/// tells its neighbours so, reports at least [`UNCONFIRMED_ERR_US`], and may still step to a
/// better estimate, also after the link was away. Once confirmed it only slews, except for
/// the aggregate's own step (a quorum, more than [`STEP_US`] off).
pub const CONFIRM_US: i64 = 5_000;
pub const CONFIRM_FIT: u8 = 6;
/// One BLE connection interval (50 ms: `MESH_CONN_INTERVAL` in hci.rs) for a packet that missed
/// its event, and [`crate::ble_leg::LINK_US`]. A link with a longer interval: that one
/// ([`MeshTime::unconfirmed_err_us`]). Later packets are not used (`BleLeg::delivered`).
pub const UNCONFIRMED_ERR_US: i64 = 50_000 + crate::ble_leg::LINK_US;
/// What a time taken from peers may drift from theirs while none is heard: two ±50 ppm
/// crystals apart.
pub const HOLDOVER_PPM: i64 = MAX_DRIFT_PPM;
/// How long another time in the mesh is heard before this node yields to it, alone on its time
/// or with others; and how long before it yields to one that should have but does not.
pub const YIELD_ALONE_US: i64 = 2_000_000;
pub const YIELD_GROUP_US: i64 = 8_000_000;
pub const YIELD_ANYWAY_US: i64 = 30_000_000;
/// A node that yielded leaves its old time for good: this long, neighbours still on that one don't
/// count, or the majority of them would fetch it back before they have followed.
const LEFT_US: i64 = 30_000_000;
/// After yielding, only a later time is taken for this long. In a room with many lamps on 1.19, each
/// on a time of its own, a lamp would otherwise go from one to the next every minute.
const BACK_US: i64 = 300_000_000;
/// How long an unsynced node listens for a synced neighbour before it founds mesh time.
pub const LISTEN_US: i64 = 1_500_000;
/// `L` assumed for a neighbour that never reported us back (one-way link), and the extra
/// error its samples carry.
pub const DEFAULT_LATENCY_US: i64 = 0;
pub const ONE_WAY_ERR_US: i64 = 1_000;
/// The largest `L` taken for a link with no late packets (measured over Bluetooth: 0.06 to 0.3 ms;
/// over Wi-Fi about 0.1 ms by calculation, the beacons' time on air taken out). More than that and
/// one direction is late. Never judge a time that still has the time on air in it: that is 0.9 ms with one
/// neighbour and 80 µs more with each further one (#2221).
pub const LAT_CLEAN_US: i64 = 1_000;
/// An `L` beyond this is not a link's delay.
pub const LAT_MAX_US: i64 = 20_000;
/// Reverse samples a beacon carries.
pub const REV: usize = 7;
/// The largest encoded beacon.
pub const BEACON_MAX: usize = 4 + 12 + 12 + 14 + 1 + REV * 10;
pub const VERSION: u8 = 1;
/// Floor of any sample's error (timestamp jitter).
pub const MIN_ERR_US: i64 = 40;
/// A synced node with no quorum for this long reports itself degraded ([`SyncReport`]).
pub const DEGRADE_US: i64 = 5_000_000;

/// The sync state as reported (the app's `sync`): [`SyncState`] plus `Degraded`, which is
/// never on the air in a beacon (older members would drop a beacon with an unknown state).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SyncReport {
    Unsynced = 0,
    Forming = 1,
    Synced = 2,
    /// Synced, but no quorum for [`DEGRADE_US`]: its peers went quiet or disagree with it.
    Degraded = 3,
}

impl SyncReport {
    pub fn name(self) -> &'static str {
        match self {
            SyncReport::Unsynced => "unsynced",
            SyncReport::Forming => "forming",
            SyncReport::Synced => "synced",
            SyncReport::Degraded => "degraded",
        }
    }
}

/// How this node's mesh time compares with its peers' (measured each update; reports only).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TimeQuality {
    /// Peer sources measured (0: nothing to compare with; the rest are then 0).
    pub sources: u8,
    /// Of them, how many the peer-only estimate's interval holds.
    pub agree: u8,
    /// The peer-only estimate had a quorum (high confidence).
    pub quorum: bool,
    /// The peers' mesh time minus ours before this update's correction (µs, saturating).
    pub offset_us: i32,
    /// `|offset_us|` plus the peer-only interval's half-width (µs, saturating): unfloored.
    pub err_us: u32,
    /// The largest minus the smallest peer offset (µs, saturating).
    pub spread_us: u32,
}

fn sat_i32(v: i64) -> i32 {
    v.clamp(i32::MIN as i64, i32::MAX as i64) as i32
}
fn sat_u32(v: i64) -> u32 {
    v.clamp(0, u32::MAX as i64) as u32
}

/// A time beacon's completion on the sender's clock (two-step).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub seq: u16,
    pub done_us: i64,
    /// Half-width of the bracket the completion is in.
    pub err_us: u16,
}

/// The show clock's epoch (design §6.3), in mesh time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ShowEpoch {
    pub gen: u32,
    pub origin: NodeId,
    /// The epoch (mesh µs); None: the time base is cleared.
    pub epoch_mesh_us: Option<i64>,
}

impl ShowEpoch {
    /// `gen ‖ origin ‖ set ‖ epoch`: the body of the admin session's `TIME_BASE` (mesh M7).
    pub const LEN: usize = 4 + 2 + 1 + 8;

    /// Whether `self` supersedes `other` (a later generation; ties by origin).
    pub fn newer_than(&self, other: &ShowEpoch) -> bool {
        self.gen > other.gen || (self.gen == other.gen && self.origin > other.origin)
    }

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let mut w = W::new(out);
        w.u32(self.gen).u16(self.origin).u8(self.epoch_mesh_us.is_some() as u8).i64(self.epoch_mesh_us.unwrap_or(0));
        w.done()
    }

    pub fn decode(b: &[u8]) -> Option<ShowEpoch> {
        let mut r = R::new(b);
        let (gen, origin, set, e) = (r.u32()?, r.u16()?, r.u8()?, r.i64()?);
        r.end()?;
        (set <= 1).then_some(ShowEpoch { gen, origin, epoch_mesh_us: (set == 1).then_some(e) })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum SyncState {
    #[default]
    Unsynced = 0,
    Forming = 1,
    Synced = 2,
}

impl SyncState {
    fn from_u8(v: u8) -> Option<SyncState> {
        match v {
            0 => Some(SyncState::Unsynced),
            1 => Some(SyncState::Forming),
            2 => Some(SyncState::Synced),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            SyncState::Unsynced => "unsynced",
            SyncState::Forming => "forming",
            SyncState::Synced => "synced",
        }
    }
}

/// The time beacon (the payload of a link `FRAME_TYPE_TIME` frame).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TimeBeacon {
    pub seq: u16,
    pub state: SyncState,
    /// The previous beacon's completion (two-step).
    pub prev: Option<Stamp>,
    /// The sender's mesh offset (mesh time - its clock), µs.
    pub offset_us: i64,
    /// The sender's own uncertainty, µs.
    pub err_us: u32,
    pub epoch: Option<ShowEpoch>,
    /// The sender's fit of each neighbour: (neighbour, its clock - the sender's - L), µs, at
    /// the time the beacon was built, plus the time on air of the neighbour's beacons if the
    /// sender stamps their start.
    pub rev: [(NodeId, i64); REV],
    pub n_rev: u8,
}

const F_PREV: u8 = 1;
const F_EPOCH: u8 = 2;
const F_EPOCH_SET: u8 = 4;

impl TimeBeacon {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let mut flags = (self.state as u8) << 4;
        if self.prev.is_some() {
            flags |= F_PREV;
        }
        if let Some(e) = self.epoch {
            flags |= F_EPOCH;
            if e.epoch_mesh_us.is_some() {
                flags |= F_EPOCH_SET;
            }
        }
        let mut w = W::new(out);
        w.u8(VERSION).u8(flags).u16(self.seq);
        if let Some(p) = self.prev {
            w.u16(p.seq).i64(p.done_us).u16(p.err_us);
        }
        w.i64(self.offset_us).u32(self.err_us);
        if let Some(e) = self.epoch {
            w.u32(e.gen).u16(e.origin).i64(e.epoch_mesh_us.unwrap_or(0));
        }
        let n = (self.n_rev as usize).min(REV);
        w.u8(n as u8);
        for &(id, v) in &self.rev[..n] {
            w.u16(id).i64(v);
        }
        w.done()
    }

    pub fn decode(b: &[u8]) -> Option<TimeBeacon> {
        let mut r = R::new(b);
        (r.u8()? == VERSION).then_some(())?;
        let flags = r.u8()?;
        let seq = r.u16()?;
        let state = SyncState::from_u8(flags >> 4)?;
        let prev = if flags & F_PREV != 0 { Some(Stamp { seq: r.u16()?, done_us: r.i64()?, err_us: r.u16()? }) } else { None };
        let offset_us = r.i64()?;
        let err_us = r.u32()?;
        let epoch = if flags & F_EPOCH != 0 {
            let (gen, origin, e) = (r.u32()?, r.u16()?, r.i64()?);
            Some(ShowEpoch { gen, origin, epoch_mesh_us: (flags & F_EPOCH_SET != 0).then_some(e) })
        } else {
            None
        };
        let n = r.u8()? as usize;
        if n > REV {
            return None;
        }
        let mut rev = [(0, 0); REV];
        for x in rev.iter_mut().take(n) {
            *x = (r.u16()?, r.i64()?);
        }
        r.end()?;
        Some(TimeBeacon { seq, state, prev, offset_us, err_us, epoch, rev, n_rev: n as u8 })
    }
}

/// A least-squares line through a neighbour's samples (its clock - ours - L, against our
/// clock): offset and drift. The samples are kept as differences to one full sample, in 4 bytes
/// each: eight neighbours' fits are a good part of the mesh block. A difference reaches 35
/// minutes; a sample further away starts the fit over, it never wraps.
#[derive(Clone, Copy, Debug)]
pub struct Fit {
    t0: i64,
    y0: i64,
    dt: [i32; FIT_N],
    dy: [i32; FIT_N],
    n: u8,
    head: u8,
}

/// A fit's prediction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Predict {
    pub y: i64,
    /// RMS residual of the samples kept, µs.
    pub rms: i64,
    /// Samples kept (outliers dropped).
    pub used: u8,
    /// The drift, ppm × 1000.
    pub drift_ppb: i64,
}

impl Default for Fit {
    fn default() -> Fit {
        Fit { t0: 0, y0: 0, dt: [0; FIT_N], dy: [0; FIT_N], n: 0, head: 0 }
    }
}

impl Fit {
    pub fn len(&self) -> u8 {
        self.n
    }
    pub fn is_empty(&self) -> bool {
        self.n == 0
    }
    pub fn clear(&mut self) {
        self.n = 0;
        self.head = 0;
    }
    #[inline]
    fn t(&self, i: usize) -> i64 {
        self.t0 + self.dt[i] as i64
    }
    #[inline]
    fn y(&self, i: usize) -> i64 {
        self.y0 + self.dy[i] as i64
    }
    /// (t, y) as differences to the base; None beyond their range.
    fn delta(&self, t: i64, y: i64) -> Option<(i32, i32)> {
        Some((t.checked_sub(self.t0)?.try_into().ok()?, y.checked_sub(self.y0)?.try_into().ok()?))
    }
    /// Make the oldest sample the base. False when a sample is out of its reach.
    fn rebase(&mut self) -> bool {
        let old = *self;
        (self.t0, self.y0) = (old.t(old.head as usize), old.y(old.head as usize));
        for k in 0..old.n as usize {
            let i = (old.head as usize + k) % FIT_N;
            let Some(d) = self.delta(old.t(i), old.y(i)) else { return false };
            (self.dt[i], self.dy[i]) = d;
        }
        true
    }
    pub fn push(&mut self, t: i64, y: i64) {
        if self.n > 0 {
            let last = (self.head as usize + self.n as usize - 1) % FIT_N;
            // (Saturating: a neighbour's stamp comes from the air, it may be anything.)
            if y.saturating_sub(self.y(last)).saturating_abs() > OTHER_CLOCK_US {
                self.clear();
            }
        }
        if self.n as usize == FIT_N {
            // The oldest makes room.
            self.head = (self.head + 1) % FIT_N as u8;
            self.n -= 1;
        }
        let d = match self.delta(t, y) {
            Some(d) if self.n > 0 => d,
            _ => match (self.n > 0 && self.rebase()).then(|| self.delta(t, y)).flatten() {
                Some(d) => d,
                None => {
                    self.clear();
                    (self.t0, self.y0) = (t, y);
                    (0, 0)
                }
            },
        };
        let i = (self.head as usize + self.n as usize) % FIT_N;
        (self.dt[i], self.dy[i]) = d;
        self.n += 1;
    }

    /// Least squares over the kept samples, x in ms from `at` (i64 throughout: no 128-bit
    /// arithmetic on the C6): (n, sxx, sxy, mean x, mean y).
    fn line(&self, keep: &[bool; FIT_N], at: i64) -> Option<(i64, i64, i64, i64, i64)> {
        let (mut n, mut sx, mut sy) = (0i64, 0i64, 0i64);
        let y0 = self.y(self.head as usize);
        for k in 0..self.n as usize {
            if keep[k] {
                let i = (self.head as usize + k) % FIT_N;
                n += 1;
                sx += (self.t(i) - at) / 1000;
                sy += self.y(i) - y0;
            }
        }
        if n == 0 {
            return None;
        }
        let (mx, my) = (sx / n, y0 + sy / n);
        let (mut sxx, mut sxy) = (0i64, 0i64);
        for k in 0..self.n as usize {
            if keep[k] {
                let i = (self.head as usize + k) % FIT_N;
                let dx = (self.t(i) - at) / 1000 - mx;
                sxx += dx * dx;
                sxy += dx * (self.y(i) - my);
            }
        }
        let steepest = sxx * MAX_DRIFT_PPM / 1000; // (sxy / sxx is in µs per ms)
        Some((n, sxx, sxy.clamp(-steepest, steepest), mx, my))
    }

    /// The line's value at `at` (our clock), after dropping outliers (more than 5 MADs and
    /// 60 µs from a first fit), with the residual and the drift.
    pub fn predict(&self, at: i64) -> Option<Predict> {
        if self.n == 0 {
            return None;
        }
        let m = self.n as usize;
        let mut keep = [false; FIT_N];
        for k in keep.iter_mut().take(m) {
            *k = true;
        }
        // (value at `at`, sxx, sxy, mean x): the value is the mean moved back by -mean x.
        let eval = |keep: &[bool; FIT_N]| -> Option<(i64, i64, i64, i64)> {
            let (n, sxx, sxy, mx, my) = self.line(keep, at)?;
            let y = if n >= 3 && sxx > 0 { my - sxy * mx / sxx } else { my };
            Some((y, sxx, sxy, mx))
        };
        let resid = |y0: i64, sxx: i64, sxy: i64, keep: &[bool; FIT_N], out: &mut [i64; FIT_N]| {
            for k in 0..m {
                let i = (self.head as usize + k) % FIT_N;
                let dx = (self.t(i) - at) / 1000;
                let fit = y0 + if sxx > 0 { sxy * dx / sxx } else { 0 };
                out[k] = if keep[k] { self.y(i) - fit } else { 0 };
            }
        };
        let (y0, sxx, sxy, _) = eval(&keep)?;
        let mut r = [0i64; FIT_N];
        resid(y0, sxx, sxy, &keep, &mut r);
        if m >= 4 {
            let mut a = [0i64; FIT_N];
            for k in 0..m {
                a[k] = r[k].abs();
            }
            crate::sort::by_key(&mut a[..m], |x| *x);
            let lim = (5 * a[m / 2]).max(60);
            for k in 0..m {
                if r[k].abs() > lim {
                    keep[k] = false;
                }
            }
        }
        let (y, sxx, sxy, _) = eval(&keep)?;
        resid(y, sxx, sxy, &keep, &mut r);
        let used = keep.iter().take(m).filter(|&&k| k).count() as u8;
        let ss: i64 = r.iter().take(m).map(|&v| v.clamp(-1_000_000, 1_000_000).pow(2)).sum();
        let rms = isqrt((ss / used.max(1) as i64) as u64) as i64;
        // sxy / sxx is µs per ms: ×10^6 is ppb.
        let drift_ppb = if sxx > 0 { sxy * 1_000_000 / sxx } else { 0 };
        Some(Predict { y, rms, used, drift_ppb })
    }
}

fn isqrt(v: u64) -> u64 {
    if v < 2 {
        return v;
    }
    let mut x = v;
    let mut y = x.div_ceil(2);
    while y < x {
        x = y;
        y = (x + v / x) / 2;
    }
    x
}

/// One neighbour's time state.
#[derive(Clone, Copy, Debug, Default)]
pub struct Peer {
    pub id: NodeId,
    /// (seq, RX time on our clock) of its last two beacons: the next beacon's stamp pairs
    /// with one of them.
    last_seq: [u16; 2],
    last_rx: [i64; 2],
    have_rx: [bool; 2],
    pub fit: Fit,
    /// Its mesh offset and state, from its newest beacon.
    pub off_us: i64,
    pub err_us: u32,
    pub state: SyncState,
    pub heard_us: i64,
    /// `L` for this link (µs), from both directions; None until it reports us back.
    pub lat_us: Option<i32>,
    /// Its newest beacon's time on air if we stamp the start of its frames, else 0
    /// ([`crate::backhaul::RxMeta::air_us`]).
    air_us: u16,
    /// The newest `L` from both directions was implausible: one of them is late.
    lat_odd: bool,
    /// It hears others of the mesh besides us.
    company: bool,
    outlier_run: u8,
    pub samples: u32,
    pub outliers: u32,
    pub resets: u32,
    /// Stamps it sent too coarse to use, and beacons whose stamp's beacon we never heard.
    pub coarse: u32,
    pub unpaired: u32,
}

impl Peer {
    fn new(id: NodeId) -> Peer {
        Peer { id, ..Default::default() }
    }

    /// Its clock - ours, now (the fit plus `L`), and that sample's error.
    pub fn theta(&self, now_us: i64) -> Option<(i64, i64)> {
        self.theta_min(now_us, FIT_MIN)
    }

    /// [`Peer::theta`] from a fit of at least `min` samples (founding takes one).
    pub fn theta_min(&self, now_us: i64, min: u8) -> Option<(i64, i64)> {
        if self.fit.len() < min.max(1) {
            return None;
        }
        let p = self.fit.predict(now_us)?;
        let (lat, lat_err) = match self.lat_us {
            // `L` is the mean of two delays, neither below 0: if they differ, the clock is off by
            // up to `L` ([`LAT_CLEAN_US`]).
            Some(l) if i64::from(l).abs() > LAT_CLEAN_US => (i64::from(l), i64::from(l).abs()),
            Some(l) => (i64::from(l), 0),
            None => (DEFAULT_LATENCY_US, ONE_WAY_ERR_US),
        };
        Some((p.y + lat, MIN_ERR_US + 2 * p.rms + lat_err))
    }
}

/// Time counters (reports).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TimeStats {
    pub beacons_tx: u32,
    /// Time beacons sent to a BLE link's peer (their own stamp path).
    pub link_beacons_tx: u32,
    pub beacons_rx: u32,
    pub stamps: u32,
    pub stamps_coarse: u32,
    pub steps: u32,
    pub slews: u32,
    /// Sum of |slew| (µs).
    pub slewed_us: i64,
    pub founded: u32,
    pub joined: u32,
    pub epochs: u32,
    pub bad: u32,
    /// Newer epochs heard in beacons and not taken: on a mesh with an admin key only the
    /// admin session's signed `TIME_BASE` sets the show epoch (mesh M7, desk #79).
    pub unsigned: u32,
}

/// One node's mesh time.
#[derive(Clone, Copy, Debug)]
pub struct MeshTime {
    pub me: NodeId,
    pub clock: MeshClock,
    pub state: SyncState,
    /// When it last founded / joined mesh time (Forming ends FORM_US later).
    since_us: i64,
    started_us: Option<i64>,
    pub err_us: i64,
    pub seq: u16,
    /// The BLE link's connection interval (µs, 0: there was no link).
    pub slot_us: u32,
    /// The beacon awaiting its completion stamp, and the newest stamp not yet sent.
    pending: Option<u16>,
    stamp: Option<Stamp>,
    /// The same for the time beacon sent over a BLE link (its own path: the next link
    /// beacon carries the link stamp, so the peer pairs it with its own RX time).
    link_pending: Option<u16>,
    link_stamp: Option<Stamp>,
    pub peers: [Option<Peer>; PEERS],
    last_update_us: Option<i64>,
    pub epoch: Option<ShowEpoch>,
    /// Signed epochs (mesh M7): beacons may only gossip the epoch the admin session's
    /// `TIME_BASE` command authorised ([`MeshTime::authorise`]); any other is ignored.
    pub epoch_signed: bool,
    pub epoch_allowed: Option<ShowEpoch>,
    /// The newest generation heard at all (a gateway originates above it).
    pub epoch_seen_gen: u32,
    pub stats: TimeStats,
    /// The newest estimate (reports).
    pub last_est: Option<Estimate>,
    pub last_adjust: Adjust,
    /// Against its peers only, at the last update ([`TimeQuality`]).
    pub quality: TimeQuality,
    /// The largest `L` ([`MeshTime::clean_lat_us`]) `quality` was measured with.
    quality_lat_us: u16,
    /// Our newest beacon's time on air if its receivers stamp its start, else 0.
    pub air_us: u16,
    /// How far off its peers it was after the last update's correction (µs): still to be slewed.
    to_go_us: i64,
    /// The last update with a quorum (or the start of forming): [`SyncReport::Degraded`].
    quorum_us: i64,
    /// The last step: (mesh time just after it, its size in µs). None: never stepped.
    pub last_step: Option<(i64, i64)>,
    /// This time came from peers (a lone founder's own is the mesh's by definition), and it
    /// was confirmed against them ([`CONFIRM_US`]).
    followed: bool,
    confirmed: bool,
    /// It has agreed with a peer: its time is no longer a lone founder's.
    met: bool,
    /// Peers on another time ([`MeshTime::yields_to`]).
    dissent: Option<Dissent>,
    /// A group yielded its running time to another's: the jump (µs), for what else is kept in
    /// mesh time ([`MeshTime::take_yielded`]).
    yielded_us: i64,
    /// The time it yielded from (its offset then), and when ([`LEFT_US`]).
    left: Option<(i64, i64)>,
    /// Since when the last slot's neighbour has it ([`VISIT_US`]).
    visit_us: i64,
    /// Tests: 1.19's rule, never yield.
    #[cfg(test)]
    old: bool,
}

/// Since when another time is heard, how far ahead of ours, and when that last shrank.
#[derive(Clone, Copy, Debug)]
struct Dissent {
    since_us: i64,
    gap_us: i64,
    shrunk_us: i64,
}

impl MeshTime {
    pub fn new(me: NodeId) -> MeshTime {
        MeshTime {
            me,
            clock: MeshClock::default(),
            state: SyncState::Unsynced,
            since_us: 0,
            started_us: None,
            err_us: i64::from(u32::MAX),
            seq: 0,
            slot_us: 0,
            pending: None,
            stamp: None,
            link_pending: None,
            link_stamp: None,
            peers: [None; PEERS],
            last_update_us: None,
            epoch: None,
            epoch_signed: false,
            epoch_allowed: None,
            epoch_seen_gen: 0,
            stats: TimeStats::default(),
            last_est: None,
            last_adjust: Adjust::Hold,
            quality: TimeQuality { sources: 0, agree: 0, quorum: false, offset_us: 0, err_us: 0, spread_us: 0 },
            quality_lat_us: 0,
            air_us: 0,
            to_go_us: 0,
            quorum_us: 0,
            last_step: None,
            followed: false,
            confirmed: false,
            met: false,
            dissent: None,
            yielded_us: 0,
            left: None,
            visit_us: 0,
            #[cfg(test)]
            old: false,
        }
    }

    /// [`MeshTime::new`] written in place at `dst` (firmware builds the stack in its heap
    /// block; by value this is a 2+ KB stack temporary on a tight create stack).
    ///
    /// # Safety
    /// `dst` is valid for writes; every field is initialised on return.
    pub unsafe fn init_in(dst: *mut MeshTime, me: NodeId) {
        use core::ptr::addr_of_mut as f;
        f!((*dst).me).write(me);
        f!((*dst).clock).write(MeshClock::default());
        f!((*dst).state).write(SyncState::Unsynced);
        f!((*dst).since_us).write(0);
        f!((*dst).started_us).write(None);
        f!((*dst).err_us).write(i64::from(u32::MAX));
        f!((*dst).seq).write(0);
        f!((*dst).slot_us).write(0);
        f!((*dst).pending).write(None);
        f!((*dst).stamp).write(None);
        f!((*dst).link_pending).write(None);
        f!((*dst).link_stamp).write(None);
        for i in 0..PEERS {
            f!((*dst).peers[i]).write(None);
        }
        f!((*dst).last_update_us).write(None);
        f!((*dst).epoch).write(None);
        f!((*dst).epoch_signed).write(false);
        f!((*dst).epoch_allowed).write(None);
        f!((*dst).epoch_seen_gen).write(0);
        f!((*dst).stats).write(TimeStats::default());
        f!((*dst).last_est).write(None);
        f!((*dst).last_adjust).write(Adjust::Hold);
        f!((*dst).quality).write(TimeQuality::default());
        f!((*dst).quality_lat_us).write(0);
        f!((*dst).air_us).write(0);
        f!((*dst).to_go_us).write(0);
        f!((*dst).quorum_us).write(0);
        f!((*dst).last_step).write(None);
        f!((*dst).followed).write(false);
        f!((*dst).confirmed).write(false);
        f!((*dst).met).write(false);
        f!((*dst).dissent).write(None);
        f!((*dst).yielded_us).write(0);
        f!((*dst).left).write(None);
        f!((*dst).visit_us).write(0);
        #[cfg(test)]
        f!((*dst).old).write(false);
    }

    /// The beacon built last was not queued: no stamp will come for it.
    pub fn cancel_pending(&mut self) {
        self.pending = None;
    }

    /// The beacon for a BLE link (design §4: time over BLE): as [`MeshTime::beacon`], but
    /// its `prev` is the link's own stamp, and its completion is the link's
    /// ([`MeshTime::on_link_stamp`]). Call after [`MeshTime::beacon`] in the same pass.
    pub fn link_beacon(&mut self, now_us: i64) -> TimeBeacon {
        let air_pending = self.pending;
        let air_stamp = self.stamp.take();
        self.stamp = self.link_stamp.take();
        let b = self.beacon(now_us);
        self.link_pending = self.pending;
        self.pending = air_pending;
        self.stamp = air_stamp;
        self.stats.beacons_tx -= 1;
        self.stats.link_beacons_tx += 1;
        b
    }

    /// The link beacon's departure, stamped by the BLE leg.
    pub fn on_link_stamp(&mut self, done_us: i64, err_us: i64) {
        let Some(seq) = self.link_pending.take() else { return };
        self.link_stamp = Some(Stamp { seq, done_us, err_us: err_us.clamp(0, u16::MAX as i64) as u16 });
    }

    pub fn cancel_link_pending(&mut self) {
        self.link_pending = None;
    }

    /// Mesh time at local instant `local_us` (meaningful once not Unsynced).
    pub fn mesh_us(&self, local_us: i64) -> i64 {
        self.clock.mesh_us(local_us)
    }

    /// The local instant of mesh time `mesh_us`.
    pub fn local_us(&self, mesh_us: i64) -> i64 {
        mesh_us - self.clock.offset_us
    }

    pub fn synced(&self) -> bool {
        self.state != SyncState::Unsynced
    }

    /// The slot of neighbour `id`, made if there is one for it ([`PEERS`]). `far`: its beacon alone
    /// shows another time ([`FAR_US`]); it needn't wait for the last slot.
    fn slot_for(&self, now_us: i64, id: NodeId, far: bool) -> Option<usize> {
        const LAST: usize = PEERS - 1;
        if let Some(i) = self.peers.iter().position(|p| p.is_some_and(|p| p.id == id)) {
            return Some(i);
        }
        if let Some(i) = self.peers.iter().position(|p| p.is_none_or(|p| now_us - p.heard_us > PEER_STALE_US)) {
            return Some(i);
        }
        let highest = (0..LAST).max_by_key(|&i| self.peers[i].map_or(0, |p| p.id))?;
        if self.peers[highest].is_some_and(|p| id < p.id) {
            return Some(highest);
        }
        let v = self.peers[LAST]?;
        let apart = v.theta(now_us).is_some_and(|(theta, err)| (theta + v.off_us - self.clock.offset_us).abs() > err + self.err_us.clamp(MIN_ERR_US, 5_000));
        let been = now_us - self.visit_us;
        let free = if apart { been >= VISIT_MAX_US } else { been >= if far { VISIT_FAR_US } else { VISIT_US } };
        free.then_some(LAST)
    }

    fn peer_mut(&mut self, now_us: i64, id: NodeId, far: bool) -> Option<&mut Peer> {
        let i = self.slot_for(now_us, id, far)?;
        if self.peers[i].is_none_or(|p| p.id != id) {
            let mut p = Peer::new(id);
            p.heard_us = now_us;
            self.peers[i] = Some(p);
            if i == PEERS - 1 {
                self.visit_us = now_us;
            }
        }
        self.peers[i].as_mut()
    }

    /// The completion stamp of the beacon queued last (the backhaul's [`crate::backhaul::TxStamp`]).
    pub fn on_stamp(&mut self, done_us: i64, err_us: i64) {
        let Some(seq) = self.pending.take() else { return };
        if err_us > MAX_STAMP_ERR_US {
            self.stats.stamps_coarse += 1;
        }
        self.stats.stamps += 1;
        self.stamp = Some(Stamp { seq, done_us, err_us: err_us.clamp(0, u16::MAX as i64) as u16 });
    }

    /// [`MeshTime::on_beacon_air`] for a stamp that marks the end of the frame.
    pub fn on_beacon(&mut self, now_us: i64, from: NodeId, rx_us: i64, b: &TimeBeacon) -> Option<ShowEpoch> {
        self.on_beacon_air(now_us, from, rx_us, 0, b)
    }

    /// A neighbour's beacon, received at `rx_us` (our clock, the hardware RX timestamp); `air_us`
    /// more until its end, which is what its sender stamps.
    /// Returns the show epoch if this beacon brought a newer one.
    pub fn on_beacon_air(&mut self, now_us: i64, from: NodeId, rx_us: i64, air_us: u16, b: &TimeBeacon) -> Option<ShowEpoch> {
        let rx_us = rx_us + i64::from(air_us);
        if from == self.me {
            return None;
        }
        self.stats.beacons_rx += 1;
        self.track(now_us, from, rx_us, air_us, b);
        // 4. The show epoch, from any neighbour (on a signed mesh, only the one the admin
        // session authorised).
        match b.epoch {
            Some(e) if self.epoch.is_none_or(|mine| e.newer_than(&mine)) => {
                self.epoch_seen_gen = self.epoch_seen_gen.max(e.gen);
                if self.epoch_signed && self.epoch_allowed != Some(e) {
                    self.stats.unsigned += 1;
                    return None;
                }
                self.epoch = Some(e);
                self.stats.epochs += 1;
                Some(e)
            }
            _ => None,
        }
    }

    /// The part of [`Self::on_beacon_air`] for the clock fit: only a neighbour with a slot.
    fn track(&mut self, now_us: i64, from: NodeId, rx_us: i64, air_us: u16, b: &TimeBeacon) {
        let me = self.me;
        // Our beacons on the medium this one came by: what its fit of us still has in it.
        let mine_us = if air_us > 0 { i64::from(self.air_us) } else { 0 };
        // (Its time now by the stamp of its last beacon, one period ago, less a mean jitter.)
        let theirs = b.prev.map(|p| p.done_us.saturating_add(b.offset_us).saturating_add(BEACON_US * 7 / 8));
        let far = self.synced() && b.state != SyncState::Unsynced && theirs.is_some_and(|m| m.saturating_sub(self.mesh_us(rx_us)).saturating_abs() > FAR_US);
        let Some(p) = self.peer_mut(now_us, from, far) else { return };
        p.heard_us = now_us;
        p.air_us = air_us;
        // Its offset belongs to the clock it is on now, our fit to the clock it was on: one value.
        // After its restart, the new offset on the old fit is a time nobody has (a lamp alone with
        // it stepped there, minutes away). So an offset that jumped waits for a stamp that fits;
        // until then the old pair stands: the time it did have.
        let jumped = p.fit.len() > 0 && b.offset_us.saturating_sub(p.off_us).saturating_abs() > OUTLIER_US;
        // A beacon that comes late has an older offset, and says nothing about a restart.
        let newest = (0..2).filter(|&k| p.have_rx[k]).max_by_key(|&k| p.last_rx[k]).map(|k| p.last_seq[k]);
        let late = newest.is_some_and(|n| n.wrapping_sub(b.seq) < crate::replay::WINDOW as u16);
        let (mut fits, mut odd) = (false, None);
        // 1. Two-step: the stamp of an earlier beacon, paired with its RX time.
        if let Some(st) = b.prev {
            let rx = (0..2).find(|&k| p.have_rx[k] && p.last_seq[k] == st.seq).map(|k| p.last_rx[k]);
            match rx {
                None => p.unpaired += 1,
                Some(_) if st.err_us as i64 > MAX_STAMP_ERR_US => p.coarse += 1,
                Some(r) => {
                    let y = st.done_us - r;
                    let pred = if p.fit.len() >= 4 { p.fit.predict(r).map(|q| q.y) } else { None };
                    match pred {
                        Some(q) if (y - q).abs() > OUTLIER_US => {
                            p.outliers += 1;
                            odd = Some((r, y));
                        }
                        _ => {
                            p.outlier_run = 0;
                            p.fit.push(r, y);
                            p.samples += 1;
                            fits = true;
                        }
                    }
                }
            }
        }
        if odd.is_some() || jumped && !fits && !late {
            p.outlier_run += 1;
            if p.outlier_run >= RESET_AFTER {
                // Its clock jumped (a reboot): start over.
                p.fit.clear();
                if let Some((r, y)) = odd {
                    p.fit.push(r, y);
                }
                p.lat_us = None;
                p.resets += 1;
                p.outlier_run = 0;
                fits = true;
            }
        }
        // 2. Keep this beacon's RX time for its stamp (in the next beacon).
        let k = if !p.have_rx[0] || (p.have_rx[1] && p.last_rx[0] <= p.last_rx[1]) { 0 } else { 1 };
        (p.last_seq[k], p.last_rx[k]) = (b.seq, rx_us);
        p.have_rx[k] = true;
        if (fits || !jumped) && !late {
            p.off_us = b.offset_us;
        }
        p.err_us = b.err_us;
        p.state = b.state;
        p.company = b.rev[..(b.n_rev as usize).min(REV)].iter().any(|(id, _)| *id != me);
        // 3. Its fit of us: the two directions give L.
        if let Some(&(_, back)) = b.rev[..(b.n_rev as usize).min(REV)].iter().find(|(id, _)| *id == me) {
            if p.fit.len() >= FIT_MIN {
                if let Some(q) = p.fit.predict(rx_us) {
                    // q.y = θ - L, back = -θ - L (θ: its clock - ours), and `back` with our
                    // beacons' time on air (the wire's convention since M4, so that lamps of
                    // any version fit).
                    let l = -(q.y + back - mine_us) / 2;
                    p.lat_odd = l.abs() >= LAT_MAX_US;
                    if !p.lat_odd {
                        let l = l as i32; // under LAT_MAX_US
                        p.lat_us = Some(match p.lat_us {
                            None => l,
                            Some(old) => old + (l - old) / 8,
                        });
                    }
                }
            }
        }
    }

    /// The admin session's signed `TIME_BASE` (mesh M7): this is the show epoch, whatever
    /// its generation (the command's per-receiver MAC and sequence make it fresh). Returns it
    /// if it changed ours.
    pub fn authorise(&mut self, e: ShowEpoch) -> Option<ShowEpoch> {
        self.epoch_allowed = Some(e);
        self.epoch_seen_gen = self.epoch_seen_gen.max(e.gen);
        if self.epoch == Some(e) {
            return None;
        }
        self.epoch = Some(e);
        self.stats.epochs += 1;
        Some(e)
    }

    /// Originate a show epoch (this device's app set or cleared its time base): the next
    /// generation, gossiped from the next beacon on.
    pub fn originate(&mut self, epoch_mesh_us: Option<i64>) -> ShowEpoch {
        let gen = self.epoch.map_or(0, |e| e.gen).max(self.epoch_seen_gen).saturating_add(1);
        let e = ShowEpoch { gen, origin: self.me, epoch_mesh_us };
        self.epoch = Some(e);
        self.epoch_allowed = Some(e);
        self.stats.epochs += 1;
        e
    }

    /// The sources usable now: (peer index, its sample).
    fn sources(&self, now_us: i64, min_state: SyncState, out: &mut [Sample; PEERS + 1]) -> usize {
        self.sources_min(now_us, min_state, FIT_MIN, out)
    }

    fn sources_min(&self, now_us: i64, min_state: SyncState, min_fit: u8, out: &mut [Sample; PEERS + 1]) -> usize {
        let mut n = 0;
        for p in self.peers.iter().flatten() {
            if now_us - p.heard_us > PEER_STALE_US || p.state < min_state {
                continue;
            }
            if let Some((theta, err)) = p.theta_min(now_us, min_fit) {
                out[n] = Sample { peer: p.id, offset_us: theta + p.off_us, err_us: err + (p.err_us as i64).min(5_000) / 4 };
                n += 1;
            }
        }
        n
    }

    fn step_to(&mut self, now_us: i64, offset: i64, state: SyncState) -> Adjust {
        let d = offset - self.clock.offset_us;
        self.clock.offset_us = offset;
        if self.state != state && state == SyncState::Forming {
            self.since_us = now_us;
            self.quorum_us = now_us;
        }
        self.state = state;
        if d != 0 {
            self.stats.steps += 1;
            self.last_step = Some((self.clock.mesh_us(now_us), d));
            Adjust::Step(d)
        } else {
            Adjust::Hold
        }
    }

    /// Step this node's mesh time by `delta_us` now, as an aggregate step would (counted, and
    /// kept as the last step): a fault injection for the telemetry's HITL test (#1424 M4).
    /// The node's own estimate pulls it back to its peers' afterwards. Not while unsynced.
    pub fn inject_step(&mut self, now_us: i64, delta_us: i64) -> bool {
        if self.state == SyncState::Unsynced || delta_us == 0 {
            return false;
        }
        let _ = self.step_to(now_us, self.clock.offset_us + delta_us, self.state);
        self.yielded_us += delta_us;
        true
    }

    /// The sync state to report: [`SyncReport::Degraded`] for a synced node that has heard
    /// peers and has had no quorum for [`DEGRADE_US`].
    pub fn report(&self, now_us: i64) -> SyncReport {
        match self.state {
            SyncState::Unsynced => SyncReport::Unsynced,
            SyncState::Forming => SyncReport::Forming,
            SyncState::Synced if self.uncompared() => {
                let heard = self.peers.iter().flatten().any(|p| now_us - p.heard_us <= PEER_STALE_US);
                if heard { SyncReport::Forming } else { SyncReport::Degraded }
            }
            SyncState::Synced if self.peers.iter().any(|p| p.is_some()) && now_us - self.quorum_us > DEGRADE_US => SyncReport::Degraded,
            SyncState::Synced => SyncReport::Synced,
        }
    }

    /// Since the last quorum (or the start of forming), µs; None while unsynced.
    pub fn quorum_age_us(&self, now_us: i64) -> Option<i64> {
        (self.state != SyncState::Unsynced).then_some(now_us - self.quorum_us)
    }

    /// [`MeshTime::report`] as of the last update (callers without a clock reading).
    pub fn report_last(&self) -> SyncReport {
        self.report(self.last_update_us.unwrap_or(0))
    }

    /// The error to report (µs): [`TimeQuality::err_us`] when there were peers to measure
    /// against, else the algorithm's own (a lone or unsynced node has nothing better). `L` is
    /// added: the two directions of a link may differ by that much. Not less than the `L` it was
    /// measured with: a late packet's share leaves `L` with every beacon, but the offset only
    /// with the next measurement. Unknown (`u32::MAX`, as while
    /// unsynced) for a lamp that heard others but has not compared its time with theirs yet.
    pub fn report_err_us(&self) -> i64 {
        if self.quality.sources == 0 && self.uncompared() {
            return i64::from(u32::MAX);
        }
        let l = self.clean_lat_us().max(self.quality_lat_us);
        let e = if self.quality.sources > 0 { i64::from(self.quality.err_us) } else { self.err_us } + i64::from(l);
        if self.unconfirmed() {
            e.max(self.unconfirmed_err_us())
        } else {
            e
        }
    }

    /// The largest `L` of its links, of those not in their samples' error already
    /// ([`Peer::theta_min`]).
    fn clean_lat_us(&self) -> u16 {
        let l = self.peers.iter().flatten().filter_map(|p| p.lat_us).map(|l| i64::from(l).abs());
        l.filter(|&l| l <= LAT_CLEAN_US).max().unwrap_or(0) as u16
    }

    /// Two times in one mesh (it formed in parts, or a lamp ran alone) and no majority to settle
    /// it: each side would keep its own for good. The same rule on both sides picks one: a node
    /// that hears no one on its time yields to one that hears others; otherwise the time that is
    /// behind yields (the lamps that have run for longer keep their effects in place). Only
    /// times measurably apart count, so the two sides never both see themselves behind; nearly
    /// equal ones agree and are averaged. A lone lamp yields first ([`YIELD_ALONE_US`]), a
    /// group after [`YIELD_GROUP_US`], so what one fault or one lone lamp causes is over by then.
    ///
    /// Firmware up to 1.19 does not know the rule: a dissent that does not shrink by a tenth in
    /// [`YIELD_ANYWAY_US`] (twice that with one companion) is ended by this side.
    ///
    /// `s`: the peers' samples. Returns the time to take, if this node yields now.
    fn yields_to(&mut self, now_us: i64, s: &[Sample]) -> Option<Estimate> {
        #[cfg(test)]
        if self.old {
            return None;
        }
        let mine = self.clock.offset_us;
        let my_err = self.err_us.clamp(MIN_ERR_US, 5_000);
        let apart = |x: &Sample| (x.offset_us - mine).abs() > x.err_us + my_err;
        let company = |x: &Sample| self.peers.iter().flatten().any(|p| p.id == x.peer && p.company);
        // The other time that wins against the most: one with company first, then the latest.
        let Some(other) = s.iter().filter(|x| apart(x)).max_by_key(|x| (company(x), x.offset_us)) else {
            self.dissent = None;
            return None;
        };
        let gap = other.offset_us - mine;
        // Before a jump, those a slew would bring together are on this node's time too: lamps on
        // 1.19 in a large room drift apart by milliseconds, and are still its company.
        let on_ours = |x: &Sample| !apart(x) || gap.abs() > STEP_US && (x.offset_us - mine).abs() <= STEP_US;
        let friends = s.iter().filter(|x| on_ours(x)).count();
        let d = self.dissent.get_or_insert(Dissent { since_us: now_us, gap_us: gap, shrunk_us: now_us });
        if gap.abs() < d.gap_us.abs() / 10 * 9 || (gap < 0) != (d.gap_us < 0) {
            (d.gap_us, d.shrunk_us) = (gap, now_us);
        }
        let d = *d;
        let loses = match (friends > 0, company(other)) {
            (false, true) => true,
            (true, false) => false,
            _ => other.offset_us > mine,
        };
        let moved = self.left.is_some_and(|l| now_us - l.1 < BACK_US);
        let hold = match friends {
            _ if !self.met && !self.followed => 0,
            0 if moved && gap < 0 => BACK_US,
            0 => YIELD_ALONE_US,
            _ => YIELD_GROUP_US,
        };
        let anyway = !moved && friends <= 1 && now_us - d.shrunk_us >= YIELD_ANYWAY_US * (1 + friends as i64);
        (loses && now_us - d.since_us >= hold || anyway).then_some(Estimate { offset_us: other.offset_us, err_us: other.err_us, agree: 1, confidence: Confidence::Low })
    }

    /// Another time is heard in the mesh and which one it will be is not settled: about how far
    /// it is ahead of ours (0: none).
    pub fn gap_us(&self) -> i64 {
        self.dissent.map_or(0, |d| d.gap_us)
    }

    /// Ours is a time shared with others, not one still forming or a lone lamp's own (which gives
    /// way at once).
    pub fn shared(&self) -> bool {
        self.state == SyncState::Synced && (self.met || self.followed)
    }

    /// Its time has agreed with another lamp's or came from one: not a lone founder's own, which
    /// any running group it meets replaces (#2401: a time kept from before a restart is judged
    /// against mesh time only from then on).
    pub fn from_peers(&self) -> bool {
        self.met || self.followed
    }

    /// How far this node's mesh time jumped when it left the time it shared with others (once
    /// each; 0: not). A lone lamp's first step is not one: what it holds in mesh time came from
    /// the mesh it steps to.
    pub fn take_yielded(&mut self) -> i64 {
        core::mem::take(&mut self.yielded_us)
    }

    /// It runs on a time of its own and heard another lamp, but had too few usable readings of its
    /// clock to compare, or too coarse ones ([`CONFIRM_US`]): that they are in step is not known.
    /// That one going quiet does not change it.
    fn uncompared(&self) -> bool {
        !self.met
            && !self.followed
            && (self.quality.sources == 0 || i64::from(self.quality.err_us) > CONFIRM_US)
            && self.peers.iter().any(|p| p.is_some())
    }

    /// The least error a time not confirmed yet has: a packet over the link may be one connection
    /// event late.
    fn unconfirmed_err_us(&self) -> i64 {
        UNCONFIRMED_ERR_US.max(i64::from(self.slot_us) + crate::ble_leg::LINK_US)
    }

    /// Its time came from peers and is not confirmed yet ([`CONFIRM_US`]).
    pub fn unconfirmed(&self) -> bool {
        self.followed && !self.confirmed
    }

    /// The error a beacon states (µs): the estimate's, and how far off its peers the lamp still is
    /// (1 ms takes 2 s to slew); more while the time is not confirmed.
    pub fn stated_err_us(&self) -> i64 {
        let e = self.err_us + self.to_go_us;
        if self.unconfirmed() {
            e.max(self.unconfirmed_err_us())
        } else {
            e
        }
    }

    /// Confirm a time taken from peers, once, by the last measurement against them.
    fn confirm(&mut self, now_us: i64) {
        if !self.unconfirmed() || self.quality.sources == 0 || i64::from(self.quality.err_us) > CONFIRM_US {
            return;
        }
        self.confirmed = self.peers.iter().flatten().any(|p| {
            let n = p.fit.len();
            now_us - p.heard_us <= PEER_STALE_US
                && !p.lat_odd
                && (n as usize == FIT_N || (n >= CONFIRM_FIT && p.lat_us.is_some()))
                && p.fit.predict(now_us).is_some_and(|q| 4 * q.used >= 3 * n)
        });
    }

    /// Measure against the peers only ([`TimeQuality`]); `before_us` is our mesh offset
    /// before this update's correction.
    fn measure(&mut self, now_us: i64, before_us: i64) {
        let mut s = [Sample { peer: 0, offset_us: 0, err_us: 0 }; PEERS + 1];
        let n = self.sources(now_us, SyncState::Forming, &mut s);
        if n == 0 {
            self.quality = TimeQuality::default();
            return;
        }
        let e = aggregate(&s[..n], (n - 1) / 2);
        let (lo, hi) = s[..n].iter().fold((i64::MAX, i64::MIN), |(lo, hi), x| (lo.min(x.offset_us), hi.max(x.offset_us)));
        let spread = hi - lo;
        // With a quorum, the intersection's half-width; without one (a lone peer, or peers
        // that disagree), the tightest peer interval or half the spread, whichever is wider.
        let half = if e.confidence == Confidence::High {
            e.err_us
        } else {
            s[..n].iter().map(|x| x.err_us).min().unwrap_or(0).max(spread / 2)
        };
        // Once their beacons are overdue, theirs is a clock read ahead, ever less sure.
        let heard_us = self.peers.iter().flatten().filter(|p| p.state >= SyncState::Forming).map(|p| p.heard_us).max().unwrap_or(now_us);
        let half = half + (now_us - heard_us - BEACON_US).max(0) * HOLDOVER_PPM / 1_000_000;
        let offset = e.offset_us - before_us;
        self.to_go_us = (e.offset_us - self.clock.offset_us).abs();
        self.quality_lat_us = self.clean_lat_us();
        self.quality = TimeQuality {
            sources: n as u8,
            agree: e.agree.min(255) as u8,
            quorum: e.confidence == Confidence::High,
            offset_us: sat_i32(offset),
            err_us: sat_u32(offset.saturating_abs().saturating_add(half)),
            spread_us: sat_u32(spread),
        };
    }

    /// Re-estimate mesh time (call once per beacon period; [`MeshTime::due`] does).
    pub fn update(&mut self, now_us: i64) -> Adjust {
        let before_us = self.clock.offset_us;
        let adj = self.estimate(now_us);
        if self.state != SyncState::Unsynced {
            self.measure(now_us, before_us);
            self.confirm(now_us);
        }
        adj
    }

    fn estimate(&mut self, now_us: i64) -> Adjust {
        let started = *self.started_us.get_or_insert(now_us);
        let dt = now_us - self.last_update_us.unwrap_or(now_us);
        self.last_update_us = Some(now_us);
        let mut s = [Sample { peer: 0, offset_us: 0, err_us: 0 }; PEERS + 1];
        let adj = match self.state {
            SyncState::Unsynced => {
                let mut n = self.sources(now_us, SyncState::Synced, &mut s);
                if n == 0 {
                    n = self.sources(now_us, SyncState::Forming, &mut s);
                }
                if n > 0 {
                    // Join: the synced neighbourhood's time (no vote of ours), else a forming one's.
                    let e = combine(&s[..n], (n - 1) / 2);
                    self.last_est = Some(e);
                    self.err_us = e.err_us;
                    self.followed = true;
                    self.stats.joined += 1;
                    self.step_to(now_us, e.offset_us, SyncState::Forming)
                } else if now_us - started >= LISTEN_US {
                    // Found: the latest clock among us and every neighbour heard (one sample
                    // each is enough to rank seconds-apart clocks; the forming phase refines).
                    let n = self.sources_min(now_us, SyncState::Unsynced, 1, &mut s);
                    let best = s[..n].iter().map(|x| x.offset_us).fold(self.clock.offset_us, i64::max);
                    self.err_us = s[..n].iter().map(|x| x.err_us).min().unwrap_or(MIN_ERR_US);
                    self.stats.founded += 1;
                    self.step_to(now_us, best, SyncState::Forming)
                } else {
                    Adjust::Hold
                }
            }
            SyncState::Forming | SyncState::Synced => {
                if self.state == SyncState::Forming && now_us - self.since_us >= FORM_US && !self.unconfirmed() {
                    self.state = SyncState::Synced;
                }
                let mut adj = None;
                if self.state == SyncState::Forming {
                    // A synced neighbourhood wins (adopted whenever it is measurably apart: a
                    // forming clock has no vote, and a lamp with one neighbour, a BLE leaf,
                    // would otherwise never get a quorum to correct it); among forming ones,
                    // the latest.
                    let n = self.sources(now_us, SyncState::Synced, &mut s);
                    if n > 0 {
                        let mut e = combine(&s[..n], (n - 1) / 2);
                        // No majority: the latest time, and not back from it. On about the latest
                        // already, it holds; it slews only if the median is close. (The median of a room of lamps on 1.19, each on a time of its
                        // own, is another with every neighbour that gets or loses a slot.)
                        if n > 2 && e.confidence != Confidence::High {
                            let mine = self.clock.offset_us;
                            let near = |o: i64| self.followed && (o - mine).abs() <= STEP_US;
                            let latest = s[..n].iter().max_by_key(|x| x.offset_us).copied().unwrap_or(s[0]);
                            if !near(e.offset_us) && !near(latest.offset_us) && !(self.followed && latest.offset_us < mine) {
                                (e.offset_us, e.err_us) = (latest.offset_us, latest.err_us);
                            } else {
                                if !near(e.offset_us) {
                                    e.offset_us = mine;
                                }
                                adj = Some(self.clock.update(&e, n, dt));
                            }
                        }
                        // Its time is theirs from now on, stepped to or close already.
                        self.followed = true;
                        if adj.is_none() && (e.offset_us - self.clock.offset_us).abs() > (2 * e.err_us).max(1_000) {
                            self.last_est = Some(e);
                            self.err_us = e.err_us.max(MIN_ERR_US);
                            adj = Some(self.step_to(now_us, e.offset_us, SyncState::Forming));
                        }
                    } else {
                        let n = self.sources(now_us, SyncState::Forming, &mut s);
                        // (Stepped to, not slewed: at 0.5 ms/s a lamp would be out of step with
                        // the others for up to 100 s, and count as synced for most of it.)
                        if let Some(x) = s[..n].iter().max_by_key(|x| x.offset_us) {
                            if x.offset_us - self.clock.offset_us > (2 * x.err_us).max(1_000) {
                                self.err_us = x.err_us.max(MIN_ERR_US);
                                self.followed = true;
                                adj = Some(self.step_to(now_us, x.offset_us, SyncState::Forming));
                            }
                        }
                    }
                }
                match adj {
                    Some(a) => a,
                    None => {
                        let mut n = self.sources(now_us, SyncState::Forming, &mut s);
                        if let Some((old, _)) = self.left.filter(|l| now_us - l.1 < LEFT_US) {
                            let mine = self.clock.offset_us;
                            let mut k = 0;
                            for i in 0..n {
                                if (s[i].offset_us - mine).abs() <= (s[i].offset_us - old).abs() {
                                    s[k] = s[i];
                                    k += 1;
                                }
                            }
                            n = k;
                        }
                        s[n] = Sample { peer: self.me, offset_us: self.clock.offset_us, err_us: self.err_us.clamp(MIN_ERR_US, 5_000) };
                        let total = n + 1;
                        let f = (total - 1) / 2;
                        let mut e = combine(&s[..total], f);
                        let shared = self.met || self.followed;
                        if n > 0 && e.confidence == Confidence::High {
                            self.quorum_us = now_us;
                            // (Anything agrees with a reading that may be 0.3 s off.)
                            self.met |= s[..n].iter().any(|x| x.err_us <= CONFIRM_US);
                        }
                        if self.state == SyncState::Synced {
                            if let Some(y) = self.yields_to(now_us, &s[..n]) {
                                e = y; // slewed to below, if it is close
                                let lone = !self.met && !self.followed;
                                if lone || (y.offset_us - self.clock.offset_us).abs() > STEP_US {
                                    self.last_est = Some(y);
                                    self.err_us = y.err_us;
                                    self.dissent = None;
                                    self.followed = true;
                                    // It ran alone until now: it joins the mesh it found.
                                    if !lone {
                                        self.left = Some((self.clock.offset_us, now_us));
                                        self.yielded_us += y.offset_us - self.clock.offset_us;
                                    }
                                    let state = if lone { SyncState::Forming } else { SyncState::Synced };
                                    self.last_adjust = self.step_to(now_us, y.offset_us, state);
                                    return self.last_adjust;
                                }
                            }
                        }
                        self.last_est = Some(e);
                        if n == 0 {
                            // Alone: keep running on our own clock (away from the peers it
                            // came from, ever less sure of theirs).
                            if self.followed {
                                self.err_us += dt.max(0) * HOLDOVER_PPM / 1_000_000;
                            }
                            // The last thing measured against them stays true (`quality` is
                            // the last update's): it was that far off when it lost them. A
                            // confirmed time further off than a step is another mesh time's.
                            let q = self.quality;
                            if q.sources > 0 && shared && (self.unconfirmed() || i64::from(q.offset_us).abs() <= STEP_US) {
                                self.err_us = self.err_us.max(i64::from(q.err_us));
                            }
                            Adjust::Hold
                        } else {
                            self.err_us = e.err_us.max(MIN_ERR_US);
                            let a = self.clock.update(&e, f, dt);
                            match a {
                                Adjust::Step(d) => {
                                    if shared {
                                        self.yielded_us += d;
                                    }
                                    self.stats.steps += 1;
                                    self.last_step = Some((self.clock.mesh_us(now_us), d));
                                }
                                Adjust::Slew(d) => {
                                    self.stats.slews += 1;
                                    self.stats.slewed_us += d.abs();
                                }
                                Adjust::Hold => {}
                            }
                            a
                        }
                    }
                }
            }
        };
        self.last_adjust = adj;
        adj
    }

    /// Build the next beacon (update the estimate first). The beacon's completion stamp is
    /// expected next ([`MeshTime::on_stamp`]).
    pub fn beacon(&mut self, now_us: i64) -> TimeBeacon {
        self.update(now_us);
        self.seq = self.seq.wrapping_add(1);
        let mut rev = [(0, 0); REV];
        let mut n = 0;
        // From another neighbour each time: with more than REV of them everyone gets its turn (one
        // that never does can't tell its delay from its clock, and counts for little).
        let first = usize::from(self.seq as u8) % PEERS;
        for p in (0..PEERS).filter_map(|i| self.peers[(first + i) % PEERS].as_ref()) {
            if n == REV || now_us - p.heard_us > PEER_STALE_US || p.fit.len() < FIT_MIN {
                continue;
            }
            if let Some(q) = p.fit.predict(now_us) {
                rev[n] = (p.id, q.y + i64::from(p.air_us));
                n += 1;
            }
        }
        let b = TimeBeacon {
            seq: self.seq,
            state: self.state,
            prev: self.stamp.take(),
            offset_us: self.clock.offset_us,
            err_us: self.stated_err_us().clamp(0, u32::MAX as i64) as u32,
            epoch: self.epoch,
            rev,
            n_rev: n as u8,
        };
        self.pending = Some(self.seq);
        self.stats.beacons_tx += 1;
        b
    }
}

/// [`aggregate`], then (at high confidence) the inverse-variance mean of the sources that
/// agree, kept inside their common interval: Marzullo picks who to trust, the mean spends
/// all of their precision (NTP's combine step).
pub fn combine(samples: &[Sample], f: usize) -> Estimate {
    let e = aggregate(samples, f);
    if e.confidence != Confidence::High {
        return e;
    }
    // Offsets relative to the estimate (small), weights 1/err² scaled (err ≥ 1 µs).
    let (mut wsum, mut acc) = (0i64, 0i64);
    for s in samples {
        let d = s.offset_us - e.offset_us;
        if d.abs() <= s.err_us {
            let err = s.err_us.clamp(1, 1_000_000);
            let w = (1_000_000_000 / (err * err)).max(1);
            wsum += w;
            acc += w * d;
        }
    }
    if wsum == 0 {
        return e;
    }
    let m = e.offset_us + acc / wsum;
    let lo = e.offset_us - e.err_us;
    let hi = e.offset_us + e.err_us;
    Estimate { offset_us: m.clamp(lo, hi), ..e }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beacon_round_trips() {
        let mut rev = [(0, 0); REV];
        rev[0] = (7, -123_456_789_012);
        rev[1] = (9, 42);
        let b = TimeBeacon {
            seq: 65535,
            state: SyncState::Synced,
            prev: Some(Stamp { seq: 65534, done_us: 9_876_543_210, err_us: 12 }),
            offset_us: -55_000_000,
            err_us: 80,
            epoch: Some(ShowEpoch { gen: 3, origin: 0x1130, epoch_mesh_us: Some(123_000_000) }),
            rev,
            n_rev: 2,
        };
        let mut buf = [0u8; BEACON_MAX];
        let n = b.encode(&mut buf).unwrap();
        assert_eq!(TimeBeacon::decode(&buf[..n]), Some(b));
        let full = TimeBeacon { n_rev: REV as u8, ..b };
        assert!(full.encode(&mut buf).is_some(), "BEACON_MAX holds a full beacon");
        let cleared = TimeBeacon { prev: None, epoch: Some(ShowEpoch { gen: 4, origin: 1, epoch_mesh_us: None }), n_rev: 0, rev: [(0, 0); REV], ..b };
        let n = cleared.encode(&mut buf).unwrap();
        assert_eq!(TimeBeacon::decode(&buf[..n]), Some(cleared));
        assert_eq!(TimeBeacon::decode(&buf[..n - 1]), None);
        buf[0] = 2;
        assert_eq!(TimeBeacon::decode(&buf[..n]), None);
    }

    #[test]
    fn fit_tracks_offset_and_drift_and_drops_outliers() {
        let mut f = Fit::default();
        // y = 1e9 + 20 ppm drift, samples every 0.5 s, ±10 µs noise, one 900 µs outlier.
        for k in 0..FIT_N as i64 {
            let t = 10_000_000 + k * 500_000;
            let noise = [7, -3, 10, -9, 2, 0, -6, 4, 9, -10, 1, -2][k as usize];
            let y = 1_000_000_000 + t * 20 / 1_000_000 + noise + if k == 5 { 900 } else { 0 };
            f.push(t, y);
        }
        let at = 10_000_000 + 12 * 500_000;
        let p = f.predict(at).unwrap();
        let truth = 1_000_000_000 + at * 20 / 1_000_000;
        assert!((p.y - truth).abs() <= 10, "{p:?} vs {truth}");
        assert_eq!(p.used, FIT_N as u8 - 1, "the outlier is dropped");
        assert!((p.drift_ppb - 20_000).abs() < 2_000, "{p:?}");
        assert!(p.rms <= 10, "{p:?}");
    }

    /// Three or four readings with a late packet among them: the line may not point further than
    /// the readings themselves (it pointed 109 ms away, and the lamp stepped there).
    /// The two directions of a link differ (late packets one way): the clock taken from them says
    /// how far off it may be.
    #[test]
    fn a_late_direction_counts_as_error() {
        for (there, back) in [(100i64, 100), (0, 36_000), (12_000, 0), (3_000, 9_000)] {
            let mut p = Peer::new(2);
            for k in 0..12 {
                p.fit.push(k * 500_000, 7_000 - there); // its clock is 7 ms ahead
            }
            p.lat_us = Some(((there + back) / 2) as i32);
            let (theta, err) = p.theta(6_000_000).unwrap();
            assert!((theta - 7_000).abs() <= err, "{there}/{back}: {theta} +- {err}");
            assert!(there + back > 2_000 || err <= 2 * MIN_ERR_US, "a clean link stays precise: {err}");
        }
    }

    /// A time not confirmed yet may be one connection event late, however long the link's
    /// interval is: the lamp's report and both its beacons say so.
    #[test]
    fn an_unconfirmed_time_allows_for_the_links_own_interval() {
        for (slot_us, least) in [(0, 60_000), (50_000, 60_000), (100_000, 110_000), (200_000, 210_000)] {
            let mut t = MeshTime::new(1);
            (t.state, t.err_us, t.slot_us) = (SyncState::Forming, 40, slot_us);
            assert!(t.report_err_us() < 1_000, "its own time");
            t.followed = true;
            assert_eq!(t.report_err_us(), least);
            assert!(t.beacon(1_000).err_us as i64 >= least && t.link_beacon(2_000).err_us as i64 >= least);
        }
    }

    /// A lamp on its own time that heard another it couldn't compare with yet doesn't say it is
    /// synced, nor how far off it is, also once that one is gone. Nobody ever there: its own time
    /// is all there is.
    #[test]
    fn a_lamp_that_could_not_compare_yet_is_not_synced() {
        let mut t = MeshTime::new(1);
        (t.state, t.err_us) = (SyncState::Synced, 40);
        t.update(20_000_000);
        assert_eq!((t.report_last(), t.report_err_us()), (SyncReport::Synced, 40), "alone");
        let p = t.peer_mut(20_000_000, 2, false).unwrap();
        p.fit.push(19_000_000, 37_000);
        t.update(20_500_000);
        assert_eq!((t.report_last(), t.report_err_us()), (SyncReport::Forming, i64::from(u32::MAX)));
        t.update(24_000_000);
        assert_eq!((t.report_last(), t.report_err_us()), (SyncReport::Degraded, i64::from(u32::MAX)), "gone again");
        // Readings a quarter of a second apart agree with any time: no comparison either.
        let mut t = MeshTime::new(1);
        (t.state, t.err_us) = (SyncState::Synced, 40);
        let p = t.peer_mut(20_000_000, 2, false).unwrap();
        for (at, y) in [(17_000_000, 0), (18_000_000, 261_000), (19_000_000, -200_000), (19_500_000, 250_000)] {
            p.fit.push(at, y);
        }
        t.update(20_000_000);
        assert!(t.quality.sources == 0 || t.quality.err_us > CONFIRM_US as u32, "{:?}", t.quality);
        assert_eq!(t.report_last(), SyncReport::Forming);
        t.update(24_000_000);
        assert_eq!((t.report_last(), t.report_err_us()), (SyncReport::Degraded, i64::from(u32::MAX)), "gone");
    }

    /// Its neighbour is not heard any more but still counts as a source: what it states grows
    /// (what it reads ahead was up to 8 us further off than stated).
    #[test]
    fn the_stated_error_grows_as_soon_as_beacons_are_overdue() {
        let mut b = Bench::new(&[0, 37_000_000], &[0, 25]);
        b.run(0, 20_000_000, &|_, _, _| true);
        let fresh = b.t[0].report_err_us();
        b.run(20_000_000, 22_500_000, &|_, _, _| false);
        let t = &b.t[0];
        assert_eq!(t.quality.sources, 1, "it still counts");
        assert!(t.report_err_us() >= fresh + 100, "{fresh} us, then {} us", t.report_err_us());
    }

    /// The link's own delay is part of the stated error: its two directions may differ by it.
    #[test]
    fn the_links_delay_is_part_of_the_stated_error() {
        let mut t = MeshTime::new(1);
        (t.state, t.err_us, t.met) = (SyncState::Synced, 40, true);
        t.peer_mut(0, 2, false).unwrap().lat_us = Some(700);
        assert_eq!(t.report_err_us(), 740, "the others are gone");
        t.quality = TimeQuality { sources: 1, err_us: 90, ..Default::default() };
        assert_eq!(t.report_err_us(), 790);
        // A late packet's share of it goes with the next beacons; what was measured with it doesn't.
        t.quality_lat_us = 980;
        assert_eq!(t.report_err_us(), 1070);
        t.peer_mut(0, 2, false).unwrap().lat_us = Some(995);
        assert_eq!(t.report_err_us(), 1085);
    }

    #[test]
    fn late_packets_do_not_tilt_the_line() {
        for late in 1u32..8 {
            let mut f = Fit::default();
            for k in 0..3i64 {
                f.push(k * 500_000, 1_000_000 - if late >> k & 1 == 1 { 50_000 } else { 0 });
            }
            for ahead in [0, 1_000_000, 3_000_000] {
                let p = f.predict(1_000_000 + ahead).unwrap();
                assert!((949_000..=1_001_000).contains(&p.y), "late {late:03b}, {ahead} us ahead: {p:?}");
                assert!(p.drift_ppb.abs() <= MAX_DRIFT_PPM * 1_000, "{p:?}");
            }
        }
    }

    /// The fit as it was, with full 8-byte samples.
    struct Wide(Vec<(i64, i64)>);
    impl Wide {
        fn push(&mut self, t: i64, y: i64) {
            if self.0.last().is_some_and(|l| (y - l.1).abs() > OTHER_CLOCK_US) {
                self.0.clear();
            }
            if self.0.len() == FIT_N {
                self.0.remove(0);
            }
            self.0.push((t, y));
        }
        fn same(&self, f: &Fit) -> bool {
            let i = |k: usize| (f.head as usize + k) % FIT_N;
            self.0.len() == f.n as usize && self.0.iter().enumerate().all(|(k, s)| *s == (f.t(i(k)), f.y(i(k))))
        }
    }

    /// The samples read back are exactly those that went in, over days of uptime (the base moves
    /// on every 35 minutes), with drift, noise, gaps and restarts: every fit is what it was.
    #[test]
    fn small_samples_are_exact_for_days() {
        let mut x = 0x9e37_79b9_7f4a_7c15u64;
        let mut rnd = |n: i64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x % n as u64) as i64
        };
        for (start, ppm) in [(0i64, 80i64), (30 * 86_400_000_000, -80), (400 * 86_400_000_000, 100)] {
            let (mut f, mut w) = (Fit::default(), Wide(Vec::new()));
            let (mut t, mut off) = (start, -start / 3);
            for _ in 0..1_000_000 {
                t += match rnd(1000) {
                    0 => rnd(150_000_000), // out of reach for a while
                    _ => 400_000 + rnd(200_000),
                };
                if rnd(20_000) == 0 {
                    off = rnd(1 << 45) - (1 << 44); // it restarted
                }
                let y = off + (t - start) * ppm / 1_000_000 + rnd(40) - 20;
                f.push(t, y);
                w.push(t, y);
                assert!(w.same(&f), "at {t}");
            }
            assert!(t - start > 5 * 86_400_000_000, "days of it");
        }
    }

    /// At the 4-byte limit the samples stay, one past it the fit starts over: times and values,
    /// both directions, freshly booted and after days.
    #[test]
    fn a_sample_out_of_range_starts_the_fit_over() {
        const MAX: i64 = i32::MAX as i64;
        const MIN: i64 = i32::MIN as i64;
        for (t, y) in [(0, 0), (50 * 86_400_000_000, -(1i64 << 50)), (1i64 << 55, 1i64 << 55)] {
            for (gap, n) in [(MAX, 3), (MAX + 1, 1), (MIN, 3), (MIN - 1, 1)] {
                let mut f = Fit::default();
                f.push(t, y);
                f.push(t, y + 1);
                f.push(t + gap, y + 2);
                assert_eq!(f.len(), n, "time {gap}");
                let last = (f.head as usize + f.n as usize - 1) % FIT_N;
                assert_eq!((f.t(last), f.y(last)), (t + gap, y + 2));
                assert_eq!(f.predict(t + gap).unwrap().used, n);
            }
            // A value drifts to the limit in small steps (a bigger one is a restart, below): past
            // it the base moves on, and the samples stay what they were.
            for (dir, limit) in [(1, MAX), (-1, MIN)] {
                for (past, moved) in [(0, false), (dir, true)] {
                    let near = y + limit - dir * 5;
                    let mut f = Fit { t0: t, y0: y, n: 1, ..Default::default() };
                    f.dy[0] = (near - y) as i32;
                    f.push(t, y + limit + past);
                    assert_eq!((f.len(), f.y(0), f.y(1)), (2, near, y + limit + past));
                    assert_eq!(f.y0 != y, moved);
                }
            }
            for jump in [MAX, MAX + 1, MIN, MIN - 1, 1i64 << 40, -(1i64 << 40)] {
                let mut f = Fit::default();
                f.push(t, y);
                f.push(t + 500_000, y);
                f.push(t + 1_000_000, y + jump);
                assert_eq!((f.len(), f.predict(t + 1_000_000).unwrap().y), (1, y + jump), "value {jump}");
            }
        }
        // Whatever a neighbour sends, nothing overflows.
        let mut f = Fit::default();
        for y in [i64::MIN, i64::MAX, 0, i64::MIN + 1, -1] {
            f.push(1_000, y);
            assert_eq!((f.len(), f.y(f.head as usize)), (1, y));
        }
    }

    /// Two crystals at their worst, hot and cold and years old, stay inside the limit.
    #[test]
    fn the_worst_crystals_are_followed() {
        for ppm in [-80i64, 80] {
            let mut f = Fit::default();
            for k in 0..FIT_N as i64 {
                f.push(k * 500_000, 5_000 + k * 500_000 * ppm / 1_000_000);
            }
            let at = 8_000_000;
            let p = f.predict(at).unwrap();
            assert!((p.y - 5_000 - at * ppm / 1_000_000).abs() <= 2, "{ppm} ppm: {p:?}");
        }
    }

    /// A neighbour that restarts after one or two readings starts over: readings of its old and
    /// its new clock on one line pointed minutes away (HITL, power cuts, 2026-12-27).
    #[test]
    fn a_neighbour_that_restarts_early_starts_over() {
        for before in 1..=3i64 {
            let mut f = Fit::default();
            for k in 0..before {
                f.push(k * 500_000, 60_000_000);
            }
            for k in 0..3i64 {
                f.push(3_000_000 + k * 500_000, 2_000_000);
                let p = f.predict(3_500_000 + k * 500_000).unwrap();
                assert_eq!((p.y, f.len()), (2_000_000, k as u8 + 1), "{before} readings before");
            }
        }
    }

    /// Two nodes with clocks a second apart and 30 ppm apart, beacons crossing with a
    /// constant 700 µs from "done" to the RX stamp: the two-way estimate removes it.
    #[test]
    fn two_way_removes_the_link_delay() {
        let (mut a, mut b) = (MeshTime::new(1), MeshTime::new(2));
        let lat = 700i64;
        let la = |g: i64| g;
        let lb = |g: i64| g + 1_000_000 + g * 30 / 1_000_000;
        for k in 0..40i64 {
            let g = 1_000_000 + k * 250_000;
            let (tx, rx, tx_l, rx_l): (&mut MeshTime, &mut MeshTime, &dyn Fn(i64) -> i64, &dyn Fn(i64) -> i64) =
                if k % 2 == 0 { (&mut a, &mut b, &la, &lb) } else { (&mut b, &mut a, &lb, &la) };
            let bc = tx.beacon(tx_l(g));
            tx.on_stamp(tx_l(g + 100), 5);
            let from = tx.me;
            rx.on_beacon(rx_l(g + 100 + lat), from, rx_l(g + 100 + lat), &bc);
        }
        let g = 12_000_000;
        let pa = a.peers.iter().flatten().next().unwrap();
        let (theta, _) = pa.theta(la(g)).unwrap();
        let truth = lb(g) - la(g);
        assert!((theta - truth).abs() < 20, "θ {theta} vs {truth} (lat {:?})", pa.lat_us);
        assert!((i64::from(pa.lat_us.unwrap()) - lat).abs() < 20, "{:?}", pa.lat_us);
    }

    /// Three nodes founding at once agree within a few beacons and stay in step; a node that
    /// reboots rejoins the running time instead of resetting it.
    #[test]
    fn founding_joining_and_steady_state() {
        let mut offs = [0i64, 37_000_000, -5_000_000];
        let ppm = [0i64, 25, -15];
        let mut t: Vec<MeshTime> = (0..3).map(|i| MeshTime::new(10 + i as u16)).collect();
        let step = 100_000i64;
        let mut next = [0i64, 170_000, 330_000];
        let mut worst_late = 0i64;
        for k in 0..900i64 {
            let g = k * step;
            if k == 600 {
                t[2] = MeshTime::new(12); // reboot: RAM lost, and its clock starts again
                next[2] = g + 50_000;
                offs[2] = -g;
            }
            let local = |i: usize, g: i64| g + offs[i] + g * ppm[i] / 1_000_000;
            for i in 0..3 {
                if g >= next[i] {
                    next[i] = g + BEACON_US - ((k * 7 + i as i64 * 13) % 5) * 20_000;
                    let b = t[i].beacon(local(i, g));
                    t[i].on_stamp(local(i, g + 300), 8);
                    for j in 0..3 {
                        if j != i {
                            let r = local(j, g + 300 + 650);
                            let from = t[i].me;
                            t[j].on_beacon(r, from, r, &b);
                        }
                    }
                }
            }
            if g > 15_000_000 && (k < 600 || k > 680) {
                let m: Vec<i64> = (0..3).map(|i| t[i].mesh_us(local(i, g))).collect();
                let spread = m.iter().max().unwrap() - m.iter().min().unwrap();
                worst_late = worst_late.max(spread);
            }
        }
        assert!(worst_late < 150, "mesh time spread {worst_late} µs");
        assert!(t.iter().all(|x| x.state == SyncState::Synced));
        assert!(t[2].stats.joined >= 1 && t[2].stats.founded == 0, "{:?}", t[2].stats);
        // The founders took the latest clock (node 1's): nobody's time stepped back.
        let g = 89_000_000;
        let local = |i: usize, g: i64| g + offs[i] + g * ppm[i] / 1_000_000;
        assert!((t[0].mesh_us(local(0, g)) - local(1, g)).abs() < 2_000_000);
    }

    /// `n` nodes on clocks `offs` apart (and `ppm` apart in rate), beacons every ~0.5 s,
    /// run from global time `from` to `to` (µs). `hear(k, i, j)`: whether node j hears node
    /// i's beacon at step k. Returns the next beacon times.
    struct Bench {
        t: Vec<MeshTime>,
        offs: Vec<i64>,
        ppm: Vec<i64>,
        next: Vec<i64>,
    }

    impl Bench {
        fn new(offs: &[i64], ppm: &[i64]) -> Bench {
            let n = offs.len();
            Bench {
                t: (0..n).map(|i| MeshTime::new(10 + i as u16)).collect(),
                offs: offs.to_vec(),
                ppm: ppm.to_vec(),
                next: (0..n as i64).map(|i| i * 160_000).collect(),
            }
        }
        fn local(&self, i: usize, g: i64) -> i64 {
            g + self.offs[i] + g * self.ppm[i] / 1_000_000
        }
        fn run(&mut self, from: i64, to: i64, hear: &dyn Fn(i64, usize, usize) -> bool) {
            let n = self.t.len();
            let mut g = from;
            while g < to {
                for i in 0..n {
                    if g >= self.next[i] {
                        self.next[i] = g + BEACON_US - ((g / 100_000 * 7 + i as i64 * 13) % 5) * 20_000;
                        let (lt, ls) = (self.local(i, g), self.local(i, g + 300));
                        let b = self.t[i].beacon(lt);
                        self.t[i].on_stamp(ls, 8);
                        for j in 0..n {
                            if j != i && hear(g, i, j) {
                                let r = self.local(j, g + 300 + 650);
                                let from = self.t[i].me;
                                self.t[j].on_beacon(r, from, r, &b);
                            }
                        }
                    }
                }
                g += 100_000;
            }
        }
        /// Node i restarts at global time g: its memory and its clock both start again.
        fn restart(&mut self, i: usize, g: i64) {
            self.t[i] = MeshTime::new(10 + i as u16);
            self.offs[i] = 300_000 - g - g * self.ppm[i] / 1_000_000;
            self.next[i] = g + 100_000;
        }
        /// Node i's mesh time minus node j's at global time g.
        fn skew(&self, i: usize, j: usize, g: i64) -> i64 {
            self.t[i].mesh_us(self.local(i, g)) - self.t[j].mesh_us(self.local(j, g))
        }
    }

    /// #2337: a restarted lamp's clock starts again at zero, so its offset is another at once. Put
    /// on the fit of its old clock, that was a time nobody has, and a lamp alone with it stepped
    /// there (251 s on boards). The lamps that keep running keep their time, whichever restarts
    /// (the one the time came from too), also two shortly after one another, and the restarted
    /// ones take it over. With beacons lost at random: with none lost the fault never showed.
    #[test]
    fn a_neighbours_restart_never_moves_a_running_lamp() {
        for (n, lost, runs) in [(2, 0, 4), (2, 10, 60), (2, 30, 60), (3, 30, 60), (4, 30, 60)] {
            for run in 0..runs {
                let mut x = 0x9E37_79B9_7F4A_7C15u64 ^ ((run as u64 + 1) << 20 | (n as u64) << 8 | lost);
                for _ in 0..8 {
                    x ^= x << 13;
                    x ^= x >> 7;
                    x ^= x << 17;
                }
                let hears = |g: i64, i: usize, j: usize| {
                    let h = (x ^ (g as u64) << 6 ^ (i as u64) << 3 ^ j as u64).wrapping_mul(0xFF51_AFD7_ED55_8CCD);
                    (h ^ h >> 33).wrapping_mul(0xC4CE_B9FE_1A85_EC53) >> 40 > (lost << 24) / 100 || lost == 0
                };
                let mut b = Bench::new(&[0, 37_000_000, -5_000_000, 11_000_000][..n], &[0, 25, -15, 10][..n]);
                // (Every third run early: its beacons number from 1 again, so just below its last
                // ones they look late at first.)
                let (first, g0) = (run % n, if run % 3 == 2 { 14_000_000 } else { 40_000_000 });
                let second = (n > 2 && run % 2 == 1).then_some((first + 1) % n);
                b.run(0, g0, &hears);
                let stays: Vec<usize> = (0..n).filter(|&i| i != first && Some(i) != second).collect();
                let at = |b: &Bench, i: usize, g: i64| b.t[i].mesh_us(b.local(i, g)) - g;
                let was = at(&b, stays[0], g0);
                let back = g0 + 1_000_000 + (x % 40) as i64 * 100_000; // off for 1 to 5 s
                b.next[first] = i64::MAX;
                b.run(g0, back, &hears);
                b.restart(first, back);
                let mut g = back;
                while g < back + 40_000_000 {
                    if let Some(s) = second.filter(|_| g == back + 1_500_000) {
                        b.restart(s, g);
                    }
                    b.run(g, g + 100_000, &hears);
                    g += 100_000;
                    for &i in &stays {
                        let moved = at(&b, i, g) - was;
                        assert!(moved.abs() < 4_200, "{n} lamps, {lost} % lost, run {run}: lamp {i} moved {moved} us, {} ms after the restart of {first}", (g - back) / 1000);
                    }
                }
                for i in 0..n {
                    let off = at(&b, i, g) - was;
                    assert!(off.abs() < 4_200, "{n} lamps, {lost} % lost, run {run}: lamp {i} is {off} us off in the end");
                }
            }
        }
    }

    /// How long until lamps that hear up to `n` others share one time (µs), by the rules above, one
    /// after the other: 1. the lamp between two rooms gets the last slot, which goes round among
    /// the `n - (PEERS - 1)` without a slot of their own, [`VISIT_US`] each; 2. a first fit, and the
    /// hold before a group yields; 3. a gap up to [`STEP_US`] is not stepped but slewed, at
    /// [`MAX_SLEW_PPM`] less what two clocks at the ends of this test's +-20 ppm drift apart. For
    /// 10 lamps a room: 48 s + 9.5 s + 109 s. (A larger gap is stepped: no third part.)
    fn settle_us(n: usize, two_rooms: bool) -> i64 {
        let slot = if two_rooms { n.saturating_sub(PEERS - 1) as i64 * VISIT_US } else { 0 };
        slot + FIT_MIN as i64 * BEACON_US + YIELD_GROUP_US + STEP_US * 1_000_000 / (crate::timesync::MAX_SLEW_PPM - 40)
    }

    /// #2383: with more neighbours than [`PEERS`] each beacon threw another one out, so none got a
    /// fit and every lamp ran on its own clock, "synced". One room of up to 16 lamps (meshsim: 33), and two rooms
    /// that only one or two lamps join, a minute later: one time, no steps after it, and the show
    /// epoch reaches everyone. (Few runs per case: this also runs unoptimised, in a 60 s test.)
    #[test]
    fn more_neighbours_than_slots_still_share_one_time() {
        for (a, z, between, lost, runs) in [(9, 0, 0, 10, 2), (12, 0, 0, 0, 2), (16, 0, 0, 30, 1), (4, 4, 1, 10, 2), (10, 10, 1, 0, 1), (10, 10, 1, 10, 2), (10, 10, 2, 30, 1)] {
            for run in 0..runs {
                let n = a + z + between;
                let what = format!("{a}+{between}+{z} lamps, {lost} % lost, run {run}");
                let mix = |k: u64| {
                    let h = (k ^ (run + 1) << 40).wrapping_mul(0xFF51_AFD7_ED55_8CCD);
                    (h ^ h >> 33).wrapping_mul(0xC4CE_B9FE_1A85_EC53) >> 33
                };
                let offs: Vec<i64> = (0..n as u64).map(|i| (mix(i) % 5_000_000) as i64).collect();
                let ppm: Vec<i64> = (0..n as u64).map(|i| (mix(100 + i) % 41) as i64 - 20).collect();
                let mut b = Bench::new(&offs, &ppm);
                // The ids decide who has a slot: any order of them, in both rooms.
                let mut ids: Vec<u16> = (0..n as u16).map(|i| 10 + i).collect();
                ids.sort_by_key(|&i| mix(200 + u64::from(i)));
                b.t = ids.iter().map(|&i| MeshTime::new(i)).collect();
                let on = |i: usize| if i >= a + z { 60_000_000 } else { i as i64 * 20_000 };
                b.next = (0..n).map(on).collect();
                let room = |i: usize| if i < a { 1 } else if i < a + z { 2 } else { 3 };
                let hears = |g: i64, i: usize, j: usize| g >= on(j) && room(i) & room(j) != 0 && mix(g as u64 * 64 * 64 + (i * 64 + j) as u64) % 100 >= lost;
                // (In a room each lamp hears the others of it, and those between.)
                let t0 = on(n - 1) + settle_us(a - 1 + between, between > 0);
                let (t0, end) = ((t0 / 1_000_000 + 1) * 1_000_000, t0 + 20_000_000);
                b.run(0, 61_000_000, &hears);
                let e = b.t[a - 1].originate(Some(5));
                b.run(61_000_000, t0, &hears);
                let steps: Vec<u32> = b.t.iter().map(|t| t.stats.steps).collect();
                for g in (t0..end).step_by(1_000_000) {
                    b.run(g, g + 1_000_000, &hears);
                    let off = (1..n).map(|i| b.skew(i, 0, g + 1_000_000));
                    let apart = off.clone().max().unwrap().max(0) - off.min().unwrap().min(0);
                    assert!(apart < 5_000, "{what}: {apart} us apart at {} s", g / 1_000_000 + 1);
                }
                assert_eq!(steps, b.t.iter().map(|t| t.stats.steps).collect::<Vec<_>>(), "{what}: stepped");
                assert!(b.t.iter().all(|t| t.epoch == Some(e)), "{what}: the show epoch");
            }
        }
    }

    /// Only a stamp that fits, or [`RESET_AFTER`] beacons without one, replaces a neighbour's
    /// offset by one far away; a beacon that comes late, or twice, changes nothing.
    #[test]
    fn a_late_beacon_is_not_a_restart() {
        let mut b = Bench::new(&[0, 37_000_000], &[0, 25]);
        b.run(0, 30_000_000, &|_, _, _| true);
        let (now, done) = (b.local(1, 30_000_000), b.local(1, 30_000_300));
        let old = b.t[1].beacon(now);
        b.t[1].on_stamp(done, 8);
        b.run(30_000_000, 33_000_000, &|_, _, _| true);
        let of = |b: &Bench| {
            let p = b.t[0].peers.iter().flatten().next().unwrap();
            (p.off_us, p.fit.len(), p.resets)
        };
        let was = of(&b);
        let r = b.local(0, 33_000_000);
        for _ in 0..5 {
            b.t[0].on_beacon(r, 11, r, &old);
            // (An offset from before a step, with a stamp whose beacon was never heard.)
            b.t[0].on_beacon(r, 11, r, &TimeBeacon { offset_us: old.offset_us - 250_000_000, prev: None, ..old });
        }
        assert_eq!(of(&b), was);
        b.run(33_000_000, 40_000_000, &|_, _, _| true);
        assert!(b.skew(0, 1, 40_000_000).abs() < 150);
        assert_eq!(of(&b).2, was.2, "no reset");
    }

    /// Beacons with another offset and no stamp: after [`RESET_AFTER`] the fit is empty, and the
    /// neighbour gives no time at all until a stamp makes a new pair.
    #[test]
    fn a_neighbour_without_a_fit_gives_no_time() {
        let mut b = Bench::new(&[0, 37_000_000], &[0, 25]);
        b.run(0, 30_000_000, &|_, _, _| true);
        let r = b.local(0, 30_100_000);
        let was = b.t[0].mesh_us(r);
        let now = b.local(1, 30_100_000);
        let last = b.t[1].beacon(now);
        for k in 1..=RESET_AFTER as u16 {
            let theta = |b: &Bench| b.t[0].peers.iter().flatten().next().unwrap().theta_min(r, 1);
            assert!(theta(&b).is_some(), "the old pair stands, beacon {k}");
            b.t[0].on_beacon(r, 11, r, &TimeBeacon { seq: last.seq.wrapping_add(500 + k), offset_us: last.offset_us - 250_000_000, prev: None, ..last });
            assert!((b.t[0].mesh_us(r) - was).abs() < 4_200, "beacon {k}");
            assert_eq!(theta(&b).is_none(), k == RESET_AFTER as u16, "beacon {k}");
        }
    }

    /// Lamps that take the time on air out of their stamps and lamps that don't (up to 1.19.5)
    /// share one time: what goes over the air is the same, and so is what comes out.
    #[test]
    fn lamps_that_do_not_know_the_time_on_air_fit() {
        for old in [&[][..], &[0], &[0, 1], &[0, 1, 2]] {
            let (offs, ppm) = ([0i64, 37_000_000, -5_000_000], [0i64, 25, -15]);
            let local = |i: usize, g: i64| g + offs[i] + g * ppm[i] / 1_000_000;
            let mut t: Vec<MeshTime> = (0..3).map(|i| MeshTime::new(10 + i as u16)).collect();
            let mut next = [0i64, 160_000, 320_000];
            for g in (0..60_000_000i64).step_by(100_000) {
                for i in 0..3 {
                    if g < next[i] {
                        continue;
                    }
                    next[i] = g + BEACON_US - ((g / 100_000 * 7 + i as i64 * 13) % 5) * 20_000;
                    let b = t[i].beacon(local(i, g));
                    let air = 700 + 80 * i64::from(b.n_rev);
                    t[i].on_stamp(local(i, g + 300 + air), 8);
                    t[i].air_us = if old.contains(&i) { 0 } else { air as u16 };
                    for j in (0..3).filter(|&j| j != i) {
                        let (now, rx, from) = (local(j, g + 300 + air), local(j, g + 300), t[i].me);
                        t[j].on_beacon_air(now, from, rx, if old.contains(&j) { 0 } else { air as u16 }, &b);
                    }
                }
                if g > 20_000_000 {
                    let m: Vec<i64> = (0..3).map(|i| t[i].mesh_us(local(i, g))).collect();
                    let spread = m.iter().max().unwrap() - m.iter().min().unwrap();
                    assert!(spread < 150, "old {old:?}: {spread} µs apart at {g}");
                }
            }
            for (i, x) in t.iter().enumerate().filter(|(i, _)| !old.contains(i)) {
                for p in x.peers.iter().flatten() {
                    assert!(p.lat_us.unwrap().abs() < 60, "old {old:?}, lamp {i}: L of {} is {:?}", p.id, p.lat_us);
                }
            }
        }
    }

    /// Three lamps through a night (boards, 2026-12-29): the delay to both neighbours, with the
    /// time on air in it, was 0.95 ms and now and then just over 1 ms. Each time the lamp trusted
    /// nobody for a moment (#2221). Without the time on air in it, it never does.
    #[test]
    fn delays_just_over_a_millisecond_with_the_time_on_air_are_none() {
        const AIR_US: i64 = 1_122; // a beacon with two neighbours in it, at 1 Mb/s
        let pairs = [(950, 950), (1_012, 1_030), (1_013, 888), (1_004, 1_069), (1_021, 1_022), (1_030, 1_009), (1_081, 1_025), (1_073, 1_001)];
        for (d1, d2) in pairs {
            for known in [false, true] {
                let mut b = Bench::new(&[0, 37_000_000, -5_000_000], &[0, 4, -4]);
                let mut worst = 0;
                for g in (0..40_000_000i64).step_by(100_000) {
                    for i in 0..3 {
                        if g < b.next[i] {
                            continue;
                        }
                        b.next[i] = g + BEACON_US - ((g / 100_000 * 7 + i as i64 * 13) % 5) * 20_000;
                        let built = b.local(i, g);
                        let beacon = b.t[i].beacon(built);
                        let end = g + 300 + AIR_US;
                        let (sent, air, from) = (b.local(i, end), if known { AIR_US as u16 } else { 0 }, b.t[i].me);
                        b.t[i].on_stamp(sent, 8);
                        b.t[i].air_us = air;
                        for j in (0..3).filter(|&j| j != i) {
                            let d = match i + j {
                                1 => d1,
                                2 => d2,
                                _ => 950,
                            };
                            let (now, rx) = (b.local(j, end), b.local(j, end - d));
                            b.t[j].on_beacon_air(now, from, rx, air, &beacon);
                        }
                    }
                    if g > 20_000_000 {
                        worst = worst.max(b.t[0].quality.err_us);
                    }
                }
                let distrusts = !known && d1 > LAT_CLEAN_US && d2 > LAT_CLEAN_US;
                assert_eq!(worst > 1_000, distrusts, "{d1}, {d2} us, time on air known: {known}: {worst} us");
                assert!(distrusts || worst < 200, "{d1}, {d2} us, time on air known: {known}: {worst} us");
            }
        }
    }

    /// #1424 M1: the reported error is not floored at 40 µs. A node pushed 300 µs off its
    /// peer reports an offset of about -300 µs and an error of at least 150 µs at its next
    /// update (the algorithm's own err_us still says 40), then both fall back as it slews in.
    #[test]
    fn reported_error_tracks_an_injected_offset() {
        let mut b = Bench::new(&[0, 37_000_000], &[0, 25]);
        b.run(0, 20_000_000, &|_, _, _| true);
        assert_eq!(b.t[0].report(b.local(0, 20_000_000)), SyncReport::Synced);
        let steady = b.t[0].quality;
        assert!(steady.sources == 1 && steady.err_us < 150, "{steady:?}");
        assert!(b.skew(0, 1, 20_000_000).abs() < 100);
        // Push node 0 300 µs ahead (a missed slew, a bad sample: what the app must see).
        b.t[0].clock.offset_us += 300;
        let floor_err = b.t[0].err_us;
        let now = b.local(0, 20_000_000);
        b.t[0].update(now);
        let q = b.t[0].quality;
        assert!(q.offset_us <= -250 && q.offset_us >= -350, "{q:?}");
        assert!(q.err_us >= 150, "err {} must cover the 300 µs offset ({q:?})", q.err_us);
        assert!(b.t[0].report_err_us() >= 150);
        assert!(floor_err <= MIN_ERR_US + 20, "the algorithm's own interval stayed near the floor: {floor_err}");
        // A few seconds later it has slewed back, and the report says so.
        b.run(20_000_000, 26_000_000, &|_, _, _| true);
        let q = b.t[0].quality;
        assert!(q.offset_us.abs() < 100 && q.err_us < 150, "{q:?}");
    }

    /// The reported error follows the skew over time (not a constant): sampled while a node
    /// is held off by a growing offset, err >= |true skew| at every update.
    #[test]
    fn reported_error_never_hides_the_true_skew() {
        let mut b = Bench::new(&[0, 5_000_000, -3_000_000], &[0, 25, -15]);
        b.run(0, 20_000_000, &|_, _, _| true);
        for k in 0..20i64 {
            let g = 20_000_000 + k * 500_000;
            b.t[2].clock.offset_us += 400; // drags ahead faster than 500 ppm slews it back
            b.run(g, g + 500_000, &|_, _, _| true);
            let truth = (b.skew(2, 0, g + 500_000).abs() + b.skew(2, 1, g + 500_000).abs()) / 2;
            let q = b.t[2].quality;
            assert!(i64::from(q.err_us) + 60 >= truth, "k {k}: err {} vs true skew {truth} ({q:?})", q.err_us);
        }
        assert!(b.t[2].quality.err_us > 500, "{:?}", b.t[2].quality);
    }

    /// A restarted lamp joins two others that do not hear it yet, so it takes their time without
    /// the way there; then they do, and it slews the rest. Its beacons never state less than it
    /// is off meanwhile (boards, 2026-12-28: 0.67 ms off, 85 us stated).
    #[test]
    fn a_beacon_states_what_is_still_to_be_slewed() {
        let mut b = Bench::new(&[0, 37_000_000, -5_000_000], &[0, 25, -15]);
        b.next[2] = 20_000_000;
        b.run(0, 20_000_000, &|_, i, j| i != 2 && j != 2);
        let mut worst = 0;
        for k in 0..200i64 {
            let g = 20_000_000 + k * 100_000;
            b.run(g, g + 100_000, &|_, i, _| i != 2 || k >= 40);
            if b.t[2].state == SyncState::Unsynced {
                continue;
            }
            let (off, says) = (b.skew(2, 0, g + 100_000).abs(), b.t[2].stated_err_us());
            assert!(off <= says, "{} ms on: {off} us off, states {says} us", k * 100);
            worst = worst.max(off);
        }
        assert!(worst > 400, "it was off to begin with: {worst} us");
        assert!(b.t[2].stated_err_us() < 150, "and is not in the end: {} us", b.t[2].stated_err_us());
    }

    /// #1424 M1: `Synced` is no longer a latch in the report. A node that stops hearing its
    /// peers goes Degraded DEGRADE_US after their fits go stale, and back to Synced once it hears them again. A
    /// node that never had a peer is not degraded (alone, its own time is the mesh's).
    #[test]
    fn a_lost_quorum_demotes_the_report() {
        let mut b = Bench::new(&[0, 37_000_000, -5_000_000], &[0, 25, -15]);
        b.run(0, 20_000_000, &|_, _, _| true);
        assert!((0..3).all(|i| b.t[i].report(b.local(i, 20_000_000)) == SyncReport::Synced));
        // Node 0 goes deaf (its radio wedged, it walked out of range).
        b.run(20_000_000, 20_000_000 + DEGRADE_US - 1_000_000, &|_, _, j| j != 0);
        let g = 20_000_000 + DEGRADE_US - 1_000_000;
        assert_eq!(b.t[0].report(b.local(0, g)), SyncReport::Synced, "not yet");
        // Its peers' fits stay usable until PEER_STALE_US, then DEGRADE_US without a quorum.
        b.run(g, g + PEER_STALE_US + 2_000_000, &|_, _, j| j != 0);
        let g = g + PEER_STALE_US + 2_000_000;
        assert_eq!(b.t[0].report(b.local(0, g)), SyncReport::Degraded);
        assert_eq!(b.t[0].state, SyncState::Synced, "the beacon state is unchanged");
        assert_eq!(b.t[0].quality.sources, 0);
        assert_eq!(b.t[1].report(b.local(1, g)), SyncReport::Synced, "the others still have a quorum");
        // It hears them again.
        b.run(g, g + 3_000_000, &|_, _, _| true);
        assert_eq!(b.t[0].report(b.local(0, g + 3_000_000)), SyncReport::Synced);
        // A lone node: synced on its own time, never degraded.
        let mut lone = MeshTime::new(1);
        for k in 0..60i64 {
            lone.beacon(k * 500_000);
        }
        assert_eq!((lone.state, lone.report(30_000_000)), (SyncState::Synced, SyncReport::Synced));
    }

    /// A lamp on the router (or any leaf) that loses its peers right after its first estimate
    /// does not call that estimate synced, says so to its neighbours, and steps to a better one
    /// when they are back; the founders themselves are not held up.
    #[test]
    fn a_first_estimate_is_not_synced_until_confirmed() {
        let mut b = Bench::new(&[0, 37_000_000, -5_000_000], &[0, 25, -15]);
        b.next[2] = 20_000_000; // c starts late
        b.run(0, 20_000_000, &|_, i, j| i != 2 && j != 2);
        assert!((0..2).all(|i| b.t[i].state == SyncState::Synced && !b.t[i].unconfirmed()));
        // It hears a few beacons, joins, and loses them.
        let mut g = 20_000_000;
        while b.t[2].state == SyncState::Unsynced {
            b.run(g, g + 100_000, &|_, _, _| true);
            g += 100_000;
        }
        b.t[2].clock.offset_us += 32_000; // what late stamps on a BLE link do
        b.run(g, g + 45_000_000, &|_, _, j| j != 2);
        g += 45_000_000;
        assert_eq!((b.t[2].state, b.t[2].report(b.local(2, g))), (SyncState::Forming, SyncReport::Forming));
        assert!(b.t[2].report_err_us() >= UNCONFIRMED_ERR_US, "{}", b.t[2].report_err_us());
        let now = b.local(2, g);
        let bc = b.t[2].beacon(now);
        assert!(bc.state == SyncState::Forming && bc.err_us >= UNCONFIRMED_ERR_US as u32, "{bc:?}");
        b.run(g, g + 4_000_000, &|_, _, _| true);
        g += 4_000_000;
        assert!(b.skew(2, 0, g).abs() < 200, "stepped to its peers: {} us", b.skew(2, 0, g));
        b.run(g, g + 3_000_000, &|_, _, _| true);
        g += 3_000_000;
        assert_eq!((b.t[2].state, b.t[2].unconfirmed()), (SyncState::Synced, false));
        assert!(b.t[2].report_err_us() < 1_000);
        // Confirmed: from now on 32 ms are slewed, not stepped.
        let steps = b.t[2].stats.steps;
        b.t[2].clock.offset_us += 32_000;
        b.run(g, g + 5_000_000, &|_, _, _| true);
        assert_eq!(b.t[2].stats.steps, steps, "no jump in a running effect");
        assert!(b.skew(2, 0, g + 5_000_000) > 28_000);
        // Alone again while it is still off, it goes on saying how far.
        let mut g = g + 5_000_000;
        b.run(g, g + 10_000_000, &|_, _, j| j != 2);
        g += 10_000_000;
        let (off, says) = (b.skew(2, 0, g).abs(), b.t[2].report_err_us());
        assert!(off > 25_000 && (off..40_000).contains(&says), "{off} us off, says {says} us");
        // Slewed back to the others and alone, its error grows at the crystals' worst rate.
        b.run(g, g + 90_000_000, &|_, _, _| true);
        g += 90_000_000;
        assert!(b.skew(2, 0, g).abs() < 200 && b.t[2].report_err_us() < 1_000);
        b.run(g, g + 60_000_000, &|_, _, j| j != 2);
        assert!((5_000..9_000).contains(&b.t[2].report_err_us()), "{}", b.t[2].report_err_us());
        assert_eq!(b.t[2].state, SyncState::Synced);
    }

    /// Two lamps that each ran alone meet: the one behind steps, once; the one that has run for
    /// longer keeps its time. After a long absence, a lamp that knew the mesh slews back.
    #[test]
    fn of_two_lone_lamps_one_yields() {
        for (offs, moves) in [([0i64, 9_000_000], 0usize), ([9_000_000, 0], 1)] {
            let mut b = Bench::new(&offs, &[0, 25]);
            b.run(0, 30_000_000, &|_, _, _| false);
            assert!((0..2).all(|i| b.t[i].state == SyncState::Synced));
            let steps = [b.t[0].stats.steps, b.t[1].stats.steps];
            b.run(30_000_000, 50_000_000, &|_, _, _| true);
            assert!(b.skew(0, 1, 50_000_000).abs() < 200, "{} us", b.skew(0, 1, 50_000_000));
            assert_eq!(b.t[1 - moves].stats.steps, steps[1 - moves], "{offs:?}: the longer-running lamp stays");
            assert_eq!(b.t[moves].stats.steps, steps[moves] + 1, "{offs:?}: one step");
            // Apart for long enough to drift 20 ms (25 ppm).
            b.run(50_000_000, 850_000_000, &|_, _, _| false);
            assert!(b.skew(0, 1, 850_000_000).abs() > 15_000);
            let steps = b.t[0].stats.steps + b.t[1].stats.steps;
            b.run(850_000_000, 920_000_000, &|_, _, _| true);
            assert!(b.skew(0, 1, 920_000_000).abs() < 1_000, "{} us", b.skew(0, 1, 920_000_000));
            assert_eq!(b.t[0].stats.steps + b.t[1].stats.steps, steps, "slewed, no jump in a running effect");
        }
    }

    /// Total steps of all nodes.
    fn steps(b: &Bench) -> Vec<u32> {
        b.t.iter().map(|t| t.stats.steps).collect()
    }

    /// Two pairs that ran apart meet, all in earshot or only one of each: everybody ends up on
    /// the pair's time that is ahead; its lamps never step, the others once each.
    #[test]
    fn two_pairs_that_ran_apart_become_one() {
        type Hears = fn(usize, usize) -> bool;
        let shapes: [(&str, Hears); 2] = [("all in earshot", |_, _| true), ("a chain", |i, j| i.abs_diff(j) == 1)];
        for (what, hears) in shapes {
            for (off, ahead) in [(9_000_000i64, [2usize, 3]), (-9_000_000, [0, 1]), (200_000, [2, 3])] {
                let mut b = Bench::new(&[0, 0, off, off], &[0, 25, -15, 10]);
                b.run(0, 40_000_000, &|_, i, j| i / 2 == j / 2);
                let before = steps(&b);
                b.run(40_000_000, 90_000_000, &|_, i, j| hears(i, j));
                for i in 1..4 {
                    assert!(b.skew(i, 0, 90_000_000).abs() < 500, "{what}, {off}: node {i} {} us off", b.skew(i, 0, 90_000_000));
                }
                let d: Vec<u32> = steps(&b).iter().zip(&before).map(|(a, b)| a - b).collect();
                for i in 0..4 {
                    assert_eq!(d[i], !ahead.contains(&i) as u32, "{what}, {off}: steps {d:?}");
                }
            }
        }
    }

    /// Lamps on one switch that hear each other only later: whatever the last few ms between
    /// their starts, they end up together, at most one of a pair steps, once.
    #[test]
    fn lamps_that_started_together_never_both_yield() {
        for off in [0i64, 20, 100, 300, 1_000, 3_000, 9_000, 11_000, 40_000, 60_000] {
            for sign in [1, -1] {
                let mut b = Bench::new(&[0, off * sign], &[0, 0]);
                b.run(0, 30_000_000, &|_, _, _| false);
                let before = steps(&b);
                b.run(30_000_000, 60_000_000, &|_, _, _| true);
                assert!(b.skew(0, 1, 60_000_000).abs() < 200, "{off}: {} us", b.skew(0, 1, 60_000_000));
                let d: u32 = steps(&b).iter().zip(&before).map(|(a, b)| a - b).sum();
                assert!(d <= 1, "{off}: {d} steps");
                assert!(b.t.iter().all(|t| t.state == SyncState::Synced));
            }
        }
    }

    /// A lamp on 1.19 does not know the rule and keeps its time. If it is the one that should
    /// yield, this firmware does, once, after a while; a third lamp comes along.
    #[test]
    fn a_1_19_lamp_that_never_yields_is_joined() {
        for new in [1usize, 2] {
            for off in [-20_000_000i64, 20_000_000] {
                let mut offs = vec![0; new];
                offs.push(off);
                let mut b = Bench::new(&offs, &vec![0; new + 1]);
                b.t[new].old = true;
                b.run(0, 40_000_000, &|_, i, j| i != new && j != new);
                let before = steps(&b);
                b.run(40_000_000, 130_000_000, &|_, _, _| true);
                for i in 0..new {
                    assert!(b.skew(i, new, 130_000_000).abs() < 500, "{new} new, {off}: {} us", b.skew(i, new, 130_000_000));
                    assert!(b.t[i].stats.steps - before[i] <= 1, "{new} new, {off}: {:?} -> {:?}", before, steps(&b));
                }
            }
        }
    }

    /// A step is kept for the report: when (mesh time) and how big.
    #[test]
    fn the_last_step_is_kept() {
        let mut b = Bench::new(&[0, 37_000_000], &[0, 0]);
        b.run(0, 3_000_000, &|_, _, _| true);
        let (at, d) = b.t[0].last_step.expect("forming steps to the latest clock");
        assert!(d > 36_000_000, "{d}");
        assert!(at > 37_000_000);
    }

    #[test]
    fn an_injected_step_is_reported_and_pulled_back() {
        let mut b = Bench::new(&[0, 0, 0], &[0, 0, 0]);
        b.run(0, 20_000_000, &|_, _, _| true);
        let steps = b.t[1].stats.steps;
        let now = b.local(1, 20_000_000);
        assert!(b.t[1].inject_step(now, 2_000));
        assert_eq!(b.t[1].stats.steps, steps + 1);
        assert_eq!(b.t[1].last_step.map(|s| s.1), Some(2_000));
        b.run(20_000_000, 40_000_000, &|_, _, _| true);
        let q = b.t[1].quality;
        assert!(q.offset_us.abs() < 300, "pulled back to its peers: {q:?}");
        assert!(!MeshTime::new(9).inject_step(0, 1_000), "never while unsynced");
    }

    #[test]
    fn epochs_gossip_newest_wins() {
        let mut a = MeshTime::new(1);
        let mut b = MeshTime::new(2);
        let e1 = a.originate(Some(5_000_000));
        assert_eq!(e1.gen, 1);
        let bc = a.beacon(1_000);
        assert_eq!(b.on_beacon(2_000, 1, 2_000, &bc), Some(e1));
        assert_eq!(b.on_beacon(2_500, 1, 2_500, &bc), None, "same generation: no change");
        let e2 = b.originate(None);
        assert_eq!((e2.gen, e2.origin, e2.epoch_mesh_us), (2, 2, None));
        let bc = b.beacon(3_000);
        assert_eq!(a.on_beacon(3_000, 2, 3_000, &bc), Some(e2));
        // An older generation never wins.
        let stale = TimeBeacon { epoch: Some(e1), ..bc };
        assert_eq!(a.on_beacon(3_500, 2, 3_500, &stale), None);
    }

    /// Mesh M7 (desk #79): on a mesh with an admin key a member takes only the epoch the
    /// admin session signed; an insider's beacon epoch is ignored, whatever its generation.
    #[test]
    fn signed_epochs_ignore_what_the_session_did_not_authorise() {
        let mut gw = MeshTime::new(1);
        let mut insider = MeshTime::new(3);
        let mut m = MeshTime::new(2);
        m.epoch_signed = true;
        let e1 = gw.originate(Some(5_000_000));
        // The beacon alone does not set it; the signed command does.
        assert_eq!(m.on_beacon(1_000, 1, 1_000, &gw.beacon(1_000)), None);
        assert_eq!((m.epoch, m.stats.unsigned), (None, 1));
        assert_eq!(m.authorise(e1), Some(e1));
        assert_eq!(m.on_beacon(2_000, 1, 2_000, &gw.beacon(2_000)), None, "already ours");
        // An insider originates a later generation: ignored.
        insider.epoch_seen_gen = 1;
        let forged = insider.originate(Some(9_000_000));
        assert_eq!(forged.gen, 2);
        assert_eq!(m.on_beacon(3_000, 3, 3_000, &insider.beacon(3_000)), None);
        assert_eq!((m.epoch, m.stats.unsigned), (Some(e1), 2));
        // A rebooted gateway originates above every generation it heard, signed.
        let mut gw = MeshTime::new(1);
        gw.on_beacon(4_000, 3, 4_000, &insider.beacon(4_000));
        let e3 = gw.originate(None);
        assert_eq!(e3.gen, 3);
        assert_eq!(m.authorise(e3), Some(e3));
        // The command's body round-trips.
        let mut b = [0u8; ShowEpoch::LEN];
        assert_eq!(e1.encode(&mut b), Some(ShowEpoch::LEN));
        assert_eq!(ShowEpoch::decode(&b), Some(e1));
        assert_eq!(e3.encode(&mut b), Some(ShowEpoch::LEN));
        assert_eq!(ShowEpoch::decode(&b), Some(e3));
        assert_eq!(ShowEpoch::decode(&b[..ShowEpoch::LEN - 1]), None);
    }

    #[test]
    fn coarse_and_unpaired_stamps_are_not_samples() {
        let mut a = MeshTime::new(1);
        let mut b = MeshTime::new(2);
        let b1 = a.beacon(0);
        a.on_stamp(100, MAX_STAMP_ERR_US + 1);
        b.on_beacon(700, 1, 700, &b1);
        let b2 = a.beacon(500_000);
        b.on_beacon(500_700, 1, 500_700, &b2);
        let p = b.peers.iter().flatten().next().unwrap();
        assert_eq!((p.coarse, p.samples), (1, 0));
        // A stamp for a beacon b never heard.
        a.on_stamp(500_100, 5);
        let mut b3 = a.beacon(1_000_000);
        b3.prev = Some(Stamp { seq: 999, done_us: 0, err_us: 1 });
        b.on_beacon(1_000_700, 1, 1_000_700, &b3);
        assert_eq!(b.peers.iter().flatten().next().unwrap().unpaired, 1);
    }
}
