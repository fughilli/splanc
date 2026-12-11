//! A host member through a gateway fixture's IP leg, end to end (docs/design/mesh-pi-transport.md
//! §2.6): two C6-like fixtures (the firmware's exact backhaul, `WithIp` over `WifiP2p`, on a
//! simulated air), and the host player's member (`Bridge` + `Kind::HOST_PLAYER` over the
//! real `UdpRadio` in gateway mode, on localhost sockets, with a recording fixture).
//!
//! It finds the mesh with the IP hello, asks to join, is admitted by the admin, then gets
//! relayed control through either fixture's admin session (through the other, over the
//! air, from `b`), a shared effect at its show-clock time, and the show epoch on its clock.

use std::net::UdpSocket;
use std::ops::{Deref, DerefMut};
use std::sync::{Arc, Mutex};

use splanc_mesh::blob::{sha256, Hash, SceneMsg};
use splanc_mesh::crypto::{key_hash, DeviceKey};
use splanc_mesh::gateway::Status;
use splanc_mesh::host_keys::HostKey;
use splanc_mesh::ports::Targets;
use splanc_mesh::stack::EpochSource;
use splanc_mesh::wifi_p2p::node_id_from_mac;
use splanc_mesh::NodeId;

use crate::bridge::{Fixture, IpMember, HOST_PLAYER_FIRMWARE};
use crate::sim_gateway::{SimMesh, MESH};
use crate::udp::Gateway;

const H_MAC: [u8; 6] = [0x02, 0xaa, 0x01, 0x02, 0x20, 0x03];

/// What the host player was asked to do.
#[derive(Default)]
struct Rec {
    controls: Vec<Vec<u8>>,
    effects: Vec<(Vec<u8>, Option<u32>)>,
    time_base: Vec<Option<i64>>,
}

struct RecFixture(Arc<Mutex<Rec>>);

impl Fixture for RecFixture {
    fn control(&mut self, inner: &[u8]) -> Result<(), u16> {
        self.0.lock().unwrap().controls.push(inner.to_vec());
        Ok(())
    }
    fn effect(&mut self, frame: &[u8], at: Option<u32>) -> Result<(), u16> {
        self.0.lock().unwrap().effects.push((frame.to_vec(), at));
        Ok(())
    }
    fn time_base(&mut self, epoch_ms: Option<i64>) {
        self.0.lock().unwrap().time_base.push(epoch_ms);
    }
    fn status(&self) -> (u16, u8) {
        (40, 200)
    }
}

struct Bench {
    m: SimMesh,
    host: IpMember,
    rec: Arc<Mutex<Rec>>,
}

impl Deref for Bench {
    type Target = SimMesh;
    fn deref(&self) -> &SimMesh {
        &self.m
    }
}

impl DerefMut for Bench {
    fn deref_mut(&mut self) -> &mut SimMesh {
        &mut self.m
    }
}

fn bench() -> Bench {
    let m = SimMesh::new();
    let mut host = IpMember::ip_member(H_MAC, Gateway::fixed(m.gateway_addr()), HostKey::from_seed(9), None, 0).unwrap();
    let rec = Arc::new(Mutex::new(Rec::default()));
    host.fixture = Some(Box::new(RecFixture(rec.clone())));
    Bench { m, host, rec }
}

impl Bench {
    fn run_ms(&mut self, ms: i64) {
        for _ in 0..ms / 2 {
            let t = self.m.t + 2_000;
            self.m.tick(t);
            // The host member (host_mesh::pass): hello until it is a member.
            self.host.stack.node.backhaul.set_now(t);
            self.host.ip_join_step(t, t % 500_000 == 0);
            self.host.step(t);
        }
    }

    fn run_until(&mut self, max_ms: i64, mut f: impl FnMut(&Bench) -> bool) -> bool {
        for _ in 0..max_ms / 100 {
            if f(self) {
                return true;
            }
            self.run_ms(100);
        }
        f(self)
    }

    fn admitted(&mut self) {
        assert!(self.run_until(30_000, |b| b.a.stack.membership.is_member() && b.b.stack.membership.is_member()), "the fixtures form the mesh");
        assert!(self.run_until(10_000, |b| b.host.stack.membership.state.is_some()), "the hello finds the mesh");
        assert_eq!(self.host.stack.membership.mesh_id(), Some(MESH));
        assert!(self.run_until(30_000, |b| !b.a.pending.is_empty()), "the gateway lists the host as pending");
        let p = self.a.pending[0];
        assert_eq!(p.node, node_id_from_mac(&H_MAC));
        assert_eq!(p.firmware, HOST_PLAYER_FIRMWARE, "its join says it is a host player");
        assert_eq!(p.key_hash, key_hash(&self.host.stack.dev.public_key()));
        // Nothing on the LAN made it a member: it waits for the admin.
        self.run_ms(5_000);
        assert!(!self.host.stack.membership.is_member());
        assert!(self.m.admit(p.node, 77), "admit");
        assert!(self.run_until(15_000, |b| b.host.stack.membership.is_member()), "admitted");
    }
}

fn host_id() -> NodeId {
    node_id_from_mac(&H_MAC)
}

/// set_brightness{0.5} (ClientMessage arm 31).
const BRIGHT: [u8; 8] = [0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f];

#[test]
fn a_host_member_joins_through_the_gateway_and_is_controlled_from_either_fixture() {
    let mut b = bench();
    b.admitted();
    assert!(b.run_until(20_000, |b| b.host.stack.sessions.get(77).is_some_and(|s| s.floor.is_some())), "the host syncs the admin session");
    // Listed by the gateway with its kind, its status and the IP link.
    assert!(b.run_until(25_000, |b| b.a.stack.fanout.member(b.t, host_id()).is_some_and(|m| m.status.is_some() && m.topo.n > 0)), "status and topology");
    let m = b.a.stack.fanout.member(b.t, host_id()).unwrap();
    assert_eq!((m.status.unwrap().firmware, m.status.unwrap().fps, m.status.unwrap().brightness), (HOST_PLAYER_FIRMWARE, 40, 200));
    assert_eq!(m.topo.links()[0].node, b.a.stack.me(), "its one link: the gateway");
    // Control through the gateway's own session.
    let t = b.t;
    b.a.stack.send_control_collect(t, 0, 501, Targets::All, &BRIGHT, 31, 3_000_000).expect("send");
    b.run_ms(3_000);
    let r = b.a.stack.fanout.take_done_op(501).expect("op 501 done");
    assert_eq!(&r.status[..r.n as usize], &[Status::Ok, Status::Ok], "b and the host answer OK");
    assert_eq!(b.rec.lock().unwrap().controls, vec![BRIGHT.to_vec()], "the player got the frame");
    // Through the other fixture: b's session, over the air to a, over IP to the host.
    b.unlock('b', 78);
    assert!(b.run_until(20_000, |b| b.host.stack.sessions.get(78).is_some_and(|s| s.floor.is_some())), "the host syncs b's session through a");
    let t = b.t;
    b.b.stack.send_control_collect(t, 0, 502, Targets::All, &BRIGHT, 31, 3_000_000).expect("send");
    b.run_ms(3_000);
    let r = b.b.stack.fanout.take_done_op(502).expect("op 502 done");
    assert_eq!(&r.status[..r.n as usize], &[Status::Ok, Status::Ok], "a and the host answer b");
    assert_eq!(b.rec.lock().unwrap().controls.len(), 2);
    assert!(b.a.stack.node.backhaul.ip.stats.tx > 0 && b.a.stack.node.backhaul.ip.stats.rx_taken > 0);
    assert_eq!(b.a.stack.node.backhaul.ip.stats.rx_bad_src, 0);
}

#[test]
fn a_host_member_gets_the_shared_effect_and_the_show_epoch() {
    let mut b = bench();
    b.admitted();
    assert!(b.run_until(20_000, |b| b.host.stack.sessions.get(77).is_some_and(|s| s.floor.is_some())));
    assert!(b.run_until(30_000, |b| b.host.stack.time.synced() && b.a.stack.time.synced()), "mesh time through the IP leg");
    // The show epoch from the admin's session: the host's time base follows it.
    let t = b.t;
    let e = b.a.stack.time.mesh_us(t) + 1_000_000;
    b.a.stack.originate_epoch(EpochSource::Console, Some(e)).expect("epoch");
    assert!(b.run_until(10_000, |b| b.rec.lock().unwrap().time_base.last().is_some_and(|x| x.is_some())), "the host maps the epoch");
    let host_tb = b.rec.lock().unwrap().time_base.last().unwrap().unwrap();
    let a_tb = (e - b.a.stack.time.clock.offset_us) / 1000;
    assert!((host_tb - a_tb).abs() <= 5, "one show clock: host {host_tb} ms, gateway {a_tb} ms");
    // A shared effect (a SUBMIT_EFFECT frame, 1.5 KB: many pages over the IP leg).
    let mut fx = vec![0xaa, 0x01, 0xdc, 0x0b];
    fx.extend((0..1500u32).map(|i| (i * 7) as u8));
    let h: Hash = sha256(&fx);
    b.a.store.held.push_back((h, fx.clone()));
    let t = b.t;
    b.a.stack.distribute(t, 0, 900, Targets::All, (h, fx.len() as u16), 20_000_000).expect("distribute");
    assert!(b.run_until(30_000, |b| b.a.fetched.is_some()), "every target fetched it");
    let t = b.t;
    let show_ms = ((b.a.stack.time.mesh_us(t) - e) / 1000 + 400) as u32;
    let msg: SceneMsg = b.a.stack.distribute_apply(t, Some(show_ms), 3_000_000).expect("apply");
    assert_eq!(msg.apply_at, show_ms);
    assert!(b.run_until(5_000, |b| !b.rec.lock().unwrap().effects.is_empty()), "the host applies it");
    let (got, at) = b.rec.lock().unwrap().effects[0].clone();
    assert_eq!(got, fx, "the effect, byte for byte");
    assert_eq!(at, Some(show_ms), "at its show-clock time");
    b.run_ms(3_000);
    let r = b.a.stack.fanout.take_done_op(900).expect("op 900 done");
    assert!(r.status[..r.n as usize].iter().all(|s| *s == Status::Ok), "{:?}", &r.status[..r.n as usize]);
}

#[test]
fn a_lan_host_that_is_not_admitted_gets_nothing_in() {
    let mut b = bench();
    assert!(b.run_until(30_000, |b| b.a.stack.membership.is_member()));
    // A stranger on the LAN sends an envelope with a forged source and junk ciphertext.
    let s = UdpSocket::bind("127.0.0.1:0").unwrap();
    let gw = b.gateway_addr();
    let mut env = vec![b'S', b'M', 1];
    env.extend(MESH.to_be_bytes());
    env.extend([1, 0x10, 0x02, 0, 0, 0, 9]);
    env.extend([0x55; 40]);
    let mut f = [0u8; 300];
    let n = crate::frame::encode(crate::frame::Category::PublicVendor, crate::frame::BROADCAST, [2, 0, 0, 0, 0, 0x66], 1, &env, &mut f).unwrap();
    for _ in 0..50 {
        s.send_to(&f[..n], gw).unwrap();
    }
    let refused = |b: &Bench| b.a.stack.node.stats.rx_guarded + b.a.stack.node.stats.rx_rejected;
    let before = refused(&b);
    let taken = b.a.stack.node.backhaul.ip.stats.rx_taken;
    b.run_ms(1_000);
    let st = b.a.stack.node.backhaul.ip.stats;
    let me = s.local_addr().unwrap().port();
    let q = *b.a.stack.node.backhaul.ip.peers.iter().flatten().find(|q| q.addr.port == me).expect("a peer, for now");
    assert!(q.rx > 0 && st.rx_limited > 0, "{st:?}: handed to the stack, rate-limited");
    // Taken ones went to the stack (the rest found the RX queue full, its air slots kept).
    assert!(st.rx_taken > taken && st.rx_full > 0, "{st:?}");
    assert!(refused(&b) > before, "the envelope drops them: {:?}", b.a.stack.node.guard.stats);
    assert!(b.a.pending.iter().all(|p| p.node == host_id()), "no stranger pending");
    // It stops being a peer once it is quiet: nothing is sent its way after that.
    b.run_ms(11_000);
    assert!(b.a.stack.node.backhaul.ip.live_peers(b.t).all(|q| q.addr.port != me));
}
