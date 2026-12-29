//! Simulated gateway fixtures for host-member tests (docs/design/mesh-pi-transport.md §2.6):
//! two C6-like fixtures running the firmware's exact backhaul (`WithIp` over `WifiP2p`) on a
//! simulated air, `a` with its IP leg on a localhost UDP socket (the netstack's UDP 47811).
//! A host member under test (`bridge::IpMember`, the host player's) points its gateway at
//! [`SimMesh::gateway_addr`] and is driven on the same simulated clock. Used by this crate's
//! host_gateway_tests and by //pi/player_rs's firmware-engine test.

use std::cell::RefCell;
use std::collections::VecDeque;
use std::net::{SocketAddr, UdpSocket};
use std::rc::Rc;

use splanc_mesh::crypto::DeviceKey;
use splanc_mesh::gateway::{ReplyMsg, Status};
use splanc_mesh::host_keys::{AdminSigner, HostKey, TestRng};
use splanc_mesh::ip_leg::{IpAddr, IpLink, WithIp};
use splanc_mesh::membership::{Credentials, ProvisionSource};
use splanc_mesh::stack::{Event, StackConfig};
use splanc_mesh::wifi_p2p::{node_id_from_mac, P2pConfig, Radio, TxResult, WifiP2p};
use splanc_mesh::{MeshStack, NodeId};

use crate::bridge::{NoFlash, RamBlobs, P};

pub type C6 = MeshStack<WithIp, P, HostKey, TestRng>;

pub const MESH: u32 = 0x5350_4c42;
pub const SECRET: [u8; 32] = [9; 32];
pub const A_MAC: [u8; 6] = [0x02, 0, 0, 0, 0x10, 0x01];
pub const B_MAC: [u8; 6] = [0x02, 0, 0, 0, 0x10, 0x02];
/// The admin's secret (its signer: [`SimMesh::admin`]).
pub const ADMIN_SECRET: [u8; 16] = [3; 16];

/// The simulated air between the C6s: every armed frame reaches the other node's queue.
type Inbox = Rc<RefCell<VecDeque<Vec<u8>>>>;

pub struct AirMac {
    to: Inbox,
    pending: bool,
    t: i64,
}

impl Radio for AirMac {
    fn tx_idle(&mut self, _now_us: i64) -> bool {
        !self.pending
    }
    fn arm(&mut self, frame: &mut [u8], _rate: u8, _ack: bool, _retry: bool) -> bool {
        self.to.borrow_mut().push_back(frame.to_vec());
        self.pending = true;
        true
    }
    fn tx_done(&mut self) -> Option<TxResult> {
        std::mem::take(&mut self.pending).then_some(TxResult::Ok)
    }
    fn hold(&mut self, _now_us: i64, _us: u32) {}
    fn now_us(&mut self) -> Option<i64> {
        Some(self.t)
    }
}

/// The netstack's UDP for the gateway: one socket on localhost.
pub struct GwUdp {
    sock: UdpSocket,
    pub sent: u32,
}

impl IpLink for GwUdp {
    fn send(&mut self, to: &IpAddr, _l2: Option<&[u8; 6]>, d: &[u8]) -> bool {
        let a = SocketAddr::from((to.ip, to.port));
        self.sent += 1;
        self.sock.send_to(d, a).is_ok()
    }
}

/// One simulated C6 fixture: its stack and what its firmware saw.
pub struct SimFixture {
    pub stack: C6,
    mac: AirMac,
    inbox: Inbox,
    pub store: RamBlobs,
    pub pending: Vec<splanc_mesh::msg::PendingJoin>,
    pub replies: Vec<ReplyMsg>,
    pub fetched: Option<u32>,
}

fn fixture(mac: [u8; 6], seed: u64, to: Inbox, inbox: Inbox) -> SimFixture {
    let mut cfg = P2pConfig::new(mac);
    cfg.mesh_id = Some(MESH);
    let bh = WithIp::new(WifiP2p::new(cfg, 6));
    let mut stack: C6 = MeshStack::new(node_id_from_mac(&mac), mac, bh, HostKey::from_seed(seed), TestRng(seed + 7), StackConfig::default()).unwrap();
    let admin = AdminSigner::from_secret(&[3; 16], MESH);
    stack.provision(0, &Credentials { mesh_id: MESH, channel: 6, site_secret: Some(SECRET), admin_key: Some(admin.public()), ..Credentials::default() }, ProvisionSource::App);
    SimFixture { stack, mac: AirMac { to, pending: false, t: 0 }, inbox, store: RamBlobs::default(), pending: Vec::new(), replies: Vec::new(), fetched: None }
}

fn tick_fx(f: &mut SimFixture, t: i64) {
    f.mac.t = t;
    // The air: what the other node armed, with an RX vector (RSSI -50, stamped now).
    while let Some(fr) = f.inbox.borrow_mut().pop_front() {
        let mut v = [0u8; 92]; // the RX vector (ledmapper_netstack::p2p::RXV_LEN)
        v[0] = (-50i8) as u8;
        v[12..16].copy_from_slice(&(t as u32).to_le_bytes());
        f.stack.node.backhaul.on_frame(t, &fr, Some(&v));
    }
    let mut scratch = vec![0u8; f.stack.scratch_len()];
    let (pending, replies, fetched) = (&mut f.pending, &mut f.replies, &mut f.fetched);
    let mut mark = None;
    // What a C6 member answers after dispatching (mesh_gw.rs / mesh_blob.rs): OK.
    let mut answer: Vec<(NodeId, ReplyMsg)> = Vec::new();
    f.stack.tick_blobs(t, &mut NoFlash, &mut f.store, &mut scratch, &mut |e| match e {
        Event::Pending(p) => pending.push(p),
        Event::PersistCounter(m) => mark = Some(m),
        Event::Packet { body, .. } => {
            if let Some(r) = ReplyMsg::decode(body) {
                replies.push(r);
            }
        }
        Event::Fetched { op_id, .. } => *fetched = Some(op_id),
        Event::Control { origin, header, .. } if header.want_reply() => answer.push((origin, ReplyMsg { op_id: header.op_id, status: Status::Ok, arm: 31, code: 0 })),
        Event::Scene { origin, msg, .. } if msg.want_reply() => answer.push((origin, ReplyMsg { op_id: msg.op_id, status: Status::Ok, arm: 21, code: 0 })),
        _ => {}
    });
    for (o, r) in answer {
        let _ = f.stack.reply(o, &r);
    }
    if let Some(m) = mark {
        f.stack.node.guard.counter_reserved(m);
    }
    f.stack.run_crypto(t);
    f.stack.node.backhaul.pump(t, &mut f.mac);
}

/// Two fixtures, `a` the host's gateway (its IP leg on a localhost socket), `b` its air
/// neighbour; both provisioned with the site secret and the admin key (they form a closed
/// mesh by themselves).
pub struct SimMesh {
    pub t: i64,
    pub a: SimFixture,
    pub b: SimFixture,
    gw_sock: UdpSocket,
    pub gw_udp: GwUdp,
    pub admin: AdminSigner,
}

impl Default for SimMesh {
    fn default() -> Self {
        Self::new()
    }
}

impl SimMesh {
    pub fn new() -> SimMesh {
        let ab: Inbox = Rc::default();
        let ba: Inbox = Rc::default();
        let a = fixture(A_MAC, 1, ab.clone(), ba.clone());
        let b = fixture(B_MAC, 2, ba, ab);
        let gw_sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        gw_sock.set_nonblocking(true).unwrap();
        let gw_udp = GwUdp { sock: gw_sock.try_clone().unwrap(), sent: 0 };
        SimMesh { t: 0, a, b, gw_sock, gw_udp, admin: AdminSigner::from_secret(&ADMIN_SECRET, MESH) }
    }

    /// Where `a`'s IP leg listens (the host member's `--mesh-gateway`).
    pub fn gateway_addr(&self) -> SocketAddr {
        self.gw_sock.local_addr().unwrap()
    }

    /// The fixtures at `t` (µs): `a`'s netstack hands the datagrams to the IP leg, both
    /// tick, and `a` sends what its IP leg queued (after the tick, as the transport does).
    pub fn tick(&mut self, t: i64) {
        self.t = t;
        let mut buf = [0u8; 1500];
        while let Ok((n, from)) = self.gw_sock.recv_from(&mut buf) {
            let SocketAddr::V4(v4) = from else { continue };
            self.a.stack.node.backhaul.on_ip(t, IpAddr { ip: v4.ip().octets(), port: v4.port() }, None, &buf[..n]);
        }
        tick_fx(&mut self.a, t);
        tick_fx(&mut self.b, t);
        self.a.stack.node.backhaul.flush(t, &mut self.gw_udp);
    }

    /// The admin's grant for fixture `which` (`'a'` or `'b'`): its app connection (conn 0)
    /// holds admin session `session`.
    pub fn unlock(&mut self, which: char, session: u32) {
        let t = self.t;
        let s = if which == 'a' { &mut self.a.stack } else { &mut self.b.stack };
        let g = self.admin.grant(MESH, session, s.me(), s.dev.public_key(), s.mesh_s(t) + 3600);
        s.unlock(t, 0, &g, None).expect("grant");
    }

    /// Both fixtures are members.
    pub fn formed(&self) -> bool {
        self.a.stack.membership.is_member() && self.b.stack.membership.is_member()
    }

    /// Unlock `a` (session `session`) and admit the pending join of `node`. False if `a`
    /// lists no such join.
    pub fn admit(&mut self, node: NodeId, session: u32) -> bool {
        let Some(p) = self.a.pending.iter().copied().find(|p| p.node == node) else { return false };
        self.unlock('a', session);
        let t = self.t;
        self.a.stack.admit(t, 0, &p).is_ok()
    }
}
