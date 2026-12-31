//! BLE-host FFI: a static HCI host + Improv GATT service driving the vendor BLE
//! controller. The firmware pumps HCI packets between the controller and this
//! state machine; advertising bring-up, ATT/GATT discovery, and the Improv
//! provisioning flow are all here in the heapless netstack — the controller only
//! owns the radio link.

#![no_std]
#![allow(static_mut_refs)]

use core::mem::MaybeUninit;

use ledmapper_netstack::ble::att::AttPdu;
use ledmapper_netstack::blemesh::{self, Handles, LinkStats, MeshLink, Rx as MeshRx};
use ledmapper_netstack::gatt::{GATT_RSP_MAX, GATT_VAL_MAX};
use ledmapper_netstack::ble::{AclPacket, L2capReassembler, ReplyDrain};
use ledmapper_netstack::hci::{self, acl, BleHost, HostState, H4_ACL, H4_EVT, LINK_2M};
use ledmapper_netstack::improv::{Action, ImprovService, IMPROV_SVC_UUID, MAX_PASS, MAX_SSID};
use ledmapper_netstack::rx::Buf;

static mut HOST: BleHost = BleHost::new();
// Statically placed and rebuilt in place by `reset_improv`, never assigned a fresh
// by-value ImprovService: that temporary is ~4 KiB of the HCI handler's / setup's
// stack frame (loopTask). Zeroed storage (.bss), initialized in place on first use:
// a const `ImprovService::empty()` initializer has non-zero bytes and would put the
// ~4 KiB in .data, which the image also carries in flash. `None` until ns_ble_setup.
static mut IMPROV_SVC: MaybeUninit<ImprovService> = MaybeUninit::zeroed();
static mut IMPROV_SVC_INIT: bool = false;
static mut IMPROV: Option<&'static mut ImprovService> = None;

/// (Re)build the Improv service in place and publish it.
unsafe fn reset_improv() {
    let p = (*core::ptr::addr_of_mut!(IMPROV_SVC)).as_mut_ptr();
    if !IMPROV_SVC_INIT {
        ImprovService::init_in_place(p);
        IMPROV_SVC_INIT = true;
    }
    let svc = &mut *p;
    svc.reset();
    IMPROV = Some(svc);
}
/// The board's live device name (set by the firmware via `ns_ble_set_name`). Kept
/// here so it can be re-applied to the GAP Device-Name (0x2A00) characteristic
/// every time the Improv service is rebuilt on a fresh connection — otherwise a
/// reconnect would reset the name to the build default. Holds the full name (the
/// firmware caps it at 32 bytes); only the scan response is cut to 29.
static mut DEVICE_NAME: Buf<32> = Buf::new();

// Pending provisioning request handed to the firmware (which owns Wi-Fi), plus a
// queue of value handles to notify the central after an RPC.
static mut PENDING_SSID: Buf<MAX_SSID> = Buf::new();
static mut PENDING_PASS: Buf<MAX_PASS> = Buf::new();
static mut HAS_PENDING: bool = false;
/// An Improv Identify RPC arrived; the firmware blinks its outputs (D-259).
static mut IDENTIFY_PENDING: bool = false;
static mut NOTIFY_Q: [u16; 4] = [0; 4];
static mut NOTIFY_N: usize = 0;
/// A failed join whose report no central has acknowledged, and its reason byte.
/// The link can die silently mid-join (both ends time it out together, nothing on HCI
/// first), so the report goes out with no central to hear it or into the dead link. The
/// central that reconnects reads it back: the connection edge's `reset_improv` would
/// otherwise wipe it. Cleared once a central LL-acks it (`ns_ble_report_delivered`), by the
/// next SendWifi RPC, and by a successful join.
static mut UNDELIVERED_FAIL: Option<u8> = None;
/// Recombines an L2CAP PDU across HCI-ACL fragments. A >MTU ATT write (e.g. the
/// 35-byte Improv SendWifi RPC) is handed up as multiple ACL fragments when it
/// exceeds the controller's ACL buffer; without this the first fragment is a
/// truncated ATT PDU and the rest is dropped — the intermittent "invalid_rpc".
static mut L2CAP: L2capReassembler = L2capReassembler::new();

// --- Player-protocol transport over BLE (the SECOND GATT service) -------------
// RX writes carry a length-prefixed byte stream ([u32 BE len][payload], chunked
// to the MTU by the app); we reassemble one whole frame at a time here and hand
// it to the firmware, which computes the reply through the shared player handler
// and calls ns_ble_player_notify to send it back the same way. This wire matches
// improv_ble.cpp (vendor) and web/src/net/bleTransport.ts.

/// Largest reassembled inbound frame. The app shards map/topology/effect uploads
/// into small BLE windows (bleTransport BLE_UPLOAD_CHUNK_BYTES) so an upload
/// frame is one window + envelope; this also bounds a non-sharded control
/// message (rename/set_effect/…). A longer frame is skipped whole and counted
/// (ns_ble_player_oversize); the C side answers it with error "too_large" (kBleTooLarge).
/// The number lives in ble_frame.h, shared with the update code's max_chunk.
const PLAYER_FRAME_MAX: usize = header_define(include_str!("ble_frame.h"), b"BLE_PLAYER_FRAME_MAX");
/// A longer length than this isn't a frame at all (a desync): resync from empty instead of
/// skipping it.
const PLAYER_SKIP_MAX: usize = 64 * 1024;

/// `#define NAME <decimal>` in a C header, at compile time (a missing or non-decimal
/// define fails the build).
const fn header_define(h: &str, name: &[u8]) -> usize {
    let h = h.as_bytes();
    let key = b"#define ";
    let mut i = 0;
    while i + key.len() + name.len() < h.len() {
        let mut m = true;
        let mut j = 0;
        while j < key.len() {
            if h[i + j] != key[j] {
                m = false;
                break;
            }
            j += 1;
        }
        let mut k = 0;
        while m && k < name.len() {
            if h[i + key.len() + k] != name[k] {
                m = false;
            }
            k += 1;
        }
        let mut p = i + key.len() + name.len();
        if m && (h[p] == b' ' || h[p] == b'\t') {
            while p < h.len() && (h[p] == b' ' || h[p] == b'\t') {
                p += 1;
            }
            let mut v = 0usize;
            let mut digits = 0;
            while p < h.len() && h[p] >= b'0' && h[p] <= b'9' {
                v = v * 10 + (h[p] - b'0') as usize;
                p += 1;
                digits += 1;
            }
            assert!(digits > 0 && (p == h.len() || h[p] == b'\n'), "define is not a plain number");
            return v;
        }
        i += 1;
    }
    panic!("define not found")
}
/// One whole frame plus one more write: while a whole frame waits to be taken, the ring
/// drain (improv_ble_netstack.cpp) moves ACL data out of the HCI ring only if a whole
/// write still fits here (ns_ble_player_rx_room), so the rest waits in the ring, which
/// the write credits already size. A write can carry the end of one frame and the start
/// of the next, hence the extra write. A write's value is at most our ATT MTU - 3.
const PLAYER_WRITE_MAX: usize = ledmapper_netstack::gatt::ATT_MTU as usize - 3;
const PLAYER_RX_CAP: usize = PLAYER_FRAME_MAX + 4 + PLAYER_WRITE_MAX;
/// Largest reply (matches the firmware's tx buffer); notified back in MTU chunks.
const PLAYER_REPLY_MAX: usize = 2048;
/// Notify chunk on a link that never exchanged MTUs (the vendor + legacy app write unit);
/// otherwise the negotiated ATT MTU - 3 (up to 244, one 251-octet LL PDU).
const PLAYER_TX_CHUNK: usize = 180;
const ATT_HANDLE_VALUE_NTF: u8 = 0x1b;
const ATT_WRITE_REQ: u8 = 0x12;
const ATT_WRITE_CMD: u8 = 0x52;
const ATT_WRITE_RSP: u8 = 0x13;
const ATT_READ_REQ: u8 = 0x0a;
const ATT_READ_RSP: u8 = 0x0b;

// --- Flow control for write-without-response uploads (the credit characteristic) ----
// An app that finds the credit characteristic streams RX writes WITHOUT response (no ATT
// round trip per write, so several ride each connection event) and keeps at most
// `window` writes beyond the device's consumed count in flight. Consumed = moved out of
// the controller->host HCI ring into the reassembler, which is the buffer that must not
// overflow: the ring (improv_ble_netstack.cpp s_rbuf, RING_BYTES of packed [u16 len]
// [H4 packet] records) is only drained by the app loop, and a packet arriving to a full
// ring is lost - for a write without response, a silently corrupt upload. RING_FOR_WRITES
// bytes are the writes' share; the rest covers the wrap and the controller's events
// (completed-packet counts, connection events).
const RING_BYTES: u32 = 2304; // improv_ble_netstack.cpp kRingBytes
const RING_FOR_WRITES: u32 = 1536;
/// Ring bytes per HCI ACL packet besides its L2CAP payload: record length, H4 type, ACL header.
const RING_PKT_OVERHEAD: u32 = 2 + 1 + 4;
/// Player RX writes consumed on this link (wraps).
static mut PLAYER_WRITES: u32 = 0;
/// The (consumed, window) last notified, so a credit update is sent only on change.
static mut CREDIT_SENT: Option<(u32, u8)> = None;
/// Player RX writes seen, for the firmware's activity tracking (ns_ble_player_activity).
static mut PLAYER_ACTIVITY: u32 = 0;
/// This connection's central has written an Improv RPC (provisioning, identify): a phone
/// setting the lamp up, not a link that only connected. Cleared on each connection edge.
/// (ns_ble_improv_used; mesh_disc_pause.h: what pauses discovery.)
static mut IMPROV_USED: bool = false;
/// The central's answer to our last L2CAP Connection Parameter Update Request: 0 none
/// yet, 1 accepted, 2 rejected (taken by ns_ble_take_conn_param_result).
static mut CONN_PARAM_RESULT: u8 = 0;
/// The supervision timeout we last asked for (10 ms units), kept by later interval requests.
static mut SUPERVISION_REQ: u16 = 600;

/// Writes the app may have in flight past the consumed count: the ring share divided by
/// the ring bytes one full-MTU write takes (an L2CAP PDU of MTU + 4 octets, cut into
/// DLE-sized LL PDUs, each its own HCI packet with RING_PKT_OVERHEAD). 0 (the app then
/// waits for each write's response) before an MTU exchange or with no link.
fn player_window() -> u8 {
    player_window_for(
        unsafe { IMPROV.as_ref() }.map(|s| s.db.att_mtu()).unwrap_or(23),
        unsafe { (*core::ptr::addr_of!(HOST)).data_len() }.1,
    )
}

fn player_window_for(mtu: u16, dle_rx: u16) -> u8 {
    if mtu < 64 || dle_rx < 27 {
        return 0;
    }
    let l2 = mtu as u32 + 4;
    let per_write = l2 + l2.div_ceil(dle_rx as u32) * RING_PKT_OVERHEAD;
    (RING_FOR_WRITES / per_write).min(255) as u8
}

/// The credit characteristic's value: [consumed u32 LE][window u8][0][ATT MTU u16 LE].
fn player_credit_value() -> [u8; 8] {
    let c = unsafe { PLAYER_WRITES }.to_le_bytes();
    let mtu = unsafe { IMPROV.as_ref() }.map(|s| s.db.att_mtu()).unwrap_or(23).to_le_bytes();
    [c[0], c[1], c[2], c[3], player_window(), 0, mtu[0], mtu[1]]
}

/// The notify chunk for the current link (see PLAYER_TX_CHUNK).
fn player_tx_chunk() -> usize {
    let mtu = unsafe { IMPROV.as_ref() }.map(|s| s.db.att_mtu()).unwrap_or(23) as usize;
    if mtu <= 23 {
        PLAYER_TX_CHUNK
    } else {
        (mtu - 3).min(GATT_RSP_MAX - 3)
    }
}

extern "C" {
    fn malloc(size: usize) -> *mut u8;
    fn free(ptr: *mut u8);
}

/// A heap-backed byte buffer, allocated only WHILE a BLE central is connected and
/// freed on disconnect. Load-bearing: the player transport's ~3.8 KB of
/// reassembly + reply storage would otherwise sit permanently in DRAM/BSS. On the
/// C6 all internal SRAM is DMA-capable and shared, so that permanent BSS shrinks
/// the contiguous pool the heapless TLS server draws from — during a heavy wss
/// streaming session (no BLE central connected) it starved the per-record mbedtls
/// dynamic buffer + the esp-aes HW-AES DMA buffer, dropping the connection
/// mid-sweep ("board unreachable" in fx_bench, rekeys=0, WiFi still alive). BLE
/// config and wss streaming never overlap (the central disconnects after
/// provisioning), so this memory belongs to whichever is active. See the
/// vendor-build twin of this in improv_ble.cpp (keep BLE static buffers small).
struct HeapBuf {
    ptr: *mut u8,
    len: usize,
    cap: usize,
    /// Static memory set aside at build time (attach): never freed, never refused.
    fixed: bool,
}
impl HeapBuf {
    const fn new() -> Self {
        HeapBuf { ptr: core::ptr::null_mut(), len: 0, cap: 0, fixed: false }
    }
    /// Back this buffer with memory set aside for it (D-962: an essential function's memory
    /// is never asked for at the moment it is needed).
    fn attach(&mut self, mem: *mut u8, cap: usize) {
        self.free();
        self.ptr = mem;
        self.cap = cap;
        self.len = 0;
        self.fixed = true;
    }
    fn alloc(&mut self, cap: usize) {
        self.free();
        let p = unsafe { malloc(cap) };
        if !p.is_null() {
            self.ptr = p;
            self.cap = cap;
            self.len = 0;
        }
    }
    fn free(&mut self) {
        if self.fixed {
            self.len = 0; // set-aside memory stays attached
            return;
        }
        if !self.ptr.is_null() {
            unsafe { free(self.ptr) };
        }
        self.ptr = core::ptr::null_mut();
        self.cap = 0;
        self.len = 0;
    }
    fn ready(&self) -> bool {
        !self.ptr.is_null()
    }
    fn clear(&mut self) {
        self.len = 0;
    }
    fn len(&self) -> usize {
        self.len
    }
    fn as_slice(&self) -> &[u8] {
        if self.ptr.is_null() {
            return &[];
        }
        unsafe { core::slice::from_raw_parts(self.ptr, self.len) }
    }
    /// Append; false (no-op) if unallocated or it wouldn't fit.
    fn extend(&mut self, src: &[u8]) -> bool {
        if self.ptr.is_null() || self.len + src.len() > self.cap {
            return false;
        }
        unsafe { core::ptr::copy_nonoverlapping(src.as_ptr(), self.ptr.add(self.len), src.len()) };
        self.len += src.len();
        true
    }
    /// Drop the first `n` bytes, shifting any remainder down in place.
    fn drain_front(&mut self, n: usize) {
        if n >= self.len {
            self.len = 0;
            return;
        }
        unsafe {
            let s = core::slice::from_raw_parts_mut(self.ptr, self.len);
            s.copy_within(n.., 0);
        }
        self.len -= n;
    }
}

/// Inbound length-prefix reassembler for the player RX characteristic. One
/// complete frame is exposed at a time (the app's protocol is request/reply).
/// Backed by a HeapBuf so it costs nothing when no central is connected.
struct PlayerRx {
    buf: HeapBuf,
    /// Bytes of a too-long frame still to come, dropped as they arrive.
    skip: usize,
    /// Too-long frames skipped (ever), and the last one's length.
    oversize: u32,
    oversize_len: u32,
}
impl PlayerRx {
    const fn new() -> Self {
        PlayerRx { buf: HeapBuf::new(), skip: 0, oversize: 0, oversize_len: 0 }
    }
    /// The reassembly buffer for a new BLE session: the memory set aside for it.
    fn alloc(&mut self) {
        self.skip = 0;
        if !self.buf.ready() {
            self.buf.attach(core::ptr::addr_of_mut!(PLAYER_RX_MEM) as *mut u8, PLAYER_RX_CAP);
        }
        self.buf.clear();
    }
    /// Release the reassembly buffer back to the heap (session ended).
    fn release(&mut self) {
        self.skip = 0;
        self.buf.free();
    }
    /// Append a GATT write's bytes; on overflow/desync, resync from empty.
    fn push(&mut self, chunk: &[u8]) {
        if !self.buf.ready() {
            return;
        }
        let drop = self.skip.min(chunk.len());
        self.skip -= drop;
        let chunk = &chunk[drop..];
        if chunk.is_empty() {
            return;
        }
        if self.buf.len() + chunk.len() > PLAYER_RX_CAP {
            self.buf.clear();
            return;
        }
        let _ = self.buf.extend(chunk);
    }
    /// If a whole `[u32 BE len][payload]` frame is buffered, copy the payload into
    /// `out` and return its length (consuming it, keeping any trailing bytes of a
    /// following frame). 0 if none / bad length / `out` too small.
    fn take(&mut self, out: &mut [u8], mesh: bool) -> usize {
        let n = self.buf.len();
        let Some((is_mesh, flen)) = blemesh::frame_head(self.buf.as_slice()) else { return 0 };
        if is_mesh != mesh {
            return 0; // the other kind's turn (a mesh link carries only mesh frames)
        }
        let s = self.buf.as_slice();
        let max = if mesh { blemesh::FRAME_MAX } else { PLAYER_FRAME_MAX };
        if !mesh && flen > max && flen <= PLAYER_SKIP_MAX {
            // Too long to take, but a plausible frame: skip exactly it, so the next frame
            // still parses, and count it for the error reply.
            self.oversize = self.oversize.wrapping_add(1);
            self.oversize_len = flen as u32;
            if n >= 4 + flen {
                self.buf.drain_front(4 + flen);
            } else {
                self.skip = 4 + flen - n;
                self.buf.clear();
            }
            return 0;
        }
        if flen == 0 || flen > max {
            self.buf.clear(); // bad length — resync
            return 0;
        }
        if n < 4 + flen {
            return 0; // frame not fully arrived yet
        }
        if out.len() < flen {
            self.buf.clear();
            return 0;
        }
        out[..flen].copy_from_slice(&s[4..4 + flen]);
        // (immutable borrow `s` ends above) — drop the consumed frame in place.
        self.buf.drain_front(4 + flen);
        flen
    }
}

static mut PLAYER_RX: PlayerRx = PlayerRx::new();
// The player transport's receive memory, set aside at build time (.bss): the phone's way back into
// a lamp, and the path that finishes an interrupted recovery replacement, so it must never
// depend on what is free when a phone connects (a refused 3,844 B buffer silently dropped
// every request at 550+ LEDs per channel with driver, mesh and Wi-Fi up).
static mut PLAYER_RX_MEM: [u8; PLAYER_RX_CAP] = [0; PLAYER_RX_CAP];
// The current reply, length-prefixed, drained to the central in MTU chunks.
// Heap-backed (see HeapBuf): allocated on connect, freed on disconnect.
static mut PLAYER_TX: ReplyDrain = ReplyDrain::new();

fn copy_out(src: &[u8], out: *mut u8, cap: u32) -> u32 {
    let n = src.len().min(cap as usize);
    unsafe { core::ptr::copy_nonoverlapping(src.as_ptr(), out, n) };
    n as u32
}

/// One-time setup: advertise Flags + the Improv 128-bit service UUID (so the
/// Improv provisioner recognises us), the name in the scan response, and build the
/// Improv GATT service.
#[no_mangle]
pub extern "C" fn ns_ble_setup() {
    unsafe {
        // Primary ADV: Flags (LE General Discoverable, BR/EDR not supported) +
        // Complete List of 128-bit Service UUIDs (0x07) = the Improv service.
        let adv = adv_data(None);
        HOST.set_adv(adv.as_slice());
        // Scan response: the complete local name (NO Flags AD). A distinct name
        // ("heapless-ble") so a scanner doesn't confuse us with older DUTs still
        // advertising "heapless-c6"/"-imp" within the rigs' shared BLE range.
        HOST.set_scan_rsp(&[
            0x09, 0x09, b'h', b'l', b's', b'-', b'f', b'i', b'x', b'2',
        ]);
        // Distinctive static random address for this build so a central can't reuse
        // a GATT cache from an earlier build (LE order; MSB C0 = static random).
        HOST.set_random_addr([0x02, 0x00, 0x0f, 0x1f, 0xde, 0xc0]); // C0:DE:1F:0F:00:02
        reset_improv();
    }
}

/// Next HCI command to send: the bring-up Reset, or a live scan-response refresh
/// after `ns_ble_set_name` while advertising. 0 when idle. The firmware calls it
/// every BLE poll, so a rename made while a central is connected goes out when
/// advertising resumes (the disconnect path re-sends it itself — see hci.rs).
#[no_mangle]
pub extern "C" fn ns_ble_poll_cmd(out: *mut u8, cap: u32) -> u32 {
    let mut b: Buf<64> = Buf::new();
    let n = unsafe { HOST.poll_cmd(&mut b) };
    if n == 0 {
        return 0;
    }
    copy_out(b.as_slice(), out, cap)
}

/// Peripheral-initiated GRACEFUL disconnect of the current BLE link: writes an
/// HCI_Disconnect (reason 0x13) for the firmware to feed the controller, or 0 if
/// not connected. Called at wss-handshake start to tear down the VESTIGIAL
/// post-provision link (the central already has the redirect + PROVISIONED over
/// BLE) so coex stops yielding ~28% of WiFi airtime to a dead link during the TLS
/// handshake. The controller fires EV_DISCONN within ~1 connection interval (vs the
/// ~6s supervision timeout), which drives the host back to advertising (connectable)
/// and frees the player-transport heap — see ns_ble_on_hci's disconnect branch.
#[no_mangle]
pub extern "C" fn ns_ble_disconnect(out: *mut u8, cap: u32) -> u32 {
    let mut b: Buf<64> = Buf::new();
    let n = unsafe { HOST.disconnect_cmd(&mut b) };
    if n == 0 {
        return 0;
    }
    copy_out(b.as_slice(), out, cap)
}

/// Wrap an ATT payload in L2CAP (CID 0x0004) + an HCI ACL for `handle` into `out`.
fn wrap_att_acl(handle: u16, att: &[u8], out: *mut u8, cap: u32) -> u32 {
    let mut l2buf: Buf<{ GATT_RSP_MAX + 4 }> = Buf::new();
    let _ = l2buf.extend(&(att.len() as u16).to_le_bytes());
    let _ = l2buf.extend(&[0x04, 0x00]);
    let _ = l2buf.extend(att);
    // [H4 type][handle:2][len:2] + the L2CAP header and PDU: a full-MTU PDU needs all
    // nine header bytes (8 dropped every notification of exactly ATT_MTU bytes).
    let mut aclb: Buf<{ GATT_RSP_MAX + 9 }> = Buf::new();
    if acl(handle, l2buf.as_slice(), &mut aclb).is_err() {
        return 0;
    }
    copy_out(aclb.as_slice(), out, cap)
}

/// Build an L2CAP Connection Parameter Update Request (LE signaling channel, CID
/// 0x0005) as a ready-to-send HCI ACL, asking the central to raise the BLE
/// supervision timeout to ~6s (interval 30-50ms, latency 0).
///
/// WHY: provisioning fails on rig-2 when the BLE central drops mid-join. The
/// WiFi-active association+4-way+DHCP window is ~4-5s, dominated by a ~3s AP-side
/// DHCP-OFFER stall (the rig's hostapd/dnsmasq buffer-then-bursts the OFFER —
/// measured, and independent of our coex: it persists with WiFi at full priority
/// and our uplink frames are already PM=0). Single-radio coex can't both service
/// BLE every connection interval AND keep DHCP fast, so the short-supervision
/// dongle times the link out. Raising the supervision timeout lets the link ride
/// out the stall. This is the SPEC-CORRECT request (the central owns the LL
/// instant), distinct from the peripheral-initiated LL Connection Update that hit
/// 0x28 Instant Passed (see hci.rs). BlueZ applies it via a proper LL update; we
/// pick up the new interval from the LE Connection Update Complete event.
fn conn_param_update_req_acl(handle: u16, out: *mut u8, cap: u32) -> u32 {
    conn_param_req_acl(handle, 600, out, cap)
}

/// Connection intervals (1.25 ms units, min..max) we ask the central for. SLOW is the
/// connect-time request (provisioning: the Wi-Fi join shares the radio). FAST, while the
/// player service moves data, is what an upload needs: each connection event carries a
/// few LL PDUs each way, so the event rate bounds throughput (Android otherwise keeps the
/// 30-50 ms it was asked for). FAST_IOS is the same within Apple's rules (min >= 15 ms,
/// max >= min + 15 ms), sent when a central rejects FAST.
pub const INTERVAL_SLOW: (u16, u16) = (24, 40); // 30-50 ms
pub const INTERVAL_FAST: (u16, u16) = (6, 12); // 7.5-15 ms
pub const INTERVAL_FAST_IOS: (u16, u16) = (12, 24); // 15-30 ms

/// The request itself, with supervision timeout `timeout_10ms` (10 ms units), at the
/// SLOW interval. Each request carries a fresh signaling identifier (1..=255).
fn conn_param_req_acl(handle: u16, timeout_10ms: u16, out: *mut u8, cap: u32) -> u32 {
    conn_interval_req_acl(handle, INTERVAL_SLOW, timeout_10ms, out, cap)
}

fn conn_interval_req_acl(handle: u16, iv: (u16, u16), timeout_10ms: u16, out: *mut u8, cap: u32) -> u32 {
    static mut SIG_ID: u8 = 0;
    unsafe {
        SUPERVISION_REQ = timeout_10ms;
        CONN_PARAM_RESULT = 0;
    }
    let id = unsafe {
        SIG_ID = SIG_ID.wrapping_add(1).max(1);
        SIG_ID
    };
    let mut l2: Buf<20> = Buf::new();
    let _ = l2.extend(&12u16.to_le_bytes()); // L2CAP basic length = 12 (the C-frame below)
    let _ = l2.extend(&[0x05, 0x00]); // CID = 0x0005 (LE signaling)
    let _ = l2.extend(&[0x12, id, 0x08, 0x00]); // Code=Conn Param Update Req, Id, CmdLen=8
    let _ = l2.extend(&iv.0.to_le_bytes()); // interval min (1.25 ms units)
    let _ = l2.extend(&iv.1.to_le_bytes()); // interval max
    let _ = l2.extend(&0u16.to_le_bytes()); // slave latency = 0 (answer every event when we can)
    let _ = l2.extend(&timeout_10ms.to_le_bytes()); // supervision timeout (600 = 6 s on connect)
    let mut aclb: Buf<24> = Buf::new();
    if acl(handle, l2.as_slice(), &mut aclb).is_err() {
        return 0;
    }
    copy_out(aclb.as_slice(), out, cap)
}

/// Ask the central (L2CAP Connection Parameter Update Request, same interval 30-50 ms,
/// latency 0) for a supervision timeout of `timeout_10ms` x 10 ms on the current link, as
/// a ready-to-send ACL into `out`; 0 bytes if not connected. The central owns the LL
/// instant, as with the connect-time request. A central that declines (iOS caps the
/// timeout at 6 s) just keeps the current parameters: the response is ignored.
#[no_mangle]
pub extern "C" fn ns_ble_supervision_timeout_req(timeout_10ms: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(h) = (unsafe { HOST.conn_handle() }) else {
        return 0;
    };
    conn_param_req_acl(h, timeout_10ms.clamp(10, 3200) as u16, out, cap)
}

/// Process a received HCI packet (event or ACL). Writes any response ACL into
/// `out`, returning its length. ATT requests run the Improv GATT service; an RPC
/// write that carries Wi-Fi credentials stashes them for the firmware to act on.
#[no_mangle]
pub extern "C" fn ns_ble_on_hci(pkt: *const u8, len: u32, out: *mut u8, cap: u32) -> u32 {
    if pkt.is_null() || len == 0 {
        return 0;
    }
    let s = unsafe { core::slice::from_raw_parts(pkt, len as usize) };
    match s[0] {
        H4_EVT => {
            let was_connected = matches!(unsafe { HOST.state }, HostState::Connected(_));
            let mut b: Buf<64> = Buf::new();
            let n = unsafe { HOST.on_event(s, &mut b) };
            // A fresh central connection must start the Improv flow CLEAN. The service is a
            // static, so a stale error/state from a prior FAILED attempt otherwise persists
            // and every reconnect reads it straight back — making the provisioner's retries
            // useless (a sticky "invalid_rpc" across all 3 attempts). Reset on the 0->1
            // connection edge.
            let now_connected = matches!(unsafe { HOST.state }, HostState::Connected(_));
            if now_connected && !was_connected {
                unsafe {
                    reset_improv();
                    // Re-apply the live device name to the fresh service's GAP
                    // Device-Name (0x2A00) so a central that connects and reads it
                    // gets the real name, not the build default (the service is a
                    // static that we rebuild clean on every connection edge).
                    if let Some(svc) = IMPROV.as_mut() {
                        svc.set_device_name(DEVICE_NAME.as_slice());
                        // ...except a failed join nobody heard: a central that lost the link
                        // mid-join reconnects and reads the error-state characteristic.
                        if let Some(reason) = UNDELIVERED_FAIL {
                            svc.finish_provisioning_detail(false, reason, &[]);
                        }
                    }
                    NOTIFY_N = 0;
                    HAS_PENDING = false;
                    L2CAP.reset(); // drop any partial fragment from a prior link
                    // Allocate the player-transport buffers for THIS session (freed on
                    // disconnect below) — they must not sit in permanent BSS starving the
                    // TLS server's DMA-capable heap during a no-central wss stream. Replies
                    // need no buffer: they go out from the caller's (ReplyDrain, #2225).
                    PLAYER_RX.alloc();
                    PLAYER_TX.end();
                    PLAYER_WRITES = 0;
                    IMPROV_USED = false;
                    CREDIT_SENT = None;
                    CONN_PARAM_RESULT = 0;
                    if MESH_CONNECTING && !HOST.is_central() {
                        // A phone connected before our attempt went out: it is moot.
                        MESH_CONNECTING = false;
                        mesh_event(MESH_EV_DOWN, [0; 6]);
                    }
                    if HOST.is_central() {
                        // A mesh link this lamp asked for: set the peer up as a GATT server. A
                        // central asks no connection parameters (it chose them).
                        MESH_CONNECTING = false;
                        if let Some(h) = player_handles() {
                            match mesh_make() {
                                Some(m) => m.start_central(h),
                                None => {
                                    // No room for the link: close it, as a failed setup.
                                    MESH_CLOSE = true;
                                    mesh_event(MESH_EV_DOWN, [0; 6]);
                                }
                            }
                        }
                        return if n == 0 { 0 } else { copy_out(b.as_slice(), out, cap) };
                    }
                }
                // On the fresh connection, ask the central to raise the supervision timeout so the
                // link survives the multi-second WiFi-active join (see conn_param_update_req_acl).
                // A connection-complete event carries no HCI command (n==0), so the ACL is the only
                // thing to send here. BlueZ's response arrives on CID 0x0005 and is harmlessly
                // ignored by the ATT-only ACL path below; the applied params surface via the LE
                // Connection Update Complete event.
                if let Some(h) = unsafe { HOST.conn_handle() } {
                    return conn_param_update_req_acl(h, out, cap);
                }
            } else if was_connected && !now_connected {
                // Central disconnected: return the player-transport buffers to the heap so a
                // subsequent heavy wss streaming session has the full DMA-capable pool.
                unsafe {
                    PLAYER_RX.release();
                    PLAYER_TX.end();
                    if mesh().is_some_and(|m| m.active) {
                        mesh_event(MESH_EV_DOWN, HOST.peer());
                    }
                    mesh_free();
                    MESH_CLOSE = false;
                }
            }
            unsafe {
                if MESH_CONNECTING && HOST.connect_failed != MESH_FAILED_SEEN {
                    // The attempt ended without a link.
                    MESH_CONNECTING = false;
                    mesh_event(MESH_EV_DOWN, [0; 6]);
                }
                MESH_FAILED_SEEN = HOST.connect_failed;
            }
            if n == 0 {
                0
            } else {
                copy_out(b.as_slice(), out, cap)
            }
        }
        H4_ACL => {
            // AclPacket wants the ACL packet WITHOUT the H4 type byte: [handle:2][len:2][data..].
            let Some(acl_pkt) = AclPacket::parse(&s[1..]) else {
                return 0;
            };
            let handle = acl_pkt.handle;
            // Recombine across HCI-ACL fragments before touching ATT. A single-fragment write
            // completes in one push; a fragmented one (the 35-byte SendWifi RPC when the
            // controller's ACL buffer is smaller than the PDU) completes on a later fragment.
            let l2 = match unsafe { L2CAP.push(&acl_pkt) } {
                Ok(Some(full)) => full,
                Ok(None) => return 0, // more fragments needed
                Err(_) => {
                    unsafe { L2CAP.reset() };
                    return 0;
                }
            };
            if l2.len() >= 10 && u16::from_le_bytes([l2[2], l2[3]]) == 0x0005 && l2[4] == 0x13 {
                // LE signaling: Connection Parameter Update Response [code][id][len:2][result:2].
                let result = u16::from_le_bytes([l2[8], l2[9]]);
                unsafe { CONN_PARAM_RESULT = if result == 0 { 1 } else { 2 } };
                return 0;
            }
            if l2.len() < 4 || u16::from_le_bytes([l2[2], l2[3]]) != 0x0004 {
                return 0; // only the ATT channel
            }
            let Some(pdu) = AttPdu::parse(&l2[4..]) else {
                return 0;
            };
            let central_link = unsafe { mesh().filter(|m| m.active && m.central) };
            if let (Some(m), true) = (central_link, matches!(pdu.opcode, 0x01 | 0x03 | 0x0b | 0x13 | 0x1b)) {
                // The mesh link's GATT client: the peer's responses and notifications.
                unsafe {
                    match m.on_att(pdu.opcode, pdu.params) {
                        MeshRx::Data(v) => PLAYER_RX.push(v),
                        MeshRx::Up => mesh_event(MESH_EV_UP_CENTRAL, HOST.peer()),
                        MeshRx::Failed => MESH_CLOSE = true,
                        MeshRx::None => {}
                    }
                }
                return 0;
            }
            let svc = unsafe { IMPROV.as_mut() };
            let Some(svc) = svc else { return 0 };
            // Player-transport RX writes: reassemble length-prefixed frames off the
            // write stream and never touch the Improv state machine / GATT storage
            // (the frames dwarf an attribute value). A write-request still gets its
            // ATT ack so the app's writeValueWithResponse resolves in order.
            if (pdu.opcode == ATT_WRITE_REQ || pdu.opcode == ATT_WRITE_CMD)
                && pdu.params.len() >= 2
                && u16::from_le_bytes([pdu.params[0], pdu.params[1]]) == svc.player_rx_handle()
            {
                unsafe {
                    PLAYER_RX.push(&pdu.params[2..]);
                    PLAYER_WRITES = PLAYER_WRITES.wrapping_add(1);
                    PLAYER_ACTIVITY = PLAYER_ACTIVITY.wrapping_add(1);
                    if !mesh().is_some_and(|m| m.active) && blemesh::frame_head(PLAYER_RX.buf.as_slice()).is_some_and(|(mesh, _)| mesh) {
                        // Another lamp linked to this one for the mesh (it writes mesh frames).
                        if let Some(h) = player_handles() {
                            match mesh_make() {
                                Some(m) => {
                                    m.start_peripheral(h, svc.db.att_mtu());
                                    mesh_event(MESH_EV_UP_PERIPHERAL, HOST.peer());
                                }
                                // No room for the link: close it, as a failed setup.
                                None => MESH_CLOSE = true,
                            }
                        }
                    }
                }
                if pdu.opcode == ATT_WRITE_REQ {
                    let mut att: Buf<GATT_RSP_MAX> = Buf::new();
                    let _ = att.extend(&[ATT_WRITE_RSP]);
                    return wrap_att_acl(handle, att.as_slice(), out, cap);
                }
                return 0;
            }
            // The credit characteristic's value is live (player_credit_value), not stored.
            if pdu.opcode == ATT_READ_REQ
                && pdu.params.len() >= 2
                && u16::from_le_bytes([pdu.params[0], pdu.params[1]]) == svc.player_credit_handle()
            {
                let v = player_credit_value();
                let mut att: Buf<GATT_RSP_MAX> = Buf::new();
                let _ = att.extend(&[ATT_READ_RSP]);
                let _ = att.extend(&v);
                unsafe { CREDIT_SENT = Some((PLAYER_WRITES, v[4])) };
                return wrap_att_acl(handle, att.as_slice(), out, cap);
            }
            if (pdu.opcode == ATT_WRITE_REQ || pdu.opcode == ATT_WRITE_CMD)
                && pdu.params.len() >= 2
                && u16::from_le_bytes([pdu.params[0], pdu.params[1]]) == svc.rpc_command_handle()
            {
                unsafe { IMPROV_USED = true };
            }
            let mut att: Buf<GATT_RSP_MAX> = Buf::new();
            let outcome = svc.handle_att(pdu.opcode, pdu.params, &mut att);
            // Stash Wi-Fi credentials for the firmware; queue notifications.
            match outcome.action {
                Action::Provision(creds) => unsafe {
                    UNDELIVERED_FAIL = None; // a new attempt: the old outcome is moot
                    PENDING_SSID.clear();
                    PENDING_PASS.clear();
                    let _ = PENDING_SSID.extend(creds.ssid.as_slice());
                    let _ = PENDING_PASS.extend(creds.pass.as_slice());
                    HAS_PENDING = true;
                },
                Action::Identify => unsafe { IDENTIFY_PENDING = true },
                _ => {}
            }
            queue_notifications(&outcome.notify);
            if outcome.resp_len == 0 {
                return 0; // write-command: no ATT response
            }
            wrap_att_acl(handle, att.as_slice(), out, cap)
        }
        _ => 0,
    }
}

fn queue_notifications(handles: &[u16]) {
    unsafe {
        for &h in handles {
            if h != 0 && NOTIFY_N < NOTIFY_Q.len() {
                NOTIFY_Q[NOTIFY_N] = h;
                NOTIFY_N += 1;
            }
        }
    }
}

/// Poll for the next queued characteristic notification (current-state / error /
/// RPC-result) as a ready-to-send ACL. Returns 0 when the queue is empty. The
/// firmware calls this in its loop after `ns_ble_on_hci`.
#[no_mangle]
pub extern "C" fn ns_ble_poll_notify(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        if NOTIFY_N == 0 {
            return 0;
        }
        let Some(conn) = HOST.conn_handle() else {
            NOTIFY_N = 0;
            return 0;
        };
        let h = NOTIFY_Q[0];
        NOTIFY_Q.copy_within(1..NOTIFY_N, 0);
        NOTIFY_N -= 1;
        let Some(svc) = IMPROV.as_ref() else { return 0 };
        let mut ntf: Buf<GATT_RSP_MAX> = Buf::new();
        if svc.db.notification(h, &mut ntf) == 0 {
            return 0;
        }
        wrap_att_acl(conn, ntf.as_slice(), out, cap)
    }
}

/// Take the next complete player-protocol frame reassembled from RX writes into
/// `out`, returning its length (0 if none yet). The firmware computes the reply
/// and sends it via ns_ble_player_notify.
// --- The mesh's BLE link (docs/design/mesh-discovery-invite.md §7; netstack blemesh.rs) ---

/// The link (one per lamp: one BLE connection), on the heap only while a mesh link is up
/// (made when this lamp connects as central for the mesh, or a central writes mesh frames;
/// freed when the connection ends). Null otherwise: ~330 B of static RAM a lamp paid at every
/// boot before MESH ON's block, which no longer fit at 580+580 LEDs on a C6. Without room the
/// link is refused (closed; MESH INFO counts it in `setup_failed`), as a failed setup is.
static mut MESH: *mut MeshLink = core::ptr::null_mut();
/// The link's counters while no link is up (they run on across links).
static mut MESH_STATS: LinkStats = LinkStats { frames_tx: 0, writes: 0, notifies: 0, credit_waits: 0, setup_failed: 0 };

/// The mesh link, if one is up.
unsafe fn mesh() -> Option<&'static mut MeshLink> {
    MESH.as_mut()
}

/// The mesh link, made now (None: no room; counted as a failed setup).
unsafe fn mesh_make() -> Option<&'static mut MeshLink> {
    if MESH.is_null() {
        let p = malloc(core::mem::size_of::<MeshLink>()) as *mut MeshLink;
        if p.is_null() {
            MESH_STATS.setup_failed = MESH_STATS.setup_failed.wrapping_add(1);
            return None;
        }
        p.write(MeshLink::new());
        (*p).stats = MESH_STATS;
        MESH = p;
    }
    MESH.as_mut()
}

/// The connection ended: keep the counters, free the link.
unsafe fn mesh_free() {
    if let Some(m) = mesh() {
        MESH_STATS = m.stats;
        free(MESH as *mut u8);
        MESH = core::ptr::null_mut();
    }
}
/// A mesh connection attempt is outstanding, and the host's failure count seen last.
static mut MESH_CONNECTING: bool = false;
static mut MESH_FAILED_SEEN: u32 = 0;
/// Close the link (the mesh asked, or the peer's setup failed).
static mut MESH_CLOSE: bool = false;
const MESH_EV_UP_CENTRAL: u32 = 1;
const MESH_EV_UP_PERIPHERAL: u32 = 2;
const MESH_EV_DOWN: u32 = 3;
static mut MESH_EVENTS: [(u32, [u8; 6]); 4] = [(0, [0; 6]); 4];
static mut MESH_EVENTS_N: usize = 0;

unsafe fn mesh_event(ev: u32, addr: [u8; 6]) {
    let q = &mut *core::ptr::addr_of_mut!(MESH_EVENTS);
    if MESH_EVENTS_N < q.len() {
        q[MESH_EVENTS_N] = (ev, addr);
        MESH_EVENTS_N += 1;
    }
}

/// This lamp's player-service handles (a peer lamp has the same layout).
unsafe fn player_handles() -> Option<Handles> {
    let svc = IMPROV.as_ref()?;
    let h = Handles { rx: svc.player_rx_handle(), tx: svc.player_tx_handle(), credit: svc.player_credit_handle() };
    (h.rx != 0 && h.tx != 0 && h.credit != 0).then_some(h)
}

/// Connect to `addr` (a lamp's advertising address) for a mesh link: 1 if asked. `gentle`: the
/// attempt leaves Wi-Fi most of the radio (hci.rs `CONNECT_GENTLE`).
#[no_mangle]
pub extern "C" fn ns_ble_mesh_connect(addr: *const u8, gentle: u32) -> u32 {
    if addr.is_null() {
        return 0;
    }
    let a = unsafe { *(addr as *const [u8; 6]) };
    unsafe {
        if !HOST.connect(a, if gentle != 0 { hci::CONNECT_GENTLE } else { hci::CONNECT_FULL }) {
            return 0;
        }
        MESH_CONNECTING = true;
        MESH_FAILED_SEEN = HOST.connect_failed;
    }
    1
}

/// Close the mesh link, or give up the attempt (a down event follows).
#[no_mangle]
pub extern "C" fn ns_ble_mesh_disconnect() {
    unsafe {
        if mesh().is_some_and(|m| m.active) {
            MESH_CLOSE = true;
        } else if HOST.connecting() {
            HOST.cancel_connect();
        }
    }
}

/// The next link event: 1 up as central, 2 up as peripheral, 3 down (or the attempt
/// failed); 0 none. `addr` gets the peer's address.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_event(addr: *mut u8) -> u32 {
    unsafe {
        if MESH_EVENTS_N == 0 {
            return 0;
        }
        let q = &mut *core::ptr::addr_of_mut!(MESH_EVENTS);
        let (ev, a) = q[0];
        q.copy_within(1..MESH_EVENTS_N, 0);
        MESH_EVENTS_N -= 1;
        if !addr.is_null() {
            core::ptr::copy_nonoverlapping(a.as_ptr(), addr, 6);
        }
        ev
    }
}

/// The current connection carries the mesh (it is not an app's session).
#[no_mangle]
pub extern "C" fn ns_ble_mesh_link() -> u32 {
    unsafe { (mesh().is_some_and(|m| m.active) || HOST.connecting()) as u32 }
}

/// A frame can be queued on the link now.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_ready() -> u32 {
    unsafe { mesh().is_some_and(|m| m.ready()) as u32 }
}

/// Queue one mesh frame on the link: 1 if taken.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_send(frame: *const u8, len: u32) -> u32 {
    if frame.is_null() {
        return 0;
    }
    unsafe { mesh().is_some_and(|m| m.queue(core::slice::from_raw_parts(frame, len as usize))) as u32 }
}

/// One mesh frame the link delivered (into `out`): its length, 0 if none.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_take_frame(out: *mut u8, cap: u32) -> u32 {
    if out.is_null() || cap == 0 {
        return 0;
    }
    let dst = unsafe { core::slice::from_raw_parts_mut(out, cap as usize) };
    unsafe { PLAYER_RX.take(dst, true) as u32 }
}

/// The link's next packet to the controller (an HCI command or ACL, H4-typed): a close,
/// the central's setup request, or the next chunk of the queued frame; 0 bytes if none.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_poll(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        if MESH_CLOSE {
            MESH_CLOSE = false;
            let mut b: Buf<64> = Buf::new();
            return if HOST.disconnect_cmd(&mut b) > 0 { copy_out(b.as_slice(), out, cap) } else { 0 };
        }
        let Some(conn) = HOST.conn_handle() else { return 0 };
        let Some(m) = mesh().filter(|m| m.active) else { return 0 };
        let mut att = [0u8; GATT_RSP_MAX];
        let mut n = m.poll_setup(&mut att);
        // A peripheral's notifications share the TX characteristic: never mid-reply.
        if n == 0 && (m.central || !PLAYER_TX.pending()) {
            n = m.poll_tx(&mut att);
        }
        if n == 0 {
            return 0;
        }
        wrap_att_acl(conn, &att[..n], out, cap)
    }
}

/// The link's counters for MESH INFO, into `out[0..6]`: active | central << 1 | setup << 4,
/// MTU, frames sent, writes, notifications, credit waits.
#[no_mangle]
pub extern "C" fn ns_ble_mesh_stats(out: *mut u32) {
    if out.is_null() {
        return;
    }
    let o = unsafe { core::slice::from_raw_parts_mut(out, 6) };
    // No link up: the counters kept since the last one, flags 0, the default MTU.
    let (flags, mtu, st) = match unsafe { mesh() } {
        Some(m) => (m.active as u32 | (m.central as u32) << 1 | (m.setup as u32) << 4, m.mtu() as u32, m.stats),
        None => (0, 23, unsafe { MESH_STATS }),
    };
    o.copy_from_slice(&[flags, mtu, st.frames_tx, st.writes, st.notifies, st.credit_waits]);
}

/// Bytes the reassembler can still take: the ring drain moves a packet only when its
/// payload fits (the rest waits in the ring, within the write credits).
#[no_mangle]
pub extern "C" fn ns_ble_player_rx_room() -> u32 {
    unsafe {
        // Hold packets back only while a whole frame waits for the player loop (it will be
        // taken, so the room comes back); otherwise the old overflow resync applies, so a
        // frame nobody takes can never stall the ring.
        let s = PLAYER_RX.buf.as_slice();
        let waiting = blemesh::frame_head(s).is_some_and(|(_, flen)| s.len() >= 4 + flen);
        if !PLAYER_RX.buf.ready() || !waiting {
            return u32::MAX;
        }
        (PLAYER_RX.buf.cap - PLAYER_RX.buf.len()) as u32
    }
}

/// The next complete player frame, in place (no copy): its payload pointer in `*out` and
/// its length; 0 if none. Pass the length to ns_ble_player_frame_done once handled.
#[no_mangle]
pub extern "C" fn ns_ble_player_frame_peek(out: *mut *const u8) -> u32 {
    if out.is_null() {
        return 0;
    }
    unsafe {
        let s = PLAYER_RX.buf.as_slice();
        let Some((is_mesh, flen)) = blemesh::frame_head(s) else { return 0 };
        if is_mesh {
            return 0;
        }
        if flen == 0 || flen > PLAYER_FRAME_MAX {
            let rx = &mut *core::ptr::addr_of_mut!(PLAYER_RX);
            if flen > PLAYER_FRAME_MAX && flen <= PLAYER_SKIP_MAX {
                // Too long to take, but a plausible frame: skip exactly it, so the next frame
                // still parses, and count it (the caller answers too_large).
                rx.oversize = rx.oversize.wrapping_add(1);
                rx.oversize_len = flen as u32;
                let n = s.len();
                if n >= 4 + flen {
                    rx.buf.drain_front(4 + flen);
                } else {
                    rx.skip = 4 + flen - n;
                    rx.buf.clear();
                }
            } else {
                rx.buf.clear(); // bad length: resync (the caller answers too_large)
            }
            return u32::MAX;
        }
        if s.len() < 4 + flen {
            return 0;
        }
        *out = s.as_ptr().add(4);
        flen as u32
    }
}

/// Drop the frame ns_ble_player_frame_peek returned.
#[no_mangle]
pub extern "C" fn ns_ble_player_frame_done(len: u32) {
    unsafe { PLAYER_RX.buf.drain_front(4 + len as usize) };
}

/// Too-long player frames skipped since boot; `*len` = the last one's length.
#[no_mangle]
pub extern "C" fn ns_ble_player_oversize(len: *mut u32) -> u32 {
    unsafe {
        if !len.is_null() {
            *len = PLAYER_RX.oversize_len;
        }
        PLAYER_RX.oversize
    }
}

#[no_mangle]
pub extern "C" fn ns_ble_player_take_frame(out: *mut u8, cap: u32) -> u32 {
    if out.is_null() || cap == 0 {
        return 0;
    }
    let dst = unsafe { core::slice::from_raw_parts_mut(out, cap as usize) };
    unsafe { PLAYER_RX.take(dst, false) as u32 }
}

/// Queue a player-protocol reply to notify back on the TX characteristic:
/// length-prefixed and drained to the central in MTU chunks by
/// ns_ble_player_poll_notify. Replaces any still-draining reply (the protocol is
/// strictly request/reply, and the firmware drains one fully before the next).
#[no_mangle]
pub extern "C" fn ns_ble_player_notify(data: *const u8, len: u32) {
    unsafe {
        // Sent from the caller's reply as it stands (ReplyDrain): no copy, so a reply goes
        // out whatever the heap holds (#2225). The caller drains it at once with
        // ns_ble_player_poll_notify, then calls ns_ble_player_notify_end.
        if data.is_null() || len as usize > PLAYER_REPLY_MAX {
            PLAYER_TX.end();
            return;
        }
        PLAYER_TX.start(data, len as usize);
    }
}

/// The reply passed to ns_ble_player_notify is no longer referenced (drained or abandoned):
/// the caller may reuse its buffer.
#[no_mangle]
pub extern "C" fn ns_ble_player_notify_end() {
    unsafe { PLAYER_TX.end() }
}

/// Pop the next MTU chunk of the pending player reply as a ready-to-send TX
/// notification ACL. Returns 0 when the reply is fully drained. The firmware
/// loops this after ns_ble_player_notify, like the Improv notification flush.
#[no_mangle]
pub extern "C" fn ns_ble_player_poll_notify(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        if !PLAYER_TX.pending() {
            return 0;
        }
        let Some(conn) = HOST.conn_handle() else {
            PLAYER_TX.end(); // no link — abandon the drain
            return 0;
        };
        let Some(svc) = IMPROV.as_ref() else {
            PLAYER_TX.end();
            return 0;
        };
        let mut chunk = [0u8; GATT_RSP_MAX];
        let want = player_tx_chunk().min(GATT_RSP_MAX - 3);
        let n = PLAYER_TX.next(&mut chunk[..want]);
        let mut att: Buf<GATT_RSP_MAX> = Buf::new();
        if att.extend(&[ATT_HANDLE_VALUE_NTF]).is_err()
            || att.extend(&svc.player_tx_handle().to_le_bytes()).is_err()
            || att.extend(&chunk[..n]).is_err()
        {
            PLAYER_TX.end();
            return 0;
        }
        wrap_att_acl(conn, att.as_slice(), out, cap)
    }
}

/// Retrieve pending Wi-Fi credentials from an Improv SendWifi RPC. Copies the SSID
/// and passphrase (NUL-terminated) into the caller's buffers and returns 1 if a
/// request was pending (clearing it), else 0.
#[no_mangle]
pub extern "C" fn ns_ble_take_wifi(ssid: *mut u8, ssid_cap: u32, pass: *mut u8, pass_cap: u32) -> u32 {
    unsafe {
        if !HAS_PENDING {
            return 0;
        }
        HAS_PENDING = false;
        let sn = copy_out(PENDING_SSID.as_slice(), ssid, ssid_cap.saturating_sub(1));
        *ssid.add(sn as usize) = 0;
        let pn = copy_out(PENDING_PASS.as_slice(), pass, pass_cap.saturating_sub(1));
        *pass.add(pn as usize) = 0;
        1
    }
}

/// Take a pending Improv Identify request (1 = one arrived since the last call).
/// The firmware answers it with a brief blink on every output (D-259).
#[no_mangle]
pub extern "C" fn ns_ble_take_identify() -> u32 {
    unsafe {
        let pending = IDENTIFY_PENDING;
        IDENTIFY_PENDING = false;
        pending as u32
    }
}

/// Report the outcome of the firmware's Wi-Fi connection attempt back to Improv
/// (updates current-state/error/result + queues their notifications). On success,
/// `url` (UTF-8, `url_len` bytes; may be null/0) is packed into the SendWifi RPC
/// result as the redirect the provisioner reads to reach the joined device.
#[no_mangle]
pub extern "C" fn ns_ble_provision_result(ok: u32, url: *const u8, url_len: u32) {
    unsafe {
        UNDELIVERED_FAIL = None;
        let Some(svc) = IMPROV.as_mut() else { return };
        // The &str borrow is valid for this call; finish_provisioning copies the bytes
        // into the result buffer immediately, so it need not outlive the call.
        if ok != 0 && !url.is_null() && url_len > 0 {
            let s = core::slice::from_raw_parts(url, url_len as usize);
            match core::str::from_utf8(s) {
                Ok(u) => svc.finish_provisioning(true, &[u]),
                Err(_) => svc.finish_provisioning(true, &[]),
            }
        } else {
            svc.finish_provisioning(ok != 0, &[]);
        }
        let (c, e, r) =
            (svc.current_state_handle(), svc.error_state_handle(), svc.rpc_result_handle());
        queue_notifications(&[c, e, r]);
    }
}

/// Report a FAILED Wi-Fi join with Splanc's reason byte (`improv::join_failure`: 1 = the
/// SSID isn't on the air, 2 = the AP rejected the password). The error-state value becomes
/// `[UnableToConnect, reason]`: Improv clients read byte 0 and see "unable to connect"; the
/// Splanc app reads byte 1 too.
#[no_mangle]
pub extern "C" fn ns_ble_provision_fail(reason: u32) {
    unsafe {
        let Some(svc) = IMPROV.as_mut() else { return };
        svc.finish_provisioning_detail(false, reason as u8, &[]);
        // Kept for a reconnecting central until one acknowledges it (see UNDELIVERED_FAIL).
        UNDELIVERED_FAIL = Some(reason as u8);
        // State + error only: a failed join has no RPC result, and an empty result
        // notification reads as "join done, no URL" to a central that missed the error
        // (the HITL provisioner).
        queue_notifications(&[svc.current_state_handle(), svc.error_state_handle()]);
    }
}

/// The Wi-Fi details the central sent are refused (Improv `NotAuthorized`), not tried.
#[no_mangle]
pub extern "C" fn ns_ble_provision_refuse() {
    unsafe {
        UNDELIVERED_FAIL = None;
        let Some(svc) = IMPROV.as_mut() else { return };
        svc.refuse_provisioning();
        queue_notifications(&[svc.current_state_handle(), svc.error_state_handle()]);
    }
}

/// The central LL-acked every Improv notification sent so far (the firmware's
/// completed-packets accounting): a failed join's report has been heard.
#[no_mangle]
pub extern "C" fn ns_ble_report_delivered() {
    unsafe { UNDELIVERED_FAIL = None };
}

/// Set the advertised local name (the scan response) and the GAP Device Name.
/// Before bring-up it rides the initial advertising setup; afterwards (a live
/// rename) the host re-sends LE Set Scan Response Data on the next
/// `ns_ble_poll_cmd` while advertising, or when advertising resumes after a
/// connection — never touching a live link. A name over 29 bytes is advertised
/// Shortened (hci::name_ad); the primary advertisement (Flags + the Improv
/// service UUID the app filters on) is unchanged.
#[no_mangle]
pub extern "C" fn ns_ble_set_name(name: *const u8, len: u32) {
    if name.is_null() || len == 0 {
        return;
    }
    let s = unsafe { core::slice::from_raw_parts(name, (len as usize).min(32)) };
    let mut sr = [0u8; 31];
    let n = hci::scan_rsp(s, unsafe { KIOSK_FLAGS }, &mut sr);
    unsafe {
        HOST.set_scan_rsp(&sr[..n]);
        // Remember the name and expose it over GATT (GAP Device Name 0x2A00) so a
        // central can read it on connect even when coex starves the scan-response —
        // the binding iOS-bench failure (board surfaces UNNAMED). DEVICE_NAME is
        // re-applied to the service on every reconnect (see ns_ble_on_hci).
        DEVICE_NAME.clear();
        let _ = DEVICE_NAME.extend(s);
        if let Some(svc) = IMPROV.as_mut() {
            svc.set_device_name(s);
        }
    }
}

/// The kiosk marker's flags in the scan response (0 = none; hci::scan_rsp).
static mut KIOSK_FLAGS: u8 = 0;

/// The kiosk marker (docs/design/kiosk-mode.md "Finding a kiosk"): `flags` 0 = none, else
/// bit0 kiosk on, bit1 the QR's pass is required, bit2 busy, bit3 visitors control the mesh
/// group. Refreshed like a rename (`ns_ble_poll_cmd` while advertising; never on a live link).
/// The name stays as set ([`ns_ble_set_name`]), shortened if the marker needs the room.
#[no_mangle]
pub extern "C" fn ns_ble_set_kiosk(flags: u8) {
    unsafe {
        if KIOSK_FLAGS == flags {
            return;
        }
        KIOSK_FLAGS = flags;
        let mut sr = [0u8; 31];
        let n = hci::scan_rsp(DEVICE_NAME.as_slice(), flags, &mut sr);
        HOST.set_scan_rsp(&sr[..n]);
    }
}

/// The advert data: Flags + the Improv service UUID, then the mesh presence beacon AD
/// (docs/design/mesh-discovery-invite.md §5.1) when `beacon` is given: 21 or 31 bytes.
fn adv_data(beacon: Option<&[u8; 5]>) -> Buf<31> {
    let mut adv: Buf<31> = Buf::new();
    let _ = adv.extend(&[0x02, 0x01, 0x06]);
    let _ = adv.extend(&[0x11, 0x07]);
    let _ = adv.extend(&IMPROV_SVC_UUID);
    if let Some(b) = beacon {
        let _ = adv.extend(&[0x09, 0xFF, 0xFF, 0xFF, b'P']);
        let _ = adv.extend(b);
    }
    adv
}

/// Put the mesh presence beacon (5 bytes) in the advert, or take it out (`b` null). Sent
/// live (LE Set Advertising Data with advertising on) by `ns_ble_poll_cmd`; unchanged data
/// costs no HCI traffic.
#[no_mangle]
pub extern "C" fn ns_ble_set_beacon(b: *const u8) {
    let beacon = (!b.is_null()).then(|| {
        let mut a = [0u8; 5];
        a.copy_from_slice(unsafe { core::slice::from_raw_parts(b, 5) });
        a
    });
    let adv = adv_data(beacon.as_ref());
    unsafe { HOST.set_adv(adv.as_slice()) };
}

/// Scan for adverts at `permille` of the time (the controller runs a 30 ms window per
/// interval), or stop (0). Applied by `ns_ble_poll_cmd`.
#[no_mangle]
pub extern "C" fn ns_ble_scan(permille: u32) {
    unsafe { HOST.set_scan(permille.min(1000) as u16) };
}

/// Open the next scan window when it is due (hci.rs `scan_tick`): before `ns_ble_poll_cmd`,
/// every BLE poll.
#[no_mangle]
pub extern "C" fn ns_ble_scan_tick(now_ms: u32, rnd: u32, beacon_ms: u32, beacon_tu: u32) {
    unsafe { HOST.scan_tick(now_ms, rnd, (beacon_ms, beacon_tu as u16)) };
}

/// Whether the controller is scanning (as last commanded).
#[no_mangle]
pub extern "C" fn ns_ble_scanning() -> u32 {
    unsafe { HOST.scanning() as u32 }
}

/// A mesh presence beacon in one LE Advertising Report's parameters (`[sub][num]...`, the
/// LE Meta event without code and length): its advertiser's address, RSSI and the 5 beacon
/// bytes into `out` (6 + 1 + 5 = 12), or 0 if the report carries none. The firmware calls
/// it on every report in the controller callback, so reports never reach the shared HCI ring.
#[no_mangle]
pub extern "C" fn ns_ble_beacon_of_report(params: *const u8, len: u32, out: *mut u8) -> u32 {
    if params.is_null() || out.is_null() {
        return 0;
    }
    let p = unsafe { core::slice::from_raw_parts(params, len as usize) };
    let Some(r) = hci::parse_adv_report(p) else { return 0 };
    let mut i = 0;
    while i < r.data.len() {
        let l = r.data[i] as usize;
        if l == 0 || i + 1 + l > r.data.len() {
            return 0;
        }
        let ad = &r.data[i..i + 1 + l];
        if l == 9 && ad[1..5] == [0xFF, 0xFF, 0xFF, b'P'] {
            let o = unsafe { core::slice::from_raw_parts_mut(out, 12) };
            o[..6].copy_from_slice(&r.addr);
            o[6] = r.rssi as u8;
            o[7..].copy_from_slice(&ad[5..10]);
            return 12;
        }
        i += 1 + l;
    }
    0
}

/// Override the advertised (static random) BLE address before advertising starts.
/// `mac` is 6 bytes in on-air LE order (MSB must have its top two bits set for a
/// static random address). Gives each board a distinct address so a central can't
/// serve a stale GATT cache and two DUTs don't collide.
#[no_mangle]
pub extern "C" fn ns_ble_set_addr(mac: *const u8) {
    if mac.is_null() {
        return;
    }
    let s = unsafe { core::slice::from_raw_parts(mac, 6) };
    let mut a = [0u8; 6];
    a.copy_from_slice(s);
    unsafe { HOST.set_random_addr(a) };
}

/// Supervision timeout of the current BLE link in 10 ms units, for telemetry (0 if not
/// connected): whether the central applied a requested timeout.
#[no_mangle]
pub extern "C" fn ns_ble_supervision_10ms() -> u32 {
    unsafe { HOST.conn_supervision() as u32 }
}

/// HCI reason of the last BLE disconnect, for telemetry (0 = none yet).
#[no_mangle]
pub extern "C" fn ns_ble_last_disc_reason() -> u32 {
    unsafe { HOST.last_disc_reason() as u32 }
}

/// Host state for telemetry: 0=Init .. 6=Advertising, 7=Connected.
#[no_mangle]
pub extern "C" fn ns_ble_state() -> u32 {
    match unsafe { HOST.state } {
        HostState::Init => 0,
        HostState::ResetSent => 1,
        HostState::EvtMaskSent => 2,
        HostState::LeMaskSent => 8,
        HostState::BufSizeSent => 10,
        HostState::FeatSent => 11,
        HostState::RandAddrSent => 12,
        HostState::AdvParamsSent => 3,
        HostState::AdvDataSent => 4,
        HostState::ScanRspSent => 9,
        HostState::AdvEnableSent => 5,
        HostState::Advertising => 6,
        HostState::Connected(_) => 7,
        HostState::AdvOffForConnect => 13,
        HostState::Connecting => 14,
    }
}

/// Negotiated BLE connection interval in 1.25 ms units (0 if not connected). The coex
/// arbiter uses it to predict connection-event anchors and yield the radio to BLE only around them.
#[no_mangle]
pub extern "C" fn ns_ble_conn_interval() -> u32 {
    unsafe { HOST.conn_interval() as u32 }
}

/// The current link's parameters for telemetry, into `out[0..7]`: connection interval
/// (1.25 ms units), supervision timeout (10 ms units), ATT MTU, LL max TX / RX octets
/// (DLE), TX / RX PHY (1 = 1M, 2 = 2M, 3 = Coded). All 0 when not connected.
#[no_mangle]
pub extern "C" fn ns_ble_link_info(out: *mut u16) {
    if out.is_null() {
        return;
    }
    let o = unsafe { core::slice::from_raw_parts_mut(out, 8) };
    let host = unsafe { &*core::ptr::addr_of!(HOST) };
    if host.conn_handle().is_none() {
        o.fill(0);
        return;
    }
    let mtu = unsafe { IMPROV.as_ref() }.map(|s| s.db.att_mtu()).unwrap_or(23);
    let (dt, dr) = host.data_len();
    let (pt, pr) = host.phy();
    o.copy_from_slice(&[
        host.conn_interval(),
        host.conn_supervision(),
        mtu,
        dt,
        dr,
        pt as u16,
        pr as u16,
        host.link_cmd_status(),
    ]);
}

/// The credit characteristic's notification when the consumed count or the window moved
/// since the last one the central saw (and it subscribed), as a ready-to-send ACL; 0 bytes
/// otherwise. The firmware calls it after each drain of the HCI ring.
#[no_mangle]
pub extern "C" fn ns_ble_player_credit_poll(out: *mut u8, cap: u32) -> u32 {
    unsafe {
        let Some(conn) = HOST.conn_handle() else { return 0 };
        let Some(svc) = IMPROV.as_ref() else { return 0 };
        let h = svc.player_credit_handle();
        // The CCCD follows the value attribute; notifications only once it's enabled.
        let subscribed = svc.db.value_of(h + 1).map(|v| !v.is_empty() && v[0] & 1 != 0).unwrap_or(false);
        if h == 0 || !subscribed {
            return 0;
        }
        let v = player_credit_value();
        if CREDIT_SENT == Some((PLAYER_WRITES, v[4])) {
            return 0;
        }
        let mut ntf: Buf<GATT_RSP_MAX> = Buf::new();
        let _ = ntf.extend(&[ATT_HANDLE_VALUE_NTF]);
        let _ = ntf.extend(&h.to_le_bytes());
        let _ = ntf.extend(&v);
        CREDIT_SENT = Some((PLAYER_WRITES, v[4]));
        wrap_att_acl(conn, ntf.as_slice(), out, cap)
    }
}

/// Whether this connection's central has written an Improv RPC (see `IMPROV_USED`).
#[no_mangle]
pub extern "C" fn ns_ble_improv_used() -> u32 {
    unsafe { IMPROV_USED as u32 }
}

/// Player RX writes seen so far (wraps): the firmware compares successive values to tell
/// an active transfer from an idle link (ns_ble_conn_interval_req, ns_ble_request_2m).
#[no_mangle]
pub extern "C" fn ns_ble_player_activity() -> u32 {
    unsafe { PLAYER_ACTIVITY }
}

/// Ask the central for a connection interval: `mode` 0 = SLOW (30-50 ms), 1 = FAST
/// (7.5-15 ms), 2 = FAST_IOS (15-30 ms), keeping the last requested supervision timeout,
/// as a ready-to-send L2CAP request ACL; 0 bytes if not connected.
#[no_mangle]
pub extern "C" fn ns_ble_conn_interval_req(mode: u32, out: *mut u8, cap: u32) -> u32 {
    let Some(h) = (unsafe { HOST.conn_handle() }) else { return 0 };
    let iv = match mode {
        1 => INTERVAL_FAST,
        2 => INTERVAL_FAST_IOS,
        _ => INTERVAL_SLOW,
    };
    conn_interval_req_acl(h, iv, unsafe { SUPERVISION_REQ }, out, cap)
}

/// The central's answer to the last Connection Parameter Update Request, once: 0 none
/// yet, 1 accepted, 2 rejected.
#[no_mangle]
pub extern "C" fn ns_ble_take_conn_param_result() -> u32 {
    unsafe {
        let r = CONN_PARAM_RESULT;
        CONN_PARAM_RESULT = 0;
        r as u32
    }
}

/// Queue an LE Set PHY (prefer 2M) on the current link; ns_ble_poll_cmd sends it.
#[no_mangle]
pub extern "C" fn ns_ble_request_2m() {
    unsafe { HOST.request_link(LINK_2M) };
}

// Keep the Wi-Fi buffer bound referenced (documents the FFI contract for callers).
const _: () = assert!(MAX_SSID <= GATT_VAL_MAX && MAX_PASS <= GATT_VAL_MAX);

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    // A bug, never an expected path: abort() takes ESP-IDF's panic path, which
    // reboots with reset reason PANIC (counted by the OTA crash-loop guard)
    // instead of hanging the device until it is power-cycled.
    extern "C" {
        fn abort() -> !;
    }
    unsafe { abort() }
}
