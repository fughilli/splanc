//! meshsim scenarios (design §14.1): the radiolarians' 6 fixtures, a late joiner, lossy links,
//! foreign and unauthenticated nodes, an insider forging commands, replays (live and after a
//! reboot), closed joins with and without the site secret, locked mode, removal + rotation
//! for 6 and 64 fixtures.
//!
//! Each prints a one-line summary (`--nocapture`) with the numbers the PR reports.

use splanc_mesh::admin::{self, Command, ENTRY_LEN};
use splanc_mesh::backhaul::NodeId;
use splanc_mesh::envelope::EPOCH_FIRST;
use splanc_mesh::link::{self, Frame};
use splanc_mesh::membership::{site_mesh_key, Credentials, Mode, Phase, ProvisionSource};
use splanc_mesh::ports::{Port, Targets};
use splanc_mesh::rekey::{RekeyHead, RekeyOrder, RekeyWraps};
use splanc_mesh::security::FrameGuard;
use splanc_mesh::stack::SendError;
use splanc_mesh::admin::UnlockError;
use swarm_net::mesh::{Header as MeshHeader, PacketOf, BROADCAST};

use super::*;

const SITE: [u8; 32] = [0x5a; 32];
const GW: usize = 0;
const CONN: usize = 0;
const SESSION: u32 = 1;

fn creds(w: &World) -> Credentials {
    Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), admin_key: Some(w.admin.public()), ..Credentials::default() }
}

fn id(i: usize) -> NodeId {
    0x1001 + i as NodeId
}

/// The radiolarians (§10.1): fixtures on a 3 m circle (3–6 m apart), in metal enclosures
/// (15 dB each way, an estimate until R0 measures it), clocks off by up to ~0.2 s and ±20 ppm.
fn room(n: usize, seed: u64) -> World {
    room_in(World::new(RadioModel::default(), seed), n)
}

fn room_in(mut w: World, n: usize) -> World {
    for i in 0..n {
        let a = i as f64 * std::f64::consts::TAU / n as f64;
        let place = Placement {
            x_m: 3.0 * a.cos(),
            y_m: 3.0 * a.sin(),
            enclosure_db: 15.0,
            clock_offset_us: (i as i64 * 37_000) - 90_000,
            clock_ppm: (i as f64 * 8.0) - 20.0,
            ..Placement::at(0.0, 0.0)
        };
        w.add(id(i), place);
    }
    w
}

fn is_member(w: &World, i: usize) -> bool {
    w.nodes[i].stack.membership.is_member()
}

fn all_members(w: &World, idx: &[usize]) -> bool {
    idx.iter().all(|&i| is_member(w, i))
}

/// Power on `idx`, `stagger_ms` apart, and wait (≤ `max_ms`) until all are members.
fn form(w: &mut World, idx: &[usize], c: &Credentials, stagger_ms: i64, max_ms: i64) -> i64 {
    let t0 = w.now();
    for &i in idx {
        w.power_on(i, Some((c, ProvisionSource::Factory)));
        w.run_ms(stagger_ms);
    }
    let idx = idx.to_vec();
    w.run_until(max_ms, |w| all_members(w, &idx)).unwrap_or_else(|| {
        let phases: Vec<_> = idx.iter().map(|&i| w.nodes[i].stack.membership.phase()).collect();
        panic!("mesh did not form: {phases:?}")
    });
    (w.now() - t0) / 1_000
}

/// Send control `op` from the gateway; the global time it was sent.
fn control(w: &mut World, op: u32, t: Targets) -> i64 {
    let local = w.local(GW);
    w.nodes[GW].stack.send_control(local, CONN, op, t, b"set_uniforms{speed=0.5}").expect("control");
    w.now()
}

/// Send control `op` from gateway `gw`'s connection 0.
fn control_on(w: &mut World, gw: usize, op: u32, t: Targets) -> i64 {
    let local = w.local(gw);
    w.nodes[gw].stack.send_control(local, CONN, op, t, b"set_uniforms{speed=0.5}").expect("control");
    w.now()
}

/// Who got control `op` (index, count, latency ms of the first).
fn receivers(w: &World, op: u32, sent: i64) -> Vec<(usize, usize, f64)> {
    w.nodes
        .iter()
        .enumerate()
        .filter_map(|(i, n)| {
            let got: Vec<_> = n.controls().into_iter().filter(|c| c.2 == op).collect();
            (!got.is_empty()).then(|| (i, got.len(), (got[0].0 - sent) as f64 / 1_000.0))
        })
        .collect()
}

fn sum_guard(w: &World, f: impl Fn(&splanc_mesh::security::SecurityStats) -> u32) -> u32 {
    w.nodes.iter().map(|n| f(&n.stack.node.guard.stats)).sum()
}

/// What an insider does: a mesh packet with any origin it likes, sealed with the group key it
/// legitimately holds, put on the air from its own radio.
fn inject_as(w: &mut World, from: usize, origin: NodeId, port: Port, payload: &[u8]) {
    let h = MeshHeader { origin, id: 0xBEEF, dest: BROADCAST, hop_limit: 3, hop_start: 3, flags: 0, attempt: 0, port: port as u8 };
    let p = PacketOf::<P>::new(h, payload).unwrap();
    let mut body = [0u8; 256];
    let n = p.encode(&mut body).unwrap();
    let mut lf = [0u8; 300];
    let m = link::encode(w.nodes[from].id, Frame::Mesh(&body[..n]), &mut lf).unwrap();
    let mut sealed = [0u8; 300];
    let now = w.local(from);
    let k = w.nodes[from].stack.node.guard.seal(now, &lf[..m], &mut sealed).unwrap();
    w.air.inject(from, sealed[..k].to_vec());
}

#[test]
fn radiolarians_self_configure_and_take_control() {
    let mut w = room(6, 1);
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    let formed_ms = form(&mut w, &all, &c, 300, 15_000);
    for n in &w.nodes {
        assert_eq!(n.stack.node.guard.epoch(), Some(EPOCH_FIRST));
    }
    w.run_ms(2_000);
    assert_eq!(sum_guard(&w, |s| s.bad_mic), 0);
    let rssi: Vec<f64> = (1..6).map(|j| w.air.rssi(0, j).unwrap()).collect();

    // A locked connection cannot command; a grant the admin did not sign locks unlocking out.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.send_control(t, CONN, 1, Targets::All, b"x"), Err(SendError::Locked));
    let rogue = AdminSigner::from_secret(b"not-the-admin!!!", w.mesh_id).grant(w.mesh_id, 9, id(GW), w.nodes[GW].stack.dev.public_key(), 99_999);
    assert!(w.nodes[GW].stack.unlock(t, 1, &rogue, None).is_err());
    let g = w.grant(GW, SESSION);
    assert!(w.nodes[GW].stack.unlock(t + 1_000_000, CONN, &g, None).is_err(), "locked out");
    w.run_ms(2_100);
    let sync_ms = w.unlock_and_sync(GW, SESSION, &all, 10_000).expect("members confirm the session");
    for n in &w.nodes[1..] {
        assert_eq!(n.stack.sessions.stats.grants_verified, 1, "one ECDSA verify per session");
    }

    // One flood (one packet with 5 MACs) reaches every member once.
    let sent = control(&mut w, 1, Targets::All);
    w.run_ms(1_000);
    let got = receivers(&w, 1, sent);
    assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), [1, 2, 3, 4, 5], "{got:?}");
    assert!(got.iter().all(|g| g.1 == 1), "exactly once: {got:?}");
    let max_lat = got.iter().map(|g| g.2).fold(0.0, f64::max);
    assert!(max_lat < 100.0, "{got:?}");

    // Groups (§7.7): fixtures 3 and 4 in group 7.
    let t = w.local(GW);
    w.nodes[GW].stack.assign_groups(t, CONN, id(3), &[7]).unwrap();
    w.nodes[GW].stack.assign_groups(t, CONN, id(4), &[7, 9]).unwrap();
    w.run_ms(1_000);
    assert_eq!(w.nodes[3].stack.membership.groups().as_slice(), &[7]);
    let sent = control(&mut w, 2, Targets::Group(7));
    w.run_ms(1_000);
    assert_eq!(receivers(&w, 2, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [3, 4]);
    let sent = control(&mut w, 3, Targets::nodes(&[id(2), id(5)]).unwrap());
    w.run_ms(1_000);
    assert_eq!(receivers(&w, 3, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [2, 5]);
    let t = w.local(GW);
    w.nodes[GW].stack.set_mode(t, CONN, Mode::Locked).unwrap();
    w.run_ms(1_000);
    assert!(w.nodes.iter().all(|n| n.stack.membership.mode() == Some(Mode::Locked)));

    let share = w.airtime_share();
    assert!(share < 0.10, "airtime {share}");
    let cmd_bytes = admin::COMMAND_HEADER + 5 * ENTRY_LEN;
    eprintln!(
        "radiolarians: formed in {formed_ms} ms; session synced in {sync_ms} ms; RSSI from fixture 0 {:.0}..{:.0} dBm; control to all 5 \
         in max {max_lat:.1} ms ({cmd_bytes} B of authority per command); airtime {:.1}% over {} s",
        rssi.iter().cloned().fold(f64::MAX, f64::min),
        rssi.iter().cloned().fold(f64::MIN, f64::max),
        share * 100.0,
        w.now() / 1_000_000
    );
}

#[test]
fn late_joiner() {
    let mut w = room(6, 2);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2, 3, 4], &c, 100, 10_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3, 4], 10_000).unwrap();
    w.run_ms(20_000);
    w.power_on(5, Some((&c, ProvisionSource::Factory)));
    let ms = w.run_until(10_000, |w| is_member(w, 5)).expect("joins");
    assert!(ms <= 6_000, "{ms} ms (5 s search + an advert)");
    // It hears the grant (re-broadcast every 5 s), acks, is confirmed and added to the roster.
    let sync = w.run_until(10_000, |w| w.nodes[5].synced(SESSION)).expect("syncs");
    let sent = control(&mut w, 1, Targets::All);
    w.run_ms(1_000);
    assert!(receivers(&w, 1, sent).iter().any(|g| g.0 == 5));
    eprintln!("late joiner: a member {ms} ms after power-on, commandable {sync} ms later");
}

#[test]
fn lossy_links() {
    let mut w = room(6, 3);
    w.air.set_loss(0.3);
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 100, 15_000);
    w.unlock_and_sync(GW, SESSION, &all, 20_000).expect("sync despite loss");
    let mut got = [0usize; 6];
    let n_ops = 20;
    for op in 0..n_ops {
        let sent = control(&mut w, 100 + op, Targets::All);
        w.run_ms(300);
        for g in receivers(&w, 100 + op, sent) {
            assert_eq!(g.1, 1, "once");
            got[g.0] += 1;
        }
    }
    w.run_ms(2_000);
    let ratio: Vec<f64> = got[1..].iter().map(|&g| g as f64 / n_ops as f64).collect();
    assert!(ratio.iter().all(|&r| r >= 0.9), "{ratio:?}");
    w.nodes[5].stack.send(id(GW), Port::Reply, b"\x00\x00\x00\x01ok", true).unwrap();
    let ms = w
        .run_until(3_000, |w| w.nodes[GW].events.iter().any(|(_, e)| matches!(e, Ev::Packet { port: Port::Reply, .. })))
        .expect("reply delivered");
    let s = w.air.stats();
    eprintln!("lossy (30% per reception): flood delivery per member {ratio:?}; acked reply in {ms} ms; {} of {} receptions lost", s.lost, s.lost + s.receptions);
}

#[test]
fn foreign_unauthenticated_and_insider_nodes_are_refused() {
    let mut w = room(9, 4);
    let members: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &members, &c, 100, 10_000);
    // 6: same mesh id, wrong site secret. 7: another mesh. 8: holds the mesh key
    // (app-provisioned) but no admin public key.
    w.power_on(6, Some((&Credentials { site_secret: Some([0x01; 32]), ..c }, ProvisionSource::Factory)));
    let other = Credentials { mesh_id: w.mesh_id ^ 0xFFFF, site_secret: Some([0x02; 32]), ..c };
    w.power_on(7, Some((&other, ProvisionSource::Factory)));
    let keyed = Credentials { mesh_key: Some((EPOCH_FIRST, site_mesh_key(&SITE, w.mesh_id))), admin_key: None, site_secret: None, ..c };
    w.power_on(8, Some((&keyed, ProvisionSource::App)));
    w.run_ms(12_000);
    let mut everyone = members.clone();
    everyone.push(8);
    w.unlock_and_sync(GW, SESSION, &members, 10_000).unwrap();

    assert!(!is_member(&w, 6));
    assert!(w.nodes[6].stack.node.guard.stats.bad_mic > 0);
    assert!(w.nodes[6].stack.membership.reads_nothing(), "it can tell its owner");
    assert!(w.nodes[GW].pending().iter().all(|p| p.node != id(6)), "approving it would do nothing");
    assert!(is_member(&w, 7));
    assert!(sum_guard(&w, |s| s.foreign_mesh) > 0);
    // Node 8 cannot verify the grant (no admin key): never synced, never commanded.
    assert!(is_member(&w, 8) && !w.nodes[8].synced(SESSION));
    assert!(w.nodes[8].stack.sessions.stats.grants_rejected > 0);

    // Insider: member 1 holds the mesh key and its own session key. It forges a command
    // "from the gateway" for everyone, MAC'd with its own pairwise key, and a raw untagged one.
    let k1 = w.nodes[1].stack.sessions.get(SESSION).unwrap().key;
    let rec: Vec<(NodeId, [u8; 16])> = (1..6).map(|i| (id(i), k1)).collect();
    let mut body = [0u8; 64];
    let bl = splanc_mesh::ports::ControlHeader::new(666, Targets::All).encode(b"set_effect evil", &mut body).unwrap();
    let mut buf = [0u8; 256];
    let seq = u64::MAX / 2;
    let n = admin::seal_command(w.mesh_id, SESSION, seq, Port::Control as u8, &body[..bl], &rec, &mut buf).unwrap();
    inject_as(&mut w, 1, id(GW), Port::Control, &buf[..n]);
    inject_as(&mut w, 1, id(GW), Port::Control, b"\0\0\0\x09\0set_effect");
    w.run_ms(1_000);
    // (The insider itself accepts it: its own MAC entry is under its own key.)
    assert!(w.nodes.iter().enumerate().all(|(i, n)| i == 1 || n.controls().iter().all(|c| c.2 != 666)), "nobody else acted on a forgery");
    let bad_macs: u32 = w.nodes.iter().map(|n| n.stack.sessions.stats.bad_mac).sum();
    assert!(bad_macs >= 4, "{bad_macs}");
    // And the real gateway's control reaches the members (not 6, 7 or 8).
    // (Broadcast control is not retried: over three commands every member is reached, and
    // nobody outside the members ever is.)
    let mut reached = std::collections::BTreeSet::new();
    for op in 5..8 {
        let sent = control(&mut w, op, Targets::All);
        w.run_ms(1_000);
        reached.extend(receivers(&w, op, sent).iter().map(|g| g.0));
    }
    // Every honest member is reached, and nobody outside the members. (If the insider (1)
    // heard its own forgery relayed back, it took it — its own MAC entry is valid — and now
    // refuses the gateway's real commands as stale: it only hurts itself.)
    let reached: Vec<usize> = reached.into_iter().collect();
    assert!([2, 3, 4, 5].iter().all(|i| reached.contains(i)), "{reached:?}");
    assert!(reached.iter().all(|i| (1..=5).contains(i)), "{reached:?}");
    eprintln!(
        "foreign/insider: bad MIC {} foreign-mesh {}; forged per-receiver MACs refused {bad_macs}; keyless member never synced",
        sum_guard(&w, |s| s.bad_mic),
        sum_guard(&w, |s| s.foreign_mesh)
    );
}

/// Another mesh in range, with keys of its own and the same number, at a much later epoch.
fn other_mesh(w: &mut World, i: usize) {
    let c = Credentials { mesh_key: Some((200, [0x5A; 16])), site_secret: Some([0x02; 32]), ..creds(w) };
    w.power_on(i, Some((&c, ProvisionSource::App)));
}

/// 60 controls, one a second, to members 1 to 3: (missed of 180, the slowest in ms, the key
/// requests the other mesh got).
fn a_minute_of_control(with_other: bool) -> (usize, f64, u32) {
    let mut w = room(5, 11);
    let members: Vec<usize> = (0..4).collect();
    let c = creds(&w);
    form(&mut w, &members, &c, 100, 10_000);
    w.unlock_and_sync(GW, SESSION, &members, 10_000).unwrap();
    if with_other {
        other_mesh(&mut w, 4);
    }
    let (mut missed, mut slowest) = (0, 0f64);
    for op in 0..60u32 {
        let sent = control(&mut w, 100 + op, Targets::All);
        w.run_ms(1_000);
        let got = receivers(&w, 100 + op, sent);
        missed += (1..4).filter(|i| !got.iter().any(|g| g.0 == *i)).count();
        slowest = got.iter().fold(slowest, |m, g| m.max(g.2));
        assert!(all_members(&w, &members), "{op} s in");
        assert!(!got.iter().any(|g| g.0 == 4));
    }
    assert!(members.iter().all(|&i| w.nodes[i].stack.membership.state.unwrap().epoch == EPOCH_FIRST));
    (missed, slowest, w.nodes[4].stack.membership.stats.join_requests_heard)
}

/// Another mesh's adverts are only heard: the owner's controls
/// arrive as without it, and the lamps ask it for its key a few times only.
#[test]
fn control_beside_another_mesh() {
    let (alone, beside) = (a_minute_of_control(false), a_minute_of_control(true));
    eprintln!("60 controls to 3 members (missed, slowest ms, requests to the other): alone {alone:?}, beside it {beside:?}");
    // Broadcast control is not retried; a lossless room misses next to none.
    assert!(beside.0 <= alone.0 + 3, "{beside:?} against {alone:?}");
    // 4 members: every 2 s for 10 s, then every 10 s.
    assert!((1..=4 * 12).contains(&beside.2), "{} requests in a minute", beside.2);
}

/// A lamp that restarts beside another mesh is a member again on the key it has.
#[test]
fn a_lamp_restarts_beside_another_mesh() {
    let mut w = room(5, 12);
    let members: Vec<usize> = (0..4).collect();
    let c = creds(&w);
    form(&mut w, &members, &c, 100, 10_000);
    w.unlock_and_sync(GW, SESSION, &members, 10_000).unwrap();
    other_mesh(&mut w, 4);
    w.run_ms(5_000);
    w.reboot(3);
    let ms = w.run_until(15_000, |w| is_member(w, 3)).expect("a member again");
    let sync = w.run_until(15_000, |w| w.nodes[3].synced(SESSION)).expect("synced again");
    let mut got = 0;
    for op in 0..10 {
        let sent = control(&mut w, 300 + op, Targets::All);
        w.run_ms(1_000);
        got += usize::from(receivers(&w, 300 + op, sent).iter().any(|g| g.0 == 3));
        assert!(is_member(&w, 3));
    }
    eprintln!("restarted beside another mesh: a member after {ms} ms, synced {sync} ms later, {got} of 10 controls");
    assert!(got >= 9, "{got} of 10");
}

/// Two islands of one mesh at different epochs (a rotation while they were apart) come into
/// range of each other, another mesh beside them all along: the older one still moves to the
/// newer key, and each keeps running until then.
#[test]
fn islands_at_different_epochs_merge_beside_another_mesh() {
    let mut w = room(5, 13);
    let c = creds(&w);
    let rotated = Credentials { mesh_key: Some((2, [0x22; 16])), ..c };
    for i in 0..2 {
        w.nodes[i].radio_ch = 1;
        w.power_on(i, Some((&c, ProvisionSource::Factory)));
    }
    for i in 2..4 {
        w.nodes[i].radio_ch = 11;
        w.power_on(i, Some((&rotated, ProvisionSource::App)));
    }
    w.run_until(12_000, |w| all_members(w, &[0, 1, 2, 3])).expect("two islands");
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("the first island syncs");
    w.nodes[4].radio_ch = 1;
    other_mesh(&mut w, 4);
    let mut missed = 0;
    for op in 0..20 {
        let sent = control(&mut w, 400 + op, Targets::All);
        w.run_ms(1_000);
        missed += usize::from(!receivers(&w, 400 + op, sent).iter().any(|g| g.0 == 1));
    }
    assert!(missed <= 1, "{missed} of 20 missed before they met");
    for i in 2..4 {
        w.nodes[i].radio_ch = 1;
    }
    let one = |w: &World| (0..4).all(|i| is_member(w, i) && w.nodes[i].stack.membership.state.unwrap().epoch == 2);
    let ms = w.run_until(400_000, one).unwrap_or_else(|| {
        let e: Vec<_> = (0..4).map(|i| (w.nodes[i].stack.membership.state.unwrap().epoch, w.nodes[i].stack.membership.stats)).collect();
        panic!("still apart: {e:?}")
    });
    eprintln!("islands beside another mesh: one mesh at the real key {ms} ms after they met");
    w.unlock_and_sync(GW, SESSION + 1, &[1, 2, 3], 15_000).expect("one mesh");
}

/// The mesh changes channel. Mesh-only lamps (`n` of them) miss it and must find it by their own
/// search; with another mesh, that one names another channel first, then stays on the old one and
/// advertises there. The ms until all are on the new channel.
fn a_channel_move(n: usize, with_other: bool, seed: u64) -> Result<i64, String> {
    let mut w = room(3 + n, seed);
    let other = 2 + n;
    let c = creds(&w);
    (w.nodes[0].stack.on_router, w.nodes[1].stack.on_router) = (true, true);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    for i in 0..3 + n {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    let lamps: Vec<usize> = (2..2 + n).collect();
    for &i in &lamps {
        invite_join(&mut w, i);
        w.nodes[i].radio_ch = 0;
    }
    w.run_until(20_000, |w| lamps.iter().all(|&i| w.nodes[i].synced(SESSION))).expect("the lamps sync");
    if with_other {
        other_mesh(&mut w, other);
        w.nodes[other].stack.set_channel(3);
        w.nodes[other].stack.on_router = true; // (so its adverts say)
        w.run_ms(20_000);
        for &i in &lamps {
            assert_eq!(w.air.chan(w.nodes[i].index), home, "the channel");
            assert!(is_member(&w, i));
        }
    }
    let to = if home == 11 { 1 } else { 11 };
    for i in 0..2 {
        w.nodes[i].radio_ch = to;
        w.nodes[i].stack.set_channel(to);
    }
    let there = |w: &World, i: usize| w.air.chan(w.nodes[i].index) == to && w.nodes[i].stack.membership.state.is_some_and(|s| s.channel == to);
    let Some(ms) = w.run_until(400_000, |w| lamps.iter().all(|&i| there(w, i))) else {
        let l: Vec<_> = lamps.iter().map(|&i| (w.air.chan(w.nodes[i].index), w.nodes[i].stack.camp.stats)).collect();
        return Err(format!("after 400 s not on {to} (home {home}): {l:?}"));
    };
    w.run_ms(3_000);
    let sent = control(&mut w, 0x5d01, Targets::All);
    w.run_ms(3_000);
    let got = receivers(&w, 0x5d01, sent);
    if !lamps.iter().all(|i| got.iter().any(|g| g.0 == *i)) {
        return Err(format!("found it after {ms} ms, but no control: {got:?}"));
    }
    Ok(ms)
}

/// The design's worst case (§18.2) plus one advert period.
fn sweep_promise_ms() -> i64 {
    use splanc_mesh::camp::{CAMP_LOST_US, HOME_DWELL_US, SWEEP_DWELL_US};
    (CAMP_LOST_US + HOME_DWELL_US + 12 * SWEEP_DWELL_US) / 1_000 + 1_000
}

#[test]
fn a_mesh_only_lamp_finds_a_moved_mesh_beside_another_mesh() {
    for s in [false, true] {
        let ms = a_channel_move(1, s, 61).unwrap_or_else(|e| panic!("other mesh {s}: {e}"));
        eprintln!("channel move, one mesh-only lamp, other mesh {s}: found after {ms} ms");
        assert!(ms <= sweep_promise_ms(), "{ms} ms");
    }
}

/// Mesh-only lamps that hear each other must not hold each other on a channel the mesh left.
#[test]
fn mesh_only_lamps_that_hear_each_other_find_a_moved_mesh() {
    for s in [false, true] {
        let r: Vec<_> = [(2, 62), (2, 63), (3, 64), (3, 66), (8, 67), (8, 68)].iter().map(|&(n, seed)| (n, a_channel_move(n, s, seed))).collect();
        eprintln!("channel move, other mesh {s}, mesh-only lamps (how many, ms until all are back): {r:?}");
        // The contact is stale after a minute; then all channels, one lamp at a time.
        assert!(r.iter().all(|(_, x)| x.as_ref().is_ok_and(|ms| *ms <= 300_000)), "{r:?}");
    }
}

/// `n` mesh-only lamps and a gateway that is mesh-only itself, with an app on it; the only lamp
/// on a router is switched off. A command every `every` s, awaited as the app's are, for `secs`. Per lamp
/// the commands missed; the most lamps away at once; looks in all.
fn commands_while_looking(n: usize, seed: u64, router: bool, secs: u32, every: u32) -> (Vec<u32>, usize, u32) {
    let mut w = room(2 + n, seed);
    let c = creds(&w);
    w.nodes[1].stack.on_router = router;
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    for i in 0..2 + n {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    let lamps: Vec<usize> = (2..2 + n).collect();
    for &i in &lamps {
        invite_join(&mut w, i);
        w.nodes[i].radio_ch = 0;
    }
    w.run_until(30_000, |w| lamps.iter().all(|&i| w.nodes[i].synced(SESSION))).expect("the lamps sync");
    w.nodes[GW].stack.membership.set_camp(true);
    w.nodes[GW].stack.stay = true;
    w.power_off(1);
    let (mut missed, mut most) = (vec![0u32; n], 0);
    for k in 0..secs {
        let t = w.local(GW);
        let op = 0x6000 + k;
        if k % every == 0 {
            w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, b"set_uniforms{speed=0.5}", 16, 3_000_000).expect("control");
        }
        for _ in 0..20 {
            w.run_ms(50);
            most = most.max(lamps.iter().filter(|&&i| w.air.chan(w.nodes[i].index) != home).count());
            assert_eq!(w.air.chan(w.nodes[GW].index), home, "the lamp the app is on stays");
        }
    }
    w.run_ms(3_000);
    for (m, &i) in missed.iter_mut().zip(&lamps) {
        let got: std::collections::BTreeSet<u32> = w.nodes[i].controls().iter().map(|c| c.2).collect();
        *m = (0..secs).filter(|k| k % every == 0 && !got.contains(&(0x6000 + k))).count() as u32;
        assert!(is_member(&w, i));
    }
    (missed, most, lamps.iter().map(|&i| u32::from(w.nodes[i].stack.camp.stats.scouts)).sum())
}

/// Every lamp on a router is gone, the app sends a command every 5 s: one lamp at a time is away,
/// and every command reaches it with its next copy, also at one a second (#2571).
#[test]
fn commands_reach_the_lamps_while_one_looks() {
    let quiet = commands_while_looking(3, 71, false, 420, 1);
    eprintln!("the same without a look (3 lamps): missed per lamp {:?}", quiet.0);
    assert_eq!((quiet.1, quiet.2), (0, 0), "a mesh that never had a router doesn't look");
    assert!(quiet.0.iter().all(|&m| m == 0), "{quiet:?}");
    for (n, seed) in [(2, 71), (3, 72), (8, 73)] {
        for every in [1, 5] {
            let r = commands_while_looking(n, seed, true, 420, every);
            eprintln!("a command every {every} s for 420 s, {n} mesh-only lamps: missed per lamp {:?}, most away at once {}, looks {}", r.0, r.1, r.2);
            assert!(r.1 <= 1 && r.2 >= 1, "{n}: {r:?}");
            assert!(r.0.iter().all(|&m| m == 0), "{n}, every {every} s: {r:?}");
        }
    }
}

/// The lamps on a router are switched off and nobody sends anything: at most one mesh-only lamp is
/// away at any time, and they stay members.
#[test]
fn mesh_only_lamps_alone_stay_together() {
    let mut w = room(5, 65);
    let c = creds(&w);
    (w.nodes[0].stack.on_router, w.nodes[1].stack.on_router) = (true, true);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    for i in 0..5 {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    for i in [2, 3, 4] {
        invite_join(&mut w, i);
        w.nodes[i].radio_ch = 0;
    }
    w.run_ms(65_000);
    w.power_off(0);
    w.power_off(1);
    let (mut away, mut both) = (0, 0);
    for _ in 0..8_000 {
        w.run_ms(50);
        let n = (2..5).filter(|&i| w.air.chan(w.nodes[i].index) != home).count();
        away += u32::from(n > 0) * 50;
        both += u32::from(n > 1) * 50;
        assert!((2..5).all(|i| is_member(&w, i)));
    }
    eprintln!("mesh-only lamps alone, 400 s: one away for {away} ms, more than one for {both} ms");
    assert!(away >= 1_000 && both == 0, "{away} {both}");
}

/// Another mesh that advertises no room for relays doesn't slow an effect.
#[test]
fn an_effect_beside_another_mesh() {
    let mut took = Vec::new();
    for s in [false, true] {
        let mut w = room(4, 21);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2], &c, 300, 15_000);
        w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("b, c sync");
        w.run_until(10_000, |w| (0..3).all(|i| w.nodes[i].stack.time.synced())).expect("mesh time");
        if s {
            other_mesh(&mut w, 3);
            w.nodes[3].stack.node.net.mesh.set_caps(1, 4);
            w.run_ms(3_000);
        }
        w.share_effect(GW, 100, &effect_bytes(3_500, 1), None).expect("share");
        took.push(w.run_until(40_000, |w| (0..3).all(|i| w.nodes[i].applied.iter().any(|a| a.op_id == 100))));
    }
    eprintln!("effect of 3500 B on 3 lamps, ms (alone, beside another mesh): {took:?}");
    let (alone, beside) = (took[0].expect("alone"), took[1].expect("beside another mesh"));
    assert!(beside <= alone + 2_000, "{beside} ms against {alone}");
}

#[test]
fn replayed_frames_are_rejected_live_and_after_a_reboot() {
    let mut w = room(6, 5);
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 100, 10_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).unwrap();
    let mark = w.air.sniffed().len();
    let sent = control(&mut w, 7, Targets::All);
    w.run_ms(1_000);
    assert_eq!(receivers(&w, 7, sent).len(), 5);
    let captured: Vec<Sniffed> = w.air.sniffed()[mark..].to_vec();
    let dup0 = sum_guard(&w, |s| s.replay_duplicate);
    for f in &captured {
        w.air.inject(f.from, f.bytes.clone());
    }
    w.run_ms(1_000);
    assert!(receivers(&w, 7, sent).iter().all(|g| g.1 == 1), "acted on once");
    let dup = sum_guard(&w, |s| s.replay_duplicate) - dup0;
    assert!(dup > 0);

    // Fixture 3 reboots: no replay state, no session. A minute later the attacker replays
    // the captured control. The frames may pass the envelope (no state for the sender), but
    // the command is held, the grant re-synced, and the old sequence refused.
    let rebooted_at = w.now();
    w.reboot(3);
    w.run_until(10_000, |w| is_member(w, 3)).unwrap();
    w.run_ms(60_000);
    let before = w.nodes[3].stack.sessions.stats.stale;
    for f in &captured {
        w.air.inject(f.from, f.bytes.clone());
    }
    w.run_ms(5_000);
    assert!(w.nodes[3].synced(SESSION), "re-synced through the held command");
    assert!(w.nodes[3].controls().iter().all(|c| c.0 < rebooted_at), "the rebooted node never acted on the replay");
    let stale = w.nodes[3].stack.sessions.stats.stale - before;
    assert!(receivers(&w, 7, sent).iter().all(|g| g.1 == 1));
    // And real commands work again.
    let sent = control(&mut w, 8, Targets::All);
    w.run_ms(1_000);
    assert!(receivers(&w, 8, sent).iter().any(|g| g.0 == 3));
    let g3 = w.nodes[3].stack.node.guard.stats;
    eprintln!(
        "replay: {} frames replayed; {dup} duplicates refused live; after a reboot: {} short-header frames dropped (no state), {} replays refused by restored/learned windows, {stale} held commands refused as stale; nothing acted on",
        captured.len(),
        g3.unsynced_short,
        g3.replay_duplicate + g3.replay_too_old
    );
}

#[test]
fn closed_join_with_and_without_the_secret() {
    let mut w = room(6, 6);
    let c = creds(&w);
    let rotated = Credentials { mesh_key: Some((2, [0x22; 16])), ..c };
    for i in 0..4 {
        w.power_on(i, Some((&rotated, ProvisionSource::App)));
    }
    w.run_ms(3_000);
    w.power_on(4, Some((&c, ProvisionSource::Factory)));
    // Its own key is one behind: it keeps it until it has the newer one.
    let ms = w.run_until(20_000, |w| w.nodes[4].stack.membership.state.unwrap().epoch == 2).expect("gets the new key with the secret");
    assert!(is_member(&w, 4));
    let s4 = w.nodes[4].stack.membership.state.unwrap();
    assert_eq!((s4.epoch, s4.mesh_key), (2, [0x22; 16]));
    let bare = Credentials { mesh_id: w.mesh_id, ..Credentials::default() };
    w.power_on(5, Some((&bare, ProvisionSource::Factory)));
    w.run_ms(15_000);
    assert_eq!(w.nodes[5].stack.membership.phase(), Phase::Joining);
    let p = *w.nodes[GW].pending().iter().find(|p| p.node == id(5)).expect("the gateway lists it");
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3, 4], 10_000).unwrap();
    let t = w.local(GW);
    w.nodes[GW].stack.admit(t, CONN, &p).unwrap();
    let ams = w.run_until(10_000, |w| is_member(w, 5)).expect("admitted");
    assert_eq!(w.nodes[5].stack.membership.admin_key(), Some(&w.admin.public()), "admin key delivered, authenticated");
    w.run_until(10_000, |w| w.nodes[5].synced(SESSION)).expect("syncs");
    let sent = control(&mut w, 9, Targets::All);
    w.run_ms(1_000);
    assert_eq!(receivers(&w, 9, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [1, 2, 3, 4, 5]);
    eprintln!("closed join: with the secret in {ms} ms; without, admitted {ams} ms after the admin's tap");
}

/// A member that missed a rotation (alone at epoch 1 when the others come up at epoch 2) follows
/// the mesh: it waits for a second advert at the newer epoch (#1793: one damaged advert must not
/// demote a member), then joins with the site secret. Prints how long it took.
#[test]
fn a_member_that_missed_a_rotation_follows_it() {
    let mut w = room(5, 7);
    let c = creds(&w);
    w.power_on(4, Some((&c, ProvisionSource::Factory)));
    w.run_until(12_000, |w| is_member(w, 4)).expect("a member at epoch 1, alone");
    assert_eq!(w.nodes[4].stack.membership.state.unwrap().epoch, 1);
    let rotated = Credentials { mesh_key: Some((2, [0x22; 16])), ..c };
    for i in 0..4 {
        w.power_on(i, Some((&rotated, ProvisionSource::App)));
    }
    let ms = w
        .run_until(20_000, |w| is_member(w, 4) && w.nodes[4].stack.membership.state.unwrap().epoch == 2)
        .expect("follows the rotation");
    assert_eq!(w.nodes[4].stack.membership.state.unwrap().mesh_key, [0x22; 16]);
    assert!(w.nodes[4].stack.membership.stats.newer_once >= 1);
    eprintln!("missed rotation: a member at epoch 2 {ms} ms after the others came up");
}

/// The gateway alone in the mesh (every other member off) admits the fixture waiting to
/// join: the admit has no roster to reach, but it is the gateway's own command (D-519 bench:
/// refused with NoRecipients, MESH_ADMIN_NO_MEMBERS in the app).
#[test]
fn a_lone_gateway_admits_a_pending_join() {
    let mut w = room(2, 9);
    let c = creds(&w);
    w.power_on(GW, Some((&c, ProvisionSource::App)));
    w.run_ms(3_000);
    let bare = Credentials { mesh_id: w.mesh_id, ..Credentials::default() };
    w.power_on(1, Some((&bare, ProvisionSource::Factory)));
    w.run_ms(15_000);
    assert_eq!(w.nodes[1].stack.membership.phase(), Phase::Joining);
    let p = *w.nodes[GW].pending().iter().find(|p| p.node == id(1)).expect("the gateway lists it");
    w.unlock_and_sync(GW, SESSION, &[], 1_000);
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.admit(t, CONN, &p), Ok(0), "applied here, no packet to send");
    let ms = w.run_until(10_000, |w| is_member(w, 1)).expect("admitted");
    assert_eq!(w.nodes[1].stack.membership.admin_key(), Some(&w.admin.public()), "admin key delivered, authenticated");
    eprintln!("lone gateway: admitted {ms} ms after the admin's tap");
}

/// Once a pending fixture is admitted, the members that heard its join requests stop
/// forwarding them: the gateway doesn't list it as pending again (D-519 bench: a third member
/// re-announced the joined lamp every 10 s).
#[test]
fn an_admitted_join_stops_being_forwarded() {
    let mut w = room(6, 11);
    let c = creds(&w);
    for i in 0..4 {
        w.power_on(i, Some((&c, ProvisionSource::App)));
    }
    w.run_ms(3_000);
    let bare = Credentials { mesh_id: w.mesh_id, ..Credentials::default() };
    w.power_on(5, Some((&bare, ProvisionSource::Factory)));
    w.run_ms(15_000);
    let p = *w.nodes[GW].pending().iter().find(|p| p.node == id(5)).expect("the gateway lists it");
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 10_000).unwrap();
    let t = w.local(GW);
    w.nodes[GW].stack.admit(t, CONN, &p).unwrap();
    w.run_until(10_000, |w| is_member(w, 5)).expect("admitted");
    // Forwards already in flight may land just after the admit; after that, none.
    w.run_ms(15_000);
    // Every node, the joined one included (it wasn't a member when the admit went out, so
    // it never saw it: on the bench it logged its own join re-announced by another member).
    let since: Vec<usize> = (0..6).map(|g| w.nodes[g].events.len()).collect();
    w.run_ms(45_000);
    let again: Vec<usize> = (0..6)
        .filter(|&g| w.nodes[g].events[since[g]..].iter().any(|(_, e)| matches!(e, Ev::Pending(p) if p.node == id(5))))
        .collect();
    assert!(again.is_empty(), "members still announce the joined node as pending: {again:?}");
}

#[test]
fn locked_mode_rejects_an_unapproved_device() {
    let mut w = room(6, 7);
    let c = creds(&w);
    let locked = Credentials { mode: Mode::Locked, mesh_key: Some((3, [0x33; 16])), ..c };
    for i in 0..5 {
        w.power_on(i, Some((&locked, ProvisionSource::App)));
    }
    w.run_ms(2_000);
    w.power_on(5, Some((&c, ProvisionSource::Factory)));
    w.run_ms(15_000);
    assert_eq!(w.nodes[5].stack.membership.state.unwrap().epoch, 1, "keeps only the older key it came with");
    assert_ne!(w.nodes[5].stack.membership.state.unwrap().mesh_key, [0x33; 16]);
    let not_allowed: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.not_allowed).sum();
    assert!(not_allowed > 0);
    let p = *w.nodes[GW].pending().iter().find(|p| p.node == id(5)).expect("pending at the gateway");
    // A forged admit (an insider's group-key packet "from the gateway") does nothing.
    inject_as(&mut w, 1, id(GW), Port::Membership, &[0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0x10, 0x10, 0x06, 0, 0, 0, 0, 0, 0, 0, 0]);
    w.run_ms(3_000);
    assert_eq!(w.nodes[5].stack.membership.state.unwrap().epoch, 1, "keeps only the older key it came with");
    assert_ne!(w.nodes[5].stack.membership.state.unwrap().mesh_key, [0x33; 16]);
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3, 4], 10_000).unwrap();
    let t = w.local(GW);
    w.nodes[GW].stack.admit(t, CONN, &p).unwrap();
    w.run_until(10_000, |w| w.nodes[5].stack.membership.state.unwrap().epoch == 3).expect("admitted");
    assert_eq!(w.nodes[5].stack.membership.state.unwrap().mesh_key, [0x33; 16]);
    assert!(w.nodes[..5].iter().all(|n| n.stack.membership.state.unwrap().allow.contains(&p.key_hash)));
    eprintln!("locked: refused {not_allowed} requests with a valid site secret until approved");
}

/// Remove a fixture: one signed order, new mesh key and site secret, per-member wraps; the
/// removed one is left on the old epoch and refused at join.
fn removal(n: usize, grid: bool, seed: u64) -> (i64, usize, usize, u32) {
    let mut w = if grid {
        let mut w = World::new(RadioModel::default(), seed);
        let side = (n as f64).sqrt().ceil() as usize;
        for i in 0..n {
            let mut p = Placement::at((i % side) as f64 * 4.0, (i / side) as f64 * 4.0);
            p.enclosure_db = 15.0;
            p.clock_offset_us = ((i as i64 * 7_919) % 1_000_000) - 500_000;
            p.clock_ppm = ((i as f64 * 13.0) % 40.0) - 20.0;
            w.add(id(i), p);
        }
        w
    } else {
        room(n, seed)
    };
    let all: Vec<usize> = (0..n).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 0, 30_000);
    if w.unlock_and_sync(GW, SESSION, &all, 90_000).is_none() {
        let synced = all.iter().filter(|&&i| w.nodes[i].synced(SESSION)).count();
        let roster = w.nodes[GW].stack.gateway.as_ref().unwrap().len();
        let st = w.nodes[GW].stack.gateway.as_ref().unwrap().stats;
        let m = w.nodes[GW].stack.node.net.mesh.stats;
        panic!("roster incomplete: synced {synced}/{n}, roster {roster}, {st:?}, gw mesh {m:?}, air {:?}", w.air.stats());
    }
    let victim = n - 1;
    let removed = w.nodes[victim].stack.key_hash();
    let (mk, ss) = ([0xA5u8; 16], [0x5Au8; 32]);
    let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[removed]);
    let t = w.local(GW);
    let mut evs = Vec::new();
    w.nodes[GW].stack.rotate(t, CONN, order, &mk, &ss, &[id(victim)], &mut |e| evs.push(Ev::from(e))).unwrap();
    let rest: Vec<usize> = (1..victim).collect();
    let t0 = w.now();
    let acked = w
        .run_until(60_000, |w| w.nodes[GW].stack.rekeyer.as_ref().unwrap().done_us.is_some())
        .unwrap_or_else(|| panic!("rotation did not converge: {} left", w.nodes[GW].stack.rekeyer.as_ref().unwrap().remaining()));
    let switched = w.run_until(30_000, |w| rest.iter().all(|&i| w.nodes[i].stack.node.guard.epoch() == Some(2))).expect("everyone switched");
    let ms = (w.now() - t0) / 1_000;
    eprintln!("  rekey {n}: all acked after {acked} ms, all sending under the new key after {ms} ms (+{switched})");
    assert_eq!(w.nodes[victim].stack.node.guard.epoch(), Some(1), "the removed fixture keeps the old key");
    let packets = 1 + (n - 2).div_ceil(splanc_mesh::rekey::WRAPS_PER_PACKET);
    let bytes = RekeyHead::LEN + (n - 2) * 26 + (packets - 1) * RekeyWraps::len_for(0);
    // After the 60 s overlap, the removed fixture cannot read control; its rejoin is refused.
    w.run_ms(61_000);
    let sent = control(&mut w, 42, Targets::All);
    w.run_ms(2_000);
    assert!(!receivers(&w, 42, sent).iter().any(|g| g.0 == victim));
    let revoked: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.revoked).sum();
    (ms, bytes, packets, revoked)
}

#[test]
fn removal_rekey_6_fixtures() {
    let (ms, bytes, packets, revoked) = removal(6, false, 8);
    assert!(ms < 5_000, "{ms}");
    eprintln!("rekey 6 fixtures: converged in {ms} ms; {bytes} B in {packets} packets; removed fixture's rejoins refused {revoked}");
}

#[test]
fn removal_rekey_64_fixtures() {
    let (ms, bytes, packets, revoked) = removal(64, true, 9);
    assert!(ms < 20_000, "{ms}");
    eprintln!("rekey 64 fixtures (8x8 grid, 4 m): converged in {ms} ms; {bytes} B in {packets} packets; rejoins refused {revoked}");
}

/// Revocable access (docs/design/share-links.md): a delegate the admin key certified
/// administers the mesh through one gateway (its certificate travels ahead of its grant);
/// the owner, through another gateway, rotates the keys with the delegate on the revocation
/// list; every member drops the delegate's session, its gateway locks, and the delegate's
/// grant is refused from then on.
#[test]
fn a_delegate_administers_until_the_owner_revokes_it() {
    let n = 6;
    let mut w = room(n, 21);
    let all: Vec<usize> = (0..n).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 0, 30_000);

    let delegate = AdminSigner::from_secret(b"a delegate's key", w.mesh_id);
    let cert = w.admin.delegation(w.mesh_id, delegate.public(), admin::NO_EXPIRY);
    let local_s = (w.local(GW) / 1_000_000) as u32;
    let g = delegate.delegated_grant(w.mesh_id, SESSION, w.nodes[GW].id, w.nodes[GW].stack.dev.public_key(), local_s + 3600);

    // Without its certificate the gateway refuses the grant.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.unlock(t, CONN, &g, None), Err(UnlockError::BadGrant));
    w.run_ms(2_100);
    let t = w.local(GW);
    w.nodes[GW].stack.unlock(t, CONN, &g, Some(&cert)).expect("a certified delegate's grant");
    let members: Vec<usize> = (1..n).collect();
    let ms = w.run_until(60_000, |w| members.iter().all(|&m| w.nodes[m].synced(SESSION))).expect("members synced to the delegate's session");
    let sent = control(&mut w, 41, Targets::All);
    w.run_ms(2_000);
    assert_eq!(receivers(&w, 41, sent).len(), n - 1, "the delegate commands every member");
    eprintln!("delegate: {} members synced in {ms} ms, commands reach all", n - 1);

    // The owner, on another gateway, revokes it with a key rotation.
    const OWNER_GW: usize = 1;
    const OWNER_SESSION: u32 = 2;
    w.unlock_and_sync(OWNER_GW, OWNER_SESSION, &all, 60_000).expect("owner session");
    let dh = splanc_mesh::crypto::key_hash(&delegate.public());
    let (mk, ss) = ([0xA6u8; 16], [0x6Au8; 32]);
    let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[dh]);
    let t = w.local(OWNER_GW);
    w.nodes[OWNER_GW].stack.rotate(t, CONN, order, &mk, &ss, &[], &mut |_| {}).unwrap();
    let others: Vec<usize> = (0..n).filter(|&i| i != OWNER_GW).collect();
    w.run_until(60_000, |w| others.iter().all(|&i| !w.nodes[i].synced(SESSION))).expect("every member dropped the delegate's session");
    assert!(w.nodes[GW].stack.gateway.is_none(), "the delegate's gateway session is gone");
    assert!(!w.nodes[GW].stack.signing_session(CONN), "its connection is locked");
    assert!(w.nodes.iter().all(|x| x.stack.sessions.delegation(&dh).is_none()), "no member keeps its certificate");

    // Its grant (and a fresh one) is refused from now on; the owner still commands.
    w.run_ms(2_100);
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.unlock(t, CONN, &g, Some(&cert)), Err(UnlockError::BadGrant));
    let sent = control_on(&mut w, OWNER_GW, 43, Targets::All);
    w.run_ms(2_000);
    assert_eq!(receivers(&w, 43, sent).len(), n - 1, "the owner's session is untouched");
}

/// A command for 64 members takes several packets (per-receiver MACs).
#[test]
fn per_receiver_mac_cost() {
    for (n, body) in [(6usize, 20usize), (16, 20), (64, 20)] {
        let per = admin::recipients_per_packet(192, body);
        let packets = n.div_ceil(per);
        let bytes = packets * (admin::COMMAND_HEADER + body) + n * ENTRY_LEN;
        eprintln!("command to {n}: {packets} packet(s), {bytes} B ({} B of MACs)", n * ENTRY_LEN);
        assert!(Command::parse(&[0; 13]).is_some());
    }
}

/// Q11: the app renews the grant in the background before it expires; commands keep flowing
/// across the original expiry, and members only verify a signature (no new keys or acks).
#[test]
fn grant_renewal_keeps_a_live_show_running() {
    let mut w = room(6, 11);
    w.grant_ttl_s = 660; // renewal is due 600 s before expiry: after a minute
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 0, 10_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).unwrap();
    let mut sent = Vec::new();
    for op in 0..150u32 {
        sent.push((op, control(&mut w, 1000 + op, Targets::All)));
        w.run_ms(5_000);
    }
    let mut missing = 0;
    for (op, at) in &sent {
        missing += 5 - receivers(&w, 1000 + op, *at).len();
    }
    let renewals: u32 = w.nodes.iter().map(|n| n.stack.sessions.stats.renewals).sum();
    let expired: u32 = w.nodes.iter().map(|n| n.stack.sessions.stats.stale).sum();
    assert!(w.renewals >= 1 && renewals >= 5, "app {} members {renewals}", w.renewals);
    assert_eq!(expired, 0, "nothing refused as expired or stale");
    assert!(missing <= 4, "{missing} of 750 missing");
    let jobs: u32 = w.nodes.iter().map(|n| n.stack.crypto_jobs).sum();
    eprintln!("renewal: {} app renewals over 750 s, {renewals} member re-verifies, {jobs} crypto jobs in all (none per command); {missing}/750 commands missed", w.renewals);
}

/// Q15: the adaptive hop limit reaches the far end of a line that a fixed limit of 3 cannot.
#[test]
fn adaptive_hop_limit_reaches_the_end_of_a_line() {
    let mut out = Vec::new();
    for adaptive in [false, true] {
        let mut w = World::new(RadioModel::default(), 12);
        w.adaptive_hops = adaptive;
        w.hop_limit = 3;
        let n = 16;
        for i in 0..n {
            let mut p = Placement::at(i as f64 * 5.0, 0.0);
            p.enclosure_db = 15.0;
            w.add(id(i), p);
        }
        let c = Credentials { mesh_key: Some((1, [7; 16])), ..creds(&w) };
        for i in 0..n {
            w.power_on(i, Some((&c, ProvisionSource::App)));
        }
        w.run_ms(15_000);
        let all: Vec<usize> = (0..n).collect();
        w.unlock_and_sync(GW, SESSION, &all, 60_000);
        let mut far = 0;
        for op in 0..10 {
            let at = control(&mut w, 500 + op, Targets::All);
            w.run_ms(1_000);
            far += receivers(&w, 500 + op, at).iter().filter(|g| g.0 >= n - 3).count();
        }
        out.push((far, w.nodes[GW].stack.hop_limit(w.local(GW))));
    }
    assert_eq!(out[0].0, 0, "fixed 3 hops never reach the last three: {out:?}");
    assert!(out[1].0 >= 25, "adaptive reaches them: {out:?}");
    eprintln!("adaptive hops (line of 16, 5 m): fixed 3 reached the last 3 nodes {}/30 times; adaptive (limit {}) {}/30", out[0].0, out[1].1, out[1].0);
}

/// Q12: every node starts at the most robust rate and climbs while its neighbours keep
/// hearing it; with people walking through the room it backs off and control still gets
/// through.
#[test]
fn rate_adaptation_climbs_and_survives_walking() {
    let m = RadioModel { adaptive: true, walking: true, ..RadioModel::default() };
    let mut w = World::new(m, 13);
    for i in 0..6 {
        let a = i as f64 * std::f64::consts::TAU / 6.0;
        let mut p = Placement::at(3.0 * a.cos(), 3.0 * a.sin());
        p.enclosure_db = 10.0;
        w.add(id(i), p);
    }
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 0, 10_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).unwrap();
    w.run_ms(20_000);
    let mut got = 0;
    for op in 0..300u32 {
        let at = control(&mut w, 2000 + op, Targets::All);
        w.run_ms(33);
        let _ = at;
    }
    w.run_ms(1_000);
    for (i, n) in w.nodes.iter().enumerate() {
        if i != GW {
            got += n.controls().iter().filter(|c| c.2 >= 2000).count();
        }
    }
    let rates: Vec<f64> = (0..6).map(|i| Rate::LADDER[w.air.rate_ctl(i).ix].mbps()).collect();
    let changes: u32 = (0..6).map(|i| w.air.rate_ctl(i).changes).sum();
    let ratio = got as f64 / 1500.0;
    assert!(rates.iter().all(|&r| r >= 6.0), "{rates:?}");
    assert!(ratio >= 0.98, "{ratio}");
    eprintln!("rate adaptation (6 fixtures, walking): rates now {rates:?} Mb/s, {changes} changes in {} s; 30 Hz control delivered {:.1}%", w.now() / 1_000_000, ratio * 100.0);
}

/// Mesh time and `apply_at` across the radiolarians (M4, §6): clocks off by up to ~0.2 s and
/// ±20 ppm, CSMA, collisions and RX-stamp jitter. Mesh time forms with no root, every member
/// maps one show epoch onto its own clock, and a scheduled change lands at one instant; a
/// member that reboots rejoins the running time (it never founds a second one).
#[test]
fn mesh_time_and_apply_at_skew() {
    use splanc_mesh::meshtime::SyncState;
    let mut w = room(6, 41);
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 150, 20_000);
    w.run_ms(15_000);
    // The spread of mesh time across the members at one instant, sampled for 60 s.
    let spread = |w: &World| -> i64 {
        let m: Vec<i64> = (0..6).map(|i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
        m.iter().max().unwrap() - m.iter().min().unwrap()
    };
    let mut worst = 0;
    let mut sum = 0;
    for _ in 0..120 {
        w.run_ms(500);
        let s = spread(&w);
        worst = worst.max(s);
        sum += s;
    }
    assert!((0..6).all(|i| w.nodes[i].stack.time.state == SyncState::Synced));
    // Node 0's app sets the show epoch 2 s ahead; a change is scheduled for epoch + 1.5 s.
    // On a mesh with an admin key the epoch is the admin session's (M7): node 0 holds one,
    // and the members take the epoch from its signed TIME_BASE.
    w.unlock_and_sync(0, SESSION, &all, 15_000).expect("session");
    let epoch_mesh = w.nodes[0].stack.time.mesh_us(w.local(0)) + 2_000_000;
    w.nodes[0].stack.originate_epoch(splanc_mesh::stack::EpochSource::Console, Some(epoch_mesh)).expect("console under a session");
    w.run_ms(2_000);
    let apply_mesh = epoch_mesh + 1_500_000;
    // Each member's local instant of the change, in global time.
    let mut global: Vec<i64> = Vec::new();
    for i in 0..6 {
        let n = &w.nodes[i].stack.time;
        assert_eq!(n.epoch.and_then(|e| e.epoch_mesh_us), Some(epoch_mesh), "node {i} has the epoch");
        let local_at = n.local_us(apply_mesh);
        // Invert the node's clock: local = g + off + g*ppm.
        let p = w.air.0.borrow().st[w.nodes[i].index].place;
        let g = ((local_at - p.clock_offset_us) as f64 / (1.0 + p.clock_ppm / 1e6)) as i64;
        global.push(g);
    }
    let skew = global.iter().max().unwrap() - global.iter().min().unwrap();
    // A member reboots: it rejoins the running time.
    w.reboot(3);
    w.run_ms(20_000);
    let t3 = &w.nodes[3].stack.time;
    assert!(t3.stats.joined >= 1 && t3.stats.founded == 0, "{:?}", t3.stats);
    let mut after = 0;
    for _ in 0..20 {
        w.run_ms(500);
        after = after.max(spread(&w));
    }
    println!(
        "mesh time (6 nodes): spread mean {} µs worst {worst} µs; apply_at skew {skew} µs; after a reboot worst {after} µs",
        sum / 120
    );
    assert!(worst < 200, "mesh time spread {worst} µs");
    assert!(skew < 200, "apply_at skew {skew} µs");
    assert!(after < 200, "after the reboot {after} µs");
}

/// Every further neighbour makes the time beacon 80 µs longer, a show epoch 112 µs. That is time on
/// air, not a late packet: with 1 to 8 neighbours, with an epoch and without, lamps trust each
/// other's time and stay together (#2221: from three lamps on they ran almost free).
#[test]
fn clocks_stay_together_with_any_number_of_neighbours() {
    use splanc_mesh::meshtime::SyncState;
    let mut bad = Vec::new();
    for n in 2..=9usize {
        for epoch in [false, true] {
            let mut w = room(n, 90 + n as u64);
            as_on_boards(&w);
            let all: Vec<usize> = (0..n).collect();
            let c = creds(&w);
            form(&mut w, &all, &c, 150, 30_000);
            w.run_ms(20_000);
            if epoch {
                w.unlock_and_sync(0, SESSION, &all, 30_000).expect("session");
                let at = w.nodes[0].stack.time.mesh_us(w.local(0)) + 2_000_000;
                w.nodes[0].stack.originate_epoch(splanc_mesh::stack::EpochSource::Console, Some(at)).expect("epoch");
                w.run_ms(15_000);
            }
            let (mut apart, mut err, mut delay) = (0, 0, 0);
            for k in 0..240 {
                w.run_ms(500);
                if k == 80 && n > 2 {
                    w.reboot(n - 1); // it comes back on a crystal up to 64 ppm from the others'
                }
                if (80..140).contains(&k) {
                    continue;
                }
                let m: Vec<i64> = all.iter().map(|&i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
                apart = apart.max(m.iter().max().unwrap() - m.iter().min().unwrap());
                for &i in &all {
                    let t = &w.nodes[i].stack.time;
                    assert_eq!(t.state, SyncState::Synced, "{n} lamps, lamp {i}");
                    err = err.max(t.quality.err_us);
                    delay = delay.max(t.peers.iter().flatten().filter_map(|p| p.lat_us).map(i32::abs).max().unwrap_or(0));
                }
            }
            println!("{n} lamps, epoch {epoch}: at most {apart} µs apart, measured error at most {err} µs, link delay at most {delay} µs");
            if apart >= 200 || err >= 500 || delay >= 200 {
                bad.push((n, epoch, apart, err, delay));
            }
        }
    }
    assert!(bad.is_empty(), "(lamps, epoch, µs apart, µs measured error, µs delay): {bad:?}");
}

/// The lamps' beacons over Wi-Fi: sent at 1 Mb/s, and stamped 0.11 ms into the frame, so that a
/// link's delay with the time on air in it is what boards measured (0.93 ms with one neighbour).
fn as_on_boards(w: &World) {
    w.air.0.borrow_mut().m.rate = Rate::Dsss1;
    for n in &w.nodes {
        w.air.stamps_late(n.index, 110);
    }
}

/// Two lamps away from the others for a minute come back on their own time and are soon with them
/// again, however many there are. On boards with the fault of #2221 they were not: with one
/// neighbour a lamp is sure of its time (+-40 us), with three it counted each of them as +-1 ms and
/// still itself as +-40 us, so it followed nobody and ended up 0.3 to 0.7 ms off.
#[test]
fn two_lamps_back_from_a_split_are_soon_in_time() {
    let mut bad = Vec::new();
    for n in [3usize, 4, 6, 9] {
        for ppm in [-10.0, 10.0] {
            let mut w = room(n, 60 + n as u64);
            as_on_boards(&w);
            for i in 0..n {
                let at = w.nodes[i].index;
                w.air.0.borrow_mut().st[at].place.clock_ppm = if i >= n - 2 { ppm } else { i as f64 * 0.5 };
            }
            let all: Vec<usize> = (0..n).collect();
            let c = creds(&w);
            form(&mut w, &all, &c, 150, 30_000);
            w.run_ms(30_000);
            let link = |w: &World, l| (0..n - 2).for_each(|i| (n - 2..n).for_each(|j| w.air.link(i, j, l)));
            link(&w, None);
            w.run_ms(60_000);
            let away = skew_us(&w, n - 1);
            link(&w, Some(0.0));
            w.run_ms(15_000);
            let mut apart = 0;
            for _ in 0..120 {
                w.run_ms(500);
                let m: Vec<i64> = all.iter().map(|&i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
                apart = apart.max(m.iter().max().unwrap() - m.iter().min().unwrap());
            }
            println!("{n} lamps, {ppm} ppm: {away} us off after the minute, then at most {apart} us apart");
            if apart >= 150 {
                bad.push((n, ppm, away, apart));
            }
        }
    }
    assert!(bad.is_empty(), "(lamps, ppm, us off after the split, us apart later): {bad:?}");
}

/// One direction that is really late is still no measure of time, over Wi-Fi too: the lamps with
/// clean links between them keep together, count the late one's time as that uncertain, and the
/// late one states at least how far off it is.
#[test]
fn a_late_direction_over_wifi_is_not_trusted() {
    for late_us in [3_000i64, 12_000, 30_000] {
        let mut w = room(4, 77);
        w.air.0.borrow_mut().m.rate = Rate::Dsss1;
        let all: Vec<usize> = (0..4).collect();
        w.air.stamps_late(w.nodes[3].index, late_us);
        let c = creds(&w);
        form(&mut w, &all, &c, 150, 30_000);
        w.run_ms(30_000);
        let (mut apart, mut off) = (0, 0);
        for _ in 0..120 {
            w.run_ms(500);
            let m: Vec<i64> = (0..3).map(|i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
            apart = apart.max(m.iter().max().unwrap() - m.iter().min().unwrap());
            let o = skew_us(&w, 3).abs();
            off = off.max(o);
            let says = w.nodes[3].stack.time.report_err_us();
            assert!(o <= says, "{late_us} µs late: {o} µs off, states {says}");
        }
        let seen = w.nodes[0].stack.time.peers.iter().flatten().find(|p| p.id == id(3)).unwrap();
        let (_, err) = seen.theta(w.local(0)).unwrap();
        println!("{late_us} µs late: the others {apart} µs apart, the late one {off} µs off, its samples count as +-{err} µs");
        assert!(err >= late_us / 2 - 200, "{late_us} µs late: its samples count as +-{err} µs");
        assert!(apart < 200, "{late_us} µs late: the others are {apart} µs apart");
    }
}

/// #1424 M1: the error a member reports (`StatusMsg.time_err_us`, the app's `timeErrUs`)
/// tracks how far its mesh time really is from its peers', instead of reading the 40 µs
/// floor forever. Six members synced; one is pushed off by a skew each second for 8 s (more
/// than the 500 ppm slew pulls back), then left to recover. At every sample its reported
/// error covers its true distance from the others' mean (simulator ground truth), and the
/// gateway's copy of its status (the app's view) says the same after a status broadcast.
#[test]
fn reported_time_error_tracks_an_injected_skew() {
    use splanc_mesh::gateway::StatusMsg;
    use splanc_mesh::meshtime::SyncReport;
    let mut w = room(6, 43);
    let all: Vec<usize> = (0..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 150, 20_000);
    w.run_ms(15_000);
    // Each member's status, as the firmware fills it (mesh_gw.rs ns_mesh_status).
    let status = |w: &mut World| {
        for n in w.nodes.iter_mut() {
            let t = &n.stack.time;
            let st = StatusMsg { firmware: 9, fps: 80, sync: t.report_last() as u8, time_err_us: t.report_err_us().clamp(0, 65_535) as u16, ..StatusMsg::default() };
            n.stack.set_status(st);
        }
    };
    // Member 3's true distance from the mean of the others (µs).
    let truth = |w: &World| -> i64 {
        let m: Vec<i64> = (0..6).map(|i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
        let others = (m.iter().sum::<i64>() - m[3]) / 5;
        (m[3] - others).abs()
    };
    let steady: Vec<u32> = (0..6).map(|i| w.nodes[i].stack.time.quality.err_us).collect();
    assert!(steady.iter().all(|&e| e < 200), "steady-state errors {steady:?}");
    assert!((0..6).all(|i| w.nodes[i].stack.time.report_last() == SyncReport::Synced));
    let mut rows = Vec::new();
    // 8 s of skew (~8 ms), then ~16 s to slew back at 500 ppm, and some to spare.
    for k in 0..28 {
        if k < 8 {
            w.nodes[3].stack.time.clock.offset_us += 1_500;
        }
        w.run_ms(1_000);
        let (tr, q) = (truth(&w), w.nodes[3].stack.time.quality);
        rows.push((k, tr, q.err_us, q.offset_us));
        // The reported error was measured at the member's last update (<= one beacon
        // period ago): it covers the truth then, give or take a beacon's slew (250 µs).
        assert!(i64::from(q.err_us) + 300 >= tr, "k {k}: reported {} < true {tr} ({q:?})", q.err_us);
    }
    let worst = rows.iter().map(|r| r.1).max().unwrap();
    assert!(worst > 5_000, "the skew really was injected: {rows:?}");
    // The app's view: the gateway's copy of member 3's status at the worst point.
    let mut w2 = room(6, 43);
    form(&mut w2, &all, &c, 150, 20_000);
    w2.run_ms(15_000);
    for _ in 0..6 {
        w2.nodes[3].stack.time.clock.offset_us += 1_500;
        w2.run_ms(1_000);
    }
    status(&mut w2);
    let sent = w2.nodes[3].stack.time.report_err_us();
    w2.run_until(15_000, |w| w.nodes[GW].stack.fanout.members.iter().flatten().any(|m| m.node == id(3) && m.status.is_some_and(|s| s.time_err_us > 1_000))).expect("member 3's status reaches the gateway");
    let seen = w2.nodes[GW].stack.fanout.members.iter().flatten().find(|m| m.node == id(3)).and_then(|m| m.status).unwrap();
    println!("reported time error, member 3 skewed 1.5 ms/s for 8 s: (s, true µs, reported µs, offset µs) {rows:?}; gateway sees {} µs (sent {sent})", seen.time_err_us);
    assert!(rows.iter().all(|r| i64::from(r.2) <= r.1 + 1_000), "the report does not overstate either: {rows:?}");
    assert!(i64::from(seen.time_err_us) >= sent / 2, "{seen:?} vs {sent}");
    // Recovered: back under 300 µs.
    assert!(rows.last().unwrap().2 < 300, "{rows:?}");
}

/// Mesh M5 (§8.2) on a dev closed mesh (no admin key, desk #67): the gateway opens its session
/// on the envelope, fans control out, members answer per the relay allow-list, the gateway
/// aggregates; member status reaches the gateway; only the gateway's session starts epochs.
#[test]
fn gateway_fan_out_on_envelope_trust() {
    use splanc_mesh::gateway::{self, ReplyMsg, Status, StatusMsg};
    use splanc_mesh::stack::EpochSource;
    let mut w = room(3, 5);
    let all: Vec<usize> = (0..3).collect();
    let c = Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), ..Credentials::default() };
    form(&mut w, &all, &c, 300, 15_000);
    assert!(w.nodes.iter().all(|n| n.stack.envelope_trust()));
    // Not open yet: no control, no epoch from the app's connection.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.send_control(t, CONN, 1, Targets::All, b"x"), Err(SendError::Locked));
    assert_eq!(w.nodes[GW].stack.originate_epoch(EpochSource::Connection(CONN), Some(5)), None);
    w.nodes[GW].stack.open_gateway(CONN).expect("envelope trust");
    assert!(w.nodes[GW].stack.originate_epoch(EpochSource::Connection(CONN), Some(5)).is_some());
    assert_eq!(w.nodes[GW].stack.originate_epoch(EpochSource::Connection(CONN + 1), Some(6)), None, "another connection");
    assert_eq!(w.nodes[1].stack.originate_epoch(EpochSource::Connection(CONN), Some(7)), None, "a member");
    // Status reaches the gateway.
    for (i, n) in w.nodes.iter_mut().enumerate() {
        n.stack.set_status(StatusMsg { firmware: 9, fps: 80, heap_free: 50_000 + i as u32, sync: 2, ..StatusMsg::default() });
    }
    w.run_ms(3_000);
    let listed: Vec<NodeId> = w.nodes[GW].stack.fanout.members.iter().flatten().filter(|m| m.status.is_some()).map(|m| m.node).collect();
    assert!(listed.contains(&id(1)) && listed.contains(&id(2)), "{listed:?}");
    // ... and so does what each member can hold (CapsMsg: a P4 member 16 KiB, a C6 4 KiB).
    for (i, n) in w.nodes.iter_mut().enumerate() {
        n.stack.set_caps(gateway::CapsMsg { fx_max: if i == 2 { 16_384 } else { 4_096 }, ipv4: [0; 4] });
    }
    w.run_ms(3_000);
    let t = w.local(GW);
    let caps = |w: &World, i: usize| w.nodes[GW].stack.fanout.member(t, id(i)).and_then(|m| m.caps).map(|c| c.fx_max);
    assert_eq!((caps(&w, 1), caps(&w, 2)), (Some(4_096), Some(16_384)));

    // Members answer every control they get, as the firmware does (mesh_ffi).
    let answer = |w: &mut World, seen: &mut std::collections::BTreeSet<(usize, u32)>| {
        for i in 1..3 {
            let ctls = w.nodes[i].controls();
            for (_, origin, op, inner) in ctls {
                if !seen.insert((i, op)) {
                    continue;
                }
                let (status, arm, code) = match gateway::relay_arm(&inner) {
                    Ok(a) => (Status::Ok, a as u8, 0),
                    Err(r) => (Status::Refused, gateway::client_arm(&inner).map_or(0, |a| a.0 as u8), r.code()),
                };
                w.nodes[i].stack.reply(origin, &ReplyMsg { op_id: op, status, arm, code }).expect("reply");
            }
        }
    };
    let mut seen = std::collections::BTreeSet::new();
    let brightness: &[u8] = &[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f];
    let rename: &[u8] = &[0xda, 0x01, 3, 0x0a, 1, b'x'];
    let mut results = Vec::new();
    for (op, inner, arm) in [(10u32, brightness, 31u8), (11, rename, 27)] {
        let t = w.local(GW);
        let expect = w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, inner, arm, 2_000_000).expect("send");
        assert_eq!(expect, 2);
        let mut got = None;
        for _ in 0..300 {
            w.run_ms(10);
            answer(&mut w, &mut seen);
            if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
                got = Some(r);
                break;
            }
        }
        let r = got.expect("a result");
        assert!(r.complete, "every member answered: {r:?}");
        results.push(r);
    }
    assert!(results[0].status[..2].iter().all(|s| *s == Status::Ok));
    assert!(results[1].status[..2].iter().all(|s| *s == Status::Refused));
    assert!(results[1].code[..2].iter().all(|c| *c == 27));
    let lat: Vec<u16> = results[0].latency_ms[..2].to_vec();
    println!("gateway fan-out (3 nodes, envelope trust): answers in {lat:?} ms; refusals {:?}", &results[1].code[..2]);
    // A mesh holding an admin key refuses the envelope framing, even from the real gateway.
    let mut w2 = room(2, 6);
    let c2 = creds(&w2);
    form(&mut w2, &[0, 1], &c2, 300, 15_000);
    assert!(!w2.nodes[GW].stack.envelope_trust());
    assert!(w2.nodes[GW].stack.open_gateway(CONN).is_err());
    let mut body = [0u8; 64];
    let bl = splanc_mesh::ports::ControlHeader::new(77, Targets::All).encode(brightness, &mut body).unwrap();
    let mut buf = [0u8; 128];
    let n = admin::seal_command(w2.mesh_id, splanc_mesh::ports::SESSION_ENVELOPE, 1, Port::Control as u8, &body[..bl], &[], &mut buf).unwrap();
    inject_as(&mut w2, GW, id(GW), Port::Control, &buf[..n]);
    w2.run_ms(1_000);
    assert!(w2.nodes[1].controls().is_empty());
    assert_eq!(w2.nodes[1].stack.router.stats.untrusted, 1);
}

/// Mesh M7 (§7.3, §7.6, §7.9), the `mesh_join_admin` HITL's script on the simulated air: a
/// closed mesh forms from the site secret; a fixture without it cannot join until the admin
/// admits it; control and the show epoch need the admin's signed session (an insider with the
/// mesh key can do neither: envelope framing and beacon epochs are refused); a revocation
/// rotates the keys without the removed fixture and survives a reboot (through the persisted
/// bytes); an eject sends one fixture out.
#[test]
fn join_admin_closed_mesh() {
    use splanc_mesh::meshtime::ShowEpoch;
    use splanc_mesh::stack::EpochSource;
    let mut w = room(3, 11);
    let c = creds(&w);
    let formed_ms = form(&mut w, &[0, 1], &c, 300, 15_000);
    assert!(!w.nodes[GW].stack.envelope_trust(), "an admin key: signed sessions only");
    // c knows the mesh and the admin key, not the site secret: it asks, and waits.
    let bare = Credentials { mesh_id: w.mesh_id, admin_key: Some(w.admin.public()), ..Credentials::default() };
    w.power_on(2, Some((&bare, ProvisionSource::App)));
    w.run_ms(15_000);
    assert_eq!(w.nodes[2].stack.membership.phase(), Phase::Joining, "unapproved: not a member");
    assert_eq!(w.nodes[2].stack.node.guard.epoch(), None, "holds no mesh key");
    let p = *w.nodes[GW].pending().iter().find(|p| p.node == id(2)).expect("the gateway lists it");
    assert_eq!(p.key_hash, w.nodes[2].stack.key_hash());
    assert!(w.nodes[GW].stack.membership.gateway_pending.iter().flatten().any(|q| q.node == id(2)));

    // Locked until a grant: no control, no admit, no epoch.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.send_control(t, CONN, 1, Targets::All, b"x"), Err(SendError::Locked));
    assert_eq!(w.nodes[GW].stack.admit(t, CONN, &p), Err(SendError::Locked));
    assert_eq!(w.nodes[GW].stack.originate_epoch(EpochSource::Connection(CONN), Some(5)), None);
    assert_eq!(w.nodes[GW].stack.originate_epoch(EpochSource::Console, Some(5)), None, "the console too");
    // An insider (b, holding the mesh key) frames control for "the gateway" on envelope trust.
    let brightness: &[u8] = &[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f];
    let mut body = [0u8; 64];
    let bl = splanc_mesh::ports::ControlHeader::new(66, Targets::All).encode(brightness, &mut body).unwrap();
    let mut buf = [0u8; 128];
    let n = admin::seal_command(w.mesh_id, splanc_mesh::ports::SESSION_ENVELOPE, 1, Port::Control as u8, &body[..bl], &[], &mut buf).unwrap();
    inject_as(&mut w, 1, id(1), Port::Control, &buf[..n]);
    w.run_ms(1_000);
    assert!(w.nodes[GW].controls().is_empty(), "refused");
    assert_eq!(w.nodes[GW].stack.router.stats.untrusted, 1);

    // The admin unlocks a, b syncs; the admin admits c; c joins (approval) and syncs too.
    let sync_ms = w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    let t = w.local(GW);
    w.nodes[GW].stack.admit(t, CONN, &p).expect("admit");
    let admit_ms = w.run_until(15_000, |w| is_member(w, 2)).expect("admitted");
    assert_eq!(w.nodes[2].stack.membership.admin_key(), Some(&w.admin.public()));
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
    let sent = control(&mut w, 2, Targets::All);
    w.run_ms(1_000);
    assert_eq!(receivers(&w, 2, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [1, 2]);

    // The show epoch: only a's session starts one, members take it from the signed TIME_BASE.
    let t = w.local(GW);
    let at = w.nodes[GW].stack.time.mesh_us(t) + 2_000_000;
    assert_eq!(w.nodes[1].stack.originate_epoch(EpochSource::Connection(CONN), Some(at)), None, "b holds no grant");
    let e = w.nodes[GW].stack.originate_epoch(EpochSource::Connection(CONN), Some(at)).expect("a's session");
    w.run_ms(2_000);
    for i in 1..3 {
        assert_eq!(w.nodes[i].stack.time.epoch, Some(e), "node {i} follows the signed epoch");
        assert!(w.nodes[i].stack.epochs_signed >= 1);
    }
    // b forges a later epoch into its beacons (what an insider's firmware could do): ignored.
    let forged = w.nodes[1].stack.time.originate(Some(at + 9_000_000));
    assert!(forged.newer_than(&e));
    w.run_ms(4_000);
    assert_eq!(w.nodes[GW].stack.time.epoch, Some(e));
    assert_eq!(w.nodes[2].stack.time.epoch, Some(e));
    assert!(w.nodes[2].stack.time.stats.unsigned >= 1);
    let _ = ShowEpoch::LEN;

    // Revoke c: a rotation to b only, c's key on the revocation list.
    let kh2 = w.nodes[2].stack.key_hash();
    let (mk, ss) = ([0x3cu8; 16], [0xc3u8; 32]);
    let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[kh2]);
    let t = w.local(GW);
    w.nodes[GW].stack.rotate(t, CONN, order, &mk, &ss, &[id(2)], &mut |_| {}).expect("rotate");
    w.run_until(30_000, |w| w.nodes[1].stack.node.guard.epoch() == Some(2) && w.nodes[GW].stack.node.guard.epoch() == Some(2)).expect("a and b on epoch 2");
    assert_eq!(w.nodes[2].stack.node.guard.epoch(), Some(1), "c keeps the old key");
    w.run_ms(61_000);
    let sent = control(&mut w, 3, Targets::All);
    w.run_ms(1_500);
    assert_eq!(receivers(&w, 3, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [1], "c gets nothing");
    // c holds no site secret and has a key: it doesn't ask.
    let refused = |w: &World| -> u32 { (0..2).map(|i| w.nodes[i].stack.membership.stats.revoked).sum() };
    assert_eq!(refused(&w), 0, "c stays on its old key");
    // Set up again by hand it does ask, and is refused.
    w.power_on(2, Some((&bare, ProvisionSource::App)));
    w.run_ms(61_000);
    let refused_before = refused(&w);
    assert!(refused_before > 0, "c's rejoin is refused");
    assert_eq!((is_member(&w, 2), w.nodes[2].stack.node.guard.epoch()), (false, None));

    // Both members reboot: the revocation (and the new epoch) come back from the stored bytes.
    w.reboot(GW);
    w.reboot(1);
    w.run_until(15_000, |w| is_member(w, 0) && is_member(w, 1)).expect("back in the mesh");
    for i in 0..2 {
        let s = w.nodes[i].stack.membership.state.unwrap();
        assert_eq!((s.epoch, s.revoked.contains(&kh2)), (2, true), "node {i}");
    }
    w.run_ms(10_000);
    let refused_after: u32 = (0..2).map(|i| w.nodes[i].stack.membership.stats.revoked).sum();
    assert!(refused_after > 0, "still refused after the reboot");
    assert!(!is_member(&w, 2));
    // The admin unlocks again (RAM sessions are gone) and b is commandable; c still is not.
    w.unlock_and_sync(GW, SESSION + 1, &[1], 15_000).expect("b syncs again");
    let t = w.local(GW);
    w.nodes[GW].stack.send_control(t, CONN, 4, Targets::All, b"set_uniforms{speed=0.5}").expect("control");
    let sent = w.now();
    w.run_ms(1_500);
    assert_eq!(receivers(&w, 4, sent).iter().map(|g| g.0).collect::<Vec<_>>(), [1]);

    // Eject b (issue #571's seam): it leaves the mesh and forgets it.
    let kh1 = w.nodes[1].stack.key_hash();
    let t = w.local(GW);
    w.nodes[GW].stack.eject(t, CONN, id(1), kh1).expect("eject");
    w.run_until(3_000, |w| w.nodes[1].stack.membership.state.is_none()).expect("ejected");
    assert!(w.nodes[1].events.iter().any(|(_, e)| *e == Ev::Ejected));
    // The gateway stops listing it at once (not after MEMBER_STALE_US).
    let t = w.local(GW);
    assert!(w.nodes[GW].stack.fanout.live(t).all(|m| m.node != id(1)), "the ejected member is still listed");
    eprintln!(
        "join_admin: closed mesh formed in {formed_ms} ms; b synced {sync_ms} ms after unlock; c admitted {admit_ms} ms after the tap; \
         insider control refused ({} untrusted), forged epoch ignored ({} unsigned); revocation refused {refused_before} rejoins, {refused_after} after a reboot",
        w.nodes[GW].stack.router.stats.untrusted,
        w.nodes[2].stack.time.stats.unsigned
    );
}

/// "mesh_cue": an effect cued on two members (fetched, nothing applied), then switched at a
/// time the caller picked (as the agent does for several meshes and standalone lamps at one
/// instant). The cued members and the gateway apply it on that instant; a member that was
/// not in the cue fetches it after the switch and applies it late, and says so.
#[test]
fn cue_then_switch_at_a_given_time() {
    let mut w = room(4, 23);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2, 3], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 10_000).expect("members sync");
    w.run_until(10_000, |w| (0..4).all(|i| w.nodes[i].stack.time.synced())).expect("mesh time");
    let effect = effect_bytes(3_000, 0x2c);
    let h = sha256(&effect);
    let cued = Targets::nodes(&[id(1), id(2)]).unwrap();
    let e = w.cue_effect(GW, 300, &effect, cued).expect("cue");
    let fetch_ms = w.run_until(10_000, |w| (1..3).all(|i| w.nodes[i].blobs.get(&h).is_some())).expect("cued members hold it");
    w.run_ms(200);
    for i in 1..4 {
        assert!(w.nodes[i].applied.iter().all(|a| a.op_id != 300), "node {i}: a cue applies nothing");
    }
    assert!(w.nodes[3].blobs.get(&h).is_none(), "node 3 was not in the cue");
    // The switch: 150 ms ahead (they hold it: no fetch first), to everyone.
    let now_ms = w.nodes[GW].stack.time.mesh_us(w.local(GW)) / 1_000;
    let at = (now_ms + 150) as u32;
    w.switch_effect(GW, 301, e, Targets::All, at).expect("switch");
    let ms = w.run_until(15_000, |w| (1..4).all(|i| w.nodes[i].applied.iter().any(|a| a.op_id == 301))).expect("everyone applied it");
    for i in 0..3 {
        let a = w.nodes[i].applied.iter().find(|a| a.op_id == 301).unwrap();
        assert_eq!(a.mesh_ms, i64::from(at), "node {i}: on the caller's instant");
        assert!(!a.late, "node {i}: held it in time");
    }
    let late = w.nodes[3].applied.iter().find(|a| a.op_id == 301).unwrap().clone();
    assert!(late.late && late.mesh_ms > i64::from(at), "the member that missed the cue applies it late");
    assert_eq!(w.nodes[3].blobs.get(&h), Some(effect.as_slice()));
    // The gateway's result says who was late (code LATE, status OK).
    w.run_ms(3_100);
    let r = w.nodes[GW].stack.fanout.take_done_op(301).expect("the switch's result");
    for k in 0..r.n {
        assert_eq!(r.status[k], splanc_mesh::gateway::Status::Ok, "{:04x}", r.nodes[k]);
        assert_eq!(r.code[k] == 0xb011, r.nodes[k] == id(3), "{:04x}: late iff it missed the cue", r.nodes[k]);
    }
    eprintln!("cue: held on 2 members {fetch_ms} ms after the cue; switch at +150 ms on the cued ones and the gateway; the uncued member {} ms late ({ms} ms after the switch)", late.mesh_ms - i64::from(at));
}

/// Bytes that look like an effect program (deterministic per seed).
fn effect_bytes(n: usize, seed: u8) -> Vec<u8> {
    (0..n).map(|i| ((i * 31 + i / 97) as u8) ^ seed).collect()
}

/// Mesh M6: a 3.5 KB effect (with a state blob for catch-ups) shared through the gateway
/// reaches every member, which all apply it on one show-clock instant; with 10 % loss too; a
/// fixture that joins later and one that reboots catch up with the current scene (the reboot
/// does not reload what it already shows).
#[test]
fn effect_share_and_late_joiner() {
    let mut w = room(4, 21);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("b, c sync");
    w.run_until(10_000, |w| (0..3).all(|i| w.nodes[i].stack.time.synced())).expect("mesh time");

    let mut summary = Vec::new();
    for (round, (op, size, loss)) in [(100u32, 3_500usize, 0.0), (101, 4_400, 0.1)].into_iter().enumerate() {
        w.air.set_loss(loss);
        let effect = effect_bytes(size, round as u8);
        let state = effect_bytes(180, 0x55 ^ round as u8);
        let t0 = w.now();
        w.share_effect(GW, op, &effect, Some(&state)).expect("share");
        let ms = w.run_until(15_000, |w| (0..3).all(|i| w.nodes[i].applied.iter().any(|a| a.op_id == op))).unwrap_or_else(|| {
            let st: Vec<_> = (0..3).map(|i| (w.nodes[i].stack.blobs.fetching(), w.nodes[i].stack.blobs.stats)).collect();
            panic!("round {round}: not applied everywhere: {st:?}")
        });
        let apps: Vec<&Applied> = (0..3).map(|i| w.nodes[i].applied.iter().rev().find(|a| a.op_id == op).unwrap()).collect();
        let at = apps[0].mesh_ms;
        for (i, a) in apps.iter().enumerate() {
            assert_eq!(a.mesh_ms, at, "round {round} node {i}: the same show-clock instant");
            assert!(!a.late, "round {round} node {i}: had it in time");
        }
        let h = sha256(&effect);
        for i in 0..3 {
            assert_eq!(w.nodes[i].blobs.get(&h), Some(effect.as_slice()), "round {round} node {i}: the bytes");
            assert!(w.nodes[i].blobs.peak <= 2 * 4_608 + 400, "round {round} node {i}: blob RAM {}", w.nodes[i].blobs.peak);
        }
        let chunks: u32 = (0..3).map(|i| w.nodes[i].stack.blobs.stats.chunks_out).sum();
        summary.push(format!("round {round} ({size} B, loss {loss}): applied on all 3 at one instant {ms} ms after the share, {chunks} chunks sent"));
        let _ = t0;
    }
    w.air.set_loss(0.0);

    // A fixture powered on after the show started: it joins, syncs, and gets the scene.
    form(&mut w, &[3], &c, 0, 15_000);
    let ms = w.run_until(20_000, |w| w.nodes[3].applied.iter().any(|a| a.blobs.len() == 2)).expect("late joiner caught up");
    let a = w.nodes[3].applied.last().unwrap().clone();
    let scene = w.nodes[GW].scene.clone();
    assert_eq!(a.blobs, scene.iter().map(|b| b.0).collect::<Vec<_>>(), "effect and state");
    assert_eq!(a.skipped, 0);
    assert_eq!(w.nodes[3].blobs.get(&scene[0].0).map(|b| b.len()), Some(scene[0].1 as usize));

    // A member reboots: it rejoins and is caught up, without reloading the effect it shows.
    w.reboot(1);
    let before = w.nodes[1].applied.len();
    let rb = w.run_until(25_000, |w| w.nodes[1].applied.len() > before).expect("rebooted member caught up");
    let a = w.nodes[1].applied.last().unwrap();
    assert_eq!(a.skipped, 1, "the effect it already shows is not reloaded");
    // One catch-up for the one reboot, and the gateway's control queue is free right after it
    // (a repeated catch-up of the same op waits out its 20 s unanswered, holding the queue and
    // every device-log read behind it: #1424 M4).
    let idle = w.run_until(3_000, |w| w.nodes[GW].stack.control_queue_idle());
    assert!(idle.is_some(), "the gateway's control queue frees after the catch-up");
    assert_eq!(w.nodes[GW].stack.scenes_failed + w.nodes[1].stack.scenes_failed + w.nodes[3].stack.scenes_failed, 0);
    eprintln!("effect_share: {}; late joiner caught up {ms} ms after joining; rebooted member {rb} ms after its reboot (effect kept)", summary.join("; "));
}

/// A group module as the sim models it (docs/design/led-groups.md §3.4): the FXM1 header's
/// import hash (8..12) and groups hash (12..16), then `body` bytes standing in for the code.
fn module_bytes(import_hash: u32, groups_hash: u32, body: usize, seed: u8) -> Vec<u8> {
    let mut m = b"FXM1\x01\x00\x01\x00".to_vec();
    m.extend_from_slice(&import_hash.to_le_bytes());
    m.extend_from_slice(&groups_hash.to_le_bytes());
    m.extend_from_slice(&[0; 8]);
    m.extend(effect_bytes(body, seed));
    m
}

fn chunks(n: usize) -> u32 {
    n.div_ceil(splanc_mesh::blob::CHUNK) as u32
}

/// LED groups over the mesh (docs/design/led-groups.md §5.2, §10.7): the core goes once to
/// everyone, each fixture's group module by unicast. A gateway and 4 members: b and c have
/// identical groups (one module, one batched send), d and e their own. The host sends the
/// modules first, one result at a time; e's groups changed since the host last saw them, so
/// e answers 0xb020 (stale_module) and keeps its groups empty. Then the core is shared once;
/// every member fetches it once and links: OK where it holds the module, NO_MODULE on e. The
/// relayed blob bytes are exactly the core plus each distinct module once.
#[test]
fn core_once_modules_unicast() {
    use splanc_mesh::gateway::Status;
    let mut w = room(5, 33);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2, 3, 4], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3, 4], 10_000).expect("members sync");
    w.run_until(10_000, |w| (0..5).all(|i| w.nodes[i].stack.time.synced())).expect("mesh time");

    const IMPORT: u32 = 0x1a2b_3c4d;
    let (g_bc, g_d, g_e_host, g_e_now) = (0x1111_1111u32, 0x2222_2222u32, 0x3333_3333u32, 0x4444_4444u32);
    w.nodes[1].groups_hash = g_bc;
    w.nodes[2].groups_hash = g_bc;
    w.nodes[3].groups_hash = g_d;
    w.nodes[4].groups_hash = g_e_now; // changed since the host cached g_e_host
    let m_bc = module_bytes(IMPORT, g_bc, 700, 1);
    let m_d = module_bytes(IMPORT, g_d, 1_300, 2);
    let m_e = module_bytes(IMPORT, g_e_host, 250, 3);
    let chunks_before: u32 = (0..5).map(|i| w.nodes[i].stack.blobs.stats.chunks_out).sum();

    // Modules first: one send per distinct module (b+c batched), each waited for.
    let sends = [(500u32, &m_bc, vec![id(1), id(2)]), (501, &m_d, vec![id(3)]), (502, &m_e, vec![id(4)])];
    let mut results = Vec::new();
    for (op, m, to) in &sends {
        w.send_module(GW, *op, m, Targets::nodes(to).unwrap()).expect("module send");
        let mut got = None;
        w.run_until(12_000, |w| {
            got = w.nodes[GW].stack.fanout.last.filter(|r| r.op_id == *op);
            got.is_some()
        });
        let r = got.unwrap_or_else(|| panic!("module op {op}: no result"));
        assert!(r.complete, "module op {op}: every target answered");
        assert_eq!(r.arm, 144, "module op {op}: reported as submit_module");
        results.push(r);
    }
    assert_eq!(results.len(), 3, "3 module sends: 1 batched + 2 single");
    let (bc, d, e) = (&results[0], &results[1], &results[2]);
    assert_eq!(bc.n, 2);
    assert!(bc.status[..2].iter().all(|s| *s == Status::Ok) && d.status[0] == Status::Ok, "b, c, d took theirs");
    assert_eq!((e.status[0], e.code[0]), (Status::Failed, 0xb020), "e's groups changed: stale_module");

    // The core, once, to everyone.
    let core = effect_bytes(3_000, 9);
    w.share_effect(GW, 510, &core, None).expect("share");
    w.run_until(15_000, |w| (1..5).all(|i| w.nodes[i].applied.iter().any(|a| a.op_id == 510))).expect("core applied everywhere");
    let h = sha256(&core);
    for i in 1..5 {
        assert_eq!(w.nodes[i].blobs.get(&h), Some(core.as_slice()), "node {i}: the core");
        // One fetch per blob it lacked: its module (e too: it fetched, then refused) + the core.
        assert_eq!(w.nodes[i].stack.blobs.stats.fetches, 2, "node {i}: the core fetched once");
    }
    let links: Vec<u8> = (1..5).map(|i| w.nodes[i].link_state(IMPORT)).collect();
    assert_eq!(links, vec![1, 1, 1, 2], "b, c, d link OK; stale e runs with empty groups");

    let chunks_out: u32 = (0..5).map(|i| w.nodes[i].stack.blobs.stats.chunks_out).sum::<u32>() - chunks_before;
    let want = chunks(core.len()) + chunks(m_bc.len()) + chunks(m_d.len()) + chunks(m_e.len());
    // Every chunk on the air is a first send of the core or of a distinct module, or a
    // retransmission some fetching member counted as a duplicate (a re-request that crossed
    // the data): never a second copy of the batched module, never the core per member.
    let dup: u32 = (1..5).map(|i| w.nodes[i].stack.blobs.stats.chunks_dup).sum();
    let st: Vec<_> = (0..5).map(|i| w.nodes[i].stack.blobs.stats).collect();
    // A re-request that crossed the data can be served again after its requester finished
    // (the server rotates through missing chunks): such a resend is not counted as a
    // duplicate by anyone. Never more than a couple, never a second copy.
    let extra = chunks_out - dup - want;
    assert!(chunks_out - dup >= want && extra <= 2, "relayed: the core + each distinct module, once (+{extra} crossings): {st:?}");
    assert!(dup < chunks(m_bc.len()), "retransmissions only, not a second copy: {dup}");
    eprintln!("core_once_modules_unicast: 3 module sends, {chunks_out} blob chunks (core {} + modules {}, {dup} retransmitted)", chunks(core.len()), want - chunks(core.len()));
}

/// Node `i`'s local instant `local_us` in global time (inverts `local = g + off + g·ppm`).
fn to_global(w: &World, i: usize, local_us: i64) -> i64 {
    let p = w.air.0.borrow().st[w.nodes[i].index].place;
    ((local_us - p.clock_offset_us) as f64 / (1.0 + p.clock_ppm / 1e6)) as i64
}

/// The gateway's wall clock (from the app: true UTC + 3 ms, ±5 ms) to the stack, as the
/// firmware does every 50 ms; members report the clock they took from the mesh.
fn feed_wall(w: &mut World, gw: usize, members: &[usize], utc0_us: i64) {
    use splanc_mesh::wallclock::{LocalWall, Zone, SOURCE_MESH};
    let zone = Zone::new(b"CET-1CEST,M3.5.0,M10.5.0/3", b"Europe/Berlin").unwrap();
    let t = w.local(gw);
    let unix = utc0_us + w.now() + 3_000;
    w.nodes[gw].stack.set_local_wall(Some(LocalWall { unix_us: unix, at_us: t, err_us: 5_000, source: 3 }), zone);
    for &i in members {
        let t = w.local(i);
        let l = w.nodes[i].stack.wall_map(t).map(|(wml, _, err)| LocalWall { unix_us: t + wml, at_us: t, err_us: err, source: SOURCE_MESH });
        w.nodes[i].stack.set_local_wall(l, Zone::UTC);
    }
}

/// RTC PR-8 (plan §3, D-564): the gateway's admin session sends its wall clock on mesh time
/// (`CLOCK`, signed per receiver); members with no clock of their own map it through their
/// mesh-time fits and agree on wall time to mesh-time accuracy; a rule's instant lands on
/// the same show-epoch grid frame on every member; a late joiner gets it at the next
/// refresh; a member never re-originates the mesh's time; members' clock status reaches the
/// gateway. Then the same on a dev mesh (envelope trust), with a group's schedule fanned out
/// through the relay allow-list.
#[test]
fn wall_clock_on_mesh_time() {
    use splanc_mesh::gateway::{self, ReplyMsg, Status};
    use splanc_mesh::stack::EpochSource;
    use splanc_mesh::wallclock::{REFRESH_US, SOURCE_MESH};
    const UTC0: i64 = 1_795_600_000_000_000;
    let mut w = room(6, 47);
    let first: Vec<usize> = (0..5).collect();
    let members: Vec<usize> = (1..6).collect();
    let c = creds(&w);
    form(&mut w, &first, &c, 150, 20_000);
    w.run_ms(15_000);
    w.unlock_and_sync(GW, SESSION, &first, 15_000).expect("session");
    // The show epoch, so frames run on its grid (the members' time base).
    let epoch_mesh = w.nodes[GW].stack.time.mesh_us(w.local(GW)) + 1_000_000;
    w.nodes[GW].stack.originate_epoch(EpochSource::Console, Some(epoch_mesh)).expect("epoch");
    for _ in 0..50 {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(200);
    }
    let gw_rec = w.nodes[GW].stack.wall.rec.expect("the gateway's own record");
    assert!(w.nodes[GW].stack.wall.own && gw_rec.origin == id(GW));
    for &i in &first[1..] {
        let s = &w.nodes[i].stack.wall;
        let r = s.rec.unwrap_or_else(|| panic!("node {i} has no record: {:?}", s.stats));
        assert_eq!(r.origin, id(GW));
        assert_eq!(r.zone.rule(), b"CET-1CEST,M3.5.0,M10.5.0/3");
        assert_eq!(s.stats.sent, 0, "a member never re-originates the mesh's time");
    }
    // Agreement: every node's wall clock at one global instant (sampled for 20 s).
    let mut worst = 0;
    let mut abs_worst = 0;
    for _ in 0..40 {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(500);
        let walls: Vec<i64> = first.iter().map(|&i| w.local(i) + w.nodes[i].stack.wall_map(w.local(i)).expect("mapped").0).collect();
        worst = worst.max(walls.iter().max().unwrap() - walls.iter().min().unwrap());
        abs_worst = abs_worst.max(walls.iter().map(|x| (x - (UTC0 + w.now() + 3_000)).abs()).max().unwrap());
    }
    // A rule's instant, mapped as the firmware does when it hands the rule out (2 s ahead):
    // through each node's record onto the epoch's grid.
    let period = 16_667;
    let fire_unix = UTC0 + w.now() + 2_000_000;
    let mut ks = Vec::new();
    let mut global = Vec::new();
    for &i in &first {
        let n = &w.nodes[i].stack;
        let r = n.wall.rec.unwrap();
        let e = n.time.epoch.and_then(|e| e.epoch_mesh_us).expect("epoch");
        let m = r.mesh_at(fire_unix);
        let rel = m - e;
        let k = rel.div_euclid(period) + i64::from(rel.rem_euclid(period) != 0);
        ks.push(k);
        global.push(to_global(&w, i, n.time.local_us(m)));
    }
    let skew = global.iter().max().unwrap() - global.iter().min().unwrap();
    // A late joiner (no clock of its own) gets the record within a refresh.
    w.power_on(5, Some((&c, ProvisionSource::Factory)));
    let t0 = w.now();
    let mut joined_after = None;
    for _ in 0..(2 * REFRESH_US / 200_000) {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(200);
        if w.nodes[5].stack.wall.rec.is_some() && w.nodes[5].stack.time.synced() {
            joined_after = Some((w.now() - t0) / 1000);
            break;
        }
    }
    // Members' clock status (source Mesh) reaches the gateway.
    for _ in 0..20 {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(500);
    }
    let listed: Vec<(NodeId, u8)> = w.nodes[GW].stack.fanout.members.iter().flatten().filter_map(|m| m.clock.map(|(c, _)| (m.node, c.source))).collect();
    let sent = w.nodes[GW].stack.wall.stats.sent;
    println!(
        "wall clock on mesh time (6 nodes): agreement worst {worst} µs, vs the gateway's clock worst {abs_worst} µs; rule instant skew {skew} µs, grid frames {ks:?}; late joiner had it after {joined_after:?} ms; {sent} records sent in {} s",
        w.now() / 1_000_000
    );
    assert!(worst < 200, "wall-clock agreement {worst} µs");
    assert!(abs_worst < 1_000, "vs the gateway's clock {abs_worst} µs");
    assert!(skew < 200, "rule skew {skew} µs");
    assert!(ks.windows(2).all(|p| p[0] == p[1]), "one grid frame: {ks:?}");
    assert!(joined_after.is_some_and(|ms| ms <= REFRESH_US / 1000 + 5_000), "late joiner {joined_after:?}");
    assert!(members[..4].iter().all(|&i| listed.contains(&(id(i), SOURCE_MESH))), "{listed:?}");

    // -- a dev mesh (no admin key): the gateway's envelope session sends it; a group's
    // schedule is fanned out through the allow-list.
    let mut w = room(3, 48);
    let all: Vec<usize> = (0..3).collect();
    let c = Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), ..Credentials::default() };
    form(&mut w, &all, &c, 300, 15_000);
    w.run_ms(15_000);
    for _ in 0..20 {
        feed_wall(&mut w, GW, &all[1..], UTC0);
        w.run_ms(200);
    }
    assert!(w.nodes[1].stack.wall.rec.is_none(), "no session: nothing sent");
    w.nodes[GW].stack.open_gateway(CONN).expect("envelope trust");
    for _ in 0..20 {
        feed_wall(&mut w, GW, &all[1..], UTC0);
        w.run_ms(200);
    }
    assert!(all[1..].iter().all(|&i| w.nodes[i].stack.wall.rec.is_some_and(|r| r.origin == id(GW))));
    let set_schedule: &[u8] = &[0x92, 0x07, 0];
    let t = w.local(GW);
    w.nodes[GW].stack.send_control_collect(t, CONN, 90, Targets::All, set_schedule, 114, 2_000_000).expect("send");
    let mut done = None;
    let mut answered = [false; 3];
    for _ in 0..300 {
        w.run_ms(10);
        for i in 1..3 {
            for (_, origin, op, inner) in w.nodes[i].controls() {
                if op == 90 && !answered[i] {
                    answered[i] = true;
                    let status = if gateway::relay_arm(&inner).is_ok() { Status::Ok } else { Status::Refused };
                    w.nodes[i].stack.reply(origin, &ReplyMsg { op_id: op, status, arm: 114, code: 0 }).expect("reply");
                }
            }
        }
        if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
            done = Some(r);
            break;
        }
    }
    let r = done.expect("a result");
    assert!(r.status[..r.n].iter().all(|s| *s == Status::Ok), "{r:?}");
}

/// Loop mode on a mesh (docs/design/loop-mode.md): every member plans the group's loop from
/// one anchor on its own wall clock (the mesh's `CLOCK` record), as loop_ffi does, and maps
/// each boundary onto the show epoch's grid, as the boundary's internal frame does through
/// `mesh_due_ms`. Every boundary lands on the same grid frame on every member; a member
/// rebooted mid-run rejoins on the entry in force and the next boundary is on the shared
/// frame again; a member missing one entry's effect (it keeps the previous one) is on the
/// shared frame for the next. Then the loop arms over the relay allow-list (a dev mesh).
#[test]
fn loop_on_mesh_time() {
    use ledmapper_schedule::loops::{position, LoopInfo, Run, Timing};
    use splanc_mesh::gateway::{self, ReplyMsg, Status};
    use splanc_mesh::stack::EpochSource;
    use std::collections::BTreeMap;
    const UTC0: i64 = 1_795_600_000_000_000;
    const PERIOD: i64 = 16_667;
    const HORIZON: i64 = 2_000_000;
    const MISSING: (usize, u8) = (3, 1);
    const REBOOTED: usize = 2;
    let mut w = room(6, 51);
    let all: Vec<usize> = (0..6).collect();
    let members: Vec<usize> = (1..6).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 150, 20_000);
    w.run_ms(15_000);
    w.unlock_and_sync(GW, SESSION, &all, 15_000).expect("session");
    let epoch_mesh = w.nodes[GW].stack.time.mesh_us(w.local(GW)) + 1_000_000;
    w.nodes[GW].stack.originate_epoch(EpochSource::Console, Some(epoch_mesh)).expect("epoch");
    for _ in 0..50 {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(200);
    }
    // The group's loop: three 20 s entries, a 3 s fade each; one anchor for every member
    // (loop_control{play, anchor_unix_ms}: the app's now + 1 s).
    let mut info = LoopInfo { id: 1, n: 3, ..LoopInfo::EMPTY };
    for t in &mut info.timings[..3] {
        *t = Timing { duration_s: 20, fade_ms: 3_000 };
    }
    let anchor = UTC0 + w.now() + 1_000_000;
    let mut runs: Vec<Run> = all.iter().map(|_| Run::new(info, anchor)).collect();
    // (cycle, slot) -> each member's grid frame for that boundary.
    let mut frames: BTreeMap<(u64, u8), BTreeMap<usize, i64>> = BTreeMap::new();
    let mut rejoined = None;
    let mut rebooted_at = 0;
    let mut skipped = 0;
    let wall = |w: &World, i: usize| w.nodes[i].stack.wall_map(w.local(i)).map(|m| w.local(i) + m.0);
    // Four cycles at the firmware's 4 Hz poll; member 2 reboots 70 s in.
    let polls = 4 * 60 * 4;
    for p in 0..polls {
        feed_wall(&mut w, GW, &members, UTC0);
        w.run_ms(250);
        if p == 70 * 4 {
            w.reboot(REBOOTED);
            rebooted_at = w.now();
            // The run record survives the reboot: the same anchor, nothing handed out.
            runs[REBOOTED] = Run::new(info, anchor);
        }
        for &i in &all {
            let Some(now) = wall(&w, i) else { continue };
            let n = &w.nodes[i].stack;
            let (Some(rec), Some(e)) = (n.wall.rec, n.time.epoch.and_then(|e| e.epoch_mesh_us)) else { continue };
            let Some(step) = runs[i].plan(now, HORIZON) else { continue };
            if step.catch_up {
                if i == REBOOTED && p > 70 * 4 {
                    // Back in step: the entry the gateway's time says.
                    let g = position(&info, anchor, wall(&w, GW).unwrap()).unwrap();
                    rejoined = Some(((w.now() - rebooted_at) / 1000, step.pos.entry, g.entry));
                }
                continue;
            }
            if (i, step.pos.entry) == MISSING {
                // The effect is not in this member's store: the entry is skipped (the
                // previous one keeps showing) and nothing is queued.
                skipped += 1;
                continue;
            }
            let rel = rec.mesh_at(step.at_us) - e;
            let k = rel.div_euclid(PERIOD) + i64::from(rel.rem_euclid(PERIOD) != 0);
            frames.entry((step.pos.cycle, step.pos.slot)).or_default().insert(i, k);
        }
    }
    let mut worst = 0usize;
    for ((cy, sl), ks) in &frames {
        let v: Vec<i64> = ks.values().copied().collect();
        assert!(v.windows(2).all(|p| p[0] == p[1]), "boundary cycle {cy} slot {sl}: {ks:?}");
        worst = worst.max(ks.len());
    }
    let after_reboot = frames.iter().filter(|(k, ks)| k.0 >= 1 && ks.contains_key(&REBOOTED)).count();
    let missing_next = frames.get(&(1, 2)).map_or(0, |ks| ks.len());
    let (rej_ms, rej_entry, gw_entry) = rejoined.expect("the rebooted member rejoined");
    println!(
        "loop on mesh time (6 nodes, ±20 ppm): {} boundaries, each on one grid frame on up to {worst} members; rebooted member back on entry {rej_entry} (gateway {gw_entry}) {rej_ms} ms after its reboot (its wall clock back over the mesh), then {after_reboot} boundaries on the shared frame; {skipped} skips of the missing effect, next boundary on {missing_next} members",
        frames.len()
    );
    assert!(frames.len() >= 11, "boundaries {}", frames.len());
    assert_eq!(rej_entry, gw_entry, "rejoined on the entry in force");
    assert!(after_reboot >= 4, "the rebooted member's boundaries after it rejoined: {after_reboot}");
    assert!(skipped >= 3, "one skip per cycle on the member missing an effect: {skipped}");
    assert_eq!(missing_next, all.len(), "the member missing an effect is on the next boundary's frame");

    // -- the loop arms over the relay allow-list (a dev mesh): set_loop and loop_control
    // reach every member; get_loops (bulk state) is refused at the gateway.
    let mut w = room(3, 52);
    let all: Vec<usize> = (0..3).collect();
    let c = Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), ..Credentials::default() };
    form(&mut w, &all, &c, 300, 15_000);
    w.run_ms(15_000);
    w.nodes[GW].stack.open_gateway(CONN).expect("envelope trust");
    w.run_ms(2_000);
    assert_eq!(gateway::relay_arm(&[0xc2, 0x09, 0]), Err(gateway::Refuse::NotAllowed(152)));
    for (op, inner, arm) in [(91u32, &[0xb2u8, 0x09, 0][..], 150u8), (92, &[0xca, 0x09, 0][..], 153)] {
        let t = w.local(GW);
        w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, inner, arm, 2_000_000).expect("send");
        let mut done = None;
        let mut answered = [false; 3];
        for _ in 0..300 {
            w.run_ms(10);
            for i in 1..3 {
                for (_, origin, o, inner) in w.nodes[i].controls() {
                    if o == op && !answered[i] {
                        answered[i] = true;
                        let status = if gateway::relay_arm(&inner).is_ok() { Status::Ok } else { Status::Refused };
                        w.nodes[i].stack.reply(origin, &ReplyMsg { op_id: o, status, arm, code: 0 }).expect("reply");
                    }
                }
            }
            if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
                done = Some(r);
                break;
            }
        }
        let r = done.expect("a result");
        assert!(r.n == 2 && r.status[..r.n].iter().all(|s| *s == Status::Ok), "arm {arm}: {r:?}");
    }
}

// ---- Open mode: "open = full member" and discovery (design §7.3a) ----

/// The mesh's mode on fixture `i`.
fn mode_of(w: &World, i: usize) -> Option<Mode> {
    w.nodes[i].stack.membership.mode()
}

/// Form a closed mesh on `idx`, unlock the gateway with the admin's own grant, and switch
/// the mesh open; returns when every one of them is open.
fn open_mesh(w: &mut World, idx: &[usize]) {
    let c = creds(w);
    form(w, idx, &c, 0, 30_000);
    w.unlock_and_sync(GW, SESSION, idx, 30_000).expect("session");
    let t = w.local(GW);
    w.nodes[GW].stack.set_mode(t, CONN, Mode::Open).expect("the admin opens the mesh");
    let idx = idx.to_vec();
    w.run_until(5_000, |w| idx.iter().all(|&i| mode_of(w, i) == Some(Mode::Open))).expect("every member open");
}

/// A device in no mesh, its discovery on (what the firmware does for an unprovisioned one).
fn power_on_discovering(w: &mut World, i: usize) {
    w.power_on(i, None);
    w.nodes[i].stack.set_discover(true);
}

#[test]
fn an_open_mesh_admits_a_discovering_device() {
    let mut w = room(5, 31);
    open_mesh(&mut w, &[0, 1, 2]);
    power_on_discovering(&mut w, 3);
    let ms = w.run_until(15_000, |w| is_member(w, 3)).expect("the discovering device joins");
    let s = w.nodes[3].stack.membership.state.unwrap();
    let g = w.nodes[GW].stack.membership.state.unwrap();
    assert_eq!((s.mesh_id, s.epoch, s.mesh_key, s.mode, s.channel), (g.mesh_id, g.epoch, g.mesh_key, Mode::Open, g.channel));
    assert_eq!(s.admin_key, Some(w.admin.public()), "it learned the admin public key");
    assert_eq!((s.site_secret, s.source), (None, ProvisionSource::Discovered), "never the site secret");
    assert!(w.nodes[3].events.iter().any(|(_, e)| matches!(e, Ev::Joined { .. })), "Joined: the firmware persists it");
    assert!(w.nodes[GW].pending().iter().all(|p| p.node != id(3)), "no approval asked");
    // A full member: it verifies the admin's grant with the key it learned, and is commanded.
    let sync = w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("joins the admin session");
    let sent = control(&mut w, 51, Targets::All);
    w.run_ms(1_500);
    assert!(receivers(&w, 51, sent).iter().any(|g| g.0 == 3), "commanded like any member");
    // ... and it stays one across a reboot (its state persisted like a provisioned member's).
    w.reboot(3);
    w.run_until(15_000, |w| is_member(w, 3)).expect("a member again after a reboot");
    assert_eq!(w.nodes[3].saved.map(|s| s.source), Some(ProvisionSource::Discovered));
    // A second device joins too (one admission per OPEN_ADMIT_GAP_US per member).
    power_on_discovering(&mut w, 4);
    w.run_until(15_000, |w| is_member(w, 4)).expect("a second device joins");
    let admits: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.open_admits).sum();
    eprintln!("open mesh: a discovering device joined in {ms} ms, synced to the admin session {sync} ms later; {admits} open admissions");
}

#[test]
fn a_closed_mesh_ignores_a_discovering_device() {
    let mut w = room(4, 32);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 0, 30_000);
    power_on_discovering(&mut w, 3);
    w.run_ms(20_000);
    assert!(w.nodes[3].stack.membership.state.is_none(), "it latched onto nothing");
    assert!(w.nodes[3].stack.membership.discovering());
    let requests: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.join_requests_heard).sum();
    assert_eq!(requests, 0, "it never asked");
    assert!(w.nodes[GW].pending().is_empty());
    // The admin opens the mesh: now it joins.
    w.unlock_and_sync(GW, SESSION, &[0, 1, 2], 30_000).expect("session");
    let t = w.local(GW);
    w.nodes[GW].stack.set_mode(t, CONN, Mode::Open).unwrap();
    w.run_until(15_000, |w| is_member(w, 3)).expect("joins once open");
    // And closed again: the member stays one.
    let t = w.local(GW);
    w.nodes[GW].stack.set_mode(t, CONN, Mode::Closed).unwrap();
    w.run_until(5_000, |w| (0..3).all(|i| mode_of(w, i) == Some(Mode::Closed))).expect("closed everywhere it reached");
    assert!(is_member(&w, 3));
}

#[test]
fn a_revoked_device_is_not_admitted_to_an_open_mesh() {
    let mut w = room(4, 33);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 0, 30_000);
    w.unlock_and_sync(GW, SESSION, &[0, 1, 2], 30_000).expect("session");
    // The admin blocked fixture 3 for good earlier (a rotation with its key revoked).
    let kh = w.nodes[3].stack.key_hash();
    let (mk, ss) = ([0xB1u8; 16], [0x1Bu8; 32]);
    let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[kh]);
    let t = w.local(GW);
    w.nodes[GW].stack.rotate(t, CONN, order, &mk, &ss, &[], &mut |_| {}).unwrap();
    w.run_until(30_000, |w| (0..3).all(|i| w.nodes[i].stack.membership.revoked().contains(&kh))).expect("every member holds the revocation");
    let t = w.local(GW);
    w.nodes[GW].stack.set_mode(t, CONN, Mode::Open).unwrap();
    w.run_until(5_000, |w| (0..3).all(|i| mode_of(w, i) == Some(Mode::Open))).expect("open");
    power_on_discovering(&mut w, 3);
    w.run_ms(25_000);
    assert!(!is_member(&w, 3), "the revoked device is refused");
    let refused: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.revoked).sum();
    let admits: u32 = w.nodes.iter().map(|n| n.stack.membership.stats.open_admits).sum();
    assert!(refused > 0);
    assert_eq!(admits, 0);
    // It gives up after DISCOVER_GIVE_UP_US and listens again (skipping this mesh a while).
    w.run_ms(10_000);
    assert!(w.nodes[3].stack.membership.stats.discover_gave_up >= 1);
    assert!(!is_member(&w, 3));
    eprintln!("open mesh: revoked device's requests refused {refused} times");
}

#[test]
fn a_delegate_cannot_open_the_mesh() {
    let n = 4;
    let mut w = room(n, 34);
    let all: Vec<usize> = (0..n).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 0, 30_000);
    let delegate = AdminSigner::from_secret(b"a delegate's key", w.mesh_id);
    let cert = w.admin.delegation(w.mesh_id, delegate.public(), admin::NO_EXPIRY);
    let local_s = (w.local(GW) / 1_000_000) as u32;
    let g = delegate.delegated_grant(w.mesh_id, SESSION, w.nodes[GW].id, w.nodes[GW].stack.dev.public_key(), local_s + 3600);
    let t = w.local(GW);
    w.nodes[GW].stack.unlock(t, CONN, &g, Some(&cert)).expect("a certified delegate's grant");
    let members: Vec<usize> = (1..n).collect();
    w.run_until(60_000, |w| members.iter().all(|&m| w.nodes[m].synced(SESSION))).expect("synced to the delegate's session");
    // The gateway refuses a delegate's switch ...
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.set_mode(t, CONN, Mode::Open), Err(SendError::AdminOnly));
    let mut body = [0u8; 16];
    let len = splanc_mesh::msg::Command::SetMode { mode: Mode::Open, generation: 1 << 30 }.encode(&mut body).unwrap();
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.send_admin(t, CONN, Port::Membership, &body[..len], None), Err(SendError::AdminOnly));
    // ... and members refuse one a modified gateway seals anyway under the delegate's session.
    let gw = &mut w.nodes[GW].stack;
    let rec: Vec<(NodeId, [u8; 16])> = gw.gateway.as_ref().unwrap().roster().map(|e| (e.node, e.key)).collect();
    let seq = gw.node.guard.next_sequence().unwrap();
    let mut pkt = [0u8; 200];
    let plen = admin::seal_command(w.mesh_id, SESSION, seq, Port::Membership as u8, &body[..len], &rec, &mut pkt).unwrap();
    gw.node.net.send(BROADCAST, Port::Membership as u8, &pkt[..plen], false).expect("queued");
    w.run_ms(3_000);
    assert!(members.iter().all(|&m| mode_of(&w, m) == Some(Mode::Closed)), "members stay closed");
    let refused: u32 = members.iter().map(|&m| w.nodes[m].stack.mode_refused).sum();
    assert_eq!(refused as usize, members.len());
    // The delegate still commands the show.
    let sent = control(&mut w, 52, Targets::All);
    w.run_ms(1_500);
    assert_eq!(receivers(&w, 52, sent).len(), n - 1);
    // The owner's own session (on another gateway) opens it.
    w.unlock_and_sync(1, 2, &all, 60_000).expect("owner session");
    let t = w.local(1);
    w.nodes[1].stack.set_mode(t, CONN, Mode::Open).expect("the owner may");
    let others: Vec<usize> = (0..n).filter(|&i| i != GW).collect();
    w.run_until(5_000, |w| others.iter().all(|&i| mode_of(w, i) == Some(Mode::Open))).expect("open everywhere");
}

#[test]
fn a_device_in_a_mesh_does_not_discover() {
    let mut w = room(4, 35);
    open_mesh(&mut w, &[0, 1]);
    // Fixture 2 is in another (closed) mesh, with discovery on: it stays there.
    let other = Credentials { mesh_id: w.mesh_id ^ 0x0101, ..creds(&w) };
    w.power_on(2, Some((&other, ProvisionSource::App)));
    w.nodes[2].stack.set_discover(true);
    w.run_until(15_000, |w| is_member(w, 2)).expect("member of its own mesh");
    w.run_ms(15_000);
    assert_eq!(w.nodes[2].stack.membership.mesh_id(), Some(other.mesh_id), "stays in its mesh");
    assert_eq!(w.nodes[2].stack.membership.stats.discovered, 0);
    let asked: u32 = (0..2).map(|i| w.nodes[i].stack.membership.stats.join_requests_heard).sum();
    assert_eq!(asked, 0, "it never asked the open mesh");
}

// ---- Device log over the mesh (L3, docs/design/device-log.md) ----

/// What a drag through the gateway did (device-log scenarios).
#[derive(Debug, Default, PartialEq)]
struct LogDrag {
    /// send_control results: Ok count, and every refusal (its op and error).
    ok: usize,
    refused: Vec<(u32, SendError)>,
    /// Per (member, op): the global µs it was delivered.
    delivered: Vec<(usize, u32, i64)>,
}

/// A 3-fixture dev mesh with the gateway open and every member listed (statuses heard).
fn devlog_mesh(seed: u64) -> World {
    use splanc_mesh::gateway::StatusMsg;
    let mut w = room(3, seed);
    let all: Vec<usize> = (0..3).collect();
    let c = Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), ..Credentials::default() };
    form(&mut w, &all, &c, 300, 15_000);
    w.nodes[GW].stack.open_gateway(CONN).expect("envelope trust");
    for n in w.nodes.iter_mut() {
        n.stack.set_status(StatusMsg { firmware: 9, fps: 80, sync: 2, ..StatusMsg::default() });
    }
    w.run_ms(3_000);
    w
}

/// TEXT from member `node`, up to 1024 bytes asked (the gateway clamps to one frame).
fn text_ask(node: NodeId) -> splanc_mesh::devlog::Ask {
    splanc_mesh::devlog::Ask { part: 0, offset: 0, max_bytes: 1024, source: 0, node: u32::from(node) }
}

/// The app's whole-mesh slider drag (web/src/net/liveControl.ts through mesh_send): one
/// set_uniforms control every 1/60 s for `ms`, op ids from `op0`; and, every `log_every_ms`
/// (if any), the app asking for member 1's log. Returns the drag and the reads' outcomes.
fn log_drag(w: &mut World, op0: u32, ms: i64, log_every_ms: Option<i64>) -> (LogDrag, Vec<Result<u16, Result<splanc_mesh::devlog::Refusal, SendError>>>) {
    let mut d = LogDrag::default();
    let mut reads = Vec::new();
    let t0 = w.now();
    let mut op = op0;
    let mut next_ctl = t0;
    let mut next_log = t0 + 5_000;
    while w.now() - t0 < ms * 1_000 {
        if w.now() >= next_ctl {
            let t = w.local(GW);
            let inner = [0xba, 0x01, 4, 0x08, 0, 0x10, (op & 0x7f) as u8];
            match w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &inner) {
                Ok(_) => d.ok += 1,
                Err(e) => d.refused.push((op, e)),
            }
            op += 1;
            next_ctl += 16_667;
        }
        if let Some(every) = log_every_ms {
            if w.now() >= next_log {
                let t = w.local(GW);
                reads.push(w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(1))));
                next_log += every * 1_000;
            }
        }
        w.run_ms(1);
    }
    w.run_ms(300);
    for i in 1..3 {
        for (t, _, o, _) in w.nodes[i].controls() {
            if o >= op0 && o < op {
                d.delivered.push((i, o, t));
            }
        }
    }
    (d, reads)
}

/// The gateway's answers so far: (read, the app's reply bytes) and timeouts.
fn log_answers(w: &World) -> (Vec<(splanc_mesh::devlog::InFlight, Vec<u8>)>, usize) {
    let mut a = Vec::new();
    let mut timeouts = 0;
    for (_, e) in &w.nodes[GW].events {
        match e {
            Ev::DevLogAnswer { read, msg } => a.push((*read, msg.clone())),
            Ev::DevLogTimeout { .. } => timeouts += 1,
            _ => {}
        }
    }
    (a, timeouts)
}

/// Device log over the mesh (docs/design/device-log.md, L3), the owner rule: log traffic
/// never competes with control. While a 60 Hz drag runs, every read is refused `busy` (a
/// control went out within 500 ms), nothing of it goes on the air, and the drag is
/// bit-for-bit the drag without the reads: the same controls refused (if any), each delivered
/// to each member at the same µs. Once the drag stops for 500 ms, a read goes through and the
/// member's one-frame answer comes back with its node.
#[test]
fn device_log_reads_never_compete_with_a_drag() {
    use splanc_mesh::devlog::{self, Refusal};
    let seconds = 6;
    let mut base = devlog_mesh(41);
    let (drag_base, _) = log_drag(&mut base, 1_000, seconds * 1_000, None);
    let mut w = devlog_mesh(41);
    let air0 = w.air.stats();
    let (drag_log, reads) = log_drag(&mut w, 1_000, seconds * 1_000, Some(100));
    assert_eq!(drag_log, drag_base, "a drag with reads attempted is the drag without them");
    assert!(reads.len() >= 55);
    assert!(reads.iter().all(|r| *r == Err(Ok(Refusal::ControlActive))), "{reads:?}");
    assert_eq!(w.nodes[GW].stack.devlog.stats.sent, 0);
    assert_eq!(w.air.stats().frames - air0.frames, base.air.stats().frames - air0.frames, "no frame of a read on the air");
    let controls = drag_log.ok + drag_log.refused.len();
    let full = drag_log.delivered.len();
    println!("devlog drag: {controls} controls, {} refused (as without reads), {full} deliveries; {} reads refused busy", drag_log.refused.len(), reads.len());
    assert!(full >= 2 * controls * 95 / 100, "the drag reached the members: {full}/{}", 2 * controls);

    // 500 ms after the last control (the 300 ms drain above, then 200 more), a read goes.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(1))), Err(Ok(Refusal::ControlActive)));
    w.run_ms(201);
    let t = w.local(GW);
    let req = w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(1))).expect("a quiet mesh serves a read");
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(2))), Err(Ok(Refusal::InFlight)), "one at a time");
    let sent = w.now();
    w.run_until(1_000, |w| !log_answers(w).0.is_empty()).expect("the member's answer");
    let (answers, timeouts) = log_answers(&w);
    let (read, msg) = &answers[0];
    assert_eq!((read.node, read.req_id, read.conn, timeouts), (id(1), req, CONN as u8, 0));
    let cap = w.nodes[1].stack.log_answer_cap();
    assert!(msg.len() <= cap && msg.len() > 80, "one frame of log: {} of {cap}", msg.len());
    let mut app = [0u8; 256];
    let k = devlog::with_node(msg, id(1), &mut app).expect("device_log");
    assert_eq!(&app[k - 3..k], &[0x18, 0x82, 0x20], "node = 0x1002 for the app");
    println!("devlog read: {} B answer (frame cap {cap}) in {:.1} ms", msg.len(), (w.now() - sent) as f64 / 1e3);
    // The rate cap, then a read of a member that is not listed.
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(2))), Err(Ok(Refusal::RateLimited)));
    w.run_ms(260);
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(0x7777)), Err(Err(SendError::NoRecipients)));
}

/// A read already on its way when a drag starts: no control is refused or lost for it (the
/// read and its answer are the lowest outbox and relay class, unACKed), and the next read is
/// refused while the drag runs. The delay a control can see is the air one log frame takes.
#[test]
fn a_read_in_flight_never_costs_a_control() {
    use splanc_mesh::devlog::Refusal;
    let mut base = devlog_mesh(43);
    let (drag_base, _) = log_drag(&mut base, 2_000, 3_000, None);
    let mut w = devlog_mesh(43);
    let t = w.local(GW);
    w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(1))).expect("read");
    let (d, reads) = log_drag(&mut w, 2_000, 3_000, Some(250));
    assert!(reads.iter().all(|r| matches!(r, Err(Ok(Refusal::ControlActive | Refusal::InFlight)))), "{reads:?}");
    assert_eq!(d.refused, drag_base.refused, "no control refused for the read");
    assert_eq!(d.delivered.len(), drag_base.delivered.len(), "every control delivered as without it");
    let at = |dd: &LogDrag| dd.delivered.iter().map(|&(i, o, t)| ((i, o), t)).collect::<std::collections::BTreeMap<_, _>>();
    let (a, b) = (at(&d), at(&drag_base));
    let worst = a.iter().filter_map(|(k, t)| b.get(k).map(|tb| t - tb)).max().unwrap_or(0);
    let (answers, timeouts) = log_answers(&w);
    println!("devlog read in flight at drag start: answered {} timed out {timeouts}; worst control delay vs no read {worst} µs", answers.len());
    assert!(worst <= 2_000, "a control waited {worst} µs (more than one log frame's air)");
}

/// The gateway's outbox goes class first, then oldest first (L3 on top of C9's oldest-first
/// fix): a device-log read queued while the mesh was quiet, then a live move (staged by
/// `relay_control`, flushed at once) and the commit after it. Every member gets the live
/// move before the commit (a member refuses a control whose seq is not above the last), and
/// member 1 gets the log request only after both, although it was queued first.
#[test]
fn the_outbox_sends_controls_before_a_log_frame_and_oldest_first() {
    let mut w = devlog_mesh(47);
    let t = w.local(GW);
    w.nodes[GW].stack.request_log(t, CONN as u8, &text_ask(id(1))).expect("a quiet mesh admits a read");
    let live = set_uniforms_msg(&[(1, 0.25)], false, 7);
    let t = w.local(GW);
    let staged = w.nodes[GW].stack.relay_control(t, CONN, 6_001, Targets::All, &live).expect("live move");
    assert!(staged.is_some(), "a live move is staged");
    assert_eq!(w.nodes[GW].stack.live_pending(), 0, "and flushed into the outbox at once");
    let commit = set_uniforms_msg(&[(1, 0.5)], true, 0);
    let t = w.local(GW);
    w.nodes[GW].stack.send_control_collect(t, CONN, 6_002, Targets::All, &commit, 23, 2_000_000).expect("commit");
    // All three wait in the outbox together; nothing has gone on the air yet.
    assert!(w.nodes[GW].stack.node.net.mesh.outbox_used() >= 3);
    w.run_until(1_000, |w| w.nodes[1].events.iter().any(|(_, e)| matches!(e, Ev::DevLogRequest { .. }))).expect("the read reaches member 1");
    w.run_ms(200);
    let log_at = w.nodes[1].events.iter().find_map(|(t, e)| matches!(e, Ev::DevLogRequest { .. }).then_some(*t)).unwrap();
    for m in 1..3 {
        let got: Vec<(i64, u32)> = w.nodes[m].controls().iter().filter(|c| c.2 >= 6_001).map(|c| (c.0, c.2)).collect();
        let ops: Vec<u32> = got.iter().map(|c| c.1).collect();
        assert_eq!(ops, vec![6_001, 6_002], "member {m}: the live move, then the commit (oldest first)");
        if m == 1 {
            assert!(got.iter().all(|&(t, _)| t < log_at), "member 1: both controls before the log request ({got:?}, log at {log_at})");
        }
    }
}

// ---- #1424 M2: member telemetry over the device-log path ----

/// A mesh of `n` fixtures (one gateway) with the gateway open and every member listed.
fn telemetry_mesh(n: usize, seed: u64) -> World {
    use splanc_mesh::gateway::StatusMsg;
    let mut w = room(n, seed);
    let all: Vec<usize> = (0..n).collect();
    let c = Credentials { mesh_id: w.mesh_id, site_secret: Some(SITE), ..Credentials::default() };
    form(&mut w, &all, &c, 300, 30_000);
    w.nodes[GW].stack.open_gateway(CONN).expect("envelope trust");
    for node in w.nodes.iter_mut() {
        node.stack.set_status(StatusMsg { firmware: 9, fps: 80, sync: 2, ..StatusMsg::default() });
    }
    w.run_ms(3_000);
    w
}

fn telemetry_ask(node: NodeId) -> splanc_mesh::devlog::Ask {
    splanc_mesh::devlog::Ask { part: 3, offset: 0, max_bytes: 0, source: 0, node: u32::from(node) }
}

/// What a telemetry session saw: when each read was admitted (global µs, member), when each
/// control went out (op, global µs), and each control's delivery (member, op, global µs).
#[derive(Default)]
struct TmRun {
    reads: Vec<(i64, NodeId)>,
    controls: Vec<(u32, i64)>,
    delivered: Vec<(usize, u32, i64)>,
    airtime_us: i64,
}

/// `ms` of a show: a committed control to every member every `ctl_every_ms` (a scene button,
/// a slider release), and, with `subscribe`, the app's telemetry subscription
/// (web/src/net/mesh.ts subscribeMeshTelemetry): one member after the other, a read as soon
/// as the gateway admits one (its device-log gate: one in flight, 250 ms apart, none within
/// 500 ms of a control).
fn telemetry_show(w: &mut World, op0: u32, ms: i64, ctl_every_ms: i64, subscribe: bool) -> TmRun {
    let n = w.nodes.len();
    let mut r = TmRun::default();
    let air0 = w.air.stats().airtime_us;
    let t0 = w.now();
    let mut op = op0;
    let mut next_ctl = t0 + 700_000;
    let mut next_member = 1;
    while w.now() - t0 < ms * 1_000 {
        if w.now() >= next_ctl {
            let t = w.local(GW);
            let inner = [0xba, 0x01, 4, 0x08, 0, 0x10, (op & 0x7f) as u8];
            if w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &inner).is_ok() {
                r.controls.push((op, w.now()));
            }
            op += 1;
            next_ctl += ctl_every_ms * 1_000;
        }
        if subscribe {
            let t = w.local(GW);
            let node = id(next_member);
            if w.nodes[GW].stack.request_log(t, CONN as u8, &telemetry_ask(node)).is_ok() {
                r.reads.push((w.now(), node));
                next_member = next_member % (n - 1) + 1;
            }
        }
        w.run_ms(1);
    }
    w.run_ms(500);
    r.airtime_us = w.air.stats().airtime_us - air0;
    for i in 1..n {
        for (t, _, o, _) in w.nodes[i].controls() {
            if o >= op0 && o < op {
                r.delivered.push((i, o, t));
            }
        }
    }
    r
}

/// Per (member, control): the delivery latency from the control's send, µs, sorted.
fn control_latencies(r: &TmRun) -> Vec<i64> {
    let sent: std::collections::BTreeMap<u32, i64> = r.controls.iter().copied().collect();
    let mut l: Vec<i64> = r.delivered.iter().filter_map(|&(_, o, t)| sent.get(&o).map(|s| t - s)).collect();
    l.sort_unstable();
    l
}

fn p99(sorted: &[i64]) -> i64 {
    sorted[(sorted.len() * 99 / 100).min(sorted.len() - 1)]
}

/// #1424 M2 gate: telemetry reads go through the device-log gate, so none is admitted within
/// 500 ms of a control, and every member answers with one record.
#[test]
fn telemetry_reads_never_follow_a_control_within_500_ms() {
    let mut w = telemetry_mesh(5, 51);
    let r = telemetry_show(&mut w, 7_000, 12_000, 1_300, true);
    assert!(r.controls.len() >= 8 && r.reads.len() >= 10, "{} controls, {} reads", r.controls.len(), r.reads.len());
    for &(at, node) in &r.reads {
        let last = r.controls.iter().map(|c| c.1).filter(|&c| c <= at).max();
        if let Some(c) = last {
            assert!(at - c >= splanc_mesh::devlog::QUIET_US, "read of {node:#x} {} µs after a control", at - c);
        }
    }
    let (answers, timeouts) = log_answers(&w);
    assert_eq!(timeouts, 0);
    assert!(answers.len() + 1 >= r.reads.len(), "{} answers for {} reads", answers.len(), r.reads.len());
    for (_, msg) in &answers {
        assert!(msg.len() >= 116, "a record per answer: {} B", msg.len());
    }
    let members: std::collections::BTreeSet<NodeId> = answers.iter().map(|(a, _)| a.node).collect();
    assert_eq!(members.len(), 4, "every member read in turn");
}

/// #1424 M2 gate: a 16-member mesh with the app subscribed to every member's telemetry. Its
/// airtime stays within 2 % of the air, and the controls a show sends meanwhile reach the
/// members as fast as without it (p99 within 1 ms).
#[test]
fn a_telemetry_subscription_costs_little_air_and_no_control_latency() {
    let seconds = 20;
    let mut base = telemetry_mesh(16, 53);
    let b = telemetry_show(&mut base, 8_000, seconds * 1_000, 2_000, false);
    let mut w = telemetry_mesh(16, 53);
    let s = telemetry_show(&mut w, 8_000, seconds * 1_000, 2_000, true);
    let (answers, timeouts) = log_answers(&w);
    let extra = s.airtime_us - b.airtime_us;
    let share = extra as f64 / (seconds as f64 * 1e6);
    let (lb, ls) = (control_latencies(&b), control_latencies(&s));
    println!(
        "telemetry x16: {} reads, {} answers, {timeouts} timeouts; airtime +{extra} µs = {:.2} % of {seconds} s; control p99 {} -> {} µs ({} / {} deliveries)",
        s.reads.len(),
        answers.len(),
        share * 100.0,
        p99(&lb),
        p99(&ls),
        lb.len(),
        ls.len()
    );
    assert!(s.reads.len() >= 15 * seconds as usize / 10, "the subscription ran: {} reads", s.reads.len());
    assert!(share <= 0.02, "telemetry airtime {:.2} %", share * 100.0);
    assert_eq!(ls.len(), lb.len(), "every control delivered as without the subscription");
    assert!(p99(&ls) - p99(&lb) <= 1_000, "control p99 {} -> {} µs", p99(&lb), p99(&ls));
}

// ---- ctrldrop C9: a whole-mesh slider drag through a slow gateway radio ----

/// `ClientMessage{set_uniforms{values: [{slot, [v]}], commit, seq}}` as protobuf-es writes it.
fn set_uniforms_msg(values: &[(u32, f32)], commit: bool, seq: u32) -> Vec<u8> {
    fn varint(mut v: u64, b: &mut Vec<u8>) {
        loop {
            let x = (v & 0x7f) as u8;
            v >>= 7;
            b.push(if v == 0 { x } else { x | 0x80 });
            if v == 0 {
                return;
            }
        }
    }
    let mut body = vec![];
    for &(slot, v) in values {
        let mut uv = vec![0x08];
        varint(slot.into(), &mut uv);
        uv.extend_from_slice(&[0x12, 4]);
        uv.extend_from_slice(&v.to_le_bytes());
        body.push(0x0a);
        varint(uv.len() as u64, &mut body);
        body.extend_from_slice(&uv);
    }
    body.extend_from_slice(&[0x10, commit as u8]);
    if seq != 0 {
        body.push(0x20);
        varint(seq.into(), &mut body);
    }
    let mut m = vec![0xba, 0x01];
    varint(body.len() as u64, &mut m);
    m.extend_from_slice(&body);
    m
}

/// The (slot, value) pairs and commit flag of a `set_uniforms` inner.
fn set_uniforms_values(inner: &[u8]) -> (Vec<(u32, f32)>, bool) {
    fn varint(b: &[u8], o: &mut usize) -> u64 {
        let mut v = 0u64;
        for s in (0..64).step_by(7) {
            let x = b[*o];
            *o += 1;
            v |= u64::from(x & 0x7f) << s;
            if x & 0x80 == 0 {
                break;
            }
        }
        v
    }
    let (arm, r) = splanc_mesh::gateway::client_arm(inner).expect("a ClientMessage");
    assert_eq!(arm, 23, "set_uniforms");
    let b = &inner[r];
    let (mut o, mut out, mut commit) = (0, vec![], true);
    while o < b.len() {
        let key = varint(b, &mut o);
        match (key >> 3, key & 7) {
            (1, 2) => {
                let n = varint(b, &mut o) as usize;
                let uv = &b[o..o + n];
                o += n;
                let (mut p, mut slot, mut val) = (0, 0u32, f32::NAN);
                while p < uv.len() {
                    let k = varint(uv, &mut p);
                    match (k >> 3, k & 7) {
                        (1, 0) => slot = varint(uv, &mut p) as u32,
                        (2, 2) => {
                            let l = varint(uv, &mut p) as usize;
                            val = f32::from_le_bytes(uv[p..p + 4].try_into().unwrap());
                            p += l;
                        }
                        _ => panic!("unexpected UniformValue field {k}"),
                    }
                }
                out.push((slot, val));
            }
            (2, 0) => commit = varint(b, &mut o) != 0,
            (_, 0) => {
                varint(b, &mut o);
            }
            (_, 2) => {
                let n = varint(b, &mut o) as usize;
                o += n;
            }
            k => panic!("unexpected field {k:?}"),
        }
    }
    (out, commit)
}

struct Drag {
    batches: u32,
    busy: u32,
    commits: Vec<u32>,
    /// The last value the app sent per slot.
    last: [f32; 2],
}

/// Drag two whole-mesh sliders (slots 1 and 2, alternating batches, as the app's live channel
/// sends a batch per changed slot set) at `hz` for `secs` from gateway 0's connection, with
/// the app's commit (`commit: true`, awaited) every 2 s. `coalesce`: the gateway's relay path
/// (`relay_control`); else main's (`send_control` per batch).
fn drag(w: &mut World, hz: u32, secs: u32, coalesce: bool) -> Drag {
    let mut d = Drag { batches: 0, busy: 0, commits: vec![], last: [0.0; 2] };
    let period_us = 1_000_000 / hz as i64;
    let n = hz * secs;
    let mut next = w.now();
    for i in 0..n {
        let slot = 1 + (i % 2);
        let v = (i as f32) / (n as f32) + slot as f32;
        d.last[(slot - 1) as usize] = v;
        let inner = set_uniforms_msg(&[(slot, v)], false, i + 1);
        let op = 5_000 + i;
        let t = w.local(GW);
        let r = if coalesce {
            w.nodes[GW].stack.relay_control(t, CONN, op, Targets::All, &inner).map(|_| ())
        } else {
            w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &inner).map(|_| ())
        };
        d.batches += 1;
        match r {
            Ok(()) => {}
            Err(SendError::QueueFull | SendError::Counter) => d.busy += 1,
            Err(e) => panic!("batch {i}: {e:?}"),
        }
        if i > 0 && i % (2 * hz) == 0 {
            // The commit: every slot touched, its latest value, awaited.
            let op = 9_000 + i;
            let c = set_uniforms_msg(&[(1, d.last[0]), (2, d.last[1])], true, 0);
            let t = w.local(GW);
            match w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &c, 23, 2_000_000) {
                Ok(_) => d.commits.push(op),
                Err(SendError::QueueFull | SendError::Counter) => d.busy += 1,
                Err(e) => panic!("commit {i}: {e:?}"),
            }
        }
        next += period_us;
        let wait = (next - w.now()) / 1_000;
        w.run_ms(wait.max(1));
    }
    // Let the radio drain.
    w.run_ms(2_000);
    d
}

/// Member `i`'s uniform state after applying every set_uniforms it got, in arrival order.
fn member_values(w: &World, i: usize) -> [f32; 2] {
    let mut s = [f32::NAN; 2];
    for (_, _, _, inner) in w.nodes[i].controls() {
        for (slot, v) in set_uniforms_values(&inner).0 {
            if (1..=2).contains(&slot) {
                s[slot as usize - 1] = v;
            }
        }
    }
    s
}

/// A gateway whose radio sends at most 30 frames/s (a C6 sharing its airtime with the AP)
/// and queues 2, and two members.
fn slow_gateway_mesh(seed: u64) -> World {
    let model = RadioModel { queue: 2, ..RadioModel::default() };
    let mut w = World::new(model, seed);
    for i in 0..3 {
        let mut p = Placement::at(i as f64 * 3.0, 0.0);
        if i == GW {
            p.max_fps = 30;
        }
        w.add(id(i), p);
    }
    let all: Vec<usize> = (0..3).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).expect("synced");
    w
}

/// ctrldrop C9: a 60 Hz drag of two sliders for 6 s through a gateway whose radio sends
/// 30 frames/s. Main relayed each batch as its own control into the 4-slot outbox and refused
/// the overflow BUSY (each refusal a ~0.5 s app stall). With latest-wins coalescing: no BUSY,
/// every member ends on both sliders' final values, and every commit reaches every member.
#[test]
fn a_60hz_drag_through_a_slow_radio_is_never_refused() {
    // Main's path: the same drag is refused.
    let mut w = slow_gateway_mesh(41);
    let before = drag(&mut w, 60, 6, false);
    let refused: u32 = (1..3).map(|m| w.nodes[m].stack.router.stats.refused).sum();
    eprintln!("drag via send_control (main): {} batches, {} BUSY, {refused} refused by members (out of order)", before.batches, before.busy);
    assert!(before.busy > 0, "the scenario must overrun the outbox on main's path");

    let mut w = slow_gateway_mesh(41);
    let d = drag(&mut w, 60, 6, true);
    let s = &w.nodes[GW].stack;
    eprintln!(
        "drag via relay_control: {} batches, {} BUSY, {} sent, {} coalesced, {} dropped, {} commits",
        d.batches, d.busy, s.live_sent, s.live_coalesced, s.live_dropped(), d.commits.len()
    );
    assert_eq!(d.busy, 0, "no batch or commit refused");
    assert_eq!(s.live_pending(), 0, "everything pending went out");
    assert!(s.live_coalesced > 0 && s.live_sent > 0);
    for m in 1..3 {
        assert_eq!(member_values(&w, m), d.last, "member {m} ends on the final values");
        let got: Vec<u32> = w.nodes[m].controls().iter().map(|c| c.2).collect();
        for op in &d.commits {
            assert!(got.contains(op), "member {m} missed commit {op}");
        }
        // Commits arrive as sent (committed, untouched).
        for (_, _, op, inner) in w.nodes[m].controls() {
            let (_, commit) = set_uniforms_values(&inner);
            assert_eq!(commit, d.commits.contains(&op), "op {op}");
        }
    }
}

/// Discovery (docs/design/mesh-discovery-invite.md §5.2): a lamp in no mesh says hello on its
/// channel every ~5 s; members hear it without sending anything; a lamp in a mesh never
/// says hello, even with hellos on.
#[test]
fn presence_hellos_are_heard_on_channel() {
    use splanc_mesh::discovery::Kind;
    let mut w = room(3, 21);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    for i in 0..3 {
        w.nodes[i].stack.disco.hello = true;
        w.nodes[i].stack.disco.channel = 6;
    }
    w.nodes[2].stack.disco.kind = Kind::P4;
    w.power_on(2, None);
    w.run_ms(16_000);
    let fresh = &w.nodes[2].stack.disco.stats;
    assert!((3..=5).contains(&fresh.hellos_sent), "every 5 s ±20 %: {} {:?}", fresh.hellos_sent, w.nodes[2].stack.node.stats);
    for i in 0..2 {
        let s = &w.nodes[i].stack.disco;
        assert_eq!(s.stats.hellos_sent, 0, "member {i} says no hello");
        assert!(s.stats.hellos_heard >= 3, "member {i} hears them: {:?}", s.stats);
        assert_eq!(s.last_hello.map(|h| h.0), Some(id(2)));
    }
    // The beacon a member advertises names its mesh by tag; the fresh lamp's names none.
    let m = w.nodes[1].stack.beacon(false, false, false, true);
    assert_eq!((m.mesh_tag, m.node), (splanc_mesh::discovery::mesh_tag(w.mesh_id), id(1)));
    let f = w.nodes[2].stack.beacon(false, true, false, true);
    assert_eq!((f.role, f.mesh_tag, f.kind), (splanc_mesh::discovery::Role::None, 0, Kind::P4));
}

/// Nearby reports (design §5.6): a lamp in no mesh that only a member hears shows up in the
/// watching gateway's list, heard by that member. Unasked, a member reports news at most once
/// per 10 minutes, and a gateway nobody watches keeps no list.
#[test]
fn nearby_lamp_heard_only_by_a_member_reaches_the_gateway() {
    let mut w = room(3, 23);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.air.link(GW, 2, None); // the gateway cannot hear the new lamp; b can
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    w.run_ms(12_000);
    assert!(w.nodes[1].stack.nearby.get(id(2)).is_some(), "b hears c's hellos");
    assert!(w.nodes[GW].stack.nearby.get(id(2)).is_none(), "the gateway does not");
    assert_eq!(w.nodes[1].stack.reporter.sent, 1, "unasked: one report of news, then quiet for 10 min");
    let quiet = w.nodes[GW].stack.gw_nearby.iter(w.local(GW)).count();
    assert_eq!(quiet, 0, "nobody watches: no list");
    // The app opens Nearby on the gateway: it asks, b answers within the jitter.
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    let ms = w.run_until(5_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some()).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    assert_eq!(l.heard_by, id(1));
    assert!(l.e.has_key, "the hello's key hash travels: {:?}", l.e);
    assert_eq!(l.e.key_hash, w.nodes[2].stack.key_hash());
    assert!(w.nodes[1].stack.nearby_asked(w.local(1)), "b is asked (boosted scan)");
    assert!(ms <= 3_000, "answered within the jitter: {ms} ms");
}

/// Other meshes in range are known (design §5.4): their adverts name the exact mesh id,
/// channel and mode; the own mesh is never listed.
#[test]
fn other_meshes_in_range_are_listed() {
    let mut w = room(3, 25);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    // c forms its own one-lamp mesh on the same channel (mesh id + 3: same derived channel).
    let other = Credentials { mesh_id: w.mesh_id + 3, site_secret: Some([0x5a; 32]), admin_key: None, ..Credentials::default() };
    w.power_on(2, Some((&other, ProvisionSource::Factory)));
    w.run_ms(15_000);
    let t = w.local(GW);
    let seen: Vec<_> = w.nodes[GW].stack.nearby_meshes.iter(t).map(|m| (m.mesh_id, m.channel)).collect();
    assert_eq!(seen, vec![(Some(w.mesh_id + 3), splanc_mesh::membership::derived_channel(w.mesh_id))]);
    assert!(w.nodes[2].stack.nearby_meshes.iter(w.local(2)).any(|m| m.mesh_id == Some(w.mesh_id)), "and it sees ours");
}

/// The app's side of an invite (design §6.1): sign the command for `x`, as listed by the
/// gateway's Nearby list (its key hash and a nonce it gave out).
fn sign_invite(w: &World, admin: &splanc_mesh::host_keys::AdminSigner, x: NodeId, key_hash: splanc_mesh::crypto::KeyHash, nonce: u32) -> splanc_mesh::invite::InviteCmd {
    use splanc_mesh::invite::{signed, InviteCmd, DOMAIN};
    let s = w.nodes[GW].stack.membership.state.unwrap();
    let mut cmd = InviteCmd { target: x, key_hash, nonce, not_after: 0, sig: [0; 64] };
    let mut msg = DOMAIN.to_vec();
    msg.extend_from_slice(&signed(s.mesh_id, s.channel, s.mode, &cmd));
    cmd.sig = admin.sign(&msg);
    cmd
}

/// Invite via a member (design §6, HITL T1/T6's path): a fresh lamp only a member hears is
/// listed by the watching gateway, invited with the admin's signature, delivered by that
/// member, verifies it and joins through JoinRequest/JoinAccept, never touched by the app.
#[test]
fn invite_delivered_by_a_member_joins_a_fresh_lamp() {
    let mut w = room(3, 27);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.air.link(GW, 2, None);
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    let t = w.local(2);
    w.nodes[2].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    let ms = w.run_until(20_000, |w| is_member(w, 2)).expect("joined");
    let x = &w.nodes[2].stack;
    assert_eq!(x.membership.state.unwrap().source, ProvisionSource::Invited);
    assert_eq!(x.membership.admin_key(), Some(&w.admin.public()));
    assert_eq!(x.invite_rx.stats.accepted, 1);
    assert!(w.nodes[1].stack.invite_rx.stats.delivered >= 1, "b delivered it");
    assert_eq!(w.nodes[GW].stack.invite_rx.stats.delivered, 0, "the gateway cannot hear c");
    assert!(ms < 10_000, "joined in {ms} ms");
    // It is a member like any other: it syncs to the admin session.
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
}

/// An invited lamp that hears the mesh on Wi-Fi joins over Wi-Fi without scanning BLE for
/// a parent meanwhile (HITL touch-r1: the joining lamp, holding no key yet so opening no
/// frame, counted as an orphan and its parent scan took the radio and the BLE controller's
/// heap from the join). It is in BLE range of a member all along.
#[test]
fn a_lamp_joining_over_wifi_does_not_scan_ble_for_a_parent() {
    use splanc_mesh::ble_leg::Why;
    let mut w = room(3, 29);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.ble.session = vec![true, false, false];
    w.ble_range(1, 2, -60);
    w.air.link(GW, 2, None);
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    // Past the orphan age (no frame opened since boot) before the invite.
    w.run_ms(splanc_mesh::ble_leg::ORPHAN_US / 1_000 + 1_000);
    let t = w.local(2);
    w.nodes[2].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    let mut scanned_ms = 0;
    for _ in 0..200 {
        w.run_ms(100);
        if w.nodes[2].stack.membership.state.is_some() && !is_member(&w, 2) && w.ble.wants_parent[2] {
            scanned_ms += 100;
        }
        if is_member(&w, 2) {
            break;
        }
    }
    assert!(is_member(&w, 2), "joined over Wi-Fi: phase {:?}", w.nodes[2].stack.membership.phase());
    assert_eq!(scanned_ms, 0, "c asked for a BLE parent for {scanned_ms} ms while joining over Wi-Fi");
    let leg = &w.nodes[2].stack.node.backhaul.ble;
    assert!(leg.link.is_none_or(|l| l.why != Why::Parent), "no parent link: {:?}", leg.link);
    // A member hearing the mesh on Wi-Fi is no orphan either.
    w.run_ms(5_000);
    assert!(!w.ble.wants_parent[2], "a member on Wi-Fi wants no parent");
}

/// A member that leaves comes back with fresh nonces (its mesh block restarts): the Nearby
/// list must not offer the nonce it said hello with before it joined (HITL inv-r3: the
/// held invite named that nonce, and the lamp dropped it as stale). Members and the
/// gateway forget a lamp once it is heard as a member (its status), so the list shows it
/// again only from a hello of its new life.
#[test]
fn a_lamp_that_left_is_listed_with_a_nonce_it_honours() {
    let mut w = room(3, 31);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    let t = w.local(2);
    w.nodes[2].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(20_000, |w| is_member(w, 2)).expect("joined");
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
    w.run_ms(5_000);
    // c leaves: its state is erased and its mesh block restarts (new nonces).
    w.nodes[2].stack.leave();
    w.reboot(2);
    w.nodes[2].stack.disco.hello = true;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    for _ in 0..40 {
        w.run_ms(250);
        if let Some(l) = w.nodes[GW].stack.gw_nearby.get(id(2)).filter(|l| l.e.has_key) {
            let honours = w.nodes[2].stack.disco.nonces.honours(l.e.nonce);
            assert!(honours, "listed with nonce {} c does not honour (heard by {})", l.e.nonce, l.heard_by);
        }
    }
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed again");
}

/// A fresh lamp takes its first valid invite at any time (owner decision D-911), long after
/// power-on; one set to require a confirmation holds it outside its pairing window.
#[test]
fn a_fresh_lamp_takes_its_first_invite_any_time() {
    let mut w = room(3, 33);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None); // window closed (0): outside the pairing window
    assert!(!w.nodes[2].stack.invite_rx.require_confirm, "D-911: no confirmation by default");
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(10_000, |w| is_member(w, 2)).expect("joined without a confirmation");
    assert_eq!(w.nodes[2].stack.invite_rx.stats.held, 0);
}

/// A mesh of two (gateway and member b) with a fresh lamp c in the gateway's Nearby list; only
/// b reaches c when `via_b`. Returns c's signed invite.
fn listed_fresh_lamp(seed: u64, via_b: bool) -> (World, splanc_mesh::invite::InviteCmd) {
    let mut w = room(3, seed);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    if via_b {
        w.air.link(GW, 2, None);
    }
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    (w, cmd)
}

fn invite_state(w: &World, x: usize) -> Option<splanc_mesh::invite::InviteState> {
    w.nodes[GW].stack.invites().find(|i| i.target == id(x)).map(|i| i.state)
}

/// Run 51744291154: the member that reaches the lamp never got the invite command. The gateway
/// sends it again, so the lamp still joins, and says so.
#[test]
fn an_invite_command_a_member_missed_is_sent_again() {
    use splanc_mesh::invite::InviteState;
    let (mut w, cmd) = listed_fresh_lamp(51, true);
    w.air.link_loss(GW, 1, 1.0);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(200);
    w.air.link_loss(GW, 1, 0.0);
    assert_eq!(w.nodes[1].stack.invite_rx.stats.carried, 0, "b missed it");
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking));
    let ms = w.run_until(10_000, |w| is_member(w, 2)).expect("joined");
    assert!(ms < 6_000, "joined {ms} ms after the first copy was lost");
    // The gateway knows within a status, and stops.
    w.run_until(12_000, |w| invite_state(w, 2) == Some(InviteState::Joined)).expect("the gateway knows");
    let n = w.nodes[GW].stack.invite_rx.stats.repeated;
    w.run_ms(30_000);
    assert_eq!(w.nodes[GW].stack.invite_rx.stats.repeated, n, "no more once it joined");
    assert_eq!(w.nodes[2].stack.invite_rx.stats.accepted, 1);
}

/// The other half of that run: the lamp missed every copy of the member's first three tries.
/// The repeats earn it more.
#[test]
fn a_lamp_that_missed_the_first_tries_still_joins() {
    let (mut w, cmd) = listed_fresh_lamp(52, true);
    w.air.link_loss(1, 2, 1.0);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(5_000);
    assert!(w.nodes[1].stack.invite_rx.stats.delivered >= 3 && !is_member(&w, 2));
    w.air.link_loss(1, 2, 0.0);
    let ms = w.run_until(20_000, |w| is_member(w, 2)).expect("joined");
    assert!(ms < 12_000, "joined {ms} ms after it could hear again");
    // Half of the frames lost both ways (a bad spot): it joins too.
    let (mut w, cmd) = listed_fresh_lamp(53, true);
    w.air.link_loss(1, 2, 0.5);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(60_000, |w| is_member(w, 2)).expect("joined at 50 % loss");
}

/// A lamp that never answers (switched off): the gateway gives up after INVITE_FOR_US, having
/// spent little air, and a later invite starts afresh. One in another mesh ignores them all.
#[test]
fn inviting_ends_and_costs_little() {
    use splanc_mesh::invite::{InviteState, INVITE_FOR_US};
    let (mut w, cmd) = listed_fresh_lamp(54, false);
    w.air.link_loss(GW, 2, 1.0);
    w.air.link_loss(1, 2, 1.0);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(INVITE_FOR_US / 1_000 - 1_000);
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking));
    w.run_ms(2_000);
    assert_eq!(invite_state(&w, 2), Some(InviteState::GaveUp));
    let n = w.nodes[GW].stack.invite_rx.stats.repeated;
    assert!((8..=14).contains(&n), "{n} repeats in 90 s");
    let sent = w.nodes[1].stack.invite_rx.stats.delivered;
    assert!(sent <= 30, "b sent {sent} invite frames in 90 s");
    w.run_ms(20_000);
    assert_eq!(w.nodes[GW].stack.invite_rx.stats.repeated, n, "quiet after giving up");
    w.air.link_loss(GW, 2, 0.0);
    w.air.link_loss(1, 2, 0.0);
    w.run_ms(12_000);
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(10_000, |w| is_member(w, 2)).expect("joined on the second try");
}

/// Issue #1814: an invite signed with a nonce captured minutes ago (the phone was in a pocket).
/// The lamp would drop it and tell nobody, so the gateway refuses it with its own error, has
/// the members listen for the lamp at once, and the invite with the nonce of now joins.
#[test]
fn an_invite_with_an_old_nonce_is_refused_and_the_next_one_joins() {
    use splanc_mesh::invite::InviteState;
    use splanc_mesh::stack::SendError;
    let (mut w, old) = listed_fresh_lamp(56, false);
    // Nobody looks at the Nearby list meanwhile; the lamp's nonce changes every minute.
    w.run_ms(5 * 60_000);
    // The app is back and opened the list again a second ago: the next ask is not due for long.
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_ms(1_000);
    let gen = w.nodes[GW].stack.gw_nearby.gen;
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.invite(t, CONN, old), Err(SendError::StaleNonce));
    assert_eq!(invite_state(&w, 2), None, "nothing goes out");
    // The members are asked right away, not at the next turn of an open list.
    w.run_ms(200);
    assert_ne!(w.nodes[GW].stack.gw_nearby.gen, gen, "asked at once");
    w.run_until(10_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.invitable_key(w.local(GW)) && l.e.nonce != old.nonce)).expect("listed again");
    assert_eq!(w.nodes[2].stack.invite_rx.stats.stale, 0);
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking));
    w.run_until(10_000, |w| is_member(w, 2)).expect("joined");
}

/// A lamp the gateway does not list is still invited: it may have dropped off the list (or the
/// gateway restarted) while a member still hears it, and the gateway can't judge its nonce.
#[test]
fn an_invite_for_a_lamp_not_on_the_list_still_goes_out() {
    use splanc_mesh::invite::InviteState;
    let (mut w, listed) = listed_fresh_lamp(58, false);
    assert!(w.nodes[GW].stack.gw_nearby.get(id(9)).is_none());
    let cmd = sign_invite(&w, &w.admin, id(9), [9; 8], 1);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    assert_eq!(invite_state(&w, 9), Some(InviteState::Asking));
    // And it does not get in the way of one for a lamp that is listed.
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, listed).expect("sent");
    w.run_until(20_000, |w| is_member(w, 2)).expect("joined");
}

/// An invite that was fine when it went out, but whose nonce gets too old before its lamp can
/// be reached: the gateway says so instead of asking on.
#[test]
fn an_invite_whose_nonce_gets_too_old_meanwhile_expires() {
    use splanc_mesh::invite::InviteState;
    let (mut w, cmd) = listed_fresh_lamp(57, false);
    w.air.link_loss(GW, 2, 1.0);
    w.air.link_loss(1, 2, 1.0);
    w.run_ms(120_000);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(20_000);
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking));
    w.run_until(15_000, |w| invite_state(w, 2) == Some(InviteState::Expired)).expect("expired");
}

/// Removed, then invited again at once: its neighbours still remember it as a member.
#[test]
fn a_lamp_removed_a_moment_ago_can_be_invited_again() {
    use splanc_mesh::invite::InviteState;
    let (mut w, cmd) = listed_fresh_lamp(55, false);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(20_000, |w| invite_state(w, 2) == Some(InviteState::Joined)).expect("joined");
    let kh = w.nodes[2].stack.key_hash();
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
    let t = w.local(GW);
    w.nodes[GW].stack.eject(t, CONN, id(2), kh).expect("eject");
    w.run_until(3_000, |w| w.nodes[2].stack.membership.state.is_none()).expect("ejected");
    w.nodes[2].stack.disco.hello = true;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    let old = cmd.nonce;
    w.run_until(60_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key && l.e.nonce != old)).expect("listed again");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(50);
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking), "not taken for a member");
    w.run_until(10_000, |w| is_member(w, 2)).expect("joined again");
}

/// Lamp 2, a member, leaves by itself or is taken out by its own page: nobody tells the gateway.
/// Returns its next signed invite once it is listed again.
fn left_by_itself(w: &mut World) -> splanc_mesh::invite::InviteCmd {
    w.nodes[2].stack.leave();
    w.reboot(2);
    w.nodes[2].stack.disco.hello = true;
    relisted(w)
}

fn relisted(w: &mut World) -> splanc_mesh::invite::InviteCmd {
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(60_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.invitable_key(w.local(GW)))).expect("listed again");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    sign_invite(w, &w.admin, id(2), l.e.key_hash, l.e.nonce)
}

/// A mesh of three with lamp 2 invited a moment ago, in the gateway's session; only lamp 1
/// reaches it.
fn invited_member(seed: u64) -> World {
    let (mut w, cmd) = listed_fresh_lamp(seed, true);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(40_000, |w| w.nodes[2].synced(SESSION) && invite_state(w, 2) == Some(splanc_mesh::invite::InviteState::Joined)).expect("joined");
    w.run_until(20_000, |w| w.nodes[GW].stack.gateway.as_ref().is_some_and(|g| g.entry(id(2)).is_some())).expect("in the session");
    w
}

/// #2715: the gateway still held a lamp that had left by itself, said "joined" at once and
/// never sent the invite again. With that one copy lost, the lamp stayed out.
#[test]
fn a_lamp_that_left_by_itself_is_asked_until_it_joins() {
    use splanc_mesh::invite::InviteState;
    for seed in 0..20 {
        let mut w = invited_member(700 + seed);
        let cmd = left_by_itself(&mut w);
        w.air.link_loss(GW, 1, 1.0);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        w.run_ms(300);
        w.air.link_loss(GW, 1, 0.0);
        assert_eq!(invite_state(&w, 2), Some(InviteState::Asking), "seed {seed}: not joined yet");
        w.run_until(30_000, |w| {
            assert!(is_member(w, 2) || invite_state(w, 2) != Some(InviteState::Joined), "seed {seed}: joined before it had");
            is_member(w, 2)
        })
        .expect("joined");
        w.run_until(20_000, |w| invite_state(w, 2) == Some(InviteState::Joined) && w.nodes[2].synced(SESSION)).expect("the gateway knows");
    }
}

/// #2715: removed a moment after it joined, the lamp's late answer puts it back in the session.
#[test]
fn a_lamp_removed_right_after_it_joined_is_asked_until_it_joins() {
    use splanc_mesh::invite::InviteState;
    for seed in 0..20u64 {
        let (mut w, cmd) = listed_fresh_lamp(730 + seed, true);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        w.run_until(40_000, |w| is_member(w, 2)).expect("joined");
        w.run_ms((seed * 100) as _);
        let kh = w.nodes[2].stack.key_hash();
        let t = w.local(GW);
        w.nodes[GW].stack.eject(t, CONN, id(2), kh).expect("eject");
        if w.run_until(5_000, |w| w.nodes[2].stack.membership.state.is_none()).is_none() {
            w.nodes[2].stack.leave(); // the command came before its session did
        }
        w.reboot(2);
        w.nodes[2].stack.disco.hello = true;
        let cmd = relisted(&mut w);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        w.run_until(30_000, |w| {
            assert!(is_member(w, 2) || invite_state(w, 2) != Some(InviteState::Joined), "seed {seed}: joined before it had");
            is_member(w, 2)
        })
        .expect("joined");
    }
}

/// #2715: the next invite with the same nonce, as the first one's time in the member that
/// carries it runs out: it gets its own full time.
#[test]
fn an_invite_sent_again_just_before_the_first_ends_still_arrives() {
    for after_ms in [80_000, 86_000, 88_000, 89_500, 92_000, 95_000] {
        let (mut w, cmd) = listed_fresh_lamp(760, true);
        w.air.link_loss(1, 2, 1.0);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        w.run_ms(after_ms);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("the nonce is still good");
        w.run_ms(1_500);
        w.air.link_loss(1, 2, 0.0);
        assert!(w.run_until(30_000, |w| is_member(w, 2)).is_some(), "invited again after {after_ms} ms");
    }
}

/// A member listed by mistake (an old report) and invited: it goes on taking commands, and its
/// next status says that it is in.
#[test]
fn inviting_a_member_by_mistake_does_not_cut_it_off() {
    use splanc_mesh::invite::InviteState;
    let mut w = invited_member(780);
    let kh = w.nodes[2].stack.key_hash();
    let mut e = splanc_mesh::nearby::NearbyEntry::default();
    (e.node, e.has_key, e.key_hash, e.nonce) = (id(2), true, kh, 5);
    let t = w.local(GW);
    w.nodes[GW].stack.gw_nearby.merge(t, id(1), e);
    let cmd = sign_invite(&w, &w.admin, id(2), kh, 5);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    control(&mut w, 41, Targets::All);
    w.run_until(5_000, |w| w.nodes[2].controls().iter().any(|c| c.2 == 41)).expect("takes commands");
    assert_eq!(invite_state(&w, 2), Some(InviteState::Asking));
    report_status(&mut w, 2);
    w.run_until(20_000, |w| invite_state(w, 2) == Some(InviteState::Joined)).expect("the gateway knows");
    assert!(is_member(&w, 2));
}

/// Nine lamps of another mesh, one frame each, heard by lamp 2 (its list holds eight).
fn crowd(w: &mut World, seq: &mut u16) {
    use splanc_mesh::envelope::{seal, Header, MicLen};
    use ledmapper_netstack::p2p;
    const OTHER: u32 = 0x0b0b_0b0b;
    for i in 0..9u16 {
        let (src, mut env, mut f) = (0x7000 + i, [0u8; 64], [0u8; 300]);
        let h = Header { mesh_id: OTHER, epoch: 1, src, counter: 7, long: true };
        let n = seal(&[9; 16], MicLen::M8, &h, b"other", &mut env).unwrap();
        let len = p2p::encode(&p2p::BROADCAST, &[2, 0x77, 0, 0, 0, i as u8], *seq, p2p::KIND_MESH_V1, &env[..n], &mut f).unwrap();
        let t = w.local(2);
        w.nodes[2].stack.node.backhaul.inner.wifi.as_mut().unwrap().on_frame(t, &f[..len], None);
    }
    *seq = (*seq + 1) & 0xfff;
}

/// Lamp 2's list: (lamps of the other mesh, its own).
fn listed(w: &World) -> (usize, usize) {
    let b = w.nodes[2].stack.node.backhaul.inner.wifi.as_ref().unwrap();
    let others = b.neighbours.iter().flatten().filter(|n| n.id >= 0x7000 && n.id < 0x7009).count();
    (others, b.neighbours.iter().flatten().count() - others)
}

fn run_crowded(w: &mut World, seq: &mut u16, ms: usize, done: impl Fn(&World) -> bool) -> bool {
    for _ in 0..ms / 20 {
        crowd(w, seq);
        w.run_ms(20);
        if done(w) {
            return true;
        }
    }
    false
}

/// Nine lamps of another mesh are heard all along by a fresh lamp (its neighbour list holds
/// eight). Invited over the air, it lists its own mesh only, and nothing it sends goes to the
/// others; ejected, it is found and invited again, and the same holds (#2518: the filter came
/// only with the next restart).
#[test]
fn an_invited_lamp_lists_its_own_mesh_on_a_crowded_channel() {
    let mut w = World::new(RadioModel::default(), 9_300);
    w.real_radio();
    let mut w = room_in(w, 3);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 30_000);
    w.unlock_and_sync(GW, SESSION, &[1], 30_000).expect("b syncs");
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    let mut seq = 1;
    let mut old = None;
    for round in 0..2 {
        assert!(run_crowded(&mut w, &mut seq, 500, |w| listed(w).0 == 8) || listed(&w).0 >= 6, "round {round}: in no mesh it hears everyone: {:?}", listed(&w));
        let t = w.local(GW);
        w.nodes[GW].stack.watch_nearby(t, true);
        assert!(run_crowded(&mut w, &mut seq, 60_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key && Some(l.e.nonce) != old)), "round {round}: listed");
        let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
        old = Some(l.e.nonce);
        let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        assert!(run_crowded(&mut w, &mut seq, 30_000, |w| is_member(w, 2)), "round {round}: joined");
        assert!(run_crowded(&mut w, &mut seq, 10_000, |w| listed(w) == (0, 2)), "round {round}: both of its own, nobody else: {:?}", listed(&w));
        assert!(run_crowded(&mut w, &mut seq, 20_000, |w| w.nodes[2].synced(SESSION)), "round {round}: in step");
        for _ in 0..50 {
            crowd(&mut w, &mut seq);
            w.run_ms(20);
            assert_eq!(listed(&w).0, 0, "round {round}: they stay out");
        }
        if round == 0 {
            let kh = w.nodes[2].stack.key_hash();
            let t = w.local(GW);
            w.nodes[GW].stack.eject(t, CONN, id(2), kh).expect("eject");
            assert!(run_crowded(&mut w, &mut seq, 5_000, |w| w.nodes[2].stack.membership.state.is_none()), "ejected");
            w.nodes[2].stack.disco.hello = true;
        }
    }
}

/// The same for a lamp that joins an open mesh by its advert, and for one the mesh refuses:
/// it hears everyone again once it has given up (#2518).
#[test]
fn a_discovering_lamp_lists_the_open_mesh_and_hears_everyone_after_giving_up() {
    for refused in [false, true] {
        let mut w = World::new(RadioModel::default(), 9_310);
        w.real_radio();
        let mut w = room_in(w, 3);
        let c = creds(&w);
        form(&mut w, &[0, 1], &c, 0, 30_000);
        w.unlock_and_sync(GW, SESSION, &[1], 30_000).expect("session");
        if refused {
            let kh = w.nodes[2].stack.key_hash();
            let (mk, ss) = ([0xB1u8; 16], [0x1Bu8; 32]);
            let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[kh]);
            let t = w.local(GW);
            w.nodes[GW].stack.rotate(t, CONN, order, &mk, &ss, &[], &mut |_| {}).unwrap();
            w.run_until(30_000, |w| (0..2).all(|i| w.nodes[i].stack.membership.revoked().contains(&kh))).expect("revoked everywhere");
        }
        power_on_discovering(&mut w, 2);
        let mut seq = 1;
        assert!(run_crowded(&mut w, &mut seq, 500, |w| listed(w).0 >= 6), "in no mesh it hears everyone: {:?}", listed(&w));
        let t = w.local(GW);
        w.nodes[GW].stack.set_mode(t, CONN, Mode::Open).unwrap();
        assert!(run_crowded(&mut w, &mut seq, 20_000, |w| w.nodes[2].stack.membership.state.is_some()), "it heard the advert");
        assert!(run_crowded(&mut w, &mut seq, 5_000, |w| listed(w).0 == 0 && listed(w).1 > 0), "asking: the open mesh only: {:?}", listed(&w));
        if refused {
            assert!(run_crowded(&mut w, &mut seq, 40_000, |w| w.nodes[2].stack.membership.stats.discover_gave_up >= 1), "gave up");
            assert!(run_crowded(&mut w, &mut seq, 1_000, |w| listed(w).0 >= 6), "it hears everyone again: {:?}", listed(&w));
            assert!(!is_member(&w, 2));
        } else {
            assert!(run_crowded(&mut w, &mut seq, 20_000, |w| is_member(w, 2)), "joined");
            assert!(run_crowded(&mut w, &mut seq, 10_000, |w| listed(w) == (0, 2)), "both of its own, nobody else: {:?}", listed(&w));
        }
    }
}

/// A lamp that requires a confirmation holds an invite outside its pairing window; a lamp in
/// a mesh never takes another mesh's invite; a forged or altered invite is refused (§6.4).
#[test]
fn invite_trust_rules() {
    use splanc_mesh::invite::{Invite, CONFIRM_US};
    let mut w = room(3, 29);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None); // window closed (0): outside the pairing window
    w.nodes[2].stack.invite_rx.require_confirm = true;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_ms(5_000);
    assert!(!is_member(&w, 2), "held, not joined");
    assert!(w.nodes[2].stack.invite_rx.stats.held >= 1);
    // The confirmation (touch, button, MESH CONFIRM) within 60 s releases it.
    let t = w.local(2);
    assert!(w.nodes[2].stack.confirm_invite(t));
    w.run_until(15_000, |w| is_member(w, 2)).expect("joined after the confirmation");
    assert!(CONFIRM_US > 5_000_000);

    // A member of mesh A is offered mesh F's invite (F's own admin, a valid signature): refused.
    let f = splanc_mesh::host_keys::AdminSigner::from_secret(&[0x77; 16], w.mesh_id + 3);
    let me = w.nodes[1].stack.me();
    let kh = w.nodes[1].stack.key_hash();
    let mut fcmd = splanc_mesh::invite::InviteCmd { target: me, key_hash: kh, nonce: 1, not_after: 0, sig: [0; 64] };
    let mut msg = splanc_mesh::invite::DOMAIN.to_vec();
    msg.extend_from_slice(&splanc_mesh::invite::signed(w.mesh_id + 3, 6, Mode::Open, &fcmd));
    fcmd.sig = f.sign(&msg);
    let finv = Invite { mesh_id: w.mesh_id + 3, channel: 6, mode: Mode::Open, admin_key: f.public(), cmd: fcmd };
    assert!(finv.verify());
    let t = w.local(1);
    w.nodes[1].stack.on_invite(t, &finv);
    w.run_ms(2_000);
    assert_eq!(w.nodes[1].stack.invite_rx.stats.foreign, 1);
    assert_eq!(w.nodes[1].stack.membership.mesh_id(), Some(w.mesh_id), "stays in A");

    // A fresh lamp in its window, given an invite whose signature a deliverer altered.
    w.add(id(3), Placement::at(0.5, 0.5));
    w.nodes[3].stack.disco.hello = true;
    w.power_on(3, None);
    let t = w.local(3);
    w.nodes[3].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    w.run_ms(6_000);
    let x = &mut w.nodes[3].stack;
    let nonce = x.disco.nonces.current(t, &mut || 1);
    let kh = x.key_hash();
    let s = w.nodes[GW].stack.membership.state.unwrap();
    let good = Invite { mesh_id: s.mesh_id, channel: s.channel, mode: s.mode, admin_key: w.admin.public(), cmd: sign_invite(&w, &w.admin, id(3), kh, nonce) };
    let forged = Invite { cmd: splanc_mesh::invite::InviteCmd { sig: [0x11; 64], ..good.cmd }, ..good };
    let t = w.local(3);
    w.nodes[3].stack.on_invite(t, &forged);
    w.run_ms(1_000);
    assert_eq!(w.nodes[3].stack.invite_rx.stats.bad_sig, 1);
    assert!(w.nodes[3].stack.membership.state.is_none(), "not provisioned by a forgery");
}

// ---- ctrldrop C11: a member goes away (an update, a power cut) while the app drives the mesh ----

/// Every member that is on the air answers the awaited controls (op ids >= 9000, the commits)
/// it received since the last call, as the player does; `upto` remembers where each stopped.
fn answer_commits(w: &mut World, upto: &mut [usize], muted: u8) {
    use splanc_mesh::gateway::{ReplyMsg, Status};
    for i in 1..w.nodes.len() {
        if !w.air.0.borrow().st[i].online || muted & (1 << i) != 0 {
            continue;
        }
        let cs = w.nodes[i].controls();
        for (_, origin, op, _) in &cs[upto[i]..] {
            if *op >= 9_000 {
                let _ = w.nodes[i].stack.reply(*origin, &ReplyMsg { op_id: *op, status: Status::Ok, arm: 23, code: 0 });
            }
        }
        upto[i] = cs.len();
    }
}

/// Members report their status (as the firmware does every 10 s), so the gateway lists them.
fn report_status(w: &mut World, i: usize) {
    use splanc_mesh::gateway::StatusMsg;
    w.nodes[i].stack.set_status(StatusMsg { firmware: 9, fps: 60, heap_free: 50_000, sync: 2, ..StatusMsg::default() });
}

/// The slow-radio mesh of [`slow_gateway_mesh`], every member listed at the gateway.
fn listed_mesh(seed: u64) -> World {
    let mut w = slow_gateway_mesh(seed);
    for i in 1..3 {
        report_status(&mut w, i);
    }
    w.run_until(5_000, |w| (1..3).all(|i| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(i)))).expect("listed");
    w
}

/// One finished awaited control: sent and finished (global µs), complete, per-member status.
#[derive(Debug)]
struct Done {
    op: u32,
    sent: i64,
    took_ms: i64,
    complete: bool,
    status: Vec<(NodeId, splanc_mesh::gateway::Status)>,
}

#[derive(Default)]
struct Run {
    batches: u32,
    busy: u32,
    done: Vec<Done>,
    sent: Vec<(u32, i64)>,
}

/// Drive the gateway as the app does: two sliders dragged at `hz` through the gateway's relay
/// path (live moves) and a committed value (awaited, 2 s timeout) every `commit_ms`, for
/// `secs`, members answering the commits (but those in the `muted` bitmask); `at(w, ms)` runs
/// once per batch (the test's events: a member leaving, losing power, coming back).
fn drive(w: &mut World, hz: u32, secs: u32, commit_ms: i64, upto: &mut [usize], muted: &std::cell::Cell<u8>, at: impl FnMut(&mut World, i64)) -> Run {
    drive_via(w, hz, secs, commit_ms, upto, muted, true, at)
}

/// [`drive`]; `relay` false: main's relay path before ctrldrop C9 (each batch its own control).
#[allow(clippy::too_many_arguments)]
fn drive_via(w: &mut World, hz: u32, secs: u32, commit_ms: i64, upto: &mut [usize], muted: &std::cell::Cell<u8>, relay: bool, mut at: impl FnMut(&mut World, i64)) -> Run {
    // `Done::sent` and `at`'s ms are from here.
    let start = w.now();
    let mut r = Run::default();
    let period_us = 1_000_000 / hz as i64;
    let mut next = start;
    let mut next_commit = start + commit_ms * 1_000;
    let mut op = 9_000u32;
    for i in 0..hz * secs {
        at(w, (w.now() - start) / 1_000);
        let slot = 1 + (i % 2);
        let inner = set_uniforms_msg(&[(slot, i as f32 / 100.0)], false, i + 1);
        let t = w.local(GW);
        r.batches += 1;
        let sent = if relay {
            w.nodes[GW].stack.relay_control(t, CONN, 5_000 + i, Targets::All, &inner).map(|_| ())
        } else {
            w.nodes[GW].stack.send_control(t, CONN, 5_000 + i, Targets::All, &inner).map(|_| ())
        };
        match sent {
            Ok(()) | Err(SendError::NoRecipients) => {}
            Err(SendError::QueueFull | SendError::Counter) => r.busy += 1,
            Err(e) => panic!("batch {i}: {e:?}"),
        }
        if w.now() >= next_commit {
            next_commit += commit_ms * 1_000;
            op += 1;
            let c = set_uniforms_msg(&[(1, 0.25), (2, 0.75)], true, 0);
            let t = w.local(GW);
            r.batches += 1;
            match w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &c, 23, 2_000_000) {
                Ok(_) => r.sent.push((op, w.now() - start)),
                Err(SendError::QueueFull | SendError::Counter) => r.busy += 1,
                Err(e) => panic!("commit {op}: {e:?}"),
            }
        }
        next += period_us;
        let wait = ((next - w.now()) / 1_000).max(1);
        for _ in 0..wait {
            w.run_ms(1);
            answer_commits(w, upto, muted.get());
            while let Some(d) = w.nodes[GW].stack.fanout.take_done() {
                let sent = r.sent.iter().find(|s| s.0 == d.op_id).map_or(0, |s| s.1);
                r.done.push(Done {
                    op: d.op_id,
                    sent,
                    took_ms: (w.now() - start - sent) / 1_000,
                    complete: d.complete,
                    status: (0..d.n).map(|k| (d.nodes[k], d.status[k])).collect(),
                });
            }
        }
    }
    r
}

fn status_of(d: &Done, node: NodeId) -> Option<splanc_mesh::gateway::Status> {
    d.status.iter().find(|s| s.0 == node).map(|s| s.1)
}

/// ctrldrop C11 (the owner's field report, seed 4018): a member goes silent without a word (a
/// power cut) while the app drags two sliders at 60 Hz through the gateway and commits every
/// second. No batch is ever refused BUSY; every commit's result tells the truth (the silent
/// member missed it); and after SILENT_MISSES timeouts the gateway stops holding an operation
/// slot for the silent member for the whole 2 s timeout: commits finish on the others' answers.
#[test]
fn a_60hz_drag_while_a_member_goes_silent_is_never_refused() {
    use splanc_mesh::gateway::{Status, SILENT_MISSES};
    const CUT_US: i64 = 3_000_000;
    let cut = |w: &mut World, ms: i64| {
        if ms >= CUT_US / 1_000 && w.air.0.borrow().st[2].online {
            w.power_off(2);
        }
    };
    let muted = std::cell::Cell::new(0);
    // Main's relay path (before C9): the same drag is refused.
    let mut w = listed_mesh(43);
    let mut upto = vec![0usize; 3];
    let main = drive_via(&mut w, 60, 12, 1_000, &mut upto, &muted, false, cut);
    eprintln!("silent member, main's relay path: {} batches, {} BUSY", main.batches, main.busy);
    assert!(main.busy > 0, "the scenario must overrun the outbox on main's path");

    let mut w = listed_mesh(43);
    let mut upto = vec![0usize; 3];
    let r = drive(&mut w, 60, 12, 1_000, &mut upto, &muted, cut);
    let gw = &w.nodes[GW].stack;
    for d in &r.done {
        eprintln!("commit {} sent +{} ms took {} ms complete={} {:?}", d.op, d.sent / 1_000, d.took_ms, d.complete, d.status);
    }
    eprintln!(
        "silent member: {} batches, {} BUSY, {} commits finished, evicted={} timed_out={} silent={} settled_away={}",
        r.batches,
        r.busy,
        r.done.len(),
        gw.fanout.stats.evicted,
        gw.fanout.stats.timed_out,
        gw.fanout.stats.silent,
        gw.fanout.stats.settled_away
    );
    assert_eq!(r.busy, 0, "no batch or commit refused BUSY");
    assert!(gw.fanout.is_away(id(2)), "the silent member is counted away");
    assert_eq!(gw.fanout.stats.evicted, 0, "no operation finished early for want of a slot");
    // Before the cut: complete. After: never claimed complete, the silent member reported missing.
    for d in r.done.iter().filter(|d| d.sent + 100_000 < CUT_US) {
        assert!(d.complete, "{d:?}");
    }
    let after: Vec<&Done> = r.done.iter().filter(|d| d.sent > CUT_US).collect();
    assert!(after.len() >= 6, "{} commits after the cut", after.len());
    for d in &after {
        assert!(!d.complete, "{d:?}");
        assert_eq!(status_of(d, id(2)), Some(Status::Missing), "{d:?}");
        assert_eq!(status_of(d, id(1)), Some(Status::Ok), "{d:?}");
    }
    // Exactly SILENT_MISSES commits waited out the timeout (the bounded detection); the one in
    // flight then finished as the member was counted away; every later one on member 1's answer.
    let slow = after.iter().filter(|d| d.took_ms >= 1_900).count();
    assert_eq!(slow, SILENT_MISSES as usize, "commits that waited the full timeout");
    let fast = after.iter().filter(|d| d.took_ms < 300).count();
    assert!(fast + 1 >= after.len() - slow && fast >= 4, "{fast} of {} commits settled at once", after.len());
}

/// ctrldrop C11: a member that is about to update says so first (the OTA handoff): the
/// gateway stops waiting for it at once, including the commit already waiting for it; the
/// commits that follow report it missing at once (not complete), the drag is never refused.
#[test]
fn an_announced_leave_is_excluded_at_once() {
    use splanc_mesh::gateway::Status;
    let mut w = listed_mesh(44);
    let mut upto = vec![0usize; 3];
    let muted = std::cell::Cell::new(0u8);
    let mut left_at = 0;
    let r = drive(&mut w, 60, 6, 1_000, &mut upto, &muted, |w, ms| {
        // Member 2 stops answering (its update is starting: the app's ota_begin), says it is
        // leaving 300 ms later, and is gone 400 ms after that (the handoff's restart).
        if ms >= 2_100 {
            muted.set(1 << 2);
        }
        if ms >= 2_400 && left_at == 0 {
            assert!(w.nodes[2].stack.announce_leaving());
            left_at = ms * 1_000;
        }
        if ms >= 2_800 && w.air.0.borrow().st[2].online {
            w.power_off(2);
        }
    });
    let gw = &w.nodes[GW].stack;
    for d in &r.done {
        eprintln!("commit {} sent +{} ms took {} ms complete={} {:?}", d.op, d.sent / 1_000, d.took_ms, d.complete, d.status);
    }
    eprintln!("announced leave: {} batches, {} BUSY, leaving={} settled_away={} timed_out={}", r.batches, r.busy, gw.fanout.stats.leaving, gw.fanout.stats.settled_away, gw.fanout.stats.timed_out);
    assert_eq!(r.busy, 0);
    assert_eq!(gw.fanout.stats.leaving, 1);
    assert_eq!(gw.fanout.stats.timed_out, 0, "nothing waited out its timeout");
    // The commit sent at ~2.0 s (member 2 not answering) finished when the note arrived.
    let pending = r.done.iter().find(|d| d.sent < left_at && d.sent + 2_000_000 > left_at && status_of(d, id(2)) == Some(Status::Missing)).expect("the commit waiting for member 2");
    assert!(!pending.complete);
    assert!(pending.sent + pending.took_ms * 1_000 - left_at < 200_000, "settled {} ms after the note", (pending.sent + pending.took_ms * 1_000 - left_at) / 1_000);
    for d in r.done.iter().filter(|d| d.sent > left_at) {
        assert!(!d.complete && d.took_ms < 300, "{d:?}");
        assert_eq!((status_of(d, id(1)), status_of(d, id(2))), (Some(Status::Ok), Some(Status::Missing)), "{d:?}");
    }
}

/// ctrldrop C11: a member back from its update (rebooted with its saved membership, heard
/// again) is waited for again: commits are complete again, its answer included.
#[test]
fn a_member_back_from_its_update_is_waited_for_again() {
    use splanc_mesh::gateway::Status;
    let mut w = listed_mesh(45);
    let mut upto = vec![0usize; 3];
    assert!(w.nodes[2].stack.announce_leaving());
    w.run_ms(300);
    w.power_off(2);
    w.run_ms(500);
    assert!(w.nodes[GW].stack.fanout.is_away(id(2)));
    let muted = std::cell::Cell::new(0u8);
    let r = drive(&mut w, 30, 3, 1_000, &mut upto, &muted, |_, _| {});
    assert!(!r.done.is_empty());
    assert!(r.done.iter().all(|d| !d.complete && status_of(d, id(2)) == Some(Status::Missing)));
    // Back: it reboots into the mesh it saved, re-syncs the session and reports its status.
    w.reboot(2);
    report_status(&mut w, 2);
    w.run_until(20_000, |w| w.nodes[2].synced(SESSION) && !w.nodes[GW].stack.fanout.is_away(id(2))).expect("back and heard");
    upto[2] = w.nodes[2].controls().len();
    let r = drive(&mut w, 30, 4, 1_000, &mut upto, &muted, |_, _| {});
    for d in &r.done {
        eprintln!("back: commit {} took {} ms complete={} {:?}", d.op, d.took_ms, d.complete, d.status);
    }
    assert!(r.done.len() >= 3);
    for d in &r.done {
        assert!(d.complete, "{d:?}");
        assert_eq!(status_of(d, id(2)), Some(Status::Ok));
    }
    assert_eq!(r.busy, 0);
}

/// What a member's player holds after applying its relayed set_uniforms in arrival order:
/// (each slot's current value, each slot's value in the last commit that carried it).
fn member_state(w: &World, i: usize) -> (std::collections::BTreeMap<u32, f32>, std::collections::BTreeMap<u32, f32>) {
    let (mut cur, mut committed) = (std::collections::BTreeMap::new(), std::collections::BTreeMap::new());
    for (_, _, _, inner) in w.nodes[i].controls() {
        let (vals, commit) = set_uniforms_values(&inner);
        for (slot, v) in vals {
            cur.insert(slot, v);
            if commit {
                committed.insert(slot, v);
            }
        }
    }
    (cur, committed)
}

/// Gateway 0, member 1 (b: next to it, a slow relay) and member 2 (c: the weak link). c hears
/// the gateway direct, and b's rebroadcast of everything ~30 ms later.
fn weak_member_mesh(seed: u64) -> World {
    let mut w = World::new(RadioModel::default(), seed);
    for i in 0..3 {
        let mut p = Placement::at(i as f64 * 3.0, 0.0);
        if i == 1 {
            p.tx_latency_us = 30_000;
        }
        w.add(id(i), p);
    }
    let all: Vec<usize> = (0..3).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).expect("synced");
    // A session in use: every member has applied a control.
    gw_send(&mut w, 1, &set_uniforms_msg(&[(9, 1.0)], true, 0));
    w.run_ms(500);
    for m in 1..3 {
        assert_eq!(w.nodes[m].controls().len(), 1, "member {m} got the first control");
    }
    w
}

/// Send `inner` from the gateway: a commit awaited (as the app sends it), anything else
/// through the relay path (a live move is staged and goes at once on an idle radio).
fn gw_send(w: &mut World, op: u32, inner: &[u8]) {
    let t = w.local(GW);
    if set_uniforms_values(inner).1 {
        w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, inner, 23, 2_000_000).expect("commit sent");
    } else {
        w.nodes[GW].stack.relay_control(t, CONN, op, Targets::All, inner).expect("move sent");
    }
}

/// One out-of-order delivery: the gateway's `x` misses c direct (b gets it), `y` follows and
/// reaches c direct, then c gets `x` from b's rebroadcast. Returns c's (current, committed).
fn late_x_after_y(seed: u64, x: &[u8], y: &[u8], then: Option<&[u8]>) -> (World, (std::collections::BTreeMap<u32, f32>, std::collections::BTreeMap<u32, f32>)) {
    let mut w = weak_member_mesh(seed);
    let c = 2;
    let had = w.nodes[c].controls().len();
    w.air.link_loss_oneway(GW, c, 1.0);
    gw_send(&mut w, 100, x);
    w.run_until(200, |w| w.nodes[1].controls().iter().any(|e| e.2 == 100)).expect("b got x");
    w.air.link_loss_oneway(GW, c, 0.0);
    gw_send(&mut w, 101, y);
    w.run_until(200, |w| w.nodes[c].controls().iter().any(|e| e.2 == 101)).expect("c got y direct");
    assert!(!w.nodes[c].controls().iter().any(|e| e.2 == 100), "the scenario needs x to reach c after y");
    w.run_ms(500);
    if let Some(z) = then {
        gw_send(&mut w, 102, z);
        w.run_ms(500);
    }
    assert!(w.nodes[c].controls().len() > had);
    let s = member_state(&w, c);
    (w, s)
}

/// ctrldrop C12: relayed controls are unacked broadcasts that members rebroadcast. A member
/// that missed commit X direct, then got the newer Y direct, refused X from the other
/// member's rebroadcast as stale (seq <= last): the commit was lost on that member. Now a
/// late, unseen command within the window is applied to what nothing newer superseded.
#[test]
fn a_commit_overtaken_by_a_newer_control_is_not_lost() {
    let s = |slot: u32, v: f32, commit: bool, seq: u32| set_uniforms_msg(&[(slot, v)], commit, seq);
    // A commit, then a live move of another slider.
    let (w, (cur, com)) = late_x_after_y(51, &s(3, 0.25, true, 0), &s(1, 0.5, false, 7), None);
    let st = &w.nodes[2].stack.sessions.stats;
    eprintln!("commit then live move elsewhere: c current {cur:?} committed {com:?}, accepted {} late {} stale {}", st.accepted, st.late, st.stale);
    assert_eq!(com.get(&3), Some(&0.25), "c keeps the commit");
    assert_eq!((cur.get(&3), cur.get(&1)), (Some(&0.25), Some(&0.5)));
    // A commit, then a commit of another slider.
    let (_, (cur, com)) = late_x_after_y(52, &s(3, 0.25, true, 0), &s(4, 0.75, true, 0), None);
    assert_eq!((com.get(&3), com.get(&4)), (Some(&0.25), Some(&0.75)), "both commits kept: {cur:?}");
    // A commit, then a new drag of the same slider, closed by its own commit (the app commits
    // every drag on release): the commit is kept, the drag's values end on top.
    let (_, (cur, com)) = late_x_after_y(53, &s(3, 0.25, true, 0), &s(3, 0.5, false, 8), Some(&s(3, 0.6, true, 0)));
    assert_eq!((cur.get(&3), com.get(&3)), (Some(&0.6), Some(&0.6)));
    // Ordering: a late commit never overwrites a newer commit of the same slot.
    let (w, (cur, com)) = late_x_after_y(54, &s(3, 0.25, true, 0), &s(3, 0.75, true, 0), None);
    eprintln!("commit then a newer commit of the same slot: c current {cur:?} committed {com:?}, late refused {}", w.nodes[2].stack.late_refused());
    assert_eq!((cur.get(&3), com.get(&3)), (Some(&0.75), Some(&0.75)), "the newer commit stands");
    // Two slots, one superseded: only the other is applied.
    let x = set_uniforms_msg(&[(3, 0.25), (5, 0.125)], true, 0);
    let (_, (cur, com)) = late_x_after_y(55, &x, &s(3, 0.75, true, 0), None);
    assert_eq!((cur.get(&3), cur.get(&5), com.get(&5)), (Some(&0.75), Some(&0.125), Some(&0.125)));
    // A late live move is still refused (latest wins; its drag's commit follows).
    let (w, (cur, _)) = late_x_after_y(56, &s(1, 0.25, false, 9), &s(1, 0.5, false, 10), None);
    assert_eq!(cur.get(&1), Some(&0.5));
    assert!(w.nodes[2].stack.sessions.stats.stale > 0 || w.nodes[2].stack.late_refused() > 0);
}

/// ctrldrop C12 under load: a 60 Hz drag of slider 1 with a commit of another slider (2..=5,
/// in turn) every 150 ms, over a 30 % lossy link to member c whose missed packets come from
/// member b's (slower) rebroadcast. Every member must end on the gateway's last commit of
/// each slider and the drag's final value.
#[test]
fn a_drag_with_interleaved_commits_over_a_lossy_link_loses_no_commit() {
    let mut w = weak_member_mesh(61);
    w.air.link_loss_oneway(GW, 2, 0.3);
    let mut last_commit = std::collections::BTreeMap::new();
    let (hz, secs) = (60u32, 8u32);
    let n = hz * secs;
    let mut next = w.now();
    let mut last_move = 0.0f32;
    for i in 0..n {
        last_move = i as f32 / n as f32;
        gw_send(&mut w, 5_000 + i, &set_uniforms_msg(&[(1, last_move)], false, i + 1));
        if i % 9 == 4 {
            let slot = 2 + (i / 9) % 4;
            let v = 10.0 + i as f32;
            last_commit.insert(slot, v);
            gw_send(&mut w, 50_000 + i, &set_uniforms_msg(&[(slot, v)], true, 0));
        }
        next += 1_000_000 / hz as i64;
        let wait = (next - w.now()) / 1_000;
        w.run_ms(wait.max(1));
    }
    // The release: slider 1's commit.
    last_commit.insert(1, last_move);
    gw_send(&mut w, 99_999, &set_uniforms_msg(&[(1, last_move)], true, 0));
    w.run_ms(2_000);
    let gs = &w.nodes[GW].stack;
    eprintln!("drag + {} commits: live sent {} coalesced {} dropped {}", last_commit.len(), gs.live_sent, gs.live_coalesced, gs.live_dropped());
    for m in 1..3 {
        let (cur, com) = member_state(&w, m);
        let st = &w.nodes[m].stack.sessions.stats;
        eprintln!("member {m}: accepted {} late {} stale {} late refused {}", st.accepted, st.late, st.stale, w.nodes[m].stack.late_refused());
        for (slot, v) in &last_commit {
            assert_eq!(com.get(slot), Some(v), "member {m} slot {slot}: committed {com:?}");
            assert_eq!(cur.get(slot), Some(v), "member {m} slot {slot}: current {cur:?}");
        }
    }
    assert!(w.nodes[2].stack.sessions.stats.late > 0, "the scenario must deliver some controls late");
}

// ---- BLE legs (docs/design/mesh-discovery-invite.md §4, §7) ----

/// A mesh of three on Wi-Fi (the gateway with the app's session), and a fresh lamp that no
/// member hears on Wi-Fi (another channel), in BLE range of b (strong) and a (weak).
fn ble_world(seed: u64) -> World {
    ble_world_of(4, seed)
}

/// [`ble_world`] in a room of `n` (the devices after the fourth stay off).
fn ble_world_of(n: usize, seed: u64) -> World {
    let mut w = room(n, seed);
    w.lasting_links();
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("members sync");
    for i in 0..3 {
        w.air.link(i, 3, None);
    }
    // Members report status, as the firmware does: the gateway's roster (who a share waits
    // for) holds members it hears only through others, the BLE one too.
    for (i, n) in w.nodes.iter_mut().enumerate() {
        n.stack.set_status(splanc_mesh::gateway::StatusMsg { firmware: 9, fps: 80, heap_free: 50_000 + i as u32, sync: 2, ..splanc_mesh::gateway::StatusMsg::default() });
    }
    w.ble.session = vec![true, false, false, false];
    w.ble_range(2, 3, -58);
    w.ble_range(1, 3, -76);
    w.nodes[3].stack.disco.hello = true;
    w.power_on(3, None);
    let t = w.local(3);
    w.nodes[3].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    w
}

/// The Bluetooth link of a lamp that just joined goes down 3 s after its first estimate of
/// mesh time (HITL, 2026-12-27: 32 ms off for a minute and "synced" to its neighbours). The
/// first packets left later than their stamps say. While the link is away the lamp claims no
/// more than it knows; back on a link it steps in at once instead of slewing for a minute.
#[test]
fn a_link_lost_right_after_joining_leaves_no_wrong_clock() {
    use splanc_mesh::meshtime::SyncState;
    let mut coarse = 0;
    for seed in 61..125 {
        let mut w = ble_world(seed);
        let t = w.local(GW);
        w.nodes[GW].stack.watch_nearby(t, true);
        w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
        let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
        w.ble.late = 0.7;
        let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
        let t = w.local(GW);
        w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        w.run_until(30_000, |w| is_member(w, 3)).expect("joined");
        w.run_until(20_000, |w| w.nodes[3].stack.time.peers.iter().flatten().any(|p| p.fit.len() >= 3)).expect("a first estimate");
        w.run_ms(3_000);
        w.ble_drop(3);
        w.ble.range.retain(|&r, _| r != (2, 3) && r != (1, 3));
        w.ble.late = 0.0;
        w.run_ms(1_000);
        for s in 0..45 {
            w.run_ms(1_000);
            let time = &w.nodes[3].stack.time;
            let off = skew_us(&w, 3).abs();
            assert!(off <= time.report_err_us(), "seed {seed}, {s} s without a link: {off} us off, claims {} us", time.report_err_us());
            if off > 5_000 {
                assert_ne!(time.state, SyncState::Synced, "seed {seed}, {s} s without a link: synced, {off} us off");
            }
        }
        let off = skew_us(&w, 3).abs();
        coarse += (off > 5_000) as u32;
        w.ble_range(2, 3, -58);
        w.run_until(20_000, |w| w.ble_linked(2, 3)).expect("a link again");
        w.run_ms(10_000);
        let after = skew_us(&w, 3).abs();
        eprintln!("seed {seed}: {off} us off without a link, {after} us 10 s after the next");
        assert!(after < 5_000, "seed {seed}: {after} us off 10 s after the link is back");
        w.run_until(20_000, |w| w.nodes[3].stack.time.state == SyncState::Synced).expect("synced, confirmed");
        assert!(skew_us(&w, 3).abs() < 5_000);
    }
    assert!(coarse >= 8, "the scenario must leave some first estimates coarse: {coarse} of 64");
}

/// However many connection events in a row a packet misses, and at a longer interval too, what a
/// lamp states once it has heard another holds: while its link is up and after.
#[test]
fn what_a_lamp_states_holds_however_late_the_packets_are() {
    use splanc_mesh::meshtime::SyncReport;
    // Each setting: the first 24 seeds and those that once failed in it. MESHSIM_SEEDS: more, by
    // hand.
    let more = std::env::var("MESHSIM_SEEDS").map_or(24, |v| v.parse().unwrap());
    let mut bad = Vec::new();
    let settings: [(i64, _, _, &[u64]); 6] = [
        (50_000, 1, 0.5, &[41, 160, 364, 819]),
        (50_000, 2, 0.5, &[95]),
        (50_000, 4, 0.5, &[213]),
        (50_000, 8, 0.7, &[407, 689]),
        (100_000, 1, 0.5, &[419]),
        (100_000, 4, 0.3, &[40, 63]),
    ];
    for (interval_us, most, late, failed) in settings {
        let (mut worst, mut kept, mut dropped) = (0, 0, 0);
        for seed in (0..more).chain(failed.iter().copied().filter(|&s| s >= more)) {
            let mut w = ble_world(seed);
            (w.ble.interval_us, w.ble.late_most) = (interval_us, most);
            let t = w.local(GW);
            w.nodes[GW].stack.watch_nearby(t, true);
            w.run_until(30_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
            let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
            w.ble.late = late;
            let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
            let t = w.local(GW);
            w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
            w.run_until(60_000, |w| is_member(w, 3)).expect("joined");
            let mut heard = false;
            for k in 0..500 {
                if k == 150 {
                    w.ble_drop(3);
                    w.ble.range.retain(|&r, _| r != (2, 3) && r != (1, 3));
                }
                w.run_ms(100);
                let time = &w.nodes[3].stack.time;
                heard |= time.peers.iter().any(|p| p.is_some());
                if !heard {
                    continue;
                }
                let (off, says) = (skew_us(&w, 3).abs(), time.report_err_us());
                worst = worst.max(off);
                let synced = time.report_last() == SyncReport::Synced;
                if off > says || synced && off >= 5_000 {
                    bad.push((interval_us / 1000, most, seed, k, off, says, synced));
                    break;
                }
            }
            for n in &w.nodes {
                let c = n.stack.node.backhaul.ble.stats.confirmed;
                (kept, dropped) = (kept + c[0] + c[1], dropped + c[2]);
            }
        }
        eprintln!("{} ms, up to {most} events missed: at most {worst} us off, {kept} beacons confirmed within an interval, {dropped} later", interval_us / 1000);
    }
    assert!(bad.is_empty(), "{} runs (interval ms, events, seed, tenth, off, states, synced): {:?}", bad.len(), &bad[..bad.len().min(12)]);
}

/// A synced lamp that is off and slewing back loses all its neighbours: it still says how far off
/// it is, instead of the small error it had among them.
#[test]
fn a_lamp_that_is_off_says_so_when_it_loses_the_others() {
    const UTC0: i64 = 1_795_600_000_000_000;
    for off_us in [45_000i64, -45_000, 20_000] {
        let mut w = clock_room(97, UTC0);
        let t = w.local(3);
        assert!(w.nodes[3].stack.time.inject_step(t, off_us));
        w.run_ms(3_000);
        for i in 0..3 {
            w.air.link(i, 3, None);
        }
        for s in 0..60 {
            w.run_ms(1_000);
            let off = skew_us(&w, 3).abs();
            let says = w.nodes[3].stack.time.report_err_us();
            assert!(off > 10_000, "still off: {off} us");
            assert!(off <= says && says < 100_000, "{s} s alone: {off} us off, says {says} us");
        }
    }
}

/// Two halves of one mesh ran apart for so long that their times differ by seconds, and meet:
/// all lamps end up on one time, those that move do so once, and nobody's clock on the wall
/// (what schedules run by) moves along, not even until the gateway's next record.
#[test]
fn halves_that_meet_share_one_time_and_no_wall_clock_jumps() {
    use splanc_mesh::stack::EpochSource;
    const UTC0: i64 = 1_795_600_000_000_000;
    const N: usize = 4;
    for ahead_s in [20i64, -20] {
        let mut w = room(N, 91);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2, 3], &c, 150, 20_000);
        w.run_ms(15_000);
        w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 15_000).expect("session");
        let epoch = w.nodes[GW].stack.time.mesh_us(w.local(GW)) + 1_000_000;
        w.nodes[GW].stack.originate_epoch(EpochSource::Console, Some(epoch)).expect("epoch");
        for _ in 0..50 {
            feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
            w.run_ms(200);
        }
        let across = [(0, 2), (0, 3), (1, 2), (1, 3)];
        for (i, j) in across {
            w.air.link(i, j, None);
        }
        w.run_ms(5_000); // past PEER_STALE_US
        for i in [2, 3] {
            let t = w.local(i);
            assert!(w.nodes[i].stack.time.inject_step(t, ahead_s * 1_000_000));
        }
        w.run_ms(20_000);
        assert!((skew_us(&w, 2) - ahead_s * 1_000_000).abs() < 5_000, "two times: {}", skew_us(&w, 2));
        for (i, j) in across {
            w.air.link(i, j, Some(0.0));
        }
        let steps: Vec<u32> = (0..N).map(|i| w.nodes[i].stack.time.stats.steps).collect();
        let mut worst = 0;
        for _ in 0..600 {
            feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
            w.run_ms(50);
            for i in 0..N {
                let t = w.local(i);
                let wall = t + w.nodes[i].stack.wall_map(t).expect("a record").0;
                worst = worst.max((wall - (UTC0 + w.now() + 3_000)).abs());
            }
        }
        let moved: Vec<u32> = (0..N).map(|i| w.nodes[i].stack.time.stats.steps - steps[i]).collect();
        eprintln!("halves {ahead_s} s apart: steps {moved:?}, wall clocks at most {worst} us off");
        for i in 1..N {
            assert!(skew_us(&w, i).abs() < 1_000, "{i}: {} us", skew_us(&w, i));
        }
        assert_eq!(moved, if ahead_s > 0 { [1, 1, 0, 0] } else { [0, 0, 1, 1] });
        assert!(worst < 20_000, "a wall clock went along: {worst} us");
    }
}

/// Four lamps, an admin's session on [`GW`], a show epoch, and a clock all of them have.
fn clock_room(seed: u64, utc0: i64) -> World {
    use splanc_mesh::stack::EpochSource;
    let mut w = room(4, seed);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2, 3], &c, 150, 20_000);
    w.run_ms(15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 15_000).expect("session");
    let epoch = w.nodes[GW].stack.time.mesh_us(w.local(GW)) + 1_000_000;
    w.nodes[GW].stack.originate_epoch(EpochSource::Console, Some(epoch)).expect("epoch");
    for _ in 0..50 {
        feed_wall(&mut w, GW, &[1, 2, 3], utc0);
        w.run_ms(200);
    }
    w
}

/// The user sets the clock `set_us` on and another time zone, on the gateway's app. Every lamp
/// has both within 3 s ([`splanc_mesh::wallclock::MIN_GAP_US`] and the way there), and keeps them
/// for the next `ms`; at no moment does one show a time that is neither the old nor the new one.
/// Returns the slowest lamp's, ms.
fn set_clock_reaches_all(w: &mut World, utc0: i64, set_us: i64, ms: i64) -> i64 {
    use splanc_mesh::wallclock::{LocalWall, Zone};
    let zone = Zone::new(b"JST-9", b"Asia/Tokyo").unwrap();
    let t0 = w.now();
    let mut slowest = 0;
    while w.now() - t0 < ms * 1_000 {
        feed_wall(w, GW, &[1, 2, 3], utc0 + set_us);
        let t = w.local(GW);
        let unix = utc0 + set_us + w.now() + 3_000;
        w.nodes[GW].stack.set_local_wall(Some(LocalWall { unix_us: unix, at_us: t, err_us: 5_000, source: 3 }), zone);
        w.run_ms(20);
        let since = (w.now() - t0) / 1_000;
        for i in 0..4 {
            let t = w.local(i);
            let off = t + w.nodes[i].stack.wall_map(t).expect("a record").0 - (utc0 + w.now() + 3_000);
            let (new, old) = ((off - set_us).abs() < 60_000, off.abs() < 60_000);
            assert!(new || old, "{i}, {since} ms on: {off} us, neither the old clock nor the new one");
            if !new || w.nodes[i].stack.wall.rec.unwrap().zone != zone {
                assert!(since < 3_000, "{i}: {since} ms on not the clock or the zone that was set ({off} us)");
                slowest = slowest.max(since);
            }
        }
    }
    slowest
}

/// One lamp is 45 ms off and slews back, which takes a minute and a half. A clock and a zone the
/// user sets meanwhile reach every lamp all the same (on boards the members kept the old ones
/// for 70 s).
#[test]
fn a_clock_set_while_one_lamp_is_off_reaches_all() {
    const UTC0: i64 = 1_795_600_000_000_000;
    for set_us in [400_000, 3_600_000_000, -7_200_000_000] {
        let mut w = clock_room(92, UTC0);
        let t = w.local(3);
        assert!(w.nodes[3].stack.time.inject_step(t, 45_000));
        w.run_ms(3_000);
        let ms = set_clock_reaches_all(&mut w, UTC0, set_us, 10_000);
        assert!(skew_us(&w, 3) > 20_000, "still slewing: {} us", skew_us(&w, 3));
        assert!(w.nodes[1].stack.time.gap_us() > 20_000, "and the others see it");
        eprintln!("clock set by {set_us} us with one lamp 45 ms off: {ms} ms");
    }
}

/// The same while two halves whose times are 20 s apart meet: before a lamp of the other half is
/// heard at all, before it is settled who gives way, and after.
#[test]
fn a_clock_set_while_two_groups_meet_reaches_all() {
    const UTC0: i64 = 1_795_600_000_000_000;
    let across = [(0, 2), (0, 3), (1, 2), (1, 3)];
    for (k, ahead_s) in [20i64, -20].into_iter().enumerate() {
        for (n, wait_ms) in [0i64, 300, 1_000, 3_000, 7_000, 12_000].into_iter().enumerate() {
            let mut w = clock_room(120 + (10 * k + n) as u64, UTC0);
            for (i, j) in across {
                w.air.link(i, j, None);
            }
            w.run_ms(5_000);
            for i in [2, 3] {
                let t = w.local(i);
                assert!(w.nodes[i].stack.time.inject_step(t, ahead_s * 1_000_000));
            }
            for _ in 0..50 {
                feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
                w.run_ms(200);
            }
            for (i, j) in across {
                w.air.link(i, j, Some(0.0));
            }
            for _ in 0..wait_ms / 20 {
                feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
                w.run_ms(20);
            }
            let set_us = if n % 2 == 0 { 3_600_000_000 } else { -600_000_000 };
            let ms = set_clock_reaches_all(&mut w, UTC0, set_us, 25_000);
            eprintln!("clock set {wait_ms} ms after halves {ahead_s} s apart met: {ms} ms");
            for i in 1..4 {
                assert!(skew_us(&w, i).abs() < 1_000, "{i}: {} us", skew_us(&w, i));
            }
        }
    }
}

/// Lamps with firmware up to 1.19 among new ones, on either end of the clock record: the time
/// and the zone the user sets reach all of them, and the longest record still fits a packet.
#[test]
fn a_clock_set_reaches_old_and_new_firmware() {
    use splanc_mesh::{admin, wallclock::RECORD_MAX};
    const UTC0: i64 = 1_795_600_000_000_000;
    for old in [&[0usize][..], &[1, 3], &[1, 2, 3], &[0, 2]] {
        let mut w = clock_room(140, UTC0);
        assert!(admin::recipients_per_packet(w.nodes[GW].stack.node.max_payload(), RECORD_MAX) >= 1);
        for &i in old {
            w.nodes[i].stack.wall.v1 = true;
        }
        w.run_ms(2_000);
        for (k, set_us) in [3_600_000_000i64, -86_400_000_000].into_iter().enumerate() {
            let ms = set_clock_reaches_all(&mut w, UTC0, set_us, 10_000);
            eprintln!("1.19 on {old:?}, set {k}: {ms} ms");
            for _ in 0..40 {
                feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
                w.run_ms(200);
            }
        }
    }
}

/// The user opens the app and sets the clock at once, while the lamps are still coming into its
/// session: each has it within 3 s of that, not with the refresh half a minute later.
#[test]
fn a_clock_set_right_after_opening_the_app_reaches_all() {
    const UTC0: i64 = 1_795_600_000_000_000;
    let mut w = clock_room(141, UTC0);
    w.nodes[GW].stack.connection_changed(0);
    for i in 0..4 {
        w.nodes[i].stack.wall.clear();
    }
    w.run_ms(5_000);
    let g = w.grant(GW, SESSION + 1);
    let t = w.local(GW);
    w.nodes[GW].stack.unlock(t, 0, &g, None).expect("grant");
    let mut since = [None; 4];
    let mut slowest = 0;
    for _ in 0..1_000 {
        feed_wall(&mut w, GW, &[1, 2, 3], UTC0);
        w.run_ms(20);
        for i in 1..4 {
            if since[i].is_none() && w.nodes[i].synced(SESSION + 1) {
                since[i] = Some(w.now());
            }
            if let (Some(t), None) = (since[i], w.nodes[i].stack.wall.rec) {
                let ms = (w.now() - t) / 1_000;
                assert!(ms < 3_000, "{i}: in the session for {ms} ms without a clock");
                slowest = slowest.max(ms);
            }
        }
    }
    assert!((1..4).all(|i| w.nodes[i].stack.wall.rec.is_some()));
    eprintln!("the clock came at most {slowest} ms after a lamp joined the session");
}

/// The longest zone a lamp takes, 64 bytes and a 64-byte name, reaches every lamp in one packet:
/// over Wi-Fi, over the Bluetooth link between two lamps, and with 1.19 lamps on Wi-Fi (they have
/// no such link; their frames, 250 bytes, and what a packet carries, 192, are ours).
#[test]
fn the_longest_zone_reaches_all_over_both_paths() {
    use splanc_mesh::wallclock::{LocalWall, Zone, RECORD_MAX};
    use splanc_mesh::{admin, wallclock};
    let zone = Zone::new(b"<ABCDEF>-11:59:59<GHIJKL>-12:59:59,M10.1.0/02:59:59,M4.1.0/03:59", &[b'N'; 64]).unwrap();
    for old in [false, true] {
        let mut w = ble_world(142);
        let c = creds(&w);
        w.ble.range.clear();
        let t = w.local(3);
        w.nodes[3].stack.provision(t, &c, ProvisionSource::Invited);
        w.ble_range(2, 3, -58);
        w.run_until(30_000, |w| w.ble_linked(2, 3)).expect("a link");
        w.nodes[1].stack.wall.v1 = old;
        w.run_until(30_000, |w| w.nodes[3].synced(SESSION)).expect("lamp 3 in the session");
        let room = w.nodes[GW].stack.node.max_payload();
        assert_eq!(room, 192, "as in 1.19.5 and 1.19.6: their framing is the same");
        assert!(admin::COMMAND_HEADER + admin::ENTRY_LEN + RECORD_MAX <= room && RECORD_MAX - wallclock::LATER == 150);
        for _ in 0..250 {
            let t = w.local(GW);
            let unix = 1_795_600_000_000_000 + w.now();
            w.nodes[GW].stack.set_local_wall(Some(LocalWall { unix_us: unix, at_us: t, err_us: 5_000, source: 3 }), zone);
            w.run_ms(20);
        }
        assert!(w.ble_linked(2, 3), "lamp 3 hears the others over Bluetooth only");
        for i in 0..4 {
            assert_eq!(w.nodes[i].stack.wall.rec.map(|r| r.zone), Some(zone), "{i}");
        }
    }
}

/// The lamps' own clocks: what each has besides the mesh's (offset to the true time, error,
/// source), and what was picked on it. A lamp that follows a picked time uses no other.
struct Clocks {
    own: [Option<(i64, i64, u8)>; 4],
    picked: [i64; 4],
    /// The picked time each lamp's clock runs on, also once it is automatic again and until an
    /// automatic one comes (offset, source).
    on: std::cell::Cell<[Option<(i64, u8)>; 4]>,
}

const TRUE0: i64 = 1_795_600_000_000_000;
const HOUR: i64 = 3_600_000_000;

impl Clocks {
    fn run(&self, w: &mut World, ms: i64) {
        use splanc_mesh::wallclock::{By, LocalWall, LEFT_US, SOURCE_MESH};
        for _ in 0..ms / 20 {
            for i in 0..4 {
                let (t, now) = (w.local(i), w.now());
                let s = &mut w.nodes[i].stack;
                let mesh = s.wall_map(t).map(|(wml, _, err)| LocalWall { unix_us: t + wml, at_us: t, err_us: err, source: SOURCE_MESH });
                let at = |(off, err_us, source): (i64, i64, u8)| LocalWall { unix_us: TRUE0 + now + off, at_us: t, err_us, source };
                let l = match (s.wall.time.by, s.wall.picked_here()) {
                    (By::Picked, true) => Some(at((self.picked[i], 20_000, 3))),
                    (By::Picked, false) => mesh,
                    _ => {
                        let auto = self.own[i].map(at).or(mesh.filter(|m| m.err_us < LEFT_US.into()));
                        auto.or(self.on.get()[i].map(|(off, src)| at((off, LEFT_US.into(), src)))).or(mesh)
                    }
                };
                let mut on = self.on.get();
                on[i] = match (s.wall.time.by, l) {
                    (By::Picked, Some(l)) => Some((l.unix_us - TRUE0 - now, l.source)),
                    (_, Some(l)) if l.err_us >= LEFT_US.into() => on[i],
                    _ => None,
                };
                self.on.set(on);
                let z = s.wall.rec.map_or(s.wall.zone, |r| r.zone);
                s.set_local_wall(l, z);
                s.wall_follow_pick(t);
            }
            w.run_ms(20);
        }
    }

    /// The user's phone, on lamp `i`.
    fn pick(&mut self, w: &mut World, i: usize, off: Option<i64>, zone: Option<&str>) {
        use splanc_mesh::wallclock::{By, Zone};
        if let Some(o) = off {
            self.picked[i] = o;
        }
        let me = w.nodes[i].stack.me();
        w.nodes[i].stack.wall.decide(me, off.map(|_| By::Picked), zone.map(|z| Zone::new(z.as_bytes(), b"").unwrap()));
    }

    /// Every lamp in `who` shows the true time plus `off`, in `zone`.
    fn show(&self, w: &World, who: &[usize], off: i64, zone: &str) -> Result<(), String> {
        for &i in who {
            let (t, s) = (w.local(i), &w.nodes[i].stack);
            let Some(m) = s.wall_map(t) else { return Err(format!("{i} has no clock")) };
            let is = t + m.0 - (TRUE0 + w.now());
            let z = s.wall.rec.unwrap().zone;
            if (is - off).abs() > 60_000 || z.rule() != zone.as_bytes() {
                return Err(format!("{i}: {} s in {:?}, not {} s in {zone:?}", is / 1_000_000, core::str::from_utf8(z.rule()), off / 1_000_000));
            }
        }
        Ok(())
    }

    /// ... within 3 s, and still a minute later.
    fn settle(&self, w: &mut World, who: &[usize], off: i64, zone: &str, what: &str) {
        let mut ms = 0;
        while let Err(e) = self.show(w, who, off, zone) {
            assert!(ms < 3_000, "{what}: {ms} ms on, {e}");
            self.run(w, 20);
            ms += 20;
        }
        self.run(w, 5_000);
        // Settled for good: nobody goes on telling the others, and no lamp changes its mind.
        let state = |w: &World| who.iter().map(|&i| &w.nodes[i].stack.wall).map(|c| (c.told, c.stats.sent, c.time, c.place)).collect::<Vec<_>>();
        let before = state(w);
        for _ in 0..55 {
            self.run(w, 1_000);
            self.show(w, who, off, zone).unwrap_or_else(|e| panic!("{what}: later, {e}"));
        }
        let after = state(w);
        let old = w.nodes.iter().any(|n| n.stack.wall.v1);
        let count = |f: fn(&(u32, u32, splanc_mesh::wallclock::Decision, splanc_mesh::wallclock::Decision)) -> u32| after.iter().map(f).sum::<u32>() - before.iter().map(f).sum::<u32>();
        let (told, sent) = (count(|s| s.0), count(|s| s.1));
        eprintln!("{what}: {ms} ms; in the 55 s from 5 s on: {told} told, {sent} records");
        assert!(before.iter().zip(&after).all(|(b, a)| (b.2, b.3) == (a.2, a.3)), "{what}: choices still change");
        // (An old gateway can't learn it: each of its records is answered, and no more than that.)
        assert!(old || told == 0, "{what}: still {told} told");
        assert!(told <= 3 * 28 && sent <= 2 * 28, "{what}: {told} told, {sent} records in 55 s");
    }
}

const ALL: [usize; 4] = [0, 1, 2, 3];
const SESSION_B: u32 = SESSION + 1;

/// Lamp 0 has the internet's time and an app's session, lamp 1 a second phone's.
fn two_phones(seed: u64) -> (World, Clocks) {
    let mut w = clock_room(seed, TRUE0);
    w.nodes.iter_mut().for_each(|n| n.stack.wall.clear());
    let c = Clocks { own: [Some((0, 2_000, 1)), Some((0, 15_000, 3)), None, None], picked: [0; 4], on: Default::default() };
    c.run(&mut w, 5_000);
    w.unlock_and_sync(1, SESSION_B, &[0, 2, 3], 15_000).expect("a second session");
    c.run(&mut w, 5_000);
    c.show(&w, &ALL, 0, "").expect("the automatic time");
    (w, c)
}

/// A time and a zone the user picks win on every lamp, whichever lamp they are picked through,
/// also against the internet's time, whose stated error is smaller; the later pick wins; and
/// automatic time switched back on wins at once.
#[test]
fn what_the_user_picks_wins_until_the_next_pick() {
    let (mut w, mut c) = two_phones(150);
    c.pick(&mut w, 1, Some(HOUR), Some("JST-9"));
    c.settle(&mut w, &ALL, HOUR, "JST-9", "picked through lamp 1");
    c.pick(&mut w, 0, Some(-2 * HOUR), None);
    c.settle(&mut w, &ALL, -2 * HOUR, "JST-9", "then a time through lamp 0");
    c.pick(&mut w, 1, None, Some("EST5"));
    c.settle(&mut w, &ALL, -2 * HOUR, "EST5", "then a zone through lamp 1");
    c.pick(&mut w, 1, Some(-3 * HOUR), None);
    c.settle(&mut w, &ALL, -3 * HOUR, "EST5", "then the time an hour back");
    let me = w.nodes[1].stack.me();
    w.nodes[1].stack.wall.decide(me, Some(splanc_mesh::wallclock::By::Automatic), None);
    c.settle(&mut w, &ALL, 0, "EST5", "then automatic time through lamp 1");
}

/// Automatic again while no lamp has an automatic time (no internet): the picked one runs on, on
/// every lamp, and none takes it for an automatic one. The app's next sync then counts on all of
/// them, with its zone (HITL, 2026-12-28: the lamps had taken it from each other).
#[test]
fn automatic_again_without_any_automatic_time_waits_for_the_apps() {
    const PAIRS: [(usize, usize); 6] = [(1, 1), (3, 3), (0, 3), (3, 0), (1, 0), (0, 1)];
    // (184, 190, 214 and 256 ended on two times once: the lamp it was picked on had sent what it was
    // still running on as an automatic one.) MESHSIM_SEEDS: more of them, by hand.
    let more = std::env::var("MESHSIM_SEEDS").ok().map(|v| v.parse::<u64>().unwrap());
    let seeds: Vec<u64> = more.map_or((180..202).chain([214, 256]).collect(), |n| (184..184 + n).collect());
    let mut runs: Vec<_> = seeds.iter().map(|&s| (s, PAIRS[s as usize % 6], 0, None)).collect();
    // The other way round: picked on lamp 0, automatic on lamp 1, the app's sync through that.
    runs.extend((0..more.unwrap_or(6)).map(|s| (s, (0, 1), 1, None)));
    // A lamp restarts, before or after it is automatic again: the one it was picked on, or any.
    runs.extend((0..more.unwrap_or(12)).map(|s| {
        let pair = PAIRS[s as usize / 4 % 6];
        let lamp = if s / 24 % 2 == 0 { pair.0 } else { (pair.0 + 1 + s as usize / 48 % 3) % 4 };
        (s, pair, usize::from(pair.1 == 1), Some(Restart { lamp, power: s % 2 == 1, after: s / 2 % 2 == 1 }))
    }));
    let n = runs.len();
    let bad: Vec<_> = runs.into_iter().filter(|r| std::panic::catch_unwind(|| automatic_again(r.0, r.1, r.2, r.3)).is_err()).collect();
    eprintln!("automatic again: {} of {n} runs failed", bad.len());
    assert!(bad.is_empty(), "{} of {n} runs (seed, picked and automatic on, sync through, restart): {bad:?}", bad.len());
}

#[derive(Clone, Copy, Debug)]
struct Restart {
    lamp: usize,
    /// It lost power: what a soft reset carries over, its time among it, is gone.
    power: bool,
    /// After it is automatic again, not before.
    after: bool,
}

fn automatic_again(seed: u64, (picked, back): (usize, usize), sync: usize, restart: Option<Restart>) {
    use splanc_mesh::wallclock::{By, Decision, Zone, LEFT_US};
    let (mut w, mut c) = two_phones(seed);
    let what = format!("{seed}: picked on {picked}, automatic on {back}, {restart:?}");
    let restarts = |w: &mut World, c: &mut Clocks, after: bool| {
        let Some(r) = restart.filter(|r| r.after == after) else { return };
        let i = r.lamp;
        let (mut time, place, zone) = w.nodes[i].stack.wall.decided();
        w.reboot(i);
        if r.power {
            c.on.set(core::array::from_fn(|k| c.on.get()[k].filter(|_| k != i)));
            if time.by == By::Picked {
                time.by = By::Unstated;
            }
        }
        c.picked[i] = 2 * HOUR;
        let l = &mut w.nodes[i].stack.wall;
        l.zone = zone;
        l.load(time, place, zone);
        // (Its record comes with a gateway's next regular one.)
        c.run(w, splanc_mesh::wallclock::REFRESH_US / 1_000 + 5_000);
        if i < 2 {
            let others: Vec<usize> = ALL.into_iter().filter(|&k| k != i).collect();
            w.unlock_and_sync(i, SESSION + 2, &others, 15_000).expect("its app connects again");
        }
        c.settle(w, &ALL, 2 * HOUR, "JST-9", &format!("{what}: restarted"));
    };
    c.pick(&mut w, picked, Some(2 * HOUR), Some("JST-9"));
    c.own = [None; 4];
    c.settle(&mut w, &ALL, 2 * HOUR, "JST-9", &what);
    restarts(&mut w, &mut c, false);
    let s = &mut w.nodes[back].stack;
    let d = Decision { by: By::Automatic, stamp: Decision::next(&s.wall.time, &s.wall.place, s.me()) };
    s.wall.load(d, d, s.wall.rec.unwrap().zone);
    c.settle(&mut w, &ALL, 2 * HOUR, "JST-9", &format!("{what}: none yet"));
    restarts(&mut w, &mut c, true);
    for i in ALL {
        let l = &w.nodes[i].stack.wall;
        assert_eq!((l.time, l.place), (d, d), "{what}: {i} knows");
        let err = l.rec.unwrap().err_us;
        assert!(err >= LEFT_US, "{what}: {i} takes it for an automatic one, {err} us off at most");
    }
    c.own[sync] = Some((0, 27_000, 3));
    let wall = &mut w.nodes[sync].stack.wall;
    wall.zone = Zone::new(b"UTC0", b"").unwrap();
    wall.rec.as_mut().unwrap().zone = wall.zone;
    c.settle(&mut w, &ALL, 0, "UTC0", &format!("{what}: then the app's sync"));
}

/// A lamp without a session was set by hand more than once and is automatic again: a choice made
/// later through the gateway wins all the same, since the gateway has heard how far they counted.
#[test]
fn a_choice_counts_on_from_what_is_automatic_again() {
    use splanc_mesh::wallclock::By;
    let (mut w, mut c) = two_phones(171);
    let me = w.nodes[3].stack.me();
    for k in 1..4 {
        c.pick(&mut w, 3, Some(k * HOUR), Some("JST-9"));
        c.settle(&mut w, &ALL, k * HOUR, "JST-9", "by hand, on a lamp without a session");
    }
    w.nodes[3].stack.wall.decide(me, Some(By::Automatic), None);
    c.settle(&mut w, &ALL, 0, "JST-9", "automatic again");
    c.pick(&mut w, 0, Some(-HOUR), Some("EST5"));
    c.settle(&mut w, &ALL, -HOUR, "EST5", "then a choice through the gateway");
}

/// The same where the gateway was never told: that lamp was on its own when it was set.
#[test]
fn a_lamp_set_on_its_own_and_automatic_again_does_not_beat_the_next_choice() {
    use splanc_mesh::wallclock::{By, Decision};
    let (mut w, mut c) = two_phones(172);
    let me = u32::from(w.nodes[3].stack.me());
    w.nodes[3].stack.wall.time = Decision { by: By::Automatic, stamp: 9 << 16 | me };
    c.run(&mut w, 35_000); // the gateways' next regular records
    c.pick(&mut w, 0, Some(HOUR), Some("EST5"));
    c.settle(&mut w, &ALL, HOUR, "EST5", "then a choice through the gateway");
}

/// Whatever time was picked, a day or 70 years ahead or back, the next choice wins, through the
/// same lamp or another.
#[test]
fn the_later_of_two_picks_wins_whatever_time_it_sets() {
    const DAY: i64 = 24 * HOUR;
    for (k, off) in [DAY, 70 * 365 * DAY, -365 * DAY].into_iter().enumerate() {
        let (mut w, mut c) = two_phones(154 + k as u64);
        c.pick(&mut w, 1, Some(off), Some("JST-9"));
        c.settle(&mut w, &ALL, off, "JST-9", "far off");
        c.pick(&mut w, 1, Some(off - HOUR), None);
        c.settle(&mut w, &ALL, off - HOUR, "JST-9", "an hour back, same lamp");
        c.pick(&mut w, 0, Some(off - 2 * HOUR), Some("EST5"));
        c.settle(&mut w, &ALL, off - 2 * HOUR, "EST5", "another hour back, other lamp");
    }
}

/// Two picks through lamps that can't hear each other: nobody knows which was later. All end on
/// the same one once the lamps meet (the higher count, then the higher lamp id), and the next pick
/// wins over both.
#[test]
fn picks_made_apart_end_on_one() {
    for more in [false, true] {
        let (mut w, mut c) = two_phones(160 + more as u64);
        assert!(w.nodes[3].stack.me() > w.nodes[0].stack.me());
        w.power_off(3);
        c.pick(&mut w, 3, None, Some("JST-9"));
        c.run(&mut w, 1_000);
        c.pick(&mut w, 0, None, Some("EST5"));
        if more {
            c.pick(&mut w, 0, None, Some("EST5"));
        }
        c.settle(&mut w, &[0, 1, 2], 0, "EST5", "apart: lamp 0's");
        w.power_on(3, None);
        c.run(&mut w, 40_000);
        c.show(&w, &ALL, 0, if more { "EST5" } else { "JST-9" }).expect("met: one for all");
        c.pick(&mut w, 0, None, Some("CET-1"));
        c.settle(&mut w, &ALL, 0, "CET-1", "then the next one");
    }
}

/// Two phones pick at the same time, through two lamps, so with the same count: every lamp ends on
/// the one made on the lamp with the higher id, the time and the zone together, whichever was
/// first and whichever time is later.
#[test]
fn two_picks_at_once_end_on_the_higher_lamps() {
    for (first, a, b) in [(0, HOUR, 2 * HOUR), (1, HOUR, 2 * HOUR), (0, 2 * HOUR, HOUR), (1, 2 * HOUR, HOUR)] {
        let (mut w, mut c) = two_phones(151);
        assert!(w.nodes[1].stack.me() > w.nodes[0].stack.me());
        for i in [first, 1 - first] {
            let (off, zone) = [(a, "JST-9"), (b, "EST5")][i];
            c.pick(&mut w, i, Some(off), Some(zone));
        }
        c.settle(&mut w, &ALL, b, "EST5", "at once");
    }
}

/// A lamp was off, or out of reach, while the user chose again. It comes back with the older
/// choice, whose time is the later one: it takes the new one, and nobody takes its old one.
#[test]
fn a_lamp_that_comes_back_with_an_older_choice_takes_the_newer() {
    for gateway in [false, true] {
        let i = if gateway { 0 } else { 3 };
        let on: Vec<usize> = ALL.into_iter().filter(|&k| k != i).collect();
        let (mut w, mut c) = two_phones(162 + gateway as u64);
        c.pick(&mut w, i, Some(5 * HOUR), Some("JST-9"));
        // (Lamp 3 has no session of its own: it tells a gateway.)
        c.settle(&mut w, &ALL, 5 * HOUR, "JST-9", "the first choice");
        w.power_off(i);
        c.pick(&mut w, 1, Some(HOUR), Some("EST5"));
        c.settle(&mut w, &on, HOUR, "EST5", "while one is off");
        w.power_on(i, None);
        for _ in 0..60 {
            c.run(&mut w, 1_000);
            c.show(&w, &on, HOUR, "EST5").expect("the others keep the newer choice");
        }
        c.show(&w, &ALL, HOUR, "EST5").expect("and it has it too");
    }
}

/// Lamps with firmware up to 1.19 in the same mesh, which know nothing of choices: as members they
/// get the picked time, as gateway (own time, other zone) they don't take it from the new ones, and
/// those agree on the next choice too.
#[test]
fn old_firmware_does_not_undo_what_was_picked() {
    for old in [&[2usize][..], &[0], &[0, 2]] {
        let (mut w, mut c) = two_phones(164);
        for &i in old {
            w.nodes[i].stack.wall.v1 = true;
        }
        let new: Vec<usize> = ALL.into_iter().filter(|i| !old.contains(i)).collect();
        for (off, zone) in [(HOUR, "JST-9"), (-2 * HOUR, "EST5")] {
            c.pick(&mut w, 1, Some(off), Some(zone));
            c.settle(&mut w, &new, off, zone, "with old firmware in the mesh");
            if old == [2] {
                c.show(&w, &ALL, off, zone).expect("an old member follows");
            }
        }
    }
}

/// A lamp that restarted has lost its time but kept its zone; then a phone connects to it, and
/// it has no internet: with the app's own sync, or without any time. What was picked stays, and
/// that lamp learns it.
#[test]
fn a_restarted_gateway_without_internet_learns_what_was_picked() {
    for sync in [true, false] {
        let (mut w, mut c) = two_phones(152);
        c.pick(&mut w, 1, None, Some("CET-1"));
        c.settle(&mut w, &ALL, 0, "CET-1", "a first zone");
        // Lamp 3 is off while the user changes both.
        let (zone, place) = (w.nodes[3].stack.wall.rec.unwrap().zone, w.nodes[3].stack.wall.place);
        w.power_off(3);
        c.pick(&mut w, 0, Some(HOUR), Some("JST-9"));
        c.settle(&mut w, &[0, 1, 2], HOUR, "JST-9", "while lamp 3 is off");
        // The phones go; lamp 3 comes back with its old zone, and the app connects to it.
        for i in [0, 1] {
            w.nodes[i].stack.connection_changed(0);
        }
        w.reboot(3);
        let l = &mut w.nodes[3].stack.wall;
        (l.zone, l.place) = (zone, place);
        c.own[3] = sync.then_some((0, 15_000, 3));
        c.run(&mut w, 20_000);
        w.unlock_and_sync(3, SESSION + 2, &[0, 1, 2], 15_000).expect("a session on lamp 3");
        for _ in 0..60 {
            c.show(&w, &[0, 1, 2], HOUR, "JST-9").expect("the others keep what was picked");
            c.run(&mut w, 1_000);
        }
        c.show(&w, &ALL, HOUR, "JST-9").expect("lamp 3 has learned it");
        // And it can be changed from there.
        c.pick(&mut w, 3, Some(5 * HOUR), Some("EST5"));
        c.settle(&mut w, &ALL, 5 * HOUR, "EST5", "a new pick through lamp 3");
    }
}

/// All lamps lose power: the picked time is gone, mesh time starts again, and the zones come
/// back from flash with their decisions. The later zone wins, also over the gateway's own.
#[test]
fn after_a_power_cut_the_later_zone_still_wins() {
    use splanc_mesh::wallclock::{By, Decision, Zone};
    let (mut w, mut c) = two_phones(153);
    let zones = [("CET-1", 1u32 << 16 | 9), ("JST-9", 2 << 16 | 1), ("JST-9", 2 << 16 | 1), ("JST-9", 2 << 16 | 1)];
    for i in ALL {
        w.power_off(i);
    }
    for i in ALL {
        w.reboot(i);
        let l = &mut w.nodes[i].stack.wall;
        l.zone = Zone::new(zones[i].0.as_bytes(), b"").unwrap();
        l.place = Decision { by: By::Picked, stamp: zones[i].1 };
    }
    c.own = [Some((0, 15_000, 3)), None, None, None];
    c.run(&mut w, 25_000);
    w.unlock_and_sync(0, SESSION + 3, &[1, 2, 3], 15_000).expect("a session");
    c.run(&mut w, 3_000);
    c.settle(&mut w, &ALL, 0, "JST-9", "after a power cut");
}

/// A lamp founds its time on what it hears just then, and the others move on by less than a step
/// right after. It is on their time when it counts as synced, not slewed to it for the next
/// minute and a half (on boards one was 44 ms off that long).
#[test]
fn a_starting_lamp_the_others_moved_away_from_is_in_step_once_synced() {
    use splanc_mesh::meshtime::SyncState;
    // (Started so close together that all become synced within one beacon, as on the boards.)
    for behind in [&[0usize][..], &[1], &[2], &[3], &[0, 1], &[2, 3]] {
        let mut w = room(4, 300);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2, 3], &c, 5, 20_000);
        let state = |w: &World, s: SyncState| (0..4).all(|i| w.nodes[i].stack.time.state == s);
        w.run_until(30_000, |w| state(w, SyncState::Forming)).expect("all forming");
        for i in (0..4).filter(|i| !behind.contains(i)) {
            let t = w.local(i);
            assert!(w.nodes[i].stack.time.inject_step(t, 44_000));
        }
        w.run_until(30_000, |w| state(w, SyncState::Synced)).expect("all synced");
        for i in 0..4 {
            assert!(skew_us(&w, i).abs() < 1_000, "{i}: {} us, behind: {behind:?}", skew_us(&w, i));
        }
    }
}

/// A member that ran alone for longer than forming takes, then finds the mesh over Bluetooth.
#[test]
fn a_member_that_ran_alone_takes_the_mesh_time() {
    let mut w = ble_world(83);
    let c = creds(&w);
    w.ble.range.clear();
    let t = w.local(3);
    w.nodes[3].stack.provision(t, &c, ProvisionSource::Invited);
    w.run_ms(25_000);
    let before = skew_us(&w, 3);
    w.ble_range(2, 3, -58);
    w.run_until(30_000, |w| w.ble_linked(2, 3)).expect("a link");
    for s in 0..60 {
        w.run_ms(1_000);
        if s % 5 == 4 {
            let time = &w.nodes[3].stack.time;
            eprintln!("alone: before {before} us, {} s linked: {} us, {:?} claims {}", s + 1, skew_us(&w, 3), time.state, time.report_err_us());
        }
    }
    assert!(skew_us(&w, 3).abs() < 5_000);
}

/// A lamp heard another one once, too briefly to compare their clocks, and is alone for good (the
/// other one was unplugged, sold or broke). It never claims to be in step, and nothing it does
/// depends on that: its mesh time runs on without a jump, its clock (rules) and its show clock
/// (beats, scheduled starts) work as in a lamp that never heard anyone. It is in step again as
/// soon as it hears a lamp for long enough, which then gets its effects, or after a restart.
#[test]
fn a_lamp_left_alone_for_good_does_everything_but_claim_to_be_in_step() {
    use splanc_mesh::meshtime::{SyncReport, SyncState};
    use splanc_mesh::stack::EpochSource;
    let utc0 = 1_790_000_000_000_000;
    let unknown = i64::from(u32::MAX);
    for heard in [false, true] {
        let mut w = room(3, 91);
        let c = creds(&w);
        form(&mut w, &[0], &c, 300, 15_000);
        w.unlock_and_sync(GW, SESSION, &[], 1_000).expect("session");
        w.run_until(30_000, |w| w.nodes[0].stack.time.state == SyncState::Synced).expect("synced on its own");
        if heard {
            w.power_on(1, Some((&c, ProvisionSource::Factory)));
            w.run_until(30_000, |w| w.nodes[0].stack.time.peers.iter().flatten().any(|p| p.fit.len() > 0)).expect("heard");
            w.power_off(1);
            w.run_ms(5_000);
        }
        let start = (w.nodes[0].stack.time.clock.offset_us, w.nodes[0].stack.time.stats.steps);
        for minute in 0..20u32 {
            feed_wall(&mut w, GW, &[], utc0);
            let t = w.local(GW);
            let at = w.nodes[0].stack.time.mesh_us(t) + 1_000_000;
            let epoch = w.nodes[0].stack.originate_epoch(EpochSource::Connection(CONN), Some(at)).and_then(|e| e.epoch_mesh_us) == Some(at);
            w.run_ms(60_000);
            let t = w.local(GW);
            let st = &w.nodes[0].stack;
            assert!(st.time.synced() && st.time.state == SyncState::Synced);
            assert_eq!((st.time.clock.offset_us, st.time.stats.steps), start, "heard {heard}, minute {minute}: its time jumped");
            let wall = st.wall_map(t).map(|m| (t + m.0 - (utc0 + w.now() + 3_000)).abs() < 60_000);
            assert!(epoch && wall == Some(true), "heard {heard}, minute {minute}: epoch {epoch}, clock {wall:?}");
            let says = (st.time.report(t), st.time.report_err_us() == unknown);
            assert_eq!(says, if heard { (SyncReport::Degraded, true) } else { (SyncReport::Synced, false) }, "minute {minute}");
        }
        if heard {
            // Another lamp takes the lost one's place: in step, and both say so.
            w.power_on(2, Some((&c, ProvisionSource::Factory)));
            let ms = w.run_until(30_000, |w| [0, 2].iter().all(|&i| w.nodes[i].stack.time.report(w.local(i)) == SyncReport::Synced)).expect("in step with the new one");
            let (off, says) = (skew_us(&w, 2).abs(), w.nodes[0].stack.time.report_err_us());
            eprintln!("with another lamp: synced after {ms} ms, {off} us off, says {says} us");
            assert!(off <= says && says < 5_000, "{off} us off, says {says} us");
            w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("the new one has the session");
            w.share_effect(GW, 900, b"an effect for both", None).expect("shared");
            w.run_until(15_000, |w| !w.nodes[2].applied.is_empty()).expect("applied");
            let (a, b) = (w.nodes[0].applied.last().unwrap(), w.nodes[2].applied.last().unwrap());
            assert!(!b.late && a.mesh_ms == b.mesh_ms, "both start it at once: {a:?}, {b:?}");
            // And a restart alone: it knows of no one.
            w.power_off(2);
            w.reboot(0);
            w.power_on(0, None);
            w.run_until(30_000, |w| w.nodes[0].stack.time.report(w.local(0)) == SyncReport::Synced).expect("synced on its own after a restart");
        }
    }
}

/// Lamps that have been on for a while get their mesh and join, all in each other's Bluetooth
/// and Wi-Fi range: none asks another for a link (mesh_ble_proof in trains 1226-455 and -456, and
/// with a grace that ran from the key instead of the join, on rig-1).
#[test]
fn lamps_that_join_late_ask_no_member_for_a_link() {
    for seed in 71..79 {
        let mut w = room(3, seed);
        for (i, j) in [(0, 1), (0, 2), (1, 2)] {
            w.ble_range(i, j, -50);
        }
        w.ble.session = vec![false; 3];
        for i in 0..3 {
            w.power_on(i, None);
        }
        w.run_ms(45_000);
        let c = creds(&w);
        for i in 0..3 {
            let t = w.local(i);
            w.nodes[i].stack.provision(t, &c, ProvisionSource::Factory);
            w.run_ms(150);
        }
        w.run_until(20_000, |w| all_members(w, &[0, 1, 2])).expect("joined");
        w.run_ms(20_000);
        for i in 0..3 {
            assert_eq!(w.nodes[i].stack.node.backhaul.ble.stats.connects, 0, "seed {seed}, lamp {i}");
        }
    }
}

/// The invite comes while the deliverer still has its discovery link to the lamp (it was
/// reading its hello again): the lamp joins over that link, and has no other path. The link
/// must stay past discovery's 12 s: on real lamps it was closed 7 s after the join, and the
/// new member heard no control for 45 s (rig run, 2026-12-27).
#[test]
fn an_invite_over_the_discovery_link_keeps_the_link() {
    use splanc_mesh::ble_leg::{Why, DISCOVER_LINK_US};
    let mut w = ble_world(47);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
    w.run_until(5_000, |w| !w.ble_linked(2, 3)).expect("discovery link closed");
    let why = |w: &World| w.nodes[2].stack.node.backhaul.ble.link.map(|l| l.why);
    // The app keeps its list open; b links again for a newer nonce.
    let mut again = false;
    for _ in 0..60 {
        let t = w.local(GW);
        w.nodes[GW].stack.watch_nearby(t, true);
        if w.run_until(5_000, |w| why(w) == Some(Why::Discover)).is_some() {
            again = true;
            break;
        }
    }
    assert!(again, "b reads the hello again");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(DISCOVER_LINK_US / 1_000 + 5_000, |w| is_member(w, 3)).expect("joined");
    let connects = w.nodes[2].stack.node.backhaul.ble.stats.connects;
    w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("c syncs");
    for k in 0..30u32 {
        w.run_ms(1_000);
        assert!(w.ble_linked(2, 3), "{k} s after the sync: c's only path is gone ({:?})", w.nodes[2].stack.node.backhaul.ble.stats);
        let op = 0x7b00 + k;
        control(&mut w, op, Targets::All);
        w.run_until(3_000, |w| w.nodes[3].controls().iter().any(|c| c.2 == op)).unwrap_or_else(|| panic!("control {k} never reached c"));
    }
    assert_eq!(w.nodes[2].stack.node.backhaul.ble.stats.connects, connects, "one link all the way");
}

/// A lamp goes away while a member connects to it, and the invite for it waits. When the attempt
/// runs out, the invite's own attempt is due in the same pass: the cancel must still reach the
/// Bluetooth host, or the member goes on connecting, and can't be found by a phone, for as long
/// as the lamp stays away (HITL, 2027-01-02: 59 s, until it came back). `first`: what the member
/// was connecting for; an invite's attempt listens with the whole radio.
#[test]
fn a_lamp_that_goes_away_while_a_member_connects_to_it_does_not_keep_the_member_busy() {
    use splanc_mesh::ble_leg::Why;
    for first in [Why::Discover, Why::Deliver] {
        let mut w = ble_world_of(5, 61);
        for i in 0..4 {
            w.air.link(i, 4, None);
        }
        let t = w.local(GW);
        w.nodes[GW].stack.watch_nearby(t, true);
        w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
        w.run_until(5_000, |w| !w.ble_linked(2, 3)).expect("discovery link closed");
        let trying = |w: &World, why: Why| w.nodes[2].stack.node.backhaul.ble.connecting.is_some_and(|c| c.1 == why);
        let invite = |w: &mut World| {
            let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
            let cmd = sign_invite(w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
            let t = w.local(GW);
            w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
        };
        // Only the member is near the lamp.
        w.ble.range.remove(&(1, 3));
        w.ble_range(1, 2, -50);
        if first == Why::Discover {
            // The app keeps its list open until the member reads the hello again.
            let mut again = false;
            for _ in 0..1_500 {
                let t = w.local(GW);
                w.nodes[GW].stack.watch_nearby(t, true);
                w.run_ms(100);
                if trying(&w, first) {
                    again = true;
                    break;
                }
            }
            assert!(again, "the hello is read again");
            w.ble.range.remove(&(2, 3));
            invite(&mut w);
        } else {
            invite(&mut w);
            w.run_until(20_000, |w| trying(w, first)).expect("the invite's attempt");
            w.ble.range.remove(&(2, 3));
            // Another lamp, in no mesh, for the list: read as soon as the radio is free.
            w.nodes[4].stack.disco.hello = true;
            w.power_on(4, None);
            w.ble_range(2, 4, -40);
            let (t, b) = (w.local(2), w.nodes[4].stack.beacon(false, false, false, true));
            w.nodes[2].stack.hear_beacon(t, ble_addr(4), -40, &b);
        }
        assert!(w.ble.connecting.contains_key(&2), "{first:?}");
        let before = w.nodes[2].stack.node.backhaul.ble.stats.connects;
        // BleSim asserts that no attempt outlives its limit; here also: the next one is made.
        w.run_until(6_000, |w| w.nodes[2].stack.node.backhaul.ble.stats.connects > before).unwrap_or_else(|| panic!("{first:?}: no next attempt"));
        w.run_until(40_000, |w| !w.ble.connecting.contains_key(&2)).expect("over");
        for _ in 0..600 {
            w.run_ms(100);
        }
    }
}

/// A lamp the members heard on Wi-Fi a moment ago, then only by its BLE beacon (it moved
/// to another channel, or out of Wi-Fi range): an invite must not go out over the air to
/// the stale hearing (three tries into the void, then given up) but over a BLE link.
#[test]
fn an_invite_to_a_lamp_lately_gone_from_wifi_goes_over_ble() {
    use splanc_mesh::ble_leg::Why;
    let mut w = room(4, 43);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("members sync");
    w.ble.session = vec![true, false, false, false];
    w.ble_range(2, 3, -58);
    w.ble_range(1, 3, -76);
    w.nodes[3].stack.disco.hello = true;
    w.power_on(3, None);
    let t = w.local(3);
    w.nodes[3].stack.invite_rx.window_until_us = t + splanc_mesh::invite::PAIRING_WINDOW_US;
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(20_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key) && w.nodes[2].stack.nearby.get(id(3)).is_some_and(|d| d.wifi_us != 0)).expect("heard on Wi-Fi");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    // Gone from Wi-Fi: only its beacon is heard now.
    for i in 0..3 {
        w.air.link(i, 3, None);
    }
    // Invited at once: the members' air tries go to the stale hearing; a link still follows.
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(30_000, |w| is_member(w, 3)).unwrap_or_else(|| {
        panic!(
            "not joined: b inv {:?}; b sees c {:?}; b leg {:?}; c inv {:?}",
            w.nodes[2].stack.invite_rx.stats,
            w.nodes[2].stack.nearby.get(id(3)),
            w.nodes[2].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.invite_rx.stats,
        )
    });
    assert_eq!(w.nodes[3].stack.membership.state.unwrap().source, ProvisionSource::Invited);
    assert_eq!(w.nodes[2].stack.node.backhaul.ble.link.map(|l| l.why), Some(Why::Deliver), "delivered over a link");
    w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("c syncs over the link");
}

/// A lamp heard only by its Bluetooth beacon, with the Nearby list open for minutes: its beacons
/// keep it listed but bring no nonce, so the members read its hello again before the last one
/// is too old. An invite at any time then names a nonce the lamp honours.
#[test]
fn a_ble_only_lamp_stays_invitable_while_the_list_is_open() {
    let mut w = ble_world(44);
    // Only one member hears it: no other one's link fills a gap.
    w.ble.range.remove(&(1, 3));
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
    for k in 0..2_000 {
        let s = k / 4;
        if k % 20 == 0 {
            let t = w.local(GW);
            w.nodes[GW].stack.watch_nearby(t, true);
        }
        w.run_ms(250);
        let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
        assert!(l.invitable_key(w.local(GW)), "not invitable after {s} s");
        assert!(w.nodes[3].stack.disco.nonces.honours(l.e.nonce), "listed with a nonce it dropped, after {s} s");
    }
    let links = w.nodes[2].stack.node.backhaul.ble.stats.links_up;
    assert!((2..=6).contains(&links), "{links} links in 500 s: about one per two minutes");
}

/// The same lamp after the list was closed for minutes: the invite the app still has is
/// refused, a member reads the lamp's hello over a new link, and the next one joins.
#[test]
fn a_ble_only_lamp_with_an_old_nonce_is_read_again_and_joins() {
    use splanc_mesh::stack::SendError;
    let mut w = ble_world(45);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    let old = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    w.run_ms(6 * 60_000);
    let t = w.local(GW);
    assert_eq!(w.nodes[GW].stack.invite(t, CONN, old), Err(SendError::StaleNonce));
    let ms = w.run_until(20_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.invitable_key(w.local(GW)))).expect("read again");
    println!("read again after {ms} ms");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    assert!(w.nodes[3].stack.disco.nonces.honours(l.e.nonce));
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(30_000, |w| is_member(w, 3)).expect("joined");
}

/// Mesh time skew of `i` against the gateway at this instant (µs).
fn skew_us(w: &World, i: usize) -> i64 {
    w.nodes[i].stack.time.mesh_us(w.local(i)) - w.nodes[GW].stack.time.mesh_us(w.local(GW))
}

/// Invite over BLE (HITL T1/T6's path, design §7.2): a lamp heard only by its beacon is
/// linked by the member that hears it while the app's Nearby list is open, so its hello
/// (key hash) reaches the list; the invite goes over a link; it joins and stays a BLE-only
/// member that follows the mesh like any other: control, time, effects.
#[test]
fn a_ble_only_lamp_is_listed_invited_and_joins_over_ble() {
    use splanc_mesh::ble_leg::Why;
    use splanc_mesh::nearby::Via;
    let mut w = ble_world(41);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    let listed = w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).unwrap_or_else(|| {
        let b = &w.nodes[2].stack;
        panic!(
            "not listed: sim {:?}; b leg {:?} link {:?} connecting {:?}; b sees c {:?}; b asked {}; c leg {:?}; c disco {:?}; c node {:?}; gw list {:?}",
            w.ble.stats,
            b.node.backhaul.ble.stats,
            b.node.backhaul.ble.link,
            b.node.backhaul.ble.connecting,
            b.nearby.get(id(3)),
            b.nearby_asked(w.local(2)),
            w.nodes[3].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.disco.stats,
            w.nodes[3].stack.node.stats,
            w.nodes[GW].stack.gw_nearby.get(id(3)),
        )
    });
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    assert_eq!((l.heard_by, l.e.via), (id(2), Via::Ble), "heard by b, over BLE");
    assert_eq!(l.e.key_hash, w.nodes[3].stack.key_hash());
    // The discovery link closes once the hello is in.
    w.run_until(5_000, |w| !w.ble_linked(2, 3)).expect("discovery link closed");
    assert!(w.nodes[2].stack.node.backhaul.ble.stats.links_up >= 1);
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    let joined = w.run_until(30_000, |w| is_member(w, 3)).unwrap_or_else(|| {
        let b = &w.nodes[2].stack;
        let c = &w.nodes[3].stack;
        panic!(
            "not joined: sim {:?}; b leg {:?} link {:?} conn {:?}; b inv {:?}; b sees c {:?}; c leg {:?}; c inv {:?} window {}; c phase {:?} state {:?}; c node {:?}",
            w.ble.stats,
            b.node.backhaul.ble.stats,
            b.node.backhaul.ble.link,
            b.node.backhaul.ble.connecting,
            b.invite_rx.stats,
            b.nearby.get(id(3)),
            c.node.backhaul.ble.stats,
            c.invite_rx.stats,
            c.invite_rx.window_until_us - w.local(3),
            c.membership.phase(),
            c.membership.state.map(|s| s.source),
            c.node.stats,
        )
    });
    assert_eq!(w.nodes[3].stack.membership.state.unwrap().source, ProvisionSource::Invited);
    assert!(w.nodes[2].stack.invite_rx.stats.delivered >= 1, "b delivered it");
    assert!(w.ble_linked(2, 3), "b keeps the link: c has no other path");
    assert_eq!(w.nodes[2].stack.node.backhaul.ble.link.map(|l| l.why), Some(Why::Deliver));
    w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("c syncs to the admin session over BLE");
    // Control reaches it like any member (T4).
    w.run_ms(10_000);
    let sent = control(&mut w, 0x7a01, Targets::All);
    w.run_until(3_000, |w| w.nodes[3].controls().iter().any(|c| c.2 == 0x7a01)).expect("control over BLE");
    let got = w.nodes[3].controls().iter().find(|c| c.2 == 0x7a01).unwrap().0;
    // Time over BLE (T5): within the apply_at budget of the gateway.
    let mut worst = 0i64;
    for _ in 0..20 {
        w.run_ms(1_000);
        assert!(w.nodes[3].stack.time.synced(), "c holds mesh time");
        worst = worst.max(skew_us(&w, 3).abs());
    }
    // An effect reaches it like any member, on the same show-clock instant, within 2 s of
    // the share; control sent while the effect streams over the link all arrives, none
    // dropped (owner: effect sends are fast, control never loses to mesh traffic).
    let effect = effect_bytes(3_000, 5);
    let t0 = w.now();
    let mesh0 = w.nodes[GW].stack.time.mesh_us(w.local(GW)) / 1_000;
    w.share_effect(GW, 0x7a02, &effect, None).expect("share");
    let mut ctl = Vec::new();
    for k in 0..4u32 {
        w.run_ms(150);
        ctl.push((0x7a10 + k, control(&mut w, 0x7a10 + k, Targets::All)));
    }
    w.run_until(5_000, |w| (0..4).all(|i| w.nodes[i].applied.iter().any(|a| a.op_id == 0x7a02))).unwrap_or_else(|| {
        let who: Vec<bool> = (0..4).map(|i| w.nodes[i].applied.iter().any(|a| a.op_id == 0x7a02)).collect();
        panic!(
            "not applied: {who:?}; b holds {:?} of {}; c showing {:?}; b credit {} clear {} neigh {:?}; linked b-c {} a-c {}; c blobs {:?}; b blobs {:?}; b leg {:?}; c leg {:?}; sim {:?}",
            w.nodes[2].blobs.get(&sha256(&effect)).map(|b| b.len()),
            effect.len(),
            w.nodes[3].events.iter().filter(|e| matches!(e.1, Ev::Scene { .. })).count(),
            w.nodes[2].stack.min_neighbour_credit(w.local(2)),
            w.nodes[2].stack.bulk_clear_to_send(w.local(2)),
            w.nodes[2].stack.neighbours.iter().flatten().map(|n| (n.id, n.capacity.credit, n.age_us(w.local(2)) / 1000)).collect::<Vec<_>>(),
            w.ble_linked(2, 3),
            w.ble_linked(1, 3),
            w.nodes[3].stack.blobs.stats,
            w.nodes[2].stack.blobs.stats,
            w.nodes[2].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.node.backhaul.ble.stats,
            w.ble.stats
        )
    });
    assert_eq!(w.nodes[3].blobs.get(&sha256(&effect)), Some(effect.as_slice()));
    let apps: Vec<&Applied> = (0..4).map(|i| w.nodes[i].applied.iter().rev().find(|a| a.op_id == 0x7a02).unwrap()).collect();
    for (i, a) in apps.iter().enumerate() {
        assert_eq!(a.mesh_ms, apps[GW].mesh_ms, "node {i}: the same show-clock instant");
        assert!(!a.late, "node {i}: had it in time");
    }
    let apply_ms = apps[3].mesh_ms - mesh0;
    let held_ms = (apps[3].at - t0) / 1_000;
    let mut ctl_ms = 0;
    for &(op, sent) in &ctl {
        let got = w.nodes[3].controls().iter().find(|c| c.2 == op).map(|c| c.0).unwrap_or_else(|| panic!("control {op:#x} sent during the effect never reached the BLE member"));
        ctl_ms = ctl_ms.max((got - sent) / 1_000);
    }
    let (lb, lc) = (w.nodes[2].stack.node.backhaul.ble.stats, w.nodes[3].stack.node.backhaul.ble.stats);
    let st = w.ble.stats;
    eprintln!(
        "ble: listed {listed} ms, joined {joined} ms, control {} ms, worst skew {worst} us; effect: the BLE member held it {held_ms} ms after the share, all applied at {apply_ms} ms, control during it {ctl_ms} ms worst; dropped per class b {:?} c {:?}, not sent twice b {} c {}; sim {st:?}; b's leg {lb:?}",
        (got - sent) / 1_000,
        lb.dropped,
        lc.dropped,
        lb.tx_once,
        lc.tx_once
    );
    assert!(worst <= 5_000, "BLE member within 5 ms of the gateway: {worst} us");
    assert_eq!((lb.dropped[0], lb.dropped[1], lc.dropped[0], lc.dropped[1]), (0, 0, 0, 0), "no time or control frame dropped on the link: b {:?} c {:?}", lb.dropped, lc.dropped);
    assert!(apply_ms <= 2_000, "the BLE member applies the effect within 2 s of the share: {apply_ms} ms");
    assert!(ctl_ms <= 500, "control during the effect: {ctl_ms} ms");
}

/// A BLE-only member whose link drops finds a parent again (design §7.2): it hears no mesh
/// on Wi-Fi, so after 30 s its beacon asks for one; the strongest eligible member links
/// first, and it follows the mesh again.
#[test]
fn a_ble_member_finds_a_new_parent() {
    let mut w = ble_world(43);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
w.run_until(30_000, |w| is_member(w, 3)).expect("joined");
    w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).unwrap_or_else(|| {
        panic!(
            "c syncs: linked b-c {} a-c {}; b link {:?} a link {:?}; c leg {:?}; c orphan parent {:?}; c state {:?}",
            w.ble_linked(2, 3),
            w.ble_linked(1, 3),
            w.nodes[2].stack.node.backhaul.ble.link,
            w.nodes[1].stack.node.backhaul.ble.link,
            w.nodes[3].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.node.backhaul.ble.link,
            w.nodes[3].stack.membership.phase(),
        )
    });
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, false);
    w.ble_drop(2);
    assert!(!w.ble_linked(2, 3));
    let back = w.run_until(45_000, |w| w.ble_linked(2, 3) || w.ble_linked(1, 3)).expect("a parent links again");
    assert!(w.ble_linked(2, 3), "the strongest (b, -58 dBm) links first, not a (-76)");
    // c never heard the mesh on Wi-Fi: it wants a parent as soon as the link drops.
    assert!(back < 15_000, "re-parented in {back} ms");
    w.run_ms(3_000);
    control(&mut w, 0x7b01, Targets::All);
    w.run_until(3_000, |w| w.nodes[3].controls().iter().any(|c| c.2 == 0x7b01)).unwrap_or_else(|| {
        panic!(
            "no control: b-c {} a-c {}; b leg {:?} link {:?}; c leg {:?} link {:?}; c member {}",
            w.ble_linked(2, 3),
            w.ble_linked(1, 3),
            w.nodes[2].stack.node.backhaul.ble.stats,
            w.nodes[2].stack.node.backhaul.ble.link,
            w.nodes[3].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.node.backhaul.ble.link,
            w.nodes[3].stack.membership.is_member()
        )
    });
    // Both ends were members when the link came up: each opened a frame of the other well
    // inside PROVE_US (the link carries time beacons every 0.5 s).
    let (pb, pc) = (w.nodes[2].stack.node.backhaul.ble.stats.prove_ms, w.nodes[3].stack.node.backhaul.ble.stats.prove_ms);
    assert!(w.nodes[3].stack.node.backhaul.ble.proven_peer() == Some(id(2)) && w.nodes[2].stack.node.backhaul.ble.proven_peer() == Some(id(3)));
    assert!(pb.max(pc) < (splanc_mesh::ble_leg::PROVE_US / 4_000) as u32, "proven after {pb} / {pc} ms");
    eprintln!("ble re-parent: linked again {back} ms after the drop, proven after {pb} (b) / {pc} (c) ms; {:?}", w.ble.stats);
}


/// The BLE-only lamp of [`ble_world`] (3) listed, invited over b and synced: a member whose
/// only path is its BLE link.
fn ble_member_joined(seed: u64) -> World {
    ble_member_joined_in(ble_world(seed))
}

fn ble_member_joined_in(mut w: World) -> World {
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(15_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(30_000, |w| is_member(w, 3)).expect("joined");
    w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("c syncs over the link");
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, false);
    w
}

/// The BLE member's parent link and whether both ends count each other.
fn ble_parent_of_3(w: &World) -> Option<usize> {
    [2, 1].into_iter().find(|&p| w.ble_linked(p, 3))
}
fn ble_counted_both(w: &World) -> bool {
    ble_parent_of_3(w).is_some_and(|p| w.nodes[3].stack.node.backhaul.ble.proven_peer() == Some(id(p)) && w.nodes[p].stack.node.backhaul.ble.proven_peer() == Some(id(3)))
}

/// A Bluetooth-only member gets every change once, however many other members hear and repeat
/// it first. (Its parent used to cancel its own relay then, and with it the link's copy: with
/// a gateway and two members in one room it lost most of what was sent.)
#[test]
fn a_ble_member_gets_every_change_whoever_relays_first() {
    // Either member as its parent: which one repeats first depends on where they stand.
    for parent in [1, 2] {
        let mut w = ble_world(61);
        w.ble.range.remove(&(3 - parent, 3));
        let mut w = ble_member_joined_in(w);
        assert!(w.ble_linked(parent, 3));
        w.run_ms(2_000);
        for k in 0..40u32 {
            control(&mut w, 0x7d00 + k, Targets::All);
            w.run_ms(250);
        }
        w.run_ms(1_000);
        for i in 1..4 {
            let got: Vec<u32> = w.nodes[i].controls().iter().map(|c| c.2).filter(|op| (0x7d00..0x7d28).contains(op)).collect();
            assert_eq!(got, (0x7d00..0x7d28).collect::<Vec<u32>>(), "parent {parent}, member {i}: {} of 40", got.len());
        }
    }
}

/// Silence limit (#1200 forced-link HITL follow-up): a proven link must not flap on a weak
/// link, nor while a lamp's loop stalls (a flash write, an update) with the connection up;
/// one quiet for longer than SILENT_US closes, and the BLE member links again by itself.
#[test]
fn a_ble_member_keeps_its_link_through_loss_and_stalls_and_relinks_after_a_long_silence() {
    use splanc_mesh::ble_leg::SILENT_US;
    let mut w = ble_member_joined(53);
    assert!(ble_counted_both(&w), "linked and proven after the join");
    let made = w.ble.stats.links_made;
    let silent = |w: &World| (0..4).map(|i| w.nodes[i].stack.node.backhaul.ble.stats.closed_silent).sum::<u32>();
    // 1. Half the link's frames lost for two minutes: never closed, always counted.
    w.ble.loss = 0.5;
    for s in 0..120 {
        w.run_ms(1_000);
        assert!(ble_counted_both(&w), "counted at {s} s of 50 % loss: silent closes {}", silent(&w));
    }
    w.ble.loss = 0.0;
    assert_eq!((w.ble.stats.links_made, silent(&w)), (made, 0), "no flap under loss ({} frames lost)", w.ble.stats.lost);
    // 2. Nothing crosses for 15 s (a stalled loop), the connection up: kept and counted.
    w.ble.mute_until = w.now() + 15_000_000;
    for s in 0..25 {
        w.run_ms(1_000);
        assert!(ble_counted_both(&w), "counted at {s} s of a 15 s stall");
    }
    assert_eq!((w.ble.stats.links_made, silent(&w)), (made, 0), "no flap through a 15 s stall");
    // 3. Quiet for longer than SILENT_US: closed, then linked and proven again by itself.
    let mute_s = SILENT_US / 1_000_000 + 10;
    w.ble.mute_until = w.now() + mute_s * 1_000_000;
    w.run_until(mute_s * 1_000, |w| silent(w) >= 1).expect("closed as silent during the long silence");
    w.run_until(mute_s * 1_000, |w| w.now() >= w.ble.mute_until).expect("mute over");
    let back = w.run_until(60_000, ble_counted_both).unwrap_or_else(|| {
        panic!(
            "not linked again: b-c {} a-c {}; c leg {:?} link {:?}; b leg {:?}; sim {:?}",
            w.ble_linked(2, 3),
            w.ble_linked(1, 3),
            w.nodes[3].stack.node.backhaul.ble.stats,
            w.nodes[3].stack.node.backhaul.ble.link,
            w.nodes[2].stack.node.backhaul.ble.stats,
            w.ble.stats
        )
    });
    // 70 s cut off: c syncs to the admin session again over the new link, then follows.
    let resync = w.run_until(20_000, |w| w.nodes[3].synced(SESSION)).expect("c syncs again over the new link");
    w.run_ms(3_000);
    control(&mut w, 0x7c01, Targets::All);
    w.run_until(3_000, |w| w.nodes[3].controls().iter().any(|c| c.2 == 0x7c01)).unwrap_or_else(|| {
        panic!("no control after the relink: c leg {:?} link {:?}; synced {}", w.nodes[3].stack.node.backhaul.ble.stats, w.nodes[3].stack.node.backhaul.ble.link, w.nodes[3].synced(SESSION))
    });
    eprintln!("ble silence: 120 s at 50 % loss and a 15 s stall kept the link ({} frames lost); a {mute_s} s silence closed it ({} silent closes) and c was linked and proven again {back} ms after it, synced {resync} ms later; {:?}", w.ble.stats.lost, silent(&w), w.ble.stats);
}

/// 1225-415 mesh_neighbour (`mesh/peers` = 3, want 2): a lamp of another mesh (here a
/// member of a second mesh in the same room, on the same channel) links to member b as its
/// parent. b never counts it as a neighbour, never hands its sealed frames to its stack,
/// and the link closes within PROVE_US, so the BLE-only lamp that only b reaches is still
/// found, invited and joined over b.
#[test]
fn a_lamp_of_another_mesh_is_never_counted_and_never_holds_the_ble_link() {
    use splanc_mesh::ble_leg::{Why, PROVE_US};
    use splanc_mesh::topo::Link;
    let mut w = ble_world_of(6, 47);
    // Only b reaches the BLE-only lamp c (no weak path through a).
    w.ble.range.remove(&(1, 3));
    let other = Credentials { mesh_id: w.mesh_id ^ 0x00A5_5A00, site_secret: Some([0x33; 32]), admin_key: Some(w.admin.public()), ..Credentials::default() };
    for f in [4, 5] {
        w.air.link(3, f, None);
    }
    // The stranger doesn't hear b on Wi-Fi: a link to a lamp it does hear closes sooner anyway
    // (SPARE_LINK_US).
    w.air.link(2, 4, None);
    form(&mut w, &[4, 5], &other, 300, 15_000);
    w.ble_range(2, 4, -50);
    let t4 = w.local(4);
    assert!(w.nodes[4].stack.node.backhaul.ble.request(t4, ble_addr(2), id(2), Why::Parent));
    w.run_until(2_000, |w| w.ble_linked(2, 4)).expect("the stranger links to b");
    let up = w.now();
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    // While it is up: b's neighbours (mesh/peers, the topology) never include it, and b's
    // stack never sees one of its sealed frames.
    let counted = |w: &World| {
        let mut out = [Link::default(); splanc_mesh::wifi_p2p::NEIGHBOURS];
        let n = w.nodes[2].stack.links(w.local(2), &mut out);
        out[..n].iter().any(|l| l.node == id(4) || l.node == id(5))
    };
    let closed = w.run_until(PROVE_US / 1_000 + 2_000, |w| counted(w) || !w.ble_linked(2, 4)).expect("the stranger's link closes");
    assert!(!counted(&w), "b counted a lamp of another mesh");
    assert!(closed * 1_000 <= PROVE_US + 1_000_000, "closed after {closed} ms");
    let bl = w.nodes[2].stack.node.backhaul.ble.stats;
    assert!(bl.rx_other_mesh > 0, "its sealed frames reached b's leg: {bl:?}");
    assert!(bl.closed_foreign + w.nodes[4].stack.node.backhaul.ble.stats.closed_foreign >= 1);
    assert_eq!(w.nodes[2].stack.node.backhaul.ble.proven_peer(), None);
    // The lamp only b reaches is then listed and joins over b.
    w.run_until(20_000, |w| w.nodes[GW].stack.gw_nearby.get(id(3)).is_some_and(|l| l.e.has_key)).expect("c listed after the stranger let go");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(3)).unwrap();
    w.run_until(5_000, |w| !w.ble_linked(2, 3)).expect("discovery link closed");
    let cmd = sign_invite(&w, &w.admin, id(3), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(30_000, |w| is_member(w, 3)).expect("c joined over b");
    assert!(w.ble_linked(2, 3), "c's only path is b");
    // c joined over the link it already held: it waits for b's frames from the join, and
    // keeps the link.
    w.run_ms(PROVE_US / 1_000 + 2_000);
    assert!(w.ble_linked(2, 3), "the member link stays: {:?}", w.nodes[3].stack.node.backhaul.ble.stats);
    assert_eq!(w.nodes[3].stack.node.backhaul.ble.proven_peer(), Some(id(2)));
    eprintln!("stranger link up {} ms, closed after {closed} ms; c proven after {} ms", (w.now() - up) / 1_000, w.nodes[3].stack.node.backhaul.ble.stats.prove_ms);
}

/// A gateway and one member (the Pi bridge of `bridge_mesh_join`), session synced and the
/// member listed: what #955 measured.
fn pair_mesh(seed: u64) -> World {
    let mut w = World::new(RadioModel::default(), seed);
    for i in 0..2 {
        w.add(id(i), Placement::at(i as f64 * 3.0, 0.0));
    }
    let all: Vec<usize> = (0..2).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &all, 10_000).expect("synced");
    report_status(&mut w, 1);
    w.run_until(5_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(1))).expect("listed");
    w
}

/// One awaited commit (op 9_000+), the member answering what it gets; `lose(w, ms)` runs every
/// 10 ms from the send. The result, and how many copies of the commit the member applied.
fn awaited(w: &mut World, op: u32, mut lose: impl FnMut(&mut World, i64)) -> (splanc_mesh::gateway::OpResult<64>, usize) {
    let mut upto = [0, w.nodes[1].controls().len()];
    let t = w.local(GW);
    w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, 3_000_000).expect("sent");
    let mut ms = 0;
    loop {
        lose(w, ms);
        w.run_ms(10);
        ms += 10;
        answer_commits(w, &mut upto, 0);
        if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
            let copies = w.nodes[1].controls().iter().filter(|c| c.2 == op).count();
            return (r, copies);
        }
        assert!(ms < 5_000, "no result");
    }
}

/// #955: a member deaf to the gateway for longer than the link's retries (a Pi bridge misses
/// every attempt of 1 to 9 % of controls) never got the control, and the operation timed out
/// with it missing: relayed controls had no end-to-end retry, the replies did. The gateway now
/// sends the same sealed command again while the operation waits, and the member answers.
#[test]
fn a_control_lost_to_a_deaf_member_is_sent_again() {
    use splanc_mesh::gateway::Status;
    let mut w = pair_mesh(81);
    // Deaf for 300 ms from the send: every link attempt of the first copy is lost.
    let (r, copies) = awaited(&mut w, 9_001, |w, ms| w.air.link_loss_oneway(GW, 1, if ms < 300 { 1.0 } else { 0.0 }));
    let st = w.nodes[GW].stack.fanout.stats;
    eprintln!("deaf 300 ms: complete {} status {:?} latency {:?} ms, resent {}", r.complete, &r.status[..r.n], &r.latency_ms[..r.n], st.resent);
    assert!(r.complete && r.status[0] == Status::Ok, "{r:?}");
    assert_eq!(copies, 1);
    assert_eq!(st.resent, 1, "one copy, at RESEND_US");
    assert!(r.latency_ms[0] >= 400 && r.latency_ms[0] < 1_000, "{:?}", r.latency_ms);
    // Deaf past the second copy (0.4 s and 1.2 s): still missing at the deadline, two copies.
    let (r, copies) = awaited(&mut w, 9_002, |w, ms| w.air.link_loss_oneway(GW, 1, if ms < 1_500 { 1.0 } else { 0.0 }));
    assert!(!r.complete && r.status[0] == Status::Missing && copies == 0, "{r:?}");
    assert_eq!(w.nodes[GW].stack.fanout.stats.resent, 3);
    // A healthy link: answered at once, nothing sent again.
    let (r, copies) = awaited(&mut w, 9_003, |_, _| {});
    assert!(r.complete && copies == 1 && w.nodes[GW].stack.fanout.stats.resent == 3, "{r:?}");
}

/// The copy never applies a command twice: the member took the first copy but its answer was
/// lost (the reply's own retry comes 1 s later), so the gateway sends the command again; the
/// member refuses it as not new and the operation completes on the retried answer.
#[test]
fn a_resent_control_is_not_applied_twice() {
    let mut w = pair_mesh(82);
    let stale0 = w.nodes[1].stack.sessions.stats.stale;
    let (r, copies) = awaited(&mut w, 9_011, |w, ms| w.air.link_loss_oneway(1, GW, if ms < 700 { 1.0 } else { 0.0 }));
    let st = w.nodes[GW].stack.fanout.stats;
    eprintln!("answer lost 700 ms: complete {} latency {:?} ms, resent {}, member refused {}", r.complete, &r.latency_ms[..r.n], st.resent, w.nodes[1].stack.sessions.stats.stale - stale0);
    assert!(r.complete, "{r:?}");
    assert_eq!(copies, 1, "applied once");
    assert!(st.resent >= 1 && w.nodes[1].stack.sessions.stats.stale > stale0, "the copy was sent and refused");
}

/// Member 2 hears nobody (member 1 passes a broadcast on, so both paths count).
fn deaf(w: &World, on: bool) {
    for i in [GW, 1] {
        w.air.link_loss_oneway(i, 2, if on { 1.0 } else { 0.0 });
    }
}

/// Nobody hears member 2.
fn unheard(w: &World, on: bool) {
    for i in [GW, 1] {
        w.air.link_loss_oneway(2, i, if on { 1.0 } else { 0.0 });
    }
}

/// Share `op` from the gateway and run until all have applied it, calling `lose` (which
/// sets the links' loss) every ms. How long that took, in ms.
fn share_with(w: &mut World, op: u32, mut lose: impl FnMut(&mut World, i64)) -> i64 {
    w.share_effect(GW, op, &effect_bytes(2_000, op as u8), None).expect("share");
    let mut ms = 0;
    while !w.nodes.iter().all(|n| n.applied.iter().any(|a| a.op_id == op)) {
        lose(w, ms);
        w.run_ms(1);
        ms += 1;
        assert!(ms < 16_000, "op {op}: not applied everywhere");
    }
    deaf(w, false);
    unheard(w, false);
    w.run_ms(4_000);
    ms
}

fn share_mesh(seed: u64) -> World {
    share_mesh_of(3, seed)
}

/// A gateway and `n - 1` members, all in session, on mesh time and listed at the gateway.
fn share_mesh_of(n: usize, seed: u64) -> World {
    let mut w = room(n, seed);
    let c = creds(&w);
    let all: Vec<usize> = (0..n).collect();
    form(&mut w, &all, &c, 300, 30_000);
    w.unlock_and_sync(GW, SESSION, &all, 30_000).expect("synced");
    w.run_until(20_000, |w| w.nodes.iter().all(|x| x.stack.time.synced())).expect("mesh time");
    for i in 1..n {
        report_status(&mut w, i);
    }
    w.run_until(20_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).count() == n - 1).expect("listed");
    w.run_ms(1_000);
    w
}

/// Every node applied `op` once, on one instant, none late.
fn applied_together(w: &World, op: u32) {
    let a: Vec<Vec<&Applied>> = w.nodes.iter().map(|n| n.applied.iter().filter(|a| a.op_id == op).collect()).collect();
    for (i, n) in a.iter().enumerate() {
        assert_eq!(n.len(), 1, "op {op} node {i}: applied once");
        assert!(!n[0].late && n[0].mesh_ms == a[0][0].mesh_ms, "op {op} node {i}: {:?}, gateway {:?}", n[0], a[0][0]);
    }
}

/// #2332: both messages of a share were one unacked broadcast. A member deaf for longer than
/// the link's retries at the first one never fetched, the gateway waited for it for
/// FETCH_TIMEOUT_US, and the whole mesh switched 12 s late. The gateway now sends the message
/// again to the members that have not answered.
#[test]
fn a_share_lost_to_a_deaf_member_is_sent_again() {
    let mut w = share_mesh(91);
    let resent = |w: &World| w.nodes[GW].stack.fanout.stats.resent;
    // Nothing lost: no copy.
    let ms0 = share_with(&mut w, 0x4000_0001, |_, _| {});
    applied_together(&w, 0x4000_0001);
    assert_eq!(resent(&w), 0);
    // Deaf for 1.5 s at the first message; a control in between moves its session's sequence
    // on, so the first message's own bytes would be refused.
    let ms1 = share_with(&mut w, 0x4000_0002, |w, ms| {
        deaf(w, ms < 1_500);
        if ms == 1_600 {
            let t = w.local(GW);
            w.nodes[GW].stack.send_control(t, CONN, 77, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0)).expect("control");
        }
    });
    applied_together(&w, 0x4000_0002);
    // The control in between reached both members before the switch: the same look on both.
    for i in 1..3 {
        let at = w.nodes[i].controls().iter().find(|c| c.2 == 77).map(|c| c.0);
        let on = w.nodes[i].applied.iter().find(|a| a.op_id == 0x4000_0002).map(|a| a.at);
        assert!(at.is_some() && at < on, "node {i}: control at {at:?}, switch at {on:?}");
    }
    let copies = resent(&w);
    eprintln!("share: {ms0} ms with nothing lost, {ms1} ms with a member deaf for 1.5 s, {copies} copies");
    assert!(copies >= 1 && ms1 < 3_000, "{ms1} ms, {copies} copies");
}

#[test]
fn a_switch_lost_to_a_deaf_member_is_sent_again_in_time() {
    let mut w = share_mesh(92);
    // Deaf from when it holds the effect (it still answers "have") until the first copy of the
    // second message has gone out. Without copies it never hears of the switch.
    let op = 0x4000_0011;
    let hash = sha256(&effect_bytes(2_000, op as u8));
    share_with(&mut w, op, |w, _| {
        deaf(w, w.nodes[2].blobs.get(&hash).is_some() && w.nodes[GW].stack.fanout.stats.resent == 0);
    });
    assert!(w.nodes[GW].stack.fanout.stats.resent >= 1, "copies went out");
    applied_together(&w, op);
}

/// A large mesh's copy takes several packets (8 members each), more than the outbox may have
/// room for. A copy that only partly fits is not started over: its first packets went out
/// again on every tick while the rest found no room.
#[test]
fn a_copy_of_several_packets_goes_out_once() {
    const N: usize = 33;
    let mut w = share_mesh_of(N, 94);
    let op = 0x4000_0031;
    let (mut sent0, mut controls, mut copies, mut room) = (0, 0, 0, 0);
    let ms = share_with(&mut w, op, |w, ms| {
        // Nobody hears the gateway for 2.6 s: 32 members wait at the first copy (2 s), and
        // nothing but controls and copies leaves the gateway.
        for i in 1..N {
            w.air.link_loss_oneway(GW, i, if ms < 2_600 { 1.0 } else { 0.0 });
        }
        if ms == 0 {
            // The smallest packets there are (a link with a small MTU): a copy for 32 members then
            // takes more of them than the outbox holds.
            room = w.nodes[GW].stack.node.net.mesh.max_payload();
            w.nodes[GW].stack.node.net.mesh.set_max_payload(0);
        }
        if ms == 2_600 {
            // An effect's chunks don't fit such packets: back to the usual ones for the fetch.
            w.nodes[GW].stack.node.net.mesh.set_max_payload(room);
        }
        if ms == 1_950 {
            sent0 = w.nodes[GW].stack.node.net.mesh.stats.originated;
        }
        // The outbox is full when a tick begins, and has some room again when it is the copy's turn.
        while (1_950..2_300).contains(&ms) && w.nodes[GW].stack.node.net.mesh.outbox_free() > 0 {
            let t = w.local(GW);
            let to = Targets::nodes(&[id(1)]).expect("one target");
            w.nodes[GW].stack.send_control(t, CONN, 5_000 + controls, to, &set_uniforms_msg(&[(3, 0.5)], true, 0)).expect("control");
            controls += 1;
        }
        if ms == 2_599 {
            copies = w.nodes[GW].stack.node.net.mesh.stats.originated - sent0 - controls;
            // One copy, the controls' own repeats and what a gateway says by itself in 0.65 s.
            let resent = w.nodes[GW].stack.fanout.stats.resent;
            eprintln!("{} members deaf: {copies} packets ({resent} of the copy) beside {controls} controls", N - 1);
            assert!(copies <= 16, "{copies} packets");
            assert!(resent > w.nodes[GW].stack.node.net.mesh.outbox_cap() as u32, "{resent}: the copy fits the outbox, so this tests nothing");
        }
    });
    eprintln!("{} members: applied everywhere after {ms} ms", N - 1);
    applied_together(&w, op);
    assert!(controls >= 3, "the outbox was kept busy");
    // The second copy (4.5 s) reaches everybody. An answer the gateway drops then (more come in
    // one tick than it keeps, #2386) is asked for by the third one at 8 s.
    assert!(ms < 9_000, "{ms} ms");
}

/// Copies cost a healthy large mesh little: answers of many members take longer than two.
#[test]
fn copies_in_a_healthy_large_mesh() {
    for n in [17, 33] {
        let mut w = share_mesh_of(n, 95);
        let op = 0x4000_0041;
        let sent0 = w.nodes[GW].stack.node.net.mesh.stats.originated;
        let ms = share_with(&mut w, op, |_, _| {});
        let sent = w.nodes[GW].stack.node.net.mesh.stats.originated - sent0;
        eprintln!("{} members, nothing lost: applied everywhere after {ms} ms, {} packets of copies, {sent} sent in all", n - 1, w.nodes[GW].stack.fanout.stats.resent);
        applied_together(&w, op);
    }
}

/// #2386: the receipts for the members' "have" answers can fill the gateway's outbox just when
/// the switch message is due. It was dropped then: the gateway switched, the others didn't.
#[test]
fn a_share_reaches_every_lamp_of_a_healthy_mesh() {
    for n in [8, 9, 10, 13, 25] {
        for seed in 1..=4 {
            let mut w = share_mesh_of(n, 5_000 + seed);
            let op = 0x4000_0051;
            let ms = share_with(&mut w, op, |_, _| {});
            applied_together(&w, op);
            assert!(ms < 3_000, "{} members, seed {seed}: {ms} ms", n - 1);
        }
    }
}

/// Answers lost, not messages: the copies reach a member that has them already. It applies
/// the effect once, and does not fetch it again.
#[test]
fn a_resent_share_is_not_applied_twice() {
    let mut w = share_mesh(93);
    let op = 0x4000_0021;
    w.share_effect(GW, op, &effect_bytes(2_000, op as u8), None).expect("share");
    // Unheard from the second message on, past the copies before the switch.
    let mut applying = false;
    for _ in 0..1_500 {
        applying |= w.nodes[GW].stack.dist.is_some_and(|d| d.applying);
        unheard(&w, applying);
        w.run_ms(1);
    }
    unheard(&w, false);
    assert!(applying, "the second message was seen going out");
    w.run_ms(4_000);
    let got = w.nodes[2].stack.blobs.stats.chunks_in;
    let one = effect_bytes(2_000, 0).len().div_ceil(splanc_mesh::blob::CHUNK) as u32;
    applied_together(&w, op);
    assert!(w.nodes[GW].stack.fanout.stats.resent >= 1, "copies went out");
    assert!(got < 2 * one, "{got} chunks for an effect of {one}");
    // Kept only to know the copies: a lamp with nothing pending still heals others (on_look).
    assert!(w.nodes[2].stack.scene_pending().is_none());
}

/// 1225-424 mesh_invite (`control to c: 7/8`): a member the gateway lists (its status was
/// heard) but whose session handshake has not run yet, because the gateway broadcasts its grant
/// every GRANT_EVERY_US, so up to 5 s after a join. The gateway waits for that member's answer, but
/// the sealed command carried no entry for it (only roster members get one), so the member
/// dropped it as not for it (`not_targeted`) and the operation timed out with it missing. Sending
/// the same bytes again cannot reach it. The gateway now offers its grant at once to a member
/// it waits for that is not in its roster, and the copy it sends at RESEND_US is sealed anew for
/// such members (a fresh sequence: they never had the first).
#[test]
fn a_control_reaches_a_member_listed_before_its_session_handshake() {
    use splanc_mesh::gateway::Status;
    let mut w = World::new(RadioModel::default(), 83);
    for i in 0..3 {
        w.add(id(i), Placement::at(i as f64 * 3.0, 0.0));
    }
    let all: Vec<usize> = (0..3).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 15_000);
    // c is away while the gateway unlocks: it holds no session and is not in the roster.
    w.set_online(2, false);
    w.unlock_and_sync(GW, SESSION, &[0, 1], 10_000).expect("b synced");
    report_status(&mut w, 1);
    w.run_until(5_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(1))).expect("b listed");
    w.set_online(2, true);
    report_status(&mut w, 2);
    w.run_until(3_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(2))).expect("c listed");
    assert!(!w.nodes[2].synced(SESSION), "c has no session yet");
    let op = 9_021;
    let mut upto = [0, w.nodes[1].controls().len(), w.nodes[2].controls().len()];
    let t = w.local(GW);
    w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, 3_000_000).expect("sent");
    let mut ms = 0;
    let r = loop {
        w.run_ms(10);
        ms += 10;
        answer_commits(&mut w, &mut upto, 0);
        if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
            break r;
        }
        assert!(ms < 5_000, "no result");
    };
    let copies = |w: &World, i: usize| w.nodes[i].controls().iter().filter(|c| c.2 == op).count();
    let st = w.nodes[GW].stack.fanout.stats;
    eprintln!("late roster: complete {} nodes {:?} status {:?} latency {:?} ms, resent {}", r.complete, &r.nodes[..r.n], &r.status[..r.n], &r.latency_ms[..r.n], st.resent);
    assert!(r.complete && r.status[..r.n].iter().all(|s| *s == Status::Ok), "{r:?}");
    assert_eq!((copies(&w, 1), copies(&w, 2)), (1, 1), "each member applied it once");
    assert_eq!(st.resealed, 1, "sealed anew for c once");
    assert!(r.latency_ms[1] < 1_000, "c answered the copy at RESEND_US: {:?}", r.latency_ms);
}

/// bridge_app_e2e ai_send: an agent unlocks a gateway and sends its command at once, before
/// any member has joined the session. Every member is listed, the roster is empty: the gateway
/// applied the command itself and never answered. It now waits for the listed members, and
/// sends them the command once they are in the session: more of them than one sealed copy for
/// late members holds (RESEND_LATE).
#[test]
fn a_control_right_after_the_unlock_reaches_the_members_and_is_answered() {
    use splanc_mesh::gateway::Status;
    let mut w = World::new(RadioModel::default(), 84);
    let n = 7;
    for i in 0..n {
        w.add(id(i), Placement::at(i as f64 * 1.5, 0.0));
    }
    let all: Vec<usize> = (0..n).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 15_000);
    for i in 1..n {
        report_status(&mut w, i);
    }
    w.run_until(5_000, |w| (1..n).all(|i| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(i)))).expect("listed");
    let g = w.grant(GW, SESSION);
    let t = w.local(GW);
    w.nodes[GW].stack.unlock(t, CONN, &g, None).expect("grant");
    assert!(w.nodes[GW].stack.gateway.as_ref().is_some_and(|g| g.is_empty()), "nobody has joined the session yet");
    let op = 9_031;
    let mut upto: Vec<usize> = (0..n).map(|i| w.nodes[i].controls().len()).collect();
    let t = w.local(GW);
    let _ = w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, 2_000_000);
    let mut ms = 0;
    let r = loop {
        w.run_ms(10);
        ms += 10;
        answer_commits(&mut w, &mut upto, 0);
        if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
            break r;
        }
        assert!(ms < 5_000, "no answer in 5 s");
    };
    eprintln!("right after the unlock: {ms} ms, complete {} status {:?} latency {:?} ms", r.complete, &r.status[..r.n], &r.latency_ms[..r.n]);
    assert!(r.complete && r.n == n - 1 && r.status[..r.n].iter().all(|s| *s == Status::Ok), "{r:?}");
    for i in 1..n {
        assert_eq!(w.nodes[i].controls().iter().filter(|c| c.2 == op).count(), 1, "member {i} applied it once");
    }
}

/// The same with one of the three lamps switched off a moment before: the answer comes when the
/// caller's own time limit runs out (the app's schedule save asks for 4 s, the agent sends none:
/// 2 s), inside what they wait, and names the lamp that didn't get the command.
#[test]
fn an_early_control_names_the_lamp_that_is_off() {
    use splanc_mesh::gateway::Status;
    for (seed, limit_ms) in [(85, 2_000i64), (86, 4_000)] {
        let mut w = World::new(RadioModel::default(), seed);
        for i in 0..3 {
            w.add(id(i), Placement::at(i as f64 * 3.0, 0.0));
        }
        let all: Vec<usize> = (0..3).collect();
        let c = creds(&w);
        form(&mut w, &all, &c, 300, 15_000);
        report_status(&mut w, 1);
        report_status(&mut w, 2);
        w.run_until(5_000, |w| (1..3).all(|i| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(i)))).expect("listed");
        w.set_online(2, false);
        let g = w.grant(GW, SESSION);
        let t = w.local(GW);
        w.nodes[GW].stack.unlock(t, CONN, &g, None).expect("grant");
        assert!(w.nodes[GW].stack.gateway.as_ref().is_some_and(|g| g.is_empty()));
        let op = 9_041;
        let mut upto = vec![0, w.nodes[1].controls().len(), w.nodes[2].controls().len()];
        w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, limit_ms * 1_000).expect("kept");
        let mut ms = 0;
        let r = loop {
            w.run_ms(10);
            ms += 10;
            answer_commits(&mut w, &mut upto, 0);
            if let Some(r) = w.nodes[GW].stack.fanout.take_done() {
                break r;
            }
            assert!(ms < 5_000, "no answer in 5 s");
        };
        let of = |n: usize| (0..r.n).find(|&k| r.nodes[k] == id(n)).map(|k| r.status[k]);
        eprintln!("one of three off, limit {limit_ms}: {ms} ms, complete {} nodes {:04x?} status {:?}", r.complete, &r.nodes[..r.n], &r.status[..r.n]);
        assert!(!r.complete, "never reported as done");
        assert_eq!((r.n, of(1), of(2)), (2, Some(Status::Ok), Some(Status::Missing)));
        assert!(ms <= limit_ms + 50, "{ms} ms");
    }
}

// ---- Mesh-only members, "camp" (docs/design/mesh-discovery-invite.md §18) ----

/// Invite lamp `x` (fresh, on the mesh's channel) through the gateway and wait for it to join.
fn invite_join(w: &mut World, x: usize) {
    w.nodes[x].stack.disco.hello = true;
    w.power_on(x, None);
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    w.run_until(12_000, |w| w.nodes[GW].stack.gw_nearby.get(id(x)).is_some_and(|l| l.e.has_key)).expect("listed");
    let l = *w.nodes[GW].stack.gw_nearby.get(id(x)).unwrap();
    let cmd = sign_invite(w, &w.admin, id(x), l.e.key_hash, l.e.nonce);
    let t = w.local(GW);
    w.nodes[GW].stack.invite(t, CONN, cmd).expect("sent");
    w.run_until(20_000, |w| is_member(w, x)).expect("joined");
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, false);
}

/// An invited lamp camps (§18): it never needs the AP, its radio sits on the mesh channel,
/// a reboot brings it back camped, and when the AP (so the gateway and the app-provisioned
/// member) moves channel it finds the mesh again by sweeping and takes controls there.
#[test]
fn an_invited_member_camps_and_follows_the_mesh_to_a_new_channel() {
    let mut w = room(3, 51);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    assert!(!w.nodes[GW].stack.membership.state.unwrap().camp, "app-provisioned lamps do not camp");
    // The AP's channel: the gateway and b are associated there; c is on it too (fresh).
    for i in 0..3 {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    invite_join(&mut w, 2);
    let s = w.nodes[2].stack.membership.state.unwrap();
    assert!(s.camp, "an invited lamp camps");
    assert_eq!(s.channel, home);
    w.nodes[2].radio_ch = 0; // it is on no AP: only camping tunes its radio
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
    assert_eq!(w.air.chan(w.nodes[2].index), home, "camped on the mesh channel");

    // A reboot: back camped (through the persisted bytes), a member again on the same channel.
    w.reboot(2);
    w.run_until(15_000, |w| is_member(w, 2) && w.nodes[2].synced(SESSION)).expect("back as a member");
    assert!(w.nodes[2].stack.membership.state.unwrap().camp, "camp survives a reboot");
    assert_eq!(w.air.chan(w.nodes[2].index), home);

    // The AP moves to another channel: the gateway and b follow it (as the firmware's
    // ChannelRule `Followed` does); c, camped on the old one, hears nothing and sweeps.
    let to = if home == 11 { 1 } else { 11 };
    for i in 0..2 {
        w.nodes[i].radio_ch = to;
        w.nodes[i].stack.set_channel(to);
    }
    let ms = w.run_until(40_000, |w| w.nodes[2].stack.membership.state.is_some_and(|s| s.channel == to) && w.air.chan(w.nodes[2].index) == to).unwrap_or_else(|| {
        panic!("c never found the mesh on {to}: camp {:?} chan {}", w.nodes[2].stack.camp.stats, w.air.chan(w.nodes[2].index))
    });
    let st = w.nodes[2].stack.camp.stats;
    eprintln!("camp: found the mesh on ch {to} {ms} ms after the move; {st:?}");
    // The design's worst case (§18.2): lost clock, the home dwell, then the 12 other channels;
    // plus one advert period for the dwell that finds it.
    use splanc_mesh::camp::{CAMP_LOST_US, HOME_DWELL_US, SWEEP_DWELL_US};
    let promise = (CAMP_LOST_US + HOME_DWELL_US + 12 * SWEEP_DWELL_US) / 1_000 + 1_000;
    assert!(ms <= promise, "found within {promise} ms: {ms} ms");
    assert_eq!((st.sweeps, st.found), (1, 1));
    // Controls reach it on the new channel.
    w.run_ms(3_000);
    let sent = control(&mut w, 0x5c01, Targets::All);
    w.run_until(3_000, |w| w.nodes[2].controls().iter().any(|c| c.2 == 0x5c01)).unwrap_or_else(|| panic!("no control on the new channel (sent at {sent})"));
    // The new channel is persisted: a reboot comes back on it.
    w.reboot(2);
    w.run_until(15_000, |w| is_member(w, 2)).expect("member after the reboot");
    assert_eq!(w.nodes[2].stack.membership.state.unwrap().channel, to);
    assert_eq!(w.nodes[2].stack.camp.stats.sweeps, 0, "no sweep needed after the reboot");
}

/// A lamp the app added without Wi-Fi (design §18.5): the gateway is on its router's channel,
/// the lamp on another, and it finds the mesh within the search's bound. It stays a lamp that
/// may join a router.
#[test]
fn a_lamp_without_a_router_finds_the_mesh_on_its_channel() {
    use splanc_mesh::camp::{CAMP_LOST_US, HOME_DWELL_US, SWEEP_DWELL_US};
    let promise = (CAMP_LOST_US + HOME_DWELL_US + 12 * SWEEP_DWELL_US) / 1_000 + 1_000;
    for to in [1u8, 6, 11, 13] {
        let mut w = room(3, 53 + to as u64);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2], &c, 300, 15_000);
        w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("all sync");
        for i in 0..2 {
            w.nodes[i].radio_ch = to;
            w.nodes[i].stack.set_channel(to);
        }
        let own = if to == 6 { 1 } else { 6 };
        w.nodes[2].radio_ch = own;
        w.nodes[2].stack.set_channel(own);
        w.run_ms(20_000);
        let sent = control(&mut w, 0x5d00, Targets::All);
        w.run_ms(3_000);
        assert!(!w.nodes[2].controls().iter().any(|c| c.2 == 0x5d00), "on another channel it hears nothing (sent at {sent})");
        w.nodes[2].stack.search = true;
        let ms = w.run_until(40_000, |w| w.air.chan(w.nodes[2].index) == to && w.nodes[2].stack.membership.state.is_some_and(|s| s.channel == to)).expect("found");
        eprintln!("search: ch {own} -> {to} in {ms} ms");
        assert!(ms <= promise, "{ms} ms, bound {promise} ms");
        w.run_ms(3_000);
        control(&mut w, 0x5d01, Targets::All);
        w.run_until(3_000, |w| w.nodes[2].controls().iter().any(|c| c.2 == 0x5d01)).expect("controls reach it");
        assert!(!w.nodes[2].stack.membership.state.unwrap().camp, "not mesh-only");
        // Its router is there again: it leaves the search and is where its AP is.
        w.nodes[2].stack.search = false;
        w.nodes[2].radio_ch = own;
        w.run_ms(100);
        assert_eq!(w.air.chan(w.nodes[2].index), own);
    }
}

/// How often the search needs another round: the gateway stands on its router's channel, the
/// searching lamp loses frames at random. One dwell holds about one advert, so a lost advert
/// costs a round. `SEARCH_SEEDS` runs more of them (default 20), `SEARCH_LOSS` one loss
/// rate in percent.
#[test]
fn a_search_on_a_lossy_link_finds_the_mesh_in_few_rounds() {
    let seeds: u64 = std::env::var("SEARCH_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(20);
    let one = std::env::var("SEARCH_LOSS").ok().and_then(|s| s.parse().ok());
    for loss in one.map_or(vec![0u32, 10, 20, 40], |l| vec![l]) {
        let (mut times, mut rounds) = (Vec::new(), [0usize; 4]);
        for seed in 0..seeds {
            let mut w = room(2, 7_000 + seed);
            let c = creds(&w);
            form(&mut w, &[0, 1], &c, 300, 15_000);
            let to = [1u8, 11][seed as usize % 2];
            w.nodes[0].radio_ch = to;
            w.nodes[0].stack.set_channel(to);
            w.nodes[1].radio_ch = 6;
            w.nodes[1].stack.set_channel(6);
            w.run_ms(20_000 + (seed * 137 % 1_000) as i64);
            w.air.link_loss(0, 1, loss as f64 / 100.0);
            w.nodes[1].stack.search = true;
            let ms = w.run_until(600_000, |w| w.nodes[1].stack.membership.state.is_some_and(|s| s.channel == to)).expect("found");
            times.push(ms);
            let d = w.nodes[1].stack.camp.stats.dwells as usize; // (12 to a round)
            rounds[(d.saturating_sub(1) / 12).min(3)] += 1;
        }
        times.sort();
        let at = |q: usize| times[(times.len() - 1) * q / 100];
        eprintln!("loss {loss} %: {seeds} searches, rounds 1/2/3/more {rounds:?}, ms p50 {} p90 {} p95 {} p99 {} max {}", at(50), at(90), at(95), at(99), at(100));
        if loss == 0 {
            assert_eq!(rounds[0], seeds as usize, "nothing lost: the first round finds it");
        }
    }
}

/// Every lamp's router is gone and each last was on a channel of its own: they all search and
/// all end up together. A lamp that searches never pulls one that hears its mesh away.
#[test]
fn lamps_that_all_lost_their_router_find_each_other() {
    let mut times = Vec::new();
    for seed in 0..12u64 {
        let mut w = room(3, 900 + seed);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2], &c, 300, 15_000);
        for (i, ch) in [(0, 1u8), (1, 6), (2, 11)] {
            w.nodes[i].radio_ch = ch;
            w.nodes[i].stack.set_channel(ch);
        }
        w.run_ms(20_000); // (each has forgotten what the others last announced)
        assert_eq!((0..3).map(|i| w.air.chan(w.nodes[i].index)).collect::<Vec<_>>(), [1, 6, 11]);
        for i in 0..3 {
            w.nodes[i].stack.search = true;
            w.run_ms((seed * 700 % 9_000) as i64);
        }
        let together = |w: &World| {
            let ch: Vec<u8> = (0..3).map(|i| w.air.chan(w.nodes[i].index)).collect();
            ch.iter().all(|&c| c == ch[0]) && (0..3).all(|i| !w.nodes[i].stack.camp.sweeping())
        };
        let ms = w.run_until(400_000, together).unwrap_or_else(|| panic!("seed {seed}: never together"));
        assert!(ms > 0, "seed {seed}: they were apart");
        times.push(ms);
        w.run_ms(30_000);
        assert!(together(&w), "seed {seed}: they stay together");
    }
    times.sort();
    eprintln!("three lamps, three channels: together after {times:?} ms");
}

/// Train 1227-485 mesh_invite attempt 1: the camped member's own Bluetooth connects (two,
/// ~7 s) kept its radio deaf; the lost clock ran through them, it swept off the mesh's channel
/// and lost every control for the rest of the phase. Its own connect is not a lost mesh: no
/// sweep, and the next control reaches it on home.
#[test]
fn a_camped_member_deaf_in_its_own_bluetooth_connect_does_not_sweep() {
    use splanc_mesh::ble_leg::{Order, Why};
    let mut w = room(3, 52);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    for i in 0..3 {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    invite_join(&mut w, 2);
    assert!(w.nodes[2].stack.membership.state.unwrap().camp);
    w.nodes[2].radio_ch = 0;
    w.run_until(15_000, |w| w.nodes[2].synced(SESSION)).expect("c syncs");
    w.run_ms(2_000);
    // 8.5 s in its own full-duty connects (two ran back to back on rig-2, then nothing was heard until
    // the next advert): deaf to the mesh both ways, longer than CAMP_LOST_US.
    for ms in (0..8_500).step_by(10) {
        let t = w.local(2);
        if let Some(b) = w.nodes[2].stack.node.backhaul.ble_leg() {
            b.connecting = Some((Order::Connect { addr: [9; 6], node: 0x2002, gentle: false }, Why::Parent, t));
        }
        for i in 0..2 {
            w.air.link_loss(i, 2, if ms < 8_500 { 1.0 } else { 0.0 });
        }
        w.run_ms(10);
    }
    if let Some(b) = w.nodes[2].stack.node.backhaul.ble_leg() {
        b.connecting = None;
    }
    for i in 0..2 {
        w.air.link_loss(i, 2, 0.0);
    }
    // Then 5 s more of listening.
    w.run_ms(5_000);
    let st = w.nodes[2].stack.camp.stats;
    eprintln!("own connect 8.5 s: camp {st:?}, chan {}", w.air.chan(w.nodes[2].index));
    assert_eq!(st.sweeps, 0, "its own connect counted as a lost mesh: {st:?}");
    assert_eq!(w.air.chan(w.nodes[2].index), home);
    let sent = control(&mut w, 0x5c11, Targets::All);
    w.run_until(3_000, |w| w.nodes[2].controls().iter().any(|c| c.2 == 0x5c11)).unwrap_or_else(|| panic!("no control after its connect (sent at {sent})"));
}

/// Camp off (the admin's set_camp, or new Wi-Fi credentials): the lamp's radio is the
/// device's again; camp on: it tunes to the mesh channel.
#[test]
fn set_camp_turns_mesh_only_mode_off_and_on() {
    let mut w = room(3, 53);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    for i in 0..3 {
        w.nodes[i].radio_ch = home;
    }
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    invite_join(&mut w, 2);
    assert!(w.nodes[2].stack.membership.set_camp(false), "changed");
    assert!(!w.nodes[2].stack.membership.set_camp(false), "unchanged");
    w.nodes[2].radio_ch = 6;
    w.run_ms(500);
    assert_eq!(w.air.chan(w.nodes[2].index), 6, "not camping: the device's channel");
    let t = w.local(2);
    assert!(w.nodes[2].stack.camp_step(t, true).is_none());
    assert!(w.nodes[2].stack.membership.set_camp(true));
    w.run_ms(500);
    assert_eq!(w.air.chan(w.nodes[2].index), home, "camping: the mesh channel");
    // Leaving the mesh drops camp with the state.
    w.nodes[2].stack.leave();
    let t = w.local(2);
    assert!(w.nodes[2].stack.camp_step(t, true).is_none());
}

/// Lamps that hear each other but are out of touch with the router get back to the mesh (§18.5):
/// they met off it, or stayed behind together when the gateway's router moved it, with one, two
/// or four of them beside the gateway. Every run must end on the gateway's channel.
/// `SEARCH_SEEDS` runs a case (default 3).
#[test]
fn lamps_that_hear_each_other_still_find_the_mesh() {
    lamps_find_the_mesh(false);
}

/// The same, beside a node that announces the mesh on a router on
/// channel 3.
#[test]
fn lamps_find_the_mesh_beside_another_announcement() {
    lamps_find_the_mesh(true);
}

fn lamps_find_the_mesh(other: bool) {
    let seeds: u64 = std::env::var("SEARCH_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(3);
    let mut bad = Vec::new();
    for lost in [2usize, 3, 5] {
        for beside in [false, true] {
            for loss in [0u32, 10, 30] {
                let (mut times, mut off) = (Vec::new(), 0);
                for seed in 0..seeds {
                    let mut w = room(lost + 1 + usize::from(other), 7_000 + seed);
                    let c = creds(&w);
                    let all: Vec<usize> = (0..=lost).collect();
                    w.nodes[0].stack.on_router = true;
                    form(&mut w, &all, &c, 300, 15_000);
                    for from in 0..=lost {
                        for to in 0..=lost {
                            w.air.0.borrow_mut().loss[from][to] = f64::from(loss) / 100.0;
                        }
                    }
                    let gw = if beside { 11 } else { 6 };
                    for i in 0..=lost {
                        let ch = match (i, beside) {
                            (0, _) => gw,
                            (_, true) => 6,
                            _ => [1u8, 11, 3, 13, 9][i - 1],
                        };
                        w.nodes[i].radio_ch = ch;
                        w.nodes[i].stack.set_channel(ch);
                        w.nodes[i].stack.search = i > 0;
                    }
                    if other {
                        other_mesh(&mut w, lost + 1);
                        let n = &mut w.nodes[lost + 1];
                        (n.radio_ch, n.stack.on_router) = (6, true);
                        n.stack.set_channel(3);
                    }
                    let there = |w: &World| (1..=lost).all(|i| w.nodes[i].stack.membership.state.unwrap().channel == gw && !w.nodes[i].stack.camp.sweeping());
                    match w.run_until(400_000, there) {
                        Some(ms) => times.push(ms / 1000),
                        None => off += 1,
                    }
                }
                times.sort();
                let q = |p: usize| times.get(times.len().saturating_sub(1) * p / 100).copied().unwrap_or(-1);
                eprintln!("{lost} lost, beside {beside}, {loss} % lost, other {other}: {off}/{seeds} never on the mesh's channel; p50/p95/max {}/{}/{} s", q(50), q(95), q(100));
                if off > 0 || q(100) > 300 {
                    bad.push((lost, beside, loss, off));
                }
            }
        }
    }
    assert!(bad.is_empty(), "not back in 300 s (lamps, beside, loss %, runs): {bad:?}");
}

/// The router goes and comes back on the old channel: nobody leaves. A mesh that never had a
/// router never looks around, however long it runs.
#[test]
fn looking_around_leaves_a_working_mesh_alone() {
    for lamps in [2usize, 3, 5] {
        for router in [true, false] {
            let mut w = room(lamps, 7_100);
            let c = creds(&w);
            let all: Vec<usize> = (0..lamps).collect();
            w.nodes[0].stack.on_router = router;
            form(&mut w, &all, &c, 300, 15_000);
            // (On the channel the mesh has: a lamp moved by hand would follow its neighbour's
            // last advert back.)
            let ch = w.nodes[0].stack.membership.state.unwrap().channel;
            for n in w.nodes.iter_mut() {
                n.radio_ch = ch;
                n.stack.search = true;
            }
            w.nodes[0].stack.on_router = false;
            let stays = |w: &mut World, s: i64| {
                for k in 0..s {
                    w.run_ms(1_000);
                    for (i, n) in w.nodes.iter().enumerate() {
                        let now = (n.stack.membership.state.unwrap().channel, n.stack.camp.sweeping());
                        assert_eq!(now, (ch, false), "{lamps} lamps, router {router}: lamp {i} after {k} s");
                    }
                }
            };
            stays(&mut w, 400);
            let looks: u32 = w.nodes.iter().map(|n| u32::from(n.stack.camp.stats.scouts)).sum();
            assert_eq!(looks > 0, router, "{lamps} lamps, router {router}: {looks} looks");
            w.nodes[0].stack.on_router = router;
            w.nodes[0].stack.search = !router;
            stays(&mut w, 20);
            if router {
                assert!(w.nodes.iter().all(|n| n.stack.camp.contact_age(w.local(n.index), n.stack.on_router) < 4), "in touch again");
            }
        }
    }
}

/// Back from a look, a lamp is heard at once, not at its next beacon: whoever streams has stopped
/// sending to it meanwhile and waits for that (wifi_p2p.rs AWAY_AFTER). A look takes 1.0 s.
#[test]
fn a_lamp_back_from_a_look_says_so() {
    let mut w = room(2, 7_200);
    let c = creds(&w);
    w.nodes[0].stack.on_router = true;
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let ch = w.nodes[0].stack.membership.state.unwrap().channel;
    for n in w.nodes.iter_mut() {
        n.radio_ch = ch;
        n.stack.search = true;
    }
    w.nodes[0].stack.on_router = false;
    let me = w.nodes[1].stack.me();
    let (mut away, mut waits) = (0i64, Vec::new());
    for _ in 0..300_000 {
        w.run_ms(1);
        if w.nodes[1].stack.camp.looking() {
            away += 1;
        } else if away > 0 {
            assert!((950..=1_010).contains(&away), "away for {away} ms");
            let back = w.local(0);
            w.run_until(1_500, |w| w.nodes[0].stack.node.net.updater.neighbours().any(|n| n.0 == me && n.2 >= back)).expect("heard");
            waits.push((w.local(0) - back) / 1_000);
            away = 0;
        }
    }
    eprintln!("heard after {waits:?} ms");
    assert!(waits.len() > 20 && waits.iter().all(|&t| t <= 40), "heard after {waits:?} ms");
}

/// The router's lamp goes and comes back on another channel, while something drives the group
/// through a lamp with an app: a control every 5 s without an end (no answers), or topics at 20 a
/// second. The looks wait for the controls, two minutes at most, and for topics not at all; every
/// lamp gets every control, also those sent while it was away, and all are back in time.
#[test]
fn a_group_that_is_driven_without_end_still_gets_back() {
    for controls in [true, false] {
        for seed in 0..4u64 {
            let mut w = room(4, 7_300 + seed);
            let c = creds(&w);
            w.nodes[3].stack.on_router = true;
            form(&mut w, &[0, 1, 2, 3], &c, 300, 15_000);
            w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 10_000).expect("synced");
            let ch = w.nodes[0].stack.membership.state.unwrap().channel;
            for (i, n) in w.nodes.iter_mut().enumerate() {
                n.radio_ch = ch;
                n.stack.search = i != 3;
            }
            w.nodes[GW].stack.stay = true; // (the app's own lamp)
            w.run_ms(3_000);
            w.set_online(3, false);
            let to = [3u8, 13, 9, 2][seed as usize];
            let looks = |w: &World| (1..3).map(|i| u32::from(w.nodes[i].stack.camp.stats.scouts)).sum::<u32>();
            let on = |w: &World, i: usize| w.nodes[i].stack.membership.state.unwrap().channel;
            let got = |w: &World, i: usize, op: u32| w.nodes[i].controls().iter().filter(|x| x.2 == op).count();
            let (mut first, mut back, mut op, mut away) = (None, None, 0u32, 0);
            for ms in (0..400_000i64).step_by(50) {
                if ms == 30_000 {
                    w.set_online(3, true);
                    w.nodes[3].radio_ch = to;
                    w.nodes[3].stack.set_channel(to);
                }
                // (No multiple of the turns' 1.5 s: it falls into looks as chance has it.)
                if controls && ms % 5_150 == 0 {
                    op += 1;
                    let t = w.local(GW);
                    away += u32::from((1..3).any(|i| w.nodes[i].stack.camp.looking()));
                    w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, op as f32)], true, 0)).expect("control");
                }
                if !controls {
                    let _ = w.nodes[1].stack.send_local(Port::Topic, b"topic");
                }
                w.run_ms(50);
                if first.is_none() && looks(&w) > 0 {
                    first = Some(ms / 1000);
                }
                if back.is_none() && (0..3).all(|i| on(&w, i) == to) {
                    back = Some(ms / 1000);
                }
            }
            w.run_ms(3_000);
            let (first, back) = (first.expect("looked"), back.expect("back on the router's channel"));
            eprintln!("controls {controls}, seed {seed}: first look {first} s, back {back} s after the router went; {away} of {op} controls sent while a lamp was away, {} said again", w.nodes[GW].stack.said_again);
            // 60 s until out of touch, two minutes more if driven, two for the search.
            let from = if controls { 178 } else { 58 };
            assert!((from..from + 17).contains(&first), "first look after {first} s");
            assert!(back <= from + 122, "back after {back} s");
            for i in 1..3 {
                let missed: Vec<u32> = (1..=op).filter(|&o| got(&w, i, o) != 1).collect();
                assert!(missed.is_empty(), "lamp {i}: controls {missed:?} not taken exactly once");
                let last = w.nodes[i].controls().last().map(|x| x.3.clone());
                assert_eq!(last, controls.then(|| set_uniforms_msg(&[(3, op as f32)], true, 0)), "lamp {i}: the last value");
            }
        }
    }
}

/// What else happens to a control sent 0.3 s into a lamp's look, nobody answering.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Meanwhile {
    Nothing,
    /// The first copy after the look is lost on the air.
    CopyLost,
    /// An awaited control of another slider goes out before the copy: the copy is older then.
    Awaited,
    /// Another slider moves within the 1.3 s, nobody answering that either.
    OtherSlider,
    /// The same slider moves on.
    SameSlider,
}

/// A lamp on a look misses a control. It gets it all the same, once, whatever else happens, and
/// the gateway says nothing more than twice. (The other lamp's look follows 1.5 s after this
/// one's: it is away when the copy goes out and passes nothing on.)
#[test]
fn a_control_sent_into_a_look_arrives_all_the_same() {
    use Meanwhile::*;
    for what in [Nothing, CopyLost, Awaited, OtherSlider, SameSlider] {
        for seed in 0..3u64 {
            let mut w = room(4, 7_500 + seed);
            let c = creds(&w);
            w.nodes[3].stack.on_router = true;
            form(&mut w, &[0, 1, 2, 3], &c, 300, 15_000);
            w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 10_000).expect("synced");
            let ch = w.nodes[0].stack.membership.state.unwrap().channel;
            for (i, n) in w.nodes.iter_mut().enumerate() {
                n.radio_ch = ch;
                n.stack.search = i != 3;
            }
            w.nodes[GW].stack.stay = true;
            // (Below the first control a lamp takes in a session it takes none.)
            let t = w.local(GW);
            w.nodes[GW].stack.send_control(t, CONN, 9, Targets::All, &set_uniforms_msg(&[(9, 9.0)], true, 0)).expect("control");
            w.run_ms(3_000);
            w.set_online(3, false);
            w.run_until(100_000, |w| w.nodes[1].stack.camp.looking()).expect("a look");
            w.run_ms(300);
            let send = |w: &mut World, op: u32, slot: u32| {
                let t = w.local(GW);
                w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &set_uniforms_msg(&[(slot, op as f32)], true, 0)).expect("control");
            };
            let said = w.nodes[GW].stack.said_again;
            send(&mut w, 1, 3);
            for ms in 0..5_000 {
                if ms == 500 && what == OtherSlider {
                    send(&mut w, 2, 4);
                }
                if ms == 500 && what == SameSlider {
                    send(&mut w, 2, 3);
                }
                if ms == 1_000 && what == Awaited {
                    let t = w.local(GW);
                    w.nodes[GW].stack.send_control_collect(t, CONN, 2, Targets::All, &set_uniforms_msg(&[(4, 2.0)], true, 0), 23, 3_000_000).expect("sent");
                }
                if what == CopyLost {
                    let gone = (1_200..1_800).contains(&ms);
                    for from in [GW, 2] {
                        w.air.link_loss_oneway(from, 1, if gone { 1.0 } else { 0.0 });
                    }
                }
                w.run_ms(1);
            }
            let got = |i: usize, op: u32| w.nodes[i].controls().iter().filter(|x| x.2 == op).count();
            let said = w.nodes[GW].stack.said_again - said;
            eprintln!("{what:?}, seed {seed}: the first control {}x on the lamp that looked, {}x on the other, second {}x and {}x, {said} said again", got(1, 1), got(2, 1), got(1, 2), got(2, 2));
            if what != SameSlider {
                assert_eq!((got(1, 1), got(2, 1)), (1, 1), "{what:?}, seed {seed}: the first control");
            }
            if what == SameSlider {
                assert!(got(1, 1) <= 1, "{what:?}, seed {seed}");
            }
            if !matches!(what, Nothing | CopyLost) {
                assert_eq!((got(1, 2), got(2, 2)), (1, 1), "{what:?}, seed {seed}: the second control");
            }
            // (The newer value of the same slider goes instead of the older one, not besides.)
            assert!(said <= if what == OtherSlider { 4 } else { 2 }, "{what:?}, seed {seed}: {said} said again");
        }
    }
}

/// Two gateways set the same slider. The lamp was on a look for the first value and gets the second
/// one: the first gateway heard that too and does not say its older value again.
#[test]
fn a_repeat_does_not_undo_another_gateways_newer_value() {
    for seed in 0..3u64 {
        let mut w = room(4, 7_600 + seed);
        let c = creds(&w);
        w.nodes[3].stack.on_router = true;
        form(&mut w, &[0, 1, 2, 3], &c, 300, 15_000);
        w.unlock_and_sync(GW, SESSION, &[1, 2, 3], 10_000).expect("synced");
        w.unlock_and_sync(2, SESSION + 1, &[0, 1, 3], 10_000).expect("the second gateway's");
        let ch = w.nodes[0].stack.membership.state.unwrap().channel;
        for (i, n) in w.nodes.iter_mut().enumerate() {
            n.radio_ch = ch;
            n.stack.search = i != 3;
        }
        w.nodes[GW].stack.stay = true;
        w.nodes[2].stack.stay = true;
        w.run_ms(3_000);
        w.set_online(3, false);
        w.run_until(100_000, |w| w.nodes[1].stack.camp.looking()).expect("a look");
        w.run_ms(300);
        for (g, op, wait) in [(GW, 1u32, 900), (2, 2, 5_000)] {
            let t = w.local(g);
            w.nodes[g].stack.send_control(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, op as f32)], true, 0)).expect("control");
            w.run_ms(wait);
        }
        let ops: Vec<u32> = w.nodes[1].controls().iter().map(|x| x.2).collect();
        assert_eq!(ops, [2], "seed {seed}: only the newer value, once");
        assert_eq!(w.nodes[GW].stack.said_again, 0, "seed {seed}");
    }
}

/// Lamps wait on their router's channel for it to come back, and a lone lamp that was in touch
/// more lately sweeps by. It joins them; they must not all go where it just happened to be.
#[test]
fn a_lamp_that_sweeps_by_does_not_draw_the_others_away() {
    let seeds: u64 = std::env::var("SEARCH_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(6);
    let (mut moved, mut slowest) = (0, 0);
    for seed in 0..seeds {
        let mut w = room(4, 7_400 + seed);
        let c = creds(&w);
        w.nodes[0].stack.on_router = true;
        form(&mut w, &[0, 1, 2, 3], &c, 300, 15_000);
        // (The group stays on the channel the mesh has: a lamp moved by hand would follow its
        // neighbour's last advert back.)
        let home = w.nodes[0].stack.membership.state.unwrap().channel;
        for i in 0..4 {
            w.nodes[i].radio_ch = home;
            w.nodes[i].stack.search = i > 0;
        }
        w.set_online(3, false);
        w.run_ms(12_000);
        w.set_online(0, false);
        // Somewhere in their minutes of looking, another time for every seed.
        w.run_ms(62_000 + seed as i64 * 1_700);
        w.set_online(3, true);
        let lone = [3u8, 13, 9][seed as usize % 3];
        w.nodes[3].radio_ch = lone;
        w.nodes[3].stack.set_channel(lone);
        let t = w.local(3);
        w.nodes[3].stack.camp.contact(t, 1);
        let ch = |w: &World, i: usize| w.nodes[i].stack.membership.state.unwrap().channel;
        let mut away = false;
        for _ in 0..60 {
            w.run_ms(1_000);
            away |= ch(&w, 1) != home || ch(&w, 2) != home;
        }
        moved += u32::from(away);
        w.set_online(0, true);
        let ms = w.run_until(300_000, |w| (1..4).all(|i| ch(w, i) == home && !w.nodes[i].stack.camp.sweeping())).unwrap_or_else(|| panic!("seed {seed}: not back in 300 s"));
        slowest = slowest.max(ms / 1000);
    }
    eprintln!("a lamp sweeps by: the others left in {moved} of {seeds} runs, slowest back {slowest} s");
}

/// One lamp of 1.19.5 and one new lamp stayed behind together: the old one says nothing about the
/// router and never looks, and must not hold the new one there. Both get to the gateway.
#[test]
fn an_older_lamp_does_not_hold_a_new_one_off_the_mesh() {
    let seeds: u64 = std::env::var("SEARCH_SEEDS").ok().and_then(|s| s.parse().ok()).unwrap_or(3);
    for old in [1usize, 2] {
        for loss in [0u32, 10, 30] {
            let mut times = Vec::new();
            for seed in 0..seeds {
                let mut w = room(3, 7_200 + seed);
                let c = creds(&w);
                w.nodes[0].stack.on_router = true;
                w.nodes[old].old = true;
                form(&mut w, &[0, 1, 2], &c, 300, 15_000);
                for from in 0..3 {
                    for to in 0..3 {
                        w.air.0.borrow_mut().loss[from][to] = f64::from(loss) / 100.0;
                    }
                }
                for (i, ch) in [(0, 11u8), (1, 6), (2, 6)] {
                    w.nodes[i].radio_ch = ch;
                    w.nodes[i].stack.set_channel(ch);
                    w.nodes[i].stack.search = i > 0;
                }
                let there = |w: &World| (1..3).all(|i| w.nodes[i].stack.membership.state.unwrap().channel == 11 && !w.nodes[i].stack.camp.sweeping());
                let ms = w.run_until(1_200_000, there);
                times.push(ms.unwrap_or_else(|| panic!("old {old}, {loss} % lost, seed {seed}: never back")) / 1000);
            }
            times.sort();
            eprintln!("old {old}, {loss} % lost: {times:?} s");
        }
    }
}

/// Three lamps in a session, all with firmware that announces the group's last change
/// (docs/design/mesh-m6.md "A lamp that missed a change"), showing effect 1.
fn looks_room(seed: u64) -> World {
    let mut w = room(3, seed);
    let c = creds(&w);
    form(&mut w, &[0, 1, 2], &c, 300, 15_000);
    w.unlock_and_sync(GW, SESSION, &[1, 2], 10_000).expect("b, c sync");
    w.run_until(10_000, |w| (0..3).all(|i| w.nodes[i].stack.time.synced())).expect("mesh time");
    for n in &mut w.nodes {
        n.looks = true;
        n.stack.set_caps(splanc_mesh::gateway::CapsMsg { fx_max: 32_768, ..Default::default() });
    }
    w.run_ms(1_000);
    group_shows(&mut w, 1, &[0, 1, 2]);
    w
}

/// The gateway shares effect `k` with the whole mesh; `on` show it.
fn group_shows(w: &mut World, k: u8, on: &[usize]) {
    let e = effect_bytes(1_500, k);
    w.share_effect(GW, 0x100 + u32::from(k), &e, None).expect("share");
    let h = sha256(&e);
    w.run_until(20_000, |w| on.iter().all(|&i| w.nodes[i].showing == Some(h))).expect("shown");
}

fn shows(w: &World, i: usize, k: u8) -> bool {
    w.nodes[i].showing == Some(sha256(&effect_bytes(1_500, k)))
}

/// A lamp out of reach for a change, its session intact (no reboot, no rejoin): seen and
/// caught up from its own announcement, once, and nothing is sent after that.
#[test]
fn a_member_that_missed_a_change_catches_up() {
    let mut w = looks_room(71);
    let at = w.nodes[GW].stack.look.at_s;
    assert!((0..3).all(|i| w.nodes[i].stack.look.at_s == at && at != 0), "one time for the change, everywhere");
    w.run_ms(12_000);
    w.set_online(2, false);
    group_shows(&mut w, 2, &[0, 1]);
    w.run_ms(20_000);
    assert!(shows(&w, 2, 1));
    let before = w.nodes[2].applied.len();
    w.set_online(2, true);
    let ms = w.run_until(120_000, |w| shows(w, 2, 2)).expect("caught up");
    assert_eq!(w.nodes[2].stack.look, w.nodes[GW].stack.look);
    w.run_ms(200_000);
    assert_eq!(w.nodes[2].applied.len(), before + 1, "once");
    assert_eq!(w.nodes[1].stack.behind, None);
    assert_eq!(w.nodes[GW].stack.behind, None);
    eprintln!("missed change: caught up {ms} ms after it was back");
}

/// A lamp with a newer change than the gateway: the gateway's older one is not sent to it,
/// and the gateway can say so to the app.
#[test]
fn a_gateway_that_is_behind_sends_nothing_and_says_so() {
    let mut w = looks_room(72);
    w.run_ms(12_000);
    let newer = splanc_mesh::look::LookMsg { id: [7; 8], at_s: w.nodes[GW].stack.look.at_s + 60, own_s: 0 };
    w.nodes[1].stack.look = newer;
    w.run_until(3_000, |w| w.nodes[GW].stack.behind.is_some()).expect("a change is announced at once");
    w.run_ms(80_000);
    assert_eq!(w.nodes[GW].stack.healed, 0);
    assert!(shows(&w, 1, 1));
    assert_eq!(w.nodes[GW].stack.behind, Some((id(1), newer)));
    // The app sent it again: nothing to say any more.
    group_shows(&mut w, 3, &[0, 1, 2]);
    w.run_ms(80_000);
    assert_eq!(w.nodes[GW].stack.behind, None);
}

/// Right after a change a lamp may still announce the one before (its share is on the way, or
/// waits for its instant): no catch-up into that. Later it is one that missed it.
#[test]
fn a_catch_up_waits_until_the_change_has_settled() {
    use splanc_mesh::stack::HEAL_QUIET_S;
    let mut w = looks_room(75);
    let old = w.nodes[1].stack.look;
    w.run_ms(12_000);
    group_shows(&mut w, 2, &[0, 1, 2]);
    w.nodes[1].stack.look = old;
    w.run_ms(1_000 * (HEAL_QUIET_S as i64 - 3));
    assert_eq!(w.nodes[GW].stack.healed, 0, "not yet");
    w.run_until(120_000, |w| w.nodes[GW].stack.healed == 1).expect("then it is");
}

/// A lamp that can't take the catch-up (its player refuses): tried again at growing gaps,
/// not at every announcement; the next change starts afresh.
#[test]
fn a_catch_up_that_fails_is_repeated_ever_less_often() {
    let mut w = looks_room(73);
    w.run_ms(12_000);
    w.set_online(2, false);
    group_shows(&mut w, 2, &[0, 1]);
    w.nodes[2].stuck = true;
    w.set_online(2, true);
    w.run_ms(15 * 60_000);
    let n = w.nodes[GW].stack.healed;
    assert!((3..=5).contains(&n), "0, 1, 2 and 10 minutes apart: {n} in 15 minutes");
    w.nodes[2].stuck = false;
    w.run_until(12 * 60_000, |w| w.nodes[2].stack.look == w.nodes[GW].stack.look).expect("never given up");
}

/// Members with older firmware announce nothing, and an older gateway ignores what follows
/// the capabilities: both as before.
#[test]
fn older_firmware_in_the_mesh_changes_nothing() {
    for old in [GW, 2] {
        let mut w = looks_room(74);
        w.nodes[old].looks = false;
        w.nodes[old].stack.look = Default::default();
        w.run_ms(12_000);
        w.set_online(2, false);
        group_shows(&mut w, 2, &[0, 1]);
        w.set_online(2, true);
        w.run_ms(150_000);
        assert_eq!(w.nodes[GW].stack.healed, 0, "old={old}");
        assert_eq!(w.nodes[GW].stack.fanout.member(w.local(GW), id(2)).and_then(|m| m.caps).map(|c| c.fx_max), Some(32_768), "old={old}: capabilities still read");
    }
}

/// #2383: more lamps than a lamp has slots for neighbours' clocks ([`splanc_mesh::meshtime::PEERS`]).
/// One room of `m` lamps switched on `stagger` ms apart, or two such rooms that don't hear each
/// other, joined a minute later by `between` lamps that hear both. All on one time after what the
/// rules allow (below), nobody more than 5 ms from another, no step after it.
fn many_lamps_share_one_time(m: usize, between: usize, stagger: i64, seed: u64) {
    let mut w = World::new(RadioModel::default(), 2383 + seed);
    let n = if between > 0 { 2 * m + between } else { m };
    for i in 0..n {
        let r = |k: u64, of: u64| (i as u64 + 1).wrapping_mul(k).wrapping_add(seed * 40_503) % of;
        w.add(id(i), Placement { x_m: (i % 6) as f64, y_m: (i / 6) as f64, enclosure_db: 15.0, clock_offset_us: r(2_654_435_761, 5_000_000) as i64, clock_ppm: r(48_271, 41) as f64 - 20.0, ..Placement::at(0.0, 0.0) });
    }
    let both: Vec<usize> = (0..between).collect();
    for i in between..n {
        for j in between..n {
            if between > 0 && (i < between + m) != (j < between + m) {
                w.air.link_loss_oneway(i, j, 1.0);
            }
        }
    }
    let c = creds(&w);
    let rooms: Vec<usize> = (between..n).collect();
    form(&mut w, &rooms, &c, stagger, 60_000);
    if between > 0 {
        form(&mut w, &both, &c, 300, 60_000);
    }
    // The rules one after the other (meshtime's `settle_us`): the lamp between gets the last slot,
    // which goes round among those without one of their own (VISIT_US each); a first fit, and the
    // hold before a group yields; a gap up to STEP_US is slewed, at MAX_SLEW_PPM less the 40 ppm
    // two clocks here drift apart. Rooms of 10 and one between: 48 s + 9.5 s + 109 s = 166 s.
    use splanc_mesh::meshtime::{BEACON_US, FIT_MIN, PEERS, VISIT_US, YIELD_GROUP_US};
    use splanc_mesh::timesync::{MAX_SLEW_PPM, STEP_US};
    let slot = if between > 0 { (m - 1 + between).saturating_sub(PEERS - 1) as i64 * VISIT_US } else { 0 };
    let settle = slot + FIT_MIN as i64 * BEACON_US + YIELD_GROUP_US + STEP_US * 1_000_000 / (MAX_SLEW_PPM - 40);
    w.run_ms(settle / 1_000);
    let steps: Vec<u32> = w.nodes.iter().map(|x| x.stack.time.stats.steps).collect();
    for s in 0..120 {
        w.run_ms(1_000);
        let t: Vec<i64> = (0..n).map(|i| w.nodes[i].stack.time.mesh_us(w.local(i))).collect();
        let apart = t.iter().max().unwrap() - t.iter().min().unwrap();
        assert!(apart < 5_000, "{m} lamps, {between} between, {stagger} ms apart, seed {seed}: {apart} us apart after {s} s");
    }
    assert_eq!(steps, w.nodes.iter().map(|x| x.stack.time.stats.steps).collect::<Vec<_>>(), "stepped: {m} lamps, {between} between, {stagger} ms apart, seed {seed}");
}

#[test]
fn a_room_full_of_lamps_shares_one_time() {
    for (m, stagger, seed) in [(12, 300, 1), (12, 20, 2), (16, 20, 3), (33, 300, 4)] {
        many_lamps_share_one_time(m, 0, stagger, seed);
    }
}

#[test]
fn two_full_rooms_joined_by_one_lamp_share_one_time() {
    for (between, seed) in [(1, 1), (1, 2), (2, 3)] {
        many_lamps_share_one_time(10, between, 300, seed);
    }
}

/// Every member answers the controls it got (as the firmware does), each once.
fn answer_controls(w: &mut World, seen: &mut std::collections::BTreeSet<(usize, u32)>) {
    for i in 1..w.nodes.len() {
        for (_, origin, op_id, inner) in w.nodes[i].controls() {
            if seen.insert((i, op_id)) {
                let arm = splanc_mesh::gateway::relay_arm(&inner).map_or(0, |a| a as u8);
                let _ = w.nodes[i].stack.reply(origin, &ReplyMsg { op_id, status: Status::Ok, arm, code: 0 });
            }
        }
    }
}

/// The firmware's own 802.11 backhaul, at the pace of real boards: four lamps join and
/// every one answers every command in time.
#[test]
fn a_small_room_answers_over_the_firmware_radio() {
    for gateway_ms in [1, 2] {
        let mut w = World::new(RadioModel::default(), 9_100);
        w.real_radio();
        let mut w = room_in(w, 5);
        let c = creds(&w);
        form(&mut w, &[0, 1, 2, 3, 4], &c, 300, 60_000);
        w.unlock_and_sync(GW, SESSION, &[0, 1, 2, 3, 4], 60_000).expect("session");
        (1..5).for_each(|i| report_status(&mut w, i));
        w.run_until(60_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).count() == 4);
        w.like_boards(gateway_ms);
        w.run_ms(5_000);
        let mut seen: std::collections::BTreeSet<(usize, u32)> = Default::default();
        for op in 101..=120u32 {
            let t = w.local(GW);
            w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f], 31, 2_000_000).expect("send");
            let mut done = None;
            for ms in 1..2_500 {
                w.run_ms(1);
                answer_controls(&mut w, &mut seen);
                if let Some(r) = w.nodes[GW].stack.fanout.take_done_op(op) {
                    done = Some((ms, (0..r.n).filter(|&k| r.status[k] == Status::Ok).count()));
                    break;
                }
            }
            let (ms, ok) = done.expect("a result");
            assert_eq!(ok, 4, "gateway {gateway_ms} ms, command {op}");
            assert!(ms < 1_500, "gateway {gateway_ms} ms, command {op}: {ms} ms");
            w.run_ms(1_000);
        }
    }
}

/// More than four answers wait when the gateway's pass begins. It confirmed all of them, kept
/// four and dropped the others for good: the app was told that lamps didn't answer although
/// they had carried the command out (#2386).
#[test]
fn an_answer_the_gateway_confirms_is_never_dropped() {
    for members in [4, 5, 8, 15] {
        let n = members + 1;
        let mut w = room(n, 9_200);
        let c = creds(&w);
        let all: Vec<usize> = (0..n).collect();
        form(&mut w, &all, &c, 300, 60_000);
        w.unlock_and_sync(GW, SESSION, &all, 60_000).expect("session");
        (1..n).for_each(|i| report_status(&mut w, i));
        w.run_until(60_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).count() == members).expect("listed");
        w.run_ms(1_000);
        let (mut seen, op) = (std::collections::BTreeSet::new(), 101);
        let (acked, failed) = (|w: &World| (1..n).map(|i| w.nodes[i].stack.node.net.mesh.stats.acked).sum::<u32>(), |w: &World| (1..n).map(|i| w.nodes[i].stack.node.net.mesh.stats.failed).sum::<u32>());
        let (a0, f0) = (acked(&w), failed(&w));
        let t = w.local(GW);
        w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f], 31, 2_000_000).expect("send");
        w.run_until(500, |w| (1..n).all(|i| w.nodes[i].controls().iter().any(|c| c.2 == op))).expect("everyone got it");
        w.busy = Some(GW);
        answer_controls(&mut w, &mut seen);
        w.run_ms(150);
        w.busy = None;
        w.run_ms(200);
        let r = w.nodes[GW].stack.fanout.take_done_op(op).unwrap_or_else(|| panic!("{members} answers: some are missing"));
        assert_eq!((0..r.n).filter(|&k| r.status[k] == Status::Ok).count(), members);
        // Every lamp has its receipt in the end, and then nothing is said again.
        w.run_ms(5_000);
        assert_eq!((acked(&w) - a0, failed(&w) - f0), (members as u32, 0), "{members} answers: confirmed, given up");
    }
}

/// 32 lamps, the firmware's radio code: while all answer, the gateway still hears time
/// beacons, a command to one lamp gets through, and no lamp keeps repeating its answer.
#[test]
fn a_room_of_32_answers_and_everything_else_goes_on() {
    for gateway_ms in [2, 4] {
        room_of_32(gateway_ms);
    }
}

fn room_of_32(gateway_ms: i64) {
    let (members, n) = (32, 33);
    let mut w = World::new(RadioModel::default(), 9_300);
    w.real_radio();
    let mut w = room_in(w, n);
    let c = creds(&w);
    let all: Vec<usize> = (0..n).collect();
    form(&mut w, &all, &c, 300, 60_000);
    w.unlock_and_sync(GW, SESSION, &all, 60_000).expect("session");
    (1..n).for_each(|i| report_status(&mut w, i));
    w.run_until(60_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).count() == members).expect("listed");
    w.like_boards(gateway_ms);
    w.run_ms(10_000);
    let beacons = |w: &World| w.nodes[GW].stack.node.stats.time_rx;
    let tries = |w: &World| (1..n).map(|i| w.nodes[i].stack.node.net.mesh.stats.retries).sum::<u32>();
    let b0 = beacons(&w);
    w.run_ms(20_000);
    let quiet = beacons(&w) - b0;
    let mut seen: std::collections::BTreeSet<(usize, u32)> = Default::default();
    let (b0, t0, mut missing, mut one, mut full) = (beacons(&w), w.now(), 0, Vec::new(), 0);
    for op in 101..=110u32 {
        for (op, to) in [(op, Targets::All), (op + 100, Targets::nodes(&[id(32)]).unwrap())] {
            let ms = w.now();
            // (Its receipts for the last answers may still fill the outbox: the app tries again.)
            loop {
                let t = w.local(GW);
                if w.nodes[GW].stack.send_control_collect(t, CONN, op, to.clone(), &[0xfa, 0x01, 5, 0x0d, 0, 0, 0, 0x3f], 31, 2_000_000).is_ok() {
                    break;
                }
                w.run_ms(1);
                full = full.max((w.now() - ms) / 1_000);
                assert!(full < 1_000, "op {op}: the outbox stays full");
            }
            let r = loop {
                w.run_ms(1);
                answer_controls(&mut w, &mut seen);
                if let Some(r) = w.nodes[GW].stack.fanout.take_done_op(op) {
                    break r;
                }
                assert!(w.now() - ms < 3_000_000, "op {op}: no result");
            };
            let bad = (0..r.n).filter(|&k| r.status[k] != Status::Ok).count();
            if op > 200 {
                assert_eq!(bad, 0, "the command to one lamp");
                one.push((w.now() - ms) / 1_000);
            } else {
                missing += bad;
            }
        }
        w.run_ms(1_000);
    }
    let busy = (beacons(&w) - b0) as f64 * 20e6 / (w.now() - t0) as f64;
    // The last answers' second and third tries, then quiet.
    w.run_ms(5_000);
    let r0 = tries(&w);
    w.run_ms(10_000);
    let later = tries(&w) - r0;
    eprintln!("32 lamps, gateway every {gateway_ms} ms: {missing} of 320 answers missing; one lamp alone within {} ms, outbox full for up to {full} ms; {busy:.0} beacons in 20 s, {quiet} when idle; {later} repeats later", one.iter().max().unwrap());
    assert!(missing <= 3, "{missing} of 320 missing");
    // (Command after command leaves the air little room for them, with #2386's fault or without.)
    assert!(busy > 100.0, "{busy:.0} beacons, {quiet} when idle");
    assert_eq!(later, 0, "answers repeated without end");
}

/// Lamps out of touch with their router look around, one second each, while an app sends an awaited
/// command every second through one of them. The next command took the place of the one a lamp had
/// just missed, before its second copy was due: that lamp lost 36 of 420. Now each lamp takes each
/// command once, and none is reported as missing.
#[test]
fn a_command_every_second_reaches_lamps_that_look_around() {
    for lamps in [2usize, 3, 8] {
        let mut w = room(lamps + 1, 9_300);
        let c = creds(&w);
        w.nodes[lamps].stack.on_router = true;
        let all: Vec<usize> = (0..=lamps).collect();
        form(&mut w, &all, &c, 300, 30_000);
        w.unlock_and_sync(GW, SESSION, &all[1..], 60_000).expect("synced");
        let ch = w.nodes[0].stack.membership.state.unwrap().channel;
        for (i, n) in w.nodes.iter_mut().enumerate() {
            n.radio_ch = ch;
            n.stack.search = i != lamps;
        }
        w.nodes[GW].stack.stay = true; // (the app's own lamp)
        w.run_ms(5_000);
        w.set_online(lamps, false);
        w.run_ms(1_000);
        let to = Targets::nodes(&(1..lamps).map(id).collect::<Vec<_>>()).expect("targets");
        let mut seen: std::collections::BTreeSet<(usize, u32)> = Default::default();
        let (mut sent, mut missing, mut slowest) = (0u32, 0, 0);
        for ms in (0..423_000i64).step_by(10) {
            if ms < 420_000 && ms % 1_000 == 0 {
                sent += 1;
                let t = w.local(GW);
                w.nodes[GW].stack.send_control_collect(t, CONN, sent, to, &set_uniforms_msg(&[(3, sent as f32)], true, 0), 23, 2_000_000).expect("sent");
            }
            w.run_ms(10);
            answer_controls(&mut w, &mut seen);
            while let Some(r) = w.nodes[GW].stack.fanout.take_done() {
                missing += r.status[..r.n].iter().filter(|&&s| s == splanc_mesh::gateway::Status::Missing).count();
                slowest = slowest.max(r.latency_ms[..r.n].iter().copied().max().unwrap_or(0));
            }
        }
        let looks: Vec<u16> = (1..lamps).map(|i| w.nodes[i].stack.camp.stats.scouts).collect();
        let lost: Vec<usize> = (1..lamps)
            .map(|i| {
                let ops: Vec<u32> = w.nodes[i].controls().iter().map(|x| x.2).collect();
                (1..=sent).filter(|&o| ops.iter().filter(|&&x| x == o).count() != 1).count()
            })
            .collect();
        eprintln!("{lamps} lamps, {sent} commands: looks {looks:?}, not taken once {lost:?}, {missing} reported missing, slowest answer {slowest} ms");
        assert!(looks.iter().all(|&n| n > 10), "{lamps} lamps: they look around: {looks:?}");
        assert!(lost.iter().all(|&n| n == 0) && missing == 0, "{lamps} lamps: not taken exactly once {lost:?}, {missing} reported missing");
    }
}

/// The extra copy of the command before never takes the room of the new one.
#[test]
fn a_full_outbox_sends_the_new_command_not_the_old_one_again() {
    let mut w = pair_mesh(83);
    let commit = |w: &mut World, op: u32| {
        let t = w.local(GW);
        w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, 3_000_000)
    };
    w.air.link_loss_oneway(GW, 1, 1.0);
    commit(&mut w, 9_021).expect("sent");
    w.run_ms(1_000); // (its first copy has gone out, unheard)
    let resent = w.nodes[GW].stack.fanout.stats.resent;
    assert_eq!(resent, 1);
    let t = w.local(GW);
    for op in 1..=3u32 {
        w.nodes[GW].stack.send_control(t, CONN, op, Targets::All, &set_uniforms_msg(&[(op, 0.5)], true, 0)).expect("queued");
    }
    assert!(commit(&mut w, 9_022).is_ok(), "the last free place is the new command's");
    assert_eq!(w.nodes[GW].stack.fanout.stats.resent, resent);
}

/// A lamp joins the session between a command and the next one. The extra copy of the first is
/// sealed anew for it, and must be older than the next command: else the lamp keeps the old value.
#[test]
fn a_lamp_that_joins_between_two_commands_ends_on_the_newer_one() {
    let mut between = 0;
    for wait_ms in (0..5_000).step_by(250) {
        let mut w = World::new(RadioModel::default(), 87);
        for i in 0..3 {
            w.add(id(i), Placement::at(i as f64 * 3.0, 0.0));
        }
        let c = creds(&w);
        form(&mut w, &[0, 1, 2], &c, 300, 15_000);
        // The last lamp is away while the gateway unlocks: listed, but not in the session yet.
        w.set_online(2, false);
        w.unlock_and_sync(GW, SESSION, &[0, 1], 10_000).expect("synced");
        report_status(&mut w, 1);
        w.run_ms(wait_ms);
        w.set_online(2, true);
        report_status(&mut w, 2);
        w.run_until(3_000, |w| w.nodes[GW].stack.fanout.live(w.local(GW)).any(|m| m.node == id(2))).expect("listed");
        // The other lamp hears nothing, so the first command stays unanswered.
        w.air.link_loss_oneway(GW, 1, 1.0);
        w.air.link_loss_oneway(2, 1, 1.0);
        let commit = |w: &mut World, op: u32, v: f32| {
            let t = w.local(GW);
            w.nodes[GW].stack.send_control_collect(t, CONN, op, Targets::All, &set_uniforms_msg(&[(3, v)], true, 0), 23, 3_000_000).expect("sent");
        };
        commit(&mut w, 9_041, 0.25);
        w.run_ms(1_000);
        let before = w.nodes[GW].stack.fanout.stats.resealed;
        commit(&mut w, 9_042, 0.75);
        between += w.nodes[GW].stack.fanout.stats.resealed - before;
        w.run_ms(3_000);
        assert_eq!(member_state(&w, 2).0.get(&3), Some(&0.75), "waited {wait_ms} ms: the newer value stands");
    }
    eprintln!("joined between the two commands: {between} times");
    assert!(between > 0, "no lamp joined between the two commands");
}

/// Two members at `to` whose key was changed while lamp 2 was off, or before it was set up with
/// the key from before: ms until it has the new one and is on their channel.
fn a_later_key_on_another_channel(seed: u64, own: u8, to: u8, restored: bool, loss: f64, beside: bool) -> Option<i64> {
    let mut w = room(4, seed);
    let c = creds(&w);
    let rotated = Credentials { mesh_key: Some((2, [0x22; 16])), ..c };
    for i in 0..2 {
        w.nodes[i].radio_ch = to;
        w.power_on(i, Some((&rotated, ProvisionSource::App)));
        w.nodes[i].stack.set_channel(to);
    }
    if beside {
        other_on(&mut w, own, Mode::Open);
    }
    w.run_ms(10_000 + (seed * 377 % 5_000) as i64);
    for i in [0, 1, 3] {
        w.air.link_loss(i, 2, loss);
    }
    w.nodes[2].radio_ch = own;
    w.power_on(2, Some((&c, ProvisionSource::App)));
    w.nodes[2].stack.set_channel(own);
    if restored {
        w.run_ms(8_000);
        w.reboot(2);
        w.nodes[2].radio_ch = own;
    }
    w.nodes[2].stack.search = true;
    let ms = w.run_until(600_000, |w| w.nodes[2].stack.membership.state.is_some_and(|s| s.epoch == 2 && s.channel == to))?;
    w.run_ms(60_000);
    let s = w.nodes[2].stack.membership.state.unwrap();
    assert_eq!((s.epoch, s.channel, is_member(&w, 2)), (2, to, true), "seed {seed}: it stays");
    Some(ms)
}

/// Lamp 3: another mesh of the same number on channel `ch`, at a much later epoch.
fn other_on(w: &mut World, ch: u8, mode: Mode) {
    w.nodes[3].radio_ch = ch;
    let c = Credentials { mesh_key: Some((200, [0x5A; 16])), site_secret: Some([0x02; 32]), mode, ..creds(w) };
    w.power_on(3, Some((&c, ProvisionSource::App)));
    w.nodes[3].stack.set_channel(ch);
}

/// Lamp 2 has no key and, without the site secret, waits to be approved: `after_ms` after the
/// gateway lists it. Ms until it is a member (with the secret: from its start).
fn let_in(seed: u64, own: u8, to: u8, secret: bool, after_ms: i64, loss: f64, beside: bool) -> Option<i64> {
    let mut w = room(4, seed);
    let c = creds(&w);
    for i in 0..2 {
        w.nodes[i].radio_ch = to;
        w.power_on(i, Some((&c, ProvisionSource::Factory)));
        w.nodes[i].stack.set_channel(to);
    }
    w.run_ms(10_000 + (seed * 377 % 2_000) as i64);
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).unwrap();
    if beside {
        // (One that lets everyone in, or only after approval.)
        other_on(&mut w, own, if secret { Mode::Open } else { Mode::Closed });
    }
    for i in [0, 1, 3] {
        w.air.link_loss(i, 2, loss);
    }
    let j = Credentials { site_secret: c.site_secret.filter(|_| secret), mesh_key: None, ..c };
    w.nodes[2].radio_ch = own;
    w.power_on(2, Some((&j, ProvisionSource::App)));
    w.nodes[2].stack.set_channel(own);
    w.nodes[2].stack.search = true;
    if !secret {
        w.run_until(600_000, |w| w.nodes[GW].pending().iter().any(|p| p.node == id(2)))?;
        w.run_ms(after_ms);
        let p = *w.nodes[GW].pending().iter().rev().find(|p| p.node == id(2)).unwrap();
        let t = w.local(GW);
        w.nodes[GW].stack.admit(t, CONN, &p).unwrap();
    }
    let ms = w.run_until(600_000, |w| is_member(w, 2))?;
    w.run_ms(60_000);
    let s = w.nodes[2].stack.membership.state.unwrap();
    assert!(s.epoch == EPOCH_FIRST && s.channel == to, "seed {seed}: epoch {} on {}", s.epoch, s.channel);
    Some(ms)
}

/// The median and the slowest of so many rooms; all of them must get there.
fn rooms(n: u64, what: &str, f: impl Fn(u64) -> Option<i64>) -> (i64, i64) {
    let mut t: Vec<i64> = (0..n).map(|s| f(5_100 + s).unwrap_or(i64::MAX)).collect();
    t.sort();
    eprintln!("{what}: {t:?}");
    assert!(t[t.len() - 1] < i64::MAX, "{what}: not in after 10 minutes");
    ((t[(t.len() - 1) / 2] + t[t.len() / 2]) / 2, t[t.len() - 1])
}

fn ten(what: &str, f: impl Fn(u64) -> Option<i64>) -> (i64, i64) {
    rooms(10, what, f)
}

/// A lamp that can't read the mesh's beacons yet waits where the mesh is: approved by hand, it is
/// in at once.
#[test]
fn a_lamp_waiting_for_approval_is_let_in_at_once() {
    for (own, to) in [(6u8, 6u8), (6, 11)] {
        for loss in [0.0, 0.2] {
            for after in [1_000, 30_000, 60_000, 88_000, 140_000] {
                let (mid, last) = rooms(if loss > 0.0 { 30 } else { 10 }, &format!("approved: {own}->{to} loss {loss} after {after}"), |s| let_in(s, own, to, false, after, loss, false));
                assert!(mid <= if after == 1_000 { 1_100 } else if after > 60_000 { 16_000 } else if loss > 0.0 { 2_100 } else { 100 } && last <= 30_000, "{own}->{to} {loss} {after}: {mid} {last}");
            }
        }
    }
}

/// One with an older key asks for the new one on the channel where it hears of it.
#[test]
fn a_lamp_with_an_older_key_finds_the_mesh_elsewhere() {
    for restored in [false, true] {
        for (own, to) in [(6u8, 11u8), (6, 6)] {
            for (loss, most) in [(0.0, 30_000), (0.2, 60_000)] {
                let (mid, last) = ten(&format!("older key: {own}->{to} restored {restored} loss {loss}"), |s| a_later_key_on_another_channel(s, own, to, restored, loss, false));
                assert!(mid <= 16_000 && last <= most, "{own}->{to} {restored} {loss}: {mid} {last}");
            }
        }
    }
}

/// Another mesh of the same number in range: the lamp
/// gets into its own.
#[test]
fn a_lamp_beside_another_mesh_finds_its_own() {
    for loss in [0.0, 0.1, 0.3] {
        ten(&format!("other adverts, older key, loss {loss}"), |s| a_later_key_on_another_channel(s, 6, 11, false, loss, true));
        ten(&format!("other adverts, older key, restarted, loss {loss}"), |s| a_later_key_on_another_channel(s, 6, 11, true, loss, true));
        let (_, last) = ten(&format!("other adverts, no key, loss {loss}"), |s| let_in(s, 6, 11, true, 0, loss, true));
        assert!(last <= 240_000);
        let (_, last) = ten(&format!("other adverts, to be approved, loss {loss}"), |s| let_in(s, 6, 11, false, 30_000, loss, true));
        assert!(last <= 240_000);
    }
}

/// A lamp set up into another mesh of the same number, on a
/// third channel. Six short starts (power_rhythm_core.h) change nothing by
/// themselves; what the app may do then (mesh_ffi.rs
/// `way_out_lets_one_connection_leave_once`: set it up anew) brings it back into its own: with
/// the secret beside the other mesh, or without it once that is gone.
#[test]
fn a_lamp_moves_back_into_its_own_mesh() {
    for secret in [true, false] {
        ten(&format!("back into its own mesh, with the secret {secret}"), |seed| {
            let mut w = room(4, seed);
            let c = creds(&w);
            for i in 0..2 {
                w.nodes[i].radio_ch = 11;
                w.power_on(i, Some((&c, ProvisionSource::Factory)));
                w.nodes[i].stack.set_channel(11);
            }
            w.run_ms(10_000 + (seed * 377 % 2_000) as i64);
            w.unlock_and_sync(GW, SESSION, &[1], 10_000).unwrap();
            other_on(&mut w, 1, Mode::Open);
            let set_up = |w: &mut World, c: &Credentials| {
                w.nodes[2].radio_ch = 6;
                w.power_on(2, Some((c, ProvisionSource::App)));
                w.nodes[2].stack.set_channel(6);
                w.nodes[2].stack.search = true;
            };
            let bare = Credentials { site_secret: None, mesh_key: None, ..c };
            set_up(&mut w, &bare);
            let other = |w: &World| w.nodes[2].stack.membership.state.is_some_and(|s| s.epoch == 200);
            w.run_until(600_000, |w| other(w)).expect("the other mesh lets it in");
            for _ in 0..6 {
                w.reboot(2);
                w.run_ms(3_000);
                w.power_off(2);
                w.run_ms(2_000);
            }
            w.reboot(2);
            w.run_ms(5_000);
            assert!(other(&w), "seed {seed}: the starts alone change nothing");
            if !secret {
                w.power_off(3);
            }
            w.nodes[2].stack.leave();
            assert!(!is_member(&w, 2) && w.nodes[2].stack.membership.state.is_none());
            set_up(&mut w, if secret { &c } else { &bare });
            let t0 = w.now();
            if !secret {
                w.run_until(600_000, |w| w.nodes[GW].pending().iter().any(|p| p.node == id(2)))?;
                let p = *w.nodes[GW].pending().iter().rev().find(|p| p.node == id(2)).unwrap();
                let t = w.local(GW);
                w.nodes[GW].stack.admit(t, CONN, &p).unwrap();
            }
            let own = |w: &World| w.nodes[2].stack.membership.state.is_some_and(|s| s.epoch == EPOCH_FIRST && s.channel == 11 && s.mesh_key == site_mesh_key(&SITE, w.mesh_id)) && is_member(w, 2);
            w.run_until(600_000, |w| own(w))?;
            let ms = (w.now() - t0) / 1000;
            w.run_ms(60_000);
            assert!(own(&w), "seed {seed}: it stays");
            let t = w.local(GW);
            w.nodes[GW].stack.send_control_collect(t, CONN, 9_100, Targets::All, &set_uniforms_msg(&[(3, 0.5)], true, 0), 23, 3_000_000).expect("sent");
            w.run_ms(5_000);
            assert_eq!(member_state(&w, 2).0.get(&3), Some(&0.5), "seed {seed}: it does what its own mesh says");
            Some(ms)
        });
    }
}

// ---- A phone always gets in over Bluetooth (ble_leg.rs LASTING_LINKS off, as shipped) ----

/// How often each lamp's one Bluetooth connection is free for a phone.
struct PhoneWatch {
    who: Vec<usize>,
    /// Per lamp, in 100 ms: taken since, free since, the longest wait for a free 3 s.
    run: Vec<(i64, i64, i64)>,
}

impl PhoneWatch {
    /// A phone is in within 3 s of the lamp advertising (five times a second).
    const IN: i64 = 30;

    fn new(who: &[usize]) -> Self {
        PhoneWatch { who: who.to_vec(), run: vec![(0, 0, 0); who.len()] }
    }

    fn run(&mut self, w: &mut World, ms: i64) {
        for _ in 0..ms / 100 {
            w.run_ms(100);
            for (k, &i) in self.who.iter().enumerate() {
                let taken = w.ble.links.iter().any(|l| l.0 == i || l.1 == i) || w.nodes[i].stack.node.backhaul.ble.connecting.is_some();
                let (wait, free, most) = &mut self.run[k];
                *free = if taken { 0 } else { *free + 1 };
                *wait = if *free >= Self::IN { 0 } else { *wait + 1 };
                *most = (*most).max(*wait);
            }
        }
    }

    /// Run until `f`, watching.
    fn until(&mut self, w: &mut World, ms: i64, mut f: impl FnMut(&World) -> bool) -> bool {
        for _ in 0..ms / 100 {
            self.run(w, 100);
            if f(w) {
                return true;
            }
        }
        false
    }

    /// Whenever a phone tries, it is in within 30 s, at every lamp.
    fn check(&self, name: &str) {
        for (k, &i) in self.who.iter().enumerate() {
            let most = self.run[k].2 as f64 / 10.0;
            eprintln!("phone: {name}: lamp {i} in after {most} s at most");
            assert!(most <= 30.0, "{name}: no phone gets into lamp {i} for {most} s");
        }
    }
}

/// `n` lamps in one mesh, all in Bluetooth range, an app on the first one that then leaves.
/// Those in `off` are away while the key changes. `air`: they hear each other on Wi-Fi.
fn phone_world(n: usize, seed: u64, off: &[usize], air: bool) -> World {
    let mut w = room(n, seed);
    let all: Vec<usize> = (0..n).collect();
    let c = creds(&w);
    form(&mut w, &all, &c, 300, 20_000);
    w.unlock_and_sync(GW, SESSION, &all[1..], 10_000).expect("synced");
    for i in 0..n {
        for j in i + 1..n {
            w.ble_range(i, j, -55 - (i + j) as i8);
        }
    }
    w.ble.session = vec![false; n];
    w.ble.session[GW] = true;
    for &i in off {
        w.power_off(i);
    }
    if !off.is_empty() {
        let (mk, ss) = ([0x3cu8; 16], [0xc3u8; 32]);
        let order = RekeyOrder::sign(&w.admin, w.mesh_id, 2, &mk, &ss, 1, &[[9; 8]]);
        let t = w.local(GW);
        w.nodes[GW].stack.rotate(t, CONN, order, &mk, &ss, &[], &mut |_| {}).expect("rotate");
        let on: Vec<usize> = (0..n).filter(|i| !off.contains(i)).collect();
        w.run_until(30_000, |w| on.iter().all(|&i| w.nodes[i].stack.node.guard.epoch() == Some(2))).expect("new key");
        w.run_ms(70_000);
    }
    if !air {
        for i in 0..n {
            for j in i + 1..n {
                w.air.link(i, j, None);
            }
        }
    }
    for &i in off {
        w.reboot(i);
    }
    w.ble.session[GW] = false;
    w
}

/// Half an hour in each case: a phone gets into every lamp within 30 s, at any time. With
/// lasting links on it never got in where the lamps don't hear each other on Wi-Fi.
#[test]
fn a_phone_gets_into_every_lamp_of_a_mesh() {
    let min30 = 30 * 60_000;
    for seed in [3, 4] {
        for air in [true, false] {
            for (n, off) in [(2, vec![1]), (4, vec![3]), (4, vec![2, 3])] {
                let mut w = phone_world(n, seed, &off, air);
                let mut p = PhoneWatch::new(&(0..n).collect::<Vec<_>>());
                p.run(&mut w, min30);
                p.check(&format!("seed {seed}, {n} lamps, old key {off:?}, Wi-Fi between them {air}"));
                assert_eq!(w.ble.stats.links_made, 0);
            }
            for n in [2, 4] {
                let mut w = phone_world(n, seed, &[], air);
                let mut p = PhoneWatch::new(&(0..n).collect::<Vec<_>>());
                p.run(&mut w, min30);
                p.check(&format!("seed {seed}, {n} lamps, one key, Wi-Fi between them {air}"));
                assert_eq!(w.ble.stats.links_made, 0);
            }
        }
        // Their router is gone and each is on a channel of its own.
        let mut w = phone_world(3, seed, &[], true);
        for (i, ch) in [(0, 1), (1, 6), (2, 11)] {
            w.nodes[i].radio_ch = ch;
            w.nodes[i].stack.set_channel(ch);
        }
        let mut p = PhoneWatch::new(&[0, 1, 2]);
        p.run(&mut w, min30);
        p.check(&format!("seed {seed}, lost router, three channels"));
        // The same mesh number from elsewhere, one lamp alone.
        let mut w = room(3, seed);
        let c = creds(&w);
        let other = Credentials { site_secret: Some([0x77; 32]), ..creds(&w) };
        w.air.link(0, 2, None);
        w.air.link(1, 2, None);
        form(&mut w, &[0, 1], &c, 300, 20_000);
        form(&mut w, &[2], &other, 300, 20_000);
        w.ble_range(0, 2, -55);
        let mut p = PhoneWatch::new(&[0, 2]);
        p.run(&mut w, min30);
        p.check(&format!("seed {seed}, the same mesh number from elsewhere"));
    }
}

/// An app on the gateway, one member, and a new lamp on another Wi-Fi channel, in Bluetooth
/// range of the member only.
fn new_lamp_elsewhere(seed: u64) -> World {
    let mut w = room(3, seed);
    let c = creds(&w);
    form(&mut w, &[0, 1], &c, 300, 15_000);
    let home = w.nodes[GW].stack.membership.state.unwrap().channel;
    w.nodes[0].radio_ch = home;
    w.nodes[1].radio_ch = home;
    w.nodes[2].radio_ch = if home == 11 { 1 } else { 11 };
    w.unlock_and_sync(GW, SESSION, &[1], 10_000).expect("b syncs");
    w.ble.session = vec![true, false, false];
    w.ble_range(1, 2, -58);
    w.nodes[2].stack.disco.hello = true;
    w.power_on(2, None);
    w
}

/// List the new lamp of [`new_lamp_elsewhere`] and send it an invite.
fn list_and_invite(w: &mut World, p: &mut PhoneWatch) {
    let t = w.local(GW);
    w.nodes[GW].stack.watch_nearby(t, true);
    for _ in 0..30 {
        assert!(p.until(w, 60_000, |w| w.nodes[GW].stack.gw_nearby.get(id(2)).is_some_and(|l| l.e.has_key)), "listed over Bluetooth");
        let l = *w.nodes[GW].stack.gw_nearby.get(id(2)).unwrap();
        let cmd = sign_invite(w, &w.admin, id(2), l.e.key_hash, l.e.nonce);
        let t = w.local(GW);
        // Its number of now: with an old one the app reads the list again and asks once more.
        if w.nodes[GW].stack.invite(t, CONN, cmd).is_ok() {
            return;
        }
        p.run(w, 5_000);
        let t = w.local(GW);
        w.nodes[GW].stack.watch_nearby(t, true);
    }
    panic!("no invite went out");
}

/// An invite over a short link is enough: the new lamp takes the mesh's channel from it and is
/// in the mesh over Wi-Fi once the link has ended. At no time is a phone kept out for long.
#[test]
fn a_new_lamp_on_another_channel_joins_over_a_short_link() {
    for seed in 71..79 {
        for old_build in [false, true] {
            let mut w = new_lamp_elsewhere(seed);
            w.nodes[2].stack.node.backhaul.ble.lasting = old_build;
            let mut p = PhoneWatch::new(&[1, 2]);
            p.run(&mut w, 30_000);
            assert_eq!(w.ble.stats.links_made, 0, "nobody lists it: no link");
            list_and_invite(&mut w, &mut p);
            assert!(p.until(&mut w, 60_000, |w| is_member(w, 2)), "seed {seed}: joined");
            let t = w.local(GW);
            w.nodes[GW].stack.watch_nearby(t, false);
            assert!(p.until(&mut w, 60_000, |w| w.nodes[2].synced(SESSION) && w.ble.links.is_empty()), "seed {seed}: in the mesh without a link");
            w.run_ms(2_000);
            control(&mut w, 0x7e01, Targets::All);
            assert!(p.until(&mut w, 3_000, |w| w.nodes[2].controls().iter().any(|c| c.2 == 0x7e01)), "control over Wi-Fi");
            let made = w.ble.stats.links_made;
            p.run(&mut w, 30 * 60_000);
            p.check(&format!("seed {seed}, invited, old build {old_build}"));
            assert_eq!(w.ble.stats.links_made, made, "no link afterwards");
        }
    }
}

/// The same, broken off: the new lamp loses its power, or the inviting one does, or nothing
/// crosses the link. Both stay reachable, and the lamp can be invited again.
#[test]
fn an_invite_broken_off_keeps_no_phone_out() {
    for seed in 81..87 {
        for case in ["new lamp off", "inviting lamp off", "silent link", "silent from the start"] {
            let mut w = new_lamp_elsewhere(seed);
            let mut p = PhoneWatch::new(&[1, 2]);
            list_and_invite(&mut w, &mut p);
            let start = case == "silent from the start";
            assert!(p.until(&mut w, 60_000, |w| w.ble_linked(1, 2) && (start || w.nodes[1].stack.invite_rx.stats.delivered > 0) || is_member(w, 2)), "under way");
            let gone = match case {
                "new lamp off" => Some(2),
                "inviting lamp off" => Some(1),
                _ => None,
            };
            if let Some(g) = gone {
                w.power_off(g);
                // The other end notices by the connection's supervision timeout.
                p.run(&mut w, 4_000);
                w.ble_drop(g);
            } else {
                w.ble.mute_until = w.now() + 120_000_000;
            }
            p.run(&mut w, 120_000);
            if let Some(g) = gone {
                w.reboot(g);
            }
            p.run(&mut w, 28 * 60_000);
            p.check(&format!("seed {seed}, {case}"));
            if !is_member(&w, 2) {
                if gone == Some(1) {
                    w.unlock_and_sync(GW, SESSION, &[1], 15_000).expect("b is back");
                }
                w.nodes[2].stack.disco.hello = true;
                list_and_invite(&mut w, &mut p);
                assert!(p.until(&mut w, 90_000, |w| is_member(w, 2)), "seed {seed}, {case}: joined at the second invite");
            }
        }
    }
}
