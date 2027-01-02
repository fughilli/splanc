//! The mesh on the netstack player (docs/design/mesh.md, M3): the device's `MeshStack`
//! (firmware/mesh) over the 802.11 backhaul (`splanc_mesh::wifi_p2p`) on our own MAC, for
//! the C++ transport (netstack_transport.cpp).
//!
//! **Off costs no RAM** (owner, desk #68): every byte lives in one heap block the transport
//! allocates on `MESH ON` ([`ns_mesh_size`]) and frees on `MESH OFF`; this crate has no
//! statics, and the transport holds one pointer. With it null the RX paths reap exactly as
//! before and nothing here runs.
//!
//! **AP-anchored** (desk #66): fixtures stay on the AP and send mesh frames on its channel;
//! the channel rule follows the AP on a move or a rejoin (§4.2) and pauses mesh TX while a
//! background sweep has the radio elsewhere. **Mesh-only members** (design §18): an invited
//! member camps instead — it never associates, its radio sits on the mesh channel, follows
//! our mesh's adverts to a new one and sweeps for the mesh when it hears nothing
//! (`MeshStack::camp_step`, read by the transport as `ns_mesh_get(12)`).
//!
//! **Membership** (M7, mesh_gw.rs `mesh_admin`): the app provisions a fixture into a closed
//! mesh (the mesh id, the site secret or none for an approval join, the admin public key);
//! the state is persisted in littlefs (`/lfs/mesh.bin`, power-loss safe) and the mesh comes
//! back on at boot. The device key is the per-device TLS key (P-256, its ECDH in main.cpp on
//! MbedTLS, [`DevKey`]); session crypto runs one job per pass outside the tick
//! ([`ns_mesh_crypto`]). The dev-only site key ([`ns_mesh_dev_provision`], desk #67) stays in
//! the `LM_MESH_DEVKEY` image for the older HITLs; it is never persisted. The M2 envelope is
//! always on: nothing leaves unsealed except membership's plain adverts and join messages.
//!
//! **Group traffic** (desk #70, pending): data that must arrive fans out as ACKed unicasts
//! by default (`GroupPolicy::Unicast`); `MESH POLICY bcast` switches to one broadcast.
//!
//! **Mesh time** (M4, `splanc_mesh::meshtime`): the backhaul stamps each time beacon's
//! completion (the clock read before the MAC poll that saw it done, [`Radio::now_us`]), and
//! maps RX-vector stamps onto `esp_timer` through the MAC's TSF counter, which the transport
//! reads next to `esp_timer` every loop pass ([`ns_mesh_clock`]). The show epoch rides in
//! the beacons: this crate maps it onto the player's time base (main.cpp `lm_mesh_tb`), so
//! `apply_at_ms` lands at one instant on every member, and a time base the app sets on this
//! device originates the next generation (M5's gateway session restricts who may). The
//! AP's beacons are logged as an independent reference (`[mt] ap`), once per AP-TSF second:
//! every member hears the same beacon at the same instant, which is how the HITL measures
//! mesh time and `apply_at` skew without trusting mesh time itself.
//!
//! **Wall clock** (RTC PR-8, `splanc_mesh::wallclock`, D-564): every 50 ms this crate hands
//! the player's wall clock and zone to the stack (`lm_clock_wall_get`, clock_ffi.rs), which
//! sends it as the gateway session's `CLOCK` record when due; the record in force (received,
//! or this gateway's own) goes back mapped onto esp_timer (`lm_clock_mesh`): a member's clock
//! takes it as source Mesh, and every node converts schedule instants through it, so a
//! group's rules fire on the same grid frame. A member adopts the record's zone.
//!
//! Reports are text lines this crate formats (no_std `core::fmt`) and the transport prints.

#![cfg_attr(not(test), no_std)]
#![allow(clippy::missing_safety_doc)]

use core::fmt::Write;

use splanc_mesh::crypto::{DeviceKey, Entropy, PublicKey};
use splanc_mesh::membership::{Credentials, MeshState, Mode, Phase, ProvisionSource, STATE_LEN};
use splanc_mesh::ports::{ControlHeader, Port};
use splanc_mesh::meshtime::{ShowEpoch, SyncReport, SyncState};
use splanc_mesh::stack::{EpochSource, Event, MeshStack, StackConfig};
use splanc_mesh::ble_leg::{BleLeg, LinkMem, WithBle};
use splanc_mesh::ip_leg::{IpAddr, IpLeg, IpLink, WithIp};
use splanc_mesh::wallclock::{Decision, LocalWall, Zone};
use splanc_mesh::wifi_p2p::{self, ChannelAction, ChannelRule, GroupPolicy, P2pConfig, Radio, RxVerdict, TxResult, WifiP2p};
use splanc_mesh::NodeId;
use swarm_net::update::Flash;
use crate::mesh_heap::HeapBox;

pub mod mesh_blob;
pub mod mesh_disc;
pub mod mesh_gw;
pub mod mesh_heap;
pub mod mesh_topic;
/// The member records' layout (DEVICE_LOG_MEMBER), shared with the player crate.
pub mod member_record;
#[cfg(test)]
mod mesh_release_files;

/// The 802.11 mesh payload (§5.2).
const P: usize = 200;
/// The air backhaul with the IP leg beside it (host members, `splanc_mesh::ip_leg`) and the
/// BLE leg around both (one GATT link to another lamp, `splanc_mesh::ble_leg`). The leg is
/// held by reference: it lives in a small allocation of its own ([`alloc_leg`]), and the
/// link's ring only while a link is up ([`lend_link_mem`]), so MESH ON's one big block
/// (mesh + tick stack) is the size it was without the leg. That block is the allocation
/// that fails first: a re-form after MESH OFF needs it fresh from a fragmented heap (the
/// mesh_invite NO_MEMORY of train 1224-336: 172 B short with the leg in the block).
type Stack = MeshStack<WithBle<WithIp, &'static mut BleLeg>, P, DevKey, EspRng, 16>;
/// The most `MeshStack::tick` writes into its scratch (`Node::scratch_len`): one outgoing
/// packet body (`NetOf::<P>::MAX_FRAME`), the link frame around it (unicast header + body),
/// and the backhaul frame (every leg's MTU is at most Wi-Fi's: `WithBle` and `WithIp` cap
/// theirs at `wifi_p2p::MTU`). 225 + 240 + 250 = 715 B at P = 200.
const SCRATCH_NEED: usize = {
    let body = swarm_net::net::NetOf::<P>::MAX_FRAME;
    body + (splanc_mesh::link::link_overhead(true, body) + body) + wifi_p2p::MTU
};
/// `MeshStack::tick` scratch: its need, to 16 B (was 1 KB: 309 B unused, in MESH ON's block).
/// Still checked against `scratch_len()` at create.
const SCRATCH: usize = (SCRATCH_NEED + 15) & !15;
const _: () = assert!(SCRATCH_NEED == 715 && SCRATCH == 720, "the tick scratch's need moved: see SCRATCH_NEED");
/// Test traffic: senders tracked per receiver, seqs per sender (bitmap).
const TEST_PEERS: usize = 6;
const TEST_SEQS: usize = 1024;
/// The test receive counters (MESH TESTRX): ~890 B on their own allocation, made by MESH
/// TESTRESET and freed at MESH OFF, so a lamp that never runs a test stream does not carry them
/// in MESH ON's block (`BLOCK_MAX`).
type TestRxs = [Option<TestRx>; TEST_PEERS];
/// The event log the transport drains after each tick.
const LOG: usize = 1024;
/// Test packet magic (first byte).
const T_TEST: u8 = b'T';

extern "C" {
    // wifi_sta_ffi (the netstack's MAC).
    fn ns_mac_send_p2p(frame: *const u8, len: u32, queue: u32, rate: u32, pwr: u32, flags: u32) -> u32;
    fn ns_mac_tx_done(queue: u32, pmd: *mut u32) -> u32;
    fn ns_mac_tx_ftm(queue: u32, out: *mut u32);
    fn ns_phy_force_tick_phase(queue: u32) -> u32;
    // ESP-IDF heap: ranging's table while ranging is on (not in the mesh block).
    fn heap_caps_aligned_alloc(align: usize, size: usize, caps: u32) -> *mut u8;
    fn heap_caps_free(p: *mut u8);
    // netstack_transport.cpp: the shared TX pacing (the STA path's g_tx_busy_until_us).
    fn lm_mesh_tx_idle() -> u32;
    fn lm_mesh_tx_hold(us: u32);
    // netstack_transport.cpp: one UDP datagram from the mesh port to `ip:port` (L2 `l2`, or
    // null: the neighbour table / the AP). 1 if it was handed to the radio.
    fn lm_mesh_ip_send(ip: *const u8, port: u16, l2: *const u8, data: *const u8, len: u32) -> u32;
    // main.cpp: the frame counter's high-water mark in littlefs (§7.5).
    fn lm_mesh_counter_store(mark: u64) -> u32;
    fn esp_random() -> u32;
    fn esp_timer_get_time() -> i64;
    // main.cpp (M7): this device's P-256 key, the per-device TLS identity's (65 bytes,
    // uncompressed; 0 if there is none yet), and ECDH with it (the shared X; 0 if `peer`
    // is not a valid point). The private key never leaves MbedTLS's context.
    fn lm_mesh_device_key(out: *mut u8) -> u32;
    fn lm_mesh_ecdh(peer: *const u8, out: *mut u8) -> u32;
    // main.cpp: the player's shared time base under its mutex (try-lock: -1 = busy).
    // op 0 = get (1: set, in *epoch_ms; 0: none), 1 = put *epoch_ms and shift the queued
    // apply_at changes by `shift_ms`, 2 = clear, 3 = frame alignment on (*epoch_ms != 0).
    fn lm_mesh_tb(op: i32, epoch_ms: *mut i64, shift_ms: i64) -> i32;
    // main.cpp: loopTask strictly below the render task for a span (PR-40), and back.
    fn lm_prio_below_render() -> u32;
    fn lm_prio_restore(prio: u32);
    // clock_ffi.rs (the player's wall clock, RTC PR-8; loopTask like this crate).
    fn lm_clock_wall_get(unix_us: *mut i64, at_us: *mut i64, err_us: *mut i64, source: *mut u8) -> u32;
    fn lm_clock_zone_get(rule: *mut *const u8, rule_len: *mut u32, name: *mut *const u8, name_len: *mut u32) -> u32;
    fn lm_clock_mesh(wall_minus_local_us: i64, wall_minus_mesh_us: i64, epoch_mesh_us: i64, err_us: i64, gen: u32, origin: u16, own: bool) -> u32;
    fn lm_clock_user_get(me: u16, out: *mut u32);
    fn lm_clock_user_mesh(sets: *const u32, time: bool, wall_minus_local_us: i64, err_us: i64);
    fn lm_clock_mesh_zone(rule: *const u8, rule_len: u32, name: *const u8, name_len: u32) -> u32;
    fn lm_clock_mesh_clear();
}

/// Runs `f` below the render task's priority (PR-40: crypto never blocks render). loopTask
/// shares render's priority while a client is on a settled link (#371); an ECDSA verify or
/// an ECDH there (10-55 ms on a C6) would round-robin with frames.
pub(crate) fn below_render<T>(f: impl FnOnce() -> T) -> T {
    let p = unsafe { lm_prio_below_render() };
    let r = f();
    unsafe { lm_prio_restore(p) };
    r
}

/// How often the player's time base is reconciled with the mesh's epoch.
const TB_EVERY_US: i64 = 50_000;
/// A periodic `[mt] st` line this often (the HITL's mesh-time trace).
const TSTAT_EVERY_US: i64 = 2_000_000;

/// The TX queue the mesh uses (the STA path's; pacing keeps them apart).
const QUEUE: u32 = 0;
const P2P_ACK: u32 = 1;
const P2P_KEEP_SEQ: u32 = 2;

struct Mac {
    pwr: u8,
    /// `MESH AIR off` (tests): the mesh neither hears nor sends on the air, so a bench lamp
    /// is BLE-only (mesh-discovery-invite.md T4/T5). Sends complete at once, unheard.
    air_cut: bool,
    cut_done: Option<TxResult>,
}

impl Radio for Mac {
    fn tx_idle(&mut self, _now_us: i64) -> bool {
        unsafe { lm_mesh_tx_idle() != 0 }
    }
    fn arm(&mut self, frame: &mut [u8], rate: u8, ack: bool, retry: bool) -> bool {
        if self.air_cut {
            self.cut_done = Some(if ack { TxResult::AckTimeout } else { TxResult::Ok });
            return true;
        }
        let flags = if ack { P2P_ACK } else { 0 } | if retry { P2P_KEEP_SEQ } else { 0 };
        unsafe { ns_mac_send_p2p(frame.as_ptr(), frame.len() as u32, QUEUE, rate as u32, self.pwr as u32, flags) != 0 }
    }
    fn set_power(&mut self, code: u8) {
        self.pwr = code;
    }
    fn tx_done(&mut self) -> Option<TxResult> {
        if let Some(r) = self.cut_done.take() {
            return Some(r);
        }
        let mut pmd = 0u32;
        if unsafe { ns_mac_tx_done(QUEUE, &mut pmd) } == 0 {
            return None;
        }
        Some(ledmapper_netstack::p2p::tx_status(pmd).into())
    }
    fn hold(&mut self, _now_us: i64, us: u32) {
        unsafe { lm_mesh_tx_hold(us) }
    }
    fn now_us(&mut self) -> Option<i64> {
        Some(unsafe { esp_timer_get_time() })
    }
    fn tx_ftm(&mut self) -> Option<[u32; 3]> {
        let mut w = [0u32; 3];
        unsafe { ns_mac_tx_ftm(QUEUE, w.as_mut_ptr()) };
        Some(w)
    }
    fn force_phase(&mut self) -> bool {
        unsafe { ns_phy_force_tick_phase(QUEUE) != 0 }
    }
}

/// The device key (M7): the per-device TLS key (docs/design/per-device-cert.md), whose ECDH
/// runs in MbedTLS (main.cpp); only the public half is here. `ok` false: no identity yet
/// (first boot before keygen): joins by approval and admin sessions cannot work.
struct DevKey {
    pk: PublicKey,
    ok: bool,
}
impl DeviceKey for DevKey {
    fn public_key(&self) -> PublicKey {
        self.pk
    }
    fn ecdh(&self, peer: &PublicKey) -> Option<[u8; 32]> {
        if !self.ok {
            return None;
        }
        let mut out = [0u8; 32];
        (unsafe { lm_mesh_ecdh(peer.as_ptr(), out.as_mut_ptr()) } != 0).then_some(out)
    }
}

impl DevKey {
    fn load(mac: &[u8; 6]) -> DevKey {
        let mut pk = [0u8; 65];
        if unsafe { lm_mesh_device_key(pk.as_mut_ptr()) } != 0 && pk[0] == 0x04 {
            return DevKey { pk, ok: true };
        }
        // A placeholder that names the device (no ECDH): site-secret members still work.
        pk = [0u8; 65];
        pk[0] = 0x04;
        pk[1..7].copy_from_slice(mac);
        DevKey { pk, ok: false }
    }
}

struct EspRng;
impl Entropy for EspRng {
    fn fill(&mut self, out: &mut [u8]) {
        for c in out.chunks_mut(4) {
            let r = unsafe { esp_random() }.to_le_bytes();
            c.copy_from_slice(&r[..c.len()]);
        }
    }
}

/// The page protocol's flash (firmware/blob distribution is M6): none yet.
struct NoFlash;
impl Flash for NoFlash {
    fn capacity(&self) -> u32 {
        0
    }
    fn erase(&mut self, _: u32, _: u32) -> bool {
        false
    }
    fn write(&mut self, _: u32, _: &[u8]) -> bool {
        false
    }
    fn read(&mut self, _: u32, _: &mut [u8]) -> bool {
        false
    }
}

#[derive(Clone, Copy, Default)]
struct TestJob {
    active: bool,
    dst: NodeId,
    port: u8,
    want_ack: bool,
    tag: u8,
    len: u16,
    n: u32,
    iv_us: u32,
    next_us: i64,
    seq: u32,
    sent: u32,
    refused: u32,
}

#[derive(Clone, Copy)]
struct TestRx {
    origin: NodeId,
    tag: u8,
    port: u8,
    uniq: u32,
    dups: u32,
    max_seq: u32,
    got: [u8; TEST_SEQS / 8],
}

/// No connection ([`Mesh::way_out_conn`]).
pub(crate) const NO_CONN: u8 = u8::MAX;

/// Everything the mesh holds while enabled.
pub struct Mesh {
    stack: Stack,
    radio: Mac,
    rule: ChannelRule,
    scratch: [u8; SCRATCH],
    rxv: [u8; ledmapper_netstack::p2p::RXV_LEN],
    /// The raw allocation (the transport frees it).
    block: *mut u8,
    on_us: i64,
    provisioned_us: Option<i64>,
    member_us: Option<i64>,
    paused_us: i64,
    pause_since: Option<i64>,
    last_tick_us: i64,
    tick_max_us: u32,
    tick_n: u32,
    test: TestJob,
    /// None until MESH TESTRESET (then counted until MESH OFF): see [`TestRxs`].
    test_rx: Option<HeapBox<TestRxs>>,
    controls: u32,
    packets: u32,
    counter_writes: u32,
    counter_fail: u32,
    camp_reported: u8,
    /// Mesh-only (design §18): the channel the camped radio belongs on (0: not camping);
    /// the transport tunes there and never associates while it is set.
    camp_ch: u8,
    /// The event log, its own allocation (made at create, after MESH ON's block): 1 KB out of
    /// the block takes the block's allocation one heap class down (54,272 to 53,248 heap
    /// bytes), so MESH ON needs a 1 KB smaller hole (the 580+580 C6 had 53,236 B).
    log: HeapBox<[u8; LOG]>,
    log_len: usize,
    /// The transport's own words (the tick stack's mutex), and the staged tick arguments
    /// (the tick runs on a stack in this block via a no-argument function).
    aux: [usize; 2],
    staged: (i64, u8, u8),
    // ---- mesh time (M4) ----
    /// The AP we are associated to (its beacons are the HITL's reference), and the AP-TSF
    /// second last logged.
    ap_bssid: [u8; 6],
    ap_last_s: u64,
    /// How the transport reads the TSF (0 = not at all: the reap-lag floor; 1 = the counter
    /// register; 2 = the vendor latch sequence), from its probe at `MESH ON`.
    tsf_mode: u8,
    /// What this crate last wrote into the player's time base (None: never; Some(None):
    /// cleared), for the generation it came from; when the player's differs, the app set it.
    tb_mine: Option<Option<i64>>,
    tb_gen: Option<(u32, u16)>,
    tb_next_us: i64,
    tb_writes: u32,
    tb_busy: u32,
    tb_originated: u32,
    tb_align: bool,
    tstat_next_us: i64,
    last_state: SyncState,
    /// The sync state as last reported (`[mt] sync degraded` / back to synced).
    last_report: SyncReport,
    // ---- the wall clock (RTC PR-8) ----
    /// The player's clock was handed the mesh's record (cleared when it no longer is), the
    /// record generation last logged / zone adopted, and records sent as last logged.
    wall_linked: bool,
    wall_seen: (u32, NodeId),
    wall_sent_seen: u32,
    wall_offers: u32,
    // ---- the gateway and relayed control (M5, mesh_gw.rs) ----
    gw: mesh_gw::Gw,
    /// The op whose inner the transport is dispatching locally (`ns_mesh_gw_local_done`).
    gw_local_op: u32,
    /// The app's set_time_base just arrived on this connection (desk #79's seam decides).
    tb_app: Option<usize>,
    tb_refused: u32,
    /// The transport's scratch for relayed control, results and the dev console (in the
    /// block, so the transport has no static buffers: desk #68), the connections it last
    /// reported (bit 0 wss, bit 1 BLE), and when it last reported the status inputs.
    xfer: [u8; mesh_gw::XFER],
    conns: u8,
    status_us: i64,
    // ---- membership (M7) ----
    /// The mesh state changed since it was last persisted (`ns_mesh_persist`); `persist`:
    /// it is the app's (or restored), not the dev key's (never written).
    dirty: bool,
    persist: bool,
    /// Leave: the transport erases the persisted state and turns the mesh off.
    want_off: bool,
    crypto_us_max: u32,
    crypto_us_last: u32,
    /// The provisioner's token (desk D-324): issued to the connection that provisioned this
    /// fixture into its mesh, persisted with the membership; it lets that user leave or
    /// re-provision without an admin grant. Erased with the membership.
    pub(crate) owner_token: Option<[u8; OWNER_TOKEN_LEN]>,
    /// The way out of an old mesh (power_rhythm_core.h, mesh.md "The way out"): until this time
    /// (0: closed) the app may leave or re-provision without a grant or the token, over one of Wi-Fi
    /// or Bluetooth at a time (`conn` is the link, not the session). The one that asks has it for `WAY_OUT_TURN_US` (or until it closes), then the next that asks
    /// gets a turn; one success ends it.
    pub(crate) way_out_until_us: i64,
    /// Whose turn it is ([`NO_CONN`]: nobody's), and since when.
    pub(crate) way_out_conn: u8,
    pub(crate) way_out_turn_us: i64,
    /// What it was used for since it opened (0 nothing, 1 leave, 2 provision): the lamp's
    /// event list says so.
    pub(crate) way_out_used: u8,
    // ---- effect sharing (M6, mesh_blob.rs) ----
    /// The blob store (heap buffers only while a blob is in use) and the scene work.
    pub(crate) blobs: mesh_blob::Slots,
    pub(crate) bs: mesh_blob::BlobState,
    // ---- discovery (mesh_disc.rs) ----
    /// The BLE scan duty (per mille) this pass's duties asked for.
    disc_scan: u16,
    /// The BLE scan duty's ceiling (permille; console `MESH SCAN`, diagnostics): u16::MAX none.
    disc_scan_cap: u16,
    /// The lamp has a touch sensor bound (mesh_glue.h, from lamp power's toggle trigger): a
    /// touch confirms a held invite (HELLO_TOUCH).
    touch: bool,
    // ---- topics (mesh_topic.rs, docs/design/mesh-messaging.md) ----
    /// The topic state: its own allocation, made on first use (not in this block).
    pub(crate) topics: mesh_topic::TopicSlot,
    /// The node and lamp sets (groups) last told to the player's scenes (scene_ffi.rs), as
    /// an FNV-1a; 0 = never told.
    scene_member: u32,
}

/// Bytes of the provisioner token (D-324).
pub const OWNER_TOKEN_LEN: usize = 16;
/// The persisted record: the crate's state, then a flag and the provisioner token.
const RECORD_LEN: usize = STATE_LEN + 1 + OWNER_TOKEN_LEN;

/// 16 random bytes from the C6's RNG (a provisioner token).
pub(crate) fn random_token() -> [u8; OWNER_TOKEN_LEN] {
    let mut t = [0u8; OWNER_TOKEN_LEN];
    EspRng.fill(&mut t);
    t
}

impl Mesh {
    fn log(&mut self, args: core::fmt::Arguments<'_>) {
        let mut w = Buf { b: &mut self.log[..], n: self.log_len };
        if w.write_fmt(args).is_ok() && w.write_str("\n").is_ok() {
            self.log_len = w.n;
        }
    }
}

/// A `core::fmt` sink over a byte buffer (truncates instead of failing mid-line).
struct Buf<'a> {
    b: &'a mut [u8],
    n: usize,
}
impl Write for Buf<'_> {
    fn write_str(&mut self, s: &str) -> core::fmt::Result {
        let room = self.b.len().saturating_sub(self.n);
        if s.len() > room {
            return Err(core::fmt::Error);
        }
        self.b[self.n..self.n + s.len()].copy_from_slice(s.as_bytes());
        self.n += s.len();
        Ok(())
    }
}

const ALIGN: usize = core::mem::align_of::<Mesh>();

/// Bytes the transport allocates for the mesh (the state plus alignment slack).
#[no_mangle]
pub extern "C" fn ns_mesh_size() -> u32 {
    (core::mem::size_of::<Mesh>() + ALIGN) as u32
}

/// [`ns_mesh_size`] as data in the image, for the boot-heap gate's MESH ON check
/// (tests/test_boot_heap_budget.py reads it from the ELF: MESH ON's block at 580+580).
#[no_mangle]
#[used]
pub static NS_MESH_SIZE_BYTES: u32 = (core::mem::size_of::<Mesh>() + ALIGN) as u32;

/// The most MESH ON's block may be on the riscv32 players: `ns_mesh_size()` rounded to 16
/// (mesh_glue.h's block_len), without the tick stack. The block is the allocation a re-form
/// fails on: after MESH OFF it must come fresh from a fragmented heap. The limit is a policy,
/// not the current size: block + tick stack must fit the hole MESH ON met in the mesh_invite
/// failure of train 1224-336 (largest free block 56,308 B) with `BLOCK_MARGIN` to spare, so a
/// PR that adds a few bytes does not break a train, and one that spends the margin does.
/// State the mesh does not need all the time is an allocation of its own (mesh_heap.rs
/// `HeapBox`), as the topic state is (mesh_topic.rs `TopicSlot`).
/// Ledger of the measured block (record a PR that grows it by 64 B or more here):
/// - 40,496: main 7b3667ef (#1619) with the topic state (1,968 B) on its own allocation, only
///   on a lamp that uses topics (ns_mesh_size 40,488). #1543 had put the state in the block
///   (42,448: 476 B over 1224-336's hole). Room under the limit: 452 B.
/// - 40,736: the gateway's control resend (#955: one 192 B slot holding the latest awaited
///   command, stack.rs `RESENDS`). Room under the limit: 212 B.
/// - 40,752: that slot also keeps the members it seals anew (1225-424: listed before their
///   session handshake; stack.rs `RESEND_LATE`, their sequence and ids: Option<Resend> 224 to
///   240 B on riscv32). Room under the limit: 196 B.
/// - 40,760: main 767501c0 after #1568 (+8 B there, under the 64 B rule, not recorded then).
///   Room under the limit: 188 B.
/// - (limit) 40,852: the whole allocation sized to a heap class start, with the tick's mutex in
///   it (mesh_block_class.h; the 96 B lock was its own allocation). Room under it: 92 B, 76 B
///   after #1200 (40,776, +16 B, under the 64 B rule).
/// - 40,504: main 45952ee9 with the tick scratch sized to its need (`SCRATCH_NEED`, 715 B;
///   720 B, was 1,024 B), -304 B of scratch (ns_mesh_size on the meshdev image). Room under
///   the limit: 348 B, for mesh-only members (#1217, +32 B), invite retries (~40 B) and member
///   updates (#1221, ~120 B).
/// - 40,552: mesh-only members (camp, #1217) on train 1227-501 (main with #1823, #1863's
///   720 B scratch and #1898), ns_mesh_size on the meshdev image. Camp's state is packed to
///   32 B (its two Option<i64> as sentinels, a u8 sweep index, u16 counters) rather than the
///   1 KB event log moving to its own allocation: that took 1,040 B more free heap to listen,
///   and a 480-LED lamp that resumes never resumed (rig-5, 12-26). Room under the limit: 300 B,
///   for invite retries (~40 B), member updates (#1221, ~120 B) and the control resend's
///   second slot (~136 B).
/// - 40,480: the stack's seven optional deadlines kept as i64 with i64::MIN for none (stack.rs
///   `OptUs`: 8 B, not 16 B, each) and the catch-up and renewal tuples packed the same way:
///   -72 B. Room under the limit: 372 B.
/// - 39,592: the test receive counters (MESH TESTRX, 888 B) on their own allocation, made by
///   MESH TESTRESET and freed at MESH OFF (`TestRxs`): -888 B. Room under the limit: 1,260 B,
///   kept as margin (not to be filled on purpose).
/// - 39,560: when mesh time is confirmed, and which side gives way (`Dissent`, two flags and the
///   step's size in `MeshTime`; two marks in `WallMesh`): +40 B. Late time beacons over Bluetooth
///   (the wait for their arrival, the link's interval, three counters): +40 B. Each peer's receive
///   times without padding and its latency in 32 bits: -112 B. The same heap class.
/// - 39,608: what the user decided about the time and the zone, here and in the record in force
///   (`WallMesh`): +48 B. The same heap class.
/// - 38,588: the 1 KB event log on its own allocation (made at create, freed at MESH OFF):
///   -1,020 B. The whole allocation (block + tick stack + mutex) drops one heap class, 54,272
///   to 53,248: MESH ON asks for a 53,236-byte block, not 54,260. Main had failed MESH ON at
///   580+580 on a C6 (largest block 53,236 after ~2 KB of new statics: #1543, #1571, #1200).
///   The class saved pays for the log (net +32 B of heap once on, against 1,024 B less hole
///   needed).
#[cfg(target_arch = "riscv32")]
const BLOCK_HOLE: usize = 56_308;
/// Kept free in that hole: the largest block moves by a few hundred bytes between runs. One
/// heap size class (mesh_block_class.h): the hole serves requests up to 56,308 B (a 56,320-byte
/// class start less poisoning's 12), and the whole allocation, sized to a class start, may be
/// one class less: 55,296 heap bytes.
#[cfg(target_arch = "riscv32")]
const BLOCK_MARGIN: usize = 1_024;
/// mesh_glue.h kTickStack on a player (the front end's is 15 KiB, with its own heap).
#[cfg(target_arch = "riscv32")]
const TICK_STACK: usize = 14 * 1024;
/// The tick's mutex in the block (mesh_block_class.h kLockAllowance) and what the heap adds
/// to an allocation (heap poisoning: 12 B).
#[cfg(target_arch = "riscv32")]
const LOCK_AND_HEAP: usize = 96 + 12;
#[cfg(target_arch = "riscv32")]
const BLOCK_MAX: usize = BLOCK_HOLE + 12 - BLOCK_MARGIN - LOCK_AND_HEAP - TICK_STACK; // 40,852
#[cfg(target_arch = "riscv32")]
const _: () = assert!(
    (core::mem::size_of::<Mesh>() + ALIGN + 15) & !15 <= BLOCK_MAX,
    "MESH ON's block + tick stack no longer fits the re-form hole with BLOCK_MARGIN: see BLOCK_MAX"
);

/// The largest single piece of heap MESH ON may ask for: block + tick stack + mutex, sized to
/// a heap class start (mesh_glue.h alloc_len). The classes are 1,024 B apart here, so the
/// first byte past this one costs 1,024 B, and MESH ON needs a hole that much bigger.
///
/// The build fails above it. To get back under it, shrink the mesh state, or move a part of it
/// to an allocation of its own that MESH ON makes too (that shrinks this piece, not the total;
/// what the mesh needs to work is never first allocated in use). Lower this number when the
/// piece gets smaller. RAISING IT NEEDS A MEASURED REASON IN THE PR TEXT: the lowest free heap
/// and the largest free block with the mesh on at 580+580 LEDs, on a C6.
/// mesh_block_budget_test prints the bytes left and checks the sum against the C++ side.
#[cfg(any(target_arch = "riscv32", test))]
const BLOCK_PIECE: usize = 53_236;
/// The largest `ns_mesh_size()` that fits in a piece of `piece` bytes: the tick stack and the
/// mutex's allowance off, down to block_len's 16 B.
#[cfg(any(target_arch = "riscv32", test))]
const fn state_max(piece: usize) -> usize {
    (piece - 14 * 1024 - 96) & !15
}
/// `over` as text, for the build error (a const panic can't format a number).
#[cfg(any(target_arch = "riscv32", test))]
const fn over_text(mut over: usize) -> [u8; 59] {
    let mut t = *b"the mesh state is 000000 B over its budget: see BLOCK_PIECE";
    let mut i = 24;
    while i > 18 {
        i -= 1;
        t[i] = b'0' + (over % 10) as u8;
        over /= 10;
    }
    t
}
#[cfg(any(target_arch = "riscv32", test))]
const fn check_state(size: usize) {
    if size > state_max(BLOCK_PIECE) {
        let t = over_text(size - state_max(BLOCK_PIECE));
        match core::str::from_utf8(&t) {
            Ok(s) => panic!("{}", s),
            Err(_) => panic!("the mesh state is over its budget: see BLOCK_PIECE"),
        }
    }
}
#[cfg(target_arch = "riscv32")]
const _: () = check_state(core::mem::size_of::<Mesh>() + ALIGN);

/// The BLE leg's own allocation (small: any hole serves it), made when the mesh is built.
unsafe fn alloc_leg() -> Option<&'static mut BleLeg> {
    let p = heap_caps_aligned_alloc(core::mem::align_of::<BleLeg>(), core::mem::size_of::<BleLeg>(), CAPS_INTERNAL) as *mut BleLeg;
    if p.is_null() {
        return None;
    }
    p.write(BleLeg::new());
    Some(&mut *p)
}

/// A link came up: lend the leg its ring (~1.3 KB, freed when the link goes down). False if
/// the heap has none: the caller closes the link.
pub(crate) unsafe fn lend_link_mem(b: &mut BleLeg) -> bool {
    if b.has_mem() {
        return true;
    }
    let p = heap_caps_aligned_alloc(core::mem::align_of::<LinkMem>(), core::mem::size_of::<LinkMem>(), CAPS_INTERNAL) as *mut LinkMem;
    if p.is_null() {
        return false;
    }
    p.write(LinkMem::new());
    b.lend(&mut *p);
    true
}

/// The link is down: free its ring.
pub(crate) unsafe fn free_link_mem(b: &mut BleLeg) {
    if let Some(m) = b.reclaim() {
        heap_caps_free(m as *mut LinkMem as *mut u8);
    }
}

/// Build the mesh in `block` (`ns_mesh_size()` bytes, any alignment) for this node's `mac`
/// on channel `channel`; `counter_mark` is the persisted frame-counter mark (0 if none).
/// Returns the mesh, or null. Built in place, field by field, it needs ~10 KB of stack
/// (above loopTask's headroom): the transport runs it on the tick's stack in the same
/// block, which is idle until the first tick.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_create(block: *mut u8, len: u32, mac: *const u8, channel: u8, counter_mark: u64, now_us: i64) -> *mut Mesh {
    if block.is_null() || (len as usize) < core::mem::size_of::<Mesh>() + ALIGN {
        return core::ptr::null_mut();
    }
    // The event log first (small: any hole serves it); dropped if a later step refuses.
    let Some(log) = HeapBox::<[u8; LOG]>::zeroed() else {
        return core::ptr::null_mut();
    };
    let off = block.align_offset(ALIGN);
    let p = block.add(off) as *mut Mesh;
    let mac = *(mac as *const [u8; 6]);
    let me = wifi_p2p::node_id_from_mac(&mac);
    // In place, field by field: by value, `Mesh` + `MeshStack::new` + `NetOf::new` took ~53 KB
    // of stack temporaries (mesh_smoke r2/r3 overflowed 40 / 30 KB create stacks).
    if !build_stack(core::ptr::addr_of_mut!((*p).stack), me, mac, channel, counter_mark) {
        return core::ptr::null_mut();
    }
    if (*p).stack.scratch_len() > SCRATCH {
        core::ptr::drop_in_place(core::ptr::addr_of_mut!((*p).stack));
        return core::ptr::null_mut();
    }
    if let Some(n) = kept_nonces(me) {
        (*p).stack.disco.nonces = n;
    }
    resume_counter(p, counter_mark);
    use core::ptr::addr_of_mut as f;
    put(f!((*p).radio), || Mac { pwr: 0x14, air_cut: false, cut_done: None });
    put(f!((*p).rule), ChannelRule::default);
    f!((*p).scratch).write_bytes(0, 1);
    f!((*p).rxv).write_bytes(0, 1);
    put(f!((*p).block), || block);
    put(f!((*p).on_us), || now_us);
    put(f!((*p).provisioned_us), || None);
    put(f!((*p).member_us), || None);
    put(f!((*p).paused_us), || 0);
    put(f!((*p).pause_since), || None);
    put(f!((*p).last_tick_us), || 0);
    put(f!((*p).tick_max_us), || 0);
    put(f!((*p).tick_n), || 0);
    put(f!((*p).test), TestJob::default);
    put(f!((*p).test_rx), || None);
    put(f!((*p).controls), || 0);
    put(f!((*p).packets), || 0);
    put(f!((*p).counter_writes), || 0);
    put(f!((*p).counter_fail), || 0);
    put(f!((*p).camp_reported), || 0);
    put(f!((*p).camp_ch), || 0);
    f!((*p).log).write(log);
    put(f!((*p).log_len), || 0);
    put(f!((*p).aux), || [0; 2]);
    put(f!((*p).staged), || (0, 0, 0));
    put(f!((*p).ap_bssid), || [0; 6]);
    put(f!((*p).ap_last_s), || 0);
    put(f!((*p).tsf_mode), || 0);
    put(f!((*p).tb_mine), || None);
    put(f!((*p).tb_gen), || None);
    put(f!((*p).tb_next_us), || 0);
    put(f!((*p).tb_writes), || 0);
    put(f!((*p).tb_busy), || 0);
    put(f!((*p).tb_originated), || 0);
    put(f!((*p).tb_align), || false);
    put(f!((*p).tstat_next_us), || 0);
    put(f!((*p).last_state), || SyncState::Unsynced);
    put(f!((*p).last_report), || SyncReport::Unsynced);
    put(f!((*p).wall_linked), || false);
    put(f!((*p).wall_seen), || (0, 0));
    put(f!((*p).wall_sent_seen), || 0);
    put(f!((*p).wall_offers), || 0);
    mesh_gw::Gw::init_in(f!((*p).gw));
    put(f!((*p).gw_local_op), || 0);
    put(f!((*p).tb_app), || None);
    put(f!((*p).tb_refused), || 0);
    f!((*p).xfer).write_bytes(0, 1);
    put(f!((*p).conns), || 0);
    put(f!((*p).status_us), || i64::MIN / 2);
    put(f!((*p).dirty), || false);
    put(f!((*p).persist), || false);
    put(f!((*p).want_off), || false);
    put(f!((*p).crypto_us_max), || 0);
    put(f!((*p).crypto_us_last), || 0);
    put(f!((*p).owner_token), || None);
    put(f!((*p).way_out_until_us), || 0);
    put(f!((*p).way_out_conn), || NO_CONN);
    put(f!((*p).way_out_turn_us), || 0);
    put(f!((*p).way_out_used), || 0);
    put(f!((*p).blobs), mesh_blob::Slots::new);
    put(f!((*p).bs), mesh_blob::BlobState::new);
    put(f!((*p).disc_scan), || 0);
    put(f!((*p).disc_scan_cap), || u16::MAX);
    put(f!((*p).touch), || false);
    put(f!((*p).topics), mesh_topic::TopicSlot::default);
    put(f!((*p).scene_member), || 0);
    // The pairing window (design §6.4) runs from power-on: now_us is uptime.
    (*p).stack.invite_rx.window_until_us = splanc_mesh::invite::PAIRING_WINDOW_US;
    p
}

extern "C" {
    // scene_ffi.rs (relay_main.cpp: a no-op): this member's node and lamp sets.
    fn lm_scene_set_member(node: u16, groups: *const u8, n: usize);
}

/// Tell the player's scenes (scene_ffi.rs) this member's node and lamp sets when they change:
/// a scene entry names a member by either.
#[inline(never)]
fn scene_member(m: &mut Mesh) {
    let me = if m.stack.membership.is_member() { m.stack.me() } else { 0 };
    let g = m.stack.membership.groups();
    let h = g.as_slice().iter().fold(0x811c_9dc5u32 ^ u32::from(me), |h, &x| (h ^ u32::from(x)).wrapping_mul(0x0100_0193)) | 1;
    if h != m.scene_member {
        m.scene_member = h;
        // SAFETY: the groups slice is valid for its length; loop task.
        unsafe { lm_scene_set_member(me, g.as_slice().as_ptr(), g.as_slice().len()) };
    }
}

/// The stack, built in place at `dst` (`MeshStack::init_in_with`: the backhaul and the
/// device key are built in their slots too, and no field is a by-value copy on the stack).
#[inline(never)]
unsafe fn build_stack(dst: *mut Stack, me: NodeId, mac: [u8; 6], channel: u8, counter_mark: u64) -> bool {
    let cfg = StackConfig { counter_mark, ..StackConfig::default() };
    let Some(leg) = alloc_leg() else { return false };
    let leg_p: *mut BleLeg = leg;
    let mut leg = Some(leg);
    let ok = MeshStack::init_in_with(dst, me, mac, |p| put_backhaul(p, mac, channel, leg.take().unwrap()), |p| put_devkey(p, &mac), EspRng, cfg).is_ok();
    if !ok {
        heap_caps_free(leg_p as *mut u8);
    }
    ok
}

/// `f()` into `dst` from a frame of its own (see `splanc_mesh::stack`'s `put`): the stack a
/// field-by-field build needs is its largest field's.
#[inline(never)]
unsafe fn put<T>(dst: *mut T, f: impl FnOnce() -> T) {
    dst.write(f())
}

#[inline(never)]
unsafe fn put_backhaul(p: *mut WithBle<WithIp, &'static mut BleLeg>, mac: [u8; 6], channel: u8, leg: &'static mut BleLeg) {
    // Each part in its own frame (no by-value backhaul on the stack).
    let ip = core::ptr::addr_of_mut!((*p).inner);
    put(core::ptr::addr_of_mut!((*ip).air), || WifiP2p::new(P2pConfig::new(mac), channel));
    put(core::ptr::addr_of_mut!((*ip).ip), IpLeg::new);
    put(core::ptr::addr_of_mut!((*p).ble), || leg);
}

/// The netstack's UDP send, for the IP leg's flush.
struct NetIp;
impl IpLink for NetIp {
    fn send(&mut self, to: &IpAddr, l2: Option<&[u8; 6]>, d: &[u8]) -> bool {
        let l2p = l2.map_or(core::ptr::null(), |m| m.as_ptr());
        unsafe { lm_mesh_ip_send(to.ip.as_ptr(), to.port, l2p, d.as_ptr(), d.len() as u32) != 0 }
    }
}

/// A UDP datagram to the mesh port (`splanc_mesh::ip_leg::PORT`) from `ip:port` (`l2`: its
/// link source, or null), on the transport's RX path. 1 if the mesh took it.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ip_rx(m: *mut Mesh, ip: *const u8, port: u16, l2: *const u8, data: *const u8, len: u32, now_us: i64) -> u32 {
    let m = &mut *m;
    let from = IpAddr { ip: *(ip as *const [u8; 4]), port };
    let l2 = (!l2.is_null()).then(|| *(l2 as *const [u8; 6]));
    let d = core::slice::from_raw_parts(data, len as usize);
    let peers = m.stack.node.backhaul.ip.stats.peers_added;
    let ok = m.stack.node.backhaul.on_ip(now_us, from, l2, d);
    if m.stack.node.backhaul.ip.stats.peers_added != peers {
        let a = from.ip;
        m.log(format_args!("[mesh] ip peer {}.{}.{}.{}:{} joined the IP leg", a[0], a[1], a[2], a[3], port));
    }
    ok as u32
}

/// Send what the last tick queued for IP members (after the tick, on loopTask's stack).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_ip_flush(m: *mut Mesh, now_us: i64) -> u32 {
    let m = &mut *m;
    if m.stack.node.backhaul.ip.tx_pending() == 0 {
        return 0;
    }
    m.stack.node.backhaul.flush(now_us, &mut NetIp) as u32
}

#[inline(never)]
unsafe fn put_devkey(p: *mut DevKey, mac: &[u8; 6]) {
    p.write(DevKey::load(mac));
}

/// The persisted mesh state (`/lfs/mesh.bin`, `len` bytes) at `MESH ON` (M7): the device is
/// provisioned as before and searches for its mesh. 1 if it was valid.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_restore(m: *mut Mesh, state: *const u8, len: u32, now_us: i64) -> u32 {
    let m = &mut *m;
    let b = core::slice::from_raw_parts(state, len as usize);
    // A record with the provisioner token (D-324), or a bare state (written before it).
    let (b, tok) = match b.len() {
        RECORD_LEN => (&b[..STATE_LEN], (b[STATE_LEN] == 1).then(|| b[STATE_LEN + 1..].try_into().unwrap_or([0; OWNER_TOKEN_LEN]))),
        _ => (b, None),
    };
    let Some(s) = MeshState::decode(b) else {
        m.log(format_args!("[mesh] stored state unusable ({len} B): not restored"));
        return 0;
    };
    // A mesh key: the counter starts at the mark in flash (KeptCounter).
    m.stack.node.guard.counter().restart();
    m.stack.restore(now_us, s);
    m.provisioned_us = Some(now_us);
    m.persist = true;
    m.owner_token = tok;
    let me = m.stack.me();
    m.log(format_args!(
        "[mesh] restored id={me:04x} mesh_id={:08x} epoch={} mode={} admin_key={} site_secret={} revoked={} groups={}",
        s.mesh_id,
        s.epoch,
        mode_name(s.mode),
        s.admin_key.is_some() as u8,
        s.site_secret.is_some() as u8,
        s.revoked.len(),
        s.groups.len()
    ));
    1
}

/// The mesh state to persist, if it changed (call after each pass, on loopTask): -1 = erase
/// the stored state, 0 = nothing to do, n = write `out[..n]` (`cap` >= [`ns_mesh_state_len`]).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_persist(m: *mut Mesh, out: *mut u8, cap: u32) -> i32 {
    let m = &mut *m;
    if !m.dirty {
        return 0;
    }
    m.dirty = false;
    if !m.persist {
        return 0;
    }
    let out = core::slice::from_raw_parts_mut(out, cap as usize);
    match m.stack.membership.state {
        None => {
            m.owner_token = None;
            -1
        }
        Some(_) if out.len() < RECORD_LEN => 0,
        Some(s) => {
            if s.encode_into(&mut out[..STATE_LEN]) != STATE_LEN {
                return 0;
            }
            out[STATE_LEN] = m.owner_token.is_some() as u8;
            out[STATE_LEN + 1..RECORD_LEN].copy_from_slice(&m.owner_token.unwrap_or([0; OWNER_TOKEN_LEN]));
            RECORD_LEN as i32
        }
    }
}

/// Bytes of the persisted state.
#[no_mangle]
pub extern "C" fn ns_mesh_state_len() -> u32 {
    RECORD_LEN as u32
}

/// One session crypto job (a grant's ECDSA verify plus an ECDH, or a member Ack's ECDH),
/// if any is waiting. The transport calls it after the tick on the tick's stack: never on
/// the render task, never per command (design §7.9). 1 if it ran one.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_crypto(m: *mut Mesh, now_us: i64) -> u32 {
    let m = &mut *m;
    if !m.stack.crypto_pending() {
        return 0;
    }
    let t0 = esp_timer_get_time();
    let ran = m.stack.run_crypto(now_us);
    let dt = (esp_timer_get_time() - t0).clamp(0, u32::MAX as i64) as u32;
    if ran {
        m.crypto_us_last = dt;
        m.crypto_us_max = m.crypto_us_max.max(dt);
        let n = m.stack.crypto_jobs;
        m.log(format_args!("[mesh] crypto job={n} us={dt}"));
    }
    ran as u32
}

#[no_mangle]
pub unsafe extern "C" fn ns_mesh_crypto_staged(m: *mut Mesh) {
    let t = (*m).staged.0;
    ns_mesh_crypto(m, t);
}

pub(crate) fn mode_name(m: Mode) -> &'static str {
    match m {
        Mode::Open => "open",
        Mode::Closed => "closed",
        Mode::Locked => "locked",
    }
}

/// The raw block the mesh was built in (the transport keeps the tick stack after it).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_block(m: *mut Mesh) -> *mut u8 {
    (*m).block
}

/// Two words the transport keeps in the block (its mutex for the tick stack).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_aux(m: *mut Mesh) -> *mut usize {
    (*m).aux.as_mut_ptr()
}

/// Stage [`ns_mesh_tick`]'s arguments; [`ns_mesh_tick_staged`] runs it (the transport calls
/// that on the tick stack, which takes no arguments).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_stage(m: *mut Mesh, now_us: i64, radio_ch: u8, ap_ch: u8) {
    (*m).staged = (now_us, radio_ch, ap_ch);
}

#[no_mangle]
pub unsafe extern "C" fn ns_mesh_tick_staged(m: *mut Mesh) {
    let (t, r, a) = (*m).staged;
    ns_mesh_tick(m, t, r, a);
}

/// The discovery nonces a destroyed mesh block gave out (with its node id), for the next
/// block to honour: leaving a mesh (`MESH LEAVE`, the app's leave) restarts the block, and
/// the Nearby lists may still offer the nonce of the lamp's hello from before it joined.
/// They rotate every minute and the last four are honoured, as within one block; a reboot
/// (RAM lost) starts afresh.
/// A few slots, by node id: a device has one; host tests run several meshes at once.
type KeptNonces = [Option<(splanc_mesh::NodeId, splanc_mesh::discovery::Nonces)>; 4];
#[cfg(not(test))]
static mut KEPT_NONCES: KeptNonces = [None; 4];

/// The frame counter's mark that couldn't be written (a full storage), tried again when
/// there is room. Beside the mesh block, whose size decides whether MESH ON fits.
static mut MARK_RETRY: splanc_mesh::envelope::MarkRetry = splanc_mesh::envelope::MarkRetry::NONE;

/// The storage has room again (saved looks were removed): try a failed mark once more.
///
/// # Safety
/// The loop task only, as the tick.
#[no_mangle]
pub unsafe extern "C" fn lm_mesh_counter_retry() {
    (*core::ptr::addr_of_mut!(MARK_RETRY)).room();
}

#[cfg(not(test))]
unsafe fn with_kept<R>(f: impl FnOnce(&mut KeptNonces) -> R) -> R {
    f(&mut *core::ptr::addr_of_mut!(KEPT_NONCES))
}

// Host tests run in parallel: one table per test thread (a shared one raced, and a full
// one evicted another test's slot between its MESH OFF and MESH ON).
#[cfg(test)]
std::thread_local! {
    static KEPT_NONCES: core::cell::RefCell<KeptNonces> = const { core::cell::RefCell::new([None; 4]) };
}

#[cfg(test)]
unsafe fn with_kept<R>(f: impl FnOnce(&mut KeptNonces) -> R) -> R {
    KEPT_NONCES.with(|k| f(&mut k.borrow_mut()))
}

unsafe fn keep_nonces(id: splanc_mesh::NodeId, n: splanc_mesh::discovery::Nonces) {
    with_kept(|k| {
        let i = k.iter().position(|s| s.is_none_or(|(x, _)| x == id)).unwrap_or(0);
        k[i] = Some((id, n));
    })
}

unsafe fn kept_nonces(id: splanc_mesh::NodeId) -> Option<splanc_mesh::discovery::Nonces> {
    with_kept(|k| k.iter_mut().find(|s| s.is_some_and(|(x, _)| x == id)).and_then(|s| s.take()).map(|(_, n)| n))
}

/// What is left of the frame counter's reserved block when a mesh that only listened (in no
/// mesh since it was made) is destroyed: discovery pauses for each phone that sets the lamp
/// up, and the next block goes on from here instead of saving a new mark each time (#2241).
/// 16 B of static RAM. A mesh that had a key keeps nothing: the next one starts at the mark
/// in flash, as after a restart (RAM lost).
#[derive(Clone, Copy)]
struct KeptCounter {
    mark: u64,
    left: u32,
    id: splanc_mesh::NodeId,
}
const NO_COUNTER: KeptCounter = KeptCounter { mark: 0, left: 0, id: 0 };
#[cfg(not(test))]
static mut KEPT_COUNTER: KeptCounter = NO_COUNTER;
#[cfg(not(test))]
unsafe fn swap_counter(k: KeptCounter) -> KeptCounter {
    core::ptr::replace(core::ptr::addr_of_mut!(KEPT_COUNTER), k)
}
#[cfg(test)]
std::thread_local! {
    static KEPT_COUNTER: core::cell::Cell<KeptCounter> = const { core::cell::Cell::new(NO_COUNTER) };
}
#[cfg(test)]
unsafe fn swap_counter(k: KeptCounter) -> KeptCounter {
    KEPT_COUNTER.with(|c| c.replace(k))
}

#[inline(never)]
unsafe fn keep_counter(m: &mut Mesh) {
    let id = m.stack.me();
    let never_in_a_mesh = m.stack.membership.state.is_none() && m.provisioned_us.is_none() && m.member_us.is_none();
    let g = &mut m.stack.node.guard;
    let k = if never_in_a_mesh && g.stats.sealed == 0 {
        KeptCounter { mark: g.current_counter() + g.counter().left() as u64, left: g.counter().left(), id }
    } else {
        NO_COUNTER
    };
    swap_counter(k);
}

/// Go on where the last mesh of this boot stopped, if flash still holds its mark. Taken once.
#[inline(never)]
unsafe fn resume_counter(m: *mut Mesh, mark: u64) {
    let k = swap_counter(NO_COUNTER);
    let s = &mut (*m).stack;
    if k.left > 0 && k.mark == mark && k.id == s.me() {
        s.node.guard.counter().resume(k.left);
    }
}

/// The raw block to free after [`ns_mesh_destroy`].
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_destroy(m: *mut Mesh) -> *mut u8 {
    if m.is_null() {
        return core::ptr::null_mut();
    }
    keep_nonces((*m).stack.me(), (*m).stack.disco.nonces);
    keep_counter(&mut *m);
    let b = (*m).block;
    if (*m).wall_linked {
        lm_clock_mesh_clear();
    }
    // No mesh topics any more: their ages read "none" (the uniforms hold their last values).
    mesh_topic::forget();
    // The transport took back any staged frame first (lm_fx_stage_cancel).
    (*m).blobs.free_all();
    range_enable(&mut *m, false);
    // The BLE leg's allocations: the link's ring (if a link was up), then the leg.
    let leg: *mut BleLeg = &mut *(*m).stack.node.backhaul.ble;
    (*leg).link_down(0);
    free_link_mem(&mut *leg);
    core::ptr::drop_in_place(m);
    heap_caps_free(leg as *mut u8);
    b
}

/// 1 if `mac` is a lamp proven in this mesh on the air (it sealed frames under our key, wifi_p2p
/// `knows`): the dev console's WIFI SPOOF sends only to these, so never to another test's lamp
/// or a neighbour's device (HITL ap_drop, #1793).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_knows_mac(m: *const Mesh, mac: *const u8) -> u32 {
    if m.is_null() || mac.is_null() {
        return 0;
    }
    let mac = &*(mac as *const [u8; 6]);
    (*m).stack.node.backhaul.air.knows(mac) as u32
}

/// The 92-byte buffer the transport reaps RX vectors into while the mesh is on.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_rxv(m: *mut Mesh) -> *mut u8 {
    (*m).rxv.as_mut_ptr()
}

/// A reaped frame, before the STA path: 0 = not Splanc (the STA path's), 1 = a mesh frame
/// (taken), 2 = a Splanc frame of another kind (diagnostics; the caller's).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_rx(m: *mut Mesh, frame: *const u8, len: u32, have_rxv: u32, reap_us: i64) -> u32 {
    let m = &mut *m;
    let f = core::slice::from_raw_parts(frame, len as usize);
    let rxv = if have_rxv != 0 { Some(&m.rxv[..]) } else { None };
    if m.radio.air_cut && ledmapper_netstack::p2p::parse(f).is_some_and(|p| p.kind == ledmapper_netstack::p2p::KIND_MESH_V1) {
        return 1; // `MESH AIR off`: unheard
    }
    match m.stack.node.backhaul.on_frame(reap_us, f, rxv) {
        RxVerdict::NotSplanc => {
            if have_rxv != 0 {
                ap_beacon(m, f, reap_us);
            }
            0
        }
        RxVerdict::Taken => 1,
        RxVerdict::OtherKind(_) => 2,
    }
}

/// Our AP's beacon (the HITL's common reference, M4): once per AP-TSF second, log the AP's
/// TSF, the beacon's arrival on our clock (the same RX-vector mapping mesh time uses) and
/// mesh time then. Every member hears the same beacon at the same instant (± propagation),
/// so comparing these lines across members measures mesh-time agreement directly.
fn ap_beacon(m: &mut Mesh, f: &[u8], reap_us: i64) {
    // Beacon: FC 0x80, BSSID at 16..22, the TSF at 24..32 (little-endian).
    if f.len() < 32 || f[0] != 0x80 || f[16..22] != m.ap_bssid || m.ap_bssid == [0; 6] {
        return;
    }
    let Some(v) = ledmapper_netstack::p2p::RxVector::decode(&m.rxv) else { return };
    let tsf = u64::from_le_bytes([f[24], f[25], f[26], f[27], f[28], f[29], f[30], f[31]]);
    let s = tsf / 1_000_000;
    if s == m.ap_last_s {
        return;
    }
    m.ap_last_s = s;
    let rx = m.stack.node.backhaul.clock.map(reap_us, v.timestamp_us);
    let t = &m.stack.time;
    let st = t.state.name();
    let mesh = t.mesh_us(rx);
    m.log(format_args!("[mt] ap tsf={tsf} rx={rx} hw={} mesh={mesh} st={st} lag={}", v.timestamp_us, reap_us - rx));
}

/// A TSF reading for the RX-stamp mapping: `esp_before`, the TSF counter, `esp_after`.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_clock(m: *mut Mesh, esp_before: i64, tsf: u32, esp_after: i64) {
    (*m).stack.node.backhaul.clock.anchor(esp_before, tsf, esp_after);
}

/// The AP we are associated to (zero: none).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_set_ap(m: *mut Mesh, bssid: *const u8) {
    (*m).ap_bssid = *(bssid as *const [u8; 6]);
}

/// Mesh-only (design §18): where the camped radio belongs now, and a new home persisted.
fn camp_pass(m: &mut Mesh, now_us: i64) {
    let was = m.camp_ch;
    let sweeping = m.stack.camp.sweeping();
    let before = m.stack.camp.stats;
    let Some(step) = m.stack.camp_step(now_us, m.pause_since.is_none()) else {
        if was != 0 {
            m.camp_ch = 0;
            m.log(format_args!("[mesh] camp: off"));
        }
        return;
    };
    m.camp_ch = step.channel;
    if let Some(h) = step.home {
        m.dirty = true;
        let st = m.stack.camp.stats;
        m.log(format_args!("[mesh] camp: home ch {h} ({}; sweeps={} found={} followed={})", if sweeping { "found by sweep" } else if st.scouted != before.scouted { "found by a look" } else { "followed the mesh" }, st.sweeps, st.found, st.followed));
    } else if m.stack.camp.stats.scouts != before.scouts {
        m.log(format_args!("[mesh] camp: no contact with a router: a look at ch {}", step.channel));
    } else if !sweeping && m.stack.camp.sweeping() {
        m.log(format_args!("[mesh] camp: no frame of the mesh for {} s: sweeping", splanc_mesh::camp::CAMP_LOST_US / 1_000_000));
    } else if was == 0 {
        let camps = m.stack.membership.state.is_some_and(|s| s.camp);
        let why = if camps { "mesh-only: no AP" } else { "no router: looking for the mesh" };
        m.log(format_args!("[mesh] camp: on ch {} ({why})", step.channel));
    }
}

/// Read a setting: 5 = the TSF read mode, 6 = mesh time synced (1/0), 7 = the mesh wants
/// to be turned off (it left, or was ejected; M7), 8 = session crypto is waiting; 12..15:
/// the incident ring's snapshot (role, neighbours, backhaul queue, BUSY refusals); 16 = the
/// camped radio's channel (mesh-only, §18); 20 = the same for a lamp that only has no router
/// for now (`ns_mesh_set(32)`), 0 when it isn't looking.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_get(m: *mut Mesh, what: u32) -> u32 {
    let m = &*m;
    match what {
        5 => m.tsf_mode as u32,
        6 => m.stack.time.synced() as u32,
        7 => m.want_off as u32,
        8 => m.stack.crypto_pending() as u32,
        9 => (m.dirty && m.persist) as u32,
        // Discovering: in no mesh and listening for an open one (or asking to join it).
        10 => m.stack.membership.discovering() as u32,
        // Holds a mesh state (provisioned, restored, or latched onto an open mesh).
        11 => m.stack.membership.state.is_some() as u32,
        // The incident ring's snapshot (firmware/player_app/incident_ring.h): the role
        // (1 listening, 2 member, 3 gateway), the neighbours heard, the backhaul frames
        // waiting, and the BUSY refusals the gateway / a member has answered (cumulative).
        12 => {
            if m.stack.gateway.is_some() {
                3
            } else if m.stack.membership.state.is_some() {
                2
            } else {
                1
            }
        }
        13 => m.stack.neighbours.iter().flatten().count() as u32,
        14 => m.stack.node.backhaul.air.tx_pending() as u32,
        15 => m.gw.stats.busy.wrapping_add(m.gw.stats.ctl_busy),
        // Mesh-only (§18): the channel the camped radio belongs on, 0 when not camping (the
        // stored home before the first tick, so a restored member never associates).
        16 => match m.stack.membership.state {
            Some(s) if s.camp => (if m.camp_ch != 0 { m.camp_ch } else { s.channel }) as u32,
            _ => 0,
        },
        // Link ranging is on (the transport settles RX-vector stamps then).
        17 => m.stack.node.backhaul.ranging.on() as u32,
        // Frames waiting for the radio or on it (lm_mesh::send_now pumps until there are none).
        18 => (m.stack.node.backhaul.air.tx_pending() + m.stack.node.backhaul.inflight() as usize) as u32,
        // The app sends this gateway accepted (cumulative): one more = a change is queued.
        19 => m.gw.stats.sends,
        20 => match m.stack.membership.state {
            Some(s) if !s.camp && m.stack.search => m.camp_ch as u32,
            _ => 0,
        },
        // The way out of an old mesh was opened and not used yet (it may have run out).
        21 => (m.way_out_until_us != 0) as u32,
        22 => m.way_out_used as u32,
        _ => 0,
    }
}

/// Originate a show epoch `delta_ms` after mesh-time now (console `MESH EPOCH`, tests);
/// `clear` != 0 clears it. 0 if mesh time is not synced yet.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_epoch(m: *mut Mesh, delta_ms: i64, clear: u32, now_us: i64) -> u32 {
    let m = &mut *m;
    if !m.stack.time.synced() {
        return 0;
    }
    let e = if clear != 0 { None } else { Some(m.stack.time.mesh_us(now_us) + delta_ms * 1000) };
    match m.stack.originate_epoch(EpochSource::Console, e) {
        Some(se) => {
            log_epoch(m, "originated", se);
            1
        }
        None => 0,
    }
}

fn log_epoch(m: &mut Mesh, what: &str, e: ShowEpoch) {
    match e.epoch_mesh_us {
        Some(x) => m.log(format_args!("[mt] epoch {what} gen={} origin={:04x} mesh={x}", e.gen, e.origin)),
        None => m.log(format_args!("[mt] epoch {what} gen={} origin={:04x} cleared", e.gen, e.origin)),
    }
}

/// Reconcile the player's time base with the mesh's show epoch (§6.3): a time base the app
/// set here originates a new generation; otherwise the time base is the epoch mapped onto
/// our clock (re-mapped as mesh time slews), and the queued apply_at changes move with it.
unsafe fn time_base(m: &mut Mesh, now_us: i64) {
    if now_us < m.tb_next_us || !m.stack.time.synced() {
        return;
    }
    m.tb_next_us = now_us + TB_EVERY_US;
    let mut cur = 0i64;
    let r = lm_mesh_tb(0, &mut cur, 0);
    if r < 0 {
        m.tb_busy += 1;
        m.tb_next_us = now_us + 2_000;
        return;
    }
    let player = (r == 1).then_some(cur);
    let off = m.stack.time.clock.offset_us;
    // The app changed it (or set one before the mesh had an epoch): a new generation, if
    // the connection it came from may start one (desk #79, `EPOCH_POLICY`). Otherwise the
    // time base goes back to the mesh's epoch below (members follow).
    let changed = match m.tb_mine {
        Some(mine) => mine != player,
        None => player.is_some() && m.stack.time.epoch.is_none(),
    };
    if changed {
        let by = m.tb_app.take();
        match by.and_then(|c| m.stack.originate_epoch(EpochSource::Connection(c), player.map(|ms| ms * 1000 + off))) {
            Some(e) => {
                m.tb_originated += 1;
                m.tb_mine = Some(player);
                m.tb_gen = Some((e.gen, e.origin));
                log_epoch(m, "originated", e);
            }
            None => {
                m.tb_refused += 1;
                let n = m.tb_refused;
                m.log(format_args!("[mt] epoch refused (not the gateway's session: conn={}) n={n}", by.map_or(-1, |c| c as i64)));
                if m.stack.time.epoch.is_none() {
                    // Nothing to follow yet: leave the app's time base alone.
                    m.tb_mine = Some(player);
                    return;
                }
            }
        }
    }
    let Some(e) = m.stack.time.epoch else { return };
    let want = e.epoch_mesh_us.map(|x| (x - off).div_euclid(1000) + i64::from((x - off).rem_euclid(1000) >= 500));
    let same_gen = m.tb_gen == Some((e.gen, e.origin));
    if want != player {
        let mut v = want.unwrap_or(0);
        // Same generation: mesh time moved (a slew or step), so the queued changes move by
        // the same amount and still land on their frames. A new generation re-bases.
        let shift = match (same_gen, want, player) {
            (true, Some(w), Some(p)) => w - p,
            _ => 0,
        };
        let r = if want.is_some() { lm_mesh_tb(1, &mut v, shift) } else { lm_mesh_tb(2, &mut v, 0) };
        if r < 0 {
            m.tb_busy += 1;
            m.tb_next_us = now_us + 2_000;
            return;
        }
        m.tb_writes += 1;
        if !same_gen {
            let (g, o) = (e.gen, e.origin);
            m.log(format_args!("[mt] timebase gen={g} origin={o:04x} local_ms={} shift={shift}", want.unwrap_or(-1)));
        }
    }
    m.tb_mine = Some(want);
    m.tb_gen = Some((e.gen, e.origin));
    let align = want.is_some();
    if align != m.tb_align {
        let mut a = align as i64;
        if lm_mesh_tb(3, &mut a, 0) >= 0 {
            m.tb_align = align;
        }
    }
}

/// The wall clock on mesh time (RTC PR-8), with the time base's cadence: the player's clock
/// to the stack (a gateway originates the record from it), the record in force back to the
/// player (members offer it; schedules map through it), and a log line per new record.
unsafe fn wall_clock(m: &mut Mesh, now_us: i64) {
    // What the user decided through another lamp comes first: until this lamp's clock has it,
    // its own time must not go out.
    let mut u = [0u32; 4];
    lm_clock_user_get(m.stack.me(), u.as_mut_ptr());
    let (ut, up) = (Decision::from_parts(u[0] as u8, u[1]), Decision::from_parts(u[2] as u8, u[3]));
    let (mt, mp, mz) = m.stack.wall.decided();
    let (time, place) = (mt.after(&ut).is_gt(), mp.after(&up).is_gt());
    if time || place {
        let map = m.stack.wall_map(now_us);
        if time && map.is_none() {
            return;
        }
        // (What isn't newer goes back as it came: it may be a count alone.)
        let (t, p) = (if time { [mt.by as u32, mt.stamp] } else { [u[0], u[1]] }, if place { [mp.by as u32, mp.stamp] } else { [u[2], u[3]] });
        let (wml, _, err) = map.unwrap_or_default();
        lm_clock_user_mesh([t[0], t[1], p[0], p[1]].as_ptr(), time, wml, err);
        if place {
            lm_clock_mesh_zone(mz.rule().as_ptr(), mz.rule().len() as u32, mz.name().as_ptr(), mz.name().len() as u32);
        }
        m.log(format_args!("[mt] clock set by the user on another lamp time={} zone={}", time as u8, place as u8));
    }
    let (mut unix, mut at, mut err, mut src) = (0i64, 0i64, 0i64, 0u8);
    let valid = lm_clock_wall_get(&mut unix, &mut at, &mut err, &mut src) != 0;
    let (mut rp, mut rl, mut np, mut nl) = (core::ptr::null(), 0u32, core::ptr::null(), 0u32);
    lm_clock_zone_get(&mut rp, &mut rl, &mut np, &mut nl);
    let zone = if rp.is_null() || np.is_null() {
        None
    } else {
        Zone::new(core::slice::from_raw_parts(rp, rl as usize), core::slice::from_raw_parts(np, nl as usize))
    };
    let local = valid.then_some(LocalWall { unix_us: unix, at_us: at, err_us: err, source: src });
    m.stack.set_local_wall(local, zone.unwrap_or(Zone::UTC));
    if ut.after(&mt).is_gt() || up.after(&mp).is_gt() {
        m.stack.wall.load(ut, up, zone.unwrap_or(Zone::UTC));
    }
    m.stack.wall_follow_pick(now_us);
    let sent = m.stack.wall.stats.sent;
    if sent != m.wall_sent_seen {
        m.wall_sent_seen = sent;
        if let Some(r) = m.stack.wall.rec {
            let (g, wmm, e, so) = (r.gen, r.wall_minus_mesh_us, r.err_us, r.source);
            m.log(format_args!("[mt] clock sent gen={g} wmm={wmm} err_us={e} src={so} n={sent}"));
        }
    }
    let Some((wml, wmm, err)) = m.stack.wall_map(now_us) else {
        if m.wall_linked {
            m.wall_linked = false;
            lm_clock_mesh_clear();
        }
        return;
    };
    let Some(r) = m.stack.wall.rec else { return };
    let own = m.stack.wall.own;
    let epoch = match (m.tb_align, m.stack.time.epoch) {
        (true, Some(e)) => e.epoch_mesh_us.unwrap_or(i64::MIN),
        _ => i64::MIN,
    };
    m.wall_linked = true;
    if lm_clock_mesh(wml, wmm, epoch, err, r.gen, r.origin, own) != 0 {
        m.wall_offers += 1;
    }
    if !own && m.wall_seen != (r.gen, r.origin) {
        let first = m.wall_seen.1 != r.origin || m.wall_seen.0.wrapping_add(1) != r.gen;
        m.wall_seen = (r.gen, r.origin);
        let z = r.zone;
        let changed = lm_clock_mesh_zone(z.rule().as_ptr(), z.rule().len() as u32, z.name().as_ptr(), z.name().len() as u32) != 0;
        // Every record would be a line every 30 s per member: the first from a sender, and
        // any that moved the zone, are logged (`MESH TIME` reports the rest).
        if first || changed {
            let (g, o, e, so) = (r.gen, r.origin, r.err_us, r.source);
            m.log(format_args!("[mt] clock taken gen={g} origin={o:04x} wmm={wmm} err_us={e} src={so} zone_changed={}", changed as u8));
        }
    }
}

/// Mesh-time log lines: state changes, steps, and a periodic status.
fn time_log(m: &mut Mesh, now_us: i64, adj_before: (u32, u32)) {
    let t = &m.stack.time;
    let (state, steps, epochs) = (t.state, t.stats.steps, t.stats.epochs);
    let rep = m.stack.time.report(now_us);
    if rep != m.last_report && state == m.last_state && (rep == SyncReport::Degraded || m.last_report == SyncReport::Degraded) {
        // Synced <-> degraded (the beacon state is unchanged): its own line for the device log.
        let q = m.stack.time.quality;
        m.log(format_args!("[mt] sync {} qerr={} src={}/{}", rep.name(), q.err_us, q.agree, q.sources));
    }
    m.last_report = rep;
    let t = &m.stack.time;
    if state != m.last_state {
        let off = t.clock.offset_us;
        let (j, f) = (t.stats.joined, t.stats.founded);
        m.last_state = state;
        m.log(format_args!("[mt] state {} off={off} joined={j} founded={f}", state.name()));
    }
    if steps != adj_before.0 {
        // Not `last_adjust`: a second update in the same pass has replaced it.
        if let Some((_, d)) = m.stack.time.last_step {
            m.log(format_args!("[mt] step {d} us"));
        }
    }
    if epochs != adj_before.1 {
        if let Some(e) = m.stack.time.epoch {
            log_epoch(m, "heard", e);
        }
    }
    if now_us >= m.tstat_next_us {
        m.tstat_next_us = now_us + TSTAT_EVERY_US;
        // A frame refused for its addresses since the last pass (wifi_p2p.rs `Refused`): a
        // new MAC claimed a live neighbour's id. At most one line per pass, with the total and
        // the RX vector's state bytes as read (#1793).
        if let Some(r) = m.stack.node.backhaul.last_refused.take() {
            let (st, mac, nb) = (m.stack.node.backhaul.stats, r.mac, m.stack.node.backhaul.neighbour(r.id).map(|n| n.mac));
            let have = nb.unwrap_or([0; 6]);
            m.log(format_args!(
                "[p2p] refused id={:04x} mac={:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x} have={:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x} rx_state={} rxend_state={} rssi={} mac_conflict={}",
                r.id, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], have[0], have[1], have[2], have[3], have[4], have[5],
                r.rx_state, r.rxend_state, r.rssi, st.rx_mac_conflict
            ));
        }
        let t = &m.stack.time;
        let est = t.last_est;
        let c = m.stack.node.backhaul.clock.stats;
        let conf = est.map_or("none", |e| match e.confidence {
            splanc_mesh::timesync::Confidence::High => "high",
            splanc_mesh::timesync::Confidence::Low => "low",
            splanc_mesh::timesync::Confidence::None => "none",
        });
        let (name, mesh, off, err, agree) = (t.state.name(), t.mesh_us(now_us), t.clock.offset_us, t.err_us, est.map_or(0, |e| e.agree));
        let (slewed, steps) = (t.stats.slewed_us, t.stats.steps);
        let peers = t.peers.iter().flatten().filter(|p| now_us - p.heard_us < 3_000_000).count();
        let (tw, tbz) = (m.tb_writes, m.tb_busy);
        // Against the peers only (#1424): the sync state as reported (with `degraded`), the
        // peers' time minus ours, the unfloored error, the peer spread and sources.
        let q = t.quality;
        let rep = t.report(now_us).name();
        m.log(format_args!(
            "[mt] st {name} now={now_us} mesh={mesh} off={off} err={err} agree={agree} conf={conf} slewed={slewed} steps={steps} peers={peers} hw={} floor={} lag={}..{} tsf_off={} drift_ppb={} jumps={} tb_writes={tw} tb_busy={tbz} rep={rep} qoff={} qerr={} spread={} src={}/{}",
            c.mapped_hw, c.mapped_floor, c.lag_min_us, c.lag_max_us, c.offset_us, c.drift_ppb, c.jumps,
            q.offset_us, q.err_us, q.spread_us, q.agree, q.sources,
        ));
    }
}

/// Stage one more pass right now, on the radio and AP channels of the last one, with its
/// slot due: what an app message just queued goes out in it. 0 (nothing staged) while a
/// background sweep has the radio elsewhere, or before the first pass.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_stage_now(m: *mut Mesh, now_us: i64) -> u32 {
    let m = &mut *m;
    if m.staged.1 == 0 {
        return 0;
    }
    m.staged.0 = now_us;
    m.stack.node.slot_now();
    1
}

/// Collect the in-flight frame's outcome without arming another (the STA path's wait in
/// `tx_pace_before`, so it never arms queue 0 under a mesh frame). 1 while still in flight.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_settle(m: *mut Mesh, now_us: i64) -> u32 {
    let m = &mut *m;
    m.stack.node.backhaul.settle(now_us, &mut m.radio) as u32
}

/// Drive TX (the transport spins on it for a bounded time after each tick). Returns 1
/// while a frame is in flight.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_pump(m: *mut Mesh, now_us: i64) -> u32 {
    let m = &mut *m;
    if m.pause_since.is_none() {
        m.stack.node.backhaul.pump(now_us, &mut m.radio);
    }
    m.stack.node.backhaul.inflight() as u32
}

/// Relayed control copied out of the tick (M5): (origin, op, flags, len, body).
type CtlIn = (NodeId, u32, u8, bool, u8, [u8; P]);

/// One loop pass: channel rule, the stack (RX, timers, beacons, the mesh slot, delivery),
/// test traffic, the counter mark. `radio_ch`: the channel the radio is on (0: a background
/// sweep has it elsewhere); `ap_ch`: the AP's channel while associated, else 0.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_tick(m: *mut Mesh, now_us: i64, radio_ch: u8, ap_ch: u8) {
    let m = &mut *m;
    let t0 = now_us;
    m.stack.on_router = ap_ch != 0;
    // Channel (§4.2, AP-anchored).
    if radio_ch == 0 {
        m.pause_since.get_or_insert(now_us);
    } else {
        if let Some(s) = m.pause_since.take() {
            m.paused_us += now_us - s;
        }
        m.stack.node.backhaul.set_channel(radio_ch);
        m.stack.disco.channel = radio_ch;
        let heard = m.stack.heard_channel(now_us);
        match m.rule.decide((ap_ch != 0).then_some(ap_ch), radio_ch, heard) {
            ChannelAction::Stay => {}
            ChannelAction::Followed { from, to } => {
                m.stack.set_channel(to);
                let moves = m.rule.moves;
                m.log(format_args!("[mesh] channel: followed the AP {from} -> {to} (moves={moves})"));
            }
            ChannelAction::Camp { to } => {
                // A camped member tunes there (camp_step below); an AP-anchored one reports
                // it, once per channel.
                if m.camp_reported != to {
                    m.camp_reported = to;
                    m.log(format_args!("[mesh] channel: not associated; mesh adverts announce ch {to} (radio on {radio_ch})"));
                }
            }
        }
        if ap_ch != 0 && m.rule.channel == ap_ch {
            m.stack.set_channel(ap_ch);
        }
    }
    camp_pass(m, now_us);
    // Test traffic (one packet per pass at most, while the mesh can queue it).
    if m.test.active && now_us >= m.test.next_us && m.stack.node.net.mesh.can_send() {
        let j = &mut m.test;
        let mut body = [0u8; P];
        let len = (j.len as usize).clamp(12, P);
        body[0] = T_TEST;
        body[1] = j.tag;
        body[2..6].copy_from_slice(&j.seq.to_le_bytes());
        body[6..10].copy_from_slice(&(now_us as u32).to_le_bytes());
        body[10] = j.port;
        let port = Port::from_u8(j.port).unwrap_or(Port::Status);
        match m.stack.send(j.dst, port, &body[..len], j.want_ack) {
            Ok(_) => {
                j.sent += 1;
                j.seq += 1;
            }
            Err(_) => j.refused += 1,
        }
        j.next_us = j.next_us.max(now_us - 10 * j.iv_us as i64) + j.iv_us as i64;
        if j.sent >= j.n {
            j.active = false;
            let (tag, sent, refused) = (j.tag, j.sent, j.refused);
            m.log(format_args!("[mesh] testend tag={tag} sent={sent} refused={refused}"));
        }
    }
    // The stack.
    let was_member = m.stack.membership.is_member();
    let adj_before = (m.stack.time.stats.steps, m.stack.time.stats.epochs);
    let mut mark = None;
    let (mut ctl, mut pkt) = (0u32, 0u32);
    let mut rx_log: [Option<(NodeId, u8, u8, u32)>; 4] = [None; 4];
    // Relayed control for this member (M5): copied out of the tick, judged after it.
    let mut ctl_in: [Option<CtlIn>; mesh_gw::INBOX] = [None; mesh_gw::INBOX];
    // Membership (M7): what changed, logged and persisted after the tick.
    let mut changed = false;
    let mut ejected = false;
    let mut joined: Option<u8> = None;
    let mut rekeyed: Option<u8> = None;
    let mut pending: Option<splanc_mesh::msg::PendingJoin> = None;
    let mut synced: Option<(u32, NodeId)> = None;
    let mut renew: Option<(u32, u32)> = None;
    let mut blob_log: Option<(NodeId, u32, u16)> = None;
    // Discovery (open meshes, mesh.md §7.3a): latched onto / gave up on this mesh id.
    let mut discovered: Option<u32> = None;
    let mut lost: Option<u32> = None;
    {
        // Topic packets go to `topics.inbox` (mesh_topic.rs), applied after the tick.
        let Mesh { stack, scratch, test_rx, blobs, bs, gw, topics, .. } = m;
        blobs.now_us = now_us;
        stack.tick_blobs(now_us, &mut NoFlash, blobs, scratch, &mut |e| match e {
            Event::Control { origin, header, inner } => {
                ctl += 1;
                if let Some(slot) = ctl_in.iter_mut().find(|s| s.is_none()) {
                    let mut b = [0u8; P];
                    let n = inner.len().min(P);
                    b[..n].copy_from_slice(&inner[..n]);
                    let whole = matches!(header.targets, splanc_mesh::ports::Targets::All) && !header.visitor();
                    *slot = Some((origin, header.op_id, header.flags, whole, n as u8, b));
                }
            }
            Event::Packet { origin, port: Port::Topic, body, .. } => {
                pkt += 1;
                // No state yet: dropped, and the state is made after the tick (the next keeps).
                match topics.get_mut() {
                    Some(t) => mesh_topic::stash(&mut t.inbox, origin, body),
                    None => topics.want(),
                }
            }
            Event::Packet { origin, port, body, .. } => {
                pkt += 1;
                if body.len() >= 10 && body[0] == T_TEST {
                    let tag = body[1];
                    let seq = u32::from_le_bytes([body[2], body[3], body[4], body[5]]);
                    // Not counted before MESH TESTRESET made the counters (logged all the same).
                    let fresh = test_rx.as_deref_mut().map_or(true, |rx| note_test(rx, origin, tag, port as u8, seq));
                    if fresh && seq < 2 {
                        if let Some(s) = rx_log.iter_mut().find(|s| s.is_none()) {
                            *s = Some((origin, tag, port as u8, seq));
                        }
                    }
                }
            }
            Event::PersistCounter(c) => mark = Some(c),
            Event::Joined { epoch } => {
                changed = true;
                joined = Some(epoch);
            }
            Event::Rekeyed { epoch } => {
                changed = true;
                rekeyed = Some(epoch);
            }
            Event::StateChanged => changed = true,
            Event::Ejected => ejected = true,
            Event::Pending(p) => pending = Some(p),
            Event::SessionSynced { session, gateway } => synced = Some((session, gateway)),
            Event::GrantRenewalDue { session, not_after } => renew = Some((session, not_after)),
            // Effect sharing (M6): applied after the tick, on loopTask's stack.
            Event::Scene { origin, msg } => bs.work.scene = Some((origin, msg)),
            Event::Fetched { op_id, have, of } => bs.work.fetched = Some((op_id, have, of)),
            Event::CatchUp { node } => bs.work.catch_up = Some(node),
            Event::SceneFailed { origin, op_id, code } => blob_log = Some((origin, op_id, code)),
            Event::Discovered { mesh_id } => discovered = Some(mesh_id),
            Event::DiscoveryLost { mesh_id } => lost = Some(mesh_id),
            // Device-log reads (L3): fixed copies for the transport, after the tick.
            Event::DevLogRequest { origin, req_id, inner } => mesh_gw::on_devlog_request(gw, origin, req_id, inner),
            Event::DevLogAnswer { read, msg } => mesh_gw::on_devlog_answer(gw, &read, msg),
            Event::DevLogTimeout { read } => mesh_gw::on_devlog_timeout(gw, &read),
            _ => {}
        });
    }
    if let Some(id) = lost {
        // Not admitted in time: listen to every mesh again.
        m.provisioned_us = None;
        m.log(format_args!("[mesh] discovery: not admitted to open mesh {id:08x}; listening again"));
    }
    if let Some(id) = discovered {
        // Asking to join an open mesh: its frames only from now on, and its membership is
        // persisted once admitted, as an app-provisioned one is.
        m.provisioned_us = Some(now_us);
        m.persist = true;
        m.log(format_args!("[mesh] discovery: heard open mesh {id:08x}; asking to join"));
    }
    m.dirty |= changed || ejected;
    if ejected {
        m.want_off = true;
        m.log(format_args!("[mesh] ejected by the admin: left the mesh"));
    }
    if let Some(e) = joined {
        // Invited (design §6): the membership is kept as an app-provisioned one is, or the
        // lamp boots back into no mesh (camp-r1: an invited member came back on the saved
        // AP after a restart). Joined: a member admitted it, the state now has its keys.
        if invited_unsaved(m) {
            m.persist = true;
            m.provisioned_us.get_or_insert(now_us);
        }
        m.log(format_args!("[mesh] joined epoch={e}"));
    }
    if let Some(e) = rekeyed {
        let n = m.stack.membership.state.map_or(0, |s| s.revoked.len());
        m.log(format_args!("[mesh] rekeyed epoch={e} revoked={n}"));
    }
    if let Some(p) = pending {
        m.log(format_args!("[mesh] pending join node={:04x} key={:016x} heard_by={:04x}", p.node, u64::from_be_bytes(p.key_hash), p.heard_by));
    }
    if let Some((s, g)) = synced {
        m.log(format_args!("[mesh] session synced session={s} gateway={g:04x}"));
    }
    if let Some((s, t)) = renew {
        m.log(format_args!("[mesh] grant renewal due session={s} not_after={t}"));
    }
    if let Some((o, op, code)) = blob_log {
        let b = m.stack.blobs.stats;
        let _ = (o, b);
        m.log(format_args!("[mesh] scene failed op={op:x} code={code:x}"));
    }
    m.controls += ctl;
    m.packets += pkt;
    for (origin, op, flags, whole, n, b) in ctl_in.into_iter().flatten() {
        if whole {
            let a = splanc_mesh::gateway::client_arm(&b[..n as usize]).map_or(0, |a| a.0);
            mesh_blob::note_group_control(m, a, now_us);
        }
        let (want, visitor) = (flags & ControlHeader::WANT_REPLY != 0, flags & ControlHeader::VISITOR != 0);
        mesh_gw::on_control(m, origin, op, want, visitor, &b[..n as usize]);
    }
    for (origin, tag, port, seq) in rx_log.into_iter().flatten() {
        m.log(format_args!("[mesh] testrx first from={origin:04x} tag={tag} port={port} seq={seq}"));
    }
    if !was_member && m.stack.membership.is_member() {
        m.member_us = Some(now_us);
        let ms = (now_us - m.provisioned_us.unwrap_or(m.on_us)) / 1000;
        m.log(format_args!("[mesh] member id={:04x} after {ms} ms", m.stack.me()));
    }
    // §7.5: persist the counter's next reservation before the envelope may use it.
    let retry = &mut *core::ptr::addr_of_mut!(MARK_RETRY);
    if let Some(c) = retry.due(mark) {
        let ok = lm_mesh_counter_store(c) != 0;
        retry.done(c, ok);
        if ok {
            m.stack.node.guard.counter_reserved(c);
            m.counter_writes += 1;
        } else {
            m.counter_fail += 1;
        }
    }
    // Mesh time (M4): the player's time base follows the mesh's show epoch.
    let tb_due = now_us >= m.tb_next_us;
    time_base(m, now_us);
    // The wall clock on mesh time (RTC PR-8), at the time base's cadence.
    if tb_due && m.stack.time.synced() {
        wall_clock(m, now_us);
    } else if m.wall_linked && !m.stack.time.synced() {
        m.wall_linked = false;
        lm_clock_mesh_clear();
    }
    time_log(m, now_us, adj_before);
    scene_member(m);
    // Topics: members' values into the uniform pool, this member's out, the neighbour topics.
    mesh_topic::drain_inbox(m, now_us);
    mesh_topic::tx(m, now_us);
    mesh_topic::neighbours(m, now_us);
    // TX: a few frames per pass (one in flight at a time; the transport spins on
    // `ns_mesh_pump` only when the STA path needs the queue).
    if m.pause_since.is_none() {
        m.stack.node.backhaul.pump(now_us, &mut m.radio);
    }
    let dt = (now_us - t0).max(0) as u32;
    m.tick_max_us = m.tick_max_us.max(dt);
    m.tick_n += 1;
    m.last_tick_us = now_us;
}

fn note_test(rx: &mut TestRxs, origin: NodeId, tag: u8, port: u8, seq: u32) -> bool {
    let i = rx
        .iter()
        .position(|r| r.is_some_and(|r| r.origin == origin && r.tag == tag))
        .or_else(|| rx.iter().position(|r| r.is_none()))
        .unwrap_or(TEST_PEERS - 1);
    let r = rx[i].get_or_insert(TestRx { origin, tag, port, uniq: 0, dups: 0, max_seq: 0, got: [0; TEST_SEQS / 8] });
    if r.origin != origin || r.tag != tag {
        *r = TestRx { origin, tag, port, uniq: 0, dups: 0, max_seq: 0, got: [0; TEST_SEQS / 8] };
    }
    r.max_seq = r.max_seq.max(seq);
    if (seq as usize) < TEST_SEQS {
        let (b, bit) = (seq as usize / 8, 1u8 << (seq % 8));
        if r.got[b] & bit != 0 {
            r.dups += 1;
            return false;
        }
        r.got[b] |= bit;
    }
    r.uniq += 1;
    true
}

/// Effect sharing's work after a tick (M6, mesh_blob.rs): the staged load's outcome, a
/// scene to apply, the gateway's second phase and catch-ups. The transport calls it on
/// loopTask's stack (never the tick's): applying dispatches like an app message.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_scenes(m: *mut Mesh, now_us: i64) {
    mesh_blob::after_tick(&mut *m, now_us);
}

/// Move the event log into `out` (`cap` bytes); returns the bytes written (whole lines).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_take_log(m: *mut Mesh, out: *mut u8, cap: u32) -> u32 {
    let m = &mut *m;
    // Whole lines that fit; the rest waits for the next pass (a 300-byte status line and a
    // beacon line can share a pass).
    let mut n = m.log_len.min(cap as usize);
    if n < m.log_len {
        n = m.log[..n].iter().rposition(|&c| c == b'\n').map_or(0, |i| i + 1);
    }
    core::ptr::copy_nonoverlapping(m.log.as_ptr(), out, n);
    m.log.copy_within(n..m.log_len, 0);
    m.log_len -= n;
    n as u32
}

/// Provision with the dev-only site key (owner desk #67: spike only; the transport offers
/// it on the console only in the `LM_MESH_DEVKEY` image). `secret`: 32 bytes. The AP's
/// channel (or the radio's) is the mesh channel (AP-anchored).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_dev_provision(m: *mut Mesh, mesh_id: u32, secret: *const u8, channel: u8, now_us: i64) {
    let m = &mut *m;
    let s = *(secret as *const [u8; 32]);
    let c = Credentials { mesh_id, channel, mode: Mode::Closed, site_secret: Some(s), ..Default::default() };
    m.stack.provision(now_us, &c, ProvisionSource::App);
    m.provisioned_us = Some(now_us);
    m.member_us = None;
    // Never persisted (desk #67): the dev key lives only until MESH OFF or a reboot.
    m.persist = false;
}

/// An invited membership not persisted yet (the forge/dev paths keep `persist` off on
/// purpose; an invite is a real join and is kept).
fn invited_unsaved(m: &Mesh) -> bool {
    !m.persist && m.stack.membership.state.is_some_and(|s| s.source == ProvisionSource::Invited)
}

/// Leave the mesh from the console (`MESH LEAVE`, physical access: the recovery path when the
/// app lost the admin secret, design §7.9): the state and its admin key are erased and the
/// mesh turns off.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_leave(m: *mut Mesh) {
    let m = &mut *m;
    m.stack.leave();
    m.persist = true;
    m.dirty = true;
    m.want_off = true;
    m.log(format_args!("[mesh] left the mesh (console)"));
}

/// This member is about to restart (an update hands it to the loader): tell the gateway it
/// is leaving, so operations through it stop waiting for this fixture at once (ctrldrop
/// C11). The caller leaves a few hundred ms before the restart for it to go out. 1 if this
/// fixture is a member.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_leaving(m: *mut Mesh) -> u32 {
    let m = &mut *m;
    let ok = m.stack.announce_leaving();
    if ok {
        m.log(format_args!("[mesh] leaving: told the gateway"));
    }
    ok as u32
}

/// Dev image only (`MESH FORGE`): what an insider holding the mesh key could put on the air,
/// to prove members refuse it on a mesh with an admin key. `kind` 0: relay `data` (an encoded
/// ClientMessage) as envelope-trust control, no grant, no per-receiver MACs; 1: originate a
/// show epoch `data` (i64 ms after mesh-time now, little-endian) in our beacons, bypassing
/// the epoch policy. 1 if it went out.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_dev_forge(m: *mut Mesh, kind: u32, data: *const u8, len: u32, now_us: i64) -> u32 {
    let m = &mut *m;
    let d = core::slice::from_raw_parts(data, len as usize);
    match kind {
        0 => {
            let st = &mut m.stack;
            let mut body = [0u8; P];
            let Some(n) = splanc_mesh::ports::ControlHeader::new(0x7e57_0000 | (now_us as u32 & 0xffff), splanc_mesh::ports::Targets::All).encode(d, &mut body) else { return 0 };
            let Some(seq) = st.node.guard.next_sequence() else { return 0 };
            let mut buf = [0u8; P + 16];
            let mesh_id = st.node.guard.mesh_id;
            let Some(k) = splanc_mesh::admin::seal_command(mesh_id, splanc_mesh::ports::SESSION_ENVELOPE, seq, Port::Control as u8, &body[..n], &[], &mut buf) else { return 0 };
            if k > st.node.max_payload() {
                return 0;
            }
            let ok = st.node.net.send(swarm_net::mesh::BROADCAST, Port::Control as u8, &buf[..k], false).is_some();
            m.log(format_args!("[mesh] forged envelope control len={} sent={}", d.len(), ok as u8));
            ok as u32
        }
        1 if d.len() == 8 && m.stack.time.synced() => {
            let ms = i64::from_le_bytes(d.try_into().unwrap_or([0; 8]));
            let e = m.stack.time.originate(Some(m.stack.time.mesh_us(now_us) + ms * 1000));
            log_epoch(m, "forged", e);
            1
        }
        // 2: an invite frame as if heard over the air (T2 on hardware: a foreign or forged
        // invite reaches a lamp whatever the deliverer hears).
        2 => match splanc_mesh::invite::Invite::decode(d) {
            Some(inv) => {
                m.stack.on_invite(now_us, &inv);
                m.log(format_args!("[inv] forged in mesh={:08x} target={:04x}", inv.mesh_id, inv.cmd.target));
                1
            }
            None => 0,
        },
        // 3: require a confirmation, and the pairing window's remaining ms (LE u32; 0 closes it).
        3 if d.len() == 4 => {
            let ms = u32::from_le_bytes(d.try_into().unwrap_or([0; 4])) as i64;
            // A lamp under test that requires a confirmation (D-911's opt-in setting).
            m.stack.invite_rx.require_confirm = true;
            m.stack.invite_rx.window_until_us = now_us + ms * 1000;
            1
        }
        _ => 0,
    }
}

/// Settings: `what` 0 = group policy (0 bcast, 1 unicast), 1 = broadcast rate code,
/// 2 = unicast rate code, 3 = tries, 4 = TX power byte, 5 = TSF read mode (0 floor, 1 raw,
/// 2 latched), 6 = time beacon period (ms, 0 off), 7 = link ranging on/off, 8 = its zero-range
/// constant K (raw units x 16), 9 = K is calibrated (1/0), 10 = the ranging period (ms),
/// 11 = force the FTM phase state on enable (1/0), 12 = force it again now, 13 = the IP leg
/// on (1/0).
/// Returns 1 if applied.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_set(m: *mut Mesh, what: u32, v: u32) -> u32 {
    let m = &mut *m;
    let c = &mut m.stack.node.backhaul.cfg;
    match what {
        0 => c.policy = if v == 0 { GroupPolicy::Broadcast } else { GroupPolicy::Unicast },
        1 if ledmapper_netstack::p2p::rate_kbps(v as u8) != 0 => c.rate_bcast = v as u8,
        2 if ledmapper_netstack::p2p::rate_kbps(v as u8) != 0 => c.rate_ucast = v as u8,
        3 if (1..=8).contains(&v) => c.tries = v as u8,
        // 4: the mesh's top TX power code (adaptive power stays at or under it; with
        // adaptive off, every frame goes at it). 17: adaptive per-link power (D-906) on/off.
        // 18: its floor.
        4 if v <= 0x7f => {
            m.radio.pwr = v as u8;
            c.power.max = v as u8;
        }
        17 => c.power.adaptive = v != 0,
        18 if v <= 0x7f => c.power.min = v as u8,
        19 if v <= 0x7f => c.power.start = v as u8,
        5 if v <= 2 => m.tsf_mode = v as u8,
        // The time beacon period (ms; 0: off).
        6 if v <= 10_000 => m.stack.set_time_beacon_us(v as i64 * 1000),
        // Link ranging (splanc_mesh::ranging): off by default.
        7 => return range_enable(m, v != 0) as u32,
        8 if (1..=64_000).contains(&v) => m.stack.node.backhaul.ranging.cfg.k_raw_x16 = v as i32,
        9 => m.stack.node.backhaul.ranging.cfg.calibrated = v != 0,
        10 if (500..=600_000).contains(&v) => m.stack.node.backhaul.ranging.cfg.period_us = v as i64 * 1000,
        // 11: force the phase on enable (1/0); 12: force it again now (when TX is idle).
        11 => m.stack.node.backhaul.ranging.cfg.force_phase = v != 0,
        12 => m.stack.node.backhaul.ranging.force_pending = true,
        // The IP leg (host members): on by default.
        13 => m.stack.node.backhaul.ip.enabled = v != 0,
        // 14: discovery (mesh.md §7.3a): while in no mesh, join the first open mesh heard.
        14 => m.stack.set_discover(v != 0),
        // Discovery (mesh_disc.rs): the low 16 bits of this lamp's BLE address (its hellos
        // name it, to pair them with its beacon), and its kind (0 C6, 1 P4 front end, 2 Pi).
        15 => m.stack.disco.ble_suffix = v as u16,
        16 if v <= 7 => m.stack.disco.kind = splanc_mesh::discovery::Kind::from_u8(v as u8),
        // 20: the BLE scan duty's ceiling (permille; >= 1000: none). Diagnostics (T7 A/B).
        20 => m.disc_scan_cap = if v >= 1000 { u16::MAX } else { v as u16 },
        // 30: mesh-only on/off (design §18: console `MESH CAMP`, new Wi-Fi credentials).
        30 => {
            if !m.stack.membership.set_camp(v != 0) {
                return 0;
            }
            m.dirty = true;
            m.log(format_args!("[mesh] camp: set {}", if v != 0 { "on" } else { "off" }));
        }
        // 31: a camped member's home channel (console `MESH CAMP ch <n>`: the HITL's way to
        // lose the mesh without touching the AP; the sweep finds it again).
        31 if (1..=13).contains(&v) => match m.stack.membership.state.as_mut() {
            Some(s) if s.camp => {
                s.channel = v as u8;
                // As if the radio had just come up there: nothing of the mesh heard (a
                // fresh advert would otherwise lead it straight back, never sweeping).
                m.stack.neighbours = [None; splanc_mesh::stack::NEIGHBOURS];
                m.dirty = true;
                m.log(format_args!("[mesh] camp: home set to ch {v}"));
            }
            _ => return 0,
        },
        // 32: no AP to be on now (no credentials, or the router has been away): look for the
        // mesh's channel in between (design §18.5).
        32 => m.stack.search = v != 0,
        // 33: don't look around for the mesh now (§18.5): a timed change is close. (An app
        // connected here counts too.)
        33 => m.stack.stay = v != 0 || m.conns != 0,
        // 21: a touch sensor is bound (a touch confirms a held invite).
        21 => m.touch = v != 0,
        // 23: the air cut (`MESH AIR off|on`, tests: a BLE-only lamp on a shared bench).
        23 => {
            m.radio.air_cut = v != 0;
            m.radio.cut_done = None;
        }
        // 22: the BLE leg on or off (`MESH BLE on|off`; off closes the link); 2: with lasting links
        // (`MESH BLE lasting`, tests over the cable, until MESH OFF or a restart).
        22 => {
            let b = &mut m.stack.node.backhaul.ble;
            b.enabled = v != 0;
            b.lasting = v == 2;
            if !b.enabled {
                b.close();
            }
        }
        // Topics (mesh_topic.rs), keys 40..: 40 the publication rate (Hz, 0 = never send,
        // capped at MAX_HZ), 41 synthetic IMU values on/off (the HITL's injection), 42 reset
        // the RX counters.
        // A setting makes the topic state if it does not exist yet (refused if no room).
        40..=43 if !mesh_topic::ensure(m) => return 0,
        40 => m.topics.get_mut().map_or((), |t| t.pacer.set_hz(v)),
        41 => m.topics.get_mut().map_or((), |t| t.fake = v != 0),
        42 => m.topics.get_mut().map_or((), |t| t.reset_rx()),
        // 43: the scope of this member's topics (0 local: one hop; 1 mesh: flooded).
        43 => m.topics.get_mut().map_or((), |t| t.scope = if v != 0 { splanc_mesh::topic::Scope::Mesh } else { splanc_mesh::topic::Scope::Local }),
        _ => return 0,
    }
    1
}

/// `MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL`.
const CAPS_INTERNAL: u32 = (1 << 2) | (1 << 11);

/// Link ranging on (its ~4 KB table from the heap, so ranging off costs the mesh nothing)
/// or off (the table freed). False if the table cannot be allocated.
fn range_enable(m: &mut Mesh, on: bool) -> bool {
    use splanc_mesh::ranging::PeerTable;
    let r = &mut m.stack.node.backhaul.ranging;
    if on {
        if !r.has_table() {
            let p = unsafe { heap_caps_aligned_alloc(core::mem::align_of::<PeerTable>(), core::mem::size_of::<PeerTable>(), CAPS_INTERNAL) } as *mut PeerTable;
            if p.is_null() {
                return false;
            }
            // In place: a `p.write(PeerTable::new())` puts the ~4 KB table on loopTask's stack.
            unsafe { PeerTable::init_in_place(p) };
            r.attach(unsafe { &mut *p });
        }
        r.set_enabled(true);
    } else {
        r.set_enabled(false);
        if let Some(t) = r.detach() {
            unsafe { heap_caps_free(t as *mut PeerTable as *mut u8) };
        }
    }
    true
}

/// Start a test stream: `n` packets of `len` bytes on `port` (17 = REPLY, 18 = STATUS) to
/// `dst` (0xFFFF: all), every `iv_us`, with the mesh's end-to-end ack if `want_ack`.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_test(m: *mut Mesh, dst: u16, port: u8, n: u32, iv_us: u32, len: u16, want_ack: u32, tag: u8, now_us: i64) -> u32 {
    let m = &mut *m;
    if !m.stack.membership.is_member() || Port::from_u8(port).is_none_or(|p| p.admin_class()) {
        return 0;
    }
    m.test = TestJob { active: n > 0, dst, port, want_ack: want_ack != 0, tag, len, n, iv_us: iv_us.max(1_000), next_us: now_us, ..TestJob::default() };
    1
}

/// Step this node's mesh time by `delta_us` (console MESH TIMESTEP, the telemetry's HITL
/// test, #1424 M4). 0: not synced.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_time_step(m: *mut Mesh, now_us: i64, delta_us: i64) -> u32 {
    u32::from((*m).stack.time.inject_step(now_us, delta_us))
}

/// Clear the test receive counters, making them on the first call (their own allocation,
/// freed at MESH OFF: [`TestRxs`]). 0: no room for them (test packets are then not counted).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_test_reset(m: *mut Mesh) -> u32 {
    unsafe fn empty(p: *mut TestRxs) {
        for i in 0..TEST_PEERS {
            core::ptr::addr_of_mut!((*p)[i]).write(None);
        }
    }
    let m = &mut *m;
    match m.test_rx.as_deref_mut() {
        Some(rx) => empty(rx),
        // SAFETY: empty writes every element of the fresh allocation.
        None => m.test_rx = HeapBox::new_in_place(empty),
    }
    if m.test_rx.is_none() {
        let n = core::mem::size_of::<TestRxs>();
        m.log(format_args!("[mesh] testreset: no room for the test counters ({n} B)"));
    }
    u32::from(m.test_rx.is_some())
}

/// Re-send the last data frame verbatim `n` times (the envelope's replay check, HITL).
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_replay_hold(m: *mut Mesh, on: u32) -> u64 {
    // Hold (on) the frame ns_mesh_replay re-sends, or let it follow the last one sent (off).
    // Held: its sender << 32 | its counter's low 32 bits; 0 = none.
    let air = &mut (*m).stack.node.backhaul.air;
    air.hold_last = on != 0;
    if on == 0 {
        return 0;
    }
    splanc_mesh::envelope::Header::decode(air.last_envelope()).map_or(0, |h| (h.src as u64) << 32 | (h.counter & 0xffff_ffff))
}
/// The replay check's receiver: with `set`, watch for copies of `src`'s frame `counter` (0 =
/// this node never opened it: nothing to watch). Without: rejected << 16 | opened so far.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_watch(m: *mut Mesh, set: u32, src: u32, counter: u32, now_us: i64) -> u32 {
    let g = &mut (*m).stack.node.guard;
    if set != 0 {
        return g.watch_replays(now_us, src as NodeId, counter) as u32;
    }
    g.watch.map_or(0, |w| (w.rejected as u32) << 16 | w.opened as u32)
}
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_replay(m: *mut Mesh, n: u32) -> u32 {
    let m = &mut *m;
    let mut k = 0;
    for _ in 0..n {
        if m.stack.node.backhaul.replay_last() {
            k += 1;
        }
    }
    k
}

/// Report line `idx` of section `what` into `out` (`cap` bytes, NUL-terminated); returns
/// its length, 0 past the last line. 0 = info, 1 = neighbours, 2 = link stats, 3 = envelope
/// and mesh stats, 4 = test receive counters.
#[no_mangle]
pub unsafe extern "C" fn ns_mesh_report(m: *mut Mesh, what: u32, idx: u32, out: *mut u8, cap: u32, now_us: i64) -> u32 {
    if what == 8 && idx == 0 {
        // `MESH TOPICS` (the console, the agent's list_topics) is a topic user: the topic
        // state is made, and from now on records the publishers heard.
        mesh_topic::ensure(&mut *m);
    }
    let m = &*m;
    if cap == 0 {
        return 0;
    }
    let buf = core::slice::from_raw_parts_mut(out, cap as usize - 1);
    let mut w = Buf { b: buf, n: 0 };
    let ok = report(m, what, idx, now_us, &mut w);
    let n = if ok { w.n } else { 0 };
    *out.add(n) = 0;
    n as u32
}

fn phase(p: Phase) -> &'static str {
    match p {
        Phase::Unprovisioned => "unprovisioned",
        Phase::Searching { .. } => "searching",
        Phase::Joining => "joining",
        Phase::Member => "member",
    }
}

// MESH INFO's lines (group 0), in print order. Consumers (the HITL harness, the P4 relay's
// console copy) key on each line's tag (`[mesh] ip on=`, `[disc]`, ...), never its index: a
// console loop prints a group until its first empty line, at most REPORT_MAX_LINES lines.
const INFO_DEVLOG: u32 = 5;
const INFO_IP: u32 = 6;
const INFO_DISC: u32 = 7;
const INFO_INVITE: u32 = 8;
const INFO_BLE: u32 = 9;
const INFO_IP_PEER0: u32 = 10;
/// The most lines any group prints (mesh_glue.h `report`, relay_main.cpp's MESH INFO copy).
pub const REPORT_MAX_LINES: u32 = 16;
const _: () = assert!(INFO_IP_PEER0 + splanc_mesh::ip_leg::PEERS as u32 <= REPORT_MAX_LINES);

// One console line of report group `what` (mesh_glue.h's MESH commands), line `idx`. Groups:
// 0 INFO, 1 NB, 2+3 STATS, 4 TESTRX, 5+6 TIME, 7 RANGE, 8 IMU. Each group's arms must not catch
// another's (an earlier `(g, i)` arm shadows every later `(g, n)`).
fn report(m: &Mesh, what: u32, idx: u32, now: i64, w: &mut Buf<'_>) -> bool {
    let s = &m.stack;
    let b = &s.node.backhaul;
    let since = |t: i64| (t - m.provisioned_us.unwrap_or(m.on_us)) / 1000;
    let r = match (what, idx) {
        (0, 0) => {
            let c = &b.cfg;
            write!(
                w,
                "[mesh] info id={:04x} phase={} mesh_id={:08x} ch={} rule_ch={} moves={} policy={} rate_b={} rate_u={} tries={} pwr={} member_ms={} paused_ms={} tick_max_us={} ticks={} state_bytes={} counter={} counter_writes={} counter_fail={} ts_off_us={}",
                s.me(),
                phase(s.membership.phase()),
                s.membership.mesh_id().unwrap_or(0),
                b.channel(),
                m.rule.channel,
                m.rule.moves,
                if c.policy == GroupPolicy::Unicast { "ucast" } else { "bcast" },
                c.rate_bcast,
                c.rate_ucast,
                c.tries,
                m.radio.pwr,
                m.member_us.map_or(-1, since),
                (m.paused_us + m.pause_since.map_or(0, |p| now - p)) / 1000,
                m.tick_max_us,
                m.tick_n,
                core::mem::size_of::<Mesh>(),
                s.node.guard.current_counter(),
                m.counter_writes,
                m.counter_fail,
                b.clock.offset_us().unwrap_or(0),
            )
        }
        (0, 1) => mesh_gw::report(m, w),
        (0, 2) => mesh_gw::report_membership(m, now, w),
        (0, 3) => mesh_gw::report_admin(m, w),
        (0, 4) => {
            // Effect sharing (M6).
            let (bl, st) = (&s.blobs.stats, &m.bs);
            write!(
                w,
                "[mesh] blobs fetched={} bad_hash={} stalled={} no_room={} chunks_in={} out={} applied={} loaded={} catchups={} peak={}",
                bl.fetched, bl.bad_hash, bl.stalled, bl.no_room, bl.chunks_in, bl.chunks_out, st.applied, st.loaded, st.catchups_sent, m.blobs.stats.peak,
            )
        }
        (0, INFO_DEVLOG) => mesh_gw::report_devlog(m, w),
        (0, INFO_IP) => {
            // The IP leg (host members through this fixture).
            let (ip, st) = (&b.ip, &b.ip.stats);
            write!(
                w,
                "[mesh] ip on={} peers={} rx={} taken={} off={} not_splanc={} other_mesh={} bad_src={} no_slot={} limited={} full={} tx={} tx_full={} tx_err={}",
                ip.enabled as u8,
                ip.live_peers(now).count(),
                st.rx, st.rx_taken, st.rx_off, st.rx_not_splanc, st.rx_other_mesh, st.rx_bad_src, st.rx_no_slot, st.rx_limited, st.rx_full, st.tx, st.tx_full, st.tx_err,
            )
        }
        (0, INFO_DISC) => return mesh_disc::report(m, now, w),
        (0, INFO_INVITE) => return mesh_disc::report_invite(m, now, w),
        (0, INFO_BLE) => return mesh_disc::report_ble(m, now, w),
        (0, i) if (INFO_IP_PEER0..INFO_IP_PEER0 + splanc_mesh::ip_leg::PEERS as u32).contains(&i) => {
            let Some(q) = b.ip.peers.iter().flatten().nth((i - INFO_IP_PEER0) as usize) else { return false };
            let a = q.addr.ip;
            write!(
                w,
                "[mesh] ip peer id={:04x} addr={}.{}.{}.{}:{} member={} age_ms={} rx={} tx_ok={} tx_fail={}",
                q.id, a[0], a[1], a[2], a[3], q.addr.port, q.confirmed as u8, (now - q.last_us) / 1000, q.rx, q.tx_ok, q.tx_fail,
            )
        }
        (1, i) => {
            // Link neighbours (RSSI, ACKs), joined with the stack's advert table.
            let Some(n) = b.neighbours.iter().flatten().nth(i as usize) else { return false };
            let adv = s.neighbours.iter().flatten().find(|a| a.id == n.id);
            write!(
                w,
                "[mesh] nb id={:04x} mac={:02x}:{:02x}:{:02x}:{:02x}:{:02x}:{:02x} rssi={} rssi_avg={} age_ms={} first_ms={} rx={} tx_ok={} tx_fail={} retries={} ch={} advert={} advert_age_ms={} adv_ch={} pwr={} pwr_est={} pwr_windows={} pwr_changes={}",
                n.id,
                n.mac[0],
                n.mac[1],
                n.mac[2],
                n.mac[3],
                n.mac[4],
                n.mac[5],
                n.rssi,
                n.rssi_avg(),
                (now - n.last_us) / 1000,
                since(n.first_us),
                n.rx,
                n.tx_ok,
                n.tx_fail,
                n.retries,
                n.channel,
                adv.is_some() as u8,
                adv.map_or(-1, |a| a.age_us(now) / 1000),
                adv.map_or(0, |a| a.channel),
                n.power.level(&b.cfg.power),
                n.power.estimate(&b.cfg.power, n.power.level(&b.cfg.power)).map_or(-1, |e| e as i32),
                n.power.windows,
                n.power.changes,
            )
        }
        (7, 0) => {
            // Link ranging (splanc_mesh::ranging), MESH RANGE: this device's state and counters.
            // Its own report group: under 5 (MESH TIME's) it hid the [mt] time / wall lines.
            let r = &b.ranging;
            let (c, t, v) = (&r.cfg, &r.stats, &r.vote);
            write!(
                w,
                "[mesh] range self on={} phase={} votes={}/{}/{} k_x16={} cal={} period_ms={} force={} forced={} force_pending={} rx_recs={} tx_recs={} rx_bad={} tx_bad={} probes={} reports={} reports_in={} bad_msgs={} matched={} exch={} rejected={} fits={} no_fit={}",
                c.enabled as u8,
                r.phase().ticks(),
                v.low,
                v.high,
                v.other,
                c.k_raw_x16,
                c.calibrated as u8,
                c.period_us / 1000,
                c.force_phase as u8,
                t.forced,
                r.force_pending as u8,
                t.rx_recs,
                t.tx_recs,
                t.rx_bad,
                t.tx_bad,
                t.probes,
                t.reports,
                t.reports_in,
                t.bad_msgs,
                t.matched,
                t.exchanges,
                t.rejected,
                t.fits,
                t.no_fit,
            )
        }
        (7, i) if (i as usize) > b.ranging.peers().iter().flatten().count() => {
            // Then one per neighbour: the stamps we hold from it (seq:phase:turn raw) and its
            // drift, the phase vote's evidence in a serial log (mesh_range).
            let r = &b.ranging;
            let n = r.peers().iter().flatten().count();
            let Some(p) = r.peers().iter().flatten().nth(i as usize - 1 - n) else { return false };
            let mut res = write!(w, "[mesh] range stamps id={:04x} ppb={} st=", p.id, p.ppb.map_or(i64::MIN, |x| x as i64));
            for (k, (seq, ph, turn)) in p.stamps().enumerate() {
                if res.is_ok() {
                    res = write!(w, "{}{}:{}:{}", if k == 0 { "" } else { "," }, seq, ph, turn);
                }
            }
            res
        }
        (7, i) => {
            // One line per ranged neighbour: its LinkRange (or none yet).
            let r = &b.ranging;
            let Some(p) = r.peers().iter().flatten().nth(i as usize - 1) else { return false };
            let l = r.link(now, p.id);
            write!(
                w,
                "[mesh] range id={:04x} range_mm={} sigma_mm={} n={} age_ms={} phase_self={} phase_peer={} cal={} ppb={} oneway_mm={} two_way={}",
                p.id,
                l.map_or(i32::MIN, |l| l.range_mm),
                l.map_or(0, |l| l.sigma_mm),
                l.map_or(0, |l| l.n),
                l.map_or(-1, |l| l.age_ms as i64),
                r.phase().ticks(),
                p.phase_peer.ticks(),
                l.is_some_and(|l| l.calibrated) as u8,
                p.ppb.map_or(i64::MIN, |x| x as i64),
                l.map_or(i32::MIN, |l| l.oneway_mm),
                l.is_some_and(|l| l.two_way) as u8,
            )
        }
        (2, 0) => {
            let t = &b.stats;
            write!(
                w,
                "[mesh] link queued={} full={} bcast={} ucast_ok={} ucast_fail={} attempts={} retries={} ack_to={} other={} nocompl={} refused={} fanouts={} fanout_ucasts={} fanout_bcast={} rx={} overheard={} own={} dup_retry={} not_env={} overflow={} unreadable={} other_kind={} trimmed={} slowed={} ch_changes={} pwr_moves={}",
                t.tx_queued, t.tx_full, t.tx_bcast, t.tx_ucast_ok, t.tx_ucast_fail, t.attempts, t.retries, t.ack_timeouts, t.tx_other, t.no_completion, t.arm_refused, t.fanouts, t.fanout_ucasts, t.fanout_bcast, t.rx_frames, t.rx_overheard, t.rx_own, t.rx_dup_retry, t.rx_not_envelope, t.rx_overflow, t.rx_unreadable, t.rx_other_kind, t.rx_trimmed, t.slowed, t.channel_changes, t.power_moves,
            )
        }
        (3, 0) => {
            let g = &s.node.guard.stats;
            let n = &s.node.stats;
            let ms = &s.node.net.mesh.stats;
            write!(
                w,
                "[mesh] env sealed={} sealed_long={} opened={} plain={} not_env={} foreign={} bad_mic={} dup={} too_old={} unsynced={} no_key={} unreserved={} node_rx={} node_tx={} beacons={} rejected={} tx_busy={} controls={} packets={} mesh_acked={}",
                g.sealed, g.sealed_long, g.opened, g.plain, g.not_envelope, g.foreign_mesh, g.bad_mic, g.replay_duplicate, g.replay_too_old, g.unsynced_short, g.no_key, g.counter_unreserved, n.rx, n.tx, n.beacons, n.rx_rejected, n.tx_busy, m.controls, m.packets, ms.acked,
            )
        }
        (3, 1) => {
            let ms = &s.node.net.mesh.stats;
            let mb = &s.membership.stats;
            let n = &s.node.stats;
            write!(
                w,
                "[mesh] meshst originated={} delivered={} relayed={} cancelled={} duplicates={} retries={} acked={} failed={} dropped_full={} oversize={} peak_relays={} peak_outbox={} can_send={} node_rx_plain={} node_guarded={} node_not_mesh={} node_own={} node_unsealed={} adverts_heard={} joins_heard={} foreign_plain={} malformed={} stack_nb={}",
                ms.originated, ms.delivered, ms.relayed, ms.relays_cancelled, ms.duplicates, ms.retries, ms.acked, ms.failed, ms.dropped_full, ms.oversize, ms.peak_relays, ms.peak_outbox, s.node.net.mesh.can_send() as u8, n.rx_plain, n.rx_guarded, n.rx_not_mesh, n.rx_own, n.tx_unsealed, mb.adverts_heard, mb.join_requests_heard, mb.foreign_plain, mb.malformed, s.neighbours.iter().flatten().count(),
            )
        }
        (5, 0) => {
            let t = &s.time;
            let st = &t.stats;
            let c = &b.clock.stats;
            let l = &b.stats;
            write!(
                w,
                "[mt] time st={} off={} err={} seq={} tx={} rx={} stamps={} coarse={} stamped={} lost={} hold_max_us={} bracket_max_us={} steps={} slews={} slewed={} founded={} joined={} epochs={} bad={} tsf_mode={} anchors={} wide={} jumps={} hw={} floor={} implausible={} lag={}..{} tsf_off={} drift_ppb={} floor_off={} tb_writes={} tb_busy={} tb_orig={} align={} epoch={}",
                t.state.name(), t.clock.offset_us, t.err_us, t.seq, st.beacons_tx, st.beacons_rx, st.stamps, st.stamps_coarse, l.time_stamped, l.time_lost, l.hold_max_us, l.bracket_max_us, st.steps, st.slews, st.slewed_us, st.founded, st.joined, st.epochs, st.bad,
                m.tsf_mode, c.anchors, c.anchor_wide, c.jumps, c.mapped_hw, c.mapped_floor, c.implausible, c.lag_min_us, c.lag_max_us, c.offset_us, c.drift_ppb, b.clock.offset_us().unwrap_or(0),
                m.tb_writes, m.tb_busy, m.tb_originated, m.tb_align as u8,
                t.epoch.map_or(-1, |e| e.gen as i64),
            )
        }
        (5, 1) => {
            // The wall clock on mesh time (RTC PR-8).
            let wl = &s.wall;
            let st = wl.stats;
            let (gen, origin, wmm, err, src) = wl.rec.map_or((0, 0, 0, 0, 0), |r| (r.gen, r.origin, r.wall_minus_mesh_us, r.err_us, r.source));
            let map = s.wall_map(now);
            write!(
                w,
                "[mt] wall gen={gen} origin={origin:04x} own={} wmm={wmm} rec_err_us={err} rec_src={src} age_ms={} map_err_us={} local_src={} local_err_us={} sent={} taken={} ignored={} bad={} linked={} offers={}",
                wl.own as u8,
                if wl.rec.is_some() { (now - wl.rec_us) / 1000 } else { -1 },
                map.map_or(-1, |x| x.2),
                wl.local.map_or(0, |l| l.source),
                wl.local.map_or(-1, |l| l.err_us),
                st.sent,
                st.taken,
                st.ignored,
                st.bad,
                m.wall_linked as u8,
                m.wall_offers,
            )
        }
        (6, i) => {
            let Some(p) = s.time.peers.iter().flatten().nth(i as usize) else { return false };
            let q = p.fit.predict(now);
            write!(
                w,
                "[mt] peer id={:04x} st={} age_ms={} n={} used={} theta={} rms={} drift_ppb={} lat={} off={} samples={} outliers={} resets={} coarse={} unpaired={}",
                p.id,
                p.state.name(),
                (now - p.heard_us) / 1000,
                p.fit.len(),
                q.map_or(0, |q| q.used),
                p.theta(now).map_or(i64::MIN, |t| t.0),
                q.map_or(-1, |q| q.rms),
                q.map_or(0, |q| q.drift_ppb),
                p.lat_us.map_or(i64::MIN, i64::from),
                p.off_us,
                p.samples,
                p.outliers,
                p.resets,
                p.coarse,
                p.unpaired,
            )
        }
        (4, i) => {
            let Some(r) = m.test_rx.as_deref().into_iter().flatten().flatten().nth(i as usize) else { return false };
            write!(w, "[mesh] testrx from={:04x} tag={} port={} uniq={} dups={} max_seq={} sent_here={}", r.origin, r.tag, r.port, r.uniq, r.dups, r.max_seq, m.test.sent)
        }
        // MESH TOPICS (mesh_topic.rs): what this member publishes, its publishers, its topics.
        (8, i) => match mesh_topic::report(m, i, now, w) {
            Some(r) => r,
            None => return false,
        },
        _ => return false,
    };
    r.is_ok()
}

#[cfg(not(test))]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}

// Host tests link the whole crate: stand-ins for the C side.
/// The kiosk's answers on the host (tests set them; per test thread).
#[cfg(test)]
mod test_air {
    // Frames handed to the radio, per test thread (stubs::ns_mac_send_p2p).
    std::thread_local! {
        pub static SENT: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
    }
}

#[cfg(test)]
pub(crate) mod test_kiosk {
    extern crate std;
    use core::cell::Cell;
    std::thread_local! {
        pub static GROUP: Cell<i32> = const { Cell::new(-1) };
        pub static MEMBER_OK: Cell<bool> = const { Cell::new(true) };
        pub static DISPATCH_VISITOR: Cell<bool> = const { Cell::new(false) };
    }
}

/// The persisted deck-A effect as the mesh sees it on the host (tests set it; per test
/// thread): fx.pb's bytes, whether its write counter is known (a P4's front end: false until
/// its copy is current) and the counter, the [`mesh_blob::LocalLook`] file, and mesh time.
#[cfg(test)]
pub(crate) mod test_fx {
    extern crate std;
    use core::cell::{Cell, RefCell};
    use std::vec::Vec;
    std::thread_local! {
        pub static FILE: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        pub static KNOWN: Cell<bool> = const { Cell::new(false) };
        pub static GEN: Cell<u32> = const { Cell::new(0) };
        pub static LOOK: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        pub static MESH_S: Cell<Option<u32>> = const { Cell::new(None) };
        /// Mesh time is shared with another lamp (look_time_shared); false: a lone founder's.
        pub static SHARED: Cell<bool> = const { Cell::new(true) };
        /// The scene cued (lm_mesh_scene_cued's frames).
        pub static CUED: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
        /// fx.pb is there but lm_mesh_effect_file can't read it (no heap).
        pub static UNREAD: Cell<bool> = const { Cell::new(false) };
        /// When this lamp's user last chose deck A / B (esp_timer us).
        pub static CHOSE: Cell<[i64; 2]> = const { Cell::new([i64::MIN; 2]) };
        /// The `since_us` lm_mesh_stage was last given.
        pub static STAGE_SINCE: Cell<Option<i64>> = const { Cell::new(None) };
        /// main.cpp's queued fx.pb waits for its record (lm_mesh_effect_held).
        pub static HELD: Cell<bool> = const { Cell::new(false) };
        /// lm_mesh_effect_file calls (each one costs the loop when memory is short).
        pub static READS: Cell<u32> = const { Cell::new(0) };
        /// The next this many whole-file copies fail (no heap for the copy).
        pub static COPY_FAILS: Cell<u32> = const { Cell::new(0) };
    }
    /// fx.pb is written (the counter moves); `known`: the mesh can read it now.
    pub fn write(bytes: &[u8], known: bool) {
        FILE.with(|f| *f.borrow_mut() = bytes.to_vec());
        GEN.with(|g| g.set(g.get() + 1));
        KNOWN.with(|k| k.set(known));
    }
}

#[cfg(test)]
mod test_topics {
    use core::cell::RefCell;
    use std::string::String;
    use std::vec::Vec;
    std::thread_local! {
        /// What lm_topic_post received: (topic, values, origin).
        pub static POSTS: RefCell<Vec<(String, Vec<f32>, u16)>> = const { RefCell::new(Vec::new()) };
        /// What lm_topic_reads answers (the loaded effects' topic reads).
        pub static READS: core::cell::Cell<u32> = const { core::cell::Cell::new(0) };
        /// What lm_topic_pub answers: (generation, hz, mesh scope, prefix).
        pub static PUB: RefCell<(u32, u32, bool, Vec<u8>)> = const { RefCell::new((0, 0, false, Vec::new())) };
        /// What lm_topic_local answers: a driver's topics (name, value, change counter).
        pub static LOCALS: RefCell<Vec<(String, f32, u32)>> = const { RefCell::new(Vec::new()) };
    }
}

#[cfg(test)]
mod stubs {
    // Effect sharing (M6): main.cpp's side, absent on the host.
    #[no_mangle]
    extern "C" fn esp_get_free_heap_size() -> u32 {
        100_000
    }
    #[no_mangle]
    extern "C" fn lm_mesh_effect_held() -> u32 {
        crate::test_fx::HELD.with(|u| u.get()) as u32
    }
    #[no_mangle]
    extern "C" fn lm_mesh_effect_unread() -> u32 {
        crate::test_fx::UNREAD.with(|u| u.get()) as u32
    }
    #[no_mangle]
    extern "C" fn lm_mesh_effect_file_at(off: u32, buf: *mut u8, cap: u32) -> u32 {
        use crate::test_fx::{FILE, KNOWN};
        if !KNOWN.with(|k| k.get()) {
            return 0;
        }
        FILE.with(|f| {
            let f = f.borrow();
            let off = (off as usize).min(f.len());
            let n = (f.len() - off).min(cap as usize);
            unsafe { core::ptr::copy_nonoverlapping(f.as_ptr().add(off), buf, n) };
            n as u32
        })
    }
    #[no_mangle]
    extern "C" fn lm_mesh_effect_file(buf: *mut u8, cap: u32) -> u32 {
        use crate::test_fx::{FILE, KNOWN, READS, UNREAD};
        READS.with(|r| r.set(r.get() + 1));
        if !KNOWN.with(|k| k.get()) || UNREAD.with(|u| u.get()) {
            return 0;
        }
        FILE.with(|f| {
            let f = f.borrow();
            if buf.is_null() {
                return f.len() as u32;
            }
            if crate::test_fx::COPY_FAILS.with(|c| c.replace(c.get().saturating_sub(1))) > 0 {
                return 0;
            }
            let n = f.len().min(cap as usize);
            unsafe { core::ptr::copy_nonoverlapping(f.as_ptr(), buf, n) };
            n as u32
        })
    }
    #[no_mangle]
    extern "C" fn lm_mesh_stage(_: *const u8, _: u32, _: u32, since_us: i64, _: *mut *const u8) -> i32 {
        crate::test_fx::STAGE_SINCE.with(|c| c.set(Some(since_us)));
        0
    }
    #[no_mangle]
    extern "C" fn lm_mesh_user_chose_since(deck: u32, since_us: i64) -> bool {
        crate::test_fx::CHOSE.with(|c| c.get()[deck as usize]) > since_us
    }
    #[no_mangle]
    extern "C" fn lm_mesh_staged_take(_: *mut *const u8) -> u32 {
        0
    }
    #[no_mangle]
    extern "C" fn lm_mesh_scene_frames(_: *mut u8, _: u32) -> i32 {
        -1
    }
    #[no_mangle]
    extern "C" fn lm_mesh_scene_cued(out: *mut u8, cap: u32) -> u32 {
        crate::test_fx::CUED.with(|c| {
            let c = c.borrow();
            assert!(c.len() <= cap as usize);
            unsafe { core::ptr::copy_nonoverlapping(c.as_ptr(), out, c.len()) };
            c.len() as u32
        })
    }
    #[no_mangle]
    extern "C" fn lm_scene_set_member(_: u16, _: *const u8, _: usize) {}
    #[no_mangle]
    extern "C" fn lm_mesh_deckb_frame(len: *mut u32) -> *const u8 {
        unsafe { *len = 0 };
        core::ptr::null()
    }
    #[no_mangle]
    extern "C" fn lm_loop_owns(_: *const u8, _: usize) -> bool {
        false
    }
    #[no_mangle]
    extern "C" fn lm_mesh_fx_gen(gen: *mut u32) -> u32 {
        use crate::test_fx::{GEN, KNOWN};
        if !KNOWN.with(|k| k.get()) {
            return 0;
        }
        unsafe { *gen = GEN.with(|g| g.get()) };
        1
    }
    #[no_mangle]
    extern "C" fn lm_mesh_look_load(buf: *mut u8, cap: u32) -> u32 {
        crate::test_fx::LOOK.with(|l| {
            let l = l.borrow();
            let n = l.len().min(cap as usize);
            unsafe { core::ptr::copy_nonoverlapping(l.as_ptr(), buf, n) };
            n as u32
        })
    }
    #[no_mangle]
    extern "C" fn lm_mesh_look_store(buf: *const u8, len: u32) -> u32 {
        let b = if buf.is_null() { &[][..] } else { unsafe { core::slice::from_raw_parts(buf, len as usize) } };
        crate::test_fx::LOOK.with(|l| *l.borrow_mut() = b.to_vec());
        1
    }
    // Kiosk (D-720): kiosk_ffi.rs's side. A member takes a visitor's play; a gateway relays.
    #[no_mangle]
    extern "C" fn lm_kiosk_visitor_group() -> i32 {
        crate::test_kiosk::GROUP.with(|c| c.get())
    }
    #[no_mangle]
    extern "C" fn lm_kiosk_mesh_visitor_ok() -> bool {
        crate::test_kiosk::MEMBER_OK.with(|c| c.get())
    }
    #[no_mangle]
    extern "C" fn lm_kiosk_set_mesh_visitor(v: bool) {
        crate::test_kiosk::DISPATCH_VISITOR.with(|c| c.set(v));
    }
    #[no_mangle]
    extern "C" fn lm_fx_check_effect(_: *const u8, _: usize, _: bool) -> u32 {
        // Every program loads (a_lone_gateway_applies_mesh_control_itself shares one).
        0
    }
    #[no_mangle]
    extern "C" fn lm_gm_check(f: *const u8, n: usize) -> u32 {
        // gm.rs's frame check, reduced: a module must be at least an FXM1 header.
        let b = unsafe { core::slice::from_raw_parts(f, n) };
        if b.windows(4).any(|w| w == b"FXM1") { 0 } else { 0xb021 }
    }
    #[no_mangle]
    extern "C" fn lm_prio_below_render() -> u32 {
        0
    }
    #[no_mangle]
    extern "C" fn lm_prio_restore(_: u32) {}
    #[no_mangle]
    extern "C" fn lm_clock_wall_get(unix_us: *mut i64, at_us: *mut i64, err_us: *mut i64, source: *mut u8) -> u32 {
        unsafe {
            *unix_us = 0;
            *at_us = 0;
            *err_us = 0;
            *source = 0;
        }
        0
    }
    #[no_mangle]
    extern "C" fn lm_clock_zone_get(rule: *mut *const u8, rule_len: *mut u32, name: *mut *const u8, name_len: *mut u32) -> u32 {
        unsafe {
            *rule = b"".as_ptr();
            *rule_len = 0;
            *name = b"".as_ptr();
            *name_len = 0;
        }
        0
    }
    #[no_mangle]
    extern "C" fn lm_clock_mesh(_: i64, _: i64, _: i64, _: i64, _: u32, _: u16, _: bool) -> u32 {
        0
    }
    #[no_mangle]
    extern "C" fn lm_clock_user_get(_: u16, out: *mut u32) {
        unsafe { core::ptr::write_bytes(out, 0, 4) }
    }
    #[no_mangle]
    extern "C" fn lm_clock_user_mesh(_: *const u32, _: bool, _: i64, _: i64) {}
    #[no_mangle]
    extern "C" fn lm_clock_mesh_zone(_: *const u8, _: u32, _: *const u8, _: u32) -> u32 {
        0
    }
    #[no_mangle]
    extern "C" fn lm_clock_mesh_clear() {}
    // uniform_pool.rs: the player's, absent here. Posts are recorded (crate::test_topics).
    #[no_mangle]
    extern "C" fn lm_topic_imu_sample(_: *mut f32, _: u32) -> u32 {
        0
    }
    #[no_mangle]
    unsafe extern "C" fn lm_topic_post(name: *const u8, len: usize, vals: *const f32, n: usize, origin: u16, _: i64) -> bool {
        let name = std::string::String::from_utf8(core::slice::from_raw_parts(name, len).to_vec()).unwrap();
        let v = core::slice::from_raw_parts(vals, n).to_vec();
        crate::test_topics::POSTS.with(|p| p.borrow_mut().push((name, v, origin)));
        true
    }
    #[no_mangle]
    extern "C" fn lm_topic_forget_mesh() {}
    #[no_mangle]
    unsafe extern "C" fn lm_topic_local(k: u32, name: *mut u8, len: *mut u8, vals: *mut f32, gen: *mut u32) -> u32 {
        crate::test_topics::LOCALS.with(|l| {
            let l = l.borrow();
            let Some((n, v, g)) = l.get(k as usize) else { return 0 };
            core::ptr::copy_nonoverlapping(n.as_ptr(), name, n.len());
            *len = n.len() as u8;
            *vals = *v;
            *gen = *g;
            1
        })
    }
    #[no_mangle]
    extern "C" fn lm_topic_mb_stats(_: *mut u32, _: *mut u32) {}
    #[no_mangle]
    extern "C" fn lm_topic_reads() -> u32 {
        crate::test_topics::READS.with(|r| r.get())
    }
    #[no_mangle]
    unsafe extern "C" fn lm_topic_pub(hz: *mut u32, mesh: *mut bool, prefix: *mut u8, n: *mut u8) -> u32 {
        crate::test_topics::PUB.with(|p| {
            let p = p.borrow();
            *hz = p.1;
            *mesh = p.2;
            core::ptr::copy_nonoverlapping(p.3.as_ptr(), prefix, p.3.len());
            *n = p.3.len() as u8;
            p.0
        })
    }
    #[no_mangle]
    extern "C" fn ns_mac_send_p2p(_: *const u8, _: u32, _: u32, _: u32, _: u32, _: u32) -> u32 {
        crate::test_air::SENT.with(|c| c.set(c.get() + 1));
        1
    }
    #[no_mangle]
    extern "C" fn ns_mac_tx_done(_: u32, _: *mut u32) -> u32 {
        1
    }
    #[no_mangle]
    extern "C" fn ns_mac_tx_ftm(_: u32, _: *mut u32) {}
    #[no_mangle]
    extern "C" fn ns_phy_force_tick_phase(_: u32) -> u32 {
        1
    }
    #[no_mangle]
    extern "C" fn heap_caps_aligned_alloc(align: usize, size: usize, _: u32) -> *mut u8 {
        if crate::tests::heap::take_failure() {
            return core::ptr::null_mut();
        }
        unsafe { std::alloc::alloc_zeroed(std::alloc::Layout::from_size_align(size, align).unwrap()) }
    }
    #[no_mangle]
    extern "C" fn heap_caps_free(p: *mut u8) {
        // Leaked (the size isn't known here); counted, per test thread.
        if !p.is_null() {
            crate::tests::heap::count_free();
        }
    }
    #[no_mangle]
    extern "C" fn lm_mesh_tx_idle() -> u32 {
        1
    }
    #[no_mangle]
    extern "C" fn lm_mesh_tx_hold(_: u32) {}
    #[no_mangle]
    extern "C" fn lm_mesh_counter_store(mark: u64) -> u32 {
        FLASH_MARK.with(|f| f.set((mark, f.get().1 + 1)));
        1
    }
    std::thread_local! {
        /// The counter's mark in "flash" and how often it was saved.
        pub(crate) static FLASH_MARK: core::cell::Cell<(u64, u32)> = const { core::cell::Cell::new((0, 0)) };
    }
    #[no_mangle]
    extern "C" fn esp_random() -> u32 {
        0x1234_5678
    }
    #[no_mangle]
    extern "C" fn esp_timer_get_time() -> i64 {
        0
    }
    #[no_mangle]
    extern "C" fn lm_mesh_tb(_: i32, _: *mut i64, _: i64) -> i32 {
        0
    }
    // The device key (main.cpp on MbedTLS): a fixed P-256 key on the host's p256.
    fn host_key() -> splanc_mesh::host_keys::HostKey {
        splanc_mesh::host_keys::HostKey::from_seed(0x3170)
    }
    #[no_mangle]
    extern "C" fn lm_mesh_device_key(out: *mut u8) -> u32 {
        use splanc_mesh::crypto::DeviceKey;
        unsafe { core::ptr::copy_nonoverlapping(host_key().public_key().as_ptr(), out, 65) };
        1
    }
    #[no_mangle]
    extern "C" fn lm_mesh_ecdh(peer: *const u8, out: *mut u8) -> u32 {
        use splanc_mesh::crypto::DeviceKey;
        let p = unsafe { *(peer as *const [u8; 65]) };
        match host_key().ecdh(&p) {
            Some(x) => {
                unsafe { core::ptr::copy_nonoverlapping(x.as_ptr(), out, 32) };
                1
            }
            None => 0,
        }
    }
}

#[cfg(test)]
mod tests {
    /// The build check: a state exactly at the limit passes, one byte more does not.
    #[test]
    fn the_mesh_state_may_fill_its_piece_and_no_more() {
        let max = super::state_max(super::BLOCK_PIECE);
        assert_eq!(max % 16, 0);
        super::check_state(max);
        let e = std::panic::catch_unwind(|| super::check_state(max + 1)).unwrap_err();
        assert_eq!(e.downcast_ref::<String>().unwrap(), "the mesh state is 000001 B over its budget: see BLOCK_PIECE");
        assert_eq!(&super::over_text(1_032)[..], b"the mesh state is 001032 B over its budget: see BLOCK_PIECE");
    }

    /// The test heap (stubs' heap_caps_*): allocations that fail on purpose, and frees
    /// counted. Per thread, as the tests run in parallel.
    pub(crate) mod heap {
        use std::cell::Cell;
        std::thread_local! {
            static FAIL: Cell<u32> = const { Cell::new(0) };
            static FREES: Cell<u32> = const { Cell::new(0) };
        }
        /// The next `n` allocations on this thread fail.
        pub fn fail_next(n: u32) {
            FAIL.with(|f| f.set(n));
        }
        pub fn take_failure() -> bool {
            FAIL.with(|f| {
                let n = f.get();
                f.set(n.saturating_sub(1));
                n > 0
            })
        }
        pub fn count_free() {
            FREES.with(|f| f.set(f.get() + 1));
        }
        /// Frees so far on this thread.
        pub fn frees() -> u32 {
            FREES.with(|f| f.get())
        }
    }

    use super::*;

    /// Discovery pauses for one phone after another (#2241): one save per boot, the counter
    /// only rises, hellos still go out; a power cut right after a pause starts at the mark in
    /// flash; a mesh that had a key, or gets a stored one, starts there too.
    #[test]
    fn a_paused_discovery_keeps_its_counter_and_saves_once_per_boot() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x71];
        let flash = || crate::stubs::FLASH_MARK.with(|f| f.get());
        let saves0 = flash().1;
        let mut t = 0i64;
        let mut visit = |last: &mut u64, provision: bool| unsafe {
            let m = ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, flash().0, t);
            assert!(!m.is_null());
            ns_mesh_set(m, 14, 1);
            (*m).stack.disco.hello = true;
            if provision {
                ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, t);
            }
            let start = (*m).stack.node.guard.current_counter();
            assert!(start >= *last, "{start} after {last}");
            for _ in 0..if provision { 1_200 } else { 600 } {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let now = (*m).stack.node.guard.current_counter();
            assert!(now > start, "nothing was sent from {start}");
            assert!(now <= flash().0, "{now} is past the mark");
            *last = now;
            ns_mesh_destroy(m);
            start
        };
        let mut last = 0;
        for boot in 1..=3u32 {
            for pause in 0..40 {
                let before = last;
                let start = visit(&mut last, false);
                if pause > 0 {
                    assert_eq!(start, before, "goes on where it stopped");
                }
                assert_eq!(flash().1 - saves0, boot, "one save per boot (pause {pause})");
            }
            unsafe { swap_counter(NO_COUNTER) }; // the power goes right after a pause
        }
        // It joins a mesh, and is turned off: nothing is kept, the next starts at the mark.
        visit(&mut last, true);
        let mark = flash().0;
        assert_eq!(visit(&mut last, false), mark);
        // Another mark in flash than the one the kept block belongs to: not used.
        crate::stubs::FLASH_MARK.with(|f| f.set((mark + 5 * splanc_mesh::envelope::COUNTER_BLOCK, f.get().1)));
        let mark = flash().0;
        assert_eq!(visit(&mut last, false), mark);
    }

    /// SCRATCH_NEED is what the stack asks for (Node::scratch_len), so the 720 B scratch
    /// covers every tick.
    #[test]
    fn the_tick_scratch_is_sized_to_the_stacks_need() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x76];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
        assert!(!m.is_null());
        unsafe {
            assert_eq!((*m).stack.scratch_len(), SCRATCH_NEED);
            ns_mesh_destroy(m);
        }
    }

    /// Mesh-only (design §18) over the FFI: `ns_mesh_get(12)` is where the transport camps
    /// the radio (home, then a sweep when the mesh goes quiet); `ns_mesh_set(30)` turns it
    /// off and on, and each change is persisted.
    #[test]
    fn an_invited_membership_is_kept_and_a_dev_one_is_not() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x72];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
        unsafe {
            ns_mesh_dev_provision(m, 0x5350_4C34, [7u8; 32].as_ptr(), 6, 0);
            assert!(!invited_unsaved(&*m), "the dev key is never persisted (desk #67)");
            let c = Credentials { mesh_id: 0x5350_4C35, channel: 6, mode: Mode::Closed, admin_key: Some([3; 65]), ..Default::default() };
            (*m).stack.leave();
            (*m).stack.provision(0, &c, ProvisionSource::Invited);
            assert!(invited_unsaved(&*m), "an invited join is a real one: kept at Joined");
            (*m).persist = true;
            assert!(!invited_unsaved(&*m));
            ns_mesh_destroy(m);
        }
    }

    /// §18.5: what the look-around rule takes from the firmware: the router, an app's
    /// connection, a timed change.
    #[test]
    fn the_look_around_rule_hears_of_the_router_and_of_holds() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x71];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
        assert!(!m.is_null());
        unsafe {
            ns_mesh_dev_provision(m, 0x5350_4C34, [7u8; 32].as_ptr(), 6, 0);
            ns_mesh_tick(m, 5_000, 6, 0);
            assert!(!(*m).stack.on_router && !(*m).stack.membership.state.unwrap().knows_router);
            ns_mesh_tick(m, 10_000, 6, 6);
            assert!((*m).stack.on_router && (*m).stack.membership.state.unwrap().knows_router);
            ns_mesh_tick(m, 15_000, 6, 0);
            let s = (*m).stack.membership.state.unwrap();
            assert!(!(*m).stack.on_router && s.knows_router, "gone, but known");
            assert!(splanc_mesh::membership::MeshState::decode(&s.encode()).unwrap().knows_router, "kept over a restart");
            for (close, conns, stay) in [(0, 0, false), (1, 0, true), (0, 1, true), (0, 2, true), (0, 0, false)] {
                (*m).conns = conns;
                ns_mesh_set(m, 33, close);
                assert_eq!((*m).stack.stay, stay, "close {close}, conns {conns}");
            }
        }
    }

    #[test]
    fn a_camped_member_tells_the_transport_its_channel() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x71];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
        assert!(!m.is_null());
        unsafe {
            assert_eq!(ns_mesh_get(m, 16), 0, "no mesh: no camp");
            ns_mesh_dev_provision(m, 0x5350_4C34, [7u8; 32].as_ptr(), 6, 0);
            assert_eq!(ns_mesh_get(m, 16), 0, "provisioned by the app: joins Wi-Fi");
            (*m).dirty = false;
            assert_eq!(ns_mesh_set(m, 30, 1), 1);
            assert!((*m).dirty, "camp is persisted");
            assert_eq!(ns_mesh_set(m, 30, 1), 0, "unchanged");
            assert_eq!(ns_mesh_get(m, 16), 6, "camps on the mesh channel before any tick");
            let mut t = 0;
            while t < 3_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 6, 0);
            }
            assert_eq!(ns_mesh_get(m, 16), 6);
            // Nothing of the mesh heard for 8 s: the sweep stays on home two advert periods
            // more, then starts on 1 (1/6/11 first, home skipped).
            while t < splanc_mesh::camp::CAMP_LOST_US + 10_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 6, 0);
            }
            assert!((*m).stack.camp.sweeping());
            assert_eq!(ns_mesh_get(m, 16), 6, "sweeping: home first");
            while t < splanc_mesh::camp::CAMP_LOST_US + splanc_mesh::camp::HOME_DWELL_US + 20_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 6, 0);
            }
            assert_eq!(ns_mesh_get(m, 16), 1, "sweeping");
            assert_eq!(ns_mesh_set(m, 30, 0), 1);
            ns_mesh_tick(m, t + 5_000, 1, 0);
            assert_eq!(ns_mesh_get(m, 16), 0, "camp off: the transport joins Wi-Fi again");
            // The HITL's hook: a new home with nothing heard there sweeps at once.
            assert_eq!(ns_mesh_set(m, 31, 13), 0, "not camping: no home to move");
            ns_mesh_set(m, 30, 1);
            assert_eq!(ns_mesh_set(m, 31, 13), 1);
            assert_eq!((*m).stack.membership.state.unwrap().channel, 13);
            // (Camp was just turned back on: its lost clock starts now.)
            let t2 = t + 10_000 + splanc_mesh::camp::CAMP_LOST_US + splanc_mesh::camp::HOME_DWELL_US + 10_000;
            while t < t2 {
                t += 5_000;
                ns_mesh_tick(m, t, 13, 0);
            }
            assert_eq!(ns_mesh_get(m, 16), 1, "lost on 13: sweeping from 1 after the home dwell");
        }
    }

    /// A lamp the app added, with no router (design §18.5): it looks for the mesh's channel
    /// without becoming a mesh-only one, and stops as soon as the transport says so.
    #[test]
    fn a_lamp_without_a_router_looks_for_the_mesh() {
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x73];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
        unsafe {
            ns_mesh_set(m, 32, 1);
            ns_mesh_tick(m, 5_000, 6, 0);
            assert_eq!(ns_mesh_get(m, 20), 0, "in no mesh: nothing to look for");
            ns_mesh_dev_provision(m, 0x5350_4C34, [7u8; 32].as_ptr(), 6, 0);
            let mut t = 5_000;
            let mut seen = std::collections::BTreeSet::new();
            while t < 30_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 6, 0);
                seen.insert(ns_mesh_get(m, 20));
            }
            assert!((1..=13).all(|c| seen.contains(&c)), "{seen:?}");
            assert_eq!(ns_mesh_get(m, 16), 0, "not mesh-only: it still joins its router");
            assert!(!(*m).stack.membership.state.unwrap().camp);
            ns_mesh_set(m, 32, 0);
            ns_mesh_tick(m, t + 5_000, 6, 0);
            assert_eq!(ns_mesh_get(m, 20), 0, "the router is back");
            ns_mesh_destroy(m);
        }
    }

    /// Create, provision with the dev key, tick to membership, report, destroy: the FFI
    /// surface the transport drives, on the host.
    #[test]
    fn lifecycle_over_the_ffi() {
        let mut block = vec![0u8; ns_mesh_size() as usize + 3];
        let raw = unsafe { block.as_mut_ptr().add(3) };
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        let m = unsafe { ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        assert!(!m.is_null());
        assert_eq!(m as usize % ALIGN, 0);
        unsafe {
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member());
            assert!((*m).counter_writes >= 1, "the counter mark was persisted before use");
            let mut out = [0u8; 600];
            let n = ns_mesh_report(m, 0, 0, out.as_mut_ptr(), out.len() as u32, t);
            let line = core::str::from_utf8(&out[..n as usize]).unwrap();
            assert!(line.starts_with("[mesh] info id=3170 phase=member"), "{line}");
            assert_eq!(ns_mesh_report(m, 1, 0, out.as_mut_ptr(), out.len() as u32, t), 0, "no neighbours");
            // MESH TIME (group 5) and MESH RANGE (group 7) each print their own lines: ranging
            // once sat in group 5 and its arms hid [mt] time / [mt] wall (since #651).
            let mut line_of = |what: u32, idx: u32| {
                let n = ns_mesh_report(m, what, idx, out.as_mut_ptr(), out.len() as u32, t);
                std::string::String::from_utf8(out[..n as usize].to_vec()).unwrap()
            };
            // MESH INFO, printed the way the console does (until the first empty line): every
            // line is there, found by its tag (consumers never index it).
            let info: std::vec::Vec<std::string::String> =
                (0..REPORT_MAX_LINES).map(|i| line_of(0, i)).take_while(|l| !l.is_empty()).collect();
            for tag in ["[mesh] info ", "[mesh] gw ", "[mesh] ip on=", "[disc] "] {
                assert!(info.iter().any(|l| l.starts_with(tag)), "MESH INFO has no {tag:?} line: {info:#?}");
            }
            assert_eq!(line_of(0, info.len() as u32), "", "MESH INFO ends at its first empty line");
            let time = line_of(5, 0);
            assert!(time.starts_with("[mt] time st="), "{time}");
            let wall = line_of(5, 1);
            assert!(wall.starts_with("[mt] wall gen="), "{wall}");
            assert_eq!(line_of(5, 2), "", "MESH TIME has two group-5 lines");
            let range = line_of(7, 0);
            assert!(range.starts_with("[mesh] range self on=0 "), "{range}");
            assert_eq!(line_of(7, 1), "", "no ranged neighbours");
            let mut log = [0u8; LOG];
            let n = ns_mesh_take_log(m, log.as_mut_ptr(), LOG as u32) as usize;
            assert!(core::str::from_utf8(&log[..n]).unwrap().contains("[mesh] member id=3170"));
            assert_eq!(ns_mesh_set(m, 0, 0), 1);
            assert_eq!(ns_mesh_set(m, 1, 0x55), 0, "not a rate code");
            assert_eq!(ns_mesh_test(m, 0xFFFF, 16, 1, 1000, 20, 0, 1, t), 0, "CONTROL is admin-class");
            assert_eq!(ns_mesh_test(m, 0xFFFF, 18, 3, 1000, 20, 0, 1, t), 1);
            // Topics (MESH TOPICS): no sensor and no driver here (the stubs), nothing goes out;
            // synthetic IMU values go at the pacer's 20 Hz, one hop.
            let tx_line = |m: *mut Mesh, t: i64| {
                let mut out = [0u8; 600];
                let n = ns_mesh_report(m, 8, 0, out.as_mut_ptr(), out.len() as u32, t);
                std::string::String::from_utf8(out[..n as usize].to_vec()).unwrap()
            };
            let mut t = t;
            for _ in 0..200 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!(tx_line(m, t).starts_with("[mesh] topic tx hz=20 scope=local fake=0 tx=0 "), "{}", tx_line(m, t));
            // The neighbour topics are posted locally every 250 ms while an effect reads them:
            // none so far; then a reader, no neighbours, no distance.
            assert!(!crate::test_topics::POSTS.with(|p| p.borrow().iter().any(|p| p.0.starts_with("mesh/"))), "nobody reads them");
            crate::test_topics::READS.with(|r| r.set(mesh_topic::READS_PEERS | mesh_topic::READS_NEAREST));
            for _ in 0..60 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            crate::test_topics::READS.with(|r| r.set(0));
            let posts = crate::test_topics::POSTS.with(|p| p.borrow().clone());
            let peers = posts.iter().rev().find(|p| p.0 == "mesh/peers").expect("mesh/peers posted");
            assert_eq!((peers.1.as_slice(), peers.2), (&[0.0f32][..], 0));
            let near = posts.iter().rev().find(|p| p.0 == "mesh/nearest").expect("mesh/nearest posted");
            assert_eq!(near.1, std::vec![0.0, 0.0, 0.0, -1.0]);
            assert_eq!(ns_mesh_set(m, 41, 1), 1);
            for _ in 0..200 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let l = tx_line(m, t);
            let tx: u32 = l.split(" tx=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            let refused: u32 = l.split("refused=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            assert!(tx + refused >= 19 && tx + refused <= 21, "1 s at 20 Hz: {l}");
            assert!(tx > 0, "{l}");
            let bytes: u32 = l.split("bytes=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap();
            assert_eq!(bytes, 158 * tx, "the IMU's seven topics per packet: {l}");
            // The member records' mesh rows (DEVICE_LOG_MEMBER): the publisher row, then the
            // seven IMU topics it sends, one hop; nothing heard.
            let row = |m: *mut Mesh, k: u32, t: i64| {
                let mut r = [0u8; member_record::SIZE];
                (mesh_gw::ns_mesh_member_row(m, k, t, r.as_mut_ptr()) == 1).then_some(r)
            };
            let p = row(m, 0, t).expect("publisher row");
            assert_eq!(&p[..4], &[member_record::K_PUBLISHER, 2, 20, 0], "20 Hz, one hop, synthetic");
            let q = row(m, 1, t).expect("imu/quat row");
            assert_eq!(&q[..4], &[member_record::K_TOPIC, member_record::ROLE_PUBLISHES, 4, 0]);
            assert_eq!((q[16], &q[17..25]), (8, &b"imu/quat"[..]));
            assert!(row(m, 7, t).is_some() && row(m, 8, t).is_none(), "seven published, none heard");
            // set_topic{publish} (the pool's settings, read each tick): 10 Hz, flooded, under
            // a prefix; a prefix still fits the seven topics in one packet up to 4 bytes.
            crate::test_topics::PUB.with(|p| *p.borrow_mut() = (1, 10, true, b"r/".to_vec()));
            for _ in 0..100 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let p = row(m, 0, t).expect("publisher row");
            assert_eq!(&p[..4], &[member_record::K_PUBLISHER, 3, 10, 0]);
            assert_eq!((p[12], &p[13..15]), (2, &b"r/"[..]));
            let q = row(m, 1, t).expect("r/imu/quat row");
            assert_eq!((q[3], q[16], &q[17..27]), (1, 10, &b"r/imu/quat"[..]));
            assert!(tx_line(m, t).starts_with("[mesh] topic tx hz=10 scope=mesh "), "{}", tx_line(m, t));
            // A longer prefix, and a driver's topics next to the IMU's: more than one packet
            // holds. They take turns (#2369): each one goes out, and its row gives its own age
            // and rate, half the packets' here.
            crate::test_topics::LOCALS.with(|l| *l.borrow_mut() = std::vec![("pad/taps".into(), 1.0, 1), ("pad/name_too_long_now".into(), 1.0, 1)]);
            crate::test_topics::PUB.with(|p| *p.borrow_mut() = (2, 20, false, b"rock/".to_vec()));
            for _ in 0..1200 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let names: std::vec::Vec<_> = (1..=8).map(|k| row(m, k, t).unwrap()).map(|r| r[17..17 + r[16] as usize].to_vec()).collect();
            assert_eq!(names[0], b"rock/imu/quat");
            assert_eq!(names[6..], [b"rock/imu/shake_count".to_vec(), b"rock/pad/taps".to_vec()]);
            assert!(row(m, 9, t).is_none(), "a name too long to publish is not listed");
            for k in 1..=8 {
                let r = row(m, k, t).unwrap();
                let (rate, age) = (u16::from_le_bytes([r[6], r[7]]), u32::from_le_bytes([r[8], r[9], r[10], r[11]]));
                assert!((90..=210).contains(&rate) && age <= 110, "row {k}: rate x10 {rate}, age {age} ms");
            }
            // At rest (no synthetic IMU, the driver's value unchanged): keepalives only, also
            // with the topic that can never go out.
            assert_eq!(ns_mesh_set(m, 41, 0), 1);
            let sent = |l: std::string::String| -> u32 { l.split(" tx=").nth(1).unwrap().split(' ').next().unwrap().parse().unwrap() };
            let before = sent(tx_line(m, t));
            for _ in 0..800 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let n = sent(tx_line(m, t)) - before;
            assert!((7..=9).contains(&n), "4 s at rest: {n} packets");
            crate::test_topics::LOCALS.with(|l| l.borrow_mut().clear());
            assert_eq!(ns_mesh_set(m, 41, 1), 1);
            crate::test_topics::PUB.with(|p| *p.borrow_mut() = (3, 20, false, std::vec::Vec::new()));
            for _ in 0..10 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert_eq!(ns_mesh_set(m, 40, 0), 1);
            let n = ns_mesh_report(m, 8, 1, out.as_mut_ptr(), out.len() as u32, t);
            assert!(core::str::from_utf8(&out[..n as usize]).unwrap().starts_with("[mesh] topic rx k=0 n=0 "));
            assert_eq!(ns_mesh_set(m, 43, 1), 1, "scope mesh");
            assert_eq!(ns_mesh_report(m, 8, 1 + 4, out.as_mut_ptr(), out.len() as u32, t), 0, "no topics heard");
            assert_eq!(ns_mesh_destroy(m), raw);
        }
    }

    /// The topic state is an allocation of its own, not part of MESH ON's block (the block a
    /// re-form must find in one piece), and only a lamp that uses topics has one: a mesh with
    /// no topic users never makes it (no publication, no subscriber, no query; a topic packet
    /// from another member is dropped). A subscriber makes it when a packet comes; it is freed
    /// at MESH OFF and made again after the re-form, where topics are published and received
    /// as before. With no room for it, topics are unavailable (logged, `MESH TOPIC` settings
    /// refused, `MESH TOPICS` says so) and the mesh goes on.
    #[test]
    fn topic_state_only_for_topic_users_and_off_the_block() {
        use splanc_mesh::topic::{Header, Scope, Writer};
        let mut block = vec![0u8; ns_mesh_size() as usize + 3];
        let raw = unsafe { block.as_mut_ptr().add(3) };
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        let line = |m: *mut Mesh, idx: u32, t: i64| -> std::string::String {
            let mut out = [0u8; 600];
            let n = unsafe { ns_mesh_report(m, 8, idx, out.as_mut_ptr(), out.len() as u32, t) };
            std::string::String::from_utf8(out[..n as usize].to_vec()).unwrap()
        };
        let tx_count = |l: &str| -> u32 { l.split(" tx=").nth(1).map_or(0, |x| x.split(' ').next().unwrap().parse().unwrap()) };
        let packet = |seq: u16| {
            let mut b = [0u8; P];
            let mut w = Writer::new(&mut b, Header::new(seq, None, Scope::Local, false)).unwrap();
            assert!(w.push(b"rock/spin", &[1.0, 2.0, 3.0]));
            let n = w.len();
            (b, n)
        };
        crate::test_topics::READS.with(|r| r.set(0));
        unsafe {
            // What MESH OFF frees of its own (the mesh's small allocations: the BLE leg, the
            // event log), without topic state: the counts below are on top of it.
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            let own = crate::tests::heap::frees() - frees;
            // 1. No topic users: a member for 30 s, packets from a publisher arriving, and no
            // topic state ever; no neighbour topics posted either.
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            let posts_before = crate::test_topics::POSTS.with(|p| p.borrow().len());
            let mut t = 0;
            while t < 30_000_000 {
                t += 5_000;
                if t % 500_000 == 0 {
                    (*m).topics.want(); // the tick's receive saw a topic packet
                }
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member());
            assert!((*m).topics.get().is_none() && !(*m).topics.failed(), "no topic user, no topic state");
            assert_eq!(crate::test_topics::POSTS.with(|p| p.borrow().len()), posts_before, "nothing posted");
            // 2. A loaded effect subscribes: the next packet makes the state (after the tick),
            // and the one after is received.
            crate::test_topics::READS.with(|r| r.set(mesh_topic::READS_MESH));
            (*m).topics.want();
            mesh_topic::drain_inbox(&mut *m, t);
            assert!((*m).topics.get().is_some(), "a subscriber makes it");
            let (b, n) = packet(1);
            mesh_topic::rx(&mut *m, t, 0x4b1d, &b[..n]);
            assert!(line(m, 1, t).starts_with("[mesh] topic rx k=0 n=1 from=4b1d "), "{}", line(m, 1, t));
            crate::test_topics::READS.with(|r| r.set(0));
            // 3. MESH OFF frees it (one free past the mesh's own); MESH ON again in the same
            // block.
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            assert_eq!(crate::tests::heap::frees(), frees + own + 1, "the topic state freed with the mesh");
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            assert!((*m).topics.get().is_none(), "the re-formed mesh starts without it");
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            // 4. After the re-form: a setting (synthetic IMU values) makes it; topics go out at
            // 20 Hz; a query lists what is heard.
            assert_eq!(ns_mesh_set(m, 41, 1), 1);
            let mut t = 0;
            while t < 7_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            let l = line(m, 0, t);
            assert!(l.starts_with("[mesh] topic tx hz=20 scope=local fake=1 ") && tx_count(&l) > 0, "{l}");
            // Nothing goes out while this lamp looks at another channel, the newest at once after.
            use splanc_mesh::camp::{Near, Turn, LOOK_US, NO_CONTACT};
            let mut look = |t: i64| {
                let near = Near { at_us: t, channel: 6, contact: NO_CONTACT };
                (*m).stack.camp.scout(t, 6, Some(near), true, Turn { clock_us: 0, rank: 0, of: 2, hold: false, driven: false });
                mesh_topic::tx(&mut *m, t);
                ((*m).stack.camp.looking(), tx_count(&line(m, 0, t)))
            };
            let sent = tx_count(&l);
            t += 60_000;
            (*m).stack.camp.forget_contact(); // (out of touch: it may look)
            for k in 0..LOOK_US / 50_000 {
                assert_eq!(look(t + k * 50_000), (true, sent), "pass {k} of the look");
            }
            t += LOOK_US;
            assert_eq!(look(t), (false, sent + 1), "back: the newest");
            // Given another mesh in the middle of one: that look is over.
            (*m).stack.camp.forget_contact();
            assert!(look(t).0);
            ns_mesh_dev_provision(m, 0x5350_4C34, [8u8; 32].as_ptr(), 1, t);
            assert!(!(*m).stack.camp.looking() && !(*m).stack.membership.state.unwrap().knows_router);
            for _ in 0..1_400 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!(tx_count(&line(m, 0, t)) > sent + 2, "topics go out in the new mesh");
            let (b, n) = packet(1);
            mesh_topic::rx(&mut *m, t, 0x4b1d, &b[..n]);
            let k = 1 + splanc_mesh::topic::ORIGINS as u32;
            assert!(line(m, k, t).starts_with("[mesh] topic name=rock/spin width=3 from=4b1d"), "{}", line(m, k, t));
            assert_eq!(ns_mesh_destroy(m), raw);
            // 5. No room: the mesh forms and ticks; topics say no_memory, settings are refused,
            // no retry until the next MESH ON.
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            crate::tests::heap::fail_next(1);
            assert_eq!(ns_mesh_set(m, 41, 1), 0, "no room: refused");
            assert!((*m).topics.failed());
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member(), "the mesh does not need topics");
            assert!(line(m, 0, t).starts_with("[mesh] topic state=no_memory peers=0 nearest_milli=0,0,0,-1000"), "{}", line(m, 0, t));
            assert_eq!(ns_mesh_set(m, 41, 1), 0);
            assert!((*m).topics.get().is_none(), "no retry");
            let mut log = [0u8; LOG];
            let n = ns_mesh_take_log(m, log.as_mut_ptr(), LOG as u32) as usize;
            let log = core::str::from_utf8(&log[..n]).unwrap();
            assert!(log.contains("[mesh] topics: no room for their state"), "{log}");
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            assert_eq!(crate::tests::heap::frees(), frees + own, "no topic state to free");
        }
    }

    /// The test receive counters (MESH TESTRX, ~890 B) are not in MESH ON's block: a mesh has
    /// none until MESH TESTRESET makes them (and reports none), a second reset clears them in
    /// the same allocation, MESH OFF frees them, and with no room the reset says so (logged)
    /// and the mesh goes on without them.
    #[test]
    fn test_counters_only_after_testreset_and_off_the_block() {
        let mut block = vec![0u8; ns_mesh_size() as usize + 3];
        let raw = unsafe { block.as_mut_ptr().add(3) };
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        let line = |m: *mut Mesh, idx: u32| -> std::string::String {
            let mut out = [0u8; 300];
            let n = unsafe { ns_mesh_report(m, 4, idx, out.as_mut_ptr(), out.len() as u32, 0) };
            std::string::String::from_utf8(out[..n as usize].to_vec()).unwrap()
        };
        unsafe {
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            let own = crate::tests::heap::frees() - frees;
            // 1. None at MESH ON: nothing to report.
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            assert!((*m).test_rx.is_none());
            assert_eq!(line(m, 0), "");
            // 2. TESTRESET makes them; a packet counts.
            assert_eq!(ns_mesh_test_reset(m), 1);
            let at = (*m).test_rx.as_deref().map(|r| r as *const TestRxs);
            assert!(note_test((*m).test_rx.as_deref_mut().unwrap(), 7, 1, 18, 0));
            assert!(line(m, 0).starts_with("[mesh] testrx from=0007 tag=1 port=18 uniq=1 dups=0 "), "{}", line(m, 0));
            // 3. A second reset clears them in place.
            assert_eq!(ns_mesh_test_reset(m), 1);
            assert_eq!((*m).test_rx.as_deref().map(|r| r as *const TestRxs), at, "same allocation");
            assert_eq!(line(m, 0), "", "cleared");
            // 4. MESH OFF frees them (one free past the mesh's own).
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            assert_eq!(crate::tests::heap::frees(), frees + own + 1, "the counters freed with the mesh");
            // 5. No room: refused and logged, the mesh goes on; MESH OFF frees only its own.
            let m = ns_mesh_create(raw, ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            ns_mesh_dev_provision(m, 0x5350_4C33, [7u8; 32].as_ptr(), 1, 0);
            crate::tests::heap::fail_next(1);
            assert_eq!(ns_mesh_test_reset(m), 0, "no room");
            assert!((*m).test_rx.is_none());
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member(), "the mesh does not need them");
            let mut log = [0u8; LOG];
            let n = ns_mesh_take_log(m, log.as_mut_ptr(), LOG as u32) as usize;
            let log = core::str::from_utf8(&log[..n]).unwrap();
            assert!(log.contains("[mesh] testreset: no room for the test counters"), "{log}");
            let frees = crate::tests::heap::frees();
            assert_eq!(ns_mesh_destroy(m), raw);
            assert_eq!(crate::tests::heap::frees(), frees + own, "nothing more to free");
        }
    }

    /// M7 over the FFI: the app's mesh_admin provisions (persisted), the admin's grant unlocks
    /// the connection, leave needs it, and the stored bytes restore the membership.
    #[test]
    fn mesh_admin_provision_unlock_leave_restore() {
        use splanc_mesh::crypto::DeviceKey;
        use splanc_mesh::host_keys::AdminSigner;
        fn frame(op: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 400];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(101, |a| a.msg(op, body));
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        let app = |m: *mut Mesh, conn: u32, f: &[u8]| -> std::vec::Vec<u8> {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, 0, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            assert!(n > 0, "a reply");
            out[..n as usize].to_vec()
        };
        // ServerMessage{mesh{admin{op, error}}}: the error byte, 0 if absent (OK).
        let error = |r: &[u8]| -> u8 {
            // Before the provisioner token (field 4, 16 bytes), whose bytes could look like a tag.
            let r = &r[..r.windows(2).position(|w| w == [0x22, 16]).unwrap_or(r.len())];
            r.windows(1).zip(r.iter().skip(1)).find(|(w, _)| w[0] == 0x10).map_or(0, |(_, e)| *e)
        };
        const MESH: u32 = 0x5350_4c37;
        let admin = AdminSigner::from_secret(b"m7-admin-secret!", MESH);
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        // Still waiting to be admitted (no site secret, no key yet): the admin unlocks this
        // connection all the same and takes the lamp out again.
        {
            let mut block = vec![0u8; ns_mesh_size() as usize];
            let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
            let pk = admin.public();
            let bare = frame(mesh_gw::op::PROVISION, |p| {
                p.u(1, MESH.into());
                p.bytes(3, &pk);
            });
            assert_eq!(error(&app(m, 1, &bare)), 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                unsafe { ns_mesh_tick(m, t, 1, 1) };
            }
            let (me, dk) = unsafe {
                assert_eq!((*m).stack.membership.phase(), splanc_mesh::membership::Phase::Joining);
                ((*m).stack.me(), (*m).stack.dev.public_key())
            };
            let leave = frame(mesh_gw::op::LEAVE, |_| {});
            assert_eq!(error(&app(m, 1, &leave)) as u32, mesh_gw::aerr::LOCKED);
            let mut gb = [0u8; 200];
            let gn = splanc_mesh::admin::SessionMsg::Grant(admin.grant(MESH, 7, me, dk, 3_600)).encode(&mut gb).unwrap();
            assert_eq!(error(&app(m, 1, &frame(mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..gn])))), 0);
            assert_eq!(error(&app(m, 1, &leave)), 0);
            unsafe {
                assert!((*m).stack.membership.state.is_none());
                ns_mesh_destroy(m);
            }
        }
        // Set up with a wrong site secret, before and after a restart: the app still gets its state,
        // which says that it isn't in the mesh, another connection may do nothing, and the
        // owner's takes it out and sets it up again.
        for restart in [false, true] {
            use splanc_mesh::membership::SUSPECT_BAD;
            // ServerMessage{mesh{state}}: on, member, phase, site secret.
            fn varints(mut b: &[u8]) -> std::collections::BTreeMap<u64, u64> {
                fn num(b: &mut &[u8]) -> u64 {
                    let (mut v, mut n) = (0, 0);
                    loop {
                        let x = b[0];
                        *b = &b[1..];
                        v |= u64::from(x & 0x7f) << n;
                        n += 7;
                        if x < 0x80 {
                            return v;
                        }
                    }
                }
                let mut out = std::collections::BTreeMap::new();
                let mut depth = 0;
                while !b.is_empty() {
                    let k = num(&mut b);
                    match k & 7 {
                        0 => {
                            let v = num(&mut b);
                            out.insert(k >> 3, v);
                        }
                        2 => {
                            let l = num(&mut b) as usize;
                            if depth < 2 {
                                (b, depth) = (&b[..l], depth + 1);
                            } else {
                                b = &b[l..];
                            }
                        }
                        5 => b = &b[4..],
                        x => panic!("wire type {x}"),
                    }
                }
                out
            }
            let seen = |m: *mut Mesh| {
                let v = varints(&app(m, 1, &[0xa2, 0x06, 0x00]));
                [1, 2, 14, 17].map(|k| v.get(&k).copied().unwrap_or(0))
            };
            let set_up = |secret: u8| {
                frame(mesh_gw::op::PROVISION, |p| {
                    p.u(1, MESH.into());
                    p.bytes(2, &[secret; 32]);
                    p.bytes(3, &admin.public());
                })
            };
            let mut block = vec![0u8; ns_mesh_size() as usize];
            let mut m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
            assert_eq!(error(&app(m, 1, &set_up(0x99))), 0);
            if restart {
                let mut st = vec![0u8; ns_mesh_state_len() as usize];
                unsafe {
                    ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32);
                    ns_mesh_destroy(m);
                    m = ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
                    assert_eq!(ns_mesh_restore(m, st.as_ptr(), st.len() as u32, 0), 1);
                }
            }
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                unsafe {
                    if t <= i64::from(SUSPECT_BAD) * 5_000 {
                        (*m).stack.membership.note_rx(false);
                    }
                    ns_mesh_tick(m, t, 1, 1);
                }
            }
            assert_eq!(seen(m), [1, 0, 2, 1], "on, no member, joining, holds a secret; restart={restart}");
            let leave = frame(mesh_gw::op::LEAVE, |_| {});
            assert_eq!(error(&app(m, 2, &leave)) as u32, mesh_gw::aerr::LOCKED);
            assert_eq!(error(&app(m, 2, &set_up(0x51))) as u32, mesh_gw::aerr::LOCKED);
            let (me, dk) = unsafe { ((*m).stack.me(), (*m).stack.dev.public_key()) };
            let mut gb = [0u8; 200];
            let gn = splanc_mesh::admin::SessionMsg::Grant(admin.grant(MESH, 7, me, dk, 3_600)).encode(&mut gb).unwrap();
            assert_eq!(error(&app(m, 1, &frame(mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..gn])))), 0);
            assert_eq!(error(&app(m, 1, &set_up(0x51))), 0, "set up again");
            unsafe {
                let s = (*m).stack.membership.state.unwrap();
                assert_eq!((s.site_secret, (*m).stack.membership.reads_nothing()), (Some([0x51; 32]), false));
                ns_mesh_destroy(m);
            }
        }
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        assert!(!m.is_null());
        let pk = admin.public();
        let prov = frame(mesh_gw::op::PROVISION, |p| {
            p.u(1, MESH.into());
            p.bytes(2, &[0x51; 32]);
            p.bytes(3, &pk);
        });
        assert_eq!(error(&app(m, 1, &prov)), 0);
        unsafe {
            assert_eq!(ns_mesh_get(m, 9), 1, "to persist");
            let mut st = vec![0u8; ns_mesh_state_len() as usize];
            assert_eq!(ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32), RECORD_LEN as i32);
            assert_eq!(ns_mesh_get(m, 9), 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member());
            assert!(!(*m).stack.envelope_trust(), "an admin key");
            // Leave (or re-provision) needs a grant on a fixture that holds an admin key.
            let leave = frame(mesh_gw::op::LEAVE, |_| {});
            assert_eq!(error(&app(m, 1, &leave)) as u32, mesh_gw::aerr::LOCKED);
            // A grant for this fixture's device key (the TLS key: the host stub's).
            let me = (*m).stack.me();
            let dk = (*m).stack.dev.public_key();
            let g = admin.grant(MESH, 7, me, dk, 3_600);
            let mut gb = [0u8; 200];
            let gn = splanc_mesh::admin::SessionMsg::Grant(g).encode(&mut gb).unwrap();
            let unlock = frame(mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..gn]));
            assert_eq!(error(&app(m, 1, &unlock)), 0);
            assert!((*m).stack.signing_session(1));
            // A grant signed by someone else, on another connection: refused, then locked out.
            let rogue = AdminSigner::from_secret(b"not-the-admin!!!", MESH).grant(MESH, 8, me, dk, 3_600);
            let gn2 = splanc_mesh::admin::SessionMsg::Grant(rogue).encode(&mut gb).unwrap();
            let bad = frame(mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..gn2]));
            assert_eq!(error(&app(m, 2, &bad)) as u32, mesh_gw::aerr::BAD_GRANT);
            assert_eq!(error(&app(m, 2, &bad)) as u32, mesh_gw::aerr::LOCKED_OUT);
            // get_mesh lists the membership: mode, phase, the device key, the session.
            let state = app(m, 1, &[0xa2, 0x06, 0x00]);
            assert!(state.windows(dk.len()).any(|w| w == dk), "device key in the state");
            // The grant's connection may leave: state erased, the mesh turns off.
            assert_eq!(error(&app(m, 1, &leave)), 0);
            assert_eq!(ns_mesh_get(m, 7), 1, "wants off");
            assert_eq!(ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32), -1, "erase");
            assert_eq!(ns_mesh_destroy(m), block.as_mut_ptr());
            // The stored bytes bring the membership back in a fresh mesh.
            let mut block2 = vec![0u8; ns_mesh_size() as usize];
            let m2 = ns_mesh_create(block2.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            assert_eq!(ns_mesh_restore(m2, st.as_ptr(), 10, 0), 0, "torn");
            assert_eq!(ns_mesh_restore(m2, st.as_ptr(), st.len() as u32, 0), 1);
            let s = (*m2).stack.membership.state.unwrap();
            assert_eq!((s.mesh_id, s.admin_key, s.site_secret), (MESH, Some(pk), Some([0x51; 32])));
            ns_mesh_destroy(m2);
        }
    }

    /// Every way into a mesh limits the neighbour list to it, clears it of the lamps of other
    /// meshes heard before, and opens the IP leg, without a restart (#2518: an invited lamp kept
    /// all of them); a key change keeps the list; every way out lets the lamp hear anyone again.
    #[test]
    fn the_neighbour_list_follows_the_mesh_on_every_route() {
        use splanc_mesh::envelope::{seal, Header, MicLen};
        use ledmapper_netstack::p2p;
        const OURS: u32 = 0x5350_4c39;
        const OTHER: u32 = 0x0b0b_0b0b;
        fn frame(mesh_id: u32, i: u16, seq: u16) -> std::vec::Vec<u8> {
            let (mut env, mut f) = ([0u8; 64], [0u8; 300]);
            let h = Header { mesh_id, epoch: 1, src: 0x7000 + i, counter: 7, long: true };
            let n = seal(&[9; 16], MicLen::M8, &h, b"hello", &mut env).unwrap();
            let sa = [2, 0x77, 0, 0, 0, i as u8];
            let n = p2p::encode(&p2p::BROADCAST, &sa, seq, p2p::KIND_MESH_V1, &env[..n], &mut f).unwrap();
            f[..n].to_vec()
        }
        fn hear(m: &mut Mesh, t: i64, mesh_id: u32, from: core::ops::Range<u16>) {
            for i in from {
                m.stack.node.backhaul.on_frame(t, &frame(mesh_id, i, (t / 1_000) as u16 & 0xfff), None);
            }
        }
        fn list(m: &Mesh) -> std::vec::Vec<u16> {
            let mut v: std::vec::Vec<u16> = m.stack.node.backhaul.neighbours.iter().flatten().map(|n| n.id - 0x7000).collect();
            v.sort();
            v
        }
        fn ip(m: &mut Mesh, t: i64, mesh_id: u32) -> bool {
            let f = frame(mesh_id, 30, 1);
            unsafe { ns_mesh_ip_rx(m, [192u8, 168, 1, 9].as_ptr(), 4210, core::ptr::null(), f.as_ptr(), f.len() as u32, t) == 1 }
        }
        let cred = |source: ProvisionSource| {
            move |m: &mut Mesh, t: i64| {
                let c = Credentials { mesh_id: OURS, channel: 6, mode: Mode::Closed, admin_key: Some([3; 65]), ..Default::default() };
                m.stack.provision(t, &c, source);
            }
        };
        let app = |m: &mut Mesh, t: i64| {
            let mut b = [0u8; 200];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(101, |a| {
                    a.msg(mesh_gw::op::PROVISION, |p| {
                        p.u(1, OURS.into());
                        p.bytes(2, &[0x51; 32]);
                    })
                });
                w.n
            };
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            assert!(unsafe { mesh_gw::ns_mesh_app(m, 1, b.as_ptr(), n as u32, t, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) } > 0);
        };
        let restart = |m: &mut Mesh, t: i64| {
            let c = Credentials { mesh_id: OURS, channel: 6, mode: Mode::Closed, mesh_key: Some((1, [4; 16])), ..Default::default() };
            m.stack.provision(t, &c, ProvisionSource::App);
            let s = m.stack.membership.state.unwrap().encode();
            m.stack.leave();
            assert_eq!(unsafe { ns_mesh_restore(m, s.as_ptr(), s.len() as u32, t) }, 1);
        };
        let dev = |m: &mut Mesh, t: i64| unsafe { ns_mesh_dev_provision(m, OURS, [7u8; 32].as_ptr(), 6, t) };
        let (invited, open) = (cred(ProvisionSource::Invited), cred(ProvisionSource::Discovered));
        let routes: [(&str, &dyn Fn(&mut Mesh, i64)); 5] = [("start-up", &restart), ("app", &app), ("open mesh", &open), ("invitation", &invited), ("dev key", &dev)];
        for (name, join) in routes {
            let mut block = vec![0u8; ns_mesh_size() as usize];
            let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x73];
            let m = unsafe { &mut *ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 6, 0, 0) };
            let mut t = 1_000_000;
            let mut tick = |m: &mut Mesh| {
                t += 5_000;
                unsafe { ns_mesh_tick(m, t, 6, 0) };
                t
            };
            let t = tick(m);
            // Twice: the second time the lamp has left a mesh.
            for round in 0..2 {
                hear(m, t, OTHER, 0..9);
                assert_eq!(list(m).len(), 8, "{name} {round}: in no mesh it hears everyone, and the list is full");
                assert!(!ip(m, t, OURS), "{name} {round}: no mesh, no IP leg");
                join(m, t);
                let t = tick(m);
                assert_eq!(list(m), [], "{name} {round}: cleared at once");
                hear(m, t, OTHER, 0..9);
                hear(m, t, OURS, 20..22);
                hear(m, t, OTHER, 0..9);
                assert_eq!(list(m), [20, 21], "{name} {round}: its own only");
                assert!(!ip(m, t, OTHER) && ip(m, t, OURS), "{name} {round}: the IP leg is open to its mesh");
                // A new key of the same mesh: nobody is forgotten.
                let e = m.stack.membership.state.as_mut().unwrap();
                (e.epoch, e.mesh_key) = (e.epoch + 1, [8; 16]);
                let t = tick(m);
                assert_eq!(list(m), [20, 21], "{name} {round}: a key change");
                unsafe { ns_mesh_leave(m) };
                let t = tick(m);
                assert_eq!(list(m), [], "{name} {round}: left");
                hear(m, t, OURS, 20..22);
                hear(m, t, OTHER, 0..3);
                assert_eq!(list(m), [0, 1, 2, 20, 21], "{name} {round}: it hears anyone again");
                assert!(!ip(m, t, OURS));
            }
            unsafe { ns_mesh_destroy(m) };
        }
    }

    /// A mesh block restarted (a leave) honours the nonces the last one gave out: the
    /// Nearby lists may still name one (HITL inv-r3/r4: a held invite dropped as stale).
    #[test]
    fn a_restarted_block_honours_the_last_ones_nonces() {
        let mac = [0x02, 0, 0, 0, 0x5e, 0x11];
        let mut block = vec![0u8; ns_mesh_size() as usize];
        unsafe {
            let m = ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            let n = (*m).stack.disco.nonces.current(1_000, &mut || 0x1234_5678);
            assert!((*m).stack.disco.nonces.honours(n));
            ns_mesh_destroy(m);
            let m2 = ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            assert!((*m2).stack.disco.nonces.honours(n), "the old block's nonce is honoured");
            ns_mesh_destroy(m2);
        }
    }

    /// Open mode (mesh.md §7.3a) over the FFI: a fixture in no mesh with discovery on reports
    /// itself not on (the app offers to create / add as when off) and discovering; the mesh
    /// switch is the owner's only: a delegate's connection is refused, the admin's opens the
    /// mesh (applied here, persisted), locked is not offered.
    #[test]
    fn set_mode_is_admin_only_and_discovery_reports_off() {
        use splanc_mesh::admin::{Delegation, SessionMsg, NO_EXPIRY};
        use splanc_mesh::crypto::DeviceKey;
        use splanc_mesh::host_keys::AdminSigner;
        fn frame(op: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 600];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(101, |a| a.msg(op, body));
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        let app = |m: *mut Mesh, conn: u32, f: &[u8]| -> std::vec::Vec<u8> {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, 0, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            assert!(n > 0, "a reply");
            out[..n as usize].to_vec()
        };
        let error = |r: &[u8]| -> u8 {
            let r = &r[..r.windows(2).position(|w| w == [0x22, 16]).unwrap_or(r.len())];
            r.windows(1).zip(r.iter().skip(1)).find(|(w, _)| w[0] == 0x10).map_or(0, |(_, e)| *e)
        };
        const MESH: u32 = 0x5350_4c38;
        let admin = AdminSigner::from_secret(b"m7-admin-secret!", MESH);
        let delegate = AdminSigner::from_secret(b"a delegate's key", MESH);
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x71];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        assert!(!m.is_null());
        unsafe {
            // Discovery: listening, and not "on" to the app (MeshState.on = field 1 absent).
            assert_eq!(ns_mesh_get(m, 10), 0);
            assert_eq!(ns_mesh_set(m, 14, 1), 1);
            assert_eq!((ns_mesh_get(m, 10), ns_mesh_get(m, 11)), (1, 0));
            // ServerMessage.mesh (55) -> MeshInfo.state (2) -> its varint fields.
            fn varint(b: &[u8], o: &mut usize) -> u64 {
                let (mut v, mut s) = (0u64, 0);
                loop {
                    let x = b[*o];
                    *o += 1;
                    v |= u64::from(x & 0x7f) << s;
                    s += 7;
                    if x & 0x80 == 0 {
                        return v;
                    }
                }
            }
            fn field(b: &[u8], want: u64) -> Option<(u64, &[u8])> {
                let mut o = 0;
                while o < b.len() {
                    let k = varint(b, &mut o);
                    match k & 7 {
                        0 => {
                            let v = varint(b, &mut o);
                            if k >> 3 == want {
                                return Some((v, &[]));
                            }
                        }
                        2 => {
                            let n = varint(b, &mut o) as usize;
                            if k >> 3 == want {
                                return Some((0, &b[o..o + n]));
                            }
                            o += n;
                        }
                        _ => panic!("wire type"),
                    }
                }
                None
            }
            let reply = app(m, 1, &[0xa2, 0x06, 0x00]);
            let st = field(field(&reply, 55).unwrap().1, 2).unwrap().1;
            assert_eq!(field(st, 1).map_or(0, |f| f.0), 0, "on is false while only listening");
            assert_eq!(field(st, 34).map_or(0, |f| f.0), 1, "discovering");
            // Provisioned by the app: no longer discovering.
            let pk = admin.public();
            let prov = frame(mesh_gw::op::PROVISION, |p| {
                p.u(1, MESH.into());
                p.bytes(2, &[0x52; 32]);
                p.bytes(3, &pk);
            });
            assert_eq!(error(&app(m, 1, &prov)), 0);
            assert_eq!(ns_mesh_get(m, 10), 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member());
            let me = (*m).stack.me();
            let dk = (*m).stack.dev.public_key();
            let open = frame(mesh_gw::op::SET_MODE, |p| p.u(1, 2));
            assert_eq!(error(&app(m, 1, &open)) as u32, mesh_gw::aerr::LOCKED, "no session yet");
            // A delegate's grant (with its certificate) unlocks, but may not switch the mode.
            let cert = admin.delegation(MESH, delegate.public(), NO_EXPIRY);
            let g = delegate.delegated_grant(MESH, 9, me, dk, 3_600);
            let mut gb = [0u8; 200];
            let gn = SessionMsg::Grant(g).encode(&mut gb).unwrap();
            let mut cb = [0u8; Delegation::LEN];
            let cn = cert.encode(&mut cb).unwrap();
            let unlock = frame(mesh_gw::op::UNLOCK, |p| {
                p.bytes(1, &gb[..gn]);
                p.bytes(2, &cb[..cn]);
            });
            assert_eq!(error(&app(m, 1, &unlock)), 0);
            assert_eq!(error(&app(m, 1, &open)) as u32, mesh_gw::aerr::ADMIN_ONLY);
            assert_eq!((*m).stack.membership.mode(), Some(Mode::Closed));
            // The owner's grant: opens the mesh (here at once: no other member), persisted.
            let g = admin.grant(MESH, 7, me, dk, 3_600);
            let gn = SessionMsg::Grant(g).encode(&mut gb).unwrap();
            let unlock = frame(mesh_gw::op::UNLOCK, |p| p.bytes(1, &gb[..gn]));
            assert_eq!(error(&app(m, 1, &unlock)), 0);
            let mut st = vec![0u8; ns_mesh_state_len() as usize];
            ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32);
            assert_eq!(error(&app(m, 1, &open)), 0);
            assert_eq!((*m).stack.membership.mode(), Some(Mode::Open));
            assert_eq!(ns_mesh_get(m, 9), 1, "to persist");
            let locked = frame(mesh_gw::op::SET_MODE, |p| p.u(1, 1));
            assert_eq!(error(&app(m, 1, &locked)) as u32, mesh_gw::aerr::UNSUPPORTED);
            let close = frame(mesh_gw::op::SET_MODE, |p| p.u(1, 0));
            assert_eq!(error(&app(m, 1, &close)), 0);
            assert_eq!((*m).stack.membership.mode(), Some(Mode::Closed));
            ns_mesh_destroy(m);
        }
    }

    /// The way out of an old mesh (power_rhythm_core.h): only while it is open, only for the first
    /// connection that asks, only once; the open window alone changes nothing.
    #[test]
    fn way_out_lets_one_connection_leave_once() {
        use splanc_mesh::host_keys::AdminSigner;
        const S: i64 = 1_000_000;
        fn frame(op: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 400];
            let mut w = mesh_gw::Pb::new(&mut b);
            w.msg(101, |a| a.msg(op, body));
            let n = w.n;
            b[..n].to_vec()
        }
        // MeshAdminResult.error, before the token's random bytes.
        let send = |m: *mut Mesh, conn: u32, f: &[u8], now: i64| -> u32 {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, now, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            assert!(n > 0);
            let r = &out[..n as usize];
            let r = &r[..r.windows(2).position(|w| w == [0x22, 16]).unwrap_or(r.len())];
            r.windows(2).find(|w| w[0] == 0x10).map_or(0, |w| w[1].into())
        };
        let prov = |id: u32, secret: &[u8; 16]| {
            let pk = AdminSigner::from_secret(secret, id).public();
            frame(mesh_gw::op::PROVISION, |p| {
                p.u(1, id.into());
                p.bytes(3, &pk);
            })
        };
        const OLD: u32 = 0x5350_4c38;
        const NEW: u32 = 0x5350_4c39;
        let old = prov(OLD, b"m7-admin-secret!");
        let new = prov(NEW, b"another-secret!!");
        let leave = frame(mesh_gw::op::LEAVE, |_| {});
        let locked = mesh_gw::aerr::LOCKED;
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        let id = |m: *mut Mesh| unsafe { (*m).stack.membership.mesh_id() };
        assert_eq!(send(m, 1, &old, 0), 0);
        // Closed: locked. Opening it changes nothing by itself.
        assert_eq!(send(m, 2, &leave, S), locked);
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, S) };
        assert_eq!(id(m), Some(OLD));
        // Six outages in a row in a healthy mesh: nothing to save or erase, still a member with
        // the same keys, epoch and token, through the whole window.
        unsafe {
            let mut st = vec![0u8; ns_mesh_state_len() as usize];
            ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32);
            let token = (*m).owner_token;
            let epoch = (*m).stack.membership.state.map(|s| (s.epoch, s.admin_key, s.site_secret));
            for k in 0..6 {
                mesh_gw::ns_mesh_way_out(m, 120_000, (2 + k) * S);
                assert_eq!(ns_mesh_get(m, 9), 0, "nothing to persist");
                assert_eq!(ns_mesh_get(m, 7), 0, "stays on");
            }
            assert_eq!((*m).owner_token, token);
            assert_eq!((*m).stack.membership.state.map(|s| (s.epoch, s.admin_key, s.site_secret)), epoch);
            mesh_gw::ns_mesh_way_out(m, 120_000, S);
        }
        // It runs out.
        assert_eq!(send(m, 2, &leave, 122 * S), locked);
        assert_eq!(id(m), Some(OLD));
        // The first connection that asks holds it (here with a request that is refused).
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, 200 * S) };
        assert_eq!(send(m, 2, &frame(mesh_gw::op::PROVISION, |_| {}), 201 * S), mesh_gw::aerr::BAD_REQUEST);
        assert_eq!(send(m, 1, &new, 202 * S), locked);
        assert_eq!(send(m, 2, &frame(mesh_gw::op::PROVISION, |_| {}), 215 * S), mesh_gw::aerr::BAD_REQUEST);
        assert_eq!(send(m, 1, &new, 220 * S), locked);
        assert_eq!(id(m), Some(OLD));
        // It closes: the next one may. One success, then locked again for everybody.
        unsafe { mesh_gw::ns_mesh_conn_closed(m, 2) };
        assert_eq!(send(m, 1, &new, 203 * S), 0);
        assert_eq!(id(m), Some(NEW));
        assert_eq!(send(m, 1, &old, 204 * S), locked);
        assert_eq!(send(m, 1, &leave, 204 * S), locked);
        // Sitting on it by asking again and again doesn't help: 20 s after the first ask the
        // next connection gets its turn, without the first one closing.
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, 240 * S) };
        for t in 241..261 {
            assert_eq!(send(m, 2, &frame(mesh_gw::op::PROVISION, |_| {}), t * S), mesh_gw::aerr::BAD_REQUEST);
        }
        assert_eq!(unsafe { ns_mesh_get(m, 21) }, 1, "not used yet");
        assert_eq!(send(m, 1, &old, 261 * S), 0);
        assert_eq!(unsafe { ns_mesh_get(m, 21) }, 0, "used");
        assert_eq!(send(m, 2, &leave, 262 * S), locked);
        assert_eq!(id(m), Some(OLD));
        // Somebody else's app (connection 3, no key, no token), on a lamp in a healthy mesh.
        // Without the window: nothing. With it: once, this lamp only, and no rights in the mesh.
        assert_eq!(send(m, 3, &leave, 270 * S), locked);
        assert_eq!(send(m, 3, &new, 270 * S), locked);
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, 271 * S) };
        for (op, v) in [(mesh_gw::op::ADMIT, 1u64), (mesh_gw::op::REVOKE, 1), (mesh_gw::op::EJECT, 1), (mesh_gw::op::SET_MODE, 2)] {
            assert_ne!(send(m, 3, &frame(op, |p| p.u(1, v)), 272 * S), 0, "op {op} stays closed");
        }
        assert_eq!(id(m), Some(OLD));
        assert_eq!(unsafe { ns_mesh_get(m, 22) }, 0);
        assert_eq!(send(m, 3, &new, 273 * S), 0, "the window asks for no proof");
        assert_eq!(unsafe { ns_mesh_get(m, 22) }, 2, "the event list says it was added through it");
        assert_eq!(id(m), Some(NEW));
        assert_eq!(send(m, 3, &old, 274 * S), locked, "only once");
        // The owner repeats the rhythm and has the lamp back, without any key of that mesh.
        assert_eq!(send(m, 1, &old, 275 * S), locked);
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, 276 * S) };
        assert_eq!(send(m, 1, &old, 277 * S), 0);
        assert_eq!(id(m), Some(OLD));
        // Leaving through it works too, and nothing but these two operations.
        unsafe { mesh_gw::ns_mesh_way_out(m, 120_000, 300 * S) };
        assert_ne!(send(m, 1, &frame(mesh_gw::op::SET_MODE, |p| p.u(1, 2)), 301 * S), 0);
        assert_eq!(send(m, 1, &leave, 302 * S), 0);
        assert_eq!(unsafe { ns_mesh_get(m, 22) }, 1);
        assert_eq!(unsafe { ns_mesh_get(m, 7) }, 1, "wants off");
        assert_eq!(id(m), None);
        unsafe { ns_mesh_destroy(m) };
    }

    /// D-324: the provision answer carries a provisioner token; with it (and only with it)
    /// that user leaves or re-provisions a fixture holding an admin key without a grant, and
    /// the token survives a reboot with the membership.
    #[test]
    fn provisioner_token_leaves_without_a_grant() {
        use splanc_mesh::host_keys::AdminSigner;
        fn frame(op: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 400];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(101, |a| a.msg(op, body));
                w.n
            };
            b[..n].to_vec()
        }
        let app = |m: *mut Mesh, conn: u32, f: &[u8]| -> std::vec::Vec<u8> {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, 0, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            assert!(n > 0);
            out[..n as usize].to_vec()
        };
        let error = |r: &[u8]| -> u8 {
            // Before the provisioner token (field 4, 16 bytes), whose bytes could look like a tag.
            let r = &r[..r.windows(2).position(|w| w == [0x22, 16]).unwrap_or(r.len())];
            r.windows(1).zip(r.iter().skip(1)).find(|(w, _)| w[0] == 0x10).map_or(0, |(_, e)| *e)
        };
        // MeshAdminResult.provisioner_token (field 4, 16 bytes).
        let token = |r: &[u8]| -> Option<[u8; 16]> { r.windows(18).find(|w| w[0] == 0x22 && w[1] == 16).map(|w| w[2..].try_into().unwrap()) };
        const MESH: u32 = 0x5350_4c38;
        let pk = AdminSigner::from_secret(b"m7-admin-secret!", MESH).public();
        let prov = |tok: Option<[u8; 16]>| {
            frame(mesh_gw::op::PROVISION, |p| {
                p.u(1, MESH.into());
                p.bytes(2, &[0x52; 32]);
                p.bytes(3, &pk);
                if let Some(t) = tok {
                    p.bytes(7, &t);
                }
            })
        };
        let leave = |tok: Option<[u8; 16]>| {
            frame(mesh_gw::op::LEAVE, |p| {
                if let Some(t) = tok {
                    p.bytes(1, &t);
                }
            })
        };
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        let r = app(m, 1, &prov(None));
        assert_eq!(error(&r), 0);
        let tok = token(&r).expect("the provision answer carries the provisioner token");
        unsafe {
            let mut st = vec![0u8; ns_mesh_state_len() as usize];
            assert_eq!(ns_mesh_persist(m, st.as_mut_ptr(), st.len() as u32), RECORD_LEN as i32);
            // Another connection without the token: locked (admin key held, no grant).
            assert_eq!(error(&app(m, 2, &leave(None))) as u32, mesh_gw::aerr::LOCKED);
            let mut wrong = tok;
            wrong[0] ^= 1;
            assert_eq!(error(&app(m, 2, &leave(Some(wrong)))) as u32, mesh_gw::aerr::LOCKED);
            assert_eq!(error(&app(m, 2, &prov(Some(wrong)))) as u32, mesh_gw::aerr::LOCKED);
            // After a reboot the token still works (persisted with the membership).
            ns_mesh_destroy(m);
            let mut block2 = vec![0u8; ns_mesh_size() as usize];
            let m2 = ns_mesh_create(block2.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            assert_eq!(ns_mesh_restore(m2, st.as_ptr(), st.len() as u32, 0), 1);
            assert_eq!((*m2).owner_token, Some(tok));
            // Re-provisioning with it keeps it; leaving with it erases membership and token.
            let r = app(m2, 3, &prov(Some(tok)));
            assert_eq!((error(&r), token(&r)), (0, Some(tok)));
            assert_eq!(error(&app(m2, 3, &leave(Some(tok)))), 0);
            assert_eq!(ns_mesh_get(m2, 7), 1, "wants off");
            assert_eq!(ns_mesh_persist(m2, st.as_mut_ptr(), st.len() as u32), -1, "erase");
            assert_eq!((*m2).owner_token, None);
            // A bare state (written before D-324) still restores, without a token.
            let mut block3 = vec![0u8; ns_mesh_size() as usize];
            let m3 = ns_mesh_create(block3.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0);
            let bare = &st[..STATE_LEN];
            assert_eq!(ns_mesh_restore(m3, bare.as_ptr(), bare.len() as u32, 0), 1);
            assert_eq!((*m3).owner_token, None);
            ns_mesh_destroy(m2);
            ns_mesh_destroy(m3);
        }
    }

    /// A gateway alone in its mesh (every other member off, or none has joined the session
    /// yet) still applies whole-mesh control itself. The app wraps an effect switch, the
    /// uniforms and brightness in `mesh_send` once the connection is unlocked; with an empty
    /// session roster the mesh send has nobody to reach, and the gateway used to answer
    /// MESH_SEND_NO_MEMBERS (NO_MESH on 1.17.0) without dispatching the inner here either:
    /// power (never relayed) worked, effects did nothing. Same for an admin's and a
    /// delegate's session (the shared-mesh report).
    #[test]
    fn a_lone_gateway_applies_mesh_control_itself() {
        use splanc_mesh::crypto::DeviceKey;
        use splanc_mesh::gateway::client_arm;
        use splanc_mesh::host_keys::AdminSigner;
        fn admin_frame(op: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 600];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(101, |a| a.msg(op, body));
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        // ClientMessage{mesh_send{inner, want_reply, lead_ms?}}.
        fn send_frame(inner: &[u8], lead_ms: u32) -> std::vec::Vec<u8> {
            let mut b = [0u8; 1200];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(99, |s| {
                    s.bytes(3, inner);
                    s.u(4, 1);
                    if lead_ms > 0 {
                        s.u(6, lead_ms.into());
                    }
                });
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        fn client(arm: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 1024];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(arm, body);
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        /// ns_mesh_app: (its return, the reply bytes, the inner it hands back to dispatch).
        fn app(m: *mut Mesh, conn: u32, f: &[u8]) -> (i32, std::vec::Vec<u8>, std::vec::Vec<u8>) {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, 0, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            let inner = if n == -3 { unsafe { core::slice::from_raw_parts(ip, il as usize) }.to_vec() } else { vec![] };
            (n, out[..n.max(0) as usize].to_vec(), inner)
        }
        const MESH: u32 = 0x5350_4c39;
        let owner = AdminSigner::from_secret(b"lone-gw-admin!!!", MESH);
        let delegate = AdminSigner::from_secret(b"lone-gw-delegate", MESH);
        for by_delegate in [false, true] {
            let mut block = vec![0u8; ns_mesh_size() as usize];
            let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x70];
            let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
            let pk = owner.public();
            let prov = admin_frame(mesh_gw::op::PROVISION, |p| {
                p.u(1, MESH.into());
                p.bytes(2, &[0x53; 32]);
                p.bytes(3, &pk);
            });
            assert!(app(m, 1, &prov).0 > 0);
            unsafe {
                let mut t = 0;
                while t < 6_000_000 {
                    t += 5_000;
                    ns_mesh_tick(m, t, 1, 1);
                }
                assert!((*m).stack.membership.is_member());
                // The report's mesh had rotated keys to epoch 5 (new site secret) while the
                // owner's phone, which made the share link, still held epoch 1. Nothing of
                // that is in a grant or a delegation: the stale delegate still unlocks.
                if let Some(st) = (*m).stack.membership.state.as_mut() {
                    st.epoch = 5;
                    st.site_secret = Some([0x99; 32]);
                }
                let (me, dk) = ((*m).stack.me(), (*m).stack.dev.public_key());
                let mut gb = [0u8; 200];
                let mut db = [0u8; 200];
                let (g, d) = if by_delegate {
                    (delegate.delegated_grant(MESH, 11, me, dk, 3_600), Some(owner.delegation(MESH, delegate.public(), 0)))
                } else {
                    (owner.grant(MESH, 11, me, dk, 3_600), None)
                };
                let gn = splanc_mesh::admin::SessionMsg::Grant(g).encode(&mut gb).unwrap();
                let dn = d.map(|d| d.encode(&mut db).unwrap());
                let unlock = admin_frame(mesh_gw::op::UNLOCK, |p| {
                    p.bytes(1, &gb[..gn]);
                    if let Some(dn) = dn {
                        p.bytes(2, &db[..dn]);
                    }
                });
                let (n, r, _) = app(m, 1, &unlock);
                assert!(n > 0 && !r.windows(2).any(|w| w[0] == 0x10 && w[1] != 0), "unlocked (delegate={by_delegate}): {r:02x?}");
                assert!((*m).stack.signing_session(1));
                assert_eq!((*m).stack.gateway.as_ref().map(|g| g.len()), Some(0), "nobody else in the session");
            }
            // set_effect{effect_id "rain"} and set_brightness (scheduled ahead, as the app does),
            // set_uniforms{values [{slot 1}]}: each one dispatched here.
            use splanc_mesh::gateway::arm;
            let set_effect = client(arm::SET_EFFECT, |e| e.bytes(1, b"rain"));
            let brightness = client(arm::SET_BRIGHTNESS, |b| b.u(3, 1));
            let uniforms = client(arm::SET_UNIFORMS, |u| u.msg(1, |v| v.u(1, 1)));
            for (what, inner, lead) in [("set_effect", &set_effect, 150), ("set_brightness", &brightness, 150), ("set_uniforms", &uniforms, 0)] {
                let (n, r, dispatched) = app(m, 1, &send_frame(inner, lead));
                assert_eq!(n, -3, "{what} (delegate={by_delegate}) is dispatched on the gateway, not refused: {r:02x?}");
                assert_eq!(client_arm(&dispatched).map(|a| a.0), client_arm(inner).map(|a| a.0), "{what}");
                unsafe { mesh_gw::ns_mesh_gw_local_done(m, 0) };
            }
            // An effect program shared with the mesh (M6): loaded here.
            let effect = client(arm::SUBMIT_EFFECT, |e| {
                e.bytes(1, b"rain");
                e.bytes(2, &[0x46u8; 300]);
                e.u(3, 1);
            });
            // A cue ("mesh_cue": hold) or a timed switch (apply_at) alone in the session is
            // refused (NO_MEMBERS) and loads nothing: loading it now would show it early;
            // the caller then uses this fixture directly.
            for (what, hold, at) in [("hold", true, None), ("apply_at", false, Some(5_000u32))] {
                // ClientMessage{mesh_send{inner, want_reply, hold (7)?, apply_at_ms (8)?}}.
                let mut b = [0u8; 1200];
                let n = {
                    let mut w = mesh_gw::Pb::new(&mut b);
                    w.msg(99, |s| {
                        s.bytes(3, &effect);
                        s.u(4, 1);
                        if hold {
                            s.u(7, 1);
                        }
                        if let Some(a) = at {
                            s.u(8, a.into());
                        }
                    });
                    assert!(w.ok);
                    w.n
                };
                let f = b[..n].to_vec();
                let (n, r, dispatched) = app(m, 1, &f);
                assert!(n > 0, "{what} (delegate={by_delegate}): refused, not dispatched: {n}");
                assert!(dispatched.is_empty());
                assert!(r.windows(2).any(|w| w == [0x10, mesh_gw::err::NO_MEMBERS as u8]), "{what}: NO_MEMBERS: {r:02x?}");
                assert!(unsafe { (*m).bs.held.is_none() }, "{what}: nothing held");
            }
            // A group module (LED groups): never loaded on the gateway. Without node targets
            // it is refused (BAD_REQUEST); not a module: the direct reply is bad_module; to a
            // member that is not in the session: NO_MEMBERS. Nothing stays pending.
            let module = client(arm::SUBMIT_MODULE, |g| g.bytes(1, b"FXM1\x01\x00\x01\x00\x4d\x3c\x2b\x1a"));
            let not_module = client(arm::SUBMIT_MODULE, |g| g.bytes(1, b"nope"));
            let module_to = |inner: &[u8], node: Option<u32>| {
                let mut b = [0u8; 1200];
                let n = {
                    let mut w = mesh_gw::Pb::new(&mut b);
                    w.msg(99, |s| {
                        if let Some(id) = node {
                            s.msg(2, |t| t.u(1, id.into()));
                        }
                        s.bytes(3, inner);
                        s.u(4, 1);
                    });
                    assert!(w.ok);
                    w.n
                };
                b[..n].to_vec()
            };
            let (n, r, d) = app(m, 1, &module_to(&module, None));
            assert!(n > 0 && d.is_empty() && r.windows(2).any(|w| w == [0x10, mesh_gw::err::BAD_REQUEST as u8]), "module to everyone: {r:02x?}");
            let (n, r, d) = app(m, 1, &module_to(&not_module, Some(0x0203)));
            assert!(n > 0 && d.is_empty() && r.windows(10).any(|w| w == b"bad_module"), "not a module: {r:02x?}");
            let (n, r, d) = app(m, 1, &module_to(&module, Some(0x0203)));
            assert!(n > 0 && d.is_empty() && r.windows(2).any(|w| w == [0x10, mesh_gw::err::NO_MEMBERS as u8]), "module, nobody there: {r:02x?}");
            assert!(unsafe { (*m).bs.module.is_none() }, "no module share pending");
            let (n, r, dispatched) = app(m, 1, &send_frame(&effect, 0));
            assert_eq!(n, -3, "submit_effect (delegate={by_delegate}) is loaded on the gateway, not refused: {r:02x?}");
            assert_eq!(dispatched, effect);
            unsafe { mesh_gw::ns_mesh_gw_local_done(m, 0) };
            // The caller (want_reply) still gets the mesh's answer, though the session's roster
            // is empty: at once with nobody listed; with a member listed that never joins the
            // session, at the timeout, reporting it missing. It used to get none, so an agent's
            // first command after its unlock failed after 5 s although it had been applied.
            let mut t = 6_000_000i64;
            let mut unanswered = vec![];
            unsafe {
                // The answers to the commands above.
                let (mut out, mut conn) = ([0u8; 1024], 0u32);
                while mesh_gw::ns_mesh_take_result(m, out.as_mut_ptr(), out.len() as u32, &mut conn) > 0 {}
            }
            // 0x0cec_3000: apps and agents number their commands from the clock (28 bits), so any
            // top byte below 0x10 comes up. The gateway kept such a result to itself.
            for (op, listed) in [(0x0123_4567u32, false), (0x0cec_3000, false), (0x0123_4568, true), (0x0cec_3001, true)] {
                if listed {
                    unsafe { (*m).stack.fanout.on_status(t, 0x0203, Default::default()) };
                }
                let mut b = [0u8; 200];
                let len = {
                    let mut w = mesh_gw::Pb::new(&mut b);
                    w.msg(99, |s| {
                        s.u(1, op.into());
                        s.bytes(3, &brightness);
                        s.u(4, 1);
                    });
                    assert!(w.ok);
                    w.n
                };
                let mut out = [0u8; 1024];
                let (mut ip, mut il) = (core::ptr::null(), 0u32);
                let start = t;
                let answer = unsafe {
                    let n = mesh_gw::ns_mesh_app(m, 1, b.as_ptr(), len as u32, t, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il);
                    assert_eq!(n, -3, "applied on the gateway");
                    mesh_gw::ns_mesh_gw_local_done(m, 0);
                    loop {
                        let mut conn = 0u32;
                        let n = mesh_gw::ns_mesh_take_result(m, out.as_mut_ptr(), out.len() as u32, &mut conn);
                        if n > 0 {
                            assert_eq!(conn, 1);
                            break Some(out[..n as usize].to_vec());
                        }
                        if t - start > 5_000_000 {
                            break None;
                        }
                        t += 5_000;
                        ns_mesh_tick(m, t, 1, 1);
                    }
                };
                if answer.is_none() {
                    unanswered.push((op, listed));
                    continue;
                }
                assert_eq!(t - start > 1_000_000, listed, "waits for a listed member only");
                let last = unsafe { (*m).stack.fanout.last.unwrap() };
                assert_eq!((last.op_id, last.n, last.complete), (op, listed as usize, !listed));
            }
            assert!(unanswered.is_empty(), "delegate={by_delegate}: applied, but no answer within 5 s to (op, a member listed): {unanswered:x?}");
            unsafe {
                ns_mesh_destroy(m);
            }
        }
    }

    /// Kiosk visitors play the whole group (D-720): the gateway relays a visitor's mesh_send
    /// on the VISITOR port without any gateway session (the kiosk checked the guest pass),
    /// only the visitor scope, to the kiosk's group; and dispatches it here too. A member
    /// takes a visitor's control only into a kiosk that allows it, flagged for the gate.
    #[test]
    fn a_kiosk_visitor_plays_the_group() {
        use crate::test_kiosk::{DISPATCH_VISITOR, GROUP, MEMBER_OK};
        use splanc_mesh::gateway::{arm, client_arm};
        use splanc_mesh::host_keys::AdminSigner;
        fn pb(arm: u32, body: impl FnOnce(&mut mesh_gw::Pb<'_>)) -> std::vec::Vec<u8> {
            let mut b = [0u8; 1200];
            let n = {
                let mut w = mesh_gw::Pb::new(&mut b);
                w.msg(arm, body);
                assert!(w.ok);
                w.n
            };
            b[..n].to_vec()
        }
        fn app(m: *mut Mesh, conn: u32, f: &[u8]) -> (i32, std::vec::Vec<u8>, std::vec::Vec<u8>) {
            let mut out = [0u8; 1024];
            let (mut ip, mut il) = (core::ptr::null(), 0u32);
            let n = unsafe { mesh_gw::ns_mesh_app(m, conn, f.as_ptr(), f.len() as u32, 0, out.as_mut_ptr(), out.len() as u32, &mut ip, &mut il) };
            let inner = if n == -3 { unsafe { core::slice::from_raw_parts(ip, il as usize) }.to_vec() } else { vec![] };
            (n, out[..n.max(0) as usize].to_vec(), inner)
        }
        const MESH: u32 = 0x5350_4c3a;
        let owner = AdminSigner::from_secret(b"kiosk-visitor-ad", MESH);
        let mut block = vec![0u8; ns_mesh_size() as usize];
        let mac = [0x8c, 0xfd, 0x49, 0x12, 0x31, 0x71];
        let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
        let pk = owner.public();
        let prov = pb(101, |a| {
            a.msg(mesh_gw::op::PROVISION, |p| {
                p.u(1, MESH.into());
                p.bytes(2, &[0x54; 32]);
                p.bytes(3, &pk);
            })
        });
        // A mesh without an admin key: a visitor who may not send is
        // refused by the kiosk's word, and nothing goes out, here or to the others.
        {
            let mut block = vec![0u8; ns_mesh_size() as usize];
            let m = unsafe { ns_mesh_create(block.as_mut_ptr(), ns_mesh_size(), mac.as_ptr(), 1, 0, 0) };
            let open = pb(101, |a| {
                a.msg(mesh_gw::op::PROVISION, |p| {
                    p.u(1, MESH.into());
                    p.bytes(2, &[0x54; 32]);
                })
            });
            assert!(app(m, 1, &open).0 > 0);
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                unsafe { ns_mesh_tick(m, t, 1, 1) };
            }
            assert!(unsafe { (*m).stack.membership.is_member() });
            GROUP.with(|g| g.set(mesh_gw::VISITOR_REFUSED));
            let light = pb(arm::SET_BRIGHTNESS, |b| b.u(3, 1));
            for inner in [light, pb(arm::SUBMIT_DRIVER, |d| d.bytes(1, b"x")), pb(arm::SUBMIT_EFFECT, |e| e.bytes(2, &[0x46u8; 300]))] {
                let f = pb(99, |s| s.bytes(3, &inner));
                let (n, r, _) = app(m, 2, &f);
                assert!(n > 0 && r.windows(2).any(|w| w == [0x10, mesh_gw::err::LOCKED as u8]), "{n} {r:02x?}");
                assert!(!unsafe { (*m).stack.gate.is_unlocked(2) }, "no session for a visitor");
            }
            GROUP.with(|g| g.set(-1));
            let light = pb(arm::SET_BRIGHTNESS, |b| b.u(3, 1));
            let (n, r, _) = app(m, 2, &pb(99, |s| s.bytes(3, &light)));
            assert!(n == -3 || !r.windows(2).any(|w| w == [0x10, mesh_gw::err::LOCKED as u8]), "the owner's still goes: {n} {r:02x?}");
            unsafe { ns_mesh_destroy(m) };
        }
        // Provisioned over the owner's connection (1); the visitor is on BLE (2), no grant.
        assert!(app(m, 1, &prov).0 > 0);
        unsafe {
            let mut t = 0;
            while t < 6_000_000 {
                t += 5_000;
                ns_mesh_tick(m, t, 1, 1);
            }
            assert!((*m).stack.membership.is_member());
        }
        let send = |inner: &[u8]| pb(99, |s| s.bytes(3, inner));
        let brightness = pb(arm::SET_BRIGHTNESS, |b| b.u(3, 1));
        let rename = pb(arm::SET_DEVICE_NAME, |n| n.bytes(1, b"x"));
        let effect = pb(arm::SUBMIT_EFFECT, |e| {
            e.bytes(1, b"mine");
            e.bytes(2, &[0x46u8; 300]);
            e.u(3, 1);
        });
        let stored = pb(arm::SUBMIT_EFFECT, |e| {
            e.bytes(1, b"mine");
            e.bytes(2, &[0x46u8; 300]);
            e.u(5, 1);
        });
        // Not a visitor's (the kiosk says -1): the admin path, which needs a grant here.
        let (n, r, _) = app(m, 2, &send(&brightness));
        assert!(n > 0 && r.windows(2).any(|w| w == [0x10, mesh_gw::err::LOCKED as u8]), "locked: {r:02x?}");
        GROUP.with(|g| g.set(3));
        let out0 = unsafe { (*m).stack.visitor_out };
        // In scope: relayed on the VISITOR port and dispatched here; no session opened.
        for (what, inner) in [("set_brightness", &brightness), ("submit_effect", &effect)] {
            let (n, r, dispatched) = app(m, 2, &send(inner));
            assert_eq!(n, -3, "{what}: {r:02x?}");
            assert_eq!(client_arm(&dispatched).map(|a| a.0), client_arm(inner).map(|a| a.0), "{what}");
            unsafe { mesh_gw::ns_mesh_gw_local_done(m, 0) };
        }
        unsafe {
            assert_eq!((*m).stack.visitor_out, out0 + 2);
            assert!(!(*m).stack.gate.is_unlocked(2), "a visitor never holds a gateway session");
        }
        // Out of scope: refused, nothing relayed or dispatched.
        for (what, inner) in [("set_device_name", &rename), ("submit_effect{store}", &stored)] {
            let (n, r, _) = app(m, 2, &send(inner));
            assert!(n > 0 && r.windows(2).any(|w| w == [0x10, mesh_gw::err::NOT_ALLOWED as u8]), "{what}: {r:02x?}");
        }
        unsafe { assert_eq!((*m).stack.visitor_out, out0 + 2) };
        GROUP.with(|g| g.set(-1));

        // A member: a visitor's control is queued only into a kiosk that takes it, and its
        // dispatch is flagged for the gate; an admin relay's is not.
        let mut x = [0u8; 600];
        let mut op = 0u32;
        unsafe {
            let m = &mut *m;
            MEMBER_OK.with(|c| c.set(false));
            let refused = m.gw.stats.ctl_refused;
            mesh_gw::on_control(m, 0x0042, 7, false, true, &brightness);
            assert_eq!(m.gw.stats.ctl_refused, refused + 1);
            MEMBER_OK.with(|c| c.set(true));
            mesh_gw::on_control(m, 0x0042, 8, false, true, &rename);
            assert_eq!(m.gw.stats.ctl_refused, refused + 2, "the visitor scope on the member too");
            mesh_gw::on_control(m, 0x0042, 9, false, true, &brightness);
            let n = mesh_gw::ns_mesh_take_control(m, x.as_mut_ptr(), x.len() as u32, &mut op);
            assert_eq!((op, &x[..n as usize]), (9, &brightness[..]));
            assert!(DISPATCH_VISITOR.with(|c| c.get()));
            mesh_gw::ns_mesh_control_done(m, 0, 0);
            mesh_gw::on_control(m, 0x0042, 10, false, false, &brightness);
            mesh_gw::ns_mesh_take_control(m, x.as_mut_ptr(), x.len() as u32, &mut op);
            assert!(!DISPATCH_VISITOR.with(|c| c.get()));
            mesh_gw::ns_mesh_control_done(m, 0, 0);
            // A relayed submit_map (or topology, or groups) is refused on the member: what was
            // built on this fixture's map stays whatever a gateway relays (#1453).
            let refused = m.gw.stats.ctl_refused;
            for inner in [&[0x6a, 0][..], &[0x82, 0x01, 0][..], &[0xfa, 0x08, 0][..]] {
                mesh_gw::on_control(m, 0x0042, 11, false, false, inner);
            }
            assert_eq!(m.gw.stats.ctl_refused, refused + 3);
            assert_eq!(mesh_gw::ns_mesh_take_control(m, x.as_mut_ptr(), x.len() as u32, &mut op), 0);
            ns_mesh_destroy(m);
        }
    }

    #[test]
    fn test_rx_counts_unique_and_duplicate_seqs() {
        let mut rx = [None; TEST_PEERS];
        assert!(note_test(&mut rx, 7, 1, 18, 0));
        assert!(note_test(&mut rx, 7, 1, 18, 5));
        assert!(!note_test(&mut rx, 7, 1, 18, 5));
        assert!(note_test(&mut rx, 8, 1, 18, 0));
        let a = rx.iter().flatten().find(|r| r.origin == 7).unwrap();
        assert_eq!((a.uniq, a.dups, a.max_seq), (2, 1, 5));
    }

    #[test]
    fn buf_truncates_without_tearing_a_line() {
        let mut b = [0u8; 8];
        let mut w = Buf { b: &mut b, n: 0 };
        assert!(w.write_str("abc").is_ok());
        assert!(w.write_str("defghi").is_err());
        assert_eq!(w.n, 3);
    }
}
