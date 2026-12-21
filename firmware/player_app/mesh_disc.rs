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
    let d = duties(&Situation { in_mesh, gateway: in_mesh && session, session, linked: false, orphan: false, asked: m.stack.nearby_asked(now_us), invitable });
    let s = &mut m.stack;
    s.disco.hello = d.hello;
    s.disco.flags = (invitable as u8 * HELLO_INVITABLE) | (d.busy as u8 * HELLO_BUSY) | (m.touch as u8 * HELLO_TOUCH);
    let scan = d.scan_permille.min(m.disc_scan_cap);
    m.disc_scan = scan;
    if d.beacon && !beacon.is_null() {
        let b = s.beacon(in_mesh && session, invitable, d.busy, false).encode();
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

/// The `[inv]` MESH INFO line (design §6).
pub(crate) fn report_invite(m: &Mesh, now: i64, w: &mut Buf<'_>) -> bool {
    let x = &m.stack.invite_rx;
    let st = &x.stats;
    write!(
        w,
        "[inv] window_ms={} held={} heard={} not_mine={} stale={} foreign={} held_n={} confirmed={} bad_sig={} accepted={} carried={} delivered={}",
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
}
