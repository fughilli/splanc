//! Discovery on the netstack player (docs/design/mesh-discovery-invite.md §5): what this
//! lamp's BLE advert says about it (the presence beacon), how much it scans, its Wi-Fi
//! presence hellos, and the beacons its scans hear. The transport (mesh_glue.h) calls
//! [`ns_mesh_discovery`] once per mesh pass and drains the BLE controller's beacon ring into
//! [`ns_mesh_ble_beacon`]; everything else is the stack's (`splanc_mesh::discovery`).
//!
//! The control-link rule (design §8) is [`duties`]'s: the gateway (a lamp with an app
//! connection, wss or BLE) never scans and drops its beacon while connected; any lamp with
//! a control session never scans. Nothing here takes a lamp off its Wi-Fi channel.

use core::fmt::Write;

use splanc_mesh::ble_leg::{BleTx, LinkRole, Order};
use splanc_mesh::discovery::{duties, Beacon, Situation, HELLO_BUSY, HELLO_INVITABLE, HELLO_TOUCH};

use crate::{Buf, Mesh};

/// A lamp in no mesh accepts its first invite at any time (desk D-911, design §6.4); one set
/// to require a confirmation only in this window after power-on or a confirmation.
pub const PAIRING_WINDOW_US: i64 = splanc_mesh::invite::PAIRING_WINDOW_US;

/// This pass's discovery duties. Writes the 5-byte beacon into `beacon` and returns
/// `scan_permille << 16 | beacon_on`: the transport puts the beacon in the advert (or takes
/// it out) and sets the controller's scan duty.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_discovery(m: *mut Mesh, now_us: i64, beacon: *mut u8) -> u32 {
    let m = &mut *m;
    let in_mesh = m.stack.membership.state.is_some();
    let session = m.conns != 0;
    let invitable = !in_mesh && m.stack.invite_rx.invitable(now_us);
    // The BLE leg (design §7.2): a link to ask for or close; an orphan member scans for a parent.
    let orphan = m.stack.plan_ble(now_us, session);
    let linked = m.stack.node.backhaul.ble.link.is_some();
    let linkable = m.stack.node.backhaul.ble.linkable() && !session;
    let relink = m.stack.node.backhaul.ble.relinking(now_us);
    let d = duties(&Situation { in_mesh, gateway: in_mesh && session, session, linked, orphan, relink, on_router: m.ap_bssid != [0; 6], asked: m.stack.nearby_asked(now_us), invitable });
    let s = &mut m.stack;
    s.disco.hello = d.hello;
    s.disco.flags = (invitable as u8 * HELLO_INVITABLE) | (d.busy as u8 * HELLO_BUSY) | (m.touch as u8 * HELLO_TOUCH);
    let scan = d.scan_permille.min(m.disc_scan_cap);
    m.disc_scan = scan;
    if d.beacon && !beacon.is_null() {
        // On a member's beacon the invitable bit means "wants a BLE parent".
        let b = s.beacon(in_mesh && session, invitable || (in_mesh && orphan), d.busy, linkable).encode();
        core::slice::from_raw_parts_mut(beacon, Beacon::LEN).copy_from_slice(&b);
    }
    (scan as u32) << 16 | d.beacon as u32
}

/// One beacon a scan heard: `rec` = {advertiser address 6, rssi 1, beacon 5}
/// (improv_ble_netstack.cpp's ring).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ble_beacon(m: *mut Mesh, rec: *const u8, now_us: i64) {
    let m = &mut *m;
    let r = core::slice::from_raw_parts(rec, 12);
    let Some(b) = Beacon::decode(&r[7..]) else { return };
    let mut addr = [0u8; 6];
    addr.copy_from_slice(&r[..6]);
    m.stack.hear_beacon(now_us, addr, r[6] as i8, &b);
}

/// A BLE link event (improv_ble_netstack.cpp, blehost ns_ble_mesh_event): 1 up as central,
/// 2 up as peripheral, 3 down (or the attempt failed). `addr`: the peer's BLE address.
/// 4: the last time beacon had arrived at `now_us` (the controller's report).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ble_event(m: *mut Mesh, ev: u32, addr: *const u8, now_us: i64) {
    let m = &mut *m;
    if ev == 4 {
        return m.stack.node.backhaul.ble.delivered(now_us);
    }
    let a = if addr.is_null() { [0; 6] } else { *(addr as *const [u8; 6]) };
    let rssi = m.stack.ble_rssi(a, now_us).unwrap_or(-70);
    let b = &mut m.stack.node.backhaul.ble;
    let why = b.connecting.map(|c| c.1);
    match ev {
        1 => b.link_up(now_us, LinkRole::Central, a, rssi),
        2 => b.link_up(now_us, LinkRole::Peripheral, a, rssi),
        _ => {
            b.link_down(now_us);
            crate::free_link_mem(b);
        }
    }
    // Up: the link's ring is allocated now (not held in the mesh's block). None to be had:
    // the link is closed again rather than left up with nothing to send through.
    if matches!(ev, 1 | 2) && b.link.is_some() && !crate::lend_link_mem(b) {
        b.close();
        m.log(format_args!("[mesh] ble link: no {}-byte ring, closing", core::mem::size_of::<splanc_mesh::ble_leg::LinkMem>()));
        return;
    }
    let l = b.link;
    match (ev, l) {
        (1 | 2, Some(l)) => m.log(format_args!(
            "[mesh] ble link up: {} {:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x} why={:?} rssi={}",
            if ev == 1 { "central to" } else { "peripheral of" },
            a[5], a[4], a[3], a[2], a[1], a[0], l.why, rssi
        )),
        _ => m.log(format_args!("[mesh] ble link down (was {:?})", why)),
    }
}

/// A frame is handed over at most this long after the connection event that brought it: a loop
/// pass, or a slow one.
const BLE_RX_LAG_MAX_US: i64 = 100_000;

/// One mesh frame the BLE link delivered: 1 if the mesh took it. `event_us`: when the
/// connection event that brought it began (0: unknown), which is its arrival for mesh time.
/// `now_us` would add the wait for the loop pass: up to a render, and nearly the same every
/// time, because a 50 ms interval is four 12.5 ms frames.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ble_rx(m: *mut Mesh, frame: *const u8, len: u32, now_us: i64, event_us: i64) -> u32 {
    let known = event_us > 0 && (0..=BLE_RX_LAG_MAX_US).contains(&(now_us - event_us));
    let rx_us = if known { event_us } else { now_us };
    (*m).stack.node.backhaul.on_ble_at(now_us, rx_us, core::slice::from_raw_parts(frame, len as usize)) as u32
}

/// The BLE leg's next order: 1 connect to `addr` (3: leaving Wi-Fi most of the radio), 2 close
/// the link (or the attempt), 0 none.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ble_order(m: *mut Mesh, addr: *mut u8) -> u32 {
    match (*m).stack.node.backhaul.ble.take_order() {
        Some(Order::Connect { addr: a, gentle, .. }) => {
            core::ptr::copy_nonoverlapping(a.as_ptr(), addr, 6);
            if gentle {
                3
            } else {
                1
            }
        }
        Some(Order::Disconnect) => 2,
        None => 0,
    }
}

/// The firmware's GATT pipe for [`WithBle::flush_ble`]: callbacks into the BLE host, and the
/// link's connection-event timing for the time stamp.
struct FwBle {
    send: extern "C" fn(*const u8, u32) -> u32,
    ready: extern "C" fn() -> u32,
    now_us: i64,
    anchor_us: i64,
    interval_us: i64,
    confirms: bool,
    /// A time beacon went out whose arrival will be confirmed.
    time: core::cell::Cell<bool>,
}

/// A frame handed over this close to the next connection event waits for the one after.
const BLE_EVENT_MARGIN_US: i64 = 1_500;
/// The predicted departure's error (the anchor comes from the host's RX time of a packet).
const BLE_DEPART_ERR_US: i64 = 100;

impl BleTx for FwBle {
    fn ready(&self) -> bool {
        (self.ready)() != 0
    }
    fn send(&mut self, frame: &[u8]) -> bool {
        (self.send)(frame.as_ptr(), frame.len() as u32) != 0
    }
    fn departs_us(&self) -> Option<(i64, i64)> {
        let iv = self.interval_us;
        // A stale anchor (2 s: the link's clocks drift apart) gives no usable stamp.
        if iv <= 0 || self.anchor_us <= 0 || self.now_us - self.anchor_us > 2_000_000 {
            return None;
        }
        let k = (self.now_us + BLE_EVENT_MARGIN_US - self.anchor_us + iv - 1) / iv;
        Some((self.anchor_us + k.max(1) * iv, BLE_DEPART_ERR_US))
    }
    fn confirms(&self) -> Option<i64> {
        let yes = self.confirms && self.interval_us > 0;
        self.time.set(yes);
        yes.then_some(self.interval_us)
    }
}

/// Send what the tick queued for the BLE link (after the tick, on loopTask, like the IP
/// flush). `anchor_us` / `interval_us`: the start of the last connection event and the
/// interval (0: unknown). `confirms`: event 4 follows for each time beacon. Returns frames sent,
/// with bit 31 set if a time beacon now waits for that.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ble_flush(
    m: *mut Mesh,
    now_us: i64,
    anchor_us: i64,
    interval_us: i64,
    send: extern "C" fn(*const u8, u32) -> u32,
    ready: extern "C" fn() -> u32,
    confirms: bool,
) -> u32 {
    let m = &mut *m;
    if m.stack.node.backhaul.ble.tx_pending() == 0 {
        return 0;
    }
    let mut tx = FwBle { send, ready, now_us, anchor_us, interval_us, confirms, time: core::cell::Cell::new(false) };
    let n = m.stack.node.backhaul.flush_ble(now_us, &mut tx) as u32;
    n | (tx.time.get() as u32) << 31
}

/// The `[ble]` MESH INFO line (design §7).
pub(crate) fn report_ble(m: &Mesh, now: i64, w: &mut Buf<'_>) -> bool {
    let b = &m.stack.node.backhaul.ble;
    let st = &b.stats;
    let ts = &m.stack.time.stats;
    let link = b.link.map(|l| (l.role, l.why, l.node.unwrap_or(0), l.rssi, (now - l.up_us) / 1000, l.rx, l.tx));
    write!(
        w,
        "[ble] on={} air={} orphan={} link={:?} pending={} rx={} taken={} no_link={} not_splanc={} bad_src={} other_mesh={} limited={} full={} tx={} tx_err={} dropped={} drops={}/{}/{} once={} connects={} timeouts={} up={} down={} closed={} foreign={} silent={} prove_ms={}/{} link_beacons={} confirmed={}/{}/{}",
        b.enabled as u8,
        !m.radio.air_cut as u8,
        b.orphan(now, m.stack.may_orphan(now, m.conns != 0)) as u8,
        link,
        b.tx_pending(),
        st.rx, st.rx_taken, st.rx_no_link, st.rx_not_splanc, st.rx_bad_src, st.rx_other_mesh, st.rx_limited, st.rx_full,
        st.tx, st.tx_err, st.tx_dropped, st.dropped[0], st.dropped[1], st.dropped[2], st.tx_once, st.connects, st.connect_timeouts, st.links_up, st.links_down, st.closed_idle,
        st.closed_foreign, st.closed_silent, st.prove_ms, st.prove_ms_max,
        ts.link_beacons_tx,
        st.confirmed[0], st.confirmed[1], st.confirmed[2],
    )
    .is_ok()
}

/// The `[inv]` MESH INFO line (design §6).
pub(crate) fn report_invite(m: &Mesh, now: i64, w: &mut Buf<'_>) -> bool {
    let x = &m.stack.invite_rx;
    let st = &x.stats;
    write!(
        w,
        "[inv] window_ms={} held={} heard={} not_mine={} stale={} foreign={} held_n={} confirmed={} bad_sig={} accepted={} carried={} delivered={} repeated={} inviting={:?}",
        (x.window_until_us - now).max(0) / 1000,
        x.held.is_some_and(|(_, until)| now < until) as u8,
        st.heard,
        st.not_mine,
        st.stale,
        st.foreign,
        st.held,
        st.confirmed,
        st.bad_sig,
        st.accepted,
        st.carried,
        st.delivered,
        st.repeated,
        m.stack.invites().next().map(|i| (i.target, i.state, i.sends)),
    )
    .is_ok()
}

/// An invite is held for a physical confirmation (outside the pairing window, in time): the
/// lamp's touch sensor confirms it instead of toggling the lamp (main.cpp poll_power).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_invite_held(m: *mut Mesh, now_us: i64) -> u32 {
    (*m).stack.invite_rx.held.is_some_and(|(_, until)| now_us < until) as u32
}

/// A physical confirmation (console `MESH CONFIRM`, a touch on a lamp with a sensor): 1 if it
/// released a held invite.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_confirm(m: *mut Mesh, now_us: i64) -> u32 {
    (*m).stack.confirm_invite(now_us) as u32
}

/// The `[disc]` MESH INFO line.
pub(crate) fn report(m: &Mesh, now: i64, w: &mut Buf<'_>) -> bool {
    let d = &m.stack.disco;
    let ago = |t: i64| (now - t) / 1000;
    write!(
        w,
        "[disc] hello={} scan={} kind={} ch={} flags={:x} sent={} heard={} beacons={} bad={} last_hello={:04x}@{}ms rssi={} last_beacon={:04x}@{}ms tag={:04x} role={} rssi={}",
        d.hello as u8,
        m.disc_scan,
        d.kind as u8,
        d.channel,
        d.flags,
        d.stats.hellos_sent,
        d.stats.hellos_heard,
        d.stats.beacons_heard,
        d.stats.bad,
        d.last_hello.map_or(0, |h| h.0),
        d.last_hello.map_or(-1, |h| ago(h.2)),
        d.last_hello.map_or(0, |h| h.1),
        d.last_beacon.map_or(0, |b| b.0.node),
        d.last_beacon.map_or(-1, |b| ago(b.2)),
        d.last_beacon.map_or(0, |b| b.0.mesh_tag),
        d.last_beacon.map_or(0, |b| b.0.role as u8),
        d.last_beacon.map_or(0, |b| b.1),
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use splanc_mesh::discovery::{Beacon, Kind, Role};

    #[test]
    fn a_lamp_in_no_mesh_says_hello_advertises_and_scans_and_hears_beacons() {
        let mut block = std::vec![0u8; crate::ns_mesh_size() as usize];
        let mac = [0x02, 0x5c, 0, 0, 0x12, 0x34];
        let m = unsafe { crate::ns_mesh_create(block.as_mut_ptr(), crate::ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        assert!(!m.is_null());
        let mut b = [0u8; 5];
        let r = unsafe { super::ns_mesh_discovery(m, 1_000, b.as_mut_ptr()) };
        assert_eq!(r & 1, 1, "beacon on");
        assert_eq!(r >> 16, splanc_mesh::discovery::SCAN_DUTY_DEFAULT as u32);
        let beacon = Beacon::decode(&b).unwrap();
        assert_eq!((beacon.role, beacon.invitable, beacon.busy, beacon.mesh_tag, beacon.kind), (Role::None, true, false, 0, Kind::C6));
        assert!(unsafe { (*m).stack.disco.hello });
        // An app connects (onboarding): no scan, beacon busy; past the pairing window it is
        // still invitable (D-911: the first invite at any time) unless it requires a
        // confirmation.
        unsafe { crate::mesh_gw::ns_mesh_conns(m, 1, 0) };
        let r = unsafe { super::ns_mesh_discovery(m, super::PAIRING_WINDOW_US + 1, b.as_mut_ptr()) };
        assert_eq!(r >> 16, 0, "a controlled lamp never scans");
        let beacon = Beacon::decode(&b).unwrap();
        assert!(beacon.busy && beacon.invitable);
        unsafe { (*m).stack.invite_rx.require_confirm = true };
        unsafe { super::ns_mesh_discovery(m, super::PAIRING_WINDOW_US + 1, b.as_mut_ptr()) };
        assert!(!Beacon::decode(&b).unwrap().invitable, "requires a confirmation: past its window");
        // A beacon from the controller's ring.
        let mut rec = [0u8; 12];
        rec[..6].copy_from_slice(&[1, 2, 3, 4, 5, 0xC6]);
        rec[6] = (-55i8) as u8;
        rec[7..].copy_from_slice(&Beacon { role: Role::Member, mesh_tag: 0xBEEF, node: 0x0042, ..Beacon::default() }.encode());
        unsafe { super::ns_mesh_ble_beacon(m, rec.as_ptr(), 2_000) };
        let d = unsafe { &(*m).stack.disco };
        assert_eq!(d.stats.beacons_heard, 1);
        assert_eq!(d.last_beacon.map(|b| (b.0.node, b.0.mesh_tag, b.1)), Some((0x42, 0xBEEF, -55)));
        unsafe { crate::ns_mesh_destroy(m) };
    }

    /// The link's ring is allocated when a link comes up and freed when it goes down; the
    /// mesh's block holds neither it nor the leg (see mesh_ffi.rs `Stack`).
    #[test]
    fn a_link_borrows_its_ring_only_while_up() {
        let mut block = std::vec![0u8; crate::ns_mesh_size() as usize];
        let mac = [0x02, 0x5c, 0, 0, 0x12, 0x35];
        let m = unsafe { crate::ns_mesh_create(block.as_mut_ptr(), crate::ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        assert!(!m.is_null());
        let leg = |m: *mut crate::Mesh| unsafe { &*(*m).stack.node.backhaul.ble };
        // The leg is not in the block.
        let (lo, hi) = (block.as_ptr() as usize, block.as_ptr() as usize + block.len());
        let at = leg(m) as *const _ as usize;
        assert!(at < lo || at >= hi, "the BLE leg lives outside the mesh block");
        assert!(!leg(m).has_mem());
        let peer = [1u8, 2, 3, 4, 5, 0xC6];
        unsafe { super::ns_mesh_ble_event(m, 2, peer.as_ptr(), 1_000) };
        assert!(leg(m).link.is_some() && leg(m).has_mem(), "up: ring lent");
        unsafe { super::ns_mesh_ble_event(m, 3, peer.as_ptr(), 2_000) };
        assert!(leg(m).link.is_none() && !leg(m).has_mem(), "down: ring freed");
        // Up again, then the mesh goes off with the link up: destroy frees both.
        unsafe { super::ns_mesh_ble_event(m, 1, peer.as_ptr(), 3_000) };
        assert!(leg(m).has_mem());
        unsafe { crate::ns_mesh_destroy(m) };
    }
}
