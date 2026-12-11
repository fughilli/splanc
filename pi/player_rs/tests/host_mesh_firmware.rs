//! The mesh member driving `player_host --engine firmware` (src/host_mesh.rs over
//! src/firmware_fx.rs): the host member joins through a simulated C6 gateway's IP leg
//! (`splanc_mesh_linux::sim_gateway`: the firmware's exact backhaul, the host over real
//! localhost UDP), is admitted by the admin, and its fixture is the firmware effects
//! engine: the show epoch becomes its time base, a shared effect lands at its show-clock
//! frame (not before), and relayed control (brightness) changes what it renders.
//!
//! Everything runs on one simulated clock (the mesh's µs, the player clock's ms). ffi.rs
//! state is process-global (one engine per process), so this is ONE test.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use ledmapper_host_mesh::HostFixture;
use ledmapper_player_rs::artnet_cube::Layout;
use ledmapper_player_rs::server;
use ledmapper_player_rs_firmware_fx::{FxEngine, Identity};
use splanc_mesh::blob::{sha256, Hash};
use splanc_mesh::gateway::Status;
use splanc_mesh::host_keys::HostKey;
use splanc_mesh::ports::Targets;
use splanc_mesh::stack::EpochSource;
use splanc_mesh::wifi_p2p::node_id_from_mac;
use splanc_mesh_linux::bridge::{IpMember, HOST_PLAYER_FIRMWARE};
use splanc_mesh_linux::sim_gateway::SimMesh;
use splanc_mesh_linux::udp::Gateway;

const MAC: &str = "02:AA:01:02:20:03";

fn varint(mut v: u64, out: &mut Vec<u8>) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(field: u32, bytes: &[u8], out: &mut Vec<u8>) {
    varint(u64::from((field << 3) | 2), out);
    varint(bytes.len() as u64, out);
    out.extend_from_slice(bytes);
}

/// `ClientMessage{submit_effect{effect_id, fxb, activate}}` (arm 21): the scene blob the
/// app shares (a C6 applies the same bytes).
fn submit_effect(id: &str, fxb: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    len_field(1, id.as_bytes(), &mut body);
    len_field(2, fxb, &mut body);
    varint(3 << 3, &mut body);
    varint(1, &mut body);
    let mut frame = Vec::new();
    len_field(21, &body, &mut frame);
    frame
}

/// `ClientMessage{set_brightness{b}}` (arm 31).
fn set_brightness(b: f64) -> Vec<u8> {
    let mut body = vec![(1 << 3) | 1];
    body.extend_from_slice(&b.to_le_bytes());
    let mut frame = Vec::new();
    len_field(31, &body, &mut frame);
    frame
}

struct Bench {
    m: SimMesh,
    host: IpMember,
    fx: Arc<FxEngine>,
    clock: Arc<AtomicI64>,
    /// The last rendered frame and the player-clock ms it was rendered at.
    last: (i64, Vec<[u8; 3]>),
    /// Rendered frames (ms, lit).
    frames: Vec<(i64, bool)>,
}

impl Bench {
    /// 2 ms passes: the gateways, the host member (host_mesh::pass), and every 12 ms
    /// the firmware engine's render loop (scheduled frames at the boundary, then render).
    fn run_ms(&mut self, ms: i64) {
        for _ in 0..ms / 2 {
            let t = self.m.t + 2_000;
            self.clock.store(t / 1000, Ordering::SeqCst);
            self.m.tick(t);
            self.host.stack.node.backhaul.set_now(t);
            self.host.ip_join_step(t, t % 500_000 == 0);
            self.host.step(t);
            if t % 12_000 == 0 {
                let now = t / 1000;
                server::apply_due_on(&*self.fx, now);
                let f = self.fx.render(now, 8);
                self.frames.push((now, f.px.iter().any(|p| p != &[0, 0, 0])));
                self.last = (now, f.px);
            }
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
}

#[test]
fn the_host_member_drives_the_firmware_engine() {
    let fx = FxEngine::new(
        8,
        &Identity { mac: MAC.into(), name: "cube".into(), version: "0.0.0-test".into(), cert_sha256: "00".repeat(32), cert_persisted: false },
    )
    .unwrap();
    let layout = Layout::parse("10.0.0.9 6454 2,2,2 0,0,0 0:2 X,Y,Z").unwrap();
    fx.seed_map("voxels-2x2x2", &layout.positions(1.0)).unwrap();
    let fx = Arc::new(fx);

    // The member as player_host --engine firmware makes it (host_main.rs MeshArgs::spawn):
    // the TLS identity's MAC, the engine as its fixture, on the simulated player clock.
    let m = SimMesh::new();
    let mac = ledmapper_host_mesh::parse_mac(MAC).unwrap();
    let mut host = IpMember::ip_member(mac, Gateway::fixed(m.gateway_addr()), HostKey::from_seed(9), None, 0).unwrap();
    let clock = Arc::new(AtomicI64::new(0));
    let c = clock.clone();
    host.fixture = Some(Box::new(HostFixture::with_clock(fx.clone(), Arc::new(move || c.load(Ordering::SeqCst)), 83)));
    let mut b = Bench { m, host, fx, clock, last: (0, Vec::new()), frames: Vec::new() };
    let me = node_id_from_mac(&mac);

    // Admitted: pending at the gateway (a host player), a member once the admin admits.
    assert!(b.run_until(30_000, |b| b.m.formed()), "the fixtures form the mesh");
    assert!(b.run_until(30_000, |b| b.m.a.pending.iter().any(|p| p.node == me)), "pending at the gateway");
    let p = *b.m.a.pending.iter().find(|p| p.node == me).unwrap();
    assert_eq!(p.firmware, HOST_PLAYER_FIRMWARE);
    assert!(!b.host.stack.membership.is_member(), "not before the admin");
    assert!(b.m.admit(me, 77));
    assert!(b.run_until(15_000, |b| b.host.stack.membership.is_member()), "admitted");
    assert!(b.run_until(20_000, |b| b.host.stack.sessions.get(77).is_some_and(|s| s.floor.is_some())), "synced");
    assert!(b.run_until(30_000, |b| b.host.stack.time.synced() && b.m.a.stack.time.synced()), "mesh time");

    // The show epoch: the engine's time base (a set_time_base frame on the player clock).
    let t = b.m.t;
    let e = b.m.a.stack.time.mesh_us(t) + 500_000;
    b.m.a.stack.originate_epoch(EpochSource::Console, Some(e)).expect("epoch");
    assert!(b.run_until(10_000, |b| b.host.stats.time_base > 0), "the host maps the epoch");
    assert!(b.frames.iter().all(|f| !f.1), "dark: no effect yet");

    // A shared effect at a show-clock time: dark until that frame, lit from it on.
    let src = "vec3 shade(Led led) {\n  return vec3(1.0, 0.0, 0.0);\n}\n";
    let fxb = ledmapper_fx_compiler::compile(src).expect("shader compiles").fxb;
    let blob = submit_effect("meshred", &fxb);
    let h: Hash = sha256(&blob);
    b.m.a.store.held.push_back((h, blob.clone()));
    let t = b.m.t;
    b.m.a.stack.distribute(t, 0, 900, Targets::All, (h, blob.len() as u16), 20_000_000).expect("distribute");
    assert!(b.run_until(30_000, |b| b.m.a.fetched.is_some()), "every target fetched it");
    let t = b.m.t;
    let show_ms = ((b.m.a.stack.time.mesh_us(t) - e) / 1000 + 600) as u32;
    // Where that is on the host's player clock: its time base + apply_at.
    let off = b.host.stack.time.clock.offset_us;
    let due_ms = (e - off).div_euclid(1000) + i64::from(show_ms);
    b.m.a.stack.distribute_apply(t, Some(show_ms), 3_000_000).expect("apply");
    let n0 = b.frames.len();
    b.run_ms(1_500);
    let after = &b.frames[n0..];
    let first_lit = after.iter().find(|f| f.1).map(|f| f.0).expect("the effect renders");
    assert!(after.iter().filter(|f| f.0 < due_ms - 2).all(|f| !f.1), "dark before its time ({due_ms} ms): {after:?}");
    assert!((first_lit - due_ms).abs() <= 14, "lit at its frame: first lit {first_lit} ms, due {due_ms} ms");
    assert_eq!(b.host.stats.applied, 1);
    b.run_ms(3_000);
    let r = b.m.a.stack.fanout.take_done_op(900).expect("op 900 done");
    assert!(r.status[..r.n as usize].iter().all(|s| *s == Status::Ok), "{:?}", &r.status[..r.n as usize]);
    let red = b.last.1[0][0];
    assert!(red > 0);

    // Relayed control: set_brightness(0.5) through the gateway halves the output.
    let t = b.m.t;
    b.m.a.stack.send_control_collect(t, 0, 501, Targets::All, &set_brightness(0.5), 31, 3_000_000).expect("send");
    b.run_ms(3_000);
    let r = b.m.a.stack.fanout.take_done_op(501).expect("op 501 done");
    assert!(r.status[..r.n as usize].iter().all(|s| *s == Status::Ok), "{:?}", &r.status[..r.n as usize]);
    assert_eq!(b.host.stats.controls, 1);
    let half = ((u16::from(red) * 128) >> 8) as u8;
    assert_eq!(b.last.1[0][0], half, "brightness 0.5 applied by the engine");
}
