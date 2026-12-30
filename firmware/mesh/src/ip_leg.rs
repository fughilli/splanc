//! The IP leg of a fixture's backhaul (docs/design/mesh-pi-transport.md §2.6): a meshed
//! fixture carries the mesh traffic of **IP-only members** (a host player on a Mac, which
//! cannot send 802.11 action frames; `pimesh serve --gateway`) between the air and the LAN.
//!
//! **Wire.** One UDP datagram on port [`PORT`] is one Splanc 802.11 action frame
//! (`ledmapper_netstack::p2p`, the bytes the C6 puts on the air), as in the M10 IP backhaul
//! (`pi/mesh_radio/src/udp.rs`): one codec on both sides, and the frame's source address is
//! the member's link address. Only unicast datagrams leave the fixture (to the peers that
//! spoke to it): a group-addressed frame next to a live wss drops the app's session.
//!
//! **One backhaul to the stack.** [`WithIp`] is the air backhaul ([`WifiP2p`], reached
//! through `Deref` so the firmware's calls to it are unchanged) plus the leg: a broadcast
//! goes on the air and to every live IP peer; a unicast to an IP peer goes over IP only;
//! frames from IP peers join the air's receive queue. The stack's flood relays across both
//! (the dedup ring keeps that to one copy per packet), so an IP member hears the whole mesh
//! and the whole mesh hears it, through this fixture.
//!
//! **Security: the IP leg is no wider than the air.** Membership stays the mesh's own: a
//! datagram is taken only if it is a Splanc frame of *this* mesh's id, and everything past
//! it is the stack's: sealed frames must pass the envelope (mesh key, counters, replay
//! window), plain ones are only adverts and join requests, which a gateway lists as pending
//! for the admin to admit (with the device key's hash), exactly as for a radio neighbour.
//! What the LAN adds is reach, so the leg bounds it: at most [`PEERS`] IP peers, each bound
//! to one link address and one node id; a per-peer token bucket ([`RX_PER_S`]); IP frames
//! never take the last [`AIR_RESERVE`] slots of the receive queue; and nothing is sent to an
//! address that has not sent us a frame of our mesh in the last [`PEER_LIVE_US`].
//!
//! **Finding the mesh** ([`KIND_IP_HELLO`]): a member not yet provisioned does not know the
//! mesh id, and the leg takes nothing without it, so it asks: a hello frame (kind 2, empty)
//! is answered with this mesh's id and channel (what every advert on the air says in clear),
//! at most every [`HELLO_EVERY_US`] (a reply is no larger than the request: no amplifier).
//! It then asks to join that mesh, by approval.
//!
//! **RAM.** The peers and a small TX ring ([`TXQ`] frames, ~1.1 KB) live inside the mesh's
//! heap block (none while the mesh is off); received frames share the air's queue. TX is
//! queued during the tick and sent by [`WithIp::flush`] from the transport's own stack after
//! it (the tick's stack has no room for a CCMP-encrypting send).

use core::ops::{Deref, DerefMut};

use ledmapper_netstack::p2p;

use crate::backhaul::{Backhaul, BackhaulId, Busy, NodeId, RxMeta, TxClass, TxStamp};
use crate::envelope::Header;
use crate::ranging::LinkRange;
use crate::topo::Link;
use crate::wifi_p2p::{WifiP2p, FRAME_MAX, MTU};

/// The UDP port (the M10 IP backhaul's).
pub const PORT: u16 = 47_811;
/// IP peers served at once.
pub const PEERS: usize = 2;
/// Frames waiting for [`WithIp::flush`].
pub const TXQ: usize = 4;
/// An IP peer is live (we send to it) this long after its last frame of our mesh.
pub const PEER_LIVE_US: i64 = 10_000_000;
/// Frames per second an IP peer may hand the mesh (sustained), and its burst.
pub const RX_PER_S: u32 = 200;
pub const RX_BURST: u32 = 32;
/// Receive-queue slots IP frames leave free for the air.
pub const AIR_RESERVE: usize = 2;
/// The RSSI the topology shows for an IP link (strong: it is not a radio link).
pub const IP_RSSI: i8 = -30;
/// Frame kind of the IP leg's hello (request: empty; reply: mesh id BE, channel). Never on
/// the air.
pub const KIND_IP_HELLO: u8 = 0x02;
/// A peer that only said hello hears discovery for this long after its last one.
pub const HELLO_LIVE_US: i64 = 5_000_000;
/// Hello replies at most this often.
pub const HELLO_EVERY_US: i64 = 200_000;
/// The backhaul id frames from the IP leg carry.
pub const IP_BACKHAUL: BackhaulId = BackhaulId(1);

/// A UDP endpoint.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct IpAddr {
    pub ip: [u8; 4],
    pub port: u16,
}

/// Sends one datagram (the firmware's netstack, a socket on the host, a fake in tests).
/// `l2`: the peer's link address as last seen, if known (saves a neighbour-table miss).
pub trait IpLink {
    fn send(&mut self, to: &IpAddr, l2: Option<&[u8; 6]>, datagram: &[u8]) -> bool;
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct IpPeer {
    pub addr: IpAddr,
    /// Its link address (the frames' source) and node id (the envelope's source).
    pub mac: [u8; 6],
    pub id: NodeId,
    /// The L2 source its datagrams arrived from (the AP relays them unchanged on a BSS).
    pub l2: Option<[u8; 6]>,
    pub first_us: i64,
    pub last_us: i64,
    pub rx: u32,
    pub tx_ok: u32,
    pub tx_fail: u32,
    /// It sent a frame of our mesh (its node id is the envelope's). Before that it only
    /// asked (a hello): it hears discovery (adverts, beacons), nothing else, for
    /// [`HELLO_LIVE_US`], and gives way to any other peer.
    pub confirmed: bool,
    /// The guard opened a frame of it ([`Backhaul::opened`]): only then a neighbour in
    /// [`Backhaul::links`] (`confirmed` needs only the clear header's mesh id).
    pub proven: bool,
    /// Token bucket, in frames x 1000.
    tokens_m: u32,
    refill_us: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct IpStats {
    pub rx: u32,
    pub rx_taken: u32,
    pub rx_off: u32,
    pub rx_not_splanc: u32,
    pub rx_other_mesh: u32,
    /// A known peer's frame from another link address or node id, or our own id.
    pub rx_bad_src: u32,
    pub rx_no_slot: u32,
    pub rx_limited: u32,
    pub rx_full: u32,
    pub hellos: u32,
    pub tx: u32,
    pub tx_full: u32,
    pub tx_err: u32,
    pub peers_added: u32,
}

#[derive(Clone, Copy)]
struct TxSlot {
    len: u16,
    /// Discovery (adverts, beacons, plain membership): also for peers that only said hello.
    disc: bool,
    /// A peer index, or [`ALL`].
    to: u8,
    buf: [u8; FRAME_MAX],
}

const ALL: u8 = 0xff;

/// The leg's own state (no radio of its own: see [`WithIp`]).
pub struct IpLeg {
    /// Off: IP datagrams are dropped and nothing is sent (console `MESH IP off`).
    pub enabled: bool,
    pub stats: IpStats,
    pub peers: [Option<IpPeer>; PEERS],
    /// The newest clock reading seen (`send` has no clock argument).
    pub now_us: i64,
    /// A hello to answer (where, its link source, its sender's address) and when the last
    /// answer went.
    hello: Option<(IpAddr, Option<[u8; 6]>, [u8; 6])>,
    hello_us: i64,
    seq: u16,
    txq: [TxSlot; TXQ],
    tx_head: usize,
    tx_len: usize,
}

impl IpLeg {
    pub const fn new() -> IpLeg {
        IpLeg { enabled: true, stats: IpStats { rx: 0, rx_taken: 0, rx_off: 0, rx_not_splanc: 0, rx_other_mesh: 0, rx_bad_src: 0, rx_no_slot: 0, rx_limited: 0, rx_full: 0, hellos: 0, tx: 0, tx_full: 0, tx_err: 0, peers_added: 0 }, peers: [None; PEERS], now_us: 0, hello: None, hello_us: i64::MIN / 2, seq: 0, txq: [TxSlot { len: 0, disc: false, to: ALL, buf: [0; FRAME_MAX] }; TXQ], tx_head: 0, tx_len: 0 }
    }

    fn live(p: &IpPeer, now_us: i64) -> bool {
        now_us - p.last_us < if p.confirmed { PEER_LIVE_US } else { HELLO_LIVE_US }
    }

    /// Live IP peers (members, or devices asking to join, that sent a frame of our mesh).
    pub fn live_peers(&self, now_us: i64) -> impl Iterator<Item = &IpPeer> {
        self.peers.iter().flatten().filter(move |p| p.confirmed && Self::live(p, now_us))
    }

    /// Anyone discovery goes to (live peers and recent hellos).
    fn listeners(&self, now_us: i64) -> bool {
        self.peers.iter().flatten().any(|p| Self::live(p, now_us))
    }

    pub(crate) fn peer_of(&self, id: NodeId, now_us: i64) -> Option<usize> {
        self.peers.iter().position(|p| p.is_some_and(|p| p.confirmed && p.id == id && Self::live(&p, now_us)))
    }

    /// A slot for a new peer: free, stale, or the oldest that only said hello.
    fn free_slot(&self, now_us: i64) -> Option<usize> {
        self.peers.iter().position(|q| q.is_none_or(|q| !Self::live(&q, now_us))).or_else(|| {
            (0..PEERS).filter(|&i| self.peers[i].is_some_and(|q| !q.confirmed)).min_by_key(|&i| self.peers[i].map_or(0, |q| q.last_us))
        })
    }

    /// Frames queued for [`WithIp::flush`].
    pub fn tx_pending(&self) -> usize {
        self.tx_len
    }

    fn queue(&mut self, mac: &[u8; 6], frame: &[u8], to: u8, da: [u8; 6], disc: bool) -> bool {
        if self.tx_len == TXQ {
            self.stats.tx_full += 1;
            return false;
        }
        let i = (self.tx_head + self.tx_len) % TXQ;
        let seq = self.seq;
        self.seq = (self.seq + 1) & 0x0fff;
        let s = &mut self.txq[i];
        let Some(n) = p2p::encode(&da, mac, seq, p2p::KIND_MESH_V1, frame, &mut s.buf) else {
            self.stats.tx_err += 1;
            return false;
        };
        s.len = n as u16;
        s.to = to;
        s.disc = disc;
        self.tx_len += 1;
        true
    }

    /// Take a peer's frame against its bucket.
    fn admit_rate(p: &mut IpPeer, now_us: i64) -> bool {
        let dt = (now_us - p.refill_us).clamp(0, 1_000_000) as u64;
        p.refill_us = now_us;
        let cap = RX_BURST * 1000;
        p.tokens_m = (p.tokens_m as u64 + dt * RX_PER_S as u64 / 1000).min(cap as u64) as u32;
        if p.tokens_m < 1000 {
            return false;
        }
        p.tokens_m -= 1000;
        true
    }
}

impl Default for IpLeg {
    fn default() -> Self {
        Self::new()
    }
}

/// The air backhaul with the IP leg beside it: what a fixture's stack runs on.
pub struct WithIp {
    pub air: WifiP2p,
    pub ip: IpLeg,
}

impl Deref for WithIp {
    type Target = WifiP2p;
    fn deref(&self) -> &WifiP2p {
        &self.air
    }
}

impl DerefMut for WithIp {
    fn deref_mut(&mut self) -> &mut WifiP2p {
        &mut self.air
    }
}

impl WithIp {
    pub fn new(air: WifiP2p) -> WithIp {
        WithIp { air, ip: IpLeg::new() }
    }

    /// One UDP datagram to [`PORT`] from `from` (`l2`: its link source), received at
    /// `now_us`. True if it went to the mesh.
    pub fn on_ip(&mut self, now_us: i64, from: IpAddr, l2: Option<[u8; 6]>, datagram: &[u8]) -> bool {
        let ip = &mut self.ip;
        ip.now_us = ip.now_us.max(now_us);
        ip.stats.rx += 1;
        if !ip.enabled {
            ip.stats.rx_off += 1;
            return false;
        }
        if let Some(p) = p2p::parse(datagram).filter(|p| p.kind == KIND_IP_HELLO) {
            if self.air.cfg.mesh_id.is_none() || now_us - ip.hello_us < HELLO_EVERY_US {
                return false;
            }
            ip.hello_us = now_us;
            ip.hello = Some((from, l2, p.sa));
            // It listens for discovery a while (it needs an advert to ask to join).
            match ip.peers.iter().position(|q| q.is_some_and(|q| q.addr == from)) {
                Some(i) => {
                    let q = ip.peers[i].as_mut().unwrap();
                    if q.mac == p.sa {
                        q.last_us = now_us;
                    }
                }
                None => {
                    if let Some(i) = ip.free_slot(now_us) {
                        let id = crate::wifi_p2p::node_id_from_mac(&p.sa);
                        ip.peers[i] = Some(IpPeer { addr: from, mac: p.sa, id, l2, first_us: now_us, last_us: now_us, refill_us: now_us, tokens_m: RX_BURST * 1000, ..IpPeer::default() });
                    }
                }
            }
            return false;
        }
        let Some(p) = p2p::parse(datagram).filter(|p| p.kind == p2p::KIND_MESH_V1 && p.payload.len() <= MTU) else {
            ip.stats.rx_not_splanc += 1;
            return false;
        };
        let Ok(h) = Header::decode(p.payload) else {
            ip.stats.rx_not_splanc += 1;
            return false;
        };
        // Only this mesh's frames (before provisioning: none, the mesh id is unknown).
        if self.air.cfg.mesh_id != Some(h.mesh_id) {
            ip.stats.rx_other_mesh += 1;
            return false;
        }
        let me = crate::wifi_p2p::node_id_from_mac(&self.air.cfg.mac);
        if p.sa == self.air.cfg.mac || h.src == me {
            ip.stats.rx_bad_src += 1;
            return false;
        }
        // The peer: by address; a known link address that moved (a new DHCP lease) keeps
        // its slot; a new one takes a free or stale slot.
        let i = match ip.peers.iter().position(|q| q.is_some_and(|q| q.addr == from)) {
            Some(i) => {
                let q = ip.peers[i].as_ref().unwrap();
                let claimed = ip.peers.iter().enumerate().any(|(j, o)| j != i && o.is_some_and(|o| o.confirmed && o.id == h.src && IpLeg::live(&o, now_us)));
                if q.mac != p.sa || (q.confirmed && q.id != h.src) || (!q.confirmed && claimed) {
                    ip.stats.rx_bad_src += 1;
                    return false;
                }
                if !q.confirmed {
                    ip.stats.peers_added += 1;
                }
                let q = ip.peers[i].as_mut().unwrap();
                q.id = h.src;
                q.confirmed = true;
                i
            }
            None => {
                let moved = ip.peers.iter().position(|q| q.is_some_and(|q| q.confirmed && q.mac == p.sa && q.id == h.src));
                let i = match moved.or_else(|| ip.free_slot(now_us)) {
                    Some(i) => i,
                    None => {
                        ip.stats.rx_no_slot += 1;
                        return false;
                    }
                };
                // Another live peer already speaks for this node id: not a second path.
                if moved.is_none() && ip.peers.iter().flatten().any(|q| q.confirmed && q.id == h.src && IpLeg::live(q, now_us)) {
                    ip.stats.rx_bad_src += 1;
                    return false;
                }
                match (moved, ip.peers[i].as_mut()) {
                    (Some(_), Some(q)) => q.addr = from,
                    _ => {
                        ip.stats.peers_added += 1;
                        ip.peers[i] = Some(IpPeer { addr: from, mac: p.sa, id: h.src, confirmed: true, first_us: now_us, last_us: now_us, refill_us: now_us, tokens_m: RX_BURST * 1000, ..IpPeer::default() });
                    }
                }
                i
            }
        };
        let q = ip.peers[i].as_mut().unwrap();
        if !IpLeg::admit_rate(q, now_us) {
            ip.stats.rx_limited += 1;
            return false;
        }
        q.last_us = now_us;
        q.rx += 1;
        if l2.is_some() {
            q.l2 = l2;
        }
        let meta = RxMeta { len: p.payload.len(), rssi_dbm: IP_RSSI, rx_us: now_us, air_us: 0, src_mac: p.sa, backhaul: IP_BACKHAUL };
        if !self.air.inject(meta, p.payload, AIR_RESERVE) {
            ip.stats.rx_full += 1;
            return false;
        }
        ip.stats.rx_taken += 1;
        true
    }

    /// Send what the tick queued for IP peers (call outside the tick, on a stack with room
    /// for the link's send). Returns how many datagrams went out.
    pub fn flush(&mut self, now_us: i64, link: &mut dyn IpLink) -> usize {
        let ip = &mut self.ip;
        ip.now_us = ip.now_us.max(now_us);
        let mut n = 0;
        if let (Some((to, l2, sa)), Some(id)) = (ip.hello.take(), self.air.cfg.mesh_id) {
            let mut body = [0u8; 5];
            body[..4].copy_from_slice(&id.to_be_bytes());
            body[4] = self.air.channel();
            let mut f = [0u8; p2p::OVERHEAD + 5];
            if let Some(len) = p2p::encode(&sa, &self.air.cfg.mac, 0, KIND_IP_HELLO, &body, &mut f) {
                if link.send(&to, l2.as_ref(), &f[..len]) {
                    ip.stats.hellos += 1;
                    n += 1;
                }
            }
        }
        while ip.tx_len > 0 {
            let s = ip.txq[ip.tx_head];
            ip.tx_head = (ip.tx_head + 1) % TXQ;
            ip.tx_len -= 1;
            if !ip.enabled {
                continue;
            }
            for (j, slot) in ip.peers.iter_mut().enumerate() {
                let Some(q) = slot.as_mut() else { continue };
                if !IpLeg::live(q, now_us) || (!q.confirmed && !s.disc) || (s.to != ALL && s.to as usize != j) {
                    continue;
                }
                let mut b = s.buf;
                if s.to == ALL {
                    // A broadcast goes to each peer as a unicast to it.
                    b[4..10].copy_from_slice(&q.mac);
                }
                if link.send(&q.addr, q.l2.as_ref(), &b[..s.len as usize]) {
                    q.tx_ok += 1;
                    ip.stats.tx += 1;
                    n += 1;
                } else {
                    q.tx_fail += 1;
                    ip.stats.tx_err += 1;
                }
            }
        }
        n
    }
}

impl Backhaul for WithIp {
    fn mtu(&self) -> usize {
        MTU
    }

    fn send(&mut self, frame: &[u8], dst: Option<NodeId>) -> Result<(), Busy> {
        self.send_class(frame, dst, TxClass::Data)
    }

    fn send_class(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass) -> Result<(), Busy> {
        let now = self.air_now();
        let mac = self.air.cfg.mac;
        // A unicast to an IP peer: over IP only.
        if let Some(i) = dst.and_then(|d| self.ip.peer_of(d, now)) {
            if !self.ip.enabled {
                return Err(Busy);
            }
            let da = self.ip.peers[i].unwrap().mac;
            return if self.ip.queue(&mac, frame, i as u8, da, false) { Ok(()) } else { Err(Busy) };
        }
        let r = self.air.send_class(frame, dst, class);
        // Everything else that is not a radio-only exchange reaches the IP peers too (an
        // unknown unicast goes to everyone on the air as well: the link frame names it).
        let to_air_only = class == TxClass::Range || dst.is_some_and(|d| self.air.neighbour(d).is_some());
        let disc = class == TxClass::Discovery;
        let any = if disc { self.ip.listeners(now) } else { self.ip.live_peers(now).next().is_some() };
        if self.ip.enabled && !to_air_only && any {
            self.ip.queue(&mac, frame, ALL, p2p::BROADCAST, disc);
        }
        r
    }

    fn take_tx_stamp(&mut self) -> Option<TxStamp> {
        self.air.take_tx_stamp()
    }

    fn peer_away(&mut self, now_us: i64, node: NodeId) {
        self.air.peer_away(now_us, node);
    }

    fn opened(&mut self, now_us: i64, meta: &RxMeta, src: NodeId) {
        if meta.backhaul != IP_BACKHAUL {
            return self.air.opened(now_us, meta, src);
        }
        if let Some(q) = self.ip.peers.iter_mut().flatten().find(|q| q.confirmed && q.mac == meta.src_mac && q.id == src) {
            q.proven = true;
        }
    }

    fn set_readable(&mut self, r: crate::backhaul::Readable) {
        self.air.set_readable(r);
    }

    fn set_mesh(&mut self, mesh_id: Option<u32>) {
        if self.air.cfg.mesh_id != mesh_id {
            self.ip.peers = [None; PEERS]; // another mesh's hosts
            self.ip.hello = None;
        }
        self.air.set_mesh(mesh_id);
    }

    fn links(&self, now_us: i64, out: &mut [Link]) -> usize {
        let mut n = self.air.links(now_us, out);
        for q in self.ip.live_peers(now_us).filter(|q| q.proven) {
            if n == out.len() {
                // Full of radio links: the IP peer replaces the weakest.
                if let Some(last) = out.last_mut() {
                    *last = Link { node: q.id, rssi: IP_RSSI, tx_pct: Link::tx_pct_of(q.tx_ok, q.tx_fail), range: None };
                }
                continue;
            }
            out[n] = Link { node: q.id, rssi: IP_RSSI, tx_pct: Link::tx_pct_of(q.tx_ok, q.tx_fail), range: None };
            n += 1;
        }
        n
    }

    fn range_out(&mut self, now_us: i64, out: &mut [u8]) -> Option<(NodeId, usize)> {
        self.air.range_out(now_us, out)
    }

    fn range_in(&mut self, now_us: i64, from: NodeId, body: &[u8]) {
        self.air.range_in(now_us, from, body)
    }

    fn link_range(&self, now_us: i64, node: NodeId) -> Option<LinkRange> {
        self.air.link_range(now_us, node)
    }

    fn recv(&mut self, buf: &mut [u8]) -> Option<RxMeta> {
        self.air.recv(buf)
    }

    fn may_send(&self, now_us: i64) -> bool {
        self.air.may_send(now_us)
    }
}

impl WithIp {
    fn air_now(&self) -> i64 {
        self.air.now_us().max(self.ip.now_us)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi_p2p::P2pConfig;
    use std::vec::Vec;

    const GW: [u8; 6] = [0x02, 0, 0, 0, 0x10, 0x01];
    const HOST: [u8; 6] = [0x02, 0xaa, 0, 0, 0x20, 0x02];
    const MESH: u32 = 0x5350_4c42;
    const HOST_ADDR: IpAddr = IpAddr { ip: [10, 0, 0, 9], port: 47811 };

    #[derive(Default)]
    struct Sent(Vec<(IpAddr, Vec<u8>)>);
    impl IpLink for Sent {
        fn send(&mut self, to: &IpAddr, _l2: Option<&[u8; 6]>, d: &[u8]) -> bool {
            self.0.push((*to, d.to_vec()));
            true
        }
    }

    fn gw() -> WithIp {
        let mut cfg = P2pConfig::new(GW);
        cfg.mesh_id = Some(MESH);
        WithIp::new(WifiP2p::new(cfg, 6))
    }

    fn datagram(mesh: u32, src: NodeId, sa: [u8; 6]) -> Vec<u8> {
        use crate::envelope::{seal, MicLen};
        let h = Header { mesh_id: mesh, epoch: 0, src, counter: 1, long: false };
        let mut env = [0u8; 64];
        let n = seal(&[1; 16], MicLen::M8, &h, b"join", &mut env).unwrap();
        let mut f = [0u8; FRAME_MAX];
        let m = p2p::encode(&p2p::BROADCAST, &sa, 1, p2p::KIND_MESH_V1, &env[..n], &mut f).unwrap();
        f[..m].to_vec()
    }

    #[test]
    fn takes_only_its_own_meshs_frames_and_binds_the_peer() {
        let mut w = gw();
        assert!(!w.on_ip(0, HOST_ADDR, None, b"hello"), "not a Splanc frame");
        assert!(!w.on_ip(0, HOST_ADDR, None, &datagram(MESH + 1, 0x2002, HOST)), "another mesh");
        assert!(w.on_ip(0, HOST_ADDR, None, &datagram(MESH, 0x2002, HOST)));
        let mut b = [0u8; MTU];
        let m = w.recv(&mut b).expect("queued for the mesh");
        assert_eq!((m.src_mac, m.backhaul, m.rssi_dbm), (HOST, IP_BACKHAUL, IP_RSSI));
        // The same address cannot speak for another node or link address.
        assert!(!w.on_ip(1, HOST_ADDR, None, &datagram(MESH, 0x3003, HOST)));
        assert!(!w.on_ip(1, HOST_ADDR, None, &datagram(MESH, 0x2002, [2, 0, 0, 0, 0, 3])));
        // Nor can a second address claim the live node id.
        let other = IpAddr { ip: [10, 0, 0, 77], port: 5000 };
        assert!(!w.on_ip(1, other, None, &datagram(MESH, 0x2002, [2, 0, 0, 0, 0, 4])));
        // Our own id is never taken from the LAN.
        let me = crate::wifi_p2p::node_id_from_mac(&GW);
        assert!(!w.on_ip(1, other, None, &datagram(MESH, me, [2, 0, 0, 0, 0, 4])));
        assert_eq!(w.ip.stats.rx_bad_src, 4);
        // A member's new lease keeps its slot.
        let moved = IpAddr { ip: [10, 0, 0, 10], port: 47811 };
        assert!(w.on_ip(2, moved, None, &datagram(MESH, 0x2002, HOST)));
        assert_eq!(w.ip.live_peers(2).count(), 1);
        assert_eq!(w.ip.peers.iter().flatten().next().unwrap().addr, moved);
    }

    #[test]
    fn peers_are_capped_and_rate_limited_and_the_air_keeps_its_slots() {
        let mut w = gw();
        for k in 0..PEERS as u8 + 1 {
            let a = IpAddr { ip: [10, 0, 0, 20 + k], port: 47811 };
            let ok = w.on_ip(0, a, None, &datagram(MESH, 0x4000 + k as u16, [2, 0, 0, 0, 1, k]));
            assert_eq!(ok, (k as usize) < PEERS, "peer {k}");
        }
        assert_eq!(w.ip.stats.rx_no_slot, 1);
        // The air's queue: IP frames stop short of the reserve.
        let a = IpAddr { ip: [10, 0, 0, 20], port: 47811 };
        let mut taken = 1;
        for _ in 0..20 {
            taken += w.on_ip(0, a, None, &datagram(MESH, 0x4000, [2, 0, 0, 0, 1, 0])) as usize;
        }
        assert_eq!(taken + 1, crate::wifi_p2p::RXQ - AIR_RESERVE, "two peers' frames, the reserve left");
        let mut b = [0u8; MTU];
        while w.recv(&mut b).is_some() {}
        // A burst past the bucket is limited; it refills with time.
        let mut ok = 0;
        for _ in 0..(RX_BURST * 2) {
            ok += w.on_ip(0, a, None, &datagram(MESH, 0x4000, [2, 0, 0, 0, 1, 0])) as u32;
            while w.recv(&mut b).is_some() {}
        }
        assert!(ok < RX_BURST, "limited: {ok}");
        assert!(w.ip.stats.rx_limited > 0);
        assert!(w.on_ip(1_000_000, a, None, &datagram(MESH, 0x4000, [2, 0, 0, 0, 1, 0])), "refilled");
    }

    #[test]
    fn sends_broadcasts_to_live_peers_and_unicasts_over_ip_only() {
        let mut w = gw();
        let mut link = Sent::default();
        // No peer yet: nothing for IP.
        w.send(&[0x53; 40], None).unwrap();
        assert_eq!(w.ip.tx_pending(), 0);
        assert!(w.on_ip(0, HOST_ADDR, None, &datagram(MESH, 0x2002, HOST)));
        w.send(&[0x53; 40], None).unwrap();
        assert_eq!(w.air.tx_pending(), 2, "the broadcasts on the air");
        w.send(&[0x54; 40], Some(0x2002)).unwrap();
        assert_eq!(w.air.tx_pending(), 2, "the IP peer's unicast is not on the air");
        assert_eq!(w.flush(0, &mut link), 2);
        let (to, f) = &link.0[0];
        assert_eq!(*to, HOST_ADDR);
        let p = p2p::parse(f).unwrap();
        assert_eq!((p.da, p.sa, p.payload), (HOST, GW, &[0x53u8; 40][..]), "a unicast datagram to the peer");
        assert_eq!(p2p::parse(&link.0[1].1).unwrap().payload, &[0x54u8; 40][..]);
        // Ranging never leaves the air; a stale peer gets nothing.
        w.send_class(&[1; 20], None, TxClass::Range).unwrap();
        assert_eq!(w.ip.tx_pending(), 0);
        w.ip.now_us = PEER_LIVE_US + 1;
        w.send(&[0x55; 40], None).ok();
        assert_eq!(w.flush(PEER_LIVE_US + 1, &mut link), 0);
        // The topology lists the IP link once the guard opened a frame the peer sealed (its
        // datagrams only named this mesh's id in their clear header).
        let mut l = [Link::default(); 4];
        assert_eq!(w.links(0, &mut l), 0);
        let meta = RxMeta { len: 0, rssi_dbm: 0, rx_us: 0, air_us: 0, src_mac: HOST, backhaul: IP_BACKHAUL };
        w.opened(0, &meta, 0x3003);
        assert_eq!(w.links(0, &mut l), 0, "another node's frame proves nothing");
        w.opened(0, &meta, 0x2002);
        assert_eq!(w.links(0, &mut l), 1);
        assert_eq!((l[0].node, l[0].rssi), (0x2002, IP_RSSI));
    }

    #[test]
    fn a_hello_is_answered_with_the_mesh_id_and_channel() {
        let mut w = gw();
        let mut link = Sent::default();
        let mut f = [0u8; 64];
        let n = p2p::encode(&p2p::BROADCAST, &HOST, 0, KIND_IP_HELLO, &[], &mut f).unwrap();
        assert!(!w.on_ip(0, HOST_ADDR, None, &f[..n]), "not a mesh frame");
        assert!(!w.on_ip(1, HOST_ADDR, None, &f[..n]));
        assert_eq!(w.flush(1, &mut link), 1, "one answer for the two (rate limit)");
        let p = p2p::parse(&link.0[0].1).unwrap();
        assert_eq!((p.kind, p.da, p.sa), (KIND_IP_HELLO, HOST, GW));
        assert_eq!(p.payload, &[0x53, 0x50, 0x4c, 0x42, 6]);
        assert_eq!(w.ip.live_peers(1).count(), 0, "a hello does not make a peer");
        // It hears discovery only, for a while.
        w.send_class(&[0x41; 30], None, TxClass::Discovery).unwrap();
        w.send(&[0x42; 30], None).unwrap();
        link.0.clear();
        assert_eq!(w.flush(2, &mut link), 1);
        assert_eq!(p2p::parse(&link.0[0].1).unwrap().payload, &[0x41u8; 30][..]);
        w.send_class(&[0x41; 30], None, TxClass::Discovery).unwrap();
        assert_eq!(w.flush(HELLO_LIVE_US + 2, &mut link), 0, "then nothing");
        // Its first frame of our mesh makes it a peer.
        assert!(w.on_ip(HELLO_LIVE_US, HOST_ADDR, None, &datagram(MESH, 0x2002, HOST)));
        assert_eq!(w.ip.live_peers(HELLO_LIVE_US).count(), 1);
        // Unprovisioned: nothing to say.
        w.air.cfg.mesh_id = None;
        assert!(!w.on_ip(HELLO_EVERY_US * 2, HOST_ADDR, None, &f[..n]));
        assert_eq!(w.flush(HELLO_EVERY_US * 2, &mut link), 0);
    }

    #[test]
    fn off_drops_both_ways() {
        let mut w = gw();
        w.ip.enabled = false;
        assert!(!w.on_ip(0, HOST_ADDR, None, &datagram(MESH, 0x2002, HOST)));
        assert_eq!(w.ip.stats.rx_off, 1);
    }
}
