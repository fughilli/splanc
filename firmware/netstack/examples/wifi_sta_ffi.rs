//! Combined heapless MAC RX+TX FFI (Milestone 2). Exposes frame-level send/recv
//! over our reverse-engineered descriptor rings so the C driver can run the STA
//! association exchange (auth -> assoc) with real frames on silicon:
//!   * `ns_mac_rx_install` — install our RX ring + arm RX (M0b).
//!   * `ns_mac_recv` — reap + return the next 802.11 frame, RX-header stripped.
//!   * `ns_mac_send` — transmit an 802.11 frame via our TX recipe (M1b).

#![no_std]
#![allow(static_mut_refs)]

use ledmapper_bss::BssOption;
use ledmapper_netstack::lmac;
use ledmapper_netstack::mac::{csi_len, csi_room, rx_frame, RxRing, SideQueue, CSI_AT, CSI_USED};
use ledmapper_netstack::{ftm, p2p, tx};
use ledmapper_netstack::sta::{Out, Sta};
use ledmapper_netstack::tx::TxRing;
use ledmapper_netstack::wpa::PmkDeriv;

const RX_SLOTS: usize = 16;
static mut RX: RxRing<RX_SLOTS> = RxRing::new();
/// Set while loopTask is inside an RX-ring operation (recv / pending / install). The only
/// other user of the ring is `ns_mac_rx_shed`, called from the higher-priority esp_timer
/// task on this single-core chip: it can preempt loopTask but never be preempted by it, so
/// seeing the flag clear means loopTask is not mid-operation, and it skips otherwise.
static RX_BUSY: core::sync::atomic::AtomicBool = core::sync::atomic::AtomicBool::new(false);
/// Frames freed by `ns_mac_rx_shed` (read + reset by `ns_mac_rx_shed_count`).
static mut RX_SHED: u32 = 0;
/// Kept frames moved off the ring's head while loopTask was stalled (`ns_mac_rx_shed`), so
/// the ring keeps draining behind them in arrival order; always served before the ring.
/// Whole reaped buffers (RX vector included): ~3 full-size frames or dozens of small ones.
static mut RX_SIDE: SideQueue<6144> = SideQueue::new();
/// Frames moved into `RX_SIDE` / kept frames that found it full (read + reset with the
/// shed count).
static mut RX_SIDE_MOVED: u32 = 0;
static mut RX_SIDE_FULL: u32 = 0;
/// Shed passes that stopped at a kept head frame, by kind (see `ns_mac_rx_shed`).
static mut RX_HEAD_KEPT: [u32; 5] = [0; 5];

/// Copy + reset the head-kept histogram into `out[0..5]`.
#[no_mangle]
pub extern "C" fn ns_mac_rx_head_kept(out: *mut u32) {
    unsafe {
        for i in 0..5 {
            *out.add(i) = RX_HEAD_KEPT[i];
            RX_HEAD_KEPT[i] = 0;
        }
    }
}

struct RxGuard;
impl RxGuard {
    fn take() -> Self {
        RX_BUSY.store(true, core::sync::atomic::Ordering::SeqCst);
        RxGuard
    }
}
impl Drop for RxGuard {
    fn drop(&mut self) {
        RX_BUSY.store(false, core::sync::atomic::Ordering::SeqCst);
    }
}
static mut TX: TxRing<4> = TxRing::new();

/// Per-STA 802.11 transmit sequence number (12-bit, mod 4096). IEEE 802.11 §9.2.4.4
/// requires it to increment once per transmitted MSDU; a receiver's duplicate cache
/// keyed on (Address2, SeqNum, FragNum) discards repeats (§10.3.2.14). This stack used
/// to leave Sequence Control = 0 on every frame — lenient Linux mac80211 APs tolerate
/// it, but strict commercial APs ACK the first frame then drop all the rest (incl. the
/// DHCP DISCOVERs) as retransmissions, so DORA never completed. ns_mac_send/_sec stamp
/// the next value into every mgmt/data frame.
static mut TX_SEQ: u16 = 0;

/// Stamp the next transmit sequence number into a mgmt/data frame's Sequence Control
/// field (bytes 22-23: FragNum bits 3:0 = 0, SeqNum bits 15:4). Control frames (which
/// have no SC) and runts are left alone. Safe for CCMP frames: the CCMP AAD masks the
/// sequence number, so the MIC is unaffected and the receiver recomputes the same AAD.
unsafe fn stamp_tx_seq(f: &mut [u8]) {
    let ftype = f[0] & 0x0c; // 0x00 = management, 0x08 = data (0x04 = control: no SC)
    if f.len() >= 24 && (ftype == 0x00 || ftype == 0x08) {
        f[22] = ((TX_SEQ << 4) & 0xff) as u8;
        f[23] = (TX_SEQ >> 4) as u8;
        TX_SEQ = (TX_SEQ + 1) & 0x0fff;
    }
}

/// The sequence number the next stamped frame gets (0..4095).
#[no_mangle]
pub extern "C" fn ns_mac_tx_seq() -> u32 {
    unsafe { TX_SEQ as u32 }
}

/// Move the sequence counter (mod 4096). The transport owns its position: a per-boot
/// random start, carried across a soft reset, and jumped while an AP still holding our
/// previous boot's station ignores us (player_app/join_guard.h). Every mgmt/data frame
/// is stamped here, so a number written into a header by the caller never reaches the
/// air; this is the only way to set it.
#[no_mangle]
pub extern "C" fn ns_mac_set_tx_seq(seq: u32) {
    unsafe { TX_SEQ = (seq & 0x0fff) as u16 }
}
// BssOption (not Option): its empty state is all-zero, so these statics are .bss rather
// than .data (which the image would also carry in flash; see //firmware/bss).
static mut SUP: BssOption<Sta> = BssOption::NONE;

// Incremental PMK derivation (PBKDF2 c=4096 ~1.8s): driven in small chunks off the transport
// hot path so the BLE link stays serviced through the join. ns_pmk_begin latches ssid+pass the
// moment they arrive; ns_pmk_step is pumped each loop; the finished PMK is cached in PMK_READY and
// consumed by ns_wpa_init (fast, no derivation).
static mut PMK_DERIV: BssOption<PmkDeriv> = BssOption::NONE;
static mut PMK_READY: Option<[u8; 32]> = None;

/// Start incrementally deriving the PMK for `ssid`/`pass`. Call as soon as credentials are known.
#[no_mangle]
pub extern "C" fn ns_pmk_begin(ssid: *const u8, ssid_len: u32, pass: *const u8, pass_len: u32) {
    unsafe {
        let ssid = core::slice::from_raw_parts(ssid, ssid_len as usize);
        let pass = core::slice::from_raw_parts(pass, pass_len as usize);
        PMK_DERIV.set(PmkDeriv::new(pass, ssid));
        PMK_READY = None;
    }
}

/// Advance the PMK derivation by up to `chunk` HMAC-SHA1 iterations. Returns 1 once the PMK is
/// ready (cached for ns_wpa_init), 0 while more work remains. No-op/returns 1 if not begun.
#[no_mangle]
pub extern "C" fn ns_pmk_step(chunk: u32) -> u32 {
    unsafe {
        if PMK_READY.is_some() {
            return 1;
        }
        let Some(d) = PMK_DERIV.as_mut() else { return 1 };
        if d.step(chunk) {
            PMK_READY = Some(d.pmk());
            1
        } else {
            0
        }
    }
}

/// 1 if the precomputed PMK is ready for ns_wpa_init (so it won't block deriving), else 0.
#[no_mangle]
pub extern "C" fn ns_pmk_ready() -> u32 {
    unsafe { PMK_READY.is_some() as u32 }
}

/// Initialise the WPA2-PSK supplicant for the 4-way handshake: derive the PMK from
/// `ssid`/`pass` and set the peer/self MACs + this station's SNonce.
#[no_mangle]
pub extern "C" fn ns_wpa_init(
    ssid: *const u8,
    ssid_len: u32,
    pass: *const u8,
    pass_len: u32,
    ap: *const u8,
    self_mac: *const u8,
    snonce: *const u8,
) {
    unsafe {
        let ssid = core::slice::from_raw_parts(ssid, ssid_len as usize);
        let pass = core::slice::from_raw_parts(pass, pass_len as usize);
        let mut apm = [0u8; 6];
        let mut sm = [0u8; 6];
        let mut sn = [0u8; 32];
        core::ptr::copy_nonoverlapping(ap, apm.as_mut_ptr(), 6);
        core::ptr::copy_nonoverlapping(self_mac, sm.as_mut_ptr(), 6);
        core::ptr::copy_nonoverlapping(snonce, sn.as_mut_ptr(), 32);
        // Fast path: if the PMK was precomputed off the hot path (ns_pmk_begin/step), use it so we
        // don't freeze the loop deriving it here. Fall back to synchronous derivation otherwise
        // (e.g. a caller that never pumped ns_pmk_step) so the handshake still works.
        SUP.set(match PMK_READY {
            Some(pmk) => Sta::from_pmk(pmk, apm, sm, sn),
            None => Sta::new(ssid, pass, apm, sm, sn),
        });
    }
}

/// Feed a received EAPOL-Key frame (the raw 802.1X frame, starting `02 03 ..`, i.e.
/// after the 802.11 + LLC/SNAP headers) to the supplicant. Any reply (M2, then M4)
/// is written to `out`. Returns `(code << 16) | reply_len` where code is 0=nothing,
/// 1=send the reply, 2=send the reply (M4) and the 4-way is COMPLETE (keys installed).
#[no_mangle]
pub extern "C" fn ns_wpa_on_eapol(eapol: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_mut() else { return 0 };
        let frame = core::slice::from_raw_parts(eapol, len as usize);
        let code: u32 = match sup.on_eapol(frame) {
            Out::Send(_) => 1,
            Out::Connected => 2,
            Out::None => return 0,
        };
        let reply = sup.last_tx();
        let n = reply.len().min(cap as usize);
        core::ptr::copy_nonoverlapping(reply.as_ptr(), out, n);
        (code << 16) | (n as u32)
    }
}

/// An unprotected EAPOL frame on a link that is up: if it is the AP repeating message 3 (it
/// never got our message 4), writes message 4 to `out` and returns its length; else 0.
#[no_mangle]
pub extern "C" fn ns_wpa_on_m3_again(eapol: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_mut() else { return 0 };
        let n = sup.on_m3_again(core::slice::from_raw_parts(eapol, len as usize)).min(cap as usize);
        core::ptr::copy_nonoverlapping(sup.last_tx().as_ptr(), out, n);
        n as u32
    }
}

/// CCMP-protect an outbound data frame IN PLACE: `hdr` is the 802.11 header (Protected bit
/// set, 26 bytes for QoS Data); the LLC/SNAP + L3 payload is already at
/// `frame[hdr_len + 8..][..payload_len]` (`ccmp::ccmp_body_offset`). Writes the header and
/// the CCMP header in front of it, encrypts it in place and appends the MIC; `cap` is the
/// buffer's size from `frame`. Returns the MPDU length from `frame` (0 without keys or if
/// it doesn't fit).
#[no_mangle]
pub extern "C" fn ns_sta_encrypt_in_place(hdr: *const u8, hdr_len: u32, frame: *mut u8, payload_len: u32,
                                          cap: u32) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_mut() else { return 0 };
        let h = core::slice::from_raw_parts(hdr, hdr_len as usize);
        let f = core::slice::from_raw_parts_mut(frame, cap as usize);
        sup.encrypt_data_in_place(h, f, payload_len as usize) as u32
    }
}

/// CCMP-verify + decrypt an inbound protected data frame. Writes the plaintext
/// payload (LLC/SNAP + L3) to `out`; returns its length, or 0 on auth/parse failure.
#[no_mangle]
pub extern "C" fn ns_sta_decrypt(frame: *const u8, frame_len: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_ref() else { return 0 };
        let f = core::slice::from_raw_parts(frame, frame_len as usize);
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        sup.decrypt_data(f, o).unwrap_or(0) as u32
    }
}

// --- TCP client -------------------------------------------------------------
use ledmapper_netstack::tcp::{State, TcpConn};
use ledmapper_netstack::tcp_slots::TcpSlots;

/// Server connection slots (concurrent wss clients). One on the players, where RAM is
/// tight; the P4's C6 front end builds `wifi_sta_ffi_sessions<N>` (docs/design/p4-c6-split.md
/// §4.3.1). Every `ns_tcp_*` call below acts on the SELECTED slot (`ns_tcp_select`), except
/// `ns_tcp_on_ip`, which demuxes an inbound datagram to its own slot (`TcpSlots::route`).
#[cfg(not(feature = "sessions2"))]
const SLOTS: usize = 1;
#[cfg(feature = "sessions2")]
const SLOTS: usize = 2;

// Slots are BssOption (not Option): an empty table is all-zero, so TCPS is .bss rather
// than .data (see //firmware/bss).
static mut TCPS: TcpSlots<SLOTS> = TcpSlots::new();
static mut CUR: usize = 0;

/// The selected slot's connection.
unsafe fn cur() -> &'static mut BssOption<TcpConn> {
    &mut (*core::ptr::addr_of_mut!(TCPS)).slots[CUR]
}

/// How many server slots this build has.
#[no_mangle]
pub extern "C" fn ns_tcp_slots() -> u32 {
    SLOTS as u32
}

/// Select the slot the other `ns_tcp_*` calls act on (out of range: ignored).
#[no_mangle]
pub extern "C" fn ns_tcp_select(slot: u32) {
    unsafe {
        if (slot as usize) < SLOTS {
            CUR = slot as usize;
        }
    }
}

/// Open a TCP connection (src/dst are 4-byte IPv4). Builds the SYN into `out`.
#[no_mangle]
pub extern "C" fn ns_tcp_connect(src: *const u8, dst: *const u8, sport: u16, dport: u16,
                                 iss: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let s = core::slice::from_raw_parts(src, 4);
        let d = core::slice::from_raw_parts(dst, 4);
        let mut conn = TcpConn::new([s[0], s[1], s[2], s[3]], [d[0], d[1], d[2], d[3]], sport, dport, iss);
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        let n = conn.connect(o);
        cur().set(conn);
        n as u32
    }
}

/// Abort the current connection: writes an RST|ACK to its peer into `out` (0 when there
/// is no peer). Call before `ns_tcp_listen` reclaims the slot, so the peer learns its
/// socket is dead instead of finding out when it next sends (see TcpConn::abort).
#[no_mangle]
pub extern "C" fn ns_tcp_abort(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        c.abort(o) as u32
    }
}

/// Reclaim telemetry: writes (acked, snd_nxt, high-water) in payload bytes since the
/// handshake to `out[0..3]`; 0 when there is no connection.
#[no_mangle]
pub extern "C" fn ns_tcp_seq_diag(out: *mut u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_ref() else { return 0 };
        let d = c.seq_diag();
        core::slice::from_raw_parts_mut(out, 3).copy_from_slice(&d);
        1
    }
}

/// Open a passive TCP listener bound to `src`:`sport` (the WSS/TLS server path). The peer
/// is latched from the first inbound SYN; drive it with `ns_tcp_on_ip`.
#[no_mangle]
pub extern "C" fn ns_tcp_listen(src: *const u8, sport: u16, iss: u32) {
    unsafe {
        let s = core::slice::from_raw_parts(src, 4);
        let mut c = TcpConn::listen([s[0], s[1], s[2], s[3]], sport, iss);
        c.delay_ack = DELAY_ACK;
        cur().set(c);
    }
}

/// Delayed ACKs (`TcpConn::delay_ack`) for connections listened from now on, and the
/// ones that exist. The app must call `ns_tcp_ack_flush` for each slot every pass.
static mut DELAY_ACK: bool = false;
#[no_mangle]
pub extern "C" fn ns_tcp_set_delay_ack(on: u32) {
    unsafe {
        DELAY_ACK = on != 0;
        for c in (*core::ptr::addr_of_mut!(TCPS)).slots.iter_mut() {
            if let Some(c) = c.as_mut() {
                c.delay_ack = on != 0;
            }
        }
    }
}

/// Send the selected slot's deferred ACK, if no segment carried it (`TcpConn::ack_flush`).
#[no_mangle]
pub extern "C" fn ns_tcp_ack_flush(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        c.ack_flush(o) as u32
    }
}

/// Feed an inbound IPv4 datagram to the slot it belongs to (by the peer's address and
/// port; `TcpSlots::route`), whichever is selected. Writes any reply to `out`.
/// `now_ms` is the caller's millis() at arrival (RTT/RTO timing).
#[no_mangle]
pub extern "C" fn ns_tcp_on_ip(now_ms: u32, ip: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let i = core::slice::from_raw_parts(ip, len as usize);
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        (*core::ptr::addr_of_mut!(TCPS)).on_ip(now_ms, i, o) as u32
    }
}

/// Queue application data into the send window; returns bytes accepted (the caller
/// advances by that + retries the rest when ACKs free space). Emits nothing — pump with
/// `ns_tcp_pump_tx`.
#[no_mangle]
pub extern "C" fn ns_tcp_enqueue(data: *const u8, len: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let d = core::slice::from_raw_parts(data, len as usize);
        c.enqueue(d) as u32
    }
}

/// Free space in the send window right now (bytes the next enqueue would accept). Lets the
/// app shed best-effort traffic (unsolicited perf reports) when the window is busy, so the
/// critical RPC replies aren't starved behind it.
#[no_mangle]
pub extern "C" fn ns_tcp_tx_room() -> u32 {
    unsafe { cur().as_ref().map(|c| c.tx_room() as u32).unwrap_or(0) }
}

/// Whether the send side still holds data (queued or unacknowledged): the RTO and the
/// send window need servicing (`ns_tcp_tick` / `ns_tcp_pump_tx`) until it drains.
#[no_mangle]
pub extern "C" fn ns_tcp_tx_pending() -> u32 {
    unsafe { cur().as_ref().map(|c| c.tx_pending() as u32).unwrap_or(0) }
}

/// `ns_tcp_tx_pending` over every slot: 1 if any of them still holds send data.
#[no_mangle]
pub extern "C" fn ns_tcp_tx_pending_any() -> u32 {
    unsafe { (*core::ptr::addr_of!(TCPS)).slots.iter().any(|c| c.as_ref().is_some_and(|c| c.tx_pending())) as u32 }
}

/// Oldest unacked send sequence — advances on every peer ACK. The forward-progress
/// signal the reclaim watchdogs need so they fire only on a truly silent peer, never on
/// a healthy saturating stream (window full but snd_una climbing).
#[no_mangle]
pub extern "C" fn ns_tcp_snd_una() -> u32 {
    unsafe { cur().as_ref().map(|c| c.snd_una()).unwrap_or(0) }
}

/// Next expected receive sequence — advances when the peer sends us data. Lets the pre-WS
/// watchdog distinguish a live-but-slow handshake from a stalled one.
#[no_mangle]
pub extern "C" fn ns_tcp_rcv_nxt() -> u32 {
    unsafe { cur().as_ref().map(|c| c.rcv_nxt()).unwrap_or(0) }
}

/// Emit the next in-flight segment into `out` if the peer's window allows; returns its
/// length or 0. Call repeatedly to stream the window out (after enqueue + each loop).
#[no_mangle]
pub extern "C" fn ns_tcp_pump_tx(now_ms: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        c.pump_tx(now_ms, o) as u32
    }
}

/// Drive the stack's retransmit timer. Emits the in-flight segment (into `out`, returning
/// its length) when the RTO fires, else 0. The stack owns the RTO decision + backoff; the
/// caller only supplies a millisecond clock and carries the bytes. Loss is a stack concern,
/// not the application's — and the real remedy for BLE-induced loss is radio coexistence.
#[no_mangle]
pub extern "C" fn ns_tcp_tick(now_ms: u32, out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        c.tick(now_ms, o) as u32
    }
}

/// Emit a bare window-update ACK if the receive window re-opened since our last advertisement
/// (call after draining rx). Prevents a zero-window deadlock on large inbound transfers.
#[no_mangle]
pub extern "C" fn ns_tcp_window_ack(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let o = core::slice::from_raw_parts_mut(out, cap as usize);
        c.window_ack(o) as u32
    }
}

/// Received in-order application bytes not yet taken by `ns_tcp_recv` (0 = none / no
/// connection). The TLS BIO uses it to never hand mbedtls part of a record header.
#[no_mangle]
pub extern "C" fn ns_tcp_rx_avail() -> u32 {
    unsafe { cur().as_ref().map(|c| c.rx_data().len() as u32).unwrap_or(0) }
}

/// Copy any received application bytes into `out` and clear the buffer.
#[no_mangle]
pub extern "C" fn ns_tcp_recv(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(c) = cur().as_mut() else { return 0 };
        let d = c.rx_data();
        let n = d.len().min(cap as usize);
        core::ptr::copy_nonoverlapping(d.as_ptr(), out, n);
        c.take_rx_n(n);
        n as u32
    }
}

/// Arm/disarm graceful load-shedding for the selected server slot. Pass `true` ONLY when the
/// WS/TLS session is genuinely up and actively serving a client; pass `false` the instant the
/// app begins closing / reclaiming / re-listening (before close_notify). Only while armed AND
/// Established does a SYN from a DIFFERENT peer get fast-REJECTED (RST|ACK) instead of silently
/// dropped, so excess concurrent clients retry in ~1-2s. Never reject while closing/idle/
/// transitioning — that would reset the same client's post-WS cert-trust-page reconnect (the
/// reverted #199/#204 e2e regression). A fresh `ns_tcp_listen` resets the flag to false.
#[no_mangle]
pub extern "C" fn ns_tcp_set_serving_live(live: u32) {
    unsafe {
        if let Some(c) = cur().as_mut() {
            c.set_serving_live(live != 0);
        }
    }
}

/// The app's verdict that the live session is idle, so a new peer may take it over
/// instead of being refused (#444; tcp.rs `takeover_ok`).
#[no_mangle]
pub extern "C" fn ns_tcp_set_takeover_ok(ok: u32) {
    unsafe {
        if let Some(c) = cur().as_mut() {
            c.set_takeover_ok(ok != 0);
        }
    }
}

/// 1 when a new peer asked to take over the live session since the last call (cleared).
#[no_mangle]
pub extern "C" fn ns_tcp_take_takeover_request() -> u32 {
    unsafe { cur().as_mut().map(|c| c.take_takeover_request() as u32).unwrap_or(0) }
}

/// Copy the diagnostics counters, summed over the slots, into `out[0..10]`: rx data
/// segments, out-of-order (discarded), duplicate, truncated, zero-window ACKs, RTOs, fast
/// retransmits, segments dropped for a bad IP/TCP checksum, then `out[8..10]`: ACKs
/// deferred and bare deferred ACKs flushed (delayed ACK). Zeros when there is no
/// connection.
#[no_mangle]
pub extern "C" fn ns_tcp_stats(out: *mut u32) {
    unsafe {
        let mut v = [0u32; 10];
        for s in (*core::ptr::addr_of!(TCPS)).slots.iter().filter_map(|c| c.as_ref()).map(|c| c.stats) {
            let f = [
                s.rx_segs,
                s.rx_ooo,
                s.rx_dup,
                s.rx_trunc,
                s.zero_wnd,
                s.rto,
                s.fast_rexmit,
                s.rx_bad_csum,
                s.ack_deferred,
                s.ack_flushed,
            ];
            for (a, b) in v.iter_mut().zip(f) {
                *a = a.wrapping_add(b);
            }
        }
        core::ptr::copy_nonoverlapping(v.as_ptr(), out, v.len());
    }
}

fn state_code(c: Option<&TcpConn>) -> u32 {
    match c.map(|c| c.state) {
        Some(State::Closed) => 0,
        Some(State::SynSent) => 1,
        Some(State::Established) => 2,
        Some(State::FinWait) => 3,
        Some(State::Done) => 4,
        Some(State::Listen) => 5,
        Some(State::SynRcvd) => 6,
        None => 0,
    }
}

/// Connection state: 0=Closed 1=SynSent 2=Established 3=FinWait 4=Done 5=Listen 6=SynRcvd.
#[no_mangle]
pub extern "C" fn ns_tcp_state() -> u32 {
    unsafe { state_code(cur().as_ref()) }
}

/// Why the selected connection went Done (tcp::DoneWhy: 0 none, 1 RTO give-up, 2 the
/// peer's RST, 3 the peer's FIN, 4 aborted by us): the device log's close reason when the
/// layers above named none.
#[no_mangle]
pub extern "C" fn ns_tcp_done_why() -> u32 {
    unsafe { cur().as_ref().map(|c| c.done_why as u32).unwrap_or(0) }
}

/// `ns_tcp_state` of `slot`, without selecting it (0 when out of range).
#[no_mangle]
pub extern "C" fn ns_tcp_slot_state(slot: u32) -> u32 {
    unsafe { state_code((*core::ptr::addr_of!(TCPS)).slots.get(slot as usize).and_then(|c| c.as_ref())) }
}

/// Bytes sent and not yet acknowledged on a slot (snd_nxt - snd_una), leaving the selection
/// alone: the incident ring's snapshot (firmware/player_app/incident_ring.h), which may run
/// from another task or the panic handler, reads it. 0 for an empty slot.
#[no_mangle]
pub extern "C" fn ns_tcp_slot_inflight(slot: u32) -> u32 {
    unsafe {
        (*core::ptr::addr_of!(TCPS)).slots.get(slot as usize).and_then(|c| c.as_ref()).map_or(0, |c| {
            let d = c.seq_diag();
            d[1].wrapping_sub(d[0])
        })
    }
}

/// Copy the installed pairwise TK (16 bytes) into `out` for programming the hardware
/// crypto key slot. Returns 1 if keys are installed, 0 otherwise.
#[no_mangle]
pub extern "C" fn ns_sta_get_tk(out: *mut u8) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_ref() else { return 0 };
        let tk = sup.tk();
        core::ptr::copy_nonoverlapping(tk.as_ptr(), out, 16);
        1
    }
}

/// Diagnostic: report how the supplicant parses/verifies an EAPOL frame under the
/// current PTK, without mutating state. See `Supplicant::diag` for the bit layout.
#[no_mangle]
pub extern "C" fn ns_wpa_diag(eapol: *const u8, len: u32) -> u32 {
    unsafe {
        let Some(sup) = SUP.as_ref() else { return 0 };
        let frame = core::slice::from_raw_parts(eapol, len as usize);
        sup.diag_eapol(frame)
    }
}

/// AES self-test against the FIPS-197 AES-128 vector (validates the HW accelerator on
/// target / the SW cipher on host). Returns bit0 = encrypt OK, bit1 = decrypt OK.
#[no_mangle]
pub extern "C" fn ns_aes_selftest(out: *mut u8) -> u32 {
    use ledmapper_netstack::ccmp::Aes128;
    let key: [u8; 16] = [
        0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e,
        0x0f,
    ];
    let pt: [u8; 16] = [
        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee,
        0xff,
    ];
    let ct: [u8; 16] = [
        0x69, 0xc4, 0xe0, 0xd8, 0x6a, 0x7b, 0x04, 0x30, 0xd8, 0xcd, 0xb7, 0x80, 0x70, 0xb4, 0xc5,
        0x5a,
    ];
    let aes = Aes128::new(&key);
    let mut b = pt;
    aes.encrypt_block(&mut b);
    let enc_ok = b == ct;
    if !out.is_null() {
        unsafe { core::ptr::copy_nonoverlapping(b.as_ptr(), out, 16) };
    }
    aes.decrypt_block(&mut b);
    let dec_ok = b == pt;
    (enc_ok as u32) | ((dec_ok as u32) << 1)
}

/// Install our RX descriptor ring and arm RX (the C shim has already brought the
/// PHY/clock/channel up via the vendor blob and put the MAC in promiscuous filter).
#[no_mangle]
pub extern "C" fn ns_mac_rx_install() {
    let _g = RxGuard::take();
    unsafe {
        lmac::datapath::disable_rx();
        RX.install();
        lmac::datapath::enable_rx();
    }
}

/// Reap the RX ring and copy the next completed 802.11 frame (past the 92-byte
/// hardware RX vector header) into `out`. Returns its length, or 0 if none ready.
/// RX-ring diagnostics: (high-water of frames waiting in the ring at a poll, polls that
/// found it completely full). Read + reset by `ns_mac_rx_stats`.
static mut RX_HWM: u32 = 0;
static mut RX_FULL: u32 = 0;

/// Copy the RX-ring diagnostics into `out[0..2]` (high-water, full-ring polls) and reset
/// the high-water. Lets the player log how close the 16-slot ring comes to overflowing.
#[no_mangle]
pub extern "C" fn ns_mac_rx_stats(out: *mut u32) {
    unsafe {
        *out = RX_HWM;
        *out.add(1) = RX_FULL;
        RX_HWM = 0;
    }
}

/// Reap newly completed descriptors into the ring (updating the diagnostics).
unsafe fn rx_reap() {
    if RX.reap() > 0 {
        let ready = RX.ready_count() as u32;
        if ready > RX_HWM {
            RX_HWM = ready;
        }
        if ready as usize >= RX_SLOTS {
            RX_FULL = RX_FULL.wrapping_add(1);
        }
    }
}

/// Free the junk frames at the head of the RX ring (`mac::is_junk`: other networks'
/// beacons, other stations' traffic, ...), so the ring keeps room for our own frames while
/// loopTask is busy (a TLS handshake's crypto holds it ~270 ms, long enough for the channel
/// to fill all 16 slots). `own` / `bssid` are 6-byte MACs; `keep_ap_beacons` nonzero keeps
/// our AP's beacons (the mesh's time reference). Call from the esp_timer task
/// only, and only while associated and not sweeping. `stalled` nonzero (loopTask hasn't
/// serviced RX for a while) also moves kept head frames into the side queue. Returns the
/// frames freed (0 if loopTask was mid-operation on the ring).
#[no_mangle]
pub extern "C" fn ns_mac_rx_shed(own: *const u8, bssid: *const u8, keep_ap_beacons: u32, stalled: u32) -> u32 {
    if RX_BUSY.load(core::sync::atomic::Ordering::SeqCst) {
        return 0;
    }
    unsafe {
        let own = &*(own as *const [u8; 6]);
        let bssid = &*(bssid as *const [u8; 6]);
        rx_reap();
        let junk = |buf: &[u8]| {
            let f = rx_frame(buf);
            if f.get(10..16) == Some(&bssid[..]) {
                if let (0x80 | 0x50, Some(t)) = (f[0], f.get(26..30)) {
                    let t = u32::from_le_bytes([t[0], t[1], t[2], t[3]]);
                    AP_TSF.store(t, core::sync::atomic::Ordering::Relaxed);
                }
                AP_HEARD.store(true, core::sync::atomic::Ordering::Release);
            }
            ledmapper_netstack::mac::is_junk(f, own, bssid, keep_ap_beacons != 0)
        };
        let mut n = RX.shed_head(junk) as u32;
        // loopTask stalled, or falling behind (the ring half full: a reply burst services RX
        // one frame at a time while frames keep arriving): move the kept frame pinning the
        // head aside and keep shedding behind it, so the ring keeps room for what arrives.
        while stalled != 0 || RX.ready_count() >= RX_SLOTS / 2 {
            let Some(buf) = RX.head_frame() else { break };
            // The side queue copies the frame now, right after the MAC completed it, and the
            // MAC writes the RX vector's stamp bytes (its RX timestamp at 12..16, an ACK's t3)
            // back after completion: a copy taken this early can keep the slot's previous
            // occupant's stamp. hitl-rig-4 2026-12-24 (mesh_sync_fight soak, main): one AP
            // beacon moved aside in a 106 ms loopTask stall carried a stamp 46,179 us old,
            // so mesh time "at" that beacon read 46 ms off. Always let the stamps settle
            // here (stalls only; up to SETTLE_ROUNDS waits per frame moved).
            if buf.len() >= ftm::RXV_FTM_LEN {
                let mut tmp = [0u8; ftm::RXV_FTM_LEN];
                tmp.copy_from_slice(&buf[..ftm::RXV_FTM_LEN]);
                let spins = if RXV_SETTLE_SPINS != 0 { RXV_SETTLE_SPINS } else { SIDE_SETTLE_SPINS };
                rxv_settle_spins(buf, tmp.as_mut_ptr(), spins);
            }
            if !RX_SIDE.push(buf) {
                RX_SIDE_FULL = RX_SIDE_FULL.wrapping_add(1);
                break;
            }
            RX.drop_head();
            RX_SIDE_MOVED = RX_SIDE_MOVED.wrapping_add(1);
            n += RX.shed_head(junk) as u32;
        }
        RX_SHED = RX_SHED.wrapping_add(n);
        // Diagnostic: what kind of kept frame is holding the head (0 data to us, 1 group data
        // from our AP, 2 management to us, 3 action, 4 other kept).
        if let Some(buf) = RX.head_frame() {
            let f = rx_frame(buf);
            let k = if f.len() < 24 {
                4
            } else {
                let ftype = (f[0] >> 2) & 3;
                let to_us = &f[4..10] == own;
                match (ftype, to_us) {
                    (2, true) => 0,
                    (2, false) => 1,
                    (0, _) if f[0] >> 4 == 13 || f[0] >> 4 == 14 => 3,
                    (0, true) => 2,
                    _ => 4,
                }
            };
            RX_HEAD_KEPT[k] = RX_HEAD_KEPT[k].wrapping_add(1);
        }
        n
    }
}

/// Whether [`ns_mac_rx_shed`] met a frame of our AP since the last call (it frees the AP's
/// beacons before the RX path sees them; join_guard.h ApWatch).
static AP_HEARD: core::sync::atomic::AtomicBool = core::sync::atomic::AtomicBool::new(false);
#[no_mangle]
pub extern "C" fn ns_mac_ap_heard() -> bool {
    AP_HEARD.swap(false, core::sync::atomic::Ordering::Acquire)
}

/// The timestamp >> 16 of the last beacon of our AP that [`ns_mac_rx_shed`] met since the last
/// call (0: none).
static AP_TSF: core::sync::atomic::AtomicU32 = core::sync::atomic::AtomicU32::new(0);
#[no_mangle]
pub extern "C" fn ns_mac_ap_tsf() -> u32 {
    AP_TSF.swap(0, core::sync::atomic::Ordering::Relaxed)
}

/// Frames freed by [`ns_mac_rx_shed`] since the last call (then reset); `side` (if
/// non-null) gets [moved into the side queue, kept frames that found it full].
#[no_mangle]
pub extern "C" fn ns_mac_rx_shed_count(side: *mut u32) -> u32 {
    unsafe {
        let n = RX_SHED;
        RX_SHED = 0;
        if !side.is_null() {
            *side = RX_SIDE_MOVED;
            *side.add(1) = RX_SIDE_FULL;
        }
        RX_SIDE_MOVED = 0;
        RX_SIDE_FULL = 0;
        n
    }
}

/// Frames waiting in the RX ring (completed by the MAC, not yet taken by
/// `ns_mac_recv`). One descriptor scan, no copy: lets the caller skip a whole
/// service pass when nothing arrived. Same task as `ns_mac_recv`.
#[no_mangle]
pub extern "C" fn ns_mac_rx_pending() -> u32 {
    let _g = RxGuard::take();
    unsafe {
        rx_reap();
        (RX.ready_count() + RX_SIDE.len()) as u32
    }
}

#[no_mangle]
pub extern "C" fn ns_mac_recv(out: *mut u8, cap: u32) -> u32 {
    let _g = RxGuard::take();
    unsafe {
        if let Some(n) = RX_SIDE.pop(|buf| {
            let frame = rx_frame(buf);
            let n = frame.len().min(cap as usize);
            core::ptr::copy_nonoverlapping(frame.as_ptr(), out, n);
            n as u32
        }) {
            return n;
        }
        rx_reap();
        if let Some((idx, buf)) = RX.next_frame() {
            let frame = rx_frame(buf);
            let n = frame.len().min(cap as usize);
            core::ptr::copy_nonoverlapping(frame.as_ptr(), out, n);
            RX.recycle(idx);
            n as u32
        } else {
            0
        }
    }
}

/// Bound on the wait for the queue's previous arm to be taken (`TxRing::arm_pending`),
/// in MMIO polls (~3.4 ms on a C6: train 336's hung queue spent 162 ms on a 7-attempt
/// frame, 7 x (this + the 13.2 ms completion wait) + 45 ms of backoff). The MAC takes an
/// armed descriptor within one frame's airtime unless the medium is busy; past the bound
/// the queue is recovered (`tx::txq_prepare`) rather than armed over, which left a queue
/// in the TX-timeout state hung until a reset.
const ARM_WAIT_POLLS: u32 = 200_000;

extern "C" {
    fn ets_delay_us(us: u32);
}

/// Recovery timing (MAC µs clock, `lmac::mac_us`): the arm wait that ended in a recovery
/// began at `[0]` and the recovery fired at `[1]`; `[2]` = 1 while the first ACKed completion
/// after it is still to come. `REC_US` = (last, max) recovery fired -> that completion, and
/// `WAIT_US` the same from the start of the arm wait.
static mut REC_AT: [u32; 3] = [0; 3];
static mut REC_US: [u32; 2] = [0; 2];
static mut WAIT_US: [u32; 2] = [0; 2];

/// Ready queue `q` for its next arm: wait out its previous arm, recovering a hung queue.
unsafe fn txq_ready(q: usize) {
    let t0 = lmac::mac_us();
    if tx::txq_prepare(q, ARM_WAIT_POLLS, || ets_delay_us(16)) {
        REC_AT = [t0, lmac::mac_us(), 1];
    }
}

/// The first ACKed completion after a recovery: record how long it took.
unsafe fn rec_done() {
    if REC_AT[2] == 0 {
        return;
    }
    REC_AT[2] = 0;
    let now = lmac::mac_us();
    let (rec, wait) = (now.wrapping_sub(REC_AT[1]), now.wrapping_sub(REC_AT[0]));
    REC_US = [rec, REC_US[1].max(rec)];
    WAIT_US = [wait, WAIT_US[1].max(wait)];
}

/// [`tx::txq_unsticks`] and their timing for the status line: `out[0]` recoveries that
/// found the queue in the TX-timeout state, `out[1]` ones that found its previous arm never
/// taken; `out[2..4]` the last/max µs from a recovery to the next ACKed frame, `out[4..6]`
/// the same from the start of the arm wait that ended in it.
#[no_mangle]
pub extern "C" fn ns_mac_tx_unsticks(out: *mut u32) {
    let (t, p) = tx::txq_unsticks();
    if !out.is_null() {
        unsafe {
            let v = [t, p, REC_US[0], REC_US[1], WAIT_US[0], WAIT_US[1]];
            core::ptr::copy_nonoverlapping(v.as_ptr(), out, 6);
        }
    }
}

/// Submit `frame` on `queue`: the next round-robin slot (never the buffer of a frame that
/// may still be on air — the MAC DMAs it during transmission and reports no completion we
/// track), wait for the queue's previous arm to be taken, then arm. Reusing slot 0 for
/// every frame copied each frame over the one before it while that was still being sent:
/// the first of two back-to-back frames (a 1400 + 177 B TCP reply) went out corrupt and
/// was dropped at the AP, every time — the #358 "DEVICE SILENT" trace-dump stall.
unsafe fn submit(frame: *const u8, len: u32, queue: u32, secure: bool) -> u32 {
    let f = core::slice::from_raw_parts_mut(frame as *mut u8, len as usize);
    stamp_tx_seq(f);
    let q = queue as usize;
    match TX.load_frame_next(f, q) {
        Ok(idx) => {
            txq_ready(q);
            if secure {
                TX.mark_secure(idx);
            }
            TX.set_rate(idx);
            TX.arm(idx);
            1
        }
        Err(_) => 0,
    }
}

/// Transmit an 802.11 `frame` on access category `queue` via our TX recipe
/// (load_frame_next -> set_rate -> arm). Returns 1 on submit, 0 if the frame is refused.
#[no_mangle]
pub extern "C" fn ns_mac_send(frame: *const u8, len: u32, queue: u32) -> u32 {
    unsafe { submit(frame, len, queue, false) }
}

/// Transmit `frame` requesting HARDWARE CCMP encryption (descriptor word0 bit 29). The
/// frame must be [802.11 hdr | 8B CCMP-header space | plaintext | 8B MIC space] with the
/// Protected bit set; the MAC fills the PN + MIC and encrypts, keying off the dest addr.
#[no_mangle]
pub extern "C" fn ns_mac_send_sec(frame: *const u8, len: u32, queue: u32) -> u32 {
    unsafe { submit(frame, len, queue, true) }
}

// ---- Peer-to-peer frames (mesh, docs/design/mesh.md §4.1/§4.4; M3a spike) ---------------
// Pure helpers plus a second submit path with a rate, a power and an optional ACK. None of
// it holds state, so a build that never calls it (the shipping player) links none of it.

/// Settled RX-vector reads (mesh ranging): while nonzero, each RX vector copied out is
/// brought up to the stamps the MAC settles on ([`ftm::settle_stamps`]), waiting this many
/// spin iterations a round. The mesh sets it while ranging is on (0: off, no cost).
/// Counters: [copies settled, copies whose stamp bytes changed, of those whose phase value
/// changed, still changing after every round].
static mut RXV_SETTLE_SPINS: u32 = 0;
static mut RXV_SETTLE: [u32; 4] = [0; 4];

/// Spins a settle round waits for a frame moved into the side queue when ranging set none
/// (the player's `kRxvSettleSpins`: ~25 us on the C6).
const SIDE_SETTLE_SPINS: u32 = 2000;

/// Settle `rxv` (the copy of `buf`'s RX vector) when ranging asked for it.
unsafe fn rxv_settle(buf: &[u8], rxv: *mut u8) {
    rxv_settle_spins(buf, rxv, RXV_SETTLE_SPINS)
}

/// Settle `rxv` (the copy of `buf`'s RX vector), waiting `spins` a round (0: don't).
unsafe fn rxv_settle_spins(buf: &[u8], rxv: *mut u8, spins: u32) {
    if spins == 0 || buf.len() < ftm::RXV_FTM_LEN {
        return;
    }
    let copy = core::slice::from_raw_parts_mut(rxv, ftm::RXV_FTM_LEN);
    let s = ftm::settle_stamps(copy, |i| core::ptr::read_volatile(buf.as_ptr().add(i)), || {
        for _ in 0..spins {
            core::hint::spin_loop();
        }
    });
    let c = &mut *core::ptr::addr_of_mut!(RXV_SETTLE);
    c[0] = c[0].wrapping_add(1);
    c[1] = c[1].wrapping_add(s.changed as u32);
    c[2] = c[2].wrapping_add(s.phase_changed as u32);
    c[3] = c[3].wrapping_add(s.unsettled as u32);
}

/// The settled-read counters (4 words, see [`RXV_SETTLE_SPINS`]) into `out` (if non-null);
/// `spins` other than u32::MAX sets the spin count.
#[no_mangle]
pub extern "C" fn ns_mac_rxv_settle(out: *mut u32, spins: u32) {
    unsafe {
        if spins != u32::MAX {
            RXV_SETTLE_SPINS = spins;
        }
        if !out.is_null() {
            for (i, v) in (*core::ptr::addr_of!(RXV_SETTLE)).iter().enumerate() {
                *out.add(i) = *v;
            }
        }
    }
}

/// TEST ONLY: the last channel response taken for the log, and what has been seen since it was
/// switched on: [frames, of those with a response, the last length, the longest].
struct CsiKeep {
    full: bool,
    head: [u8; 16], // rssi, format, bytes 33 and 34, time (4), frame control (2), sender (6)
    len: u16,
    data: [u8; 256],
}
static mut CSI: CsiKeep = CsiKeep { full: false, head: [0; 16], len: 0, data: [0; 256] };
static mut CSI_SEEN: [u32; 4] = [0; 4];

/// TEST ONLY: the responses of one visit, each behind [`CSI_LOG_HEAD`] bytes: length, sender's last
/// address bytes, sequence control, frame control's second byte, the RX vector's bytes 0-15, 32-39,
/// 76-83 and its last 8.
struct CsiLog {
    buf: *mut u8,
    cap: usize,
    used: usize,
    lost: u32,
}
const CSI_LOG_HEAD: usize = 48;
static mut CSI_LOG: CsiLog = CsiLog { buf: core::ptr::null_mut(), cap: 0, used: 0, lost: 0 };

/// Record into `buf` from now on (null: stop). Returns the bytes recorded so far, `lost` the
/// responses there was no room for. The loop task's.
#[no_mangle]
pub unsafe extern "C" fn ns_mac_csi_log(buf: *mut u8, cap: u32, lost: *mut u32) -> u32 {
    let g = &mut *core::ptr::addr_of_mut!(CSI_LOG);
    let (used, l) = (g.used, g.lost);
    if !lost.is_null() {
        *lost = l;
    }
    *g = CsiLog { buf, cap: cap as usize, used: 0, lost: 0 };
    used as u32
}

/// The RX vector without the channel response between its two parts. `buf`: a whole reaped
/// buffer; `rxv`: [`p2p::RXV_LEN`] bytes.
unsafe fn rxv_copy(buf: &[u8], rxv: *mut u8) {
    let room = csi_room(buf);
    if room == 0 || buf.len() < p2p::RXV_LEN + room {
        core::ptr::copy_nonoverlapping(buf.as_ptr(), rxv, buf.len().min(p2p::RXV_LEN));
    } else {
        core::ptr::copy_nonoverlapping(buf.as_ptr(), rxv, CSI_AT);
        core::ptr::copy_nonoverlapping(buf.as_ptr().add(CSI_AT + room), rxv.add(CSI_AT), p2p::RXV_LEN - CSI_AT);
    }
    if !CSI_USED.load(core::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let len = csi_len(buf);
    let seen = &mut *core::ptr::addr_of_mut!(CSI_SEEN);
    seen[0] = seen[0].wrapping_add(1);
    seen[1] = seen[1].wrapping_add((len > 0) as u32);
    seen[2] = len as u32;
    seen[3] = seen[3].max(len as u32);
    let f = rx_frame(buf);
    let g = &mut *core::ptr::addr_of_mut!(CSI_LOG);
    if !g.buf.is_null() {
        // A walk's visit: every ranging or mesh frame of another lamp to this one, one behind the other.
        let n = CSI_LOG_HEAD + (len + 3 & !3);
        if len > 0 && f.len() >= 24 && f[0] == 0xd0 && f[4] & 1 == 0 && buf.len() >= CSI_AT + len {
            if g.used + n > g.cap {
                g.lost += 1;
                return;
            }
            let o = core::slice::from_raw_parts_mut(g.buf.add(g.used), n);
            o.fill(0);
            o[0..2].copy_from_slice(&(len as u16).to_le_bytes());
            o[2..4].copy_from_slice(&f[14..16]);
            o[4..6].copy_from_slice(&f[22..24]);
            o[6] = f[1];
            o[8..24].copy_from_slice(&buf[0..16]);
            o[24..32].copy_from_slice(&buf[32..40]);
            // The vector's second part: behind the response.
            let at = CSI_AT + room;
            o[32..36].copy_from_slice(&buf[76..80]);
            o[36..40].copy_from_slice(&buf[80..84]);
            o[40..48].copy_from_slice(&buf[at..at + 8]);
            o[CSI_LOG_HEAD..CSI_LOG_HEAD + len].copy_from_slice(&buf[CSI_AT..CSI_AT + len]);
            g.used += n;
        }
        return;
    }
    let k = &mut *core::ptr::addr_of_mut!(CSI);
    // Ranging and the other mesh frames to one lamp are action frames (0xd0).
    if k.full || len == 0 || f.len() < 24 || f[0] != 0xd0 || f[4] & 1 != 0 || buf.len() < CSI_AT + len {
        return;
    }
    k.head[0] = buf[0];
    k.head[1] = buf[39];
    k.head[2..4].copy_from_slice(&buf[33..35]);
    k.head[4..8].copy_from_slice(&buf[12..16]);
    k.head[8..10].copy_from_slice(&f[..2]);
    k.head[10..16].copy_from_slice(&f[10..16]);
    k.len = len as u16;
    let n = len.min(k.data.len());
    k.data[..n].copy_from_slice(&buf[CSI_AT..CSI_AT + n]);
    k.full = true;
}

/// TEST ONLY: the channel response of received frames, on or off. Our own register writes; the
/// bits are the ones the vendor library's `hal_mac_set_csi_filter` sets (read from its machine
/// code): bit 23 of 0x600A4098 switches it on, in 0x600A4118 bit 2 selects frames with a
/// legacy preamble and bit 3 HT20; the others stay off.
#[no_mangle]
pub extern "C" fn ns_mac_csi(on: bool) {
    use ledmapper_netstack::regs::mmio;
    const CTRL: usize = 0x600A_4098;
    const FILTER: usize = 0x600A_4118;
    unsafe {
        if on {
            CSI_USED.store(true, core::sync::atomic::Ordering::SeqCst);
            CSI_SEEN = [0; 4];
            mmio::write32(FILTER, mmio::read32(FILTER) & !0x7f | 0x0c);
            mmio::write32(CTRL, mmio::read32(CTRL) | 1 << 23);
        } else {
            // CSI_USED stays: buffers already received still carry one.
            mmio::write32(CTRL, mmio::read32(CTRL) & !(1 << 23));
        }
    }
}

/// TEST ONLY: hand out the kept response: `head` 16 bytes, `out` 256, `seen` 4 words. Returns
/// its length (0: none waiting). The loop task's, like the receive calls.
#[no_mangle]
pub extern "C" fn ns_mac_csi_take(head: *mut u8, out: *mut u8, seen: *mut u32) -> u32 {
    unsafe {
        let k = &mut *core::ptr::addr_of_mut!(CSI);
        for i in 0..4 {
            *seen.add(i) = (*core::ptr::addr_of!(CSI_SEEN))[i];
        }
        if !k.full {
            return 0;
        }
        core::ptr::copy_nonoverlapping(k.head.as_ptr(), head, k.head.len());
        core::ptr::copy_nonoverlapping(k.data.as_ptr(), out, k.data.len());
        k.full = false;
        k.len as u32
    }
}

/// [`ns_mac_recv`] that also copies the frame's 92-byte hardware RX vector into `rxv`
/// (`p2p::RXV_LEN` bytes; skipped if null). Returns the frame length, or 0.
#[no_mangle]
pub extern "C" fn ns_mac_recv_rxv(out: *mut u8, cap: u32, rxv: *mut u8) -> u32 {
    let _g = RxGuard::take();
    unsafe {
        if let Some(n) = RX_SIDE.pop(|buf| {
            let frame = rx_frame(buf);
            let n = frame.len().min(cap as usize);
            core::ptr::copy_nonoverlapping(frame.as_ptr(), out, n);
            if !rxv.is_null() {
                rxv_copy(buf, rxv);
            }
            n as u32
        }) {
            return n;
        }
        rx_reap();
        if let Some((idx, buf)) = RX.next_frame() {
            let frame = rx_frame(buf);
            let n = frame.len().min(cap as usize);
            core::ptr::copy_nonoverlapping(frame.as_ptr(), out, n);
            if !rxv.is_null() {
                rxv_copy(buf, rxv);
                rxv_settle(buf, rxv);
            }
            RX.recycle(idx);
            n as u32
        } else {
            0
        }
    }
}

/// `ns_mac_send_p2p` flags: expect the peer's ACK (unicast; PLCP0 ack-type 1).
pub const P2P_ACK: u32 = 1;
/// `ns_mac_send_p2p` flags: keep the frame's sequence number (a retry of the same MPDU).
pub const P2P_KEEP_SEQ: u32 = 2;

/// Submit an 802.11 `frame` on `queue` at MAC rate index `rate` and power byte `pwr`
/// (`TxRing::set_rate_ex`), with `flags` ([`P2P_ACK`], [`P2P_KEEP_SEQ`]). Same slot
/// rotation and arm wait as [`ns_mac_send`]. Poll [`ns_mac_tx_done`] for the outcome.
#[no_mangle]
pub extern "C" fn ns_mac_send_p2p(frame: *const u8, len: u32, queue: u32, rate: u32, pwr: u32, flags: u32) -> u32 {
    unsafe {
        let f = core::slice::from_raw_parts_mut(frame as *mut u8, len as usize);
        if flags & P2P_KEEP_SEQ == 0 {
            stamp_tx_seq(f);
        }
        let q = queue as usize;
        match TX.load_frame_next(f, q) {
            Ok(idx) => {
                txq_ready(q);
                TX.set_rate_ex(idx, rate as u8, pwr as u8);
                TX.arm_ex(idx, flags & P2P_ACK != 0);
                1
            }
            Err(_) => 0,
        }
    }
}

/// Cap every transmit at `atten_db` dB below full power (`tx::set_tx_atten_db`; 0 = full
/// power, about 25 dB at most). Returns the power byte now in force (0x14 = full).
#[no_mangle]
pub extern "C" fn ns_mac_set_tx_atten(atten_db: u32) -> u32 {
    tx::set_tx_atten_db(atten_db.min(255) as u8) as u32
}

/// The MAC's µs clock for mesh time (M4). `which` = 0: the free-running counter at
/// `0x600A_D000`, the RX vector's timestamp clock (`lmac::mac_us`); 1: the TSF counter
/// after the vendor's latch sequence (`hal_mac_tsf_get_time`; reads frozen on our netstack).
#[no_mangle]
pub extern "C" fn ns_mac_tsf(which: u32) -> u32 {
    unsafe {
        if which != 0 {
            lmac::tsf_now()
        } else {
            lmac::mac_us()
        }
    }
}

/// 1 once `queue`'s last arm has completed (the TX state machine's completed bitmap), and
/// its result word (PMD) in `*pmd` (if non-null): decode with [`ns_p2p_tx_status`].
#[no_mangle]
pub extern "C" fn ns_mac_tx_done(queue: u32, pmd: *mut u32) -> u32 {
    unsafe {
        let done = tx::txq_completed(queue as usize);
        let r = tx::txq_result(queue as usize);
        if !pmd.is_null() {
            *pmd = r;
        }
        if done && p2p::tx_status(r) == p2p::TxStatus::Ok {
            rec_done();
        }
        done as u32
    }
}

/// Queue `queue`'s FTM timestamp words into `out[0..3]` (t1/t4 of its last ACKed frame,
/// `ftm::TxFtm::decode`). Call right after [`ns_mac_tx_done`] reported an ACKed completion.
#[no_mangle]
pub extern "C" fn ns_mac_tx_ftm(queue: u32, out: *mut u32) {
    unsafe {
        let w = tx::txq_ftm_words(queue as usize);
        core::ptr::copy_nonoverlapping(w.as_ptr(), out, 3);
    }
}

/// Force the FTM tick-phase state (41) with a baseband reset pulse (`ftm::force_phase`):
/// 1 if done, 0 if `queue` has a frame armed (try again later).
#[no_mangle]
pub extern "C" fn ns_phy_force_tick_phase(queue: u32) -> u32 {
    unsafe { ledmapper_netstack::ftm::force_phase(queue as usize) as u32 }
}

/// TX completion status from a PMD word: 0 = OK, 5 = ACK timeout, else the raw code.
#[no_mangle]
pub extern "C" fn ns_p2p_tx_status(pmd: u32) -> u32 {
    match p2p::tx_status(pmd) {
        p2p::TxStatus::Ok => 0,
        p2p::TxStatus::AckTimeout => 5,
        p2p::TxStatus::Other(n) => n as u32,
    }
}

/// Build a Splanc Public Action frame (`p2p::encode`). Returns its length, or 0.
#[no_mangle]
pub extern "C" fn ns_p2p_encode(da: *const u8, sa: *const u8, kind: u32, payload: *const u8, plen: u32,
                                out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let da = &*(da as *const [u8; 6]);
        let sa = &*(sa as *const [u8; 6]);
        let payload = if plen == 0 { &[][..] } else { core::slice::from_raw_parts(payload, plen as usize) };
        let out = core::slice::from_raw_parts_mut(out, cap as usize);
        p2p::encode(da, sa, 0, kind as u8, payload, out).unwrap_or(0) as u32
    }
}

/// A parsed Splanc frame header for C (`p2p::parse`).
#[repr(C)]
pub struct P2pFrame {
    pub da: [u8; 6],
    pub sa: [u8; 6],
    pub seq: u16,
    pub retry: u8,
    pub kind: u8,
    pub payload_off: u16,
    pub payload_len: u16,
}

/// Parse `frame`: 1 and `*info` filled if it is a Splanc frame, else 0.
#[no_mangle]
pub extern "C" fn ns_p2p_parse(frame: *const u8, len: u32, info: *mut P2pFrame) -> u32 {
    unsafe {
        let f = core::slice::from_raw_parts(frame, len as usize);
        match p2p::parse(f) {
            Some(p) => {
                *info = P2pFrame {
                    da: p.da,
                    sa: p.sa,
                    seq: p.seq,
                    retry: p.retry as u8,
                    kind: p.kind,
                    payload_off: p2p::OVERHEAD as u16,
                    payload_len: p.payload.len() as u16,
                };
                1
            }
            None => 0,
        }
    }
}

/// The RX-vector fields the mesh uses, for C (`p2p::RxVector`).
#[repr(C)]
pub struct P2pRxv {
    pub timestamp_us: u32,
    pub rate_kbps: u32,
    pub sig_len: u16,
    pub dump_len: u16,
    pub rssi: i8,
    pub noise_floor: i8,
    pub rate: u8,
    pub bb_format: u8,
    pub channel: u8,
    pub rx_state: u8,
    pub rxend_state: u8,
    pub is_group: u8,
}

/// Decode a 92-byte RX vector into `*out`. Returns 1, or 0 if `len` is short.
#[no_mangle]
pub extern "C" fn ns_p2p_rxv(rxv: *const u8, len: u32, out: *mut P2pRxv) -> u32 {
    unsafe {
        let v = core::slice::from_raw_parts(rxv, len as usize);
        match p2p::RxVector::decode(v) {
            Some(r) => {
                *out = P2pRxv {
                    timestamp_us: r.timestamp_us,
                    rate_kbps: r.rate_kbps(),
                    sig_len: r.sig_len,
                    dump_len: r.dump_len,
                    rssi: r.rssi,
                    noise_floor: r.noise_floor,
                    rate: r.rate,
                    bb_format: r.bb_format,
                    channel: r.channel,
                    rx_state: r.rx_state,
                    rxend_state: r.rxend_state,
                    is_group: r.is_group as u8,
                };
                1
            }
            None => 0,
        }
    }
}

/// Diagnostic: read back TX descriptor `idx`'s word0 after hardware processing
/// (OWN bit still set => never dequeued; flag bits in [31:28] => error/secure-drop).
#[no_mangle]
pub extern "C" fn ns_tx_desc_word0(idx: u32) -> u32 {
    unsafe { TX.desc_word0(idx as usize) }
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}
