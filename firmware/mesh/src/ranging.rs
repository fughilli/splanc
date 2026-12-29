//! Link ranging (docs/design/mesh-ftm.md): FTM-style two-way ranging between neighbours on
//! the 802.11 backhaul, from the MAC's fine timestamps ([`ledmapper_netstack::ftm`]).
//!
//! **Every ACKed unicast is a half-exchange.** When A's unicast to B is ACKed, A keeps
//! (seq, t1, t4) from its TX queue's stamp words; B keeps (seq, t2, t3) from the frame's RX
//! vector. B ships its records back to A in a [`RangeMsg::Report`] (a one-hop, sealed,
//! unicast link frame, itself ACKed: B's half-exchange towards A), and A joins the two by
//! sequence number:
//!
//! ```text
//! RTT = (t4 - t1) - (t3 - t2) x (1 - drift)         range = (RTT - K) x 0.234 m
//! ```
//!
//! `drift` (B's clock rate against A's) is the slope of `t2 - t1` over `t1` across the
//! records of a report: no extra traffic. `K` is the zero-range constant (hardware delays),
//! [`RangeConfig::k_raw_x16`].
//!
//! **Two-way.** One direction's RTT carries a per-device term that does not cancel: the
//! initiator's ACK-RX stamp latency plus the responder's data-RX stamp latency. When two
//! devices' (data-RX - ACK-RX) latencies differ, A->B and B->A read apart by that
//! difference, the same sign every boot (hitl-rig-1, a pair at ~4 ppm: A->B 0.47-0.88 m
//! over B->A in 6 of 6 runs, following the device when the roles were swapped; drift
//! correction moves it by 0.1 m at most). Each report therefore carries the sender's own
//! one-way estimate of the link, and [`LinkRange::range_mm`] is the mean of both
//! directions when the neighbour's is fresh: the per-device terms then add up to a
//! constant of the pair (calibration's job), and both ends agree.
//!
//! When a neighbour has seen no unicast from us lately, a burst of [`BURST`] small
//! [`RangeMsg::Probe`]s goes out (one per tick, only while the backhaul queue is empty, never
//! back to back: [`PROBE_GAP_US`]), the last asking for the report. About 1-2 ms of airtime
//! per link every [`PERIOD_US`].
//!
//! **Uncalibrated.** Each device has a per-boot phase state (39 or 41: [`Phase`]) that adds
//! 1.6-2.6 m to every RTT through a device in the high state (the FTM spike, #638). Until S2
//! calibrates it, every [`LinkRange`] carries both ends' states and `calibrated: false`, so a
//! consumer can drop the link or fit an offset per state.
//!
//! **Never stalls anything.** All of it runs in the mesh tick, which runs below the render
//! task ([`crate::MeshStack::tick`] on the netstack loop, #371). The work per frame is a few
//! integer operations; per report, a fit over at most [`REPORT_MAX`] points and a median of
//! at most [`HIST`]. Off ([`RangeConfig::enabled`] false, the default): nothing is recorded,
//! nothing is sent, and the backhaul reads no stamp registers.

use ledmapper_netstack::ftm::{self, FtmStamp, RxFtm, TxFtm};

use crate::backhaul::NodeId;

/// Neighbours ranged at once (the stalest is replaced).
pub const PEERS: usize = 6;
/// Records a responder keeps per neighbour, and the most a report carries.
pub const REPORT_MAX: usize = 10;
/// Records an initiator keeps per neighbour (its sent, ACKed unicasts).
pub const TX_RECS: usize = 12;
/// RTTs a link's estimate is the robust mean of.
pub const HIST: usize = 16;
/// Single exchanges a direction's quality value looks back on.
pub const RECENT: usize = 32;
/// A responder reports once it holds this many unreported records...
pub const REPORT_MIN: u8 = 8;
/// ...or when the oldest unreported one is this old, or the initiator asked.
pub const REPORT_STALE_US: i64 = 2_000_000;
/// Reports to one neighbour at most this often.
pub const REPORT_GAP_US: i64 = 200_000;
/// Probes per burst.
pub const BURST: u8 = 8;
/// Between two probes.
pub const PROBE_GAP_US: i64 = 3_000;
/// RX stamps (one burst) left out of this device's phase vote after a phase force. The
/// baseband reset glitches the stamps that follow it: on hitl-rig-4 (c6-70d350, 2026-12-20)
/// the first 8 stamps after the force held 5 strays (votes 0/3/5) and the next 10 none
/// (0/13/5), which the stray rule ([`PhaseVote::state`]) read as Mixed: a device that forced
/// cleanly reported state 0.
pub const FORCE_SETTLE_RECS: u8 = BURST;
/// A link is re-measured this often (a burst, unless data unicasts already did it).
pub const PERIOD_US: i64 = 10_000_000;
/// RTTs older than this leave the estimate (a fixture that moved re-converges).
pub const HIST_MAX_AGE_US: i64 = 120_000_000;
/// An initiator record older than this is not matched (12-bit sequence numbers wrap).
pub const TX_MAX_AGE_US: i64 = 5_000_000;
/// The turnaround (t3 - t2) and the sender's span (t4 - t1) are the frame's airtime plus
/// SIFS + signal extension (15.3 µs on silicon, every rate and length) plus, for the span,
/// the RTT: stamps outside this window (µs over the airtime) are not this frame's.
pub const TURN_MIN_US: i64 = 12;
pub const TURN_MAX_US: i64 = 22;
/// An RTT further than this from `K` (raw; 234 m) is an outlier (the spike's one-sided
/// ±2.6 µs stamps).
pub const RTT_WINDOW_RAW: i64 = 1_000;
/// The drift fit needs its points spread over at least this (µs).
pub const FIT_SPAN_US: i64 = 10_000;
/// How far the clock rate between two lamps may be from the last fit, ppb (temperature moves it by
/// tens a second at most).
const FIT_STEP_PPB: i64 = 3_000;
/// The zero-range RTT on the bench (hitl-rig-1, a short unmeasured distance) with both
/// devices forced into phase state 41 ([`RangeConfig::force_phase`], S2 r3: 1423.4-1424.4
/// raw): 1424.0 raw, x16. Uncalibrated until D-520 / D-521.
pub const DEFAULT_K_RAW_X16: i32 = 22_784;
/// The same with both devices left in their boot state 39 (no force): 1407.5 raw, x16.
pub const K39_RAW_X16: i32 = 22_520;
/// Message bytes: header + REPORT_MAX records + the sender's estimate.
pub const MSG_MAX: usize = 4 + REPORT_MAX * REC_LEN + EST_LEN;
const REC_LEN: usize = 12;
const EST_LEN: usize = 8;
/// The same from a sender without the quality value.
const EST_LEN_OLD: usize = 7;

/// lab/mini-field: one joined exchange, raw, for the field data log (accepted or not).
#[derive(Clone, Copy, Debug)]
pub struct LabExchange {
    pub peer: NodeId,
    pub seq: u16,
    pub t1: FtmStamp,
    /// t4 - t1 and t3 - t2, raw (640 per µs).
    pub span: i32,
    pub t2: FtmStamp,
    pub turn: i32,
    /// The peer's clock rate against ours; the drift-corrected RTT x 4, raw.
    pub ppb: i32,
    pub x4: i32,
    pub rejected: bool,
    pub phase_self: Phase,
    pub phase_peer: Phase,
    /// The channel of a walk ([`crate::hop`]) it was measured on; 0: the home channel.
    pub ch: u8,
}
/// Set once by the firmware before the mesh starts; called on the mesh tick.
pub static mut LAB_EXCHANGE: Option<fn(&LabExchange)> = None;

const VERSION: u8 = 1;
const KIND_PROBE: u8 = 1;
const KIND_REPORT: u8 = 2;
const F_WANT_REPORT: u8 = 4;

/// A device's per-boot TX/RX clock-phase state, as it reads it from the frames it ACKs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    /// No ACKed frame seen yet.
    #[default]
    Unknown,
    /// 39: the lower-offset state.
    Low,
    /// 41: adds 7-11 raw (1.6-2.6 m) to every RTT through this device.
    High,
    /// Both, or neither (a stamp map this firmware does not know): distrust.
    Mixed,
}

impl Phase {
    pub fn code(self) -> u8 {
        match self {
            Phase::Unknown => 0,
            Phase::Low => 1,
            Phase::High => 2,
            Phase::Mixed => 3,
        }
    }
    pub fn from_code(c: u8) -> Phase {
        match c & 3 {
            1 => Phase::Low,
            2 => Phase::High,
            3 => Phase::Mixed,
            _ => Phase::Unknown,
        }
    }
    /// The raw `(t3 tick - t2 tick) mod 80` value it stands for (0: none).
    pub fn ticks(self) -> u8 {
        match self {
            Phase::Low => ftm::PHASE_LOW,
            Phase::High => ftm::PHASE_HIGH,
            _ => 0,
        }
    }
}

/// Votes a device needs before it says its phase state: fewer is [`Phase::Unknown`]. A state
/// read from 3 stamps flipped to Mixed on the next stray.
pub const MIN_VOTES: u32 = 6;

/// Counts of the phase values this device's own RX stamps showed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PhaseVote {
    pub low: u16,
    pub high: u16,
    pub other: u16,
}

impl PhaseVote {
    /// One stamp's phase value: a vote for its state, or a stray. (A stray from a copy taken
    /// before the MAC wrote its ACK's t3 back no longer reaches here: the transport settles
    /// the copy first, `ftm::settle_stamps`.)
    pub fn add(&mut self, ticks: u8) {
        let c = match ticks {
            ftm::PHASE_LOW => &mut self.low,
            ftm::PHASE_HIGH => &mut self.high,
            _ => &mut self.other,
        };
        *c = c.saturating_add(1);
    }

    /// The boot's state: at least [`MIN_VOTES`] votes, the other state under a tenth of the winner, and
    /// stray stamps (a phase value that is neither state) under a quarter of it.
    ///
    /// A stray is a glitched stamp, not a vote for another state: it says nothing about
    /// which state this boot is in. Counted against the winner like the other state (a tenth),
    /// 2 strays among 14 or so stamps after a forced change flagged a cleanly forced device
    /// Mixed (mesh_range: 5 of 15 runs on rig-5, both main and #808 firmware, e.g. votes
    /// 0/18/2 and 0/17/3). Only a stamp stream that is mostly glitches is unreliable.
    pub fn state(&self) -> Phase {
        let (low, high, other) = (self.low as u32, self.high as u32, self.other as u32);
        if low + high + other < MIN_VOTES {
            return Phase::Unknown;
        }
        let (win, w, lose) = if low >= high { (Phase::Low, low, high) } else { (Phase::High, high, low) };
        if lose * 10 > w || other * 4 > w {
            Phase::Mixed
        } else {
            win
        }
    }
}

/// One link's range as this node measured it (it was the initiator).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LinkRange {
    /// Distance, mm, `(RTT - K) x 0.234 m`: negative is possible before calibration. The
    /// mean of both directions' RTTs when `two_way`, else this end's alone.
    pub range_mm: i32,
    /// The estimate's standard error (σ of one exchange / √n; of the two-way mean when
    /// `two_way`), mm.
    pub sigma_mm: u32,
    /// Quality: the smaller of both directions' scatter of single exchanges, mm (0: not known
    /// for both yet). Above ~500 the radio path is doubtful (provisional limit, #2151).
    pub quality_mm: u16,
    /// The distance can't be: under [`RangeConfig::too_short_mm`]. A steady wrong value has a
    /// good quality, so this is a check of its own.
    pub impossible: bool,
    /// Exchanges in the estimate (both directions' when `two_way`).
    pub n: u8,
    /// This end's direction alone (we initiated), mm: what `range_mm` was before two-way.
    pub oneway_mm: i32,
    /// `range_mm` includes the neighbour's direction (its estimate is fresh).
    pub two_way: bool,
    /// Since the newest exchange in it, ms.
    pub age_ms: u32,
    /// This device's phase state and the neighbour's (from its last report).
    pub phase_self: Phase,
    pub phase_peer: Phase,
    /// `K` (and per-state offsets) were set from a known distance on this pair's states:
    /// false until S2 lands. Consumers treat an uncalibrated range as relative (offset by
    /// up to ~2.6 m per device in [`Phase::High`]).
    pub calibrated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RangeConfig {
    pub enabled: bool,
    /// The zero-range RTT (raw units x 16).
    pub k_raw_x16: i32,
    /// `K` came from a ground-truth measurement (D-520 tape / D-521 coax).
    pub calibrated: bool,
    pub period_us: i64,
    pub burst: u8,
    /// On enable, force this device's tick phase into state 41 (a Wi-Fi baseband reset
    /// pulse, `ftm::force_phase`; S2): every forced device then shares one pair constant
    /// instead of a per-boot 39/41 draw. Off: the boot's state, flagged as before.
    pub force_phase: bool,
}

impl RangeConfig {
    /// Below this a distance is impossible, mm. Uncalibrated, boards 3 cm apart read down to
    /// -700, so only what is clearly past that; calibrated, the scatter of an estimate.
    pub fn too_short_mm(&self) -> i32 {
        if self.calibrated { -300 } else { -1_000 }
    }
}

impl Default for RangeConfig {
    fn default() -> Self {
        RangeConfig { enabled: false, k_raw_x16: DEFAULT_K_RAW_X16, calibrated: false, period_us: PERIOD_US, burst: BURST, force_phase: true }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RangeStats {
    /// Half-exchanges kept as responder / initiator.
    pub rx_recs: u32,
    pub tx_recs: u32,
    /// Stamps outside the airtime window (not this frame's), either side.
    pub rx_bad: u32,
    pub tx_bad: u32,
    /// Messages sent / received.
    pub probes: u32,
    pub reports: u32,
    pub reports_in: u32,
    pub bad_msgs: u32,
    /// Report records joined with ours, RTTs kept, and rejected (window or fit outliers).
    pub matched: u32,
    pub exchanges: u32,
    pub rejected: u32,
    /// Exchanges left out because one end wasn't known to be in state 41.
    pub not_41: u32,
    /// Drift fits made / skipped (span too short or too few points).
    pub fits: u32,
    pub no_fit: u32,
    /// Phase forces done.
    pub forced: u32,
}

/// A responder's record: what it sends back.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RxRec {
    pub seq: u16,
    pub t2: FtmStamp,
    /// t3 - t2, raw.
    pub turn: i32,
}

#[derive(Clone, Copy, Debug, Default)]
struct RxSlot {
    rec: RxRec,
    /// When it was recorded ([`ms`]).
    at_ms: u32,
    reported: bool,
    /// Its phase value, `(t3 tick - t2 tick) mod 80` (the console's `range stamps`).
    phase: u8,
}

#[derive(Clone, Copy, Debug, Default)]
struct TxRec {
    seq: u16,
    /// [`Ranging::ch`] when it was sent.
    ch: u8,
    t1: FtmStamp,
    /// t4 - t1, raw.
    span: i32,
    at_ms: u32,
}

/// One direction's estimate of a link, as a report carries it: mean RTT and its standard
/// error (raw x 4), and the exchanges behind it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct OneWay {
    pub x4: i32,
    pub se_x4: u16,
    pub n: u8,
    /// How far this direction's last [`RECENT`] single exchanges scatter: half the distance
    /// between their 16th and 84th percentile, cm (0: not enough exchanges yet; 255: that or more).
    pub spread_cm: u8,
}

#[derive(Clone, Copy, Debug, Default)]
struct Rtt {
    /// Drift-corrected RTT, raw x 4, over [`RTT_REF_X4`] (within [`RTT_WINDOW_RAW`] of any
    /// `K` the console takes, it fits).
    dx4: i16,
    /// When, in 128 ms steps (wraps after 2.3 h; a silent link's history is dropped long before).
    at: u16,
}
const RTT_REF_X4: i64 = DEFAULT_K_RAW_X16 as i64 / 4;

impl Rtt {
    fn new(x4: i64, now_us: i64) -> Rtt {
        Rtt { dx4: (x4 - RTT_REF_X4).clamp(i16::MIN as i64, i16::MAX as i64) as i16, at: (now_us / 128_000) as u16 }
    }
    fn x4(self) -> i32 {
        self.dx4 as i32 + RTT_REF_X4 as i32
    }
    fn age_us(self, now_us: i64) -> i64 {
        ((now_us / 128_000) as u16).wrapping_sub(self.at) as i64 * 128_000
    }
}

/// Record times are kept as wrapping ms (4 bytes, not 8: ~1.5 KB less over the table);
/// [`age_us`] compares them, valid for ages up to ~24 days.
fn ms(now_us: i64) -> u32 {
    (now_us / 1000) as u32
}

fn age_us(now_us: i64, at_ms: u32) -> i64 {
    ms(now_us).wrapping_sub(at_ms) as i32 as i64 * 1000
}

#[derive(Clone, Copy, Debug)]
pub struct Peer {
    pub id: NodeId,
    rx: [RxSlot; REPORT_MAX],
    rx_head: u8,
    rx_n: u8,
    tx: [TxRec; TX_RECS],
    tx_head: u8,
    tx_n: u8,
    /// The last [`RECENT`] single RTTs: the estimate takes the newest [`HIST`], the quality
    /// value all of them.
    hist: [Rtt; RECENT],
    hist_head: u8,
    hist_n: u8,
    /// The neighbour's clock rate against ours, ppb (from the last good fit).
    pub ppb: Option<i32>,
    /// Reports in a row whose stamps mostly disagree with it.
    fit_miss: u8,
    pub phase_peer: Phase,
    want_report: bool,
    last_report_us: i64,
    next_burst_us: i64,
    burst_left: u8,
    next_probe_us: i64,
    /// Our ACKed unicasts to it since the last burst (data counts as exchanges too).
    tx_since_burst: u8,
    /// Probes sent to it on this visit: the neighbour with the fewest is next.
    visit_tx: u8,
    pub last_us: i64,
    est: Option<LinkRange>,
    est_us: i64,
    /// Our own direction's estimate (sent in our reports to it), and the neighbour's (from
    /// its reports) with when it came.
    own: Option<OneWay>,
    theirs: Option<OneWay>,
    theirs_us: i64,
}

impl Peer {
    /// Its stamps we hold, oldest first: (seq, phase value, turnaround raw), for the console's
    /// `range stamps` line (the phase vote's evidence in a serial log).
    pub fn stamps(&self) -> impl Iterator<Item = (u16, u8, i32)> + '_ {
        let n = self.rx_n as usize;
        let start = (self.rx_head as usize + REPORT_MAX - n) % REPORT_MAX;
        (0..n).map(move |k| {
            let s = &self.rx[(start + k) % REPORT_MAX];
            (s.rec.seq, s.phase, s.rec.turn)
        })
    }

    fn new(id: NodeId, now_us: i64, first_burst_us: i64) -> Peer {
        Peer {
            id,
            rx: [RxSlot::default(); REPORT_MAX],
            rx_head: 0,
            rx_n: 0,
            tx: [TxRec::default(); TX_RECS],
            tx_head: 0,
            tx_n: 0,
            hist: [Rtt::default(); RECENT],
            hist_head: 0,
            hist_n: 0,
            ppb: None,
            fit_miss: 0,
            phase_peer: Phase::Unknown,
            want_report: false,
            last_report_us: i64::MIN / 2,
            next_burst_us: first_burst_us,
            burst_left: 0,
            next_probe_us: now_us,
            tx_since_burst: 0,
            visit_tx: 0,
            last_us: now_us,
            est: None,
            est_us: 0,
            own: None,
            theirs: None,
            theirs_us: 0,
        }
    }

    /// [`OneWay::spread_cm`] of our direction.
    fn spread_cm(&self) -> u8 {
        if (self.hist_n as usize) < RECENT {
            return 0;
        }
        let mut v = [0i16; RECENT];
        for (a, h) in v.iter_mut().zip(&self.hist) {
            *a = h.dx4;
        }
        v.sort_unstable();
        let (lo, hi) = (v[(RECENT - 1) * 16 / 100 + 1], v[(RECENT - 1) * 84 / 100]);
        // x4 units of 234.2 mm / 4; half of it, in cm.
        (((hi as i32 - lo as i32) * 234 + 40) / 80).clamp(1, 255) as u8
    }

    /// Unreported records, and the oldest one's age (µs).
    fn unreported(&self, now_us: i64) -> (u8, i64) {
        let mut n = 0u8;
        let mut oldest = 0i64;
        for s in self.rx_slots().filter(|s| !s.reported) {
            n += 1;
            oldest = oldest.max(age_us(now_us, s.at_ms));
        }
        (n, oldest)
    }

    fn rx_slots(&self) -> impl Iterator<Item = &RxSlot> {
        let (h, n) = (self.rx_head as usize, self.rx_n as usize);
        (0..n).map(move |i| &self.rx[(h + REPORT_MAX - n + i) % REPORT_MAX])
    }
}

/// A ranging message (the payload of a link `FRAME_TYPE_RANGE` frame, one hop, unicast).
///
/// ```text
/// 0  VERSION (1)
/// 1  kind: 1 probe, 2 report
/// 2  flags: bits 0-1 the sender's own phase state (Phase::code), bit 2 want a report
/// 3  n records (report; 0 for a probe)
/// n x 12: seq u16, t2 µs u32, t2 sub-µs i16 (raw), t3 - t2 i32 (raw)    (big-endian)
/// report, optional: the sender's own estimate of this link ([`OneWay`]): x4 i32,
///   se_x4 u16, n u8, spread_cm u8 (8 bytes; 7 from senders without the spread; absent from
///   older ones and when it has none)
/// ```
///
/// Decoders accept trailing bytes (later additions append).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RangeMsg {
    Probe { phase: Phase, want_report: bool },
    Report { phase: Phase, n: u8, recs: [RxRec; REPORT_MAX], est: Option<OneWay> },
}

impl RangeMsg {
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let (kind, phase, want, recs, est): (u8, Phase, bool, &[RxRec], Option<OneWay>) = match self {
            RangeMsg::Probe { phase, want_report } => (KIND_PROBE, *phase, *want_report, &[], None),
            RangeMsg::Report { phase, n, recs, est } => (KIND_REPORT, *phase, false, &recs[..(*n as usize).min(REPORT_MAX)], *est),
        };
        let body = 4 + recs.len() * REC_LEN;
        let len = body + if est.is_some() { EST_LEN } else { 0 };
        let o = out.get_mut(..len)?;
        o[0] = VERSION;
        o[1] = kind;
        o[2] = phase.code() | if want { F_WANT_REPORT } else { 0 };
        o[3] = recs.len() as u8;
        for (i, r) in recs.iter().enumerate() {
            let b = &mut o[4 + i * REC_LEN..4 + (i + 1) * REC_LEN];
            b[0..2].copy_from_slice(&r.seq.to_be_bytes());
            b[2..6].copy_from_slice(&r.t2.us.to_be_bytes());
            b[6..8].copy_from_slice(&(r.t2.sub.clamp(i16::MIN as i32, i16::MAX as i32) as i16).to_be_bytes());
            b[8..12].copy_from_slice(&r.turn.to_be_bytes());
        }
        if let Some(e) = est {
            let b = &mut o[body..body + EST_LEN];
            b[0..4].copy_from_slice(&e.x4.to_be_bytes());
            b[4..6].copy_from_slice(&e.se_x4.to_be_bytes());
            b[6] = e.n;
            b[7] = e.spread_cm;
        }
        Some(len)
    }

    pub fn decode(b: &[u8]) -> Option<RangeMsg> {
        if b.len() < 4 || b[0] != VERSION {
            return None;
        }
        let phase = Phase::from_code(b[2]);
        match b[1] {
            KIND_PROBE => Some(RangeMsg::Probe { phase, want_report: b[2] & F_WANT_REPORT != 0 }),
            KIND_REPORT => {
                let n = b[3] as usize;
                if n > REPORT_MAX || b.len() < 4 + n * REC_LEN {
                    return None;
                }
                let mut recs = [RxRec::default(); REPORT_MAX];
                for (i, r) in recs.iter_mut().take(n).enumerate() {
                    let e = &b[4 + i * REC_LEN..4 + (i + 1) * REC_LEN];
                    *r = RxRec {
                        seq: u16::from_be_bytes([e[0], e[1]]),
                        t2: FtmStamp { us: u32::from_be_bytes([e[2], e[3], e[4], e[5]]), sub: i16::from_be_bytes([e[6], e[7]]) as i32 },
                        turn: i32::from_be_bytes([e[8], e[9], e[10], e[11]]),
                    };
                }
                let t = &b[4 + n * REC_LEN..];
                let est = (t.len() >= EST_LEN_OLD && t[6] > 0).then(|| OneWay {
                    x4: i32::from_be_bytes([t[0], t[1], t[2], t[3]]),
                    se_x4: u16::from_be_bytes([t[4], t[5]]),
                    n: t[6],
                    spread_cm: if t.len() >= EST_LEN { t[7] } else { 0 },
                });
                Some(RangeMsg::Report { phase, n: n as u8, recs, est })
            }
            _ => None,
        }
    }
}

/// Raw stamps outside `air + [lo, hi]` µs are not this frame's.
fn in_window(raw: i64, air_us: u32, lo_us: i64, hi_us: i64) -> bool {
    let us = air_us as i64;
    raw >= (us + lo_us) * ftm::RAW_PER_US && raw <= (us + hi_us) * ftm::RAW_PER_US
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

fn median(xs: &mut [i32]) -> i32 {
    // Insertion sort: at most HIST (16) values.
    for i in 1..xs.len() {
        let mut j = i;
        while j > 0 && xs[j - 1] > xs[j] {
            xs.swap(j - 1, j);
            j -= 1;
        }
    }
    let n = xs.len();
    if n % 2 == 1 {
        xs[n / 2]
    } else {
        ((xs[n / 2 - 1] as i64 + xs[n / 2] as i64) / 2) as i32
    }
}

/// Least squares through (x µs, y raw): the slope as ppb (y raw per x µs / 640 x 1e9).
fn slope_ppb(pts: &[(i64, i64)]) -> Option<i64> {
    let n = pts.len() as i128;
    if n < 4 {
        return None;
    }
    let (sx, sy) = pts.iter().fold((0i128, 0i128), |(a, b), &(x, y)| (a + x as i128, b + y as i128));
    let (mut sxx, mut sxy) = (0i128, 0i128);
    for &(x, y) in pts {
        let dx = x as i128 * n - sx;
        let dy = y as i128 * n - sy;
        sxx += dx * dx;
        sxy += dx * dy;
    }
    if sxx == 0 {
        return None;
    }
    // 1e9 / 640 = 1_562_500.
    Some((sxy * 1_562_500 / sxx) as i64)
}

/// The first fit's rate: the median slope of the point pairs at least half the span apart, so a
/// few wrong stamps don't move it.
fn robust_ppb(pts: &[(i64, i64)], span_us: i64) -> Option<i64> {
    if pts.len() < 4 || span_us < FIT_SPAN_US {
        return None;
    }
    let mut v = [0i32; REPORT_MAX * (REPORT_MAX - 1) / 2];
    let mut n = 0;
    for (i, a) in pts.iter().enumerate() {
        for b in &pts[i + 1..] {
            let dx = b.0 - a.0;
            if dx.abs() * 2 >= span_us {
                v[n] = ((b.1 - a.1) * 1_562_500 / dx).clamp(-1_000_000_000, 1_000_000_000) as i32;
                n += 1;
            }
        }
    }
    v[..n].sort_unstable();
    Some(v[(n - 1) / 2] as i64).filter(|f| f.abs() < 200_000)
}

/// The per-neighbour records and estimates (~4 KB): not part of [`Ranging`], so ranging
/// off costs the mesh nothing. The firmware allocates one when ranging is turned on and
/// frees it when it is turned off ([`Ranging::attach`], [`Ranging::detach`]).
#[derive(Clone, Copy, Debug)]
pub struct PeerTable {
    pub peers: [Option<Peer>; PEERS],
}

impl PeerTable {
    pub const fn new() -> PeerTable {
        PeerTable { peers: [None; PEERS] }
    }

    /// Empty every entry in place. `*t = PeerTable::new()` builds the ~4 KB table on the
    /// caller's stack first unless the optimiser elides the copy, which it doesn't at the
    /// firmware's opt-level=s (the loopTask stack gate caught two such frames).
    pub fn clear(&mut self) {
        for p in self.peers.iter_mut() {
            *p = None;
        }
    }

    /// Initialise freshly allocated memory as an empty table, in place (see [`Self::clear`]).
    ///
    /// # Safety
    /// `t` must be non-null, aligned for `PeerTable` and valid for writes of its size.
    pub unsafe fn init_in_place(t: *mut PeerTable) {
        let peers = core::ptr::addr_of_mut!((*t).peers) as *mut Option<Peer>;
        for i in 0..PEERS {
            peers.add(i).write(None);
        }
    }
}

impl Default for PeerTable {
    fn default() -> Self {
        PeerTable::new()
    }
}

/// The ranging state of one node ([`crate::wifi_p2p::WifiP2p::ranging`]): settings,
/// counters and this device's phase vote inline (~130 bytes), the per-neighbour table
/// attached only while ranging is on.
#[derive(Debug)]
pub struct Ranging {
    pub cfg: RangeConfig,
    pub stats: RangeStats,
    pub vote: PhaseVote,
    table: Option<&'static mut PeerTable>,
    rng: u32,
    /// A phase force is wanted (the backhaul does it once its TX is idle).
    pub force_pending: bool,
    /// RX stamps still to leave out of the vote after a force ([`FORCE_SETTLE_RECS`]).
    settle: u8,
    /// TEST ONLY, a walk over channels ([`crate::hop`]): the plan passed on with every probe,
    /// the last one heard, the channel being visited (0: home) and "send nothing now".
    pub hop: Option<crate::hop::Plan>,
    pub hop_heard: Option<crate::hop::Plan>,
    pub ch: u8,
    pub quiet: bool,
    /// On a visit: who just sent a probe. They get the next one, so that the two directions are
    /// measured close together (the oscillators turn against each other in between). It comes out of
    /// the same allowance, at most one probe ahead: no more frames than without it.
    pub echo: Option<NodeId>,
}

impl Ranging {
    pub fn new(seed: u32) -> Ranging {
        Ranging { cfg: RangeConfig::default(), stats: RangeStats::default(), vote: PhaseVote::default(), table: None, rng: seed | 1, force_pending: false, settle: 0, hop: None, hop_heard: None, ch: 0, quiet: false, echo: None }
    }

    /// Ranging is on: enabled, with a table.
    pub fn on(&self) -> bool {
        self.cfg.enabled && self.table.is_some()
    }

    /// Give ranging its table (cleared). Returns the previous one, if any, for freeing.
    pub fn attach(&mut self, t: &'static mut PeerTable) -> Option<&'static mut PeerTable> {
        t.clear();
        self.table.replace(t)
    }

    /// Take the table back (ranging off), for freeing.
    pub fn detach(&mut self) -> Option<&'static mut PeerTable> {
        self.cfg.enabled = false;
        self.force_pending = false;
        self.table.take()
    }

    pub fn has_table(&self) -> bool {
        self.table.is_some()
    }

    /// The ranged neighbours (none without a table).
    pub fn peers(&self) -> &[Option<Peer>] {
        match &self.table {
            Some(t) => &t.peers,
            None => &[],
        }
    }

    fn peers_mut(&mut self) -> &mut [Option<Peer>] {
        match &mut self.table {
            Some(t) => &mut t.peers,
            None => &mut [],
        }
    }

    /// Turn ranging on or off; on (with [`RangeConfig::force_phase`]) asks for a phase force.
    pub fn set_enabled(&mut self, on: bool) {
        if on && !self.cfg.enabled && self.cfg.force_phase {
            self.force_pending = true;
        }
        self.cfg.enabled = on;
        if !on {
            self.force_pending = false;
        }
    }

    /// The backhaul forced this device's phase: what was measured before is another state's,
    /// so the vote and every link's RTTs start over (neighbours learn the new state from our
    /// next message).
    pub fn on_forced(&mut self) {
        self.force_pending = false;
        self.stats.forced += 1;
        self.vote = PhaseVote::default();
        self.settle = FORCE_SETTLE_RECS;
        for p in self.peers_mut().iter_mut().flatten() {
            p.hist_n = 0;
            p.hist_head = 0;
            p.rx_n = 0;
            p.rx_head = 0;
            p.tx_n = 0;
            p.tx_head = 0;
            p.est = None;
            p.own = None;
            p.theirs = None;
        }
    }

    fn rand(&mut self) -> u32 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng = x;
        x
    }

    pub fn phase(&self) -> Phase {
        self.vote.state()
    }

    pub fn peer(&self, id: NodeId) -> Option<&Peer> {
        self.peers().iter().flatten().find(|p| p.id == id)
    }

    /// The table entry for `id`, made (replacing the stalest) if new. Callers check
    /// [`Ranging::on`] first: there is a table.
    fn peer_mut(&mut self, now_us: i64, id: NodeId) -> &mut Peer {
        let i = match self.peers().iter().position(|p| p.is_some_and(|p| p.id == id)) {
            Some(i) => i,
            None => {
                let ps = self.peers();
                let i = ps.iter().position(|p| p.is_none()).unwrap_or_else(|| (0..ps.len()).min_by_key(|&i| ps[i].map_or(i64::MIN, |p| p.last_us)).unwrap_or(0));
                // The first burst a random part of a period away: peers that met together
                // never probe in step.
                let j = (self.rand() as i64).rem_euclid(self.cfg.period_us.max(1));
                self.peers_mut()[i] = Some(Peer::new(id, now_us, now_us + j / 4));
                i
            }
        };
        let p = self.peers_mut()[i].as_mut().unwrap();
        p.last_us = now_us;
        p
    }

    /// Make sure a live neighbour is ranged (the backhaul calls this for each one).
    pub fn track(&mut self, now_us: i64, id: NodeId) {
        if self.on() && self.peer(id).is_none() {
            self.peer_mut(now_us, id);
        }
    }

    /// A unicast from `from` to us that our MAC ACKed (first copy, OFDM, received clean):
    /// its RX vector holds t2 and our ACK's t3. `air_us`: the frame's airtime.
    pub fn on_rx(&mut self, now_us: i64, from: NodeId, seq: u16, rxv: &[u8], air_us: u32) {
        if !self.on() {
            return;
        }
        let Some(r) = RxFtm::decode(rxv) else { return };
        let turn = r.turnaround();
        if !in_window(turn, air_us, TURN_MIN_US, TURN_MAX_US) {
            self.stats.rx_bad += 1;
            return;
        }
        if self.settle > 0 {
            // Just after a force: the stamp still counts for the RTT, not for the vote.
            self.settle -= 1;
        } else {
            self.vote.add(r.phase);
        }
        self.stats.rx_recs += 1;
        let p = self.peer_mut(now_us, from);
        let i = p.rx_head as usize;
        p.rx[i] = RxSlot { rec: RxRec { seq, t2: r.t2, turn: turn as i32 }, at_ms: ms(now_us), reported: false, phase: r.phase };
        p.rx_head = ((i + 1) % REPORT_MAX) as u8;
        p.rx_n = (p.rx_n + 1).min(REPORT_MAX as u8);
    }

    /// Our first-attempt unicast to `to` was ACKed: `words` are the TX queue's stamp words
    /// ([`TxFtm::decode`]), `air_us` the frame's airtime.
    pub fn on_tx(&mut self, now_us: i64, to: NodeId, seq: u16, words: [u32; 3], air_us: u32) {
        if !self.on() {
            return;
        }
        let t = TxFtm::decode(words);
        let span = t.span();
        // The span is the turnaround plus the RTT (< 1.6 µs at 234 m).
        if !in_window(span, air_us, TURN_MIN_US, TURN_MAX_US + 2) {
            self.stats.tx_bad += 1;
            return;
        }
        self.stats.tx_recs += 1;
        let ch = self.ch;
        let p = self.peer_mut(now_us, to);
        let i = p.tx_head as usize;
        p.tx[i] = TxRec { seq, ch, t1: t.t1, span: span as i32, at_ms: ms(now_us) };
        p.tx_head = ((i + 1) % TX_RECS) as u8;
        p.tx_n = (p.tx_n + 1).min(TX_RECS as u8);
        p.tx_since_burst = p.tx_since_burst.saturating_add(1);
    }

    /// A ranging message from neighbour `from`.
    pub fn on_msg(&mut self, now_us: i64, from: NodeId, body: &[u8]) {
        if !self.on() {
            return;
        }
        let Some(m) = RangeMsg::decode(body) else {
            self.stats.bad_msgs += 1;
            return;
        };
        match m {
            RangeMsg::Probe { phase, want_report } => {
                let p = self.peer_mut(now_us, from);
                p.phase_peer = phase;
                p.want_report |= want_report;
                self.echo = Some(from);
                if let Some(h) = body.get(4..).and_then(crate::hop::Plan::from_bytes) {
                    self.hop_heard = Some(h);
                }
            }
            RangeMsg::Report { phase, n, recs, est } => {
                self.stats.reports_in += 1;
                if let Some(e) = est {
                    let p = self.peer_mut(now_us, from);
                    p.theirs = Some(e);
                    p.theirs_us = now_us;
                }
                self.on_report(now_us, from, phase, &recs[..n as usize]);
                self.refresh(now_us, from);
            }
        }
    }

    fn on_report(&mut self, now_us: i64, from: NodeId, phase: Phase, recs: &[RxRec]) {
        let k_x4 = self.cfg.k_raw_x16 as i64 / 4;
        let phase_self = self.phase();
        let only_41 = self.cfg.force_phase;
        let mut st = self.stats;
        let p = self.peer_mut(now_us, from);
        p.phase_peer = phase;
        // Join by seq with our fresh records.
        let mut joined = [(TxRec::default(), RxRec::default()); REPORT_MAX];
        let mut m = 0usize;
        for r in recs {
            if let Some(t) = p.tx[..p.tx_n as usize].iter().find(|t| t.seq == r.seq && age_us(now_us, t.at_ms) < TX_MAX_AGE_US) {
                joined[m] = (*t, *r);
                m += 1;
            }
        }
        st.matched += m as u32;
        let joined = &joined[..m];
        if joined.is_empty() {
            self.stats = st;
            return;
        }
        // Drift: the slope of (t2 - t1) over t1, both relative to the first pair.
        let (t0, r0) = joined[0];
        let mut pts = [(0i64, 0i64); REPORT_MAX];
        for (i, (t, r)) in joined.iter().enumerate() {
            let x = t.t1.minus(t0.t1);
            pts[i] = (x / ftm::RAW_PER_US, r.t2.minus(r0.t2) - x);
        }
        let span_us = pts[..m].iter().map(|p| p.0).max().unwrap_or(0) - pts[..m].iter().map(|p| p.0).min().unwrap_or(0);
        // Leave out stamps that aren't this frame's: one of them bends the whole fit (seen: 43 ppm
        // off, a metre of range). They stand off the line of the known rate, which moves by far
        // less than FIT_STEP_PPB between reports, or of the first reports' most common slope.
        let mut bad = 0u32;
        if let Some((rate, step)) = p.ppb.map(|r| (r as i64, FIT_STEP_PPB)).or_else(|| robust_ppb(&pts[..m], span_us).map(|r| (r, FIT_STEP_PPB / 10))) {
            let off = |(x, y): (i64, i64)| y - x * rate / 1_562_500;
            let mut order = [(0i64, 0i64); REPORT_MAX];
            for (o, &q) in order.iter_mut().zip(&pts[..m]) {
                *o = (off(q), q.0);
            }
            order[..m].sort_unstable();
            let (mid, mid_x) = order[(m - 1) / 2];
            let mut keep = [(0i64, 0i64); REPORT_MAX];
            let mut kn = 0usize;
            for (i, &q) in pts[..m].iter().enumerate() {
                if (off(q) - mid).abs() <= 64 + (q.0 - mid_x).abs() * step / 1_562_500 {
                    keep[kn] = q;
                    kn += 1;
                } else {
                    bad |= 1 << i;
                }
            }
            let keep = &keep[..kn];
            let span = keep.iter().map(|p| p.0).max().unwrap_or(0) - keep.iter().map(|p| p.0).min().unwrap_or(0);
            let fit = if span >= FIT_SPAN_US { slope_ppb(keep).filter(|f| f.abs() < 200_000) } else { None };
            // The known rate itself may be the wrong one: start over when most points disagree.
            p.fit_miss = if kn * 2 < m { p.fit_miss + 1 } else { 0 };
            if p.fit_miss >= 4 {
                p.fit_miss = 0;
                p.ppb = None;
                st.no_fit += 1;
            } else if let Some(f) = fit {
                st.fits += 1;
                p.ppb = Some(match p.ppb {
                    None => f as i32,
                    Some(old) => (old as i64 + (f - old as i64) / 4) as i32,
                });
            } else {
                st.no_fit += 1;
            }
        } else {
            st.no_fit += 1;
        }
        let Some(ppb) = p.ppb else {
            self.stats = st;
            return;
        };
        for (i, (t, r)) in joined.iter().enumerate() {
            let stale = bad & (1 << i) != 0;
            let turn = r.turn as i64;
            // RTT x 4 = 4 (span - turn) + 4 turn x ppb.
            let x4 = 4 * (t.span as i64 - turn) + (4 * turn * ppb as i64) / 1_000_000_000;
            // SAFETY: written once, before the mesh starts.
            if let Some(f) = unsafe { LAB_EXCHANGE } {
                f(&LabExchange {
                    peer: from,
                    seq: r.seq,
                    t1: t.t1,
                    span: t.span,
                    t2: r.t2,
                    turn: r.turn,
                    ppb,
                    x4: x4.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
                    rejected: stale || (x4 - k_x4).abs() > 4 * RTT_WINDOW_RAW,
                    phase_self,
                    phase_peer: phase,
                    ch: t.ch,
                });
            }
            if stale || (x4 - k_x4).abs() > 4 * RTT_WINDOW_RAW {
                st.rejected += 1;
                continue;
            }
            // Every device forces state 41; until both have said so (the first exchanges after a
            // start) an exchange may carry another state's offset.
            if only_41 && (phase_self, phase) != (Phase::High, Phase::High) {
                st.not_41 += 1;
                continue;
            }
            st.exchanges += 1;
            // A walk over other channels must not move the running estimate.
            if t.ch != 0 {
                continue;
            }
            if p.hist_n > 0 && p.est.is_some() && now_us - p.est_us > HIST_MAX_AGE_US {
                p.hist_n = 0;
                p.hist_head = 0;
            }
            let i = p.hist_head as usize;
            p.hist[i] = Rtt::new(x4, now_us);
            p.hist_head = ((i + 1) % RECENT) as u8;
            p.hist_n = (p.hist_n + 1).min(RECENT as u8);
        }
        self.stats = st;
    }

    /// Re-estimate the link to `id` (after its report: new RTTs or a new one-way estimate).
    fn refresh(&mut self, now_us: i64, id: NodeId) {
        let Some((est, own)) = self.estimate(now_us, id) else { return };
        if let Some(p) = self.peers_mut().iter_mut().flatten().find(|p| p.id == id) {
            p.est = Some(est);
            p.est_us = now_us;
            p.own = Some(own);
        }
    }

    /// The robust estimate over the fresh RTTs: median, a 5-MAD cut (MAD at least 1 raw),
    /// then mean and standard error.
    fn estimate(&mut self, now_us: i64, id: NodeId) -> Option<(LinkRange, OneWay)> {
        let phase_self = self.phase();
        let (k_x16, cal, too_short) = (self.cfg.k_raw_x16 as i64, self.cfg.calibrated, self.cfg.too_short_mm());
        let p = self.peers().iter().flatten().find(|p| p.id == id)?;
        let mut xs = [0i32; HIST];
        let mut newest_age = i64::MAX;
        let mut n = 0usize;
        for back in 1..=(p.hist_n as usize).min(HIST) {
            let r = p.hist[(p.hist_head as usize + RECENT - back) % RECENT];
            let age = r.age_us(now_us);
            if age <= HIST_MAX_AGE_US {
                xs[n] = r.x4();
                n += 1;
                newest_age = newest_age.min(age);
            }
        }
        if n == 0 {
            return None;
        }
        let mut sorted = xs;
        let med = median(&mut sorted[..n]) as i64;
        let mut dev = [0i32; HIST];
        for i in 0..n {
            dev[i] = (xs[i] as i64 - med).unsigned_abs().min(i32::MAX as u64) as i32;
        }
        // MAD x 1.4826 (x4 units), at least 1 raw.
        let mad = (median(&mut dev[..n]) as i64 * 14_826 / 10_000).max(4);
        let (mut sum, mut k) = (0i64, 0i64);
        for &x in &xs[..n] {
            if (x as i64 - med).abs() <= 5 * mad {
                sum += x as i64;
                k += 1;
            }
        }
        let mean_x4 = sum / k.max(1);
        let mut var = 0u64;
        for &x in &xs[..n] {
            if (x as i64 - med).abs() <= 5 * mad {
                let d = (x as i64 - mean_x4).unsigned_abs();
                var += d * d;
            }
        }
        // The standard error in thousandths of an x4 unit (58.6 mm): whole units rounded a
        // usual one (well under a unit) down to 0.
        let k1 = k.max(1) as u64;
        let se_m = if k > 1 { isqrt(var.saturating_mul(1_000_000) / ((k1 - 1) * k1)) } else { mad as u64 * 1000 };
        let own = OneWay {
            x4: mean_x4 as i32,
            se_x4: ((se_m + 500) / 1000).min(u16::MAX as u64) as u16,
            n: k as u8,
            spread_cm: p.spread_cm(),
        };
        // The neighbour's direction, if fresh: the mean of both cancels the per-device term.
        let theirs = p.theirs.filter(|_| now_us - p.theirs_us <= HIST_MAX_AGE_US);
        let (both_x4, both_se_m, both_n) = match theirs {
            Some(t) => {
                let (a, b) = (se_m, t.se_x4 as u64 * 1000);
                ((mean_x4 + t.x4 as i64) / 2, isqrt(a * a + b * b) / 2, (k + t.n as i64).min(u8::MAX as i64))
            }
            None => (mean_x4, se_m, k),
        };
        // mm = raw x 234.21286; x4 units: / 4.
        let mm = |x4: i64| ((x4 * 4 - k_x16) * 234_213 / 16_000) as i32;
        Some((
            LinkRange {
                range_mm: mm(both_x4),
                sigma_mm: (both_se_m * 234_213 / 4_000_000) as u32,
                quality_mm: theirs.map_or(0, |t| t.spread_cm.min(own.spread_cm) as u16 * 10),
                n: both_n as u8,
                impossible: mm(both_x4) < too_short,
                oneway_mm: mm(mean_x4),
                two_way: theirs.is_some(),
                age_ms: (newest_age / 1000).clamp(0, u32::MAX as i64) as u32,
                phase_self,
                phase_peer: p.phase_peer,
                calibrated: cal,
            },
            own,
        ))
    }

    /// The link to `id` as last estimated (its age brought up to `now_us`).
    pub fn link(&self, now_us: i64, id: NodeId) -> Option<LinkRange> {
        let p = self.peer(id)?;
        let mut e = p.est?;
        e.age_ms = e.age_ms.saturating_add(((now_us - p.est_us) / 1000).clamp(0, u32::MAX as i64) as u32);
        if e.age_ms as i64 * 1000 > HIST_MAX_AGE_US {
            return None;
        }
        e.phase_self = self.phase();
        Some(e)
    }

    /// The next ranging message to send, if any: a due report first, else a probe of a
    /// burst (only when `idle`: the backhaul has nothing else queued). `live(id)`: the
    /// neighbour is still heard. Returns the destination and the message length in `out`.
    pub fn poll(&mut self, now_us: i64, idle: bool, live: &dyn Fn(NodeId) -> bool, out: &mut [u8]) -> Option<(NodeId, usize)> {
        if !self.on() || self.quiet {
            return None;
        }
        let phase = self.phase();
        let (visiting, walking) = (self.ch != 0, self.hop.is_some());
        if !visiting {
            self.peers_mut().iter_mut().flatten().for_each(|p| p.visit_tx = 0);
        }
        let report_gap = if visiting { 15_000 } else if walking { 50_000 } else { REPORT_GAP_US };
        // Reports.
        for i in 0..self.peers().len() {
            let Some(p) = self.peers_mut()[i].as_mut() else { continue };
            let (n, oldest) = p.unreported(now_us);
            if n == 0 || now_us - p.last_report_us < report_gap || !live(p.id) {
                continue;
            }
            if !(n >= REPORT_MIN || p.want_report || oldest >= REPORT_STALE_US || (walking && !visiting)) {
                continue;
            }
            let mut recs = [RxRec::default(); REPORT_MAX];
            let mut k = 0usize;
            let (h, rn) = (p.rx_head as usize, p.rx_n as usize);
            for j in 0..rn {
                let s = &mut p.rx[(h + REPORT_MAX - rn + j) % REPORT_MAX];
                if !s.reported {
                    recs[k] = s.rec;
                    k += 1;
                    s.reported = true;
                }
            }
            p.want_report = false;
            p.last_report_us = now_us;
            let id = p.id;
            let est = p.own.filter(|_| now_us - p.est_us <= HIST_MAX_AGE_US);
            let len = RangeMsg::Report { phase, n: k as u8, recs, est }.encode(out)?;
            self.stats.reports += 1;
            return Some((id, len));
        }
        // Bursts.
        if !idle {
            return None;
        }
        // On a visit without a pause; at home between visits a few, which carry the plan.
        let (period, burst) = if visiting { (1, REPORT_MIN) } else if walking { (300_000, 2) } else { (self.cfg.period_us.max(1), self.cfg.burst.max(1)) };
        let hop = self.hop;
        let echo = self.echo.take().filter(|_| visiting);
        // On a visit the frames are few and a pass of the loop can take longer than PROBE_GAP_US, so
        // whoever came first in the table would get them all: the neighbour with the fewest probes is
        // next, and an answer goes before it only while its sender isn't ahead by more than one.
        let least = self.peers().iter().flatten().filter(|p| live(p.id)).map(|p| p.visit_tx).min().unwrap_or(0);
        let echo = echo.filter(|&id| self.peer(id).is_some_and(|p| p.visit_tx <= least.saturating_add(1)));
        let n = self.peers().len();
        let rank = |s: &Self, i: usize| s.peers()[i].as_ref().map_or((2, 0, i), |p| if Some(p.id) == echo { (0, 0, i) } else { (1, p.visit_tx, i) });
        let mut done = None;
        for _ in 0..n {
            let Some(at) = (0..n).map(|i| rank(self, i)).filter(|&k| done.is_none_or(|d| k > d)).min() else { break };
            done = Some(at);
            let i = at.2;
            let jitter = (self.rand() as i64).rem_euclid(period / 4 + 1);
            let Some(p) = self.peers_mut()[i].as_mut() else { continue };
            if !live(p.id) {
                continue;
            }
            let ahead = echo == Some(p.id) && p.next_probe_us - now_us <= PROBE_GAP_US;
            // A visit doesn't wait for the burst planned at home: that can lie behind its end.
            if p.burst_left == 0 && (visiting || now_us >= p.next_burst_us) {
                p.next_burst_us = now_us + period - jitter;
                // Data unicasts already gave this period's exchanges: only ask for them.
                if p.tx_since_burst >= burst {
                    p.tx_since_burst = 0;
                    p.burst_left = 1;
                } else {
                    p.burst_left = burst;
                }
                p.tx_since_burst = 0;
            }
            if p.burst_left == 0 || (now_us < p.next_probe_us && !ahead) {
                continue;
            }
            p.burst_left -= 1;
            p.visit_tx = p.visit_tx.saturating_add(visiting as u8);
            p.next_probe_us = p.next_probe_us.max(now_us) + PROBE_GAP_US;
            let id = p.id;
            let mut len = RangeMsg::Probe { phase, want_report: p.burst_left == 0 }.encode(out)?;
            if let (Some(h), Some(o)) = (hop, out.get_mut(len..len + 8)) {
                o.copy_from_slice(&h.to_bytes());
                len += 8;
            }
            self.stats.probes += 1;
            return Some((id, len));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: NodeId = 0x1170;
    const B: NodeId = 0x1f48;

    /// A simulated pair: B's clock = A's x (1 + ppb) + an offset; the true RTT `rtt_raw`;
    /// stamps exact (t1/t3 on the 8-raw tick grid, t2/t4 through the fine field).
    struct Pair {
        a: Ranging,
        b: Ranging,
        t_us: i64,
        seq: u16,
        ppb: i64,
        rtt_raw: i64,
        phase_b: u8,
    }

    /// The queue words that decode to t1 (a multiple of 8) and t4.
    fn tx_words(t1: i64, t4: i64) -> [u32; 3] {
        let a = t1 + 5120;
        assert_eq!(a.rem_euclid(8), 0);
        let (w0, tick1) = (a.div_euclid(640) as u32, (a.rem_euclid(640) / 8) as u32);
        let b = t4 + 13312;
        let (us4, fine) = (b.div_euclid(640) as u32, b.rem_euclid(640) as u32);
        [w0, (us4 & 0xffff_c000) | tick1, ((us4 & 0x3fff) << 18) | (fine << 7)]
    }

    /// The RX vector that decodes to t2 and t3 (a multiple of 8) with this phase state.
    fn rx_vec(t2: i64, t3: i64, phase: u8) -> [u8; 92] {
        let a = t3 + 5120;
        assert_eq!(a.rem_euclid(8), 0);
        let (us3, tick3) = (a.div_euclid(640) as u32, a.rem_euclid(640) / 8);
        let tick2 = (tick3 - phase as i64).rem_euclid(80);
        let b = t2 + 13312 - tick2 * 8;
        let (us2, fine) = (b.div_euclid(640) as u32, b.rem_euclid(640) as u32);
        let mut v = [0u8; 92];
        v[11] = tick2 as u8;
        v[12..16].copy_from_slice(&us2.to_le_bytes());
        v[34] = ((fine & 0xf) << 4) as u8;
        v[35] = ((fine >> 4) & 0x7f) as u8;
        v[76..80].copy_from_slice(&us3.to_le_bytes());
        v[80] = tick3 as u8;
        v
    }

    impl Pair {
        fn new(ppm: i64, rtt_raw: i64) -> Pair {
            let mut a = Ranging::new(1);
            let mut b = Ranging::new(2);
            a.attach(table());
            b.attach(table());
            a.cfg.enabled = true;
            b.cfg.enabled = true;
            // A only sends here, so it hears no stamps to vote on: it has said 41 before.
            a.vote = PhaseVote { low: 0, high: MIN_VOTES as u16, other: 0 };
            Pair { a, b, t_us: 1_000_000, seq: 100, ppb: ppm * 1000, rtt_raw, phase_b: 41 }
        }

        /// One exchange A -> B of a frame with `air_us` airtime.
        fn exchange(&mut self, air_us: i64) {
            let t1 = self.t_us * 640 + 24;
            let b_of = |a: i64, ppb: i64| a + a * ppb / 1_000_000_000 + 123_456_789 * 640;
            let fly = self.rtt_raw / 2;
            let t2 = b_of(t1 + fly, self.ppb);
            let t3 = (t2 + (air_us + 15) * 640 + 200 + 7) / 8 * 8;
            let turn_b = t3 - t2;
            let turn_a = turn_b * 1_000_000_000 / (1_000_000_000 + self.ppb);
            let t4 = t1 + self.rtt_raw + turn_a;
            let air = air_us as u32;
            self.b.on_rx(self.t_us, A, self.seq, &rx_vec(t2, t3, self.phase_b), air);
            self.a.on_tx(self.t_us, B, self.seq, tx_words(t1, t4), air);
            self.seq = (self.seq + 1) & 0x0fff;
            self.t_us += 3_000;
        }

        fn deliver_b_to_a(&mut self) -> bool {
            let mut out = [0u8; MSG_MAX];
            let live = |_: NodeId| true;
            match self.b.poll(self.t_us, false, &live, &mut out) {
                Some((to, n)) => {
                    assert_eq!(to, A);
                    self.a.on_msg(self.t_us, B, &out[..n]);
                    true
                }
                None => false,
            }
        }
    }

    fn table() -> &'static mut PeerTable {
        Box::leak(Box::new(PeerTable::new()))
    }

    /// The simulator's stamps decode back to themselves.
    #[test]
    fn simulator_inverts_the_decode() {
        let w = tx_words(1_000_024, 1_133_931);
        let t = TxFtm::decode(w);
        assert_eq!((t.t1.us as i64 * 640 + t.t1.sub as i64, t.t4.us as i64 * 640 + t.t4.sub as i64), (1_000_024, 1_133_931));
        let v = rx_vec(5_000_001, 5_132_504, 41);
        let r = RxFtm::decode(&v).unwrap();
        assert_eq!((r.t2.us as i64 * 640 + r.t2.sub as i64, r.turnaround(), r.phase), (5_000_001, 132_503, 41));
    }

    #[test]
    fn report_round_trips() {
        let mut recs = [RxRec::default(); REPORT_MAX];
        recs[0] = RxRec { seq: 0x0abc, t2: FtmStamp { us: 0xdead_beef, sub: -12_526 }, turn: 132_502 };
        recs[1] = RxRec { seq: 1, t2: FtmStamp { us: 7, sub: 3 }, turn: -1 };
        let m = RangeMsg::Report { phase: Phase::High, n: 2, recs, est: None };
        let mut b = [0u8; MSG_MAX];
        let n = m.encode(&mut b).unwrap();
        assert_eq!(n, 4 + 2 * 12);
        assert_eq!(RangeMsg::decode(&b[..n]), Some(m));
        // With the sender's estimate appended; a decoder that predates it reads the records.
        let e = OneWay { x4: 5_699, se_x4: 3, n: 16, spread_cm: 47 };
        let m = RangeMsg::Report { phase: Phase::High, n: 2, recs, est: Some(e) };
        let n = m.encode(&mut b).unwrap();
        assert_eq!(n, 4 + 2 * 12 + EST_LEN);
        assert_eq!(RangeMsg::decode(&b[..n]), Some(m));
        assert_eq!(RangeMsg::decode(&b[..n - EST_LEN]), Some(RangeMsg::Report { phase: Phase::High, n: 2, recs, est: None }));
        let old = OneWay { spread_cm: 0, ..e };
        assert_eq!(RangeMsg::decode(&b[..n - 1]), Some(RangeMsg::Report { phase: Phase::High, n: 2, recs, est: Some(old) }));
        let full = RangeMsg::Report { phase: Phase::High, n: REPORT_MAX as u8, recs, est: Some(e) };
        assert_eq!(full.encode(&mut b), Some(MSG_MAX));
        let p = RangeMsg::Probe { phase: Phase::Low, want_report: true };
        let n = p.encode(&mut b).unwrap();
        assert_eq!(RangeMsg::decode(&b[..n]), Some(p));
        // Trailing bytes are fine; a short report or another version is not.
        assert_eq!(RangeMsg::decode(&[1, 1, 5, 0, 9, 9]), Some(RangeMsg::Probe { phase: Phase::Low, want_report: true }));
        assert_eq!(RangeMsg::decode(&[1, 2, 0, 3, 0]), None);
        assert_eq!(RangeMsg::decode(&[2, 1, 0, 0]), None);
    }

    #[test]
    fn phase_vote() {
        let mut v = PhaseVote::default();
        assert_eq!(v.state(), Phase::Unknown);
        for _ in 0..MIN_VOTES - 1 {
            v.add(41);
        }
        assert_eq!(v.state(), Phase::Unknown, "too few votes to say");
        v.add(41);
        assert_eq!(v.state(), Phase::High);
        for _ in 0..20 {
            v.add(39);
        }
        // 20 low vs 6 high: more than a tenth disagrees.
        assert_eq!(v.state(), Phase::Mixed);
        for _ in 0..50 {
            v.add(39);
        }
        // 70 low vs 6 high: under a tenth.
        assert_eq!(v.state(), Phase::Low);
    }

    /// The vote counts (low/high/stray) mesh_range's rig-5 runs logged after the forced change
    /// (state 41), each a device that forced cleanly: the state is High, not Mixed. Stray
    /// stamps are fed in the order the logs' periodic snapshots allow (the first one with
    /// the first few votes, the rest spread out).
    #[test]
    fn stray_stamps_do_not_make_a_forced_device_mixed() {
        const STRAY: u8 = 7; // neither PHASE_LOW nor PHASE_HIGH
        // Snapshot series [(low, high, stray)] from the failing runs (serial "range self").
        let runs: &[&[(u16, u16, u16)]] = &[
            &[(0, 8, 1), (0, 9, 1), (0, 10, 2), (0, 13, 2), (0, 15, 2), (0, 16, 2), (0, 18, 2)], // base-4 A
            &[(0, 9, 1), (0, 11, 1), (0, 13, 1), (0, 17, 1), (0, 18, 2)],                       // pr808-2 B
            &[(0, 17, 3)],                                                                      // pr808-5 B
            &[(1, 18, 1)],                                                                      // base-14 B
            &[(0, 14, 2)],                                                                      // base-12 B
            &[(0, 43, 4)],                                                                      // base-13 B
            &[(0, 33, 3)],                                                                      // pr808-1 B
        ];
        for (k, run) in runs.iter().enumerate() {
            let mut v = PhaseVote::default();
            for &(low, high, stray) in run.iter() {
                while v.low < low {
                    v.add(ftm::PHASE_LOW);
                }
                while v.other < stray {
                    v.add(STRAY);
                }
                while v.high < high {
                    v.add(ftm::PHASE_HIGH);
                }
                assert_eq!(v.state(), Phase::High, "run {k} at {low}/{high}/{stray}");
            }
        }
        // A stream that is mostly glitches is still not trusted, and both states seen is Mixed.
        let mut v = PhaseVote { low: 0, high: 8, other: 3 };
        assert_eq!(v.state(), Phase::Mixed);
        v = PhaseVote { low: 2, high: 18, other: 0 };
        assert_eq!(v.state(), Phase::Mixed);
    }

    /// The whole loop on a simulated pair: 49 ppm apart, a true RTT of K + 20 raw (4.7 m).
    /// Without the drift fit a 1000-byte frame would read ~2.4 m long; with it the range
    /// comes out within a few cm, flagged uncalibrated with B's phase state.
    #[test]
    fn ranges_a_simulated_pair_with_drift() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        let mut p = Pair::new(49, k + 20);
        for _ in 0..REPORT_MIN {
            p.exchange(1_380); // ~1000 bytes at 6 Mb/s
        }
        assert!(p.deliver_b_to_a());
        assert_eq!(p.a.stats.matched, REPORT_MIN as u32);
        assert_eq!(p.a.stats.fits, 1);
        let ppb = p.a.peer(B).unwrap().ppb.unwrap();
        assert!((ppb - 49_000).abs() < 1_000, "ppb {ppb}");
        let l = p.a.link(p.t_us, B).unwrap();
        // 20 raw x 0.234 = 4.68 m, (K is 1407.5, the true RTT 1427 -> 19.5 raw = 4.57 m).
        let want = ((k + 20) * 16 - DEFAULT_K_RAW_X16 as i64) * 234_213 / 16_000;
        assert!((l.range_mm as i64 - want).abs() < 150, "{l:?} want {want}");
        assert_eq!(l.n, REPORT_MIN);
        assert_eq!(l.phase_peer, Phase::High);
        assert!(!l.calibrated);
        // B's own vote: every record was state 41.
        assert_eq!(p.b.phase(), Phase::High);
    }

    /// Nothing is ranged until both ends say state 41; a value far below zero is flagged.
    #[test]
    fn only_41_counts_and_impossible_values_are_flagged() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        for (rtt, impossible) in [(k, false), (k - 3, false), (k - 6, true)] {
            let mut p = Pair::new(4, rtt);
            for _ in 0..REPORT_MIN {
                p.exchange(180);
            }
            assert!(p.deliver_b_to_a());
            assert_eq!(p.a.link(p.t_us, B).unwrap().impossible, impossible, "{rtt}");
        }
        let mut p = Pair::new(4, k);
        p.a.vote = PhaseVote::default();
        for _ in 0..REPORT_MIN {
            p.exchange(180);
        }
        assert!(p.deliver_b_to_a());
        assert_eq!((p.a.link(p.t_us, B), p.a.stats.exchanges), (None, 0));
        assert!(p.a.stats.not_41 > 0);
    }

    /// The quality value: half the 16th-84th percentile distance of the last 32 single
    /// exchanges, of the better direction, and nothing before both directions have it.
    #[test]
    fn quality_is_the_better_directions_scatter() {
        let mut p = Peer::new(B, 0, 0);
        assert_eq!(p.spread_cm(), 0);
        for (i, v) in p.hist.iter_mut().enumerate() {
            v.dx4 = (i as i16 - 16) * 4; // 1 raw (23.4 cm) apart
        }
        p.hist_n = RECENT as u8 - 1;
        assert_eq!(p.spread_cm(), 0);
        p.hist_n = RECENT as u8;
        assert_eq!(p.spread_cm(), 246); // (26 - 5) raw / 2

        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        let mut p = Pair::new(4, k);
        for _ in 0..8 {
            for _ in 0..REPORT_MIN {
                p.exchange(180);
            }
            assert!(p.deliver_b_to_a());
            p.t_us += REPORT_GAP_US;
        }
        let one = p.a.link(p.t_us, B).unwrap();
        assert_eq!(one.quality_mm, 0, "one direction alone is not judged: {one:?}");
        let own = p.a.peer(B).unwrap().own.unwrap();
        assert!(own.spread_cm > 0);
        for (theirs, want) in [(own.spread_cm.saturating_add(100), own.spread_cm), (own.spread_cm.max(2) - 1, own.spread_cm.max(2) - 1)] {
            let recs = [RxRec::default(); REPORT_MAX];
            let mut out = [0u8; MSG_MAX];
            let est = Some(OneWay { spread_cm: theirs, ..own });
            let n = RangeMsg::Report { phase: Phase::High, n: 0, recs, est }.encode(&mut out).unwrap();
            p.a.on_msg(p.t_us, B, &out[..n]);
            assert_eq!(p.a.link(p.t_us, B).unwrap().quality_mm, want as u16 * 10);
        }
    }

    /// A pair whose directions read apart (a per-device stamp term: hitl-rig-1, ~0.8 m): once
    /// B's report carries B's own estimate, A reports the mean of both, flagged two-way,
    /// and keeps its own direction in `oneway_mm`. A stale estimate from B is not used.
    #[test]
    fn two_way_mean_cancels_a_one_sided_term() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        let mut p = Pair::new(4, k + 12);
        for _ in 0..REPORT_MIN {
            p.exchange(180);
        }
        assert!(p.deliver_b_to_a());
        let mm = |raw_x4: i64| ((raw_x4 * 4 - DEFAULT_K_RAW_X16 as i64) * 234_213 / 16_000) as i32;
        let one = p.a.link(p.t_us, B).unwrap();
        assert!(!one.two_way);
        assert_eq!(one.range_mm, one.oneway_mm);
        assert!((one.oneway_mm - mm(4 * (k + 12))).abs() < 250, "{one:?}");
        // B's direction reads 4 raw (0.94 m) shorter: the mean is 2 raw (0.47 m) under ours.
        let own = p.a.peer(B).unwrap().own.unwrap();
        assert_eq!((own.n, mm(own.x4 as i64)), (one.n, one.oneway_mm));
        let theirs = OneWay { x4: own.x4 - 16, se_x4: 2, n: 16, spread_cm: 0 };
        let recs = [RxRec::default(); REPORT_MAX];
        let mut out = [0u8; MSG_MAX];
        let n = RangeMsg::Report { phase: Phase::High, n: 0, recs, est: Some(theirs) }.encode(&mut out).unwrap();
        p.a.on_msg(p.t_us, B, &out[..n]);
        let both = p.a.link(p.t_us, B).unwrap();
        assert!(both.two_way);
        assert_eq!(both.oneway_mm, one.oneway_mm);
        assert_eq!(both.range_mm, mm(own.x4 as i64 - 8));
        assert!((both.range_mm - (one.oneway_mm - 468)).abs() <= 1, "{both:?}");
        assert_eq!(both.n, one.n + 16);
        // Past HIST_MAX_AGE_US B's estimate is dropped at the next refresh.
        p.t_us += HIST_MAX_AGE_US + 1;
        for _ in 0..REPORT_MIN {
            p.exchange(180);
        }
        assert!(p.deliver_b_to_a());
        let later = p.a.link(p.t_us, B).unwrap();
        assert!(!later.two_way, "{later:?}");
    }

    #[test]
    fn stamps_outside_the_airtime_window_are_dropped() {
        let mut p = Pair::new(0, 1407);
        p.exchange(200);
        assert_eq!((p.a.stats.tx_recs, p.b.stats.rx_recs), (1, 1));
        // The same stamps claimed for a 500 µs frame: neither side's fits it.
        let t1 = 2_000_000 * 640 + 24;
        let t3 = t1 + 300 * 640;
        p.b.on_rx(p.t_us, A, 7, &rx_vec(t3 - 215 * 640, t3, 39), 500);
        p.a.on_tx(p.t_us, B, 7, tx_words(t1, t1 + 217 * 640), 500);
        assert_eq!((p.b.stats.rx_bad, p.a.stats.tx_bad), (1, 1));
        // A blank vector (t3 never written) is no exchange either.
        p.b.on_rx(p.t_us, A, 8, &[0u8; 92], 200);
        assert_eq!(p.b.stats.rx_bad, 2);
    }

    #[test]
    fn off_records_and_sends_nothing() {
        let mut p = Pair::new(49, 1407);
        p.a.cfg.enabled = false;
        p.b.cfg.enabled = false;
        p.exchange(200);
        assert_eq!((p.a.stats.tx_recs, p.b.stats.rx_recs), (0, 0));
        let mut out = [0u8; MSG_MAX];
        assert_eq!(p.b.poll(p.t_us, true, &|_| true, &mut out), None);
    }

    /// An idle link gets a burst: BURST probes, PROBE_GAP_US apart, only while idle, the
    /// last asking for the report; the next burst a period later.
    #[test]
    fn bursts_probe_idle_links() {
        let mut r = Ranging::new(9);
        r.attach(table());
        r.cfg.enabled = true;
        r.track(0, B);
        let mut out = [0u8; MSG_MAX];
        let live = |_: NodeId| true;
        let mut t = 0i64;
        let mut probes = vec![];
        // The first burst is within a quarter period, the next at least 3/4 period later.
        while t < PERIOD_US * 3 / 4 {
            if let Some((to, n)) = r.poll(t, true, &live, &mut out) {
                assert_eq!(to, B);
                probes.push((t, RangeMsg::decode(&out[..n]).unwrap()));
            }
            // Busy: nothing.
            assert_eq!(r.poll(t, false, &live, &mut out), None);
            t += 1_000;
        }
        assert_eq!(probes.len(), BURST as usize, "{probes:?}");
        for w in probes.windows(2) {
            assert!(w[1].0 - w[0].0 >= PROBE_GAP_US);
        }
        let wants: Vec<bool> = probes.iter().map(|(_, m)| matches!(m, RangeMsg::Probe { want_report: true, .. })).collect();
        assert_eq!(wants.iter().filter(|w| **w).count(), 1);
        assert!(wants[BURST as usize - 1]);
        // A dead neighbour is not probed.
        let mut r2 = Ranging::new(9);
        r2.attach(table());
        r2.cfg.enabled = true;
        r2.track(0, B);
        for t in (0..PERIOD_US).step_by(1000) {
            assert_eq!(r2.poll(t, true, &|_| false, &mut out), None);
        }
    }

    /// A responder reports when the initiator asks, even with few records.
    #[test]
    fn want_report_flushes() {
        let mut p = Pair::new(10, 1410);
        for _ in 0..3 {
            p.exchange(200);
        }
        assert!(!p.deliver_b_to_a(), "3 records, not stale, not asked");
        let mut b = [0u8; MSG_MAX];
        let n = RangeMsg::Probe { phase: Phase::Low, want_report: true }.encode(&mut b).unwrap();
        p.b.on_msg(p.t_us, A, &b[..n]);
        assert!(p.deliver_b_to_a());
        assert_eq!(p.a.stats.matched, 3);
        // A probe from A also tells B A's phase state.
        assert_eq!(p.b.peer(A).unwrap().phase_peer, Phase::Low);
    }

    /// Enabling asks for one phase force; the force resets the vote and the links.
    #[test]
    fn force_phase_on_enable_resets_the_links() {
        let mut p = Pair::new(49, DEFAULT_K_RAW_X16 as i64 / 16 + 4);
        assert!(!p.a.force_pending, "Pair::new sets cfg.enabled directly");
        let mut r = Ranging::new(3);
        r.set_enabled(true);
        assert!(r.force_pending);
        r.set_enabled(false);
        assert!(!r.force_pending);
        r.cfg.force_phase = false;
        r.set_enabled(true);
        assert!(!r.force_pending, "force off: the boot's state");
        for _ in 0..REPORT_MIN {
            p.exchange(200);
        }
        assert!(p.deliver_b_to_a());
        assert!(p.a.link(p.t_us, B).is_some());
        assert_eq!(p.b.phase(), Phase::High);
        p.a.on_forced();
        p.b.on_forced();
        assert_eq!((p.a.link(p.t_us, B), p.b.phase(), p.a.stats.forced), (None, Phase::Unknown, 1));
    }

    /// hitl-rig-4, c6-70d350 (mesh_range, merge train 1220-105): after a clean force to 41
    /// the first burst's stamps held 5 strays among 8 (votes 0/3/5), the 10 after it none. Left
    /// in the vote that is 0/13/5, Mixed ("phase 0 after the force"); the first burst after a
    /// force does not vote, so it is High.
    #[test]
    fn the_burst_after_a_force_does_not_vote() {
        const STRAY: u8 = 7; // neither PHASE_LOW nor PHASE_HIGH
        let mut p = Pair::new(4, DEFAULT_K_RAW_X16 as i64 / 16 + 4);
        p.b.on_forced();
        // The settling burst, in the order the first snapshot allows: strays, then 41s.
        for k in 0..FORCE_SETTLE_RECS {
            p.phase_b = if k < 5 { STRAY } else { ftm::PHASE_HIGH };
            p.exchange(200);
        }
        assert_eq!(p.b.vote, PhaseVote::default(), "the settling burst is not counted");
        assert_eq!(p.b.stats.rx_recs, FORCE_SETTLE_RECS as u32, "but its stamps are kept");
        p.phase_b = ftm::PHASE_HIGH;
        for _ in 0..10 {
            p.exchange(200);
        }
        assert_eq!(p.b.phase(), Phase::High);
        // The old rule on the same stamps: 5 strays against 13 is Mixed.
        assert_eq!(PhaseVote { low: 0, high: 13, other: 5 }.state(), Phase::Mixed);
        // A later force settles again; a stray once settled still votes.
        p.b.on_forced();
        for _ in 0..FORCE_SETTLE_RECS {
            p.exchange(200);
        }
        p.phase_b = STRAY;
        p.exchange(200);
        assert_eq!(p.b.vote, PhaseVote { low: 0, high: 0, other: 1 });
    }

    /// The table lives in the mesh's heap block (allocated on MESH ON only): keep it small.
    #[test]
    fn ram_stays_small() {
        // Inline in the mesh block (always, while the mesh is on): small.
        let n = core::mem::size_of::<Ranging>();
        assert!(n <= 192, "Ranging is {n} bytes");
        // The table, allocated only while ranging is on.
        let t = core::mem::size_of::<PeerTable>();
        assert!(t <= 4_400, "PeerTable is {t} bytes");
        // Without a table nothing records, even if enabled.
        let mut r = Ranging::new(1);
        r.cfg.enabled = true;
        assert!(!r.on());
        r.on_rx(0, B, 1, &[0u8; 92], 200);
        assert_eq!(r.stats.rx_bad, 0);
        assert!(r.attach(table()).is_none());
        assert!(r.on() && r.detach().is_some() && !r.on() && !r.cfg.enabled);
    }

    /// One stamp of another frame (seen on a board: t2 302 µs late) must not bend the clock fit,
    /// neither in the first report nor later, and must not count as an exchange.
    #[test]
    fn a_wrong_stamp_does_not_move_the_range() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        for first in [true, false] {
            for at in 0..REPORT_MIN as usize {
                let mut p = Pair::new(-9, k + 8);
                let reports = if first { 1 } else { 4 };
                for r in 0..reports {
                    for i in 0..REPORT_MIN as usize {
                        p.exchange(140);
                        if r + 1 == reports && i == at {
                            let q = p.b.peers_mut().iter_mut().flatten().next().unwrap();
                            let n = q.rx.len();
                            let s = &mut q.rx[(q.rx_head as usize + n - 1) % n].rec;
                            s.t2.us = s.t2.us.wrapping_add(302);
                        }
                        p.t_us += 60_000;
                    }
                    assert!(p.deliver_b_to_a());
                }
                let ppb = p.a.peer(B).unwrap().ppb.unwrap();
                assert!((ppb + 9_000).abs() < 200, "first {first} at {at}: {ppb}");
                assert_eq!(p.a.stats.rejected, 1, "first {first} at {at}");
                let l = p.a.link(p.t_us, B).unwrap();
                assert!((l.range_mm - 1_760).abs() < 150, "first {first} at {at}: {l:?}");
            }
        }
    }

    /// A wrong known rate (not a wrong stamp) is dropped, not kept for good.
    #[test]
    fn a_wrong_rate_heals() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        let mut p = Pair::new(-9, k + 8);
        for r in 0..8 {
            for _ in 0..REPORT_MIN {
                p.exchange(140);
                p.t_us += 60_000;
            }
            p.deliver_b_to_a();
            if r == 0 {
                p.a.peers_mut()[0].as_mut().unwrap().ppb = Some(34_000);
            }
        }
        let ppb = p.a.peer(B).unwrap().ppb.unwrap();
        assert!((ppb + 9_000).abs() < 200, "{ppb}");
    }

    /// The plan of a walk travels with the probes; a visit's exchanges carry its channel and
    /// leave the running estimate alone; a quiet moment sends nothing.
    #[test]
    fn a_walk_travels_with_the_probes_and_keeps_to_itself() {
        let k = DEFAULT_K_RAW_X16 as i64 / 16;
        let mut p = Pair::new(5, k + 8);
        for _ in 0..REPORT_MIN {
            p.exchange(140);
        }
        assert!(p.deliver_b_to_a());
        let before = p.a.link(p.t_us, B).unwrap().range_mm;
        let plan = crate::hop::Plan { start_ms: 7, len_ms: 60_000, csi: true };
        p.b.hop = Some(plan);
        p.t_us += 10_000_000;
        let (mut out, live) = ([0u8; MSG_MAX], |_: NodeId| true);
        p.b.quiet = true;
        assert!(p.b.poll(p.t_us, true, &live, &mut out).is_none());
        p.b.quiet = false;
        let (_, n) = p.b.poll(p.t_us, true, &live, &mut out).unwrap();
        p.a.on_msg(p.t_us, B, &out[..n]);
        assert_eq!(p.a.hop_heard, Some(plan));
        p.a.ch = 6;
        p.rtt_raw += 40;
        let kept = p.a.stats.exchanges;
        for _ in 0..REPORT_MIN {
            p.exchange(140);
        }
        p.a.ch = 0;
        assert!(p.deliver_b_to_a());
        assert_eq!(p.a.stats.exchanges, kept + REPORT_MIN as u32);
        assert_eq!(p.a.link(p.t_us, B).unwrap().range_mm, before);
    }

    /// On a visit whoever just sent a probe gets the next one, but three lamps answering each
    /// other never send more than their allowance: one probe per PROBE_GAP_US and direction, plus one.
    #[test]
    fn a_visit_answers_a_probe_at_once_without_more_frames() {
        let plan = crate::hop::Plan { start_ms: 7, len_ms: 60_000, csi: true };
        let (mut out, live) = ([0u8; MSG_MAX], |_: NodeId| true);
        let ids = [1u16, 2, 3];
        let mut lamps: Vec<Ranging> = ids.iter().map(|&i| Ranging::new(i as u32 * 77)).collect();
        for (i, l) in lamps.iter_mut().enumerate() {
            l.attach(Box::leak(Box::new(PeerTable::new())));
            l.cfg.enabled = true;
            (l.ch, l.hop) = (6, Some(plan));
            for &p in ids.iter().filter(|&&p| p != ids[i]) {
                l.track(0, p);
            }
        }
        // One visit of 84 ms: a loop pass every 100 us, one frame on the air at a time (300 us).
        let (mut sent, mut busy, mut close, mut last) = ([[0i64; 3]; 3], 0i64, 0, [[i64::MIN / 2; 3]; 3]);
        for t in (0..84_000i64).step_by(100) {
            let i = (t / 100 % 3) as usize;
            if t < busy {
                continue;
            }
            if let Some((to, n)) = lamps[i].poll(t, true, &live, &mut out) {
                let j = to as usize - 1;
                busy = t + 300;
                sent[i][j] += 1;
                close += (t - last[j][i] < 1_000) as i32;
                last[i][j] = t;
                lamps[j].on_msg(t + 300, ids[i], &out[..n]);
            }
        }
        let all: i64 = sent.iter().flatten().sum();
        assert!(sent.iter().flatten().all(|&n| n <= 84_000 / PROBE_GAP_US + 1), "{sent:?}");
        assert!((0..3).all(|i| (0..3).all(|j| i == j || sent[i][j] >= 14)), "{sent:?}");
        assert!(close as i64 * 10 >= all * 4, "{close} of {all} right behind the other direction");
    }

    /// A loop pass that takes longer than PROBE_GAP_US: every pair still gets its share of the visit.
    #[test]
    fn a_visit_serves_every_neighbour_when_the_loop_is_slow() {
        let plan = crate::hop::Plan { start_ms: 7, len_ms: 60_000, csi: true };
        let (mut out, live) = ([0u8; MSG_MAX], |_: NodeId| true);
        let ids = [1u16, 2, 3];
        for pass_us in [1_000i64, 4_000, 7_000, 11_000] {
            let mut lamps: Vec<Ranging> = ids.iter().map(|&i| Ranging::new(i as u32 * 77)).collect();
            for (i, l) in lamps.iter_mut().enumerate() {
                l.attach(Box::leak(Box::new(PeerTable::new())));
                l.cfg.enabled = true;
                (l.ch, l.hop) = (6, Some(plan));
                for &p in ids.iter().rev().filter(|&&p| p != ids[i]) {
                    l.track(0, p);
                }
            }
            let mut sent = [[0i64; 3]; 3];
            for t in (0..84_000i64).step_by(100) {
                for i in 0..3usize {
                    if (t + i as i64 * 700) % pass_us != 0 {
                        continue;
                    }
                    if let Some((to, n)) = lamps[i].poll(t, true, &live, &mut out) {
                        sent[i][to as usize - 1] += 1;
                        lamps[to as usize - 1].on_msg(t + 300, ids[i], &out[..n]);
                    }
                }
            }
            for i in 0..3 {
                let (a, b) = (sent[i][(i + 1) % 3], sent[i][(i + 2) % 3]);
                assert!(a.min(b) >= 2 && (a - b).abs() <= 3, "pass {pass_us} us: {sent:?}");
            }
        }
    }

    #[test]
    fn integer_helpers() {
        assert_eq!((isqrt(0), isqrt(1), isqrt(15), isqrt(16), isqrt(1 << 40)), (0, 1, 3, 4, 1 << 20));
        assert_eq!(median(&mut [5, 1, 3]), 3);
        assert_eq!(median(&mut [4, 1, 3, 2]), 2);
        // 8000 raw (12.5 µs) more every 125 ms: 100 ppm.
        let pts: Vec<(i64, i64)> = (0..8).map(|i| (i * 125_000, i * 8_000)).collect();
        assert_eq!(slope_ppb(&pts), Some(100_000));
    }
}
