//! Discovery (docs/design/mesh-discovery-invite.md §5): every lamp says "I'm here", and lamps
//! that nobody is controlling listen, so every lamp knows which meshes and which unjoined
//! lamps are near, and a mesh's gateway can list them for the app.
//!
//! Two carriers, one meaning:
//!
//! - **The BLE presence beacon** ([`Beacon`], 5 bytes): a manufacturer-specific AD in the
//!   advert every netstack lamp already sends (Improv, every 200 ms), in the 10 bytes its
//!   advert data leaves free. BLE's advertising channels are common to every lamp whatever
//!   its Wi-Fi channel: this is the cross-channel rendezvous. No lamp leaves its Wi-Fi channel.
//! - **The Wi-Fi presence hello** ([`Hello`], a plain frame, `T_HELLO`): a lamp in no mesh
//!   broadcasts it every [`HELLO_EVERY_US`] on whatever channel its radio is on. Members hear
//!   every plain frame on their channel anyway (adverts, join requests), so same-channel
//!   discovery costs listeners nothing, the gateway included.
//!
//! The BLE controller duty-cycles the scan itself (a 30 ms window per interval). Who does what
//! is one pure function of the lamp's situation ([`duties`]): the gateway never
//! scans and drops the beacon while a control session is open; a lamp with a control session
//! never scans (design §8, the control-link rule).
//!
//! The tables that keep what is heard are in [`crate::nearby`]. No allocation.

use crate::backhaul::NodeId;
use crate::codec::{R, W};
use crate::crypto::KeyHash;

/// The presence hello's message type (plain, broadcast, one hop; msg.rs's table).
pub const T_HELLO: u8 = 0x05;

/// A lamp in no mesh sends a hello this often (±20 % jitter).
pub const HELLO_EVERY_US: i64 = 5_000_000;
/// A lamp's beacon/hello nonce rotates this often; the last [`NONCES`] are honoured.
pub const NONCE_EVERY_US: i64 = 60_000_000;
pub const NONCES: usize = 4;
/// The scan duty (per mille of time; the BLE controller runs a 30 ms window per interval).
/// A lamp in no mesh scans at it all the time; a member only while the gateway's Nearby ask
/// is in force. Measured (T7 on rig-2, 2026-12-20): a member pair both scanning at 3 % ACKed
/// 82-86 % of mesh unicast attempts at every TX power, against 95-96 % with scanning off.
/// A scan window blinds the radio for 30 ms, and a frame that lands in it loses every retry.
pub const SCAN_DUTY_DEFAULT: u16 = 30;
/// The same for a member that just lost its Bluetooth link and hears no mesh on the air. An
/// advert (every 200 ms) falls into a 3 % scan once in 7 s for each lamp, so on rig-2 such a lamp
/// was gone for 45 s; at 20 % it is about once a second. Only for
/// [`crate::ble_leg::RELINK_US`], and never on a router's Wi-Fi: there a phone connecting meanwhile
/// waited for up to 2.2 s (rig-2), because the scan stops only once its connection is up.
/// (The scheduler's most is 25 %, `scan_tick` in `hci.rs`.)
pub const SCAN_DUTY_RELINK: u16 = 200;

/// The BLE AD that carries the beacon: manufacturer specific (0xFF), the reserved test
/// company id 0xFFFF (as the kiosk marker, hci.rs `KIOSK_AD`), then `'P'` and the 5 bytes.
pub const BEACON_AD_HEAD: [u8; 5] = [0x09, 0xFF, 0xFF, 0xFF, b'P'];
pub const BEACON_AD_LEN: usize = BEACON_AD_HEAD.len() + Beacon::LEN;

/// The lamp kinds a beacon names (3 bits).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Kind {
    #[default]
    C6 = 0,
    P4 = 1,
    Pi = 2,
    Other = 7,
}

impl Kind {
    pub const fn from_u8(v: u8) -> Kind {
        match v {
            0 => Kind::C6,
            1 => Kind::P4,
            2 => Kind::Pi,
            _ => Kind::Other,
        }
    }
}

/// A lamp's role, as its beacon says (2 bits).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum Role {
    /// In no mesh (factory-fresh, ejected, left).
    #[default]
    None = 0,
    Member = 1,
    Gateway = 2,
    /// A Pi or bridge member.
    Host = 3,
}

impl Role {
    pub const fn from_u8(v: u8) -> Role {
        match v & 3 {
            1 => Role::Member,
            2 => Role::Gateway,
            3 => Role::Host,
            _ => Role::None,
        }
    }
}

/// The 16-bit mesh tag a beacon carries: the mesh id folded (0 means "in no mesh", so a
/// mesh whose fold is 0 says 1). The exact id comes from the mesh's Wi-Fi adverts or a link.
pub const fn mesh_tag(mesh_id: u32) -> u16 {
    let t = ((mesh_id ^ (mesh_id >> 16)) & 0xffff) as u16;
    if t == 0 {
        1
    } else {
        t
    }
}

/// The BLE presence beacon (design §5.1).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Beacon {
    pub role: Role,
    /// Accepts an invite now (its pairing window is open, or it is a member: re-invites).
    pub invitable: bool,
    /// A control session is open: don't link to it.
    pub busy: bool,
    /// Accepts a BLE mesh link as peripheral (link layout version 1).
    pub linkable: bool,
    pub kind: Kind,
    pub mesh_tag: u16,
    pub node: NodeId,
}

impl Beacon {
    pub const LEN: usize = 5;

    pub fn encode(&self) -> [u8; Beacon::LEN] {
        let f = (self.role as u8) | (self.invitable as u8) << 2 | (self.busy as u8) << 3 | (self.linkable as u8) << 4 | ((self.kind as u8) & 7) << 5;
        let t = self.mesh_tag.to_be_bytes();
        let n = self.node.to_be_bytes();
        [f, t[0], t[1], n[0], n[1]]
    }

    pub fn decode(b: &[u8]) -> Option<Beacon> {
        let b: &[u8; Beacon::LEN] = b.get(..Beacon::LEN)?.try_into().ok()?;
        let f = b[0];
        Some(Beacon {
            role: Role::from_u8(f),
            invitable: f & 4 != 0,
            busy: f & 8 != 0,
            linkable: f & 16 != 0,
            kind: Kind::from_u8(f >> 5),
            mesh_tag: u16::from_be_bytes([b[1], b[2]]),
            node: u16::from_be_bytes([b[3], b[4]]),
        })
    }

    /// The AD structure for the advert data (10 bytes).
    pub fn ad(&self) -> [u8; BEACON_AD_LEN] {
        let mut out = [0u8; BEACON_AD_LEN];
        out[..BEACON_AD_HEAD.len()].copy_from_slice(&BEACON_AD_HEAD);
        out[BEACON_AD_HEAD.len()..].copy_from_slice(&self.encode());
        out
    }

    /// Find a beacon in advertising data (a sequence of AD structures). Anything malformed
    /// is "no beacon", never a panic: this runs on every advertising report heard.
    pub fn find(ad: &[u8]) -> Option<Beacon> {
        let mut i = 0;
        while i < ad.len() {
            let len = ad[i] as usize;
            if len == 0 {
                return None;
            }
            let s = ad.get(i..i + 1 + len)?;
            if s.len() == BEACON_AD_LEN && s[..BEACON_AD_HEAD.len()] == BEACON_AD_HEAD {
                return Beacon::decode(&s[BEACON_AD_HEAD.len()..]);
            }
            i += 1 + len;
        }
        None
    }
}

/// Hello flags.
pub const HELLO_INVITABLE: u8 = 1;
pub const HELLO_BUSY: u8 = 2;
pub const HELLO_LINKABLE: u8 = 4;
/// It has a touch sensor: a held invite is confirmed by a touch (otherwise by a power cycle).
pub const HELLO_TOUCH: u8 = 8;

/// The Wi-Fi presence hello (design §5.2): plain, broadcast, one hop, never answered.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Hello {
    pub node: NodeId,
    pub mac: [u8; 6],
    pub kind: Kind,
    /// Packed semver (major << 16 | minor << 8 | patch), as `StatusMsg.firmware`.
    pub firmware: u32,
    pub key_hash: KeyHash,
    /// The current one of this lamp's rotating nonces (an invite must name one of them).
    pub nonce: u32,
    /// The channel the lamp's radio is on (its AP's, or where it camps; 0 = none).
    pub channel: u8,
    pub flags: u8,
    /// The low 16 bits of its BLE advertising address (to pair the beacon with this hello).
    pub ble_suffix: u16,
}

impl Hello {
    pub const LEN: usize = 30;

    pub fn encode(&self, out: &mut [u8]) -> Option<usize> {
        W::new(out)
            .u8(T_HELLO)
            .u16(self.node)
            .put(&self.mac)
            .u8(self.kind as u8)
            .u32(self.firmware)
            .put(&self.key_hash)
            .u32(self.nonce)
            .u8(self.channel)
            .u8(self.flags)
            .u16(self.ble_suffix)
            .done()
    }

    pub fn decode(b: &[u8]) -> Option<Hello> {
        let mut r = R::new(b);
        (r.u8()? == T_HELLO).then_some(())?;
        let h = Hello {
            node: r.u16()?,
            mac: r.arr()?,
            kind: Kind::from_u8(r.u8()?),
            firmware: r.u32()?,
            key_hash: r.arr()?,
            nonce: r.u32()?,
            channel: r.u8()?,
            flags: r.u8()?,
            ble_suffix: r.u16()?,
        };
        r.end()?;
        Some(h)
    }
}

/// What the lamp's situation is, for [`duties`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Situation {
    /// In a mesh (a member, or joining one).
    pub in_mesh: bool,
    /// This lamp is its mesh's gateway (it has app connections to the mesh).
    pub gateway: bool,
    /// A control session (wss or the app's BLE link) is open on this lamp.
    pub session: bool,
    /// It holds a BLE mesh link as central.
    pub linked: bool,
    /// A member that hears no mesh on Wi-Fi and has no link (design §7.2): it scans for a
    /// member to link to (its own radio carries nothing for the mesh meanwhile).
    pub orphan: bool,
    /// It lost its link to a member a moment ago ([`crate::ble_leg::BleLeg::relinking`]).
    pub relink: bool,
    /// It is on a router's Wi-Fi: a phone may reach it there at any moment.
    pub on_router: bool,
    /// The gateway asked for nearby reports (the app's Nearby list is open).
    pub asked: bool,
    /// It accepts an invite now (pairing window open, or it is a member).
    pub invitable: bool,
}

/// What a lamp does for discovery (design §5.3).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Duties {
    /// Carry the beacon in the BLE advert.
    pub beacon: bool,
    /// The beacon's busy bit.
    pub busy: bool,
    /// Send Wi-Fi presence hellos.
    pub hello: bool,
    /// BLE scan duty (per mille of time); 0 = never scan.
    pub scan_permille: u16,
}

/// The policy table (design §5.3) as one pure function. The control-link rule is the first
/// two lines: a gateway never scans and drops its beacon while controlled; a lamp with a
/// control session never scans.
pub fn duties(s: &Situation) -> Duties {
    let scan = if s.gateway || s.session {
        0
    } else if s.in_mesh && !s.asked && !s.orphan {
        0
    } else if s.in_mesh && s.orphan && s.relink && !s.on_router {
        SCAN_DUTY_RELINK
    } else {
        SCAN_DUTY_DEFAULT
    };
    Duties { beacon: !(s.gateway && s.session), busy: s.session, hello: !s.in_mesh, scan_permille: scan }
}

/// A lamp's rotating nonces (design §6.2): an invite must name one of the last [`NONCES`],
/// so an invite captured on the air cannot be replayed later.
#[derive(Clone, Copy, Debug, Default)]
pub struct Nonces {
    n: [u32; NONCES],
    at: usize,
    rotated_us: Option<i64>,
}

impl Nonces {
    pub const fn new() -> Nonces {
        Nonces { n: [0; NONCES], at: 0, rotated_us: None }
    }

    /// The current nonce, rotating it when due (`fresh` supplies a new random value).
    pub fn current(&mut self, now_us: i64, fresh: &mut dyn FnMut() -> u32) -> u32 {
        if self.rotated_us.is_none_or(|t| now_us - t >= NONCE_EVERY_US) {
            self.at = (self.at + 1) % NONCES;
            let mut v = fresh();
            if v == 0 {
                v = 1;
            }
            self.n[self.at] = v;
            self.rotated_us = Some(now_us);
        }
        self.n[self.at]
    }

    pub fn honours(&self, nonce: u32) -> bool {
        nonce != 0 && self.n.contains(&nonce)
    }
}

/// Discovery counters (MESH INFO's `[disc]` line).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DiscoStats {
    pub hellos_sent: u32,
    pub hellos_heard: u32,
    pub beacons_heard: u32,
    /// Plain frames of this kind that did not decode.
    pub bad: u32,
}

/// A device's discovery state in its [`crate::MeshStack`]: what its hellos say, when the next
/// one is due, its nonces, and what it heard.
pub struct Disco {
    /// Send presence hellos (the firmware's [`duties`]; the stack also requires no mesh).
    pub hello: bool,
    pub kind: Kind,
    /// The channel the radio is on (the firmware's, each pass).
    pub channel: u8,
    pub ble_suffix: u16,
    /// Hello flags ([`HELLO_INVITABLE`], ...), set by the firmware with the beacon's.
    pub flags: u8,
    pub nonces: Nonces,
    next_hello_us: Option<i64>,
    pub stats: DiscoStats,
    /// The last hello heard (node, rssi, when): MESH INFO and tests until the tables land.
    pub last_hello: Option<(NodeId, i8, i64)>,
    pub last_beacon: Option<(Beacon, i8, i64)>,
}

impl Default for Disco {
    fn default() -> Self {
        Self::new()
    }
}

impl Disco {
    pub const fn new() -> Disco {
        Disco { hello: false, kind: Kind::C6, channel: 0, ble_suffix: 0, flags: 0, nonces: Nonces::new(), next_hello_us: None, stats: DiscoStats { hellos_sent: 0, hellos_heard: 0, beacons_heard: 0, bad: 0 }, last_hello: None, last_beacon: None }
    }

    /// No hello is pending (in a mesh, or hellos off): the next comes at once when re-enabled.
    pub fn disarm(&mut self) {
        self.next_hello_us = None;
    }

    /// The hello due now could not go out: try again at `at_us`.
    pub fn retry(&mut self, at_us: i64) {
        self.next_hello_us = Some(at_us);
    }

    /// Whether a hello would be due now (no state change).
    pub fn hello_ready(&self, now_us: i64) -> bool {
        self.hello && self.next_hello_us.is_none_or(|t| now_us >= t)
    }

    /// Whether a hello is due now (then the next is armed); `jitter_us` (±20 % of the
    /// period) is drawn by the caller. Disarms while hellos are off.
    pub fn hello_due(&mut self, now_us: i64, jitter_us: i64) -> bool {
        if !self.hello {
            self.next_hello_us = None;
            return false;
        }
        let due = *self.next_hello_us.get_or_insert(now_us);
        if now_us < due {
            return false;
        }
        self.next_hello_us = Some(now_us + HELLO_EVERY_US + jitter_us);
        true
    }

    pub fn on_hello(&mut self, now_us: i64, rssi: i8, h: &Hello) {
        self.stats.hellos_heard += 1;
        self.last_hello = Some((h.node, rssi, now_us));
    }

    pub fn on_beacon(&mut self, now_us: i64, rssi: i8, b: &Beacon) {
        self.stats.beacons_heard += 1;
        self.last_beacon = Some((*b, rssi, now_us));
    }
}

#[cfg(test)]
mod tests {
    use super::*;


    #[test]
    fn beacon_round_trips_and_is_found_in_the_advert() {
        let b = Beacon { role: Role::Gateway, invitable: false, busy: true, linkable: true, kind: Kind::P4, mesh_tag: 0xBEEF, node: 0x1234 };
        assert_eq!(Beacon::decode(&b.encode()), Some(b));
        // Golden: flags = role 2 | busy 8 | linkable 16 | kind 1 << 5.
        assert_eq!(b.ad(), [0x09, 0xFF, 0xFF, 0xFF, b'P', 0x3A, 0xBE, 0xEF, 0x12, 0x34]);
        // In the real advert, after Flags and the Improv UUID: 31 bytes exactly.
        let mut adv = [0u8; 31];
        adv[..3].copy_from_slice(&[0x02, 0x01, 0x06]);
        adv[3] = 0x11;
        adv[4] = 0x07;
        adv[21..].copy_from_slice(&b.ad());
        assert_eq!(Beacon::find(&adv), Some(b));
        // The kiosk marker (same company id, 'K') is not a beacon; malformed data is no beacon.
        assert_eq!(Beacon::find(&[0x05, 0xFF, 0xFF, 0xFF, b'K', 1]), None);
        assert_eq!(Beacon::find(&[0x09, 0xFF, 0xFF, 0xFF, b'P', 1]), None);
        assert_eq!(Beacon::find(&[0x00, 0x09]), None);
        assert_eq!(Beacon::find(&[]), None);
    }

    #[test]
    fn mesh_tag_is_never_zero() {
        assert_eq!(mesh_tag(0x5350_4C33), (0x5350 ^ 0x4C33) as u16);
        assert_eq!(mesh_tag(0x1234_1234), 1);
    }

    #[test]
    fn hello_round_trips() {
        let h = Hello { node: 7, mac: [1, 2, 3, 4, 5, 6], kind: Kind::C6, firmware: 0x01_14_02, key_hash: [9; 8], nonce: 0xA5A5_0001, channel: 6, flags: HELLO_INVITABLE | HELLO_LINKABLE, ble_suffix: 0xC0DE };
        let mut b = [0u8; 64];
        let n = h.encode(&mut b).unwrap();
        assert_eq!(n, Hello::LEN);
        assert_eq!(Hello::decode(&b[..n]), Some(h));
        assert_eq!(Hello::decode(&b[..n - 1]), None);
    }

    #[test]
    fn the_gateway_and_controlled_lamps_never_scan() {
        let g = |gateway, session, in_mesh, asked| duties(&Situation { in_mesh, gateway, session, asked, ..Situation::default() });
        // An orphan member scans for a parent; members otherwise scan only while asked.
        assert_eq!(duties(&Situation { in_mesh: true, orphan: true, ..Situation::default() }).scan_permille, SCAN_DUTY_DEFAULT);
        // It just lost its link: harder, but never with somebody controlling it, nor when it
        // hears the mesh on the air after all.
        let lost = Situation { in_mesh: true, orphan: true, relink: true, ..Situation::default() };
        assert_eq!(duties(&lost).scan_permille, SCAN_DUTY_RELINK);
        assert_eq!(duties(&Situation { session: true, ..lost }).scan_permille, 0);
        assert_eq!(duties(&Situation { orphan: false, ..lost }).scan_permille, 0);
        assert_eq!(duties(&Situation { on_router: true, ..lost }).scan_permille, SCAN_DUTY_DEFAULT, "a phone may connect");
        // The control-link rule.
        assert_eq!(g(true, true, true, true), Duties { beacon: false, busy: true, hello: false, scan_permille: 0 });
        assert_eq!(g(true, false, true, true).scan_permille, 0, "a gateway never scans");
        assert!(g(true, false, true, false).beacon, "an idle gateway still says its mesh is here");
        assert_eq!(g(false, true, true, true).scan_permille, 0, "a controlled member never scans");
        assert_eq!(g(false, true, false, false).scan_permille, 0, "nor a lamp being onboarded");
        // Members scan only while asked (a scan window costs mesh frames); a lamp in no mesh
        // scans at the default and says hello.
        assert_eq!(g(false, false, true, false).scan_permille, 0);
        assert_eq!(g(false, false, true, true).scan_permille, SCAN_DUTY_DEFAULT);
        assert_eq!(g(false, false, false, false), Duties { beacon: true, busy: false, hello: true, scan_permille: SCAN_DUTY_DEFAULT });
    }

    #[test]
    fn nonces_rotate_and_the_last_four_are_honoured() {
        let mut n = Nonces::new();
        let mut v = 100u32;
        let mut fresh = || {
            v += 1;
            v
        };
        let a = n.current(0, &mut fresh);
        assert_eq!(n.current(1_000, &mut fresh), a);
        let mut seen = [a; 6];
        for (i, s) in seen.iter_mut().enumerate().skip(1) {
            *s = n.current(i as i64 * NONCE_EVERY_US, &mut fresh);
        }
        assert!(!n.honours(seen[0]) && !n.honours(seen[1]));
        assert!(seen[2..].iter().all(|&x| n.honours(x)));
        assert!(!n.honours(0));
    }
}
