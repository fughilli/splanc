//! meshsim (design §14.1): N Splanc mesh devices — the real `swarm_net`, envelope,
//! membership and port policy ([`splanc_mesh::MeshStack`]) — over a simulated 802.11
//! channel, with no radio.
//!
//! The channel ([`Air`]): nodes at positions in a room, log-distance path loss plus a
//! per-node enclosure loss (the metal boxes of §4.5), a receiver sensitivity and CCA
//! threshold per rate, 1 Mb/s DSSS or 6 Mb/s OFDM airtime, CSMA/CA (DIFS + random backoff,
//! deferring while the medium is sensed busy), collisions at each receiver (overlapping
//! frames within the capture margin destroy each other, hidden nodes included), half-duplex
//! radios, per-link and global random loss, and a processing latency. Every frame on the air
//! is kept in a sniffer log so scenarios can replay captured frames.
//!
//! Clocks: each node has an offset and a ppm drift; it runs (timers, RX timestamps) on its own
//! clock, as on hardware. Time sync proper is M4; here clocks only have to not break things.
//!
//! Node classes (design §10.6): each node is a standalone C6, a P4 + C6 fixture or a Pi.
//! Custodians (P4, Pi) get a [`SimStore`]: a deep relay store with the C6↔P4 SDIO cost per
//! transfer (P4) or none (Pi). A Pi's radio path has an extra per-frame latency
//! ([`Placement::tx_latency_us`]: nl80211 action frames, USB injection, or a USB-attached C6,
//! still being worked out).
//!
//! BLE legs ([`BleSim`], docs/design/mesh-discovery-invite.md §7): each device runs the real
//! [`WithBle`] leg. Adverts carry the presence beacon to devices in BLE range; a link comes
//! up 150 ms after the central asks if the peripheral is in range and free. Frames wait for
//! the next connection event (50 ms interval, a random phase per link) and then take their
//! bytes' time at the link's raw rate, so time beacons over BLE see the real queueing jitter.
//!
//! Not modelled yet: BLE coexistence outages (M3b), multiple channels, UWB/TDMA.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use splanc_mesh::admin::Grant;
use splanc_mesh::backhaul::{Backhaul, BackhaulId, Busy, NodeId, RxMeta, TxClass, TxStamp};
use splanc_mesh::ble_leg::{BleTx, LegHost, LinkMem, LinkRole, Order, WithBle};
use splanc_mesh::crypto::DeviceKey;
use splanc_mesh::host_keys::{AdminSigner, HostKey, TestRng};
use splanc_mesh::look::LookMsg;
use splanc_mesh::membership::{Credentials, MeshState, ProvisionSource};
use splanc_mesh::msg::{Class, PendingJoin};
use splanc_mesh::blob::{id_of, sha256, BlobDone, BlobId, BlobStore, Hash, SceneMsg};
use splanc_mesh::gateway::{ReplyMsg, Status};
use splanc_mesh::ports::{ControlHeader, Port, Targets};
use splanc_mesh::stack::{CustodianStore, Event, MeshStack, SendError, StackConfig, FETCH_TIMEOUT_US};
use splanc_mesh::wifi_p2p::WifiP2p;
use swarm_net::mesh::Relay;
use swarm_net::update::Flash;

pub mod real_radio;

/// The mesh payload capacity on 802.11 (§5.2).
pub const P: usize = 200;
/// The Splanc action-frame body budget (§4.1).
pub const MTU: usize = 250;

/// The 802.11 rate frames are sent at (§4.1).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    Dsss1,
    Ofdm6,
    Ofdm12,
    Ofdm24,
}

impl Rate {
    /// Airtime of a Splanc frame carrying `body` envelope bytes: 802.11 header (24) + the
    /// Public Action vendor-specific header (category 4, action 9, CID 3, kind 1: 6 bytes,
    /// §4.1) + body + FCS (4).
    pub fn airtime_us(self, body: usize) -> i64 {
        let bytes = (24 + 6 + body + 4) as i64;
        let ofdm = |bits_per_symbol: i64| 20 + (16 + 6 + 8 * bytes + bits_per_symbol - 1) / bits_per_symbol * 4;
        match self {
            Rate::Dsss1 => 192 + bytes * 8,
            Rate::Ofdm6 => ofdm(24),
            Rate::Ofdm12 => ofdm(48),
            Rate::Ofdm24 => ofdm(96),
        }
    }
    pub fn sensitivity_dbm(self) -> f64 {
        match self {
            Rate::Dsss1 => -94.0,
            Rate::Ofdm6 => -88.0,
            Rate::Ofdm12 => -85.0,
            Rate::Ofdm24 => -80.0,
        }
    }

    /// The rate ladder a link adapts on, most robust first.
    pub const LADDER: [Rate; 4] = [Rate::Dsss1, Rate::Ofdm6, Rate::Ofdm12, Rate::Ofdm24];

    pub fn mbps(self) -> f64 {
        match self {
            Rate::Dsss1 => 1.0,
            Rate::Ofdm6 => 6.0,
            Rate::Ofdm12 => 12.0,
            Rate::Ofdm24 => 24.0,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct RadioModel {
    pub rate: Rate,
    pub tx_power_dbm: f64,
    /// Path loss at 1 m and the exponent (indoor, line of sight with people: ~2.5–3).
    pub pl_1m_db: f64,
    pub exponent: f64,
    /// A frame survives an overlapping one at least this much weaker.
    pub capture_db: f64,
    pub cca_dbm: f64,
    pub difs_us: i64,
    pub slot_us: i64,
    pub cw: u32,
    /// From the end of a frame to the receiver's host seeing it.
    pub latency_us: i64,
    /// RX timestamp jitter (± µs).
    pub jitter_us: i64,
    /// Frames a node's TX queue holds (back-pressure beyond).
    pub queue: usize,
    /// Per-node rate adaptation (Q12): each node starts at the most robust rate and moves
    /// along [`Rate::LADDER`] on its neighbours' delivery. Off: everyone sends at `rate`.
    pub adaptive: bool,
    /// People walking between fixtures: links get 12 dB of shadowing for 1–3 s at random.
    pub walking: bool,
}

impl Default for RadioModel {
    fn default() -> Self {
        RadioModel {
            // 6 Mb/s OFDM: the sweep's airtime result (design §10.6); DSSS stays available.
            rate: Rate::Ofdm6,
            tx_power_dbm: 15.0,
            pl_1m_db: 40.0,
            exponent: 3.0,
            capture_db: 10.0,
            // DSSS carrier sense detects a preamble close to sensitivity (−82 dBm is the
            // OFDM figure; with it far nodes stay hidden and collide far more than real ones).
            cca_dbm: -90.0,
            difs_us: 50,
            slot_us: 20,
            cw: 31,
            latency_us: 200,
            jitter_us: 5,
            queue: 16,
            adaptive: false,
            walking: false,
        }
    }
}

/// Where a node is and what its hardware is like.
#[derive(Clone, Copy, Debug)]
pub struct Placement {
    pub x_m: f64,
    pub y_m: f64,
    /// Loss through this node's enclosure, each way (§4.5).
    pub enclosure_db: f64,
    pub clock_offset_us: i64,
    pub clock_ppm: f64,
    pub class: Class,
    /// Extra latency from queueing a frame to it reaching the air (a Pi's radio path), plus
    /// a random part up to `tx_jitter_us`.
    pub tx_latency_us: i64,
    pub tx_jitter_us: i64,
    /// The most frames per second this radio path sends (0: no limit).
    pub max_fps: u32,
    /// Extra loss on everything this node sends (a radio path's own losses).
    pub tx_loss: f64,
}

impl Placement {
    pub fn at(x_m: f64, y_m: f64) -> Placement {
        Placement { x_m, y_m, enclosure_db: 0.0, clock_offset_us: 0, clock_ppm: 0.0, class: Class::C6, tx_latency_us: 0, tx_jitter_us: 0, max_fps: 0, tx_loss: 0.0 }
    }

    /// A Pi on its built-in radio (Broadcom, firmware passthrough of Public Action frames),
    /// as measured by the Pi transport work: ~14 ms median / 54 ms p99 unicast RTT (so ~7 ms
    /// median one way, up to ~27 ms), ~94 % per-hop broadcast delivery, ≤ ~320 frames/s.
    pub fn pi_radio(mut self) -> Placement {
        self.tx_latency_us = 5_000;
        self.tx_jitter_us = 22_000;
        self.max_fps = 320;
        self.tx_loss = 0.06;
        self
    }
}

/// A custodian's deep relay store (design §10.6): on a P4 it lives in P4 RAM, reached over
/// the C6↔P4 SDIO link (a fixed latency plus bytes at the link rate per transfer); on a Pi
/// in its own RAM.
pub struct SimStore {
    q: VecDeque<(i64, Relay<P>)>,
    pub cap: usize,
    /// Per-transfer latency and throughput of the link to the store.
    pub link_us: i64,
    pub link_bytes_per_us: f64,
    pub peak: usize,
    pub pushed: u64,
    pub dropped: u64,
}

impl SimStore {
    /// A P4's store: 256 relays (~60 KB of P4 RAM), SDIO at ~100 µs + 20 MB/s per transfer.
    pub fn p4() -> SimStore {
        SimStore { q: VecDeque::new(), cap: 256, link_us: 100, link_bytes_per_us: 20.0, peak: 0, pushed: 0, dropped: 0 }
    }
    /// A Pi's store: effectively unbounded, in its own RAM.
    pub fn pi() -> SimStore {
        SimStore { q: VecDeque::new(), cap: 4096, link_us: 0, link_bytes_per_us: f64::INFINITY, peak: 0, pushed: 0, dropped: 0 }
    }
}

impl CustodianStore<P> for SimStore {
    fn push(&mut self, now_us: i64, r: Relay<P>) -> bool {
        if self.q.len() >= self.cap {
            self.dropped += 1;
            return false;
        }
        // Both directions cross the link; charge it on the way in.
        let cost = self.link_us + (r.packet.len as f64 / self.link_bytes_per_us) as i64;
        self.q.push_back((now_us + 2 * cost, r));
        self.pushed += 1;
        self.peak = self.peak.max(self.q.len());
        true
    }
    fn pop(&mut self, now_us: i64) -> Option<Relay<P>> {
        if self.q.front().is_some_and(|(t, _)| *t <= now_us) {
            return self.q.pop_front().map(|(_, r)| r);
        }
        None
    }
    fn len(&self) -> usize {
        self.q.len()
    }
}

/// One frame on the air, as a sniffer saw it.
#[derive(Clone, Debug)]
pub struct Sniffed {
    pub from: usize,
    pub start_us: i64,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AirStats {
    pub frames: u64,
    pub receptions: u64,
    pub collided: u64,
    pub lost: u64,
    pub half_duplex: u64,
    pub too_weak: u64,
    pub deferrals: u64,
    pub queue_full: u64,
    pub airtime_us: i64,
}

struct Tx {
    from: usize,
    start: i64,
    end: i64,
    bytes: Vec<u8>,
    dst: Option<NodeId>,
    rate: Rate,
    /// Sent by the firmware's backhaul ([`real_radio`]): `bytes` is the whole 802.11 frame.
    real: bool,
}

/// A node's broadcast rate controller (Q12; design §4.6). Its feedback is its neighbours'
/// reception of its frames (on hardware: per-neighbour heard counts in their adverts and the
/// MAC ACKs of unicasts): the share of its frames that its *solid* neighbours (reached with a
/// 10 dB margin at the most robust rate) still receive. Marginal neighbours are left to
/// relays: holding the whole mesh at 1 Mb/s for them costs more airtime than it saves.
/// A neighbour is *solid* when the most robust rate reaches it with this margin.
pub const SOLID_MARGIN_DB: f64 = 10.0;

#[derive(Clone, Copy, Debug, Default)]
pub struct RateCtl {
    pub ix: usize,
    expected: u32,
    got: u32,
    good: u32,
    holdoff: u32,
    wait: u32,
    window_end: i64,
    pub changes: u32,
    pub time_at: [i64; 4],
    last_change: i64,
    /// Air time this node sensed busy in the window (its CCA busy counter on hardware).
    busy_us: i64,
}

struct Station {
    place: Placement,
    id: NodeId,
    online: bool,
    /// (frame, link destination, a time beacon whose completion is stamped).
    queue: VecDeque<(Vec<u8>, Option<NodeId>, bool)>,
    /// When the head of the queue next tries the medium.
    attempt_us: Option<i64>,
    /// The last time beacon's completion on this node's clock (M4), until taken.
    stamp: Option<TxStamp>,
    rx: VecDeque<(i64, Vec<u8>, RxMeta)>,
    /// With the firmware's backhaul ([`real_radio`]): the frame it armed, and those it heard.
    armed: Option<real_radio::Armed>,
    heard: Vec<real_radio::Heard>,
    hold_until: i64,
    last_tx_us: Option<i64>,
    ctl: RateCtl,
    /// The 802.11 channel the radio is on (0: every channel, the default single-channel
    /// world). A frame reaches only stations on its sender's channel.
    chan: u8,
}

struct Medium {
    m: RadioModel,
    st: Vec<Station>,
    /// Extra loss per (from, to); None = no link at all.
    extra: Vec<Vec<Option<f64>>>,
    loss: Vec<Vec<f64>>,
    /// Stations that stamp every frame they receive this much late (µs): one late direction.
    late: Vec<i64>,
    air: Vec<Tx>,
    /// Shadowing (dB, until) per link while people walk.
    shadow: Vec<Vec<(f64, i64)>>,
    next_walk: i64,
    now: i64,
    rng: u64,
    stats: AirStats,
    sniffer: Vec<Sniffed>,
}

impl Medium {
    fn rand(&mut self) -> f64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        (self.rng >> 11) as f64 / (1u64 << 53) as f64
    }

    fn rssi(&self, from: usize, to: usize) -> Option<f64> {
        let mut extra = self.extra[from][to]?;
        if let Some(&(db, until)) = self.shadow.get(from).and_then(|r| r.get(to)) {
            if self.now < until {
                extra += db;
            }
        }
        let (a, b) = (&self.st[from].place, &self.st[to].place);
        let d = ((a.x_m - b.x_m).powi(2) + (a.y_m - b.y_m).powi(2)).sqrt().max(0.1);
        let pl = self.m.pl_1m_db + 10.0 * self.m.exponent * d.log10() + a.enclosure_db + b.enclosure_db + extra;
        Some(self.m.tx_power_dbm - pl)
    }

    /// Carrier sense: a preamble is detected a little above its rate's sensitivity.
    fn cca(&self, rate: Rate) -> f64 {
        self.m.cca_dbm.max(rate.sensitivity_dbm() + 2.0)
    }

    fn rate_of(&self, i: usize) -> Rate {
        if self.m.adaptive {
            Rate::LADDER[self.st[i].ctl.ix]
        } else {
            self.m.rate
        }
    }

    fn rssi_clear(&self, from: usize, to: usize) -> f64 {
        let (a, b) = (&self.st[from].place, &self.st[to].place);
        let d = ((a.x_m - b.x_m).powi(2) + (a.y_m - b.y_m).powi(2)).sqrt().max(0.1);
        self.m.tx_power_dbm - (self.m.pl_1m_db + 10.0 * self.m.exponent * d.log10() + a.enclosure_db + b.enclosure_db + self.extra[from][to].unwrap_or(0.0))
    }

    /// One rate window closes. On a busy channel (> 50 % sensed busy) poor delivery means
    /// collisions: step up. Otherwise step down below 80 %, up after two windows at ≥ 90 %; a
    /// probe that fails holds the rate down for twice as long next time.
    fn adapt(&mut self, i: usize) {
        let now = self.now;
        let c = &mut self.st[i].ctl;
        c.time_at[c.ix] += now - c.last_change.max(c.window_end - 1_000_000);
        if c.expected < 10 {
            c.window_end = now + 1_000_000;
            return;
        }
        let ratio = c.got as f64 / c.expected as f64;
        let busy = c.busy_us as f64 / 1e6;
        c.busy_us = 0;
        let before = c.ix;
        if busy > 0.5 && ratio < 0.90 && c.ix + 1 < Rate::LADDER.len() {
            // Losses on a busy channel are collisions, not range: shorter frames help.
            c.ix += 1;
            c.good = 0;
        } else if ratio < 0.80 && c.ix > 0 {
            c.ix -= 1;
            c.holdoff = (c.holdoff.max(1) * 2).min(32);
            c.wait = c.holdoff;
            c.good = 0;
        } else if ratio >= 0.90 {
            c.good += 1;
            if c.wait > 0 {
                c.wait -= 1;
            } else if c.good >= 2 && c.ix + 1 < Rate::LADDER.len() {
                c.ix += 1;
                c.good = 0;
            }
        } else {
            c.good = 0;
        }
        if c.ix != before {
            c.changes += 1;
        }
        c.last_change = now;
        c.expected = 0;
        c.got = 0;
        c.window_end = now + 1_000_000;
    }

    fn local(&self, i: usize, g: i64) -> i64 {
        let p = &self.st[i].place;
        g + p.clock_offset_us + (g as f64 * p.clock_ppm / 1e6) as i64
    }

    /// When `i` senses the medium busy until (None: idle at `t`).
    fn busy_until(&self, i: usize, t: i64) -> Option<i64> {
        self.air
            .iter()
            .filter(|x| x.start <= t && x.end > t)
            .filter(|x| x.from == i || self.rssi(x.from, i).is_some_and(|r| r >= self.cca(x.rate)))
            .map(|x| x.end)
            .max()
    }

    fn backoff(&mut self) -> i64 {
        let slots = (self.rand() * (self.m.cw + 1) as f64) as i64;
        self.m.difs_us + slots * self.m.slot_us
    }

    // `to` indexes the stations and the per-station flags together.
    #[allow(clippy::needless_range_loop)]
    /// Both radios on one channel (0 = any).
    fn same_chan(&self, a: usize, b: usize) -> bool {
        let (x, y) = (self.st[a].chan, self.st[b].chan);
        x == 0 || y == 0 || x == y
    }

    fn deliver(&mut self, tx_i: usize) {
        let (from, start, end) = (self.air[tx_i].from, self.air[tx_i].start, self.air[tx_i].end);
        let rate = self.air[tx_i].rate;
        let robust: Vec<bool> = (0..self.st.len()).map(|j| j != from && self.st[j].online && self.same_chan(from, j) && self.extra[from][j].is_some() && self.rssi_clear(from, j) >= Rate::Dsss1.sensitivity_dbm() + SOLID_MARGIN_DB).collect();
        let n_robust = robust.iter().filter(|&&b| b).count() as u32;
        if self.air[tx_i].dst.is_none() {
            self.st[from].ctl.expected += n_robust;
        }
        let air = end - start;
        for j in 0..self.st.len() {
            if j != from && self.rssi(from, j).is_some_and(|r| r >= self.cca(rate)) {
                self.st[j].ctl.busy_us += air;
            }
        }
        let mut got_robust = 0u32;
        for to in 0..self.st.len() {
            if to == from || !self.st[to].online || !self.same_chan(from, to) {
                continue;
            }
            let Some(rssi) = self.rssi(from, to) else { continue };
            if rssi < rate.sensitivity_dbm() {
                self.stats.too_weak += 1;
                continue;
            }
            if let Some(d) = self.air[tx_i].dst {
                if self.st[to].id != d {
                    continue;
                }
            }
            // Half duplex: `to` transmitted during this frame.
            if self.air.iter().any(|x| x.from == to && x.start < end && x.end > start) {
                self.stats.half_duplex += 1;
                continue;
            }
            let collided = self.air.iter().enumerate().any(|(j, x)| {
                j != tx_i && x.from != to && x.start < end && x.end > start && self.rssi(x.from, to).is_some_and(|r| r > rssi - self.m.capture_db)
            });
            if collided {
                self.stats.collided += 1;
                continue;
            }
            let tx_loss = self.st[from].place.tx_loss;
            if self.rand() < self.loss[from][to] || (tx_loss > 0.0 && self.rand() < tx_loss) {
                self.stats.lost += 1;
                continue;
            }
            self.stats.receptions += 1;
            if self.air[tx_i].real {
                let jitter = ((self.rand() * 2.0 - 1.0) * self.m.jitter_us as f64) as i64;
                let x = &self.air[tx_i];
                let h = real_radio::Heard { bytes: x.bytes.clone(), rssi: rssi.round().clamp(-128.0, 0.0) as i8, rate, rx_us: self.local(to, start) + jitter + self.late[to] };
                let mac = real_radio::mac_of(self.st[to].id);
                self.st[to].heard.push(h);
                // The MAC confirms a frame for it at once, whatever becomes of it later; the
                // ACK crosses the same lossy link.
                if self.st[from].armed.as_ref().is_some_and(|a| a.to == Some(mac)) && self.rand() >= self.loss[to][from] {
                    self.st[from].armed.as_mut().unwrap().acked = true;
                }
                continue;
            }
            if robust[to] {
                got_robust += 1;
            }
            let jitter = ((self.rand() * 2.0 - 1.0) * self.m.jitter_us as f64) as i64;
            let at = end + self.m.latency_us;
            let mut src_mac = [0x02, 0x5c, 0, 0, 0, 0];
            src_mac[4..].copy_from_slice(&self.st[from].id.to_be_bytes());
            let meta = RxMeta {
                len: self.air[tx_i].bytes.len(),
                rssi_dbm: rssi.round().clamp(-128.0, 0.0) as i8,
                // The 802.11 RX vector's stamp: the start of the frame, not its end.
                rx_us: self.local(to, start) + jitter + self.late[to],
                air_us: air as u16,
                src_mac,
                backhaul: BackhaulId(0),
            };
            let bytes = self.air[tx_i].bytes.clone();
            self.st[to].rx.push_back((at, bytes, meta));
        }
        if self.air[tx_i].dst.is_none() {
            self.st[from].ctl.got += got_robust;
        }
    }

    /// Run the channel up to global time `to`.
    fn advance(&mut self, to: i64) {
        loop {
            // The next event: a frame ending, or a station's attempt.
            let next_end = self.air.iter().map(|x| x.end).filter(|&e| e > self.now).min();
            let next_try = self.st.iter().filter(|s| s.online).filter_map(|s| s.attempt_us).min();
            let t = match (next_end, next_try) {
                (Some(a), Some(b)) => a.min(b),
                (a, b) => match a.or(b) {
                    Some(t) => t,
                    None => break,
                },
            };
            if t > to {
                break;
            }
            self.now = t.max(self.now);
            self.housekeeping();
            // Frames ending now are delivered.
            for i in 0..self.air.len() {
                if self.air[i].end == self.now {
                    self.deliver(i);
                }
            }
            // Stations whose attempt is due: transmit if idle, else defer.
            for i in 0..self.st.len() {
                if !self.st[i].online || self.st[i].attempt_us != Some(self.now) {
                    continue;
                }
                if let Some(busy) = self.busy_until(i, self.now) {
                    self.stats.deferrals += 1;
                    let b = self.backoff();
                    self.st[i].attempt_us = Some(busy + b);
                    continue;
                }
                let Some((bytes, dst, stamp)) = self.st[i].queue.pop_front() else {
                    self.st[i].attempt_us = None;
                    continue;
                };
                let real = self.st[i].armed.as_ref().map(|a| a.rate);
                let rate = real.unwrap_or_else(|| self.rate_of(i));
                // (A whole frame has its header in it.)
                let air = rate.airtime_us(bytes.len() - if real.is_some() { ledmapper_netstack::p2p::OVERHEAD } else { 0 });
                if let Some(a) = self.st[i].armed.as_mut() {
                    a.end = Some(self.now + air);
                }
                self.stats.frames += 1;
                self.stats.airtime_us += air;
                if stamp {
                    // The firmware's two-step stamp: the completion seen by a poll up to
                    // 30 µs after the frame ends, reported as the bracket's midpoint.
                    let end = self.local(i, self.now + air);
                    let poll = (self.rand() * 30.0) as i64;
                    self.st[i].stamp = Some(TxStamp { armed_us: self.local(i, self.now), done_us: end + poll / 2, err_us: 15, air_us: air as u16 });
                }
                self.sniffer.push(Sniffed { from: i, start_us: self.now, bytes: bytes.clone() });
                self.air.push(Tx { from: i, start: self.now, end: self.now + air, bytes, dst, rate, real: real.is_some() });
                self.st[i].last_tx_us = Some(self.now);
                let b = self.backoff();
                let p = self.st[i].place;
                let gap = if p.max_fps > 0 { 1_000_000 / p.max_fps as i64 } else { 0 };
                self.st[i].attempt_us = if self.st[i].queue.is_empty() { None } else { Some(self.now + (air + b).max(gap)) };
            }
            // Forget frames that can no longer overlap anything new.
            let horizon = self.now - 20_000;
            self.air.retain(|x| x.end > horizon);
        }
        self.now = to.max(self.now);
        self.housekeeping();
    }

    /// Rate windows and walking people.
    fn housekeeping(&mut self) {
        if self.m.adaptive {
            for i in 0..self.st.len() {
                if self.st[i].ctl.window_end == 0 {
                    self.st[i].ctl.window_end = self.now + 1_000_000;
                    self.st[i].ctl.last_change = self.now;
                }
                if self.now >= self.st[i].ctl.window_end {
                    self.adapt(i);
                }
            }
        }
        if self.m.walking && self.now >= self.next_walk {
            self.next_walk = self.now + 500_000;
            let n = self.st.len();
            for a in 0..n {
                for b in a + 1..n {
                    if self.rand() < 0.03 {
                        let until = self.now + 1_000_000 + (self.rand() * 2e6) as i64;
                        self.shadow[a][b] = (12.0, until);
                        self.shadow[b][a] = (12.0, until);
                    }
                }
            }
        }
    }
}

/// The shared channel. Cheap to clone (a handle).
#[derive(Clone)]
pub struct Air(Rc<RefCell<Medium>>);

impl Air {
    pub fn new(m: RadioModel, seed: u64) -> Air {
        Air(Rc::new(RefCell::new(Medium {
            m,
            st: Vec::new(),
            extra: Vec::new(),
            loss: Vec::new(),
            late: Vec::new(),
            air: Vec::new(),
            shadow: Vec::new(),
            next_walk: 0,
            now: 0,
            rng: seed | 1,
            stats: AirStats::default(),
            sniffer: Vec::new(),
        })))
    }

    fn add(&self, id: NodeId, place: Placement) -> usize {
        let mut m = self.0.borrow_mut();
        let i = m.st.len();
        m.st.push(Station { place, id, online: false, queue: VecDeque::new(), attempt_us: None, stamp: None, rx: VecDeque::new(), armed: None, heard: Vec::new(), hold_until: 0, last_tx_us: None, ctl: RateCtl::default(), chan: 0 });
        for row in m.shadow.iter_mut() {
            row.push((0.0, 0));
        }
        let n = i + 1;
        m.shadow.push(vec![(0.0, 0); n]);
        for row in m.extra.iter_mut() {
            row.push(Some(0.0));
        }
        for row in m.loss.iter_mut() {
            row.push(0.0);
        }
        m.extra.push(vec![Some(0.0); n]);
        m.loss.push(vec![0.0; n]);
        m.late.push(0);
        i
    }

    /// Extra attenuation on a link, both ways (None: they cannot hear each other).
    pub fn link(&self, a: usize, b: usize, extra_db: Option<f64>) {
        let mut m = self.0.borrow_mut();
        m.extra[a][b] = extra_db;
        m.extra[b][a] = extra_db;
    }

    /// `to` stamps every frame it receives `us` late.
    pub fn stamps_late(&self, to: usize, us: i64) {
        self.0.borrow_mut().late[to] = us;
    }

    /// Random loss on a link, both ways.
    pub fn link_loss(&self, a: usize, b: usize, p: f64) {
        let mut m = self.0.borrow_mut();
        m.loss[a][b] = p;
        m.loss[b][a] = p;
    }

    /// Random loss from `from` to `to` only (an asymmetric link).
    pub fn link_loss_oneway(&self, from: usize, to: usize, p: f64) {
        self.0.borrow_mut().loss[from][to] = p;
    }

    /// Tune station `i`'s radio to `ch` (0: hears every channel).
    pub fn set_chan(&self, i: usize, ch: u8) {
        self.0.borrow_mut().st[i].chan = ch;
    }

    /// The channel station `i`'s radio is on.
    pub fn chan(&self, i: usize) -> u8 {
        self.0.borrow().st[i].chan
    }

    /// Random loss on every link.
    pub fn set_loss(&self, p: f64) {
        let mut m = self.0.borrow_mut();
        for row in m.loss.iter_mut() {
            row.fill(p);
        }
    }

    /// Each node's rate controller (adaptive runs).
    pub fn rate_ctl(&self, i: usize) -> RateCtl {
        self.0.borrow().st[i].ctl
    }

    pub fn rssi(&self, a: usize, b: usize) -> Option<f64> {
        self.0.borrow().rssi(a, b)
    }

    pub fn stats(&self) -> AirStats {
        self.0.borrow().stats
    }

    pub fn now(&self) -> i64 {
        self.0.borrow().now
    }

    pub fn sniffed(&self) -> Vec<Sniffed> {
        self.0.borrow().sniffer.clone()
    }

    /// The sniffed frames after the first `n`.
    pub fn sniffed_from(&self, n: usize) -> Vec<Sniffed> {
        self.0.borrow().sniffer[n..].to_vec()
    }

    /// Put a captured frame back on the air from station `from` (a replay attacker there).
    pub fn inject(&self, from: usize, bytes: Vec<u8>) {
        let mut m = self.0.borrow_mut();
        let now = m.now;
        m.st[from].queue.push_back((bytes, None, false));
        if m.st[from].attempt_us.is_none() {
            m.st[from].attempt_us = Some(now);
        }
    }
}

/// A node's end of the [`Air`].
pub struct SimPort {
    air: Air,
    index: usize,
    /// The firmware's backhaul instead of the plain port ([`World::real_radio`]).
    pub wifi: Option<Box<WifiP2p>>,
    /// Frames the mesh took from `wifi`.
    pub taken: u32,
}

impl Backhaul for SimPort {
    fn mtu(&self) -> usize {
        MTU
    }

    fn send(&mut self, frame: &[u8], dst: Option<NodeId>) -> Result<(), Busy> {
        self.send_class(frame, dst, TxClass::Data)
    }

    fn take_tx_stamp(&mut self) -> Option<TxStamp> {
        if let Some(w) = &mut self.wifi {
            return w.take_tx_stamp();
        }
        self.air.0.borrow_mut().st[self.index].stamp.take()
    }

    fn send_class(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass) -> Result<(), Busy> {
        if let Some(w) = &mut self.wifi {
            return w.send_class(frame, dst, class);
        }
        assert!(frame.len() <= MTU, "frame of {} bytes over the MTU", frame.len());
        let mut m = self.air.0.borrow_mut();
        let (qmax, now, i) = (m.m.queue, m.now, self.index);
        if m.st[i].queue.len() >= qmax {
            m.stats.queue_full += 1;
            return Err(Busy);
        }
        m.st[i].queue.push_back((frame.to_vec(), dst, class == TxClass::Time));
        if m.st[i].attempt_us.is_none() {
            let b = m.backoff();
            let p = m.st[i].place;
            // Skewed jitter: mostly near the median, sometimes up to the p99.
            let r = m.rand();
            let lat = p.tx_latency_us + (r * r * r * p.tx_jitter_us as f64) as i64;
            let gap = if p.max_fps > 0 { 1_000_000 / p.max_fps as i64 } else { 0 };
            let earliest = m.st[i].last_tx_us.map_or(now, |t| (t + gap).max(now));
            m.st[self.index].attempt_us = Some(earliest + lat + b);
        }
        Ok(())
    }

    fn recv(&mut self, buf: &mut [u8]) -> Option<RxMeta> {
        if let Some(w) = &mut self.wifi {
            let m = w.recv(buf);
            self.taken += m.is_some() as u32;
            return m;
        }
        let mut m = self.air.0.borrow_mut();
        let now = m.now;
        let s = &mut m.st[self.index];
        if s.rx.front().is_none_or(|(at, _, _)| *at > now) {
            return None;
        }
        let (_, bytes, meta) = s.rx.pop_front()?;
        let n = bytes.len().min(buf.len());
        buf[..n].copy_from_slice(&bytes[..n]);
        Some(RxMeta { len: n, ..meta })
    }

    fn may_send(&self, now_us: i64) -> bool {
        if let Some(w) = &self.wifi {
            return w.may_send(now_us);
        }
        let m = self.air.0.borrow();
        m.st[self.index].queue.len() < m.m.queue
    }

    fn links(&self, now_us: i64, out: &mut [splanc_mesh::topo::Link]) -> usize {
        self.wifi.as_ref().map_or(0, |w| w.links(now_us, out))
    }

    fn opened(&mut self, now_us: i64, meta: &RxMeta, src: NodeId) {
        if let Some(w) = &mut self.wifi {
            w.opened(now_us, meta, src);
        }
    }

    fn peer_away(&mut self, now_us: i64, node: NodeId) {
        if let Some(w) = &mut self.wifi {
            w.peer_away(now_us, node);
        }
    }

    fn set_readable(&mut self, r: splanc_mesh::backhaul::Readable) {
        if let Some(w) = &mut self.wifi {
            w.set_readable(r);
        }
    }

    fn set_mesh(&mut self, mesh_id: Option<u32>) {
        if let Some(w) = &mut self.wifi {
            w.set_mesh(mesh_id);
        }
    }
}

impl LegHost for SimPort {
    fn inject_rx(&mut self, meta: RxMeta, payload: &[u8], keep_free: usize) -> bool {
        if let Some(w) = &mut self.wifi {
            return w.inject_rx(meta, payload, keep_free);
        }
        let mut m = self.air.0.borrow_mut();
        let now = m.now;
        m.st[self.index].rx.push_back((now, payload.to_vec(), meta));
        true
    }
    fn own_mac(&self) -> [u8; 6] {
        let id = self.air.0.borrow().st[self.index].id;
        let mut mac = [0x02, 0x5c, 0, 0, 0, 0];
        mac[4..].copy_from_slice(&id.to_be_bytes());
        mac
    }
    fn clock_us(&self) -> i64 {
        if let Some(w) = &self.wifi {
            return w.clock_us();
        }
        0
    }
    /// Whether `node` is on the air within this device's hearing (the firmware: a neighbour
    /// heard recently), so a unicast to it needs no BLE link.
    fn reaches(&self, node: NodeId, now_us: i64) -> bool {
        if let Some(w) = &self.wifi {
            return w.reaches(node, now_us);
        }
        let m = self.air.0.borrow();
        let Some(j) = m.st.iter().position(|s| s.id == node) else { return false };
        j != self.index && m.st[j].online && m.extra[j][self.index].is_some() && m.rssi(j, self.index).is_some_and(|r| r >= Rate::Dsss1.sensitivity_dbm())
    }
}

/// Flash for the firmware/blob updater.
pub struct RamFlash(Vec<u8>);

impl Flash for RamFlash {
    fn capacity(&self) -> u32 {
        self.0.len() as u32
    }
    fn erase(&mut self, o: u32, l: u32) -> bool {
        self.0[o as usize..(o + l) as usize].fill(0xFF);
        true
    }
    fn write(&mut self, o: u32, d: &[u8]) -> bool {
        self.0[o as usize..o as usize + d.len()].copy_from_slice(d);
        true
    }
    fn read(&mut self, o: u32, b: &mut [u8]) -> bool {
        b.copy_from_slice(&self.0[o as usize..o as usize + b.len()]);
        true
    }
}

/// An owned [`Event`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ev {
    Control { origin: NodeId, header: ControlHeader, inner: Vec<u8> },
    Packet { origin: NodeId, port: Port, body: Vec<u8>, admin: bool },
    Pending(PendingJoin),
    Joined { epoch: u8 },
    Rekeyed { epoch: u8 },
    StateChanged,
    PersistCounter(u64),
    SessionSynced { session: u32, gateway: NodeId },
    GrantRenewalDue { session: u32, not_after: u32 },
    ShowEpoch(splanc_mesh::meshtime::ShowEpoch),
    WallClock { gen: u32, origin: NodeId },
    Ejected,
    Scene { origin: NodeId, msg: SceneMsg },
    SceneFailed { origin: NodeId, op_id: u32, code: u16 },
    Blob(BlobDone),
    Fetched { op_id: u32, have: usize, of: usize },
    CatchUp { node: NodeId },
    DevLogRequest { origin: NodeId, req_id: u16, inner: Vec<u8> },
    DevLogAnswer { read: splanc_mesh::devlog::InFlight, msg: Vec<u8> },
    DevLogTimeout { read: splanc_mesh::devlog::InFlight },
}

impl From<Event<'_>> for Ev {
    fn from(e: Event<'_>) -> Ev {
        match e {
            Event::Control { origin, header, inner } => Ev::Control { origin, header, inner: inner.to_vec() },
            Event::Packet { origin, port, body, admin } => Ev::Packet { origin, port, body: body.to_vec(), admin },
            Event::Pending(p) => Ev::Pending(p),
            Event::Joined { epoch } => Ev::Joined { epoch },
            Event::Rekeyed { epoch } => Ev::Rekeyed { epoch },
            Event::StateChanged => Ev::StateChanged,
            Event::PersistCounter(m) => Ev::PersistCounter(m),
            Event::SessionSynced { session, gateway } => Ev::SessionSynced { session, gateway },
            Event::GrantRenewalDue { session, not_after } => Ev::GrantRenewalDue { session, not_after },
            Event::ShowEpoch(e) => Ev::ShowEpoch(e),
            Event::WallClock { gen, origin } => Ev::WallClock { gen, origin },
            Event::Ejected => Ev::Ejected,
            Event::Scene { origin, msg } => Ev::Scene { origin, msg },
            Event::SceneFailed { origin, op_id, code } => Ev::SceneFailed { origin, op_id, code },
            Event::Blob(d) => Ev::Blob(d),
            Event::Fetched { op_id, have, of } => Ev::Fetched { op_id, have, of },
            Event::CatchUp { node } => Ev::CatchUp { node },
            Event::DevLogRequest { origin, req_id, inner } => Ev::DevLogRequest { origin, req_id, inner: inner.to_vec() },
            Event::DevLogAnswer { read, msg } => Ev::DevLogAnswer { read, msg: msg.to_vec() },
            Event::DevLogTimeout { read } => Ev::DevLogTimeout { read },
            #[allow(unreachable_patterns)]
            _ => Ev::StateChanged,
        }
    }
}

/// A device's blobs (M6): complete ones it can serve and apply, and the one it receives.
#[derive(Default)]
pub struct SimBlobs {
    pub held: Vec<(Hash, Vec<u8>)>,
    pub rx: Option<(Hash, Vec<u8>)>,
    /// The most bytes it ever held at once (complete + receiving): the C6's heap cost.
    pub peak: usize,
}

impl SimBlobs {
    pub fn put(&mut self, b: &[u8]) -> (Hash, u16) {
        let h = sha256(b);
        if !self.held.iter().any(|(x, _)| *x == h) {
            self.held.push((h, b.to_vec()));
        }
        (h, b.len() as u16)
    }

    pub fn get(&self, h: &Hash) -> Option<&[u8]> {
        self.held.iter().find(|(x, _)| x == h).map(|(_, b)| b.as_slice())
    }

    fn note_peak(&mut self) {
        let n = self.held.iter().map(|(_, b)| b.len()).sum::<usize>() + self.rx.as_ref().map_or(0, |(_, b)| b.len());
        self.peak = self.peak.max(n);
    }
}

impl BlobStore for SimBlobs {
    fn find(&mut self, id: &BlobId) -> Option<&[u8]> {
        self.held.iter().find(|(h, _)| id_of(h) == *id).map(|(_, b)| b.as_slice())
    }
    fn has(&mut self, hash: &Hash, size: usize) -> bool {
        self.held.iter().any(|(h, b)| h == hash && b.len() == size)
    }
    fn begin(&mut self, hash: &Hash, size: usize) -> bool {
        self.rx = Some((*hash, vec![0; size]));
        self.note_peak();
        true
    }
    fn rx(&mut self) -> Option<&mut [u8]> {
        self.rx.as_mut().map(|(_, b)| b.as_mut_slice())
    }
    fn finish(&mut self, hash: &Hash, ok: bool) {
        if let Some((h, b)) = self.rx.take() {
            if ok && h == *hash {
                self.held.push((h, b));
            }
        }
    }
}

/// What a simulated player did with a scene (M6): the blobs it applied, and when, on the
/// show clock (mesh ms: the time base every member follows).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    /// Global µs it was handed over (blobs all held).
    pub at: i64,
    /// The mesh ms it took effect (`apply_at`, or the mesh ms it was handed over if late or NOW).
    pub mesh_ms: i64,
    pub late: bool,
    pub blobs: Vec<Hash>,
    /// Catch-up blobs equal to what the player showed already (not reloaded).
    pub skipped: usize,
    pub op_id: u32,
}

/// The roster a simulated gateway can hold (64: a large mesh's every member).
pub const ROSTER: usize = 64;

pub type Stack = MeshStack<WithBle<SimPort>, P, HostKey, TestRng, ROSTER>;

pub struct SimNode {
    pub stack: Stack,
    pub flash: RamFlash,
    /// (global µs, event).
    pub events: Vec<(i64, Ev)>,
    pub index: usize,
    pub id: NodeId,
    pub store: Option<SimStore>,
    /// What the device would have persisted: the counter mark and the mesh state.
    pub counter_mark: u64,
    pub saved: Option<MeshState>,
    /// Effect sharing (M6): the device's blobs, what its player applied, the effect it shows,
    /// and (a gateway) the scene a catch-up sends.
    pub blobs: SimBlobs,
    pub applied: Vec<Applied>,
    pub showing: Option<Hash>,
    pub scene: Vec<(Hash, u16)>,
    /// LED groups (docs/design/led-groups.md §5.2): this fixture's groups hash, and the group
    /// modules its player accepted, as (import hash, groups hash) — the firmware's /lfs/gm.
    pub groups_hash: u32,
    pub modules: Vec<(u32, u32)>,
    /// The channel this device's radio is on when it does not camp (an AP's, set by a
    /// scenario; 0: every channel). A camped member (design §18) tunes itself.
    pub radio_ch: u8,
    /// As a lamp of 1.19.5 or older for the search (§18.5): no contact told, never looks around.
    pub old: bool,
    /// It announces the group's last change (firmware from "a lamp that missed a change").
    pub looks: bool,
    /// Its player can't show what it is sent (every scene fails): it stays behind.
    pub stuck: bool,
    /// Milliseconds from the end of one pass of its main loop to the next
    /// ([`World::like_boards`]). On a C6 it grows with the LEDs it drives.
    pub pass_ms: i64,
    /// What each frame it takes in adds to that pass (µs): opening it, and the mesh's work.
    pub frame_us: i64,
    /// Its next pass, and from when until when this one sends ([`real_radio`]; global time).
    next_pass: i64,
    pump_from: i64,
    pump_until: i64,
}

/// A group effect's id in the simulator.
pub fn look_id(h: &Hash) -> [u8; 8] {
    let mut id = [0u8; 8];
    id.copy_from_slice(&h[..8]);
    id[7] &= 0x7f;
    id
}

impl SimNode {
    pub fn controls(&self) -> Vec<(i64, NodeId, u32, Vec<u8>)> {
        self.events
            .iter()
            .filter_map(|(t, e)| match e {
                Ev::Control { origin, header, inner } => Some((*t, *origin, header.op_id, inner.clone())),
                _ => None,
            })
            .collect()
    }

    pub fn pending(&self) -> Vec<PendingJoin> {
        self.events.iter().filter_map(|(_, e)| if let Ev::Pending(p) = e { Some(*p) } else { None }).collect()
    }

    pub fn class(&self) -> Class {
        self.stack.class()
    }

    /// How a core with import hash `import_hash` links here (the player's FxLinkState): 1 OK
    /// with a stored module for it, 2 NO_MODULE without (every group empty).
    pub fn link_state(&self, import_hash: u32) -> u8 {
        if self.modules.iter().any(|&(ih, gh)| ih == import_hash && (gh == 0 || gh == self.groups_hash)) {
            1
        } else {
            2
        }
    }

    pub fn synced(&self, session: u32) -> bool {
        self.stack.sessions.get(session).is_some_and(|s| s.floor.is_some())
    }
}

/// The firmware/blob signing key of simulated images (the swarm's manifest key).
pub const FW_SECRET: [u8; 32] = [6; 32];

/// The simulated world: a channel and the devices on it.
pub struct World {
    pub air: Air,
    pub nodes: Vec<SimNode>,
    scratch: Vec<u8>,
    pub tick_us: i64,
    now: i64,
    /// Capacity-aware relaying on (off: the uniform-small-queue baseline).
    pub capacity_aware: bool,
    pub hop_limit: u8,
    pub adaptive_hops: bool,
    /// Each device's flash for images (80 KiB; the 1.5 MB firmware runs raise it).
    pub flash_bytes: usize,
    /// How long the app's grants last; with `auto_renew` the app signs a renewal (same
    /// session, `grant_ttl_s` more) when a gateway asks (Q11).
    pub grant_ttl_s: u32,
    pub auto_renew: bool,
    /// Renewals the app signed.
    pub renewals: u32,
    /// The app's admin signer (it holds the admin secret; fixtures never do).
    pub admin: AdminSigner,
    pub mesh_id: u32,
    pub ble: BleSim,
    real_radio: bool,
    /// A device whose main loop is held up elsewhere: it receives, but its mesh doesn't run.
    pub busy: Option<usize>,
}

/// The BLE side of the world (design §7): who hears whose adverts, and the links.
#[derive(Default)]
pub struct BleSim {
    /// Device pairs (by index) in BLE range, and the RSSI they hear each other at.
    pub range: std::collections::HashMap<(usize, usize), i8>,
    /// Devices holding an app control session (they never link as central).
    pub session: Vec<bool>,
    /// Links up: (central, peripheral, connection-event phase µs).
    pub links: Vec<(usize, usize, i64)>,
    pending: Vec<(i64, usize, usize)>,
    /// Who is connecting, since when: as in the lamp's Bluetooth host, it goes on until the link
    /// is up or it is cancelled, refuses any other attempt, and the lamp does not advertise.
    pub connecting: std::collections::HashMap<usize, i64>,
    inflight: Vec<(i64, i64, usize, Vec<u8>)>,
    busy_until: Vec<i64>,
    /// Who asked for a BLE parent at the last plan (its beacon says so, and it scans).
    pub wants_parent: Vec<bool>,
    next_beacon: i64,
    next_plan: i64,
    rng: u64,
    /// Share of link frames lost (a weak link, a congested leg): the connection stays up.
    pub loss: f64,
    /// Until this sim time no frame crosses any link, the connections staying up (a lamp's
    /// loop stalled on a flash write or an update).
    pub mute_until: i64,
    /// Share of link frames that leave a connection event later than their time stamp says
    /// (Wi-Fi held the radio): the first estimates over a link are this coarse on the C6.
    pub late: f64,
    /// The most connection events in a row a packet misses, each with that chance.
    pub late_most: i64,
    pub interval_us: i64,
    /// Time beacons on their way: (when the sender hears it arrived, who).
    confirms: Vec<(i64, usize)>,
    pub stats: BleSimStats,
    /// Lasting links on in every lamp ([`World::lasting_links`]); off, as the firmware ships.
    pub lasting: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BleSimStats {
    pub beacons: u32,
    pub links_made: u32,
    pub links_refused: u32,
    pub links_closed: u32,
    pub frames: u32,
    pub bytes: u64,
    /// Link frames lost to [`BleSim::loss`] or [`BleSim::mute_until`].
    pub lost: u32,
}

/// The connection interval when idle, and the link's raw rate while busy (design §4: PR
/// #1156's transport, measured at 14 KB/s without DLE/2M and 23-25 KB/s with them; the
/// sim takes the low end). A link idle for an interval starts on the next connection
/// event; a busy one streams.
pub const BLE_INTERVAL_US: i64 = 50_000;
pub const BLE_RAW_BPS: i64 = 14_000;
/// The credit window: the sender queues at most this far ahead of the air.
pub const BLE_WINDOW_US: i64 = 50_000;

/// A device's BLE address in the sim (static random: top bits set).
pub fn ble_addr(i: usize) -> [u8; 6] {
    [0xC0, 0x5c, 0, 0, (i >> 8) as u8, i as u8]
}

/// One side of a link during a flush: each frame waits for the next connection event
/// after the side's earlier frames, then takes its bytes' time at the raw rate.
struct Frames {
    air: Air,
    index: usize,
    now: i64,
    phase: i64,
    busy_until: i64,
    out: Vec<(i64, i64, Vec<u8>)>,
    depart: Option<i64>,
    interval_us: i64,
    /// This flush's frames miss this many connection events ([`BleSim::late`]).
    missed: i64,
    /// When the last frame arrives, and when the last time beacon does.
    arrives: i64,
    beacon: std::cell::Cell<Option<i64>>,
}
impl BleTx for Frames {
    fn ready(&self) -> bool {
        self.busy_until - self.now < BLE_WINDOW_US
    }
    fn send(&mut self, f: &[u8]) -> bool {
        let start = if self.busy_until >= self.now { self.busy_until } else { self.now + (self.phase - self.now).rem_euclid(self.interval_us) };
        let done = start + f.len() as i64 * 1_000_000 / BLE_RAW_BPS + self.missed * self.interval_us;
        self.busy_until = done;
        self.arrives = done;
        self.depart = Some(self.air.0.borrow().local(self.index, start));
        // Stamped, like the firmware's, with the start of the event that brought it.
        self.out.push((done, start + self.missed * self.interval_us, f.to_vec()));
        true
    }
    fn departs_us(&self) -> Option<(i64, i64)> {
        self.depart.map(|t| (t, 30))
    }
    fn confirms(&self) -> Option<i64> {
        self.beacon.set(Some(self.arrives));
        Some(self.interval_us)
    }
}

impl BleSim {
    fn rssi(&self, a: usize, b: usize) -> Option<i8> {
        self.range.get(&(a.min(b), a.max(b))).copied()
    }
    fn rand(&mut self) -> u64 {
        self.rng ^= self.rng << 13;
        self.rng ^= self.rng >> 7;
        self.rng ^= self.rng << 17;
        self.rng
    }
    fn peer_of(&self, i: usize) -> Option<usize> {
        self.links.iter().find_map(|&(c, p, _)| if c == i { Some(p) } else if p == i { Some(c) } else { None })
    }
    fn phase_of(&self, i: usize) -> i64 {
        self.links.iter().find(|&&(c, p, _)| c == i || p == i).map_or(0, |l| l.2)
    }
}

impl World {
    /// Put devices `a` and `b` in BLE range of each other at `rssi` dBm.
    pub fn ble_range(&mut self, a: usize, b: usize, rssi: i8) {
        self.ble.range.insert((a.min(b), a.max(b)), rssi);
    }

    /// Whether `a` and `b` hold a BLE link.
    pub fn ble_linked(&self, a: usize, b: usize) -> bool {
        self.ble.links.iter().any(|&(c, p, _)| (c, p) == (a, b) || (c, p) == (b, a))
    }

    /// Drop `i`'s BLE link (out of range, a reset): both ends see it go down.
    pub fn ble_drop(&mut self, i: usize) {
        if let Some(j) = self.ble.peer_of(i) {
            self.ble.links.retain(|&(c, p, _)| c != i && p != i);
            self.ble.inflight.retain(|f| f.2 != i && f.2 != j);
            self.ble.stats.links_closed += 1;
            for k in [i, j] {
                let t = self.local(k);
                self.nodes[k].stack.node.backhaul.ble.link_down(t);
            }
        }
    }

    /// One tick of the BLE side: adverts (1 s), link planning (100 ms), link set-up, and
    /// the frames on each link.
    fn ble_step(&mut self) {
        let n = self.nodes.len();
        let now = self.now;
        let b = &mut self.ble;
        b.session.resize(n, false);
        b.busy_until.resize(n, 0);
        b.wants_parent.resize(n, false);
        let online: Vec<bool> = (0..n).map(|k| self.air.0.borrow().st[self.nodes[k].index].online).collect();
        // Adverts: every lamp's beacon reaches the devices in range (a 3 % scan hears a
        // 200 ms advert within a few seconds; once a second here).
        if now >= self.ble.next_beacon {
            self.ble.next_beacon = now + 1_000_000;
            for k in (0..n).filter(|&k| online[k]) {
                let local = self.local(k);
                let s = &self.nodes[k].stack;
                let in_mesh = s.membership.state.is_some();
                let invitable = if in_mesh { self.ble.wants_parent[k] } else { s.invite_rx.invitable(local) };
                let linkable = s.node.backhaul.ble.linkable();
                let beacon = s.beacon(in_mesh && self.ble.session[k], invitable, self.ble.session[k], linkable);
                for j in (0..n).filter(|&j| j != k && online[j]) {
                    if let Some(rssi) = self.ble.rssi(k, j) {
                        let lj = self.local(j);
                        self.nodes[j].stack.hear_beacon(lj, ble_addr(k), rssi, &beacon);
                        self.ble.stats.beacons += 1;
                    }
                }
            }
        }
        // Planning and the firmware's orders.
        if now >= self.ble.next_plan {
            self.ble.next_plan = now + 100_000;
            for k in (0..n).filter(|&k| online[k]) {
                let local = self.local(k);
                let session = self.ble.session[k];
                self.ble.wants_parent[k] = self.nodes[k].stack.plan_ble(local, session);
                while let Some(o) = self.nodes[k].stack.node.backhaul.ble.take_order() {
                    match o {
                        Order::Connect { .. } if self.ble.connecting.contains_key(&k) => {
                            self.ble.stats.links_refused += 1;
                            self.nodes[k].stack.node.backhaul.ble.link_down(local);
                        }
                        Order::Connect { addr, .. } => {
                            self.ble.connecting.insert(k, now);
                            let t = ((addr[4] as usize) << 8) | addr[5] as usize;
                            let ok = t < n && online[t] && self.ble.rssi(k, t).is_some() && self.nodes[t].stack.node.backhaul.ble.linkable() && self.ble.peer_of(t).is_none();
                            if ok {
                                self.ble.pending.push((now + 150_000, k, t));
                            } else {
                                self.ble.stats.links_refused += 1;
                            }
                        }
                        Order::Disconnect => {
                            self.ble.pending.retain(|p| p.1 != k);
                            if self.ble.connecting.remove(&k).is_some() {
                                self.nodes[k].stack.node.backhaul.ble.link_down(local);
                            }
                            if self.ble.peer_of(k).is_some() {
                                self.ble_drop(k);
                            }
                        }
                    }
                }
            }
        }
        // No attempt outlives the mesh's own limit: a lamp that connects can't be found by a phone.
        for (k, since) in &self.ble.connecting {
            assert!(!online[*k] || now - since <= splanc_mesh::ble_leg::CONNECT_TIMEOUT_US + 300_000, "lamp {k} has been connecting for {} ms", (now - since) / 1_000);
        }
        // Links coming up.
        let due: Vec<_> = self.ble.pending.iter().copied().filter(|p| p.0 <= now).collect();
        self.ble.pending.retain(|p| p.0 > now);
        for (_, c, p) in due {
            let free = self.ble.peer_of(c).is_none() && self.ble.peer_of(p).is_none() && self.nodes[c].stack.node.backhaul.ble.connecting.is_some() && self.nodes[p].stack.node.backhaul.ble.linkable() && online[p] && self.ble.rssi(c, p).is_some();
            if !free {
                self.ble.stats.links_refused += 1;
                continue;
            }
            let rssi = self.ble.rssi(c, p).unwrap_or(-70);
            let phase = (self.ble.rand() % self.ble.interval_us as u64) as i64;
            self.ble.links.push((c, p, phase));
            self.ble.connecting.remove(&c);
            self.ble.stats.links_made += 1;
            let (lc, lp) = (self.local(c), self.local(p));
            self.nodes[c].stack.node.backhaul.ble.link_up(lc, LinkRole::Central, ble_addr(p), rssi);
            self.nodes[p].stack.node.backhaul.ble.link_up(lp, LinkRole::Peripheral, ble_addr(c), rssi);
        }
        for (at, k) in std::mem::take(&mut self.ble.confirms) {
            if at > now {
                self.ble.confirms.push((at, k));
            } else if self.ble.peer_of(k).is_some() {
                let local = self.air.0.borrow().local(self.nodes[k].index, at);
                self.nodes[k].stack.node.backhaul.ble.delivered(local);
            }
        }
        // Frames: each side sends at its link's next connection event, at the raw rate.
        for k in 0..n {
            let Some(peer) = self.ble.peer_of(k) else { continue };
            let local = self.local(k);
            let mut missed = 0;
            while missed < self.ble.late_most && self.ble.late > 0.0 && (self.ble.rand() % 1_000_000) as f64 / 1e6 < self.ble.late {
                missed += 1;
            }
            let interval_us = self.ble.interval_us;
            let mut out = Frames { interval_us, missed, arrives: 0, beacon: Default::default(), air: self.air.clone(), index: self.nodes[k].index, now, phase: self.ble.phase_of(k), busy_until: self.ble.busy_until[k], out: Vec::new(), depart: None };
            self.nodes[k].stack.node.backhaul.flush_ble(local, &mut out);
            self.ble.busy_until[k] = out.busy_until;
            if let Some(at) = out.beacon.get() {
                // The peripheral hears of it with the central's next packet: in the next event,
                // or in the same one if the central had more to send (one in four).
                let soon = self.ble.links.iter().any(|l| l.0 == k) || self.ble.rand() % 4 == 0;
                self.ble.confirms.retain(|c| c.1 != k);
                self.ble.confirms.push((if soon { at } else { at + interval_us }, k));
            }
            for (done, began, f) in out.out {
                self.ble.stats.frames += 1;
                self.ble.stats.bytes += f.len() as u64;
                self.ble.inflight.push((done, began, peer, f));
            }
        }
        let arrived: Vec<_> = self.ble.inflight.iter().filter(|f| f.0 <= now).cloned().collect();
        self.ble.inflight.retain(|f| f.0 > now);
        for (_, began, to, f) in arrived {
            let lost = now < self.ble.mute_until || (self.ble.loss > 0.0 && (self.ble.rand() % 1_000_000) as f64 / 1e6 < self.ble.loss);
            if lost {
                self.ble.stats.lost += 1;
                continue;
            }
            let local = self.local(to);
            let rx_us = self.air.0.borrow().local(self.nodes[to].index, began);
            self.nodes[to].stack.node.backhaul.on_ble_at(local, rx_us, &f);
        }
    }
}

impl World {
    pub fn new(m: RadioModel, seed: u64) -> World {
        World::with(m, seed, 0x5241_444C, b"radiolarian-adm!", true)
    }

    pub fn with(m: RadioModel, seed: u64, mesh_id: u32, admin_secret: &[u8; 16], capacity_aware: bool) -> World {
        World {
            air: Air::new(m, seed),
            nodes: Vec::new(),
            scratch: vec![0; 4096],
            tick_us: 1_000,
            now: 0,
            capacity_aware,
            hop_limit: 5,
            adaptive_hops: true,
            flash_bytes: 80 * 1024,
            grant_ttl_s: 3600,
            auto_renew: true,
            renewals: 0,
            admin: AdminSigner::from_secret(admin_secret, mesh_id),
            mesh_id,
            // (Seeded, or every run would see the same packets on its links.)
            real_radio: false,
            busy: None,
            ble: BleSim { rng: seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1, late_most: 1, interval_us: BLE_INTERVAL_US, ..BleSim::default() },
        }
    }

    /// Every lamp makes and takes lasting Bluetooth links (splanc_mesh::ble_leg::LASTING_LINKS
    /// on), through reboots too.
    pub fn lasting_links(&mut self) {
        self.ble.lasting = true;
        for n in self.nodes.iter_mut() {
            n.stack.node.backhaul.ble.lasting = true;
        }
    }

    fn make_stack(&self, index: usize, id: NodeId, class: Class, counter_mark: u64) -> Stack {
        let mut port = WithBle::new(SimPort { air: self.air.clone(), index, wifi: self.real_radio.then(|| real_radio::wifi(id)), taken: 0 });
        // The firmware lends the link's memory per link; the sim keeps one lent.
        port.ble.lend(Box::leak(Box::new(LinkMem::new())));
        port.ble.lasting = self.ble.lasting;
        let fw_key = swarm_net::crypto::signing::p256_public_key(&FW_SECRET);
        let cfg = StackConfig { firmware: 1, class, capacity_aware: self.capacity_aware, counter_mark, fw_key, hop_limit: self.hop_limit, adaptive_hops: self.adaptive_hops, ..StackConfig::default() };
        let mut mac = [0x02, 0x5c, 0, 0, 0, 0];
        mac[4..].copy_from_slice(&id.to_be_bytes());
        MeshStack::new(id, mac, port, HostKey::from_seed(id as u64), TestRng(0xC0FFEE ^ id as u64 ^ counter_mark), cfg).expect("MTU")
    }

    /// Add a device with node id `id` (its device key and randomness derive from it); it is
    /// powered off until [`World::power_on`].
    pub fn add(&mut self, id: NodeId, place: Placement) -> usize {
        let index = self.air.add(id, place);
        let stack = self.make_stack(index, id, place.class, 0);
        assert!(stack.scratch_len() <= self.scratch.len());
        let store = match (self.capacity_aware, place.class) {
            (true, Class::P4) => Some(SimStore::p4()),
            (true, Class::Pi) => Some(SimStore::pi()),
            _ => None,
        };
        self.nodes.push(SimNode {
            stack,
            flash: RamFlash(vec![0xFF; self.flash_bytes]),
            events: Vec::new(),
            index,
            id,
            store,
            counter_mark: 0,
            saved: None,
            blobs: SimBlobs::default(),
            applied: Vec::new(),
            showing: None,
            scene: Vec::new(),
            groups_hash: 0,
            modules: Vec::new(),
            radio_ch: 0,
            old: false,
            looks: false,
            stuck: false,
            pass_ms: 1,
            frame_us: 0,
            next_pass: 0,
            pump_from: 0,
            pump_until: 0,
        });
        index
    }

    /// Power a device on (provisioned with `c` from `source`, or unprovisioned).
    pub fn power_on(&mut self, i: usize, c: Option<(&Credentials, ProvisionSource)>) {
        self.air.0.borrow_mut().st[i].online = true;
        let local = self.local(i);
        if let Some((c, src)) = c {
            self.nodes[i].stack.provision(local, c, src);
        }
    }

    /// Take a device off the air or back (out of range, or powered down without losing RAM:
    /// churn), keeping its state.
    pub fn set_online(&mut self, i: usize, online: bool) {
        if online {
            self.air.0.borrow_mut().st[i].online = true;
        } else {
            self.power_off(i);
        }
    }

    pub fn power_off(&mut self, i: usize) {
        let mut m = self.air.0.borrow_mut();
        m.st[i].online = false;
        m.st[i].queue.clear();
        m.st[i].rx.clear();
        m.st[i].armed = None;
        m.st[i].heard.clear();
        m.st[i].attempt_us = None;
    }

    /// Reboot device `i`: RAM is lost; it comes back with what it persisted (its counter
    /// mark and its mesh state), as firmware would.
    pub fn reboot(&mut self, i: usize) {
        self.power_off(i);
        self.ble.connecting.remove(&i);
        let (id, class, mark) = (self.nodes[i].id, self.nodes[i].class(), self.nodes[i].counter_mark);
        // Through the bytes the firmware writes to littlefs (mesh M7), not the struct.
        let saved = self.nodes[i].stack.membership.state.and_then(|s| MeshState::decode(&s.encode()));
        let mut stack = self.make_stack(i, id, class, mark);
        // Its clock starts again too, as a lamp's does (#2337), 0.3 s ago.
        let was = self.local(i);
        self.air.0.borrow_mut().st[i].place.clock_offset_us -= was - 300_000;
        let local = self.local(i);
        if let Some(s) = saved {
            stack.restore(local, s);
        }
        self.nodes[i].stack = stack;
        self.nodes[i].saved = saved;
        // RAM blobs are gone; the effect it showed is persisted (the firmware's /lfs/fx.pb,
        // which its store finds by hash).
        let showing = self.nodes[i].showing;
        let b = &mut self.nodes[i].blobs;
        b.rx = None;
        b.held.retain(|(h, _)| Some(*h) == showing);
        self.air.0.borrow_mut().st[i].online = true;
    }

    pub fn now(&self) -> i64 {
        self.now
    }

    /// Node `i`'s local clock now.
    pub fn local(&self, i: usize) -> i64 {
        self.air.0.borrow().local(i, self.now)
    }

    /// From now on every device added sends and receives through the firmware's own 802.11
    /// backhaul ([`real_radio`]). Call it before [`World::add`], and set each device's
    /// [`SimNode::pass_ms`] to what its LEDs make it.
    pub fn real_radio(&mut self) {
        assert!(self.nodes.is_empty(), "before the first device");
        self.real_radio = true;
    }

    /// The pace of C6 boards with 60 LEDs (measured, see [`real_radio`]); device 0 is the
    /// gateway, which reads faster: every `gateway_ms`, 1 and 2 bracket the board.
    pub fn like_boards(&mut self, gateway_ms: i64) {
        for (i, n) in self.nodes.iter_mut().enumerate() {
            n.pass_ms = if i == 0 { gateway_ms } else { 3 };
            n.frame_us = 220;
        }
    }

    /// The air up to `to`, with the radios of the devices that are sending served all along.
    fn radios(&mut self, to: i64) {
        let mut t = self.now;
        while t < to {
            t = (t + real_radio::STEP_US).min(to);
            self.air.0.borrow_mut().advance(t);
            for n in &mut self.nodes {
                let (online, local) = {
                    let m = self.air.0.borrow();
                    (m.st[n.index].online, m.local(n.index, t))
                };
                let w = n.stack.node.backhaul.inner.wifi.as_mut().unwrap();
                real_radio::receive(w, &self.air, n.index);
                if !online || t < n.pump_from || t > n.pump_until {
                    continue;
                }
                w.pump(local, &mut real_radio::SimRadio { air: self.air.clone(), index: n.index });
                if !w.inflight() {
                    n.pump_until = 0; // nothing in the air: the pass goes on, and the next starts after the rest of it
                    n.next_pass = t + n.pass_ms * 1_000;
                }
            }
        }
    }

    /// Advance `ms` milliseconds: the channel, then every powered device ticks on its clock.
    pub fn run_ms(&mut self, ms: i64) {
        let end = self.now + ms * 1_000;
        let mut renew: Vec<(usize, u32, u32)> = Vec::new();
        while self.now < end {
            if self.real_radio {
                self.radios(self.now + self.tick_us);
            }
            self.now += self.tick_us;
            self.air.0.borrow_mut().advance(self.now);
            for k in 0..self.nodes.len() {
                let i = self.nodes[k].index;
                if !self.air.0.borrow().st[i].online {
                    continue;
                }
                if self.busy == Some(i) || self.now < self.nodes[k].next_pass {
                    continue;
                }
                let local = self.local(i);
                let now = self.now;
                let n = &mut self.nodes[k];
                if n.old {
                    n.stack.plain_beacon = true;
                    n.stack.camp.forget_contact();
                    if let Some(s) = n.stack.membership.state.as_mut() {
                        s.knows_router = false;
                    }
                }
                // The radio's channel: a camped member's own choice (design §18), else the
                // device's (its AP's).
                let ch = n.stack.camp_step(local, true).map_or(n.radio_ch, |c| c.channel);
                {
                    let mut a = self.air.0.borrow_mut();
                    if a.st[i].chan != ch {
                        a.st[i].chan = ch;
                    }
                }
                let frames = n.stack.node.backhaul.inner.taken;
                let mut evs = Vec::new();
                n.stack.tick_blobs(local, &mut n.flash, &mut n.blobs, &mut self.scratch, &mut |e| evs.push((now, Ev::from(e))));
                // The low-priority crypto task gets one job per tick (a few ms of CPU on a C6
                // in the gaps between render frames; here it is free).
                n.stack.run_crypto(local);
                let work = (n.stack.node.backhaul.inner.taken - frames) as i64 * n.frame_us;
                n.pump_from = now + work;
                n.pump_until = n.pump_from + real_radio::PUMP_US;
                n.next_pass = if self.real_radio { n.pump_until } else { now } + n.pass_ms * 1_000;
                if let Some(st) = n.store.as_mut() {
                    n.stack.pump_custodian(local, st);
                }
                for (t, e) in evs {
                    if let Ev::GrantRenewalDue { session, not_after } = e {
                        renew.push((k, session, not_after));
                    }
                    if let Ev::PersistCounter(m) = e {
                        // The device writes the mark at once.
                        n.stack.node.guard.counter_reserved(m);
                        n.counter_mark = m;
                    }
                    Self::player(n, local, now, &e);
                    n.events.push((t, e));
                }
                // Simulated install of a fully received image, then a healthy boot (as M1).
                let u = &mut n.stack.node.net.updater;
                if u.status() == swarm_net::update::Status::Ready {
                    u.running = u.manifest().unwrap().version;
                    u.set_validated(true);
                }
            }
            if !self.ble.range.is_empty() {
                self.ble_step();
            }
            // The app answers renewal requests in the background (Q11): same session, later
            // expiry; members verify it off their render path.
            for (k, session, not_after) in renew.drain(..) {
                if self.auto_renew {
                    let g = self.admin.grant(self.mesh_id, session, self.nodes[k].id, self.nodes[k].stack.dev.public_key(), not_after + self.grant_ttl_s);
                    let local = self.local(self.nodes[k].index);
                    if self.nodes[k].stack.unlock(local, 0, &g, None).is_ok() {
                        self.renewals += 1;
                    }
                }
            }
        }
    }

    /// What the device's firmware does with the mesh's M6 events (mesh_gw.rs on the C6):
    /// apply a scene's blobs (at their show-clock time), answer the gateway, and as the
    /// gateway pick the apply time once the targets hold the blob, and catch members up.
    fn player(n: &mut SimNode, local: i64, now: i64, e: &Ev) {
        let mesh_ms = n.stack.time.mesh_us(local) / 1_000;
        match e {
            Ev::Scene { origin, msg } if n.blobs.get(&msg.blobs()[0].0).is_some_and(|b| b.starts_with(b"FXM1")) => {
                // A group module (mesh_blob.rs: dispatched on arrival, gm.rs submit_module):
                // stored unless it was built for other groups (0xb020 stale_module).
                let b = n.blobs.get(&msg.blobs()[0].0).unwrap_or(&[]);
                let word = |o: usize| b.get(o..o + 4).map_or(0, |w| u32::from_le_bytes([w[0], w[1], w[2], w[3]]));
                let (ih, gh) = (word(8), word(12));
                let (status, code) = if gh != 0 && gh != n.groups_hash {
                    (Status::Failed, 0xb020)
                } else {
                    n.modules.retain(|&(h, _)| h != ih);
                    n.modules.push((ih, gh));
                    (Status::Ok, 0)
                };
                if msg.want_reply() {
                    let _ = n.stack.reply(*origin, &ReplyMsg { op_id: msg.op_id, status, arm: 144, code });
                }
            }
            Ev::Scene { origin, msg } => {
                let mut status = Status::Ok;
                if msg.flags & SceneMsg::APPLY != 0 {
                    let late = msg.flags & SceneMsg::NOW != 0 || i64::from(msg.apply_at) <= mesh_ms;
                    let at_ms = if late { mesh_ms } else { i64::from(msg.apply_at) };
                    let mut skipped = 0;
                    for (h, _) in msg.blobs() {
                        if msg.flags & SceneMsg::CATCH_UP != 0 && n.showing == Some(*h) {
                            skipped += 1;
                        }
                    }
                    if n.blobs.get(&msg.blobs()[0].0).is_none() {
                        status = Status::Failed;
                    }
                    if n.stuck {
                        status = Status::Failed;
                    } else if n.looks {
                        let h = msg.blobs()[0].0;
                        let at_s = if msg.flags & SceneMsg::CATCH_UP != 0 { msg.apply_at } else { n.stack.share_time(&h) };
                        n.stack.look = LookMsg { id: look_id(&h), at_s, own_s: 0 };
                    }
                    n.showing = Some(msg.blobs()[0].0);
                    n.applied.push(Applied { at: now, mesh_ms: at_ms, late: late && msg.flags & SceneMsg::NOW == 0, blobs: msg.blobs().iter().map(|b| b.0).collect(), skipped, op_id: msg.op_id });
                }
                if msg.want_reply() {
                    // As mesh_blob.rs: a scene applied after its time answers OK, code LATE.
                    let late = msg.flags & SceneMsg::APPLY != 0 && msg.flags & SceneMsg::NOW == 0 && i64::from(msg.apply_at) <= mesh_ms;
                    let code = if late && status == Status::Ok { 0xb011 } else { 0 };
                    let _ = n.stack.reply(*origin, &ReplyMsg { op_id: msg.op_id, status, arm: 21, code });
                }
            }
            Ev::Fetched { op_id, .. } => {
                // Every target has it (or the time ran out): all switch 300 ms from now.
                let at = (mesh_ms + 300) as u32;
                if let Ok(msg) = n.stack.distribute_apply(local, Some(at), 3_000_000) {
                    let h = msg.blobs()[0].0;
                    n.showing = Some(h);
                    if n.looks {
                        n.stack.look = LookMsg { id: look_id(&h), at_s: n.stack.scene_s, own_s: 0 };
                    }
                    n.applied.push(Applied { at: now, mesh_ms: i64::from(at), late: false, blobs: vec![h], skipped: 0, op_id: *op_id });
                }
            }
            Ev::DevLogRequest { origin, req_id, inner } => {
                // As the firmware (mesh_gw.rs): the device-log handler's reply, sized to one
                // frame: ServerMessage{device_log{part, offset(6), next(7), data(8)}} with as
                // many log bytes as asked and as fit.
                let Some(ask) = splanc_mesh::devlog::parse_get(inner) else { return };
                let cap = n.stack.log_answer_cap();
                // DEVICE_LOG_TELEMETRY (#1424): one record (telemetry_record.h, 116 B) plus its
                // layout / record_size / boot_count fields.
                let data = if ask.part == 3 { 116 + 8 } else { (ask.max_bytes as usize).min(cap.saturating_sub(24)) };
                let mut body = vec![0x08, ask.part as u8, 0x30, ask.offset as u8, 0x38, (ask.offset as usize + data) as u8 & 0x7f, 0x42, data as u8];
                body.extend((0..data).map(|i| b'a' + (i % 26) as u8));
                let mut msg = vec![0xea, 0x04];
                msg.push(body.len() as u8 | 0x80);
                msg.push((body.len() >> 7) as u8);
                msg.extend_from_slice(&body);
                let _ = n.stack.answer_log(*origin, *req_id, &msg);
            }
            Ev::CatchUp { node } => {
                if n.scene.is_empty() {
                    return;
                }
                let Some(t) = Targets::nodes(&[*node]) else { return };
                let flags = SceneMsg::APPLY | SceneMsg::NOW | SceneMsg::CATCH_UP | SceneMsg::WANT_REPLY;
                if let Some(msg) = SceneMsg::new(0x0c00_0000 | u32::from(*node), flags, if n.looks { n.stack.look.at_s } else { 0 }, t, &n.scene) {
                    let _ = n.stack.share(local, 0, &msg, 15_000_000);
                }
            }
            _ => {}
        }
    }

    /// Gateway `i` shares an effect blob (and a state blob for catch-ups) with every member
    /// through connection 0's session: the two-phase share of mesh M6.
    pub fn share_effect(&mut self, i: usize, op_id: u32, effect: &[u8], state: Option<&[u8]>) -> Result<usize, SendError> {
        let local = self.local(i);
        let n = &mut self.nodes[i];
        let e = n.blobs.put(effect);
        n.scene = vec![e];
        if let Some(s) = state {
            let s = n.blobs.put(s);
            n.scene.push(s);
        }
        n.stack.distribute(local, 0, op_id, Targets::All, e, FETCH_TIMEOUT_US)
    }

    /// Gateway `i` sends a group module to `targets` (mesh_blob.rs `share_module`): one blob,
    /// fetched from the gateway and applied on arrival, each target answering.
    pub fn send_module(&mut self, i: usize, op_id: u32, module: &[u8], targets: Targets) -> Result<usize, SendError> {
        let local = self.local(i);
        let n = &mut self.nodes[i];
        let e = n.blobs.put(module);
        let flags = SceneMsg::APPLY | SceneMsg::NOW | SceneMsg::WANT_REPLY;
        let msg = SceneMsg::new(op_id, flags, 0, targets, &[e]).ok_or(SendError::TooBig)?;
        n.stack.share_as(local, 0, &msg, 10_000_000, 144)
    }

    /// Gateway `i` cues an effect ("mesh_cue", mesh_blob.rs `cue`): `targets` fetch it and
    /// answer "have"; nothing applies. Its blob, for [`World::switch_effect`].
    pub fn cue_effect(&mut self, i: usize, op_id: u32, effect: &[u8], targets: Targets) -> Result<(Hash, u16), SendError> {
        let local = self.local(i);
        let n = &mut self.nodes[i];
        let e = n.blobs.put(effect);
        n.scene = vec![e];
        let msg = SceneMsg::new(op_id, SceneMsg::WANT_REPLY, 0, targets, &[e]).ok_or(SendError::TooBig)?;
        n.stack.share(local, 0, &msg, FETCH_TIMEOUT_US)?;
        Ok(e)
    }

    /// The cue's switch (mesh_blob.rs `cue_apply`): `targets` apply blob `e` at `at_ms` on
    /// the show clock, no fetch phase first; the gateway too.
    pub fn switch_effect(&mut self, i: usize, op_id: u32, e: (Hash, u16), targets: Targets, at_ms: u32) -> Result<usize, SendError> {
        let local = self.local(i);
        let now = self.now;
        let n = &mut self.nodes[i];
        let msg = SceneMsg::new(op_id, SceneMsg::APPLY | SceneMsg::WANT_REPLY, at_ms, targets, &[e]).ok_or(SendError::TooBig)?;
        let r = n.stack.share(local, 0, &msg, 3_000_000)?;
        n.showing = Some(e.0);
        n.applied.push(Applied { at: now, mesh_ms: i64::from(at_ms), late: false, blobs: vec![e.0], skipped: 0, op_id });
        Ok(r)
    }

    /// Run until `cond` holds or `max_ms` pass; the elapsed ms, or None.
    pub fn run_until(&mut self, max_ms: i64, mut cond: impl FnMut(&World) -> bool) -> Option<i64> {
        let start = self.now;
        let step = 10;
        let mut t = 0;
        while t < max_ms {
            if cond(self) {
                return Some((self.now - start) / 1_000);
            }
            self.run_ms(step);
            t += step;
        }
        cond(self).then_some((self.now - start) / 1_000)
    }

    /// The share of time the channel carried a frame so far.
    pub fn airtime_share(&self) -> f64 {
        self.air.stats().airtime_us as f64 / self.now.max(1) as f64
    }

    /// The app's grant for gateway `i` (session `session`, valid an hour).
    pub fn grant(&self, i: usize, session: u32) -> Grant {
        let local_s = (self.local(i) / 1_000_000) as u32;
        self.admin.grant(self.mesh_id, session, self.nodes[i].id, self.nodes[i].stack.dev.public_key(), local_s + self.grant_ttl_s)
    }

    /// Unlock gateway `i`'s connection 0 with a fresh grant and wait (≤ `max_ms`) until the
    /// members in `members` are synced with it. The ms it took, or None.
    pub fn unlock_and_sync(&mut self, i: usize, session: u32, members: &[usize], max_ms: i64) -> Option<i64> {
        let g = self.grant(i, session);
        let t = self.local(i);
        self.nodes[i].stack.unlock(t, 0, &g, None).expect("grant");
        let members: Vec<usize> = members.iter().copied().filter(|&m| m != i).collect();
        self.run_until(max_ms, |w| members.iter().all(|&m| w.nodes[m].synced(session)))
    }

    /// Put a signed image (firmware or an effect blob) on node `i`, which then serves it.
    pub fn host_image(&mut self, i: usize, img: &[u8], version: u32) {
        use swarm_net::update::{self, PAGE_SIZE};
        let mut m = swarm_net::Manifest::for_image(img, version, 0);
        m.sign(&FW_SECRET);
        let local = self.local(i);
        let n = &mut self.nodes[i];
        let net = &mut n.stack.node.net;
        assert!(net.host_manifest(m.raw(), &mut n.flash));
        for (page, p) in img.chunks(PAGE_SIZE).enumerate() {
            for (c, d) in p.chunks(update::CHUNK).enumerate() {
                net.host_chunk(local, page as u16, c as u8, d, &mut n.flash);
            }
        }
        net.take_changes();
        net.updater.running = version;
        net.updater.set_validated(true);
    }

    /// Node `i` holds the image (verified, serving it).
    pub fn has_image(&self, i: usize, version: u32) -> bool {
        let u = &self.nodes[i].stack.node.net.updater;
        u.running == version && matches!(u.status(), swarm_net::update::Status::Serving)
    }
}

#[cfg(test)]
mod scenarios;

#[cfg(test)]
mod air_tests {
    use super::*;

    #[test]
    fn airtime() {
        // A 250-byte body at 1 Mb/s: ~2.3 ms; at 6 Mb/s about a fifth (§4.1).
        assert_eq!(Rate::Dsss1.airtime_us(250), 192 + 284 * 8);
        let o = Rate::Ofdm6.airtime_us(250);
        assert!((380..=420).contains(&o), "{o}");
    }

    #[test]
    fn clocks_and_rx_timestamps_are_per_node() {
        let air = Air::new(RadioModel::default(), 1);
        let a = air.add(1, Placement::at(0.0, 0.0));
        let b = air.add(2, Placement { clock_offset_us: 1_000_000, clock_ppm: 100.0, ..Placement::at(3.0, 0.0) });
        air.0.borrow_mut().st[a].online = true;
        air.0.borrow_mut().st[b].online = true;
        let mut pa = SimPort { air: air.clone(), index: a, wifi: None, taken: 0 };
        let mut pb = SimPort { air: air.clone(), index: b, wifi: None, taken: 0 };
        air.0.borrow_mut().advance(10_000_000);
        pa.send(&[1; 100], None).unwrap();
        air.0.borrow_mut().advance(10_010_000);
        let mut buf = [0u8; 256];
        let m = pb.recv(&mut buf).expect("heard");
        let air_us = RadioModel::default().rate.airtime_us(100);
        assert_eq!(i64::from(m.air_us), air_us);
        let start_guess = 10_000_000;
        // Local clock: +1 s offset and +100 ppm of 10 s (1 ms), give or take backoff + jitter.
        let local = m.rx_us - 1_000_000 - 1_000;
        assert!((start_guess..start_guess + 1_000).contains(&local), "{}", m.rx_us);
        // 15 dBm - (40 + 30 log10(3 m)) = -39 dBm.
        assert_eq!(m.rssi_dbm, -39);
        assert!(pa.recv(&mut buf).is_none(), "no self-reception");
    }

    #[test]
    fn hidden_nodes_collide_and_csma_defers() {
        // a - b - c: a and c cannot hear each other (hidden) but both reach b.
        let air = Air::new(RadioModel::default(), 7);
        let (a, b, c) = (air.add(1, Placement::at(0.0, 0.0)), air.add(2, Placement::at(5.0, 0.0)), air.add(3, Placement::at(10.0, 0.0)));
        air.link(a, c, None);
        for i in [a, b, c] {
            air.0.borrow_mut().st[i].online = true;
        }
        let mut pa = SimPort { air: air.clone(), index: a, wifi: None, taken: 0 };
        let mut pc = SimPort { air: air.clone(), index: c, wifi: None, taken: 0 };
        // Force both to start together.
        pa.send(&[1; 200], None).unwrap();
        pc.send(&[2; 200], None).unwrap();
        {
            let mut m = air.0.borrow_mut();
            m.st[a].attempt_us = Some(100);
            m.st[c].attempt_us = Some(100);
            m.advance(100_000);
        }
        assert_eq!(air.stats().collided, 2, "b loses both");
        // Two stations that hear each other defer instead.
        let air = Air::new(RadioModel::default(), 7);
        let (a, b) = (air.add(1, Placement::at(0.0, 0.0)), air.add(2, Placement::at(5.0, 0.0)));
        let c = air.add(3, Placement::at(2.5, 2.0));
        for i in [a, b, c] {
            air.0.borrow_mut().st[i].online = true;
        }
        let mut pa = SimPort { air: air.clone(), index: a, wifi: None, taken: 0 };
        let mut pb = SimPort { air: air.clone(), index: b, wifi: None, taken: 0 };
        pa.send(&[1; 200], None).unwrap();
        pb.send(&[2; 200], None).unwrap();
        {
            let mut m = air.0.borrow_mut();
            m.st[a].attempt_us = Some(100);
            m.st[b].attempt_us = Some(150);
            m.advance(100_000);
        }
        let s = air.stats();
        assert_eq!((s.collided, s.deferrals, s.receptions), (0, 1, 4));
    }
}
