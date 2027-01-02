//! BLE HCI host — the host side of the Host Controller Interface, allocation-free.
//! Drives the (vendor) BLE controller over VHCI: builds HCI commands, parses HCI
//! events + ACL, and sequences advertising bring-up and the connection. Together
//! with `ble`/`gap` (L2CAP/ATT/GATT) this replaces the vendor BLE host (NimBLE):
//! the controller only owns the radio link layer.
//!
//! Packet type indicators (first VHCI byte): 0x01 command, 0x02 ACL, 0x04 event.

use crate::rx::{Buf, Overflow};

pub const H4_CMD: u8 = 0x01;
pub const H4_ACL: u8 = 0x02;
pub const H4_EVT: u8 = 0x04;

// LE / control opcodes (OGF<<10 | OCF).
const OP_RESET: u16 = 0x0C03;
const OP_DISCONNECT: u16 = 0x0406; // Link Control: HCI_Disconnect (OGF 0x01, OCF 0x06)
const OP_SET_EVENT_MASK: u16 = 0x0C01;
const OP_LE_SET_ADV_PARAMS: u16 = 0x2006;
const OP_LE_SET_ADV_DATA: u16 = 0x2008;
const OP_LE_SET_SCAN_RSP: u16 = 0x2009;
const OP_LE_SET_ADV_ENABLE: u16 = 0x200A;
const OP_LE_SET_EVENT_MASK: u16 = 0x2001;
const OP_LE_READ_BUF_SIZE: u16 = 0x2002;
const OP_LE_READ_LOCAL_FEAT: u16 = 0x2003;
const OP_LE_SET_RANDOM_ADDR: u16 = 0x2005;
const OP_LE_SET_SCAN_PARAMS: u16 = 0x200B;
const OP_LE_SET_SCAN_ENABLE: u16 = 0x200C;
const OP_LE_CREATE_CONN: u16 = 0x200D;
const OP_LE_CREATE_CONN_CANCEL: u16 = 0x200E;
/// A mesh link's connection interval (1.25 ms units): 50 ms (mesh-discovery-invite.md §7).
pub const MESH_CONN_INTERVAL: u16 = 40;
/// A mesh link's supervision timeout (10 ms units): 4 s.
pub const MESH_SUPERVISION: u16 = 400;
const OP_LE_SET_DATA_LEN: u16 = 0x2022;
const OP_LE_SET_PHY: u16 = 0x2032;

/// Link upgrades the host asks the controller for on a live connection (BleHost::link_cmds).
pub const LINK_DLE: u8 = 1; // LE Set Data Length: 251-octet LL PDUs (no LL instant)
pub const LINK_2M: u8 = 2; // LE Set PHY: prefer 2M both ways (an LL instant; only when needed)

// Event codes.
const EV_CMD_COMPLETE: u8 = 0x0E;
const EV_CMD_STATUS: u8 = 0x0F;
const EV_DISCONN: u8 = 0x05;
const EV_LE_META: u8 = 0x3E;
const LE_CONN_COMPLETE: u8 = 0x01;
const LE_CONN_UPDATE_COMPLETE: u8 = 0x03;
/// LE Advertising Report (a scan heard an advert).
pub const LE_ADV_REPORT: u8 = 0x02;
/// The scan window (0.625 ms units): 30 ms, one advertising channel per window.
pub const SCAN_WINDOW: u16 = 48;

/// The scan interval (0.625 ms units) for a duty of `permille`, or 0 for none: the window
/// every `window / duty`, clamped to the spec's 10.24 s.
pub const fn scan_interval(permille: u16) -> u16 {
    if permille == 0 {
        return 0;
    }
    let iv = SCAN_WINDOW as u32 * 1000 / permille as u32;
    if iv > 0x4000 {
        0x4000
    } else if iv < SCAN_WINDOW as u32 {
        SCAN_WINDOW
    } else {
        iv as u16
    }
}

/// How long until the next scan window opens (ms), from a random word.
///
/// The lamp hears no Wi-Fi during those tens of milliseconds, and the access point may give up
/// on a frame before they end. A client whose connection request falls there asks again about
/// 1 s later (the first retransmission timeout of every common TCP), then after more whole
/// seconds. With a period of exactly 1 s it met the same deaf moment every time: a lamp that
/// answered everything else could not be connected to. So the gap is random, 1 s on average,
/// and never near 1 s: 650-880 or 1120-1350 ms. The 1 s retry of a missed request always
/// falls between two of them, and no other retry timing can stay in step.
const fn scan_gap_ms(rnd: u32) -> u32 {
    let r = rnd % (2 * GAP_SPAN);
    if r < GAP_SPAN {
        650 + r
    } else {
        1120 + r - GAP_SPAN
    }
}
const GAP_SPAN: u32 = 231;
/// Between the two bands (ms): no window opens this long after the last one.
const GAP_BAR: (u32, u32) = (900, 1120);
/// The access point sends its group frames (name lookups, ARP) right after a beacon, once each: one
/// that meets a scan window is lost. So a window opens this long (ms) after our access point's
/// beacon at the earliest, and this long before the next one at the latest.
const BEACON_CLEAR: (u32, u32) = (12, 52);
/// When the next beacons come is reckoned from one at most this old (ms). Weak Wi-Fi, no
/// connection: the windows don't wait.
const BEACON_LOST_MS: u32 = 3_000;
/// A window waits this long (ms) for its place at most, whatever the beacons do.
const BEACON_WAIT_MS: u32 = 350;
/// Whether a window that opens now keeps clear of the group frames after a beacon; `age_ms` ago one
/// was heard that states `interval` (1024 us). None: no telling, don't wait.
fn clear_of_beacons(age_ms: u32, interval: u16) -> Option<bool> {
    let every = interval as u32 * 1024;
    if age_ms >= BEACON_LOST_MS || every <= (BEACON_CLEAR.0 + BEACON_CLEAR.1) * 1000 {
        return None;
    }
    let at = age_ms * 1000 % every;
    Some(at >= BEACON_CLEAR.0 * 1000 && at + BEACON_CLEAR.1 * 1000 <= every)
}

/// The host ends a connection attempt itself after this long, whoever asked for it: a lamp that
/// connects does not advertise, and the controller goes on until it is cancelled. Longer than
/// the mesh's own limit (ble_leg.rs `CONNECT_TIMEOUT_US`, 4 s), which normally comes first.
pub const CONNECT_LIMIT_MS: u32 = 6_000;
/// A cancel that got no answer for this long: the host advertises again all the same.
pub const CANCEL_LIMIT_MS: u32 = 2_000;

/// How a connection attempt listens for the peer's advert, (window, interval) in 0.625 ms
/// units. The lamp hears no Wi-Fi in a window. Full: all the time. The link is up soonest
/// (0.54 s at most in 58 attempts on rig-4, -24 to -73 dBm), for a lamp that hears no mesh on Wi-Fi
/// and wants a parent, or, for a second at most, to deliver an invite.
pub const CONNECT_FULL: (u16, u16) = (SCAN_WINDOW, SCAN_WINDOW);
/// Gentle: a frame's quick radio retries reach past the window, so no Wi-Fi is lost, but the link
/// takes longer (3.2 s at most in 60). For reading a nearby lamp's hello, where nobody waits.
pub const CONNECT_GENTLE: (u16, u16) = (6, 24);
const LE_DATA_LEN_CHANGE: u8 = 0x07;
const LE_PHY_UPDATE_COMPLETE: u8 = 0x0C;

fn cmd(op: u16, params: &[u8], out: &mut Buf<64>) -> usize {
    out.clear();
    let _ = out.extend(&[H4_CMD]);
    let _ = out.extend(&op.to_le_bytes());
    let _ = out.extend(&[params.len() as u8]);
    let _ = out.extend(params);
    out.len()
}

/// The bring-up sequence: each `poll` step emits the next HCI command until the
/// device is advertising; `on_event` advances it as command-completes arrive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostState {
    Init,
    ResetSent,
    EvtMaskSent,
    LeMaskSent,
    BufSizeSent,
    FeatSent,
    RandAddrSent,
    AdvParamsSent,
    AdvDataSent,
    ScanRspSent,
    AdvEnableSent,
    Advertising,
    Connected(u16),
    /// A mesh link as central (mesh-discovery-invite.md §7): advertising stopped for it,
    /// then LE Create Connection outstanding.
    AdvOffForConnect,
    Connecting,
}

pub struct BleHost {
    pub state: HostState,
    adv: [u8; 32],
    adv_len: usize,
    scan_rsp: [u8; 32],
    /// Static random advertising address (little-endian; MSB has the top two bits
    /// set = static-random). Default is distinctive; the firmware overrides it.
    rand_addr: [u8; 6],
    /// Negotiated connection interval in 1.25 ms units (from LE Connection Complete /
    /// Connection Update Complete). 0 when not connected. The coex arbiter uses it to
    /// predict connection-event anchors and yield the radio to BLE only around them.
    conn_interval: u16,
    /// Supervision timeout of the current link in 10 ms units (LE Connection Complete /
    /// Connection Update Complete; 0 when not connected). Telemetry: shows whether the
    /// central applied a requested timeout (L2CAP Connection Parameter Update).
    conn_supervision: u16,
    /// HCI reason of the last Disconnection Complete (0 = none yet): 0x08 supervision
    /// timeout (RF/coex), 0x13 the central closed it, 0x22 LL response timeout, 0x28
    /// instant passed, 0x3e failed to establish. Telemetry only.
    last_disc_reason: u8,
    /// The scan response changed (a live rename) after bring-up already sent it to
    /// the controller: re-send LE Set Scan Response Data at the next safe point
    /// (now if advertising, else when advertising resumes after a disconnect).
    scan_rsp_dirty: bool,
    /// A live-refresh LE Set Scan Response Data is outstanding (its Command Complete
    /// is consumed here, not by the bring-up sequencer).
    scan_rsp_inflight: bool,
    /// The advertising data changed (the mesh presence beacon, docs/design/
    /// mesh-discovery-invite.md §5.1) after bring-up sent it: re-send LE Set Advertising
    /// Data with advertising left on, as for the scan response.
    adv_dirty: bool,
    adv_inflight: bool,
    /// Scanning (mesh discovery): the scan interval the mesh wants (0.625 ms units, the
    /// window is fixed at [`SCAN_WINDOW`]; 0 = no scanning), the interval the controller holds,
    /// whether it scans, and an LE scan command in flight. The controller opens a window when
    /// scanning starts and then one per interval; `scan_tick` restarts it at random gaps
    /// ([`scan_gap_ms`]), always before the interval (twice the mean gap) is over.
    scan_want: u16,
    scan_params: u16,
    scan_on: bool,
    scan_inflight: bool,
    /// The last `scan_tick` (ms, wrapping), when the current window opened, the gap to the next
    /// one, and a restart due now.
    scan_now: u32,
    scan_at: u32,
    scan_gap: u32,
    scan_again: bool,
    /// The next window waits for its place between two beacons ([`BEACON_CLEAR`]).
    scan_hold: bool,
    /// Link-layer data length of the current link (LE Data Length Change: max TX / RX
    /// octets per LL PDU; 27 until DLE is negotiated, 0 when not connected). Telemetry.
    dle_tx: u16,
    dle_rx: u16,
    /// PHY of the current link (LE PHY Update Complete: 1 = 1M, 2 = 2M, 3 = Coded; 1
    /// until an update, 0 when not connected). Telemetry.
    phy_tx: u8,
    phy_rx: u8,
    /// Link upgrades still to send (LINK_* bits) on the current connection, one HCI
    /// command at a time (`link_cmd_inflight` until its Command Complete / Status).
    link_cmds: u8,
    link_cmd_inflight: bool,
    /// The last link-upgrade command's outcome: (LINK_* bit << 8) | HCI status. Telemetry.
    link_status: u16,
    /// A mesh link to make as central (the advertiser's address), not yet commanded, and how
    /// the attempt listens: (window, interval) in 0.625 ms units.
    connect_to: Option<[u8; 6]>,
    connect_scan: (u16, u16),
    /// Cancel the outstanding LE Create Connection.
    cancel: bool,
    /// The running attempt: when it began (`scan_tick`'s clock), that the host has cancelled it
    /// for its time limit, and that the cancel's time is up too.
    connect_at: Option<u32>,
    connect_late: bool,
    connect_over: bool,
    /// This lamp is the central of the current (or attempted) connection.
    central: bool,
    /// The current connection's peer address.
    peer: [u8; 6],
    /// Connection attempts that ended without a link (refused, failed or cancelled).
    pub connect_failed: u32,
}

impl BleHost {
    pub const fn new() -> Self {
        BleHost {
            state: HostState::Init,
            adv: [0; 32],
            adv_len: 0,
            scan_rsp: [0; 32],
            rand_addr: [0x01, 0x00, 0x00, 0x00, 0xDE, 0xC0], // C0:DE:00:00:00:01
            conn_interval: 0,
            conn_supervision: 0,
            last_disc_reason: 0,
            scan_rsp_dirty: false,
            scan_rsp_inflight: false,
            adv_dirty: false,
            adv_inflight: false,
            scan_want: 0,
            scan_params: 0,
            scan_on: false,
            scan_inflight: false,
            scan_now: 0,
            scan_at: 0,
            scan_gap: 0,
            scan_hold: false,
            scan_again: false,
            dle_tx: 0,
            dle_rx: 0,
            phy_tx: 0,
            phy_rx: 0,
            link_cmds: 0,
            link_cmd_inflight: false,
            link_status: 0,
            connect_to: None,
            connect_scan: CONNECT_FULL,
            cancel: false,
            connect_at: None,
            connect_late: false,
            connect_over: false,
            central: false,
            peer: [0; 6],
            connect_failed: 0,
        }
    }

    /// The last DLE / PHY command's outcome, (LINK_* bit << 8) | HCI status (0 = none yet).
    pub fn link_cmd_status(&self) -> u16 {
        self.link_status
    }

    /// Ask for link upgrades (LINK_* bits) on the current connection; `poll_cmd` sends
    /// them. Ignored when not connected (a new connection starts with none queued).
    pub fn request_link(&mut self, bits: u8) {
        if matches!(self.state, HostState::Connected(_)) {
            self.link_cmds |= bits;
        }
    }

    /// (max TX octets, max RX octets) per LL PDU on the current link (0s if not connected).
    pub fn data_len(&self) -> (u16, u16) {
        (self.dle_tx, self.dle_rx)
    }

    /// (TX PHY, RX PHY) of the current link: 1 = 1M, 2 = 2M, 3 = Coded (0s if not connected).
    pub fn phy(&self) -> (u8, u8) {
        (self.phy_tx, self.phy_rx)
    }

    /// Negotiated connection interval in 1.25 ms units (0 if not connected).
    pub fn conn_interval(&self) -> u16 {
        self.conn_interval
    }

    /// Supervision timeout of the current link in 10 ms units (0 if not connected).
    pub fn conn_supervision(&self) -> u16 {
        self.conn_supervision
    }

    /// HCI reason of the last Disconnection Complete (0 = none yet).
    pub fn last_disc_reason(&self) -> u8 {
        self.last_disc_reason
    }

    /// Set the static random advertising address (LE byte order). The MSB
    /// (`addr[5]`) must have its top two bits set (static random).
    pub fn set_random_addr(&mut self, addr: [u8; 6]) {
        self.rand_addr = addr;
        self.rand_addr[5] |= 0xC0;
    }

    /// Set the advertising payload (AD structures) — e.g. flags + complete local
    /// name. Bounded to the 31-byte legacy limit.
    pub fn set_adv(&mut self, ad: &[u8]) {
        let n = ad.len().min(31);
        if self.adv_len == n && self.adv[1..1 + n] == ad[..n] {
            return; // unchanged: no HCI traffic
        }
        self.adv = [0; 32];
        self.adv_len = n;
        self.adv[1..1 + n].copy_from_slice(&ad[..n]);
        self.adv[0] = n as u8; // HCI adv-data length field
        // Before the bring-up reaches LE Set Advertising Data it sends this buffer anyway;
        // from then on a change is re-sent live (`poll_cmd`), like the scan response.
        self.adv_dirty = !matches!(
            self.state,
            HostState::Init
                | HostState::ResetSent
                | HostState::EvtMaskSent
                | HostState::LeMaskSent
                | HostState::BufSizeSent
                | HostState::FeatSent
                | HostState::RandAddrSent
                | HostState::AdvParamsSent
        );
    }

    /// Whether an advertising-data change is still waiting to reach the controller.
    pub fn adv_pending(&self) -> bool {
        self.adv_dirty || self.adv_inflight
    }

    /// Scan for adverts (mesh discovery) at `permille` of the time (a [`SCAN_WINDOW`] window
    /// every interval), or stop (0). Takes effect through `poll_cmd` once the host is up
    /// (advertising or connected), never during the bring-up sequence.
    pub fn set_scan(&mut self, permille: u16) {
        self.scan_want = scan_interval(permille);
    }

    /// Open the next scan window when its time has come: call often, before `poll_cmd`, with a
    /// random word and our access point's last beacon: when it was heard, and the interval it
    /// states (in 1024 us; 0: none heard). A duty with windows too close for a gap (over 25 %)
    /// is left to the controller.
    pub fn scan_tick(&mut self, now_ms: u32, rnd: u32, beacon: (u32, u16)) {
        self.scan_now = now_ms;
        self.connect_tick(now_ms);
        if self.scan_want < 4 * SCAN_WINDOW {
            self.scan_hold = false;
            return;
        }
        // The gaps are for a mean of 1 s; other duties scale them.
        let scaled = |ms: u32| ms * self.scan_want as u32 / 1600;
        let open = now_ms.wrapping_sub(self.scan_at);
        // A busy loop comes late: never into the second it must stay clear of.
        let barred = open > scaled(GAP_BAR.0) && open < scaled(GAP_BAR.1);
        let clear = clear_of_beacons(now_ms.wrapping_sub(beacon.0), beacon.1);
        let mut late = 0;
        if self.scan_hold {
            // Scanning is stopped; its next window waits for its place. What it waits from this
            // pass on, the first that could open it, comes off the next gap.
            if self.scan_gap == 0 {
                self.scan_gap = open;
            }
            late = open.saturating_sub(self.scan_gap);
            if clear.is_some_and(|c| !c || barred) && late < BEACON_WAIT_MS {
                return;
            }
            self.scan_hold = false;
        } else if !self.scan_on || self.scan_inflight || open < self.scan_gap || barred {
            return;
        } else {
            self.scan_again = true;
            if clear.is_some() {
                self.scan_hold = true;
                self.scan_gap = 0;
                return;
            }
        }
        // Shortened into the second to stay clear of: to the nearer side, or it'd always get longer.
        let gap = scaled(scan_gap_ms(rnd)).saturating_sub(late.min(BEACON_WAIT_MS));
        let (lo, hi) = (scaled(650 + GAP_SPAN - 1), scaled(GAP_BAR.1));
        self.scan_gap = if gap <= lo || gap >= hi { gap } else if gap - lo < hi - gap { lo } else { hi };
    }

    /// Connect to `addr` (an advertiser's static random address, as its reports carry it) as
    /// central, for a mesh link. Advertising stops first (one connection per lamp). Ignored
    /// unless advertising. `scan`: [`CONNECT_FULL`] or [`CONNECT_GENTLE`].
    pub fn connect(&mut self, addr: [u8; 6], scan: (u16, u16)) -> bool {
        if self.state != HostState::Advertising || self.connect_to.is_some() {
            return false;
        }
        self.connect_to = Some(addr);
        self.connect_scan = scan;
        true
    }

    /// Give up a connection attempt (or one not yet commanded).
    pub fn cancel_connect(&mut self) {
        if self.connect_to.take().is_none() && self.state == HostState::Connecting {
            self.cancel = true;
        }
    }

    /// The attempt's own time limit ([`CONNECT_LIMIT_MS`]), every poll.
    fn connect_tick(&mut self, now_ms: u32) {
        if !matches!(self.state, HostState::AdvOffForConnect | HostState::Connecting) {
            (self.connect_at, self.connect_late) = (None, false);
            return;
        }
        let ran = now_ms.wrapping_sub(*self.connect_at.get_or_insert(now_ms));
        if ran >= CONNECT_LIMIT_MS + CANCEL_LIMIT_MS {
            self.connect_over = true;
        } else if ran >= CONNECT_LIMIT_MS && !self.connect_late {
            self.connect_late = true;
            self.cancel_connect();
        }
    }

    /// A connection attempt is pending or in progress.
    pub fn connecting(&self) -> bool {
        self.connect_to.is_some() || matches!(self.state, HostState::AdvOffForConnect | HostState::Connecting)
    }

    /// This lamp is the central of the current connection (a mesh link it made).
    pub fn is_central(&self) -> bool {
        self.central && matches!(self.state, HostState::Connected(_))
    }

    /// The current connection's peer address.
    pub fn peer(&self) -> [u8; 6] {
        self.peer
    }

    /// Whether the controller is scanning (as last commanded).
    pub fn scanning(&self) -> bool {
        self.scan_on
    }

    /// Set the scan-response payload — AD structures returned to an active scanner
    /// (SCAN_REQ). Must NOT contain the Flags AD type (invalid in a scan response).
    pub fn set_scan_rsp(&mut self, ad: &[u8]) {
        let n = ad.len().min(31);
        if self.scan_rsp[0] as usize == n && self.scan_rsp[1..1 + n] == ad[..n] {
            return; // unchanged: no HCI traffic
        }
        self.scan_rsp = [0; 32];
        self.scan_rsp[1..1 + n].copy_from_slice(&ad[..n]);
        self.scan_rsp[0] = n as u8; // HCI scan-response-data length field
        // Before the bring-up reaches LE Set Scan Response Data it sends this buffer
        // anyway; from then on the controller holds a copy, so a change (a live
        // rename) must be re-sent — see `poll_cmd` / the EV_DISCONN branch.
        self.scan_rsp_dirty = !matches!(
            self.state,
            HostState::Init
                | HostState::ResetSent
                | HostState::EvtMaskSent
                | HostState::LeMaskSent
                | HostState::BufSizeSent
                | HostState::FeatSent
                | HostState::RandAddrSent
                | HostState::AdvParamsSent
                | HostState::AdvDataSent
        );
    }

    /// Whether a scan-response change is still waiting to reach the controller.
    pub fn scan_rsp_pending(&self) -> bool {
        self.scan_rsp_dirty || self.scan_rsp_inflight
    }

    /// Produce the next HCI command to send: the bring-up Reset, or — while
    /// advertising — a live scan-response refresh after a rename. 0 bytes when
    /// there's nothing to do. Safe to call every loop.
    ///
    /// The refresh is a bare LE Set Scan Response Data with advertising left ON:
    /// for legacy advertising the spec lets the host change the data while enabled
    /// (the controller uses it from the next advertising event), which avoids an
    /// Enable(0)/Enable(1) gap in which the board is undiscoverable.
    /// A host-initiated command (scan response or advertising refresh, scan, link upgrade)
    /// awaits its completion. The host keeps ONE such command in flight: the controller's
    /// command credits are few, and a completion is matched to its command by opcode only.
    fn cmd_busy(&self) -> bool {
        self.scan_rsp_inflight || self.adv_inflight || self.scan_inflight || self.link_cmd_inflight
    }

    pub fn poll_cmd(&mut self, out: &mut Buf<64>) -> usize {
        if core::mem::take(&mut self.connect_over) && matches!(self.state, HostState::AdvOffForConnect | HostState::Connecting) {
            return self.connect_ended(out);
        }
        if self.state != HostState::Init && self.cmd_busy() {
            return 0;
        }
        match self.state {
            HostState::Init => {
                self.state = HostState::ResetSent;
                cmd(OP_RESET, &[], out)
            }
            HostState::Advertising if self.scan_rsp_dirty => {
                self.scan_rsp_dirty = false;
                self.scan_rsp_inflight = true;
                cmd(OP_LE_SET_SCAN_RSP, &self.scan_rsp[..32], out)
            }
            HostState::Advertising if self.adv_dirty => {
                self.adv_dirty = false;
                self.adv_inflight = true;
                cmd(OP_LE_SET_ADV_DATA, &self.adv[..32], out)
            }
            HostState::Connected(h) if self.link_cmds != 0 => {
                let hb = h.to_le_bytes();
                self.link_cmd_inflight = true;
                if self.link_cmds & LINK_DLE != 0 {
                    self.link_cmds &= !LINK_DLE;
                    // 251 octets, 2120 us (the 1M airtime of 251 octets; the LL scales it on 2M).
                    cmd(OP_LE_SET_DATA_LEN, &[hb[0], hb[1], 251, 0, 0x48, 0x08], out)
                } else {
                    self.link_cmds &= !LINK_2M;
                    // all_phys 0 (we state both), TX + RX prefer 2M, no coded options.
                    cmd(OP_LE_SET_PHY, &[hb[0], hb[1], 0x00, 0x02, 0x02, 0x00, 0x00], out)
                }
            }
            HostState::Advertising if self.connect_to.is_some() => {
                if self.scan_on {
                    // Not scanning while initiating (the controller may refuse both).
                    self.scan_on = false;
                    self.scan_inflight = true;
                    return cmd(OP_LE_SET_SCAN_ENABLE, &[0x00, 0x00], out);
                }
                self.state = HostState::AdvOffForConnect;
                cmd(OP_LE_SET_ADV_ENABLE, &[0x00], out)
            }
            HostState::Connecting if self.cancel => {
                self.cancel = false;
                cmd(OP_LE_CREATE_CONN_CANCEL, &[], out)
            }
            HostState::Advertising | HostState::Connected(_) => self.poll_scan(out),
            _ => 0,
        }
    }

    /// LE Create Connection to `addr`: the initiator listens `scan` = (window, interval),
    /// random peer and own addresses, the mesh link's interval and supervision timeout.
    fn create_conn(addr: [u8; 6], scan: (u16, u16), out: &mut Buf<64>) -> usize {
        let mut p = [0u8; 25];
        p[0..2].copy_from_slice(&scan.1.to_le_bytes());
        p[2..4].copy_from_slice(&scan.0.to_le_bytes());
        p[4] = 0x00; // no filter accept list
        p[5] = 0x01; // peer: random address
        p[6..12].copy_from_slice(&addr);
        p[12] = 0x01; // own: random address
        p[13..15].copy_from_slice(&MESH_CONN_INTERVAL.to_le_bytes());
        p[15..17].copy_from_slice(&MESH_CONN_INTERVAL.to_le_bytes());
        // latency 0 (p[17..19]); supervision; CE lengths 0.
        p[19..21].copy_from_slice(&MESH_SUPERVISION.to_le_bytes());
        cmd(OP_LE_CREATE_CONN, &p, out)
    }

    /// A connection attempt ended without a link: advertise again.
    fn connect_ended(&mut self, out: &mut Buf<64>) -> usize {
        self.connect_failed += 1;
        self.connect_to = None;
        self.cancel = false; // not for the next attempt
        (self.connect_at, self.connect_late) = (None, false);
        self.central = false;
        self.state = HostState::AdvEnableSent;
        cmd(OP_LE_SET_ADV_ENABLE, &[0x01], out)
    }

    /// One LE scan command toward what the mesh wants: stop; or new parameters (stopped
    /// first: the controller refuses them while scanning) then start. Passive, random own
    /// address, accept all, no duplicate filtering (each window reports what it hears, so a
    /// device's RSSI and liveness stay current).
    fn poll_scan(&mut self, out: &mut Buf<64>) -> usize {
        let want = self.scan_want;
        if (want == 0 || self.scan_params != want || self.scan_again) && self.scan_on {
            self.scan_again = false;
            self.scan_inflight = true;
            self.scan_on = false;
            return cmd(OP_LE_SET_SCAN_ENABLE, &[0x00, 0x00], out);
        }
        if want == 0 || self.scan_hold || (self.scan_params == want && self.scan_on) {
            return 0;
        }
        self.scan_inflight = true;
        if self.scan_params != want {
            self.scan_params = want;
            // Twice the mean gap: `scan_tick` opens the next window first.
            let iv = if want >= 4 * SCAN_WINDOW { (2 * want).min(0x4000) } else { want };
            let (iv, w) = (iv.to_le_bytes(), SCAN_WINDOW.to_le_bytes());
            return cmd(OP_LE_SET_SCAN_PARAMS, &[0x00, iv[0], iv[1], w[0], w[1], 0x01, 0x00], out);
        }
        self.scan_on = true;
        self.scan_again = false;
        self.scan_at = self.scan_now;
        cmd(OP_LE_SET_SCAN_ENABLE, &[0x01, 0x00], out)
    }

    /// Advance on a received HCI event; returns the next command to send (if any)
    /// into `out`.
    pub fn on_event(&mut self, pkt: &[u8], out: &mut Buf<64>) -> usize {
        if pkt.len() < 3 || pkt[0] != H4_EVT {
            return 0;
        }
        let code = pkt[1];
        let params = &pkt[3..];
        match code {
            EV_CMD_COMPLETE if params.len() >= 3 => {
                let op = u16::from_le_bytes([params[1], params[2]]);
                if op == OP_LE_SET_SCAN_RSP && self.scan_rsp_inflight {
                    // The live refresh's completion — not a bring-up step.
                    self.scan_rsp_inflight = false;
                    return 0;
                }
                if op == OP_LE_SET_ADV_DATA && self.adv_inflight {
                    self.adv_inflight = false;
                    return 0;
                }
                if op == OP_LE_SET_SCAN_PARAMS || op == OP_LE_SET_SCAN_ENABLE {
                    // Scan commands are never bring-up steps. A refused enable (status != 0)
                    // leaves the controller as it was: try again on the next change.
                    let ok = params.len() >= 4 && params[3] == 0;
                    if op == OP_LE_SET_SCAN_PARAMS && !ok {
                        self.scan_params = 0;
                    } else if !ok {
                        self.scan_on = !self.scan_on;
                    }
                    self.scan_inflight = false;
                    return 0;
                }
                if op == OP_LE_SET_DATA_LEN || op == OP_LE_SET_PHY {
                    self.link_cmd_inflight = false;
                    let st = params.get(3).copied().unwrap_or(0xff) as u16;
                    self.link_status = (if op == OP_LE_SET_DATA_LEN { LINK_DLE } else { LINK_2M } as u16) << 8 | st;
                    return 0;
                }
                self.after_complete(op, out)
            }
            // [status][num_cmds][opcode:2]: LE Set PHY answers with a status (the PHY Update
            // Complete event follows when the LL procedure ends).
            EV_CMD_STATUS if params.len() >= 4 => {
                let op = u16::from_le_bytes([params[2], params[3]]);
                if op == OP_LE_CREATE_CONN && params[0] != 0 && self.state == HostState::Connecting {
                    // Refused: it never completes. Advertise again.
                    return self.connect_ended(out);
                }
                if op == OP_LE_SET_DATA_LEN || op == OP_LE_SET_PHY {
                    self.link_cmd_inflight = false;
                    let which = if op == OP_LE_SET_DATA_LEN { LINK_DLE } else { LINK_2M };
                    self.link_status = (which as u16) << 8 | params[0] as u16;
                }
                0
            }
            EV_CMD_STATUS => 0,
            EV_LE_META if !params.is_empty() && params[0] == LE_CONN_COMPLETE && params.len() >= 4 => {
                if params[1] != 0 {
                    // Failed or cancelled (0x02): only an attempt of ours completes this way.
                    return if self.state == HostState::Connecting { self.connect_ended(out) } else { 0 };
                }
                let handle = u16::from_le_bytes([params[2], params[3]]) & 0x0fff;
                // A phone may connect between our advertising-off and the create: the attempt
                // is moot (one connection per lamp).
                self.connect_to = None;
                self.cancel = false;
                self.central = params.len() >= 5 && params[4] == 0x00;
                if params.len() >= 12 {
                    self.peer.copy_from_slice(&params[6..12]);
                }
                self.state = HostState::Connected(handle);
                // Capture the negotiated connection interval (params[12..14], 1.25 ms units) so the
                // coex arbiter can predict connection-event anchors and yield the radio to BLE only
                // around them. NOTE: we deliberately do NOT issue an *HCI LE Connection Update* here
                // to raise the supervision timeout — measured on rig-2 it made things WORSE (a
                // peripheral-initiated update creates an LL "instant" that, if the WiFi join starves
                // BLE right then, drops the link with reason 0x28 Instant Passed even FASTER). The
                // supervision timeout IS raised (~6s, so the link rides out the ~3s AP-side DHCP-OFFER
                // stall that otherwise dropped it) — but via the spec-correct L2CAP Connection
                // Parameter Update Request the host sends on connect (ble_ffi.rs
                // conn_param_update_req_acl), which lets the CENTRAL own the LL instant. Raised
                // rig-2 single-attempt provisioning 62%->92%; see WORKLOG.
                if params.len() >= 14 {
                    self.conn_interval = u16::from_le_bytes([params[12], params[13]]);
                }
                if params.len() >= 18 {
                    self.conn_supervision = u16::from_le_bytes([params[16], params[17]]);
                }
                // A new link starts at the spec defaults until the LL negotiates more. Ask for
                // 251-octet PDUs at once: a data-length update has no LL instant, so unlike a
                // connection or PHY update it can't fail under coex (a 244-byte ATT write then
                // rides one LL PDU instead of ten).
                (self.dle_tx, self.dle_rx, self.phy_tx, self.phy_rx) = (27, 27, 1, 1);
                self.link_cmds = LINK_DLE;
                self.link_cmd_inflight = false;
                0
            }
            EV_LE_META
                if !params.is_empty() && params[0] == LE_DATA_LEN_CHANGE && params.len() >= 11 =>
            {
                // [sub][handle:2][max_tx_octets:2][max_tx_time:2][max_rx_octets:2][max_rx_time:2]
                self.dle_tx = u16::from_le_bytes([params[3], params[4]]);
                self.dle_rx = u16::from_le_bytes([params[7], params[8]]);
                0
            }
            EV_LE_META
                if !params.is_empty() && params[0] == LE_PHY_UPDATE_COMPLETE && params.len() >= 6 =>
            {
                // [sub][status][handle:2][tx_phy][rx_phy]
                if params[1] == 0 {
                    (self.phy_tx, self.phy_rx) = (params[4], params[5]);
                }
                0
            }
            EV_LE_META
                if !params.is_empty() && params[0] == LE_CONN_UPDATE_COMPLETE && params.len() >= 6 =>
            {
                // The central re-negotiated params mid-session: re-capture the interval
                // (params[4..6], 1.25 ms units) so the coex phase prediction stays aligned.
                self.conn_interval = u16::from_le_bytes([params[4], params[5]]);
                if params.len() >= 10 {
                    self.conn_supervision = u16::from_le_bytes([params[8], params[9]]);
                }
                0
            }
            EV_DISCONN => {
                // params: status, handle (2), reason.
                if params.len() >= 4 {
                    self.last_disc_reason = params[3];
                }
                self.conn_interval = 0;
                self.conn_supervision = 0;
                (self.dle_tx, self.dle_rx, self.phy_tx, self.phy_rx) = (0, 0, 0, 0);
                self.link_cmds = 0;
                self.link_cmd_inflight = false;
                self.central = false;
                if self.scan_rsp_dirty {
                    // Renamed while connected: load the new scan response first, then
                    // the bring-up tail (ScanRspSent -> Adv Enable) resumes advertising.
                    self.scan_rsp_dirty = false;
                    self.state = HostState::ScanRspSent;
                    return cmd(OP_LE_SET_SCAN_RSP, &self.scan_rsp[..32], out);
                }
                // back to advertising after a disconnect
                self.state = HostState::AdvEnableSent;
                cmd(OP_LE_SET_ADV_ENABLE, &[0x01], out)
            }
            _ => 0,
        }
    }

    fn after_complete(&mut self, op: u16, out: &mut Buf<64>) -> usize {
        match (self.state, op) {
            (HostState::ResetSent, OP_RESET) => {
                self.state = HostState::EvtMaskSent;
                // Main HCI event mask: enable the standard events AND the LE Meta
                // Event (bit 61 = byte 7 bit 5). Without this the controller
                // suppresses ALL LE meta events, so LE Connection Complete never
                // reaches the host and connections silently fail.
                cmd(OP_SET_EVENT_MASK, &[0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x3f], out)
            }
            (HostState::EvtMaskSent, _) => {
                self.state = HostState::LeMaskSent;
                // LE event mask: Connection Complete (bit0) .. LTK Request (bit4), Data
                // Length Change (bit6) and PHY Update Complete (bit11): what the link
                // negotiated (DLE, 2M) is logged with the upload throughput.
                cmd(OP_LE_SET_EVENT_MASK, &[0x5f, 0x08, 0, 0, 0, 0, 0, 0], out)
            }
            (HostState::LeMaskSent, _) => {
                // Read the controller's ACL buffer sizes + LE features, as the
                // NimBLE host does at startup (ble_hs_startup_go). Arms the ACL
                // data path before we accept a connection.
                self.state = HostState::BufSizeSent;
                cmd(OP_LE_READ_BUF_SIZE, &[], out)
            }
            (HostState::BufSizeSent, _) => {
                self.state = HostState::FeatSent;
                cmd(OP_LE_READ_LOCAL_FEAT, &[], out)
            }
            (HostState::FeatSent, _) => {
                // Set a static random address (top 2 bits = 11). Advertising with a
                // random address means a central caches our GATT DB under an address
                // that changes per firmware build, avoiding a stale GATT cache after
                // the DB layout changes.
                self.state = HostState::RandAddrSent;
                cmd(OP_LE_SET_RANDOM_ADDR, &self.rand_addr, out)
            }
            (HostState::RandAddrSent, _) => {
                self.state = HostState::AdvParamsSent;
                // adv interval 0x0140 (320 * 0.625ms = 200ms = 5Hz), connectable
                // undirected, own addr type = 1 (random — matches the address set
                // above). Slower than the old 0x00A0 (100ms/10Hz) to ease adv-channel
                // congestion when 8+ boards advertise on the same bench.
                let p = [0x40, 0x01, 0x40, 0x01, 0x00, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0x07, 0x00];
                cmd(OP_LE_SET_ADV_PARAMS, &p, out)
            }
            (HostState::AdvParamsSent, _) => {
                self.state = HostState::AdvDataSent;
                cmd(OP_LE_SET_ADV_DATA, &self.adv[..32], out)
            }
            (HostState::AdvDataSent, _) => {
                // Provide a scan response so an active scanner (which sends SCAN_REQ
                // before deciding to connect) completes discovery and proceeds to
                // send CONNECT_IND. Without this the central only ever scans.
                self.state = HostState::ScanRspSent;
                cmd(OP_LE_SET_SCAN_RSP, &self.scan_rsp[..32], out)
            }
            (HostState::ScanRspSent, _) => {
                self.state = HostState::AdvEnableSent;
                cmd(OP_LE_SET_ADV_ENABLE, &[0x01], out)
            }
            (HostState::AdvEnableSent, _) => {
                self.state = HostState::Advertising;
                0
            }
            (HostState::AdvOffForConnect, OP_LE_SET_ADV_ENABLE) => match self.connect_to.take() {
                Some(addr) => {
                    self.state = HostState::Connecting;
                    self.central = true;
                    Self::create_conn(addr, self.connect_scan, out)
                }
                None => {
                    // Cancelled before it was sent: advertise again.
                    self.state = HostState::AdvEnableSent;
                    cmd(OP_LE_SET_ADV_ENABLE, &[0x01], out)
                }
            },
            (HostState::Connecting, OP_LE_CREATE_CONN_CANCEL) => 0, // LE Connection Complete 0x02 follows
            _ => 0,
        }
    }

    pub fn conn_handle(&self) -> Option<u16> {
        match self.state {
            HostState::Connected(h) => Some(h),
            _ => None,
        }
    }

    /// Build a peripheral-initiated HCI_Disconnect for the current link (reason
    /// 0x13 = Remote User Terminated Connection) into `out`, or 0 bytes if not
    /// connected. The controller sends LL_TERMINATE_IND to the central and fires
    /// EV_DISCONN within ~1 connection interval — a GRACEFUL teardown, versus
    /// passively waiting the ~6s supervision timeout. Used to drop the vestigial
    /// post-provision link the moment a wss client appears, so coex stops yielding
    /// airtime to a dead link during the TLS handshake. The LE Disconnection
    /// Complete event drives the host back to advertising via on_event.
    pub fn disconnect_cmd(&self, out: &mut Buf<64>) -> usize {
        match self.state {
            HostState::Connected(h) => {
                let mut p = [0u8; 3];
                p[0..2].copy_from_slice(&h.to_le_bytes());
                p[2] = 0x13; // Remote User Terminated Connection
                cmd(OP_DISCONNECT, &p, out)
            }
            _ => 0,
        }
    }
}

/// One advertising report (LE Advertising Report, single-report form: the only one the C6
/// controller sends): who advertised, how loud, and its AD bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AdvReport<'a> {
    /// 0 ADV_IND, 1 ADV_DIRECT_IND, 2 ADV_SCAN_IND, 3 ADV_NONCONN_IND, 4 SCAN_RSP.
    pub kind: u8,
    pub addr_type: u8,
    /// LE byte order, as on the air.
    pub addr: [u8; 6],
    pub data: &'a [u8],
    pub rssi: i8,
}

/// Parse an LE Advertising Report from an LE Meta event's parameters (`[sub][num][...]`,
/// without the event code and length). `None` for anything else or anything malformed.
pub fn parse_adv_report(params: &[u8]) -> Option<AdvReport<'_>> {
    if params.len() < 12 || params[0] != LE_ADV_REPORT || params[1] != 1 {
        return None;
    }
    let len = params[10] as usize;
    let data = params.get(11..11 + len)?;
    let rssi = *params.get(11 + len)? as i8;
    let mut addr = [0u8; 6];
    addr.copy_from_slice(&params[4..10]);
    Some(AdvReport { kind: params[2], addr_type: params[3], addr, data, rssi })
}

impl Default for BleHost {
    fn default() -> Self {
        Self::new()
    }
}

/// Largest name that fits a legacy scan response as one AD structure
/// (31 bytes - length - type).
pub const NAME_AD_MAX: usize = 29;

/// Build the scan-response Local Name AD structure for `name` into `out`
/// (`[len][type][name..]`), returning its length (0 for an empty name). A name
/// that fits is a Complete Local Name (0x09); a longer one is cut to
/// [`NAME_AD_MAX`] bytes at a UTF-8 character boundary and marked Shortened
/// (0x08), so it never overflows the 31-byte payload nor ends in half a character.
pub fn name_ad(name: &[u8], out: &mut [u8; 31]) -> usize {
    name_ad_max(name, NAME_AD_MAX, out)
}

/// The kiosk marker in the scan response (docs/design/kiosk-mode.md "Finding a kiosk"): a
/// Manufacturer Specific Data AD with the reserved test company id 0xFFFF, then 'K' and the
/// flags byte (bit0 kiosk on, bit1 the QR's pass is required, bit2 busy: a visitor is
/// connected, bit3 visitors control the mesh group). 6 bytes.
pub const KIOSK_AD: [u8; 5] = [0x05, 0xFF, 0xFF, 0xFF, b'K'];

/// The scan response: the kiosk marker when `kiosk` is non-zero, then the name (shortened
/// to what is left of the 31 bytes). Returns its length.
pub fn scan_rsp(name: &[u8], kiosk: u8, out: &mut [u8; 31]) -> usize {
    let mut o = 0;
    if kiosk != 0 {
        out[..KIOSK_AD.len()].copy_from_slice(&KIOSK_AD);
        out[KIOSK_AD.len()] = kiosk;
        o = KIOSK_AD.len() + 1;
    }
    let mut n = [0u8; 31];
    let k = name_ad_max(name, 31 - o - 2, &mut n);
    out[o..o + k].copy_from_slice(&n[..k]);
    o + k
}

fn name_ad_max(name: &[u8], max: usize, out: &mut [u8; 31]) -> usize {
    if name.is_empty() {
        return 0;
    }
    let (n, ty) = if name.len() <= max {
        (name.len(), 0x09)
    } else {
        let mut n = max;
        // Back off continuation bytes (10xxxxxx) so the cut lands on a char start.
        while n > 0 && name[n] & 0xC0 == 0x80 {
            n -= 1;
        }
        (n, 0x08)
    };
    out[0] = (n + 1) as u8;
    out[1] = ty;
    out[2..2 + n].copy_from_slice(&name[..n]);
    n + 2
}

/// Build an HCI ACL packet carrying an L2CAP PDU on `handle` (first fragment).
pub fn acl<const N: usize>(handle: u16, l2cap: &[u8], out: &mut Buf<N>) -> Result<usize, Overflow> {
    out.clear();
    out.extend(&[H4_ACL])?;
    // PB=0b00 (first non-automatically-flushable) is what a HOST uses for the
    // start of an L2CAP PDU on LE; PB=0b10 (first-flush) is a controller->host /
    // BR-EDR value and the C6 controller drops host ACL sent with it.
    out.extend(&(handle & 0x0fff).to_le_bytes())?; // PB=00, BC=00
    out.extend(&(l2cap.len() as u16).to_le_bytes())?;
    out.extend(l2cap)?;
    Ok(out.len())
}

/// Parse an inbound HCI ACL packet -> (handle, l2cap payload).
pub fn parse_acl(pkt: &[u8]) -> Option<(u16, &[u8])> {
    if pkt.len() < 5 || pkt[0] != H4_ACL {
        return None;
    }
    let handle = u16::from_le_bytes([pkt[1], pkt[2]]) & 0x0fff;
    let dlen = u16::from_le_bytes([pkt[3], pkt[4]]) as usize;
    let data = pkt.get(5..5 + dlen)?;
    Some((handle, data))
}

#[cfg(test)]
mod tests {
    use super::*;

    // Feed a command-complete for `op` and confirm the host advances + emits.
    fn cmd_complete(op: u16) -> [u8; 6] {
        [H4_EVT, EV_CMD_COMPLETE, 0x04, 0x01, op as u8, (op >> 8) as u8]
    }

    #[test]
    fn bringup_sequence_reaches_advertising() {
        let mut h = BleHost::new();
        h.set_adv(&[0x02, 0x01, 0x06, 0x0c, 0x09, b'h', b'e', b'a', b'p', b'l', b'e', b's', b's', b'-', b'c', b'6']);
        let mut out: Buf<64> = Buf::new();
        assert!(h.poll_cmd(&mut out) > 0 && out.as_slice()[0] == H4_CMD); // Reset
        assert_eq!(h.state, HostState::ResetSent);
        // walk the completes: Reset -> main event mask -> LE event mask -> adv params
        h.on_event(&cmd_complete(OP_RESET), &mut out);
        assert_eq!(h.state, HostState::EvtMaskSent);
        h.on_event(&cmd_complete(OP_SET_EVENT_MASK), &mut out);
        assert_eq!(h.state, HostState::LeMaskSent);
        h.on_event(&cmd_complete(OP_LE_SET_EVENT_MASK), &mut out);
        assert_eq!(h.state, HostState::BufSizeSent);
        h.on_event(&cmd_complete(OP_LE_READ_BUF_SIZE), &mut out);
        assert_eq!(h.state, HostState::FeatSent);
        h.on_event(&cmd_complete(OP_LE_READ_LOCAL_FEAT), &mut out);
        assert_eq!(h.state, HostState::RandAddrSent);
        h.on_event(&cmd_complete(OP_LE_SET_RANDOM_ADDR), &mut out);
        assert_eq!(h.state, HostState::AdvParamsSent);
        h.on_event(&cmd_complete(OP_LE_SET_ADV_PARAMS), &mut out);
        // adv data command carries our payload length.
        assert_eq!(out.as_slice()[0], H4_CMD);
        h.on_event(&cmd_complete(OP_LE_SET_ADV_DATA), &mut out);
        assert_eq!(h.state, HostState::ScanRspSent);
        h.on_event(&cmd_complete(OP_LE_SET_SCAN_RSP), &mut out);
        h.on_event(&cmd_complete(OP_LE_SET_ADV_ENABLE), &mut out);
        assert_eq!(h.state, HostState::Advertising);
    }

    #[test]
    fn connection_and_acl_roundtrip() {
        let mut h = BleHost::new();
        h.state = HostState::Advertising;
        // LE Connection Complete -> Connected(handle=0x0040)
        let ev = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x40, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        let mut out: Buf<64> = Buf::new();
        h.on_event(&ev, &mut out);
        assert_eq!(h.conn_handle(), Some(0x40));
        // ACL build/parse round-trip.
        let l2 = [0x04, 0x00, 0x04, 0x00, 0x0b, b'h', b'i']; // len,cid,att...
        acl(0x40, &l2, &mut out).unwrap();
        let (hh, data) = parse_acl(out.as_slice()).unwrap();
        assert_eq!((hh, data), (0x40, &l2[..]));
    }

    fn bring_up(h: &mut BleHost) {
        let mut out: Buf<64> = Buf::new();
        h.poll_cmd(&mut out);
        for op in [
            OP_RESET,
            OP_SET_EVENT_MASK,
            OP_LE_SET_EVENT_MASK,
            OP_LE_READ_BUF_SIZE,
            OP_LE_READ_LOCAL_FEAT,
            OP_LE_SET_RANDOM_ADDR,
            OP_LE_SET_ADV_PARAMS,
            OP_LE_SET_ADV_DATA,
            OP_LE_SET_SCAN_RSP,
            OP_LE_SET_ADV_ENABLE,
        ] {
            h.on_event(&cmd_complete(op), &mut out);
        }
        assert_eq!(h.state, HostState::Advertising);
    }

    fn opcode(out: &Buf<64>) -> u16 {
        let s = out.as_slice();
        u16::from_le_bytes([s[1], s[2]])
    }

    fn name_rsp(name: &[u8]) -> ([u8; 31], usize) {
        let mut ad = [0u8; 31];
        let n = name_ad(name, &mut ad);
        (ad, n)
    }

    #[test]
    fn name_ad_complete_and_shortened() {
        let (ad, n) = name_rsp(b"Kitchen");
        assert_eq!(&ad[..n], &[8, 0x09, b'K', b'i', b't', b'c', b'h', b'e', b'n']);
        // Exactly 29 bytes still fits as Complete.
        let name29 = [b'a'; 29];
        let (ad, n) = name_rsp(&name29);
        assert_eq!((n, ad[0], ad[1]), (31, 30, 0x09));
        // 32 bytes (the firmware maximum) is cut to 29 and marked Shortened.
        let name32 = [b'b'; 32];
        let (ad, n) = name_rsp(&name32);
        assert_eq!((n, ad[0], ad[1]), (31, 30, 0x08));
        assert!(ad[2..31].iter().all(|&c| c == b'b'));
        assert_eq!(name_rsp(b"").1, 0);
    }

    #[test]
    fn scan_rsp_carries_the_kiosk_marker() {
        let mut out = [0u8; 31];
        // No kiosk: just the name.
        let n = scan_rsp(b"Coil lamp", 0, &mut out);
        assert_eq!(&out[..n], b"\x0a\x09Coil lamp");
        // A kiosk: the marker first, then the name.
        let n = scan_rsp(b"Coil lamp", 0b1011, &mut out);
        assert_eq!(&out[..6], &[0x05, 0xFF, 0xFF, 0xFF, b'K', 0b1011]);
        assert_eq!(&out[6..n], b"\x0a\x09Coil lamp");
        // A long name is shortened to fit beside it.
        let n = scan_rsp(&[b'a'; 32], 1, &mut out);
        assert_eq!(n, 31);
        assert_eq!((out[6], out[7]), (24, 0x08));
    }

    #[test]
    fn name_ad_cuts_on_utf8_boundary() {
        // 28 ASCII bytes + a 3-byte char straddles the 29-byte budget: drop the char.
        let mut name = [b'x'; 31];
        name[28..31].copy_from_slice("€".as_bytes());
        let (ad, n) = name_rsp(&name);
        assert_eq!((n, ad[0], ad[1]), (30, 29, 0x08));
        assert!(core::str::from_utf8(&ad[2..n]).is_ok());
    }

    #[test]
    fn rename_while_advertising_resends_scan_rsp_only() {
        let mut h = BleHost::new();
        let (ad, n) = name_rsp(b"Old");
        h.set_scan_rsp(&ad[..n]); // before bring-up: rides the bring-up, no refresh
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        assert_eq!(h.poll_cmd(&mut out), 0);
        assert!(!h.scan_rsp_pending());

        let (ad, n) = name_rsp(b"New name");
        h.set_scan_rsp(&ad[..n]);
        assert!(h.scan_rsp_pending());
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_SCAN_RSP);
        // HCI param block: [len][31 bytes data] — the new name AD, zero padded.
        let p = &out.as_slice()[4..];
        assert_eq!(p.len(), 32);
        assert_eq!(p[0] as usize, n);
        assert_eq!(&p[1..1 + n], &ad[..n]);
        assert!(p[1 + n..].iter().all(|&b| b == 0));
        // One in flight at a time; advertising stays enabled throughout.
        assert_eq!(h.poll_cmd(&mut out), 0);
        assert_eq!(h.on_event(&cmd_complete(OP_LE_SET_SCAN_RSP), &mut out), 0);
        assert_eq!(h.state, HostState::Advertising);
        assert!(!h.scan_rsp_pending());
        assert_eq!(h.poll_cmd(&mut out), 0);
        // Setting the same name again is free.
        h.set_scan_rsp(&ad[..n]);
        assert!(!h.scan_rsp_pending());
    }

    #[test]
    fn rename_during_inflight_refresh_queues_another() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        let (ad, n) = name_rsp(b"A");
        h.set_scan_rsp(&ad[..n]);
        assert!(h.poll_cmd(&mut out) > 0);
        let (ad, n) = name_rsp(b"B");
        h.set_scan_rsp(&ad[..n]);
        assert_eq!(h.poll_cmd(&mut out), 0); // waits for the first completion
        h.on_event(&cmd_complete(OP_LE_SET_SCAN_RSP), &mut out);
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(out.as_slice()[7], b'B');
    }

    #[test]
    fn rename_while_connected_applies_when_advertising_resumes() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        let conn = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x40, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        h.on_event(&conn, &mut out);
        assert_eq!(h.conn_handle(), Some(0x40));
        // The connection's data-length upgrade goes first.
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_DATA_LEN);
        h.on_event(&cmd_complete(OP_LE_SET_DATA_LEN), &mut out);
        let (ad, n) = name_rsp(b"Renamed");
        h.set_scan_rsp(&ad[..n]);
        // Connected: nothing is sent, the link is untouched.
        assert_eq!(h.poll_cmd(&mut out), 0);
        assert_eq!(h.conn_handle(), Some(0x40));
        // Disconnect: new scan response first, then advertising enable.
        let disc = [H4_EVT, EV_DISCONN, 0x04, 0x00, 0x40, 0x00, 0x13];
        assert!(h.on_event(&disc, &mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_SCAN_RSP);
        assert_eq!(&out.as_slice()[5..5 + n], &ad[..n]);
        assert!(h.on_event(&cmd_complete(OP_LE_SET_SCAN_RSP), &mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_ADV_ENABLE);
        h.on_event(&cmd_complete(OP_LE_SET_ADV_ENABLE), &mut out);
        assert_eq!(h.state, HostState::Advertising);
        assert!(!h.scan_rsp_pending());
    }

    #[test]
    fn supervision_timeout_tracks_connect_and_update() {
        let mut h = BleHost::new();
        h.state = HostState::Advertising;
        let mut out: Buf<64> = Buf::new();
        // LE Connection Complete: interval 40 (50 ms), latency 0, supervision 500 (5 s).
        let conn = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x40, 0x00, 0x01, 0x00, 1, 2, 3, 4, 5, 6, 40, 0, 0, 0, 0xf4, 0x01, 0x00];
        h.on_event(&conn, &mut out);
        assert_eq!((h.conn_interval(), h.conn_supervision()), (40, 500));
        // LE Connection Update Complete: interval 36, latency 0, supervision 2000 (20 s).
        let upd = [H4_EVT, EV_LE_META, 0x0a, LE_CONN_UPDATE_COMPLETE, 0x00, 0x40, 0x00, 36, 0, 0, 0, 0xd0, 0x07];
        h.on_event(&upd, &mut out);
        assert_eq!((h.conn_interval(), h.conn_supervision()), (36, 2000));
        let disc = [H4_EVT, EV_DISCONN, 0x04, 0x00, 0x40, 0x00, 0x13];
        h.on_event(&disc, &mut out);
        assert_eq!((h.conn_interval(), h.conn_supervision()), (0, 0));
    }

    #[test]
    fn a_mesh_link_is_made_as_central_and_advertising_resumes_after() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        let peer = [1, 2, 3, 4, 5, 0xc6];
        assert!(h.connect(peer, CONNECT_GENTLE));
        assert!(!h.connect(peer, CONNECT_GENTLE), "one attempt at a time");
        // Advertising stops first (one connection per lamp), then the create goes.
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_ADV_ENABLE));
        assert_eq!(out.as_slice()[4], 0x00);
        assert_eq!(h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out) > 0, true);
        assert_eq!(opcode(&out), OP_LE_CREATE_CONN);
        let p = &out.as_slice()[4..];
        assert_eq!((&p[6..12], p[5], p[12]), (&peer[..], 1, 1));
        assert_eq!((u16::from_le_bytes([p[13], p[14]]), u16::from_le_bytes([p[19], p[20]])), (MESH_CONN_INTERVAL, MESH_SUPERVISION));
        assert!(h.connecting());
        // Connected as central (role 0): the peer's address is kept.
        let mut conn = [0u8; 22];
        conn[..10].copy_from_slice(&[H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x43, 0x00, 0x00, 0x01, 0]);
        conn[9..15].copy_from_slice(&peer);
        h.on_event(&conn, &mut out);
        assert!(h.is_central() && !h.connecting());
        assert_eq!((h.conn_handle(), h.peer()), (Some(0x43), peer));
        // The link's DLE goes as on any connection; on disconnect, advertising resumes.
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_DATA_LEN));
        h.on_event(&complete_ok(OP_LE_SET_DATA_LEN), &mut out);
        h.on_event(&[H4_EVT, EV_DISCONN, 0x04, 0x00, 0x43, 0x00, 0x13], &mut out);
        assert_eq!(opcode(&out), OP_LE_SET_ADV_ENABLE);
        assert!(!h.is_central());
    }

    #[test]
    fn a_failed_or_cancelled_attempt_advertises_again() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        h.connect([9; 6], CONNECT_FULL);
        h.poll_cmd(&mut out);
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        h.cancel_connect();
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_CREATE_CONN_CANCEL));
        h.on_event(&complete_ok(OP_LE_CREATE_CONN_CANCEL), &mut out);
        let failed = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert!(h.on_event(&failed, &mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_ADV_ENABLE);
        assert_eq!((h.connect_failed, h.connecting()), (1, false));
        // Refused outright (a command status error): the same.
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        h.connect([9; 6], CONNECT_FULL);
        h.poll_cmd(&mut out);
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        assert!(h.on_event(&[H4_EVT, EV_CMD_STATUS, 0x04, 0x0c, 0x01, 0x0d, 0x20], &mut out) > 0);
        assert_eq!((h.connect_failed, h.state), (2, HostState::AdvEnableSent));
    }

    /// The peer went away and nobody cancels the attempt: the host does, once, and advertises
    /// again; also if neither the cancel nor the advertising-off before it is ever answered.
    #[test]
    fn a_connection_attempt_ends_by_itself() {
        let failed = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        for (scan, adv_off_answered, cancel_answered) in [(CONNECT_GENTLE, true, true), (CONNECT_FULL, true, true), (CONNECT_FULL, true, false), (CONNECT_FULL, false, false)] {
            let mut h = BleHost::new();
            bring_up(&mut h);
            let mut out: Buf<64> = Buf::new();
            let t0 = u32::MAX - 3_000; // the clock wraps meanwhile
            h.scan_tick(t0, 0, (0, 0));
            assert!(h.connect([9; 6], scan));
            assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_ADV_ENABLE));
            if adv_off_answered {
                h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
                assert_eq!(opcode(&out), OP_LE_CREATE_CONN);
            }
            let (mut cancels, mut back) = (0, None);
            for ms in (0..=10_000).step_by(10) {
                h.scan_tick(t0.wrapping_add(ms), 0, (0, 0));
                match opcode_of(&mut h, &mut out) {
                    Some(OP_LE_CREATE_CONN_CANCEL) => {
                        assert!(ms >= CONNECT_LIMIT_MS);
                        cancels += 1;
                        if cancel_answered {
                            h.on_event(&complete_ok(OP_LE_CREATE_CONN_CANCEL), &mut out);
                            assert!(h.on_event(&failed, &mut out) > 0);
                            assert_eq!(opcode(&out), OP_LE_SET_ADV_ENABLE);
                            back.get_or_insert(ms);
                        }
                    }
                    Some(OP_LE_SET_ADV_ENABLE) => {
                        assert_eq!(out.as_slice()[4], 1, "on");
                        back.get_or_insert(ms);
                    }
                    Some(op) => panic!("{op:#x}"),
                    None => {}
                }
            }
            let limit = CONNECT_LIMIT_MS + if cancel_answered { 0 } else { CANCEL_LIMIT_MS };
            assert!(back.is_some_and(|b| (limit..=limit + 10).contains(&b)), "{back:?}");
            assert_eq!((cancels, h.connect_failed, h.connecting()), (adv_off_answered as u32, 1, false));
            h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
            assert_eq!(h.state, HostState::Advertising);
            // The next attempt has its whole time.
            assert!(h.connect([9; 6], scan));
            h.poll_cmd(&mut out);
            h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
            for ms in (0..CONNECT_LIMIT_MS).step_by(10) {
                h.scan_tick(ms, 0, (0, 0));
                assert_eq!(opcode_of(&mut h, &mut out), None, "{ms}");
            }
        }
    }

    /// An attempt that fails just as it is cancelled: the cancel is not left for the next one.
    #[test]
    fn a_late_cancel_does_not_hit_the_next_attempt() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        h.connect([9; 6], CONNECT_FULL);
        h.poll_cmd(&mut out);
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        h.cancel_connect();
        h.on_event(&[H4_EVT, EV_CMD_STATUS, 0x04, 0x0c, 0x01, 0x0d, 0x20], &mut out);
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        assert!(h.connect([9; 6], CONNECT_FULL));
        h.poll_cmd(&mut out);
        h.on_event(&complete_ok(OP_LE_SET_ADV_ENABLE), &mut out);
        assert_eq!(opcode_of(&mut h, &mut out), None);
        assert!(h.connecting());
    }

    #[test]
    fn scan_and_link_upgrades_share_one_command_slot() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        h.set_scan(30);
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_SCAN_PARAMS));
        // A phone connects while the scan parameters are in flight: its DLE waits.
        let conn = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x42, 0x00, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        h.on_event(&conn, &mut out);
        assert_eq!(h.poll_cmd(&mut out), 0);
        h.on_event(&complete_ok(OP_LE_SET_SCAN_PARAMS), &mut out);
        // The link upgrade goes before the scan resumes, then the scan waits for its completion.
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_DATA_LEN));
        assert_eq!(h.poll_cmd(&mut out), 0);
        h.on_event(&cmd_complete(OP_LE_SET_DATA_LEN), &mut out);
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_SCAN_ENABLE));
        h.request_link(LINK_2M);
        assert_eq!(h.poll_cmd(&mut out), 0);
        h.on_event(&complete_ok(OP_LE_SET_SCAN_ENABLE), &mut out);
        assert_eq!(opcode_of(&mut h, &mut out), Some(OP_LE_SET_PHY));
    }

    fn opcode_of(h: &mut BleHost, out: &mut Buf<64>) -> Option<u16> {
        (h.poll_cmd(out) > 0).then(|| opcode(out))
    }

    #[test]
    fn link_upgrades_one_command_at_a_time() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        // 2M is never asked for before a connection.
        h.request_link(LINK_2M);
        assert_eq!(h.poll_cmd(&mut out), 0);
        let conn = [H4_EVT, EV_LE_META, 0x13, LE_CONN_COMPLETE, 0x00, 0x41, 0x00, 0x00, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        h.on_event(&conn, &mut out);
        assert_eq!((h.data_len(), h.phy()), ((27, 27), (1, 1)));
        // DLE on connect: handle 0x41, 251 octets, 2120 us.
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_DATA_LEN);
        assert_eq!(&out.as_slice()[4..], &[0x41, 0x00, 251, 0, 0x48, 0x08]);
        h.request_link(LINK_2M);
        assert_eq!(h.poll_cmd(&mut out), 0); // waits for the DLE command's completion
        h.on_event(&cmd_complete(OP_LE_SET_DATA_LEN), &mut out);
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_PHY);
        assert_eq!(&out.as_slice()[4..], &[0x41, 0x00, 0x00, 0x02, 0x02, 0x00, 0x00]);
        let status = [H4_EVT, EV_CMD_STATUS, 0x04, 0x00, 0x01, 0x32, 0x20];
        h.on_event(&status, &mut out);
        assert_eq!(h.poll_cmd(&mut out), 0);
        // The controller reports what the LL negotiated.
        let dle = [H4_EVT, EV_LE_META, 0x0b, LE_DATA_LEN_CHANGE, 0x41, 0x00, 251, 0, 0x48, 0x08, 251, 0, 0x48, 0x08];
        h.on_event(&dle, &mut out);
        let phy = [H4_EVT, EV_LE_META, 0x06, LE_PHY_UPDATE_COMPLETE, 0x00, 0x41, 0x00, 2, 2];
        h.on_event(&phy, &mut out);
        assert_eq!((h.data_len(), h.phy()), ((251, 251), (2, 2)));
        let disc = [H4_EVT, EV_DISCONN, 0x04, 0x00, 0x41, 0x00, 0x13];
        h.on_event(&disc, &mut out);
        assert_eq!((h.data_len(), h.phy()), ((0, 0), (0, 0)));
    }

    #[test]
    fn disconnect_without_rename_just_reenables() {
        let mut h = BleHost::new();
        bring_up(&mut h);
        h.state = HostState::Connected(0x40);
        let mut out: Buf<64> = Buf::new();
        let disc = [H4_EVT, EV_DISCONN, 0x04, 0x00, 0x40, 0x00, 0x13];
        h.on_event(&disc, &mut out);
        assert_eq!(opcode(&out), OP_LE_SET_ADV_ENABLE);
    }

    #[test]
    fn rename_mid_bringup_rides_the_bringup() {
        let mut h = BleHost::new();
        let mut out: Buf<64> = Buf::new();
        h.poll_cmd(&mut out);
        for op in [OP_RESET, OP_SET_EVENT_MASK, OP_LE_SET_EVENT_MASK, OP_LE_READ_BUF_SIZE,
                   OP_LE_READ_LOCAL_FEAT, OP_LE_SET_RANDOM_ADDR, OP_LE_SET_ADV_PARAMS] {
            h.on_event(&cmd_complete(op), &mut out);
        }
        assert_eq!(h.state, HostState::AdvDataSent);
        let (ad, n) = name_rsp(b"Early");
        h.set_scan_rsp(&ad[..n]);
        assert!(!h.scan_rsp_pending());
        h.on_event(&cmd_complete(OP_LE_SET_ADV_DATA), &mut out);
        assert_eq!(opcode(&out), OP_LE_SET_SCAN_RSP);
        assert_eq!(&out.as_slice()[5..5 + n], &ad[..n]);
    }

    fn complete_ok(op: u16) -> [u8; 7] {
        [H4_EVT, EV_CMD_COMPLETE, 0x04, 0x01, op as u8, (op >> 8) as u8, 0x00]
    }

    #[test]
    fn adv_data_refreshes_live_and_only_on_change() {
        let mut h = BleHost::new();
        h.set_adv(&[0x02, 0x01, 0x06]);
        bring_up(&mut h);
        let mut out: Buf<64> = Buf::new();
        assert_eq!(h.poll_cmd(&mut out), 0, "nothing changed");
        h.set_adv(&[0x02, 0x01, 0x06]);
        assert!(!h.adv_pending(), "same data: no HCI traffic");
        // The mesh beacon appears: one LE Set Advertising Data, advertising left on.
        h.set_adv(&[0x02, 0x01, 0x06, 0x09, 0xFF, 0xFF, 0xFF, b'P', 1, 2, 3, 4, 5]);
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!(opcode(&out), OP_LE_SET_ADV_DATA);
        assert_eq!(out.as_slice()[4], 13, "the length byte");
        assert_eq!(h.poll_cmd(&mut out), 0, "one in flight");
        h.on_event(&complete_ok(OP_LE_SET_ADV_DATA), &mut out);
        assert!(!h.adv_pending());
        assert_eq!(h.state, HostState::Advertising);
    }

    /// The lamp's scan as the controller runs it, driven by a loop of `pass(rng)` ms: when each
    /// window opened over `ms`. `beacon(t)`: when the last beacon before `t` was heard, if any, and
    /// the interval it states.
    fn scan_windows(seed: u32, ms: u32, pass: impl Fn(u32) -> u32, beacon: impl Fn(u32) -> Option<(u32, u16)>) -> Vec<u32> {
        let mut h = BleHost::new();
        bring_up(&mut h);
        h.set_scan(30);
        let (mut out, mut rng, mut t, mut at): (Buf<64>, u32, u32, Vec<u32>) = (Buf::new(), seed, u32::MAX - 5_000, Vec::new());
        let t0 = t;
        while t.wrapping_sub(t0) < ms {
            rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let heard = beacon(t.wrapping_sub(t0)).map_or((0, 0), |(b, tu)| (t0.wrapping_add(b), tu));
            h.scan_tick(t, rng >> 8, heard);
            if h.poll_cmd(&mut out) > 0 {
                let op = opcode(&out);
                if op == OP_LE_SET_SCAN_ENABLE && out.as_slice()[4] == 1 {
                    at.push(t.wrapping_sub(t0));
                }
                h.on_event(&complete_ok(op), &mut out);
            }
            t = t.wrapping_add(pass(rng >> 12));
        }
        at
    }

    /// A loop of ordinary passes, and one a TLS handshake or a flash write holds up to 300 ms.
    const LOOPS: [(&str, u32); 2] = [("loop", 0), ("stalls", 8)];
    fn pass(stall: u32) -> impl Fn(u32) -> u32 {
        move |r| if stall > 0 && r % 40 < stall { 22 + r % 280 } else { 5 + r % 20 }
    }

    /// Access points: the beacon interval (1024 us), and which beacons the lamp hears (every nth).
    /// 100 is what nearly all send; a Mac that shares its network sends 300 (#2213).
    const APS: [(u16, u32); 3] = [(100, 1), (300, 1), (100, 3)];

    /// The access point's beacons: heard up to 10 ms late, and one in 16 not at all.
    fn beacons((tu, nth): (u16, u32)) -> impl Fn(u32) -> Option<(u32, u16)> {
        let ms = move |b: u32| (b as u64 * tu as u64 * 1024 / 1000) as u32;
        move |t| {
            let n = (t as u64 * 1000 / 1024 / tu as u64) as u32;
            (0..=n).rev().filter(|b| b % nth == 0 && b.wrapping_mul(2_654_435_761) >> 28 != 0).find_map(|b| {
                let at = ms(b) + (b.wrapping_mul(2_246_822_519) >> 16) % 11;
                (at <= t).then_some((at, tu))
            })
        }
    }
    fn mean_gap(at: &[u32]) -> u32 {
        (at[at.len() - 1] - at[0]) / (at.len() as u32 - 1)
    }

    /// A client whose request fell into a scan window, and that asks again on whole seconds
    /// (1 s later first, as every common TCP does), used to meet a window every time: the lamp
    /// answered everything else and could not be connected to. Now its first retry gets through.
    #[test]
    fn a_client_locked_to_the_scan_connects_on_its_first_retry() {
        for ((what, stall), heard) in LOOPS.into_iter().flat_map(|l| [(l, false), (l, true)]) {
            let at = scan_windows(7, 2_000_000, pass(stall), |t| if heard { beacons(APS[0])(t) } else { None });
            let (mut late, mut missed) = (0, 0);
            for (i, w) in at.iter().enumerate().take(at.len() - 12) {
                let deaf = |t: u32| at[i..i + 12].iter().any(|&o| t >= o && t < o + 30);
                for phase in (0..30).step_by(3) {
                    let t = w + phase;
                    assert!(deaf(t));
                    // Linux's timer and the air add up to ~40 ms.
                    for slack in [0, 16, 28, 40] {
                        missed += 1;
                        late += deaf(t + 1000 + slack) as u32;
                    }
                }
            }
            // A stall inside the restart itself (between its two commands) can still be late.
            assert!(if stall == 0 { late == 0 } else { late * 100 < missed }, "{what}, beacons {heard}: {late} of {missed}");
            // It listens as much as before: one window a second.
            // (Eight runs: one alone is up to 1 % off.)
            let ap = |t| if heard { beacons(APS[0])(t) } else { None };
            let mean = (1..=8).map(|s| mean_gap(&scan_windows(s * 7919, 2_000_000, pass(stall), ap))).sum::<u32>() / 8;
            assert!((950..=1150).contains(&mean), "{what}, beacons {heard}: a window every {mean} ms");
        }
    }

    /// The access point sends a group frame once, right after a beacon (#2213: 3 % of the lookups of
    /// a lamp's name fell into a scan window). With the beacons heard, the windows miss them.
    #[test]
    fn scan_windows_keep_clear_of_the_group_frames_after_a_beacon() {
        for ((what, stall), ap) in LOOPS.into_iter().flat_map(|l| APS.map(|a| (l, a))) {
            let lost = |at: &[u32]| {
                let (mut i, mut lost, mut all) = (0, 0, 0);
                for b in 0..1_900_000 / ap.0 as u32 {
                    for ms in [1, 4, 8] {
                        let t = (b as u64 * ap.0 as u64 * 1024 / 1000) as u32 + ms;
                        while i + 1 < at.len() && at[i + 1] <= t {
                            i += 1;
                        }
                        all += 1;
                        lost += (at[i] <= t && t < at[i] + 30) as u32;
                    }
                }
                lost as f32 * 100.0 / all as f32
            };
            let before = scan_windows(7, 2_000_000, pass(stall), |_| None);
            let after = scan_windows(7, 2_000_000, pass(stall), beacons(ap));
            let (b, a) = (lost(&before), lost(&after));
            println!("{what}, beacons {ap:?}: group frames lost {b:.2} % -> {a:.2} %, a window every {} -> {} ms", mean_gap(&before), mean_gap(&after));
            assert!(b > 2.0 && a < if stall == 0 { 0.1 } else { b / 3.0 }, "{what}, {ap:?}: {b} % -> {a} %");
        }
    }

    /// The search for other lamps is as good as without waiting for a beacon: as many windows, and a
    /// neighbour's advert (every 100 ms or 1 s, up to 10 ms jitter) is heard as soon.
    #[test]
    fn waiting_for_a_beacon_costs_the_search_nothing() {
        for ((what, stall), ap) in LOOPS.into_iter().flat_map(|l| APS.map(|a| (l, a))) {
            let before = scan_windows(11, 4_000_000, pass(stall), |_| None);
            let after = scan_windows(11, 4_000_000, pass(stall), beacons(ap));
            let (n, m) = (before.len() as i32, after.len() as i32);
            assert!((n - m).abs() * 50 <= n, "{what}: {n} windows -> {m}");
            for every in [100u32, 1000] {
                let wait = |at: &[u32]| {
                    let (mut heard, mut t, mut rng) = (Vec::new(), 0u32, 1u32);
                    let mut i = 0;
                    while t < 3_900_000 {
                        rng = rng.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                        t += every + (rng >> 16) % 11;
                        while i + 1 < at.len() && at[i + 1] <= t {
                            i += 1;
                        }
                        if at[i] <= t && t < at[i] + 30 {
                            heard.push(t);
                        }
                    }
                    let mut gaps: Vec<u32> = heard.windows(2).map(|w| w[1] - w[0]).collect();
                    gaps.sort_unstable();
                    (gaps.iter().sum::<u32>() / gaps.len() as u32, gaps[gaps.len() * 95 / 100])
                };
                let (b, a) = (wait(&before), wait(&after));
                println!("{what}, beacons {ap:?}, advert every {every} ms: heard every {} -> {} ms (95 %: {} -> {}), {n} -> {m} windows", b.0, a.0, b.1, a.1);
                assert!(a.0 <= b.0 * 110 / 100 && a.1 <= b.1 * 110 / 100, "{what}, {every}: {b:?} -> {a:?}");
            }
        }
    }

    /// No beacon heard (weak Wi-Fi, no connection), beacons that stop, come at odd times or are
    /// always seen too late: the search goes on, a window at least every 1.8 s.
    #[test]
    fn the_scan_never_stops_for_a_missing_beacon() {
        let cases: [(&str, fn(u32) -> Option<(u32, u16)>); 8] = [
            ("none", |_| None),
            ("they stop", |t| beacons(APS[0])(t.min(300_000))),
            ("one now and then", |t| Some((t - t % 3_500, 100))),
            ("at odd times", |t| Some((t - t % 97, 100))),
            ("always too late", |t| Some((t.saturating_sub(60 + t % 40), 100))),
            ("all the time", |t| Some((t, 100))),
            ("no interval", |t| Some((t, 0))),
            ("a tiny and a huge one", |t| Some((t - t % 2_999, if t < 300_000 { 1 } else { u16::MAX }))),
        ];
        for (what, heard) in cases {
            let at = scan_windows(3, 600_000, pass(0), heard);
            let worst = at.windows(2).map(|w| w[1] - w[0]).max().unwrap();
            assert!(at[0] < 2_000 && at[at.len() - 1] > 598_000 && worst < 1_800, "{what}: {} windows, {worst} ms apart at most", at.len());
        }
    }

    #[test]
    fn scan_gaps_stay_clear_of_one_second() {
        for r in 0..1000 {
            let g = scan_gap_ms(r);
            assert!((650..=880).contains(&g) || (1120..=1350).contains(&g), "{g}");
        }
    }

    #[test]
    fn scanning_is_duty_cycled_by_the_controller() {
        assert_eq!((scan_interval(0), scan_interval(30), scan_interval(100), scan_interval(1000), scan_interval(1)), (0, 1600, 480, 48, 0x4000));
        let mut h = BleHost::new();
        let mut out: Buf<64> = Buf::new();
        h.set_scan(30);
        assert_eq!(h.poll_cmd(&mut out), 1 + 3, "the bring-up Reset first, never a scan");
        bring_up(&mut h);
        assert!(h.poll_cmd(&mut out) > 0);
        // passive, interval 3200 (2 s: `scan_tick` opens the next window after ~1 s), window 48
        // (30 ms), random own address, accept all.
        assert_eq!((opcode(&out), &out.as_slice()[4..]), (OP_LE_SET_SCAN_PARAMS, &[0x00, 0x80, 0x0C, 0x30, 0x00, 0x01, 0x00][..]));
        assert_eq!(h.poll_cmd(&mut out), 0, "one in flight");
        h.on_event(&complete_ok(OP_LE_SET_SCAN_PARAMS), &mut out);
        assert_eq!(h.state, HostState::Advertising, "not a bring-up step");
        assert!(h.poll_cmd(&mut out) > 0);
        assert_eq!((opcode(&out), &out.as_slice()[4..]), (OP_LE_SET_SCAN_ENABLE, &[1u8, 0][..]));
        h.on_event(&complete_ok(OP_LE_SET_SCAN_ENABLE), &mut out);
        assert!(h.scanning());
        assert_eq!(h.poll_cmd(&mut out), 0, "steady");
        // Boost: stop, new interval, start.
        h.set_scan(100);
        h.poll_cmd(&mut out);
        assert_eq!((opcode(&out), &out.as_slice()[4..]), (OP_LE_SET_SCAN_ENABLE, &[0u8, 0][..]));
        h.on_event(&complete_ok(OP_LE_SET_SCAN_ENABLE), &mut out);
        h.poll_cmd(&mut out);
        assert_eq!((opcode(&out), out.as_slice()[5], out.as_slice()[6]), (OP_LE_SET_SCAN_PARAMS, 0xC0, 0x03));
        h.on_event(&complete_ok(OP_LE_SET_SCAN_PARAMS), &mut out);
        h.poll_cmd(&mut out);
        h.on_event(&complete_ok(OP_LE_SET_SCAN_ENABLE), &mut out);
        assert!(h.scanning());
        // A control session opens: stop. Refused: the host asks again.
        h.set_scan(0);
        h.poll_cmd(&mut out);
        assert_eq!((opcode(&out), &out.as_slice()[4..]), (OP_LE_SET_SCAN_ENABLE, &[0u8, 0][..]));
        let mut refused = complete_ok(OP_LE_SET_SCAN_ENABLE);
        refused[6] = 0x0C;
        h.on_event(&refused, &mut out);
        assert!(h.scanning());
        assert!(h.poll_cmd(&mut out) > 0);
        h.on_event(&complete_ok(OP_LE_SET_SCAN_ENABLE), &mut out);
        assert!(!h.scanning());
        assert_eq!(h.poll_cmd(&mut out), 0);
    }

    #[test]
    fn adv_reports_parse() {
        // [sub 02][num 1][ADV_IND][random][addr 6][len 3][data][rssi -60]
        let p = [0x02, 0x01, 0x00, 0x01, 1, 2, 3, 4, 5, 0xC6, 3, 0x02, 0x01, 0x06, 0xC4];
        let r = parse_adv_report(&p).unwrap();
        assert_eq!((r.kind, r.addr_type, r.addr, r.data, r.rssi), (0, 1, [1, 2, 3, 4, 5, 0xC6], &[0x02, 0x01, 0x06][..], -60));
        assert!(parse_adv_report(&p[..p.len() - 1]).is_none(), "truncated");
        let mut two = p;
        two[1] = 2;
        assert!(parse_adv_report(&two).is_none(), "multi-report form not sent by the C6");
    }
}
