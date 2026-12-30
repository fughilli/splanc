//! Nearby tables (docs/design/mesh-discovery-invite.md §5.4, §5.6): what a lamp hears
//! ([`NearbyDevices`], [`NearbyMeshes`]), what members report to the gateways on the `STATUS`
//! port ([`NearbyReport`], demand-driven by the gateway's [`NearbyAsk`], jittered and
//! suppressed by what other members already reported stronger), and the gateway's merged list
//! ([`GatewayNearby`]) that answers the app's `get_mesh`. Every table is fixed-size: a busy
//! hall fills them and keeps the strongest, it never grows them.

use crate::backhaul::NodeId;
use crate::codec::{R, W};
use crate::crypto::KeyHash;
use crate::discovery::{mesh_tag, Beacon, Hello, Kind, Role, HELLO_BUSY, HELLO_INVITABLE, HELLO_LINKABLE, HELLO_TOUCH, NONCES, NONCE_EVERY_US};
use crate::membership::Mode;

/// A member's nearby report to the gateways (`STATUS` port).
pub const T_NEARBY: u8 = 0x26;
/// The gateway's request for nearby reports (`STATUS` port, flood).
pub const T_NEARBY_ASK: u8 = 0x27;
/// A nearby entry not heard for this long is dropped.
pub const NEARBY_STALE_US: i64 = 120_000_000;
/// An invite may name a nonce this long after a hello gave it. The lamp honours its last
/// [`NONCES`]: one heard just before the next replaced it is good for 3 minutes more. Less what
/// an invite takes to reach the lamp. A beacon does not renew it.
pub const NONCE_OLD_US: i64 = 150_000_000;
const _: () = assert!(NONCE_OLD_US + 30_000_000 <= (NONCES as i64 - 1) * NONCE_EVERY_US);
/// While the app's list is open, a member reads a Bluetooth-only lamp's hello again once its
/// nonce is this old: before it is too old to invite with.
pub const NONCE_RENEW_US: i64 = 120_000_000;

/// The local clock in ms, wrapping (what the tables have room for).
fn ms(us: i64) -> u32 {
    (us / 1000) as u32
}

/// Since `at_ms` (µs).
fn since_us(now_us: i64, at_ms: u32) -> i64 {
    ms(now_us).wrapping_sub(at_ms) as i64 * 1000
}

/// A `NearbyAsk` is in force this long after it was heard.
pub const ASK_TTL_US: i64 = 60_000_000;
/// Outside an ask, a member reports a newly seen device at most this often.
pub const QUIET_REPORT_US: i64 = 600_000_000;

/// How a device was heard.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Via {
    #[default]
    Wifi = 1,
    Ble = 2,
}

impl Via {
    pub const fn from_u8(v: u8) -> Via {
        if v == 2 {
            Via::Ble
        } else {
            Via::Wifi
        }
    }
}

/// One nearby lamp (design §5.4). What the beacon gives is always there; what only the
/// hello gives (`key_hash`, `firmware`, `nonce`) is there once a hello was heard.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Device {
    pub node: NodeId,
    pub role: Role,
    pub kind: Kind,
    pub mesh_tag: u16,
    pub invitable: bool,
    pub busy: bool,
    pub linkable: bool,
    /// A touch confirms a held invite (HELLO_TOUCH).
    pub touch: bool,
    /// The BLE advertising address (zero until a beacon was heard).
    pub ble_addr: [u8; 6],
    pub firmware: u32,
    pub key_hash: Option<KeyHash>,
    pub nonce: u32,
    /// When a hello gave the nonce (ms of the local clock, wrapping).
    nonce_ms: u32,
    pub channel: u8,
    pub rssi: i8,
    pub via: Via,
    pub last_us: i64,
    /// Its last hello heard on Wi-Fi (a BLE leg's peer needs no link if it is heard there).
    pub wifi_us: i64,
}

impl Device {
    /// Its hellos were heard on Wi-Fi within `within_us` (a direct Wi-Fi path).
    pub fn wifi_heard(&self, now_us: i64, within_us: i64) -> bool {
        self.wifi_us != 0 && now_us - self.wifi_us < within_us
    }

    /// It said who it is, and gave its nonce less than `within_us` ago.
    pub fn key_within(&self, now_us: i64, within_us: i64) -> bool {
        self.key_hash.is_some() && since_us(now_us, self.nonce_ms) < within_us
    }
}

/// The lamps this one hears, at most `N`, strongest and freshest kept.
pub struct NearbyDevices<const N: usize> {
    e: [Option<Device>; N],
    /// A device not seen before was added since [`NearbyDevices::take_new`].
    new: bool,
    /// Anything was heard or learned since [`NearbyDevices::changed`].
    dirty: bool,
    /// A device's key hash was learned, or its nonce renewed after [`NONCE_RENEW_US`] (a hello,
    /// maybe over a BLE link), since the last report.
    learned: bool,
    pub evicted: u32,
}

impl<const N: usize> Default for NearbyDevices<N> {
    fn default() -> Self {
        Self::new()
    }
}

impl<const N: usize> NearbyDevices<N> {
    pub const fn new() -> Self {
        NearbyDevices { e: [None; N], new: false, dirty: false, learned: false, evicted: 0 }
    }

    fn slot(&mut self, now_us: i64, node: NodeId, rssi: i8) -> Option<usize> {
        self.dirty = true;
        if let Some(i) = self.e.iter().position(|d| d.is_some_and(|d| d.node == node)) {
            return Some(i);
        }
        if let Some(i) = self.e.iter().position(|d| d.is_none_or(|d| now_us - d.last_us >= NEARBY_STALE_US)) {
            self.e[i] = None;
            self.new = true;
            return Some(i);
        }
        // Full of live entries: replace the weakest, if the newcomer is stronger.
        let (i, w) = self.e.iter().enumerate().filter_map(|(i, d)| d.map(|d| (i, d.rssi))).min_by_key(|&(_, r)| r)?;
        if rssi > w {
            self.e[i] = None;
            self.evicted += 1;
            self.new = true;
            return Some(i);
        }
        None
    }

    /// A beacon heard over BLE from `addr`.
    pub fn hear_beacon(&mut self, now_us: i64, addr: [u8; 6], rssi: i8, b: &Beacon) {
        let Some(i) = self.slot(now_us, b.node, rssi) else { return };
        let new = self.e[i].is_none_or(|d| d.node != b.node);
        if new {
            self.e[i] = Some(Device { node: b.node, rssi, via: Via::Ble, ..Device::default() });
        }
        let d = self.e[i].as_mut().unwrap();
        d.role = b.role;
        d.kind = b.kind;
        d.mesh_tag = b.mesh_tag;
        d.invitable = b.invitable;
        d.busy = b.busy;
        d.linkable = b.linkable;
        d.ble_addr = addr;
        // A beacon carries no nonce: once the last one is too old to invite with, the lamp
        // counts as one that has not said who it is, until its next hello.
        if !d.key_within(now_us, NONCE_OLD_US) {
            d.key_hash = None;
        }
        if d.via == Via::Ble || now_us - d.last_us > 10_000_000 || rssi > d.rssi {
            d.via = Via::Ble;
            d.rssi = rssi;
        }
        d.last_us = now_us;
    }

    /// A hello heard on Wi-Fi (or relayed over a BLE leg: `via`).
    pub fn hear_hello(&mut self, now_us: i64, rssi: i8, via: Via, h: &Hello) {
        let Some(i) = self.slot(now_us, h.node, rssi) else { return };
        let d = self.e[i].get_or_insert(Device { node: h.node, ..Device::default() });
        d.role = Role::None;
        d.mesh_tag = 0;
        d.kind = h.kind;
        d.firmware = h.firmware;
        self.learned |= !d.key_within(now_us, NONCE_RENEW_US);
        d.key_hash = Some(h.key_hash);
        d.nonce = h.nonce;
        d.nonce_ms = ms(now_us);
        d.channel = h.channel;
        d.invitable = h.flags & HELLO_INVITABLE != 0;
        d.busy = h.flags & HELLO_BUSY != 0;
        d.linkable = h.flags & HELLO_LINKABLE != 0;
        d.touch = h.flags & HELLO_TOUCH != 0;
        // Wi-Fi is the better path when both are heard (bandwidth): prefer it.
        d.via = via;
        d.rssi = rssi;
        d.last_us = now_us;
        if via == Via::Wifi {
            d.wifi_us = now_us;
        }
    }

    pub fn get(&self, node: NodeId) -> Option<&Device> {
        self.e.iter().flatten().find(|d| d.node == node)
    }

    pub fn forget(&mut self, node: NodeId) {
        self.e.iter_mut().for_each(|d| {
            if d.is_some_and(|d| d.node == node) {
                *d = None
            }
        });
    }

    /// Live entries.
    pub fn iter(&self, now_us: i64) -> impl Iterator<Item = &Device> {
        self.e.iter().flatten().filter(move |d| now_us - d.last_us < NEARBY_STALE_US)
    }

    /// Whether anything was heard or learned since the last call (the gateway's merge).
    pub fn changed(&mut self) -> bool {
        core::mem::take(&mut self.dirty)
    }

    /// Whether a key hash was learned since the last call.
    pub fn take_learned(&mut self) -> bool {
        core::mem::take(&mut self.learned)
    }

    /// Whether a device not seen before was added since the last call.
    pub fn take_new(&mut self) -> bool {
        core::mem::take(&mut self.new)
    }
}

/// One mesh a lamp hears (design §5.4).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MeshSeen {
    pub tag: u16,
    /// The exact id, once a Wi-Fi advert of it was heard (beacons carry only the tag).
    pub mesh_id: Option<u32>,
    pub channel: u8,
    pub mode: Option<Mode>,
    /// Distinct members heard (saturating; the last few node ids deduplicate).
    pub members: u8,
    recent: [NodeId; 4],
    pub rssi: i8,
    pub last_us: i64,
}

/// The meshes this lamp hears, at most `N` (the strongest kept).
pub struct NearbyMeshes<const N: usize> {
    e: [Option<MeshSeen>; N],
}

impl<const N: usize> Default for NearbyMeshes<N> {
    fn default() -> Self {
        Self::new()
    }
}

impl<const N: usize> NearbyMeshes<N> {
    pub const fn new() -> Self {
        NearbyMeshes { e: [None; N] }
    }

    fn entry(&mut self, now_us: i64, tag: u16, rssi: i8) -> Option<&mut MeshSeen> {
        let i = match self.e.iter().position(|m| m.is_some_and(|m| m.tag == tag)) {
            Some(i) => i,
            None => {
                let i = match self.e.iter().position(|m| m.is_none_or(|m| now_us - m.last_us >= NEARBY_STALE_US)) {
                    Some(i) => i,
                    None => {
                        let (i, w) = self.e.iter().enumerate().filter_map(|(i, m)| m.map(|m| (i, m.rssi))).min_by_key(|&(_, r)| r)?;
                        if rssi <= w {
                            return None;
                        }
                        i
                    }
                };
                self.e[i] = Some(MeshSeen { tag, rssi, ..MeshSeen::default() });
                i
            }
        };
        let m = self.e[i].as_mut()?;
        if rssi > m.rssi || now_us - m.last_us > 10_000_000 {
            m.rssi = rssi;
        }
        m.last_us = now_us;
        Some(m)
    }

    fn member(m: &mut MeshSeen, node: NodeId) {
        if !m.recent.contains(&node) {
            m.recent.rotate_right(1);
            m.recent[0] = node;
            m.members = m.members.saturating_add(1);
        }
    }

    /// A member's beacon (BLE).
    pub fn hear_beacon(&mut self, now_us: i64, rssi: i8, b: &Beacon) {
        if b.mesh_tag == 0 || b.role == Role::None {
            return;
        }
        if let Some(m) = self.entry(now_us, b.mesh_tag, rssi) {
            Self::member(m, b.node);
        }
    }

    /// A mesh advert (Wi-Fi): the exact id, its channel and mode.
    pub fn hear_advert(&mut self, now_us: i64, rssi: i8, mesh_id: u32, from: NodeId, channel: u8, mode: Mode) {
        if let Some(m) = self.entry(now_us, mesh_tag(mesh_id), rssi) {
            m.mesh_id = Some(mesh_id);
            m.channel = channel;
            m.mode = Some(mode);
            Self::member(m, from);
        }
    }

    pub fn iter(&self, now_us: i64) -> impl Iterator<Item = &MeshSeen> {
        self.e.iter().flatten().filter(move |m| now_us - m.last_us < NEARBY_STALE_US)
    }
}

/// One entry of a nearby report, as members send it and gateways keep it (24 bytes).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NearbyEntry {
    pub node: NodeId,
    pub key_hash: KeyHash,
    pub has_key: bool,
    pub kind: Kind,
    pub firmware: u32,
    pub nonce: u32,
    pub rssi: i8,
    pub via: Via,
    pub invitable: bool,
    pub busy: bool,
    pub linkable: bool,
    pub touch: bool,
    pub role: Role,
    pub mesh_tag: u16,
    /// Seconds since the reporter last heard it.
    pub age_s: u8,
    /// How old the nonce is: 0 not said (firmware before it), else 1 + the age in 2 s steps.
    nonce_age: u8,
}

impl NearbyEntry {
    pub const LEN: usize = 25;

    pub fn of(d: &Device, now_us: i64) -> NearbyEntry {
        let key_hash = d.key_hash.filter(|_| d.key_within(now_us, NONCE_OLD_US));
        NearbyEntry {
            node: d.node,
            key_hash: key_hash.unwrap_or([0; 8]),
            has_key: key_hash.is_some(),
            kind: d.kind,
            firmware: d.firmware,
            nonce: d.nonce,
            rssi: d.rssi,
            via: d.via,
            invitable: d.invitable,
            busy: d.busy,
            linkable: d.linkable,
            touch: d.touch,
            role: d.role,
            mesh_tag: d.mesh_tag,
            age_s: ((now_us - d.last_us).max(0) / 1_000_000).min(255) as u8,
            nonce_age: if key_hash.is_some() { 1 + ((since_us(now_us, d.nonce_ms) + 1_999_999) / 2_000_000).min(126) as u8 } else { 0 },
        }
    }

    /// When its nonce was given out (ms of the receiver's clock), if the reporter said.
    fn nonce_at(&self, now_us: i64) -> Option<u32> {
        (self.has_key && self.nonce_age != 0).then(|| ms(now_us).wrapping_sub((self.nonce_age as u32 - 1) * 2_000))
    }

    fn flags(&self) -> u8 {
        (self.has_key as u8) | (self.invitable as u8) << 1 | (self.busy as u8) << 2 | (self.linkable as u8) << 3 | (self.role as u8) << 4 | ((self.via as u8) & 3) << 6
    }

    fn write(&self, w: &mut W<'_>) {
        w.u16(self.node).put(&self.key_hash).u8(self.kind as u8).u32(self.firmware).u32(self.nonce).u8(self.rssi as u8).u8(self.flags()).u16(self.mesh_tag).u8(self.age_s).u8(self.touch as u8 | self.nonce_age << 1);
    }

    fn read(r: &mut R<'_>) -> Option<NearbyEntry> {
        let node = r.u16()?;
        let key_hash = r.arr()?;
        let kind = Kind::from_u8(r.u8()?);
        let firmware = r.u32()?;
        let nonce = r.u32()?;
        let rssi = r.u8()? as i8;
        let f = r.u8()?;
        let mesh_tag = r.u16()?;
        let age_s = r.u8()?;
        let f2 = r.u8()?;
        Some(NearbyEntry {
            node,
            key_hash,
            has_key: f & 1 != 0,
            kind,
            firmware,
            nonce,
            rssi,
            via: Via::from_u8(f >> 6),
            invitable: f & 2 != 0,
            busy: f & 4 != 0,
            linkable: f & 8 != 0,
            touch: f2 & 1 != 0,
            role: Role::from_u8(f >> 4),
            mesh_tag,
            age_s,
            nonce_age: f2 >> 1,
        })
    }
}
const _: () = assert!(2 + 8 + 1 + 4 + 4 + 1 + 1 + 2 + 1 + 1 == NearbyEntry::LEN);

/// Entries per report packet.
pub const REPORT_MAX: usize = 6;

/// A member's nearby report (`STATUS` port, design §5.6). The reporter is the packet origin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NearbyReport {
    /// The ask generation it answers (0: an unasked report).
    pub gen: u16,
    pub n: u8,
    pub e: [NearbyEntry; REPORT_MAX],
}

impl NearbyReport {
    /// The largest encoded report.
    pub const MAX_LEN: usize = 4 + REPORT_MAX * NearbyEntry::LEN;

    pub fn entries(&self) -> &[NearbyEntry] {
        &self.e[..self.n as usize]
    }

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        let mut w = W::new(out);
        w.u8(T_NEARBY).u16(self.gen).u8(self.n);
        for e in self.entries() {
            e.write(&mut w);
        }
        w.done()
    }

    pub fn decode(b: &[u8]) -> Option<NearbyReport> {
        let mut r = R::new(b);
        (r.u8()? == T_NEARBY).then_some(())?;
        let gen = r.u16()?;
        let n = r.u8()?;
        if n as usize > REPORT_MAX {
            return None;
        }
        let mut rep = NearbyReport { gen, n, ..NearbyReport::default() };
        for i in 0..n as usize {
            rep.e[i] = NearbyEntry::read(&mut r)?;
        }
        r.end()?;
        Some(rep)
    }
}

/// The gateway's ask (`STATUS` port, flooded): report nearby devices, and scan at the boosted
/// duty, for [`ASK_TTL_US`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NearbyAsk {
    pub gen: u16,
}

impl NearbyAsk {
    pub const LEN: usize = 3;
    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        W::new(out).u8(T_NEARBY_ASK).u16(self.gen).done()
    }
    pub fn decode(b: &[u8]) -> Option<NearbyAsk> {
        let mut r = R::new(b);
        (r.u8()? == T_NEARBY_ASK).then_some(())?;
        let gen = r.u16()?;
        r.end()?;
        Some(NearbyAsk { gen })
    }
}

/// A member's reporting state (design §5.6): which ask it answered, its jittered send time,
/// and what it overheard others report (suppression).
#[derive(Clone, Copy, Debug, Default)]
pub struct Reporter {
    pub ask_gen: u16,
    pub ask_until_us: i64,
    answered_gen: u16,
    due_us: Option<i64>,
    last_quiet_us: Option<i64>,
    /// Devices someone else reported stronger since our report was scheduled.
    suppressed: [Option<NodeId>; 8],
    pub sent: u32,
    pub suppressed_n: u32,
}

impl Reporter {
    pub const fn new() -> Reporter {
        Reporter { ask_gen: 0, ask_until_us: 0, answered_gen: 0, due_us: None, last_quiet_us: None, suppressed: [None; 8], sent: 0, suppressed_n: 0 }
    }

    pub fn asked(&self, now_us: i64) -> bool {
        now_us < self.ask_until_us
    }

    /// An ask arrived: schedule a report `jitter_us` (0..2 s) from now if this generation is new.
    pub fn on_ask(&mut self, now_us: i64, a: &NearbyAsk, jitter_us: i64) {
        self.ask_until_us = now_us + ASK_TTL_US;
        if a.gen != self.ask_gen || self.due_us.is_none() && self.answered_gen != a.gen {
            self.ask_gen = a.gen;
            self.due_us = Some(now_us + jitter_us);
            self.suppressed = [None; 8];
        }
    }

    /// Another member's report passed by: what it reports stronger than we hear it, we don't,
    /// unless we know who the lamp is and the report does not.
    pub fn overheard<const N: usize>(&mut self, rep: &NearbyReport, mine: &NearbyDevices<N>) {
        if self.due_us.is_none() {
            return;
        }
        for e in rep.entries() {
            if mine.get(e.node).is_some_and(|d| e.rssi >= d.rssi && (e.has_key || d.key_hash.is_none())) && !self.suppressed.contains(&Some(e.node)) {
                if let Some(s) = self.suppressed.iter_mut().find(|s| s.is_none()) {
                    *s = Some(e.node);
                }
            }
        }
    }

    /// The report to send now, if one is due: unjoined, invitable-or-not lamps first by RSSI,
    /// at most [`REPORT_MAX`]; members of meshes are not reported (they are not invitable here).
    pub fn poll<const N: usize>(&mut self, now_us: i64, mine: &mut NearbyDevices<N>) -> Option<NearbyReport> {
        let asked = self.asked(now_us);
        let due = match self.due_us {
            Some(t) if asked && now_us >= t => true,
            // Asked and answered, then a link read a device's hello: its key is news.
            None if asked && self.answered_gen == self.ask_gen => mine.take_learned(),
            _ if !asked => mine.take_new() && self.last_quiet_us.is_none_or(|t| now_us - t >= QUIET_REPORT_US),
            _ => false,
        };
        if !due {
            return None;
        }
        let _ = mine.take_learned();
        let mut rep = NearbyReport { gen: if asked { self.ask_gen } else { 0 }, ..NearbyReport::default() };
        let mut list: [Option<&Device>; N] = [None; N];
        let mut k = 0;
        for d in mine.iter(now_us).filter(|d| d.role == Role::None) {
            if self.suppressed.contains(&Some(d.node)) {
                self.suppressed_n += 1;
                continue;
            }
            list[k] = Some(d);
            k += 1;
        }
        crate::sort::by_key(&mut list[..k], |d| core::cmp::Reverse(d.map(|d| d.rssi).unwrap_or(i8::MIN)));
        for d in list[..k].iter().flatten().take(REPORT_MAX) {
            rep.e[rep.n as usize] = NearbyEntry::of(d, now_us);
            rep.n += 1;
        }
        if asked {
            self.answered_gen = self.ask_gen;
            self.due_us = None;
        } else {
            self.last_quiet_us = Some(now_us);
        }
        if rep.n == 0 {
            return None;
        }
        self.sent += 1;
        Some(rep)
    }
}

/// One device as the gateway lists it (design §5.4): the best reporter's view.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Listed {
    /// `has_key`: ask [`Listed::invitable_key`], a key hash is of use only with a nonce.
    pub e: NearbyEntry,
    pub heard_by: NodeId,
    pub last_us: i64,
    /// When the lamp gave out `e.nonce` (ms of the local clock, wrapping).
    nonce_ms: u32,
}

impl Listed {
    /// An invite can name it: its key hash is known, with a nonce it still honours.
    pub fn invitable_key(&self, now_us: i64) -> bool {
        self.e.has_key && since_us(now_us, self.nonce_ms) < NONCE_OLD_US
    }

    /// How old the nonce is (s, saturating).
    pub fn nonce_age_s(&self, now_us: i64) -> u8 {
        (since_us(now_us, self.nonce_ms) / 1_000_000).min(255) as u8
    }

    /// Whether `e`, reported by `by`, brings a newer nonce than this entry has.
    fn newer_nonce(&self, now_us: i64, by: NodeId, e: &NearbyEntry) -> bool {
        match e.nonce_at(now_us) {
            _ if !e.has_key => false,
            _ if !self.e.has_key => true,
            Some(at) => at.wrapping_sub(self.nonce_ms) as i32 > 0,
            // No age (older firmware): the same nonce is no newer for being reported again,
            // and one from another member may be older than ours.
            None => e.nonce != self.e.nonce && (by == self.heard_by || !self.invitable_key(now_us)),
        }
    }
}

/// The gateway's merged list: per device, the strongest recent reporter.
pub struct GatewayNearby<const N: usize> {
    e: [Option<Listed>; N],
    pub gen: u16,
    /// The app asked for the list (`mesh_admin.nearby{watch}`) until then.
    pub watch_until_us: i64,
    pub next_ask_us: i64,
}

impl<const N: usize> Default for GatewayNearby<N> {
    fn default() -> Self {
        Self::new()
    }
}

/// While watched, the gateway re-floods its ask this often.
pub const ASK_EVERY_US: i64 = 30_000_000;

impl<const N: usize> GatewayNearby<N> {
    pub const fn new() -> Self {
        GatewayNearby { e: [None; N], gen: 0, watch_until_us: 0, next_ask_us: 0 }
    }

    /// Merge one reported entry (from member `by`, or this gateway's own table).
    pub fn merge(&mut self, now_us: i64, by: NodeId, e: NearbyEntry) {
        let heard_us = now_us - e.age_s as i64 * 1_000_000;
        if let Some(l) = self.e.iter_mut().flatten().find(|l| l.e.node == e.node) {
            let fresher = heard_us > l.last_us + 10_000_000;
            // Who it is and its nonce come from the report with the newest nonce, whoever
            // hears the lamp best: a beacon-only report must not lose them, nor an old nonce
            // replace a newer one.
            let nonce_at = if l.newer_nonce(now_us, by, &e) { Some(e.nonce_at(now_us).unwrap_or(ms(heard_us))) } else { None };
            let old = *l;
            if l.heard_by == by || e.rssi > l.e.rssi || fresher {
                *l = Listed { e, heard_by: by, last_us: heard_us.max(l.last_us), nonce_ms: l.nonce_ms };
            }
            let k = if nonce_at.is_some() { &e } else { &old.e };
            (l.e.has_key, l.e.key_hash, l.e.nonce) = (k.has_key, k.key_hash, k.nonce);
            if k.has_key {
                l.e.firmware = k.firmware;
            }
            if let Some(at) = nonce_at {
                l.nonce_ms = at;
            }
            return;
        }
        let i = match self.e.iter().position(|l| l.is_none_or(|l| now_us - l.last_us >= NEARBY_STALE_US)) {
            Some(i) => i,
            None => match self.e.iter().enumerate().filter_map(|(i, l)| l.map(|l| (i, l.e.rssi))).min_by_key(|&(_, r)| r) {
                Some((i, w)) if e.rssi > w => i,
                _ => return,
            },
        };
        self.e[i] = Some(Listed { e, heard_by: by, last_us: heard_us, nonce_ms: e.nonce_at(now_us).unwrap_or(ms(heard_us)) });
    }

    /// A member joined (or is listed as one): it is not "nearby, can join" any more.
    pub fn forget(&mut self, node: NodeId) {
        self.e.iter_mut().for_each(|l| {
            if l.is_some_and(|l| l.e.node == node) {
                *l = None
            }
        });
    }

    pub fn get(&self, node: NodeId) -> Option<&Listed> {
        self.e.iter().flatten().find(|l| l.e.node == node)
    }

    pub fn iter(&self, now_us: i64) -> impl Iterator<Item = &Listed> {
        self.e.iter().flatten().filter(move |l| now_us - l.last_us < NEARBY_STALE_US)
    }

    /// The live entries the app sees when the page has room for only `out.len()`: the ones an
    /// invite can name first (a hello gave their key hash), then the strongest. In slot order,
    /// a lamp that left and came back took whatever slot was free and, past the page's room,
    /// was never listed while a dozen other lamps were heard (train 1226-452's mesh_invite
    /// `held`: "c not listed again after leaving"). Returns how many.
    pub fn listed<'a>(&'a self, now_us: i64, out: &mut [Option<&'a Listed>]) -> usize {
        let mut all: [Option<&Listed>; N] = [None; N];
        let mut n = 0;
        for l in self.iter(now_us) {
            all[n] = Some(l);
            n += 1;
        }
        crate::sort::by_key(&mut all[..n], |l| l.map(|l| (!l.invitable_key(now_us), core::cmp::Reverse(l.e.rssi), l.e.node)));
        let k = n.min(out.len());
        out[..k].copy_from_slice(&all[..k]);
        k
    }

    /// The app opened (or keeps open) its Nearby list.
    pub fn watch(&mut self, now_us: i64, on: bool) {
        self.watch_until_us = if on { now_us + ASK_TTL_US } else { 0 };
        if on && now_us >= self.next_ask_us.min(now_us + 1) {
            self.next_ask_us = now_us; // ask at once
        }
    }

    /// An invite named an old nonce: ask the members now, whenever the last ask was.
    pub fn ask_now(&mut self, now_us: i64) {
        self.watch_until_us = self.watch_until_us.max(now_us + ASK_TTL_US);
        self.next_ask_us = now_us;
    }

    /// The ask to flood now, if watched and due.
    pub fn poll_ask(&mut self, now_us: i64) -> Option<NearbyAsk> {
        if now_us >= self.watch_until_us || now_us < self.next_ask_us {
            return None;
        }
        self.gen = self.gen.wrapping_add(1).max(1);
        self.next_ask_us = now_us + ASK_EVERY_US;
        Some(NearbyAsk { gen: self.gen })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn beacon(node: NodeId) -> Beacon {
        Beacon { role: Role::None, invitable: true, busy: false, linkable: true, kind: Kind::C6, mesh_tag: 0, node }
    }

    /// Train 1226-452: a lamp that left and came back lands in a late slot; with more live
    /// entries than the page lists, it must still be listed if it is strong and has a key.
    #[test]
    fn listed_puts_keyed_and_strong_first_not_slot_order() {
        let mut g: GatewayNearby<16> = GatewayNearby::new();
        let e = |node, rssi, key: bool| NearbyEntry { node, rssi, has_key: key, key_hash: if key { [5; 8] } else { [0; 8] }, ..NearbyEntry::default() };
        // 15 other lamps (beacon-only ones among them), then c in the last free slot.
        for i in 0..15u16 {
            g.merge(1_000_000, 0x0a, e(0x100 + i, -60 - i as i8, i % 3 != 0));
        }
        g.merge(1_000_000, 0x0a, e(0x1130, -45, true));
        let mut out = [None; 12];
        let n = g.listed(2_000_000, &mut out);
        assert_eq!(n, 12);
        let nodes: Vec<NodeId> = out[..n].iter().map(|l| l.unwrap().e.node).collect();
        assert_eq!(nodes[0], 0x1130, "the strongest keyed lamp first: {nodes:x?}");
        assert!(out[..n].iter().take(10).all(|l| l.unwrap().e.has_key), "the 10 keyed lamps before beacon-only ones");
        // In slot order (what the page did), c was 16th of 16 and never listed.
        assert!(!g.iter(2_000_000).take(12).any(|l| l.e.node == 0x1130));
        // Stale entries are not listed.
        assert_eq!(g.listed(1_000_000 + NEARBY_STALE_US, &mut out), 0);
    }

    #[test]
    fn nearby_devices_are_bounded_strongest_kept_and_age_out() {
        let mut t: NearbyDevices<4> = NearbyDevices::new();
        for i in 0..4u16 {
            t.hear_beacon(0, [i as u8; 6], -80 + i as i8, &beacon(i));
        }
        assert!(t.take_new());
        // Weaker than all: not kept. Stronger: replaces the weakest (node 0, -80).
        t.hear_beacon(1, [9; 6], -90, &beacon(9));
        assert!(t.get(9).is_none());
        t.hear_beacon(2, [8; 6], -40, &beacon(8));
        assert!(t.get(8).is_some() && t.get(0).is_none());
        assert_eq!(t.evicted, 1);
        // A hello adds what only it knows; the beacon later keeps it.
        let h = Hello { node: 8, key_hash: [7; 8], nonce: 42, firmware: 3, flags: HELLO_INVITABLE, ..Hello::default() };
        t.hear_hello(3, -50, Via::Wifi, &h);
        t.hear_beacon(4, [8; 6], -45, &beacon(8));
        let d = t.get(8).unwrap();
        assert_eq!((d.key_hash, d.nonce, d.ble_addr), (Some([7; 8]), 42, [8; 6]));
        // Ageing.
        assert_eq!(t.iter(NEARBY_STALE_US + 5).count(), 0);
        t.hear_beacon(NEARBY_STALE_US + 10, [5; 6], -99, &beacon(5));
        assert!(t.get(5).is_some(), "a stale slot is reused even by a weak device");
    }

    /// A lamp heard only by its Bluetooth beacon stays listed, but a beacon brings no nonce: the
    /// one its last hello gave ages, and past [`NONCE_OLD_US`] an invite can't name it.
    #[test]
    fn a_beacon_only_lamps_nonce_ages_out() {
        const S: i64 = 1_000_000;
        let mut t: NearbyDevices<4> = NearbyDevices::new();
        let mut g: GatewayNearby<4> = GatewayNearby::new();
        // By way of a report, as from a member.
        let report = |t: &NearbyDevices<4>, now: i64| {
            let mut rep = NearbyReport { n: 1, ..NearbyReport::default() };
            rep.e[0] = NearbyEntry::of(t.get(8).unwrap(), now);
            let mut b = [0u8; NearbyReport::MAX_LEN];
            let n = rep.encode(&mut b).unwrap();
            NearbyReport::decode(&b[..n]).unwrap().e[0]
        };
        let hello = |nonce| Hello { node: 8, key_hash: [7; 8], nonce, flags: HELLO_INVITABLE | HELLO_LINKABLE, ..Hello::default() };
        t.hear_hello(0, -50, Via::Ble, &hello(42));
        for s in 1..148 {
            t.hear_beacon(s * S, [8; 6], -45, &beacon(8));
            // The gateway heard of it late: the nonce is no younger for that.
            if s > 100 {
                g.merge(s * S, 0x0a, report(&t, s * S));
                assert!(g.get(8).unwrap().invitable_key(s * S), "at {s} s");
            }
        }
        // Renewed before that, if a link can be had.
        assert!(!t.get(8).unwrap().key_within(120 * S, NONCE_RENEW_US));
        for s in 148..400 {
            t.hear_beacon(s * S, [8; 6], -45, &beacon(8));
            g.merge(s * S, 0x0a, report(&t, s * S));
            assert!(s < 150 || !g.get(8).unwrap().invitable_key(s * S), "at {s} s");
        }
        assert_eq!(g.iter(399 * S).count(), 1, "still listed");
        assert!(t.get(8).unwrap().key_hash.is_none());
        // The next hello is news, and makes it one that can be invited.
        let _ = t.take_learned();
        t.hear_hello(400 * S, -50, Via::Ble, &hello(43));
        assert!(t.take_learned());
        g.merge(400 * S, 0x0a, report(&t, 400 * S));
        assert!(g.get(8).unwrap().invitable_key(400 * S) && g.get(8).unwrap().e.nonce == 43);
    }

    /// A nonce renewed after minutes is news, reported once at once (the last ask was answered);
    /// one renewed by the next hello of a lamp heard all the time is not.
    #[test]
    fn a_renewed_nonce_is_reported_once() {
        let mut t: NearbyDevices<4> = NearbyDevices::new();
        let mut hear = |at: i64, nonce| {
            t.hear_hello(at, -50, Via::Ble, &Hello { node: 8, key_hash: [7; 8], nonce, ..Hello::default() });
            (t.take_learned(), t.take_learned())
        };
        assert_eq!(hear(0, 1), (true, false));
        assert_eq!(hear(60_000_000, 2), (false, false));
        assert_eq!(hear(60_000_000 + NONCE_RENEW_US, 3), (true, false));
        assert_eq!(hear(61_000_000 + NONCE_RENEW_US, 3), (false, false));
    }

    /// The newest nonce counts, whoever hears the lamp best.
    #[test]
    fn the_newest_nonce_is_listed_not_the_strongest_reporters() {
        const S: i64 = 1_000_000;
        let hear = |nonce, at: i64, rssi| {
            let mut t: NearbyDevices<1> = NearbyDevices::new();
            t.hear_hello(at, rssi, Via::Wifi, &Hello { node: 8, key_hash: [7; 8], nonce, ..Hello::default() });
            // Its beacon is heard all along.
            t.hear_beacon(200 * S, [8; 6], rssi, &beacon(8));
            t
        };
        let mut g: GatewayNearby<4> = GatewayNearby::new();
        let now = 200 * S;
        g.merge(now, 0x0a, NearbyEntry::of(hear(1, 100 * S, -40).get(8).unwrap(), now));
        g.merge(now, 0x0b, NearbyEntry::of(hear(2, 190 * S, -70).get(8).unwrap(), now));
        let l = *g.get(8).unwrap();
        assert_eq!((l.heard_by, l.e.rssi, l.e.nonce), (0x0a, -40, 2));
        g.merge(now + S, 0x0a, NearbyEntry::of(hear(1, 100 * S, -40).get(8).unwrap(), now + S));
        assert_eq!(g.get(8).unwrap().e.nonce, 2, "the old one does not come back");
        // Firmware that does not say how old: the same nonce again is not a new one, and
        // another member's is taken only once ours is too old.
        let old = |nonce| NearbyEntry { node: 8, key_hash: [7; 8], has_key: true, nonce, rssi: -30, ..NearbyEntry::default() };
        g.merge(now + 2 * S, 0x0c, old(1));
        assert_eq!(g.get(8).unwrap().e.nonce, 2);
        g.merge(now + 139 * S, 0x0c, old(2));
        assert!(!g.get(8).unwrap().invitable_key(now + 140 * S));
        g.merge(now + 140 * S, 0x0d, old(3));
        assert!(g.get(8).unwrap().e.nonce == 3 && g.get(8).unwrap().invitable_key(now + 140 * S));
    }

    #[test]
    fn nearby_meshes_learn_ids_and_count_members() {
        let mut m: NearbyMeshes<2> = NearbyMeshes::new();
        let id = 0x5350_4C33;
        let b = |node| Beacon { role: Role::Member, mesh_tag: mesh_tag(id), node, ..Beacon::default() };
        m.hear_beacon(0, -60, &b(1));
        m.hear_beacon(1, -61, &b(1));
        m.hear_beacon(2, -62, &b(2));
        m.hear_advert(3, -50, id, 3, 6, Mode::Closed);
        let s = m.iter(4).next().unwrap();
        assert_eq!((s.mesh_id, s.channel, s.members, s.mode), (Some(id), 6, 3, Some(Mode::Closed)));
        // A lamp in no mesh is not a mesh.
        m.hear_beacon(5, -40, &beacon(4));
        assert_eq!(m.iter(6).count(), 1);
    }

    #[test]
    fn reports_round_trip_and_suppress_what_others_hear_better() {
        let mut mine: NearbyDevices<8> = NearbyDevices::new();
        for i in 1..=3u16 {
            let flags = if i == 2 { HELLO_TOUCH } else { 0 };
            mine.hear_hello(0, -50 - i as i8, Via::Wifi, &Hello { node: i, key_hash: [i as u8; 8], nonce: 9, flags, ..Hello::default() });
        }
        // A member of some mesh is heard too: never reported.
        mine.hear_beacon(0, [4; 6], -30, &Beacon { role: Role::Member, mesh_tag: 5, node: 4, ..Beacon::default() });
        let mut r = Reporter::new();
        // Unasked: one quiet report of the new devices, then nothing for QUIET_REPORT_US.
        let q = r.poll(1, &mut mine).unwrap();
        assert_eq!((q.gen, q.n), (0, 3));
        assert_eq!(q.entries()[0].node, 1, "strongest first");
        let mut b = [0u8; 200];
        let n = q.encode(&mut b).unwrap();
        assert_eq!(n, 4 + 3 * NearbyEntry::LEN);
        assert_eq!(NearbyReport::decode(&b[..n]), Some(q));
        assert!(q.entries()[1].touch && !q.entries()[0].touch, "a touch sensor is reported");
        assert!(r.poll(2, &mut mine).is_none());
        // Asked: due after the jitter; device 2 overheard stronger elsewhere is left out.
        r.on_ask(10, &NearbyAsk { gen: 7 }, 500);
        let mut other = NearbyReport { gen: 7, n: 1, ..NearbyReport::default() };
        other.e[0] = NearbyEntry { node: 2, rssi: -20, has_key: true, ..NearbyEntry::default() };
        r.overheard(&other, &mine);
        assert!(r.poll(100, &mut mine).is_none());
        let a = r.poll(600, &mut mine).unwrap();
        assert_eq!(a.gen, 7);
        assert_eq!(a.entries().iter().map(|e| e.node).collect::<Vec<_>>(), [1, 3]);
        // Answered once per generation.
        r.on_ask(700, &NearbyAsk { gen: 7 }, 0);
        assert!(r.poll(800, &mut mine).is_none());
        assert!(r.asked(800));
    }

    #[test]
    fn the_gateway_keeps_the_best_reporter_and_the_key_hash() {
        let mut g: GatewayNearby<2> = GatewayNearby::new();
        let e = |node, rssi, key: bool| NearbyEntry { node, rssi, has_key: key, key_hash: if key { [5; 8] } else { [0; 8] }, ..NearbyEntry::default() };
        g.merge(0, 10, e(1, -70, true));
        g.merge(0, 11, e(1, -50, false)); // stronger over BLE, beacon only
        let l = g.get(1).unwrap();
        assert_eq!((l.heard_by, l.e.rssi, l.e.has_key, l.e.key_hash), (11, -50, true, [5; 8]));
        g.merge(0, 10, e(1, -60, true)); // weaker, other reporter: ignored
        assert_eq!(g.get(1).unwrap().heard_by, 11);
        g.merge(0, 12, e(2, -80, false));
        g.merge(0, 12, e(3, -90, false)); // full, weaker: dropped
        assert!(g.get(3).is_none());
        g.forget(1);
        assert!(g.get(1).is_none());
        // Asks only while watched, every ASK_EVERY_US.
        assert!(g.poll_ask(0).is_none());
        g.watch(100, true);
        assert_eq!(g.poll_ask(100).map(|a| a.gen), Some(1));
        assert!(g.poll_ask(200).is_none());
        assert_eq!(g.poll_ask(100 + ASK_EVERY_US).map(|a| a.gen), Some(2));
        assert!(g.poll_ask(100 + ASK_TTL_US).is_none());
    }
}
