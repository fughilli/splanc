//! The BLE leg of a lamp's backhaul (docs/design/mesh-discovery-invite.md §4, §7): one GATT
//! connection to one other lamp, carrying the same mesh frames as the air and the IP leg.
//!
//! **Identical except for bandwidth** (owner requirement). A BLE link carries exactly the
//! bytes a C6 puts on the air (`ledmapper_netstack::p2p`: the Splanc action-frame header and
//! the envelope), like the IP leg. [`WithBle`] wraps any backhaul (the firmware's
//! [`crate::ip_leg::WithIp`], meshsim's port) and gives the stack one [`Backhaul`]:
//!
//! - a broadcast goes on the inner backhaul and over the link;
//! - a unicast to the link's peer goes over the link only;
//! - a unicast to a node the inner backhaul does not know also goes over the link, so a
//!   BLE-only member's whole mesh traffic goes through its parent;
//! - frames from the link join the inner backhaul's receive queue with
//!   [`BLE_BACKHAUL`], so everything above (envelope, membership, admin, time, scenes,
//!   blobs, topology, log fetch) works unchanged.
//!
//! What differs is capacity, so the leg prioritises, paces and sends each packet once:
//!
//! - **Classes** ([`Prio`]): time, discovery and the swarm's high ports (control, acks)
//!   first, then other data, then bulk (blob chunks). Each class leaves room for the ones
//!   above it: bulk holds at most [`BULK_SLOTS`] of the [`TXQ`] slots, and a frame of a
//!   higher class takes the newest lower one's slot, so control is never dropped for an
//!   effect ([`BleStats::dropped`] counts per class).
//! - **Pacing.** The budget is a token bucket of [`BUDGET_BPS`] on top of the link's own
//!   flow control ([`BleTx::ready`]: the firmware's credit window). A node holds its own
//!   bulk back while the link's bulk slots are full ([`Backhaul::bulk_room`]), so an effect
//!   goes over the link at the link's pace instead of being dropped and asked for again.
//! - **Once per link.** A mesh packet ([`Flood`]) crosses a link at most once: a copy that
//!   came over the link never goes back over it, and one already sent is not sent again
//!   ([`SEEN`] recent packets per link).
//!
//! **Links** ([`BleLeg::request`], [`Order`]): the firmware owns the radio and the
//! connection. The stack decides when a link is worth having (`MeshStack::plan_ble`): to
//! learn a BLE-only device's key hash for the app's Nearby list, to deliver an invite, or
//! to be the parent of a member that hears no mesh on Wi-Fi. A lamp holds one BLE
//! connection, so a linked lamp is neither linkable nor connectable for phones.
//!
//! **Only short links for now** ([`LASTING_LINKS`]). Without a router a phone has no other way
//! in, so the links that stayed (a member's parent) are off: a member neither asks for one nor
//! takes one. The links that read a new lamp's hello or hand it an invite remain, and every
//! link ends after [`SHORT_LINK_US`] by this lamp's own clock. Then both lamps stay free for
//! [`PHONE_GAP_US`].
//!
//! **Proof** (1225-415 mesh_neighbour: a lamp of another mesh counted in `mesh/peers`).
//! Anyone in range can connect, so a link proves nothing. Like the air's receive queue, the
//! leg takes only plain frames (hellos, invites, joins) and sealed frames of the mesh the
//! stack holds a key for ([`crate::backhaul::Readable`]). The peer is a neighbour (in
//! [`Backhaul::links`]: `mesh/peers`, the topology, relay choices), and a peripheral learns
//! its id, only once the stack has opened one of its frames ([`BleLeg::opened_from_link`]). A
//! member closes a mesh link whose peer sent nothing of its mesh within [`PROVE_US`], so a
//! stranger never holds the connection a member needs. A proven peer counts while its frames
//! keep opening: one silent for [`SILENT_US`] (its mesh went off, or it joined another, with
//! the connection still up: the forced-link HITL saw a parent count such a peer for minutes)
//! drops out of `mesh/peers` and its link is closed ([`BleLink::live`]).
//!
//! **RAM.** The leg's state is small ([`BleLeg`], ~0.3 KB), and the firmware keeps it out of
//! the mesh's heap block ([`WithBle`] holds it by reference there), so the block is the
//! size it was without the leg. The [`TXQ`]-frame TX ring and the [`SEEN`] keys
//! ([`LinkMem`], ~1.3 KB) are lent to the leg only while a link is up
//! ([`BleLeg::lend`], [`BleLeg::reclaim`]). Received frames share the inner backhaul's
//! queue. The firmware's GATT buffers exist only while connected.

use core::borrow::{Borrow, BorrowMut};
use core::ops::{Deref, DerefMut};

use ledmapper_netstack::p2p;

use crate::backhaul::{Backhaul, BackhaulId, Busy, Flood, NodeId, RxMeta, TxClass, TxStamp};
use crate::envelope::Header;
use crate::ranging::LinkRange;
use crate::topo::Link;
use crate::wifi_p2p::{node_id_from_mac, FRAME_MAX, MTU};

/// The backhaul id frames from the BLE leg carry.
pub const BLE_BACKHAUL: BackhaulId = BackhaulId(2);
/// Frames waiting for [`WithBle::flush_ble`].
pub const TXQ: usize = 4;
/// The most of them bulk may hold (the rest stay free for control and time).
pub const BULK_SLOTS: usize = 2;
/// Mesh packets a link remembers (came over it, or sent over it).
pub const SEEN: usize = 24;
/// The leg's sustained budget (bytes/s) and burst (design §4). The link runs on PR #1156's
/// transport (DLE, 2M PHY, credit flow control, a short interval while busy), measured at
/// 14-25 KB/s; the leg budgets a quarter of the low end, leaving the radio to Wi-Fi.
pub const BUDGET_BPS: u32 = 4_000;
pub const BURST_B: u32 = 2_400;
/// Frames per second the peer may hand the mesh (sustained), and its burst.
pub const RX_PER_S: u32 = 40;
pub const RX_BURST: u32 = 16;
/// Links that last, as a member's way into the mesh, are made and taken. Off: while one was up
/// no phone could connect to either lamp. The host tests run the code with it on
/// ([`BleLeg::lasting`]); the firmware never sets it.
pub const LASTING_LINKS: bool = false;
/// With [`LASTING_LINKS`] off: the longest any link lasts, whatever comes over it or doesn't.
pub const SHORT_LINK_US: i64 = 20_000_000;
/// With [`LASTING_LINKS`] off: after a link this lamp makes and takes no other for this long, a
/// phone's turn (a lamp advertises five times a second).
pub const PHONE_GAP_US: i64 = 6_000_000;
/// An invite's target was linked this often ([`DELIVER_RETRY_US`] apart): then only every
/// [`DELIVER_REST_US`], until a new invite for it comes.
pub const DELIVER_LINKS: u8 = 3;
pub const DELIVER_REST_US: i64 = 60_000_000;
/// Receive-queue slots BLE frames leave free for the air.
pub const AIR_RESERVE: usize = 2;
/// A Create Connection that has not completed by then is cancelled.
pub const CONNECT_TIMEOUT_US: i64 = 4_000_000;
/// The same for an invite's link, which listens with the whole radio because somebody waits
/// (rig-4: up within 0.54 s in 58 of 58 attempts, -24 to -73 dBm). This lamp hears no Wi-Fi meanwhile, so it
/// must end before the last copy of a lamp change (400 + 800 ms after the first, stack.rs
/// `RESEND_US`): whenever a change is sent, one copy falls outside.
pub const DELIVER_CONNECT_US: i64 = 1_000_000;
/// A discovery link (to read a device's hello) lasts at most this long.
pub const DISCOVER_LINK_US: i64 = 12_000_000;
/// A device is not linked for discovery again for this long.
pub const RETRY_US: i64 = 120_000_000;
/// After an attempt was cancelled, no other is asked for until the firmware reports it over, or
/// for this long at most: the Bluetooth host ends every attempt itself by then (netstack hci.rs
/// `CONNECT_LIMIT_MS`).
pub const CANCEL_WAIT_US: i64 = 12_000_000;
/// An invite's target is asked for a link again after this, if the first attempt ran out: one
/// must not cost the whole invite (rig-1: it waited [`RETRY_US`]).
pub const DELIVER_RETRY_US: i64 = 20_000_000;
/// After a discovery attempt that found nobody (a lamp heard once, now out of reach or taken),
/// no other for this long, to any device: with more such lamps around than the attempts
/// remembered here, they would otherwise follow each other without a pause.
pub const DISCOVER_PAUSE_US: i64 = 30_000_000;
/// A link that carried nothing for this long closes when its peer has another path.
pub const IDLE_CLOSE_US: i64 = 300_000_000;
/// A member that opened no mesh frame from the air for this long wants a BLE parent.
pub const ORPHAN_US: i64 = 30_000_000;
/// A lamp that just joined, or whose mesh just started, listens to the air for this long
/// before it can want a BLE parent. Members send a time beacon every 0.5 s, so one it can hear
/// is heard well inside this; without it a lamp up for longer than [`ORPHAN_US`] was an orphan
/// the moment it joined, and linked a member it was about to hear on Wi-Fi.
pub const JOIN_LISTEN_US: i64 = 3_000_000;
/// A link whose peer is heard on Wi-Fi closes after this: it carries nothing the air doesn't,
/// and while it is up neither lamp takes a phone's Bluetooth connection.
pub const SPARE_LINK_US: i64 = 3_000_000;
/// The longest a parent candidate waits before linking (the weakest RSSI waits most, so
/// the strongest eligible member links first; the peripheral takes only one).
pub const PARENT_DELAY_MAX_US: i64 = 4_000_000;
/// An orphan asks the same parent again after this (another, stronger one at once).
pub const PARENT_RETRY_US: i64 = 10_000_000;
/// A parent candidate's beacon counts this long.
pub const PARENT_HEARD_US: i64 = 10_000_000;
/// How long a member keeps a mesh link (`Child`, `Parent`) whose peer has sent no sealed frame
/// of this mesh: a lamp of another mesh (or anything that is not a member) is closed then, so
/// it never holds the one BLE connection a member of this mesh needs. A member's link
/// carries one within a time beacon ([`crate::meshtime::BEACON_US`], 0.5 s) and its
/// topology and discovery traffic; this leaves room for a peer still restoring its counter
/// reservation after a boot, or a weak link. On real C6s a genuine link proved in 0.4-5.2 s
/// (the forced-link HITL); a stranger holding the slot longer costs less than dropping a real
/// lamp.
pub const PROVE_US: i64 = 20_000_000;
/// A proven link whose frames stop opening for this long (the peer's mesh went off, or it
/// left this mesh, with the connection still up) stops counting and is closed. A dead peer
/// drops the connection itself (supervision timeout, 4 s); this only catches a live one
/// that went quiet, so it leaves room for a lamp busy writing flash or taking an update.
pub const SILENT_US: i64 = 30_000_000;
/// How long after a link comes up every frame this lamp seals carries a long header (its
/// full counter), so the peer opens the first one it gets (MeshSecurity::long_until).
pub const LINK_LONG_US: i64 = 5_000_000;
/// A link this lamp ordered closed that is still up is ordered closed again after this.
pub const CLOSE_RETRY_US: i64 = 2_000_000;
/// Data frames this long or longer are bulk (blob pages and catch-up fill a frame; control,
/// status and replies are small).
pub const BULK_MIN: usize = 180;
/// The topology's `tx_pct` for a BLE link: `BLE_TX_BASE + pct`, or [`BLE_TX_UNKNOWN`].
pub const BLE_TX_BASE: u8 = 128;
pub const BLE_TX_UNKNOWN: u8 = 0xFE;

/// A frame's priority on the link (design §4).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Prio {
    /// Time beacons, discovery and membership (plain frames).
    High = 0,
    /// Control, replies, status, scenes.
    #[default]
    Normal = 1,
    /// Blob pages and catch-up.
    Bulk = 2,
}

impl Prio {
    /// The class of a mesh packet, from the swarm's relay class (`swarm_net::mesh::PRIO_*`).
    pub fn of_flood(prio: usize) -> Prio {
        match prio {
            swarm_net::mesh::PRIO_HIGH => Prio::High,
            swarm_net::mesh::PRIO_BULK => Prio::Bulk,
            _ => Prio::Normal,
        }
    }

    /// The class of a frame (`None`: not for the link, a ranging exchange is radio-only).
    pub fn of(class: TxClass, len: usize) -> Option<Prio> {
        match class {
            TxClass::Range => None,
            TxClass::Time | TxClass::Discovery => Some(Prio::High),
            TxClass::Data if len >= BULK_MIN => Some(Prio::Bulk),
            TxClass::Data => Some(Prio::Normal),
        }
    }
}

/// This lamp's end of a link.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LinkRole {
    #[default]
    Central,
    Peripheral,
}

/// Why a link exists.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Why {
    /// Read a nearby device's hello (its key hash, for the app's Nearby list).
    #[default]
    Discover,
    /// Deliver an invite to a device heard only over BLE.
    Deliver,
    /// Carry a member that hears no mesh on Wi-Fi.
    Parent,
    /// Another lamp linked to this one (the peripheral's view), or it joined over a link made
    /// to discover it (the central's).
    Child,
}

/// What the firmware should do with the radio.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Order {
    /// Connect as central to this advertiser. `gentle`: nobody waits for it, and this lamp serves
    /// its mesh over Wi-Fi meanwhile, so the attempt must leave Wi-Fi most of the radio.
    Connect { addr: [u8; 6], node: NodeId, gentle: bool },
    /// Close the link, or cancel the connection attempt.
    Disconnect,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BleLink {
    pub role: LinkRole,
    pub why: Why,
    pub addr: [u8; 6],
    /// The peer's node id: the one this lamp chose (central), or, as peripheral, the sender
    /// of the first frame the stack opened ([`BleLeg::opened_from_link`]): a peer that
    /// only claims an id is no one's neighbour.
    pub node: Option<NodeId>,
    /// The peer's link address (the frames' source), bound by its first frame.
    pub mac: Option<[u8; 6]>,
    pub rssi: i8,
    pub up_us: i64,
    pub last_rx_us: i64,
    pub last_tx_us: i64,
    pub rx: u32,
    pub tx: u32,
    /// A sealed frame of this lamp's mesh came over the link (the stack may still fail to
    /// open it: a stale epoch, a counter it has not synced).
    pub ours: bool,
    /// Since when this lamp could tell: the link coming up, or this lamp becoming a member
    /// (of this mesh) while it was up (an invite delivered over the link). [`PROVE_US`]
    /// counts from here.
    pub wait_from_us: i64,
    /// When the stack first opened a frame from the link: only then is the peer counted as
    /// a neighbour ([`Backhaul::links`]).
    pub proven_us: Option<i64>,
    /// When the stack last opened a frame from the link: a peer counts while this is within
    /// [`SILENT_US`].
    pub opened_us: i64,
    /// When this lamp ordered the link closed ([`BleLeg::poll`]): the close is counted once,
    /// and ordered again only every [`CLOSE_RETRY_US`] until the firmware reports it down.
    pub closing: Option<i64>,
}

impl BleLink {
    /// The peer counts as a neighbour: the stack has opened its frames, the last within
    /// [`SILENT_US`].
    pub fn live(&self, now_us: i64) -> bool {
        self.proven_us.is_some() && now_us - self.opened_us <= SILENT_US
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BleStats {
    /// Time beacons confirmed within half a connection interval, after about one, and later.
    pub confirmed: [u32; 3],
    pub rx: u32,
    pub rx_taken: u32,
    pub rx_no_link: u32,
    pub rx_not_splanc: u32,
    pub rx_bad_src: u32,
    /// Sealed frames of a mesh this lamp cannot open (another mesh): never queued.
    pub rx_other_mesh: u32,
    pub rx_limited: u32,
    pub rx_full: u32,
    pub tx: u32,
    pub tx_err: u32,
    /// A frame dropped for a higher-priority one, or because the queue held only higher ones.
    pub tx_dropped: u32,
    /// The same, per class ([`Prio`] as index): control and time must stay at 0.
    pub dropped: [u32; 3],
    /// Mesh packets not sent because they came over the link, or already went.
    pub tx_once: u32,
    pub connects: u32,
    pub connect_timeouts: u32,
    pub links_up: u32,
    pub links_down: u32,
    pub closed_idle: u32,
    /// Mesh links closed because the peer sent nothing of this mesh within [`PROVE_US`].
    pub closed_foreign: u32,
    /// Proven mesh links closed when their frames stopped opening for [`SILENT_US`].
    pub closed_silent: u32,
    /// Link up to the first opened frame, ms: the last and the longest.
    pub prove_ms: u32,
    pub prove_ms_max: u32,
    /// Opened frames over the link that another node sealed (no proof of the peer).
    pub proof_other_src: u32,
}

/// Sends one link frame (the firmware's GATT write or notify, meshsim's link model).
pub trait BleTx {
    /// Whether a frame can go now (the firmware's GATT pipe still drains the last one).
    fn ready(&self) -> bool {
        true
    }
    fn send(&mut self, frame: &[u8]) -> bool;
    /// When the frame just sent goes over the air (this lamp's clock, µs) and that
    /// instant's error: the next connection event, as the firmware's coex predicts it
    /// (meshsim knows it). `None`: unknown, so a time beacon sent over the link has no
    /// usable stamp.
    fn departs_us(&self) -> Option<(i64, i64)> {
        None
    }
    /// The link's connection interval (µs), if the transport says when a time beacon arrived
    /// ([`BleLeg::delivered`]): its stamp then waits for that. `None`: the stamp counts at once.
    fn confirms(&self) -> Option<i64> {
        None
    }
}

/// A packet's time on the link and its confirmation's way back, at most (µs).
pub const LINK_US: i64 = 10_000;

/// What [`WithBle`] needs from the backhaul it wraps.
pub trait LegHost {
    /// Put a frame from another leg into the receive queue, leaving `keep_free` slots.
    fn inject_rx(&mut self, meta: RxMeta, payload: &[u8], keep_free: usize) -> bool;
    /// This lamp's link address.
    fn own_mac(&self) -> [u8; 6];
    /// The newest clock reading it has seen.
    fn clock_us(&self) -> i64;
    /// Whether it reaches `node` directly (a unicast to it needs no other leg).
    fn reaches(&self, node: NodeId, now_us: i64) -> bool;
}

#[derive(Clone, Copy)]
struct TxSlot {
    used: bool,
    /// A time beacon: its departure is stamped (two-step, [`crate::meshtime`]).
    time: bool,
    prio: Prio,
    order: u32,
    len: u16,
    buf: [u8; FRAME_MAX],
}

const EMPTY: TxSlot = TxSlot { used: false, time: false, prio: Prio::Normal, order: 0, len: 0, buf: [0; FRAME_MAX] };

/// What a link needs only while it is up: the TX ring and the mesh packets it carried.
/// The firmware allocates it when a link comes up and frees it after the link goes down
/// ([`BleLeg::lend`], [`BleLeg::reclaim`]); with none lent, the leg queues nothing.
pub struct LinkMem {
    txq: [TxSlot; TXQ],
    /// Mesh packets this link carried (either way), newest at `seen_at`.
    seen: [u64; SEEN],
    seen_at: usize,
}

impl LinkMem {
    pub const fn new() -> LinkMem {
        LinkMem { txq: [EMPTY; TXQ], seen: [u64::MAX; SEEN], seen_at: 0 }
    }

    fn reset(&mut self) {
        for s in self.txq.iter_mut() {
            s.used = false;
        }
        self.seen = [u64::MAX; SEEN];
        self.seen_at = 0;
    }
}

impl Default for LinkMem {
    fn default() -> Self {
        Self::new()
    }
}

/// The leg's own state (no radio of its own: see [`WithBle`]).
pub struct BleLeg {
    /// Off: no links are asked for, link frames are dropped (console `MESH BLE off`).
    pub enabled: bool,
    pub stats: BleStats,
    pub link: Option<BleLink>,
    /// A connection attempt: to whom, why, since when.
    pub connecting: Option<(Order, Why, i64)>,
    order: Option<Order>,
    /// The last attempt was cancelled at this time and has not ended yet ([`CANCEL_WAIT_US`]).
    cancelled_us: Option<i64>,
    pub now_us: i64,
    /// The last time this lamp opened a mesh frame that came from the air (the stack).
    pub last_air_us: i64,
    /// Who was linked for what, when last, how often.
    tried: [(NodeId, Why, i64, u8); 4],
    /// Links may last ([`LASTING_LINKS`]).
    pub lasting: bool,
    /// Until when no link is made or taken ([`PHONE_GAP_US`]).
    gap_until_us: i64,
    /// Until when (s) no discovery link is asked for ([`DISCOVER_PAUSE_US`]).
    pause_until_s: u32,
    seq: u16,
    next_order: u32,
    /// The link's TX ring and carried packets, while lent ([`BleLeg::lend`]).
    mem: Option<&'static mut LinkMem>,
    /// The last time beacon's departure over the link (taken by the stack).
    stamp: Option<TxStamp>,
    /// That beacon's arrival is not confirmed yet.
    stamp_waits: bool,
    /// The link's connection interval (µs; the last link's, 0: none yet).
    pub slot_us: u32,
    tokens: u32,
    refill_us: i64,
    rx_tokens_m: u32,
    rx_refill_us: i64,
    /// The sealed frames the stack can open (its guard's, like the air's receive queue).
    readable: crate::backhaul::Readable,
}

impl Default for BleLeg {
    fn default() -> Self {
        Self::new()
    }
}

impl BleLeg {
    pub const fn new() -> BleLeg {
        BleLeg {
            enabled: true,
            stats: BleStats { confirmed: [0; 3], rx: 0, rx_taken: 0, rx_no_link: 0, rx_not_splanc: 0, rx_bad_src: 0, rx_other_mesh: 0, rx_limited: 0, rx_full: 0, tx: 0, tx_err: 0, tx_dropped: 0, dropped: [0; 3], tx_once: 0, connects: 0, connect_timeouts: 0, links_up: 0, links_down: 0, closed_idle: 0, closed_foreign: 0, closed_silent: 0, prove_ms: 0, prove_ms_max: 0, proof_other_src: 0 },
            link: None,
            connecting: None,
            order: None,
            cancelled_us: None,
            now_us: 0,
            last_air_us: 0,
            tried: [(0, Why::Discover, i64::MIN / 2, 0); 4],
            lasting: LASTING_LINKS,
            gap_until_us: 0,
            pause_until_s: 0,
            seq: 0,
            next_order: 0,
            mem: None,
            stamp: None,
            stamp_waits: false,
            slot_us: 0,
            tokens: BURST_B,
            refill_us: 0,
            rx_tokens_m: RX_BURST * 1000,
            rx_refill_us: 0,
            readable: crate::backhaul::Readable::Any,
        }
    }

    /// The link's peer, once known: the lamp this one linked to, or (as peripheral) the
    /// sender the stack has opened a frame of.
    pub fn peer(&self) -> Option<NodeId> {
        self.link.and_then(|l| l.node)
    }

    /// The link's peer, once the stack has opened a frame from it: a neighbour (counted in
    /// `mesh/peers`, the topology, relay choices).
    pub fn proven_peer(&self) -> Option<NodeId> {
        self.link.filter(|l| l.live(self.now_us)).and_then(|l| l.node)
    }

    /// The stack opened a frame that came over the link, sealed by `src` (this mesh's key):
    /// if `src` is the peer itself (the node this lamp linked to, or the one its link address
    /// derives), the peer is a member of this mesh. A peripheral learns its node id here. A
    /// frame another member sealed proves nothing: anyone can carry those (a genuine peer
    /// re-seals what it relays, so its own frames come within a time beacon).
    pub fn opened_from_link(&mut self, now_us: i64, src: NodeId) {
        self.now_us = self.now_us.max(now_us);
        let Some(l) = self.link.as_mut() else { return };
        l.opened_us = now_us;
        if l.proven_us.is_some() {
            return;
        }
        let peer = l.node.or(l.mac.map(|m| node_id_from_mac(&m)));
        if peer != Some(src) {
            self.stats.proof_other_src += 1;
            return;
        }
        l.proven_us = Some(now_us);
        l.ours = true;
        if l.why == Why::Discover {
            // It joined while this lamp was reading its hello (another member's invite): a
            // member now, and this may be its only path.
            l.why = Why::Child;
        }
        if let Some(mac) = l.mac {
            l.node.get_or_insert(node_id_from_mac(&mac));
        }
        let ms = ((now_us - l.wait_from_us).max(0) / 1000).min(u32::MAX as i64) as u32;
        self.stats.prove_ms = ms;
        self.stats.prove_ms_max = self.stats.prove_ms_max.max(ms);
    }

    /// The firmware lends the link's memory (when a link comes up). Emptied here.
    pub fn lend(&mut self, mem: &'static mut LinkMem) {
        mem.reset();
        self.mem = Some(mem);
    }

    /// The link's memory back, once no link is up (the firmware frees it); `None` while a
    /// link is up or nothing was lent.
    pub fn reclaim(&mut self) -> Option<&'static mut LinkMem> {
        if self.link.is_some() {
            return None;
        }
        self.mem.take()
    }

    /// Whether the link's memory is lent (a link without it queues nothing).
    pub fn has_mem(&self) -> bool {
        self.mem.is_some()
    }

    /// Up, or being set up: no other link may be asked for.
    pub fn busy(&self) -> bool {
        self.link.is_some() || self.connecting.is_some() || self.cancelled_us.is_some()
    }

    /// This lamp accepts a link as peripheral now (the beacon's *linkable* bit).
    pub fn linkable(&self) -> bool {
        self.enabled && !self.busy() && (self.lasting || !self.member() && self.now_us >= self.gap_until_us)
    }

    fn member(&self) -> bool {
        matches!(self.readable, crate::backhaul::Readable::Mesh(_))
    }

    /// Keep the orphan timer at least [`JOIN_LISTEN_US`] away while this lamp cannot be an orphan
    /// (`may`: in no mesh, still joining, or controlled), and for a mesh that has just started.
    /// Call every pass, before [`BleLeg::orphan`].
    pub fn listen_first(&mut self, now_us: i64, may: bool) {
        if !may || self.last_air_us == 0 {
            self.last_air_us = self.last_air_us.max(now_us - ORPHAN_US + JOIN_LISTEN_US);
        }
    }

    /// The member hears no mesh on the air and has no link: it wants a BLE parent.
    pub fn orphan(&self, now_us: i64, member: bool) -> bool {
        self.lasting && self.enabled && member && self.link.is_none() && now_us - self.last_air_us > ORPHAN_US
    }

    /// Ask for a link as central (ignored if one is up or being made, or the leg is off).
    pub fn request(&mut self, now_us: i64, addr: [u8; 6], node: NodeId, why: Why) -> bool {
        if !self.enabled || self.busy() || now_us < self.gap_until_us || (why == Why::Parent && !self.lasting) || (why == Why::Discover && now_us < self.pause_until_s as i64 * 1_000_000) {
            return false;
        }
        let o = Order::Connect { addr, node, gentle: why == Why::Discover };
        self.connecting = Some((o, why, now_us));
        self.order = Some(o);
        self.stats.connects += 1;
        // A discovery or delivery link is tried once per RETRY_US: when another member won
        // the race (the peripheral takes one connection), this one backs off. An orphan
        // tries the same parent again after PARENT_RETRY_US (stack.rs).
        self.note_tried(node, why, now_us);
        true
    }

    /// Ask the firmware to close the link (or stop connecting).
    pub fn close(&mut self) {
        if self.link.is_some() {
            self.order = Some(Order::Disconnect);
        } else if self.connecting.is_some() {
            self.cancel();
        }
    }

    /// Give up the connection attempt. Until the firmware reports it over, this lamp is
    /// [`busy`](Self::busy): a new attempt's order would replace the cancel, and the host
    /// connects (and does not advertise) until it is cancelled.
    fn cancel(&mut self) {
        self.connecting = None;
        if matches!(self.order, Some(Order::Connect { .. })) {
            self.order = None; // never taken: nothing to cancel
        } else {
            self.order = Some(Order::Disconnect);
            self.cancelled_us = Some(self.now_us);
        }
    }

    /// The firmware's next order (taken once).
    pub fn take_order(&mut self) -> Option<Order> {
        self.order.take()
    }

    fn note_tried(&mut self, node: NodeId, why: Why, now_us: i64) {
        let i = self.tried.iter().position(|t| t.0 == node && t.1 == why).unwrap_or_else(|| (0..self.tried.len()).min_by_key(|&i| self.tried[i].2).unwrap_or(0));
        let n = if (self.tried[i].0, self.tried[i].1) == (node, why) { self.tried[i].3 } else { 0 };
        self.tried[i] = (node, why, now_us, n.saturating_add(1));
    }

    /// Whether `node` was linked for `why` within [`RETRY_US`].
    pub fn tried_recently(&self, node: NodeId, why: Why, now_us: i64) -> bool {
        self.tried_within(node, why, now_us, RETRY_US)
    }

    /// A new invite for `node`: its links are counted from here ([`DELIVER_LINKS`]).
    pub fn invited_anew(&mut self, node: NodeId) {
        for t in self.tried.iter_mut().filter(|t| t.0 == node && t.1 == Why::Deliver) {
            t.3 = 0;
        }
    }

    /// Whether an invite's target waits before it is linked again.
    pub fn delivery_waits(&self, node: NodeId, now_us: i64) -> bool {
        let n = self.tried.iter().find(|t| t.0 == node && t.1 == Why::Deliver).map_or(0, |t| t.3);
        self.tried_within(node, Why::Deliver, now_us, if n >= DELIVER_LINKS { DELIVER_REST_US } else { DELIVER_RETRY_US })
    }

    /// Whether `node` was linked for `why` within `within_us`.
    pub fn tried_within(&self, node: NodeId, why: Why, now_us: i64, within_us: i64) -> bool {
        self.tried.iter().any(|t| t.0 == node && t.1 == why && now_us - t.2 < within_us)
    }

    /// The firmware: a link came up (`addr`: the peer's BLE address).
    pub fn link_up(&mut self, now_us: i64, role: LinkRole, addr: [u8; 6], rssi: i8) {
        let (why, node) = match (role, self.connecting.take()) {
            (LinkRole::Central, Some((Order::Connect { node, .. }, why, _))) => (why, Some(node)),
            (LinkRole::Central, _) => (Why::Parent, None),
            (LinkRole::Peripheral, _) => (Why::Child, None),
        };
        self.order = None;
        self.cancelled_us = None;
        self.link = Some(BleLink { role, why, addr, node, mac: None, rssi, up_us: now_us, last_rx_us: now_us, last_tx_us: now_us, rx: 0, tx: 0, ours: false, wait_from_us: now_us, proven_us: None, opened_us: now_us, closing: None });
        self.tokens = BURST_B;
        self.refill_us = now_us;
        if let Some(m) = self.mem.as_deref_mut() {
            m.reset();
        }
        self.rx_tokens_m = RX_BURST * 1000;
        self.rx_refill_us = now_us;
        self.stats.links_up += 1;
        // A member asks for its links itself: one from a lamp that still makes lasting ones.
        if !self.lasting && role == LinkRole::Peripheral && self.member() {
            self.now_us = self.now_us.max(now_us);
            self.order_close();
        }
    }

    /// The firmware: the link went down (or the connection attempt failed).
    pub fn link_down(&mut self, now_us: i64) {
        self.now_us = self.now_us.max(now_us);
        (self.stamp, self.stamp_waits) = (None, false);
        if self.link.take().is_some() {
            self.stats.links_down += 1;
            if !self.lasting {
                self.gap_until_us = now_us + PHONE_GAP_US;
            }
        }
        self.connecting = None;
        self.order = None;
        self.cancelled_us = None;
        if let Some(m) = self.mem.as_deref_mut() {
            m.reset();
        }
    }

    /// A mesh packet came over the link (the node, once it opened it): it never goes back.
    pub fn note_from_link(&mut self, key: u64) {
        if self.link.is_some() {
            self.note(key);
        }
    }

    fn note(&mut self, key: u64) {
        if let Some(m) = self.mem.as_deref_mut() {
            if !m.seen.contains(&key) {
                m.seen[m.seen_at] = key;
                m.seen_at = (m.seen_at + 1) % SEEN;
            }
        }
    }

    /// Whether the link carried this mesh packet already (either way).
    pub fn carried(&self, key: u64) -> bool {
        self.mem.as_deref().is_some_and(|m| m.seen.contains(&key))
    }

    /// Room for another bulk frame (no link: always).
    pub fn bulk_room(&self) -> bool {
        self.link.is_none() || !self.enabled || self.mem.as_deref().is_none_or(|m| m.txq.iter().filter(|s| s.used && s.prio == Prio::Bulk).count() < BULK_SLOTS)
    }

    /// Housekeeping: connection timeouts, and closing links that are no longer needed.
    /// `peer_elsewhere`: the peer is reachable without the link. `inviting`: an invite for it
    /// is being delivered (a discovery link stays for that).
    pub fn poll(&mut self, now_us: i64, peer_elsewhere: bool, discovered: bool, inviting: bool) {
        self.now_us = self.now_us.max(now_us);
        if let Some((_, why, since)) = self.connecting {
            if now_us - since > if why == Why::Deliver { DELIVER_CONNECT_US } else { CONNECT_TIMEOUT_US } {
                if why == Why::Discover {
                    self.pause_until_s = ((now_us + DISCOVER_PAUSE_US) / 1_000_000) as u32;
                }
                self.cancel();
                self.stats.connect_timeouts += 1;
            }
        }
        if self.cancelled_us.is_some_and(|t| now_us - t > CANCEL_WAIT_US) {
            self.cancelled_us = None;
        }
        if let Some(l) = self.link.as_mut().filter(|_| inviting) {
            // The invite goes over this link, whatever it was made for, and the lamp joins over
            // it: discovery's time limit is over. It has PROVE_US from the invite's end to
            // show that it is a member (its beacon says so seconds before its first frame opens).
            if l.why == Why::Discover {
                l.why = Why::Deliver;
            }
            l.wait_from_us = now_us;
        }
        let Some(l) = self.link else { return };
        if self.order.is_some() {
            return;
        }
        if let Some(t) = l.closing {
            if now_us - t > CLOSE_RETRY_US {
                self.order_close();
            }
            return;
        }
        // On this lamp's clock alone: what the other lamp sends, or that it is gone, changes nothing.
        if !self.lasting && now_us - l.up_us > SHORT_LINK_US {
            self.order_close();
            self.stats.closed_idle += 1;
            return;
        }
        // A mesh link of a member that carried nothing of its mesh: a lamp of another mesh
        // (it may have linked to this one as its parent, or been chosen by a colliding
        // beacon tag). Closed, so it never keeps this mesh's members off the connection.
        let member = matches!(self.readable, crate::backhaul::Readable::Mesh(_));
        // The same for an invited lamp that never joined.
        if member && l.why != Why::Discover && !l.ours && now_us - l.wait_from_us > PROVE_US {
            self.order_close();
            self.stats.closed_foreign += 1;
            return;
        }
        // A proven mesh link whose frames stopped opening: the peer's mesh went off, or it
        // left this mesh, and the connection stayed up. It no longer counts (BleLink::live);
        // closed, so this member's one connection is free for a peer that talks.
        if member && matches!(l.why, Why::Child | Why::Parent) && l.proven_us.is_some() && !l.live(now_us) {
            self.order_close();
            self.stats.closed_silent += 1;
            return;
        }
        if l.role != LinkRole::Central {
            return;
        }
        let idle = now_us - l.last_rx_us.max(l.last_tx_us) > IDLE_CLOSE_US;
        let done = match l.why {
            Why::Discover => discovered || now_us - l.up_us > DISCOVER_LINK_US,
            _ => peer_elsewhere && (idle || now_us - l.up_us > SPARE_LINK_US),
        };
        if done || (idle && peer_elsewhere) {
            self.order_close();
            self.stats.closed_idle += 1;
        }
    }

    /// Order the link closed, once (see [`BleLink::closing`]).
    fn order_close(&mut self) {
        self.order = Some(Order::Disconnect);
        let now = self.now_us;
        if let Some(l) = self.link.as_mut() {
            l.closing = Some(now);
        }
    }

    /// The last link time beacon's departure (taken once, and only when it is known to hold).
    pub fn take_stamp(&mut self) -> Option<TxStamp> {
        if self.stamp_waits {
            return None;
        }
        self.stamp.take()
    }

    /// The firmware: the last time beacon had arrived by `at_us`. Its stamp names the connection
    /// event it should have left in, but a packet that is not received goes again in the next
    /// one, and so on: such a stamp is of no use. A central hears of the arrival in the same
    /// event. A peripheral hears of it with the central's next packet: mostly one event on, but
    /// in the same one if the central has more to send. So there one missed event can pass for
    /// none, and a time not confirmed yet allows for it (`MeshTime::unconfirmed_err_us`).
    pub fn delivered(&mut self, at_us: i64) {
        if !core::mem::take(&mut self.stamp_waits) {
            return;
        }
        let Some(st) = self.stamp.as_mut() else { return };
        let (late, slot) = (at_us - st.done_us, i64::from(self.slot_us));
        let k = (late > slot / 2) as usize + (late > slot + LINK_US) as usize;
        self.stats.confirmed[k] += 1;
        let central = self.link.is_some_and(|l| l.role == LinkRole::Central);
        if k == 2 || k == 1 && central {
            st.err_us = late.clamp(0, i32::MAX as i64) as i32;
        }
    }

    /// Frames waiting for [`WithBle::flush`].
    pub fn tx_pending(&self) -> usize {
        self.mem.as_deref().map_or(0, |m| m.txq.iter().filter(|s| s.used).count())
    }

    fn queue(&mut self, mac: &[u8; 6], da: &[u8; 6], frame: &[u8], prio: Prio, time: bool) -> bool {
        if time {
            (self.stamp, self.stamp_waits) = (None, false); // a stamp still to come is the last beacon's
        }
        let bulk_room = self.bulk_room();
        let Some(m) = self.mem.as_deref_mut() else {
            // A link with no memory lent (the firmware could not allocate it): nothing goes.
            self.stats.tx_err += 1;
            return false;
        };
        let free = m.txq.iter().position(|s| !s.used);
        let slot = match free {
            Some(i) if prio != Prio::Bulk || bulk_room => i,
            _ => {
                // Full (or bulk's share is): the newest frame of the lowest class below this
                // one gives way; else this one is dropped.
                let worst = (0..TXQ).filter(|&i| m.txq[i].used && m.txq[i].prio > prio).max_by_key(|&i| (m.txq[i].prio, m.txq[i].order));
                self.stats.tx_dropped += 1;
                match worst {
                    Some(i) => {
                        self.stats.dropped[m.txq[i].prio as usize] += 1;
                        i
                    }
                    None => {
                        self.stats.dropped[prio as usize] += 1;
                        return false;
                    }
                }
            }
        };
        let seq = self.seq;
        self.seq = (self.seq + 1) & 0x0fff;
        let s = &mut m.txq[slot];
        let Some(n) = p2p::encode(da, mac, seq, p2p::KIND_MESH_V1, frame, &mut s.buf) else {
            self.stats.tx_err += 1;
            s.used = false;
            return false;
        };
        s.len = n as u16;
        s.time = time;
        s.prio = prio;
        s.order = self.next_order;
        s.used = true;
        self.next_order = self.next_order.wrapping_add(1);
        true
    }

    fn next(&self) -> Option<usize> {
        let m = self.mem.as_deref()?;
        (0..TXQ).filter(|&i| m.txq[i].used).min_by_key(|&i| (m.txq[i].prio, m.txq[i].order))
    }

    fn refill(&mut self, now_us: i64) {
        let dt = (now_us - self.refill_us).clamp(0, 2_000_000) as u64;
        self.refill_us = now_us;
        self.tokens = (self.tokens as u64 + dt * BUDGET_BPS as u64 / 1_000_000).min(BURST_B as u64) as u32;
    }

    fn admit_rx(&mut self, now_us: i64) -> bool {
        let dt = (now_us - self.rx_refill_us).clamp(0, 1_000_000) as u64;
        self.rx_refill_us = now_us;
        self.rx_tokens_m = (self.rx_tokens_m as u64 + dt * RX_PER_S as u64 / 1000).min(RX_BURST as u64 * 1000) as u32;
        if self.rx_tokens_m < 1000 {
            return false;
        }
        self.rx_tokens_m -= 1000;
        true
    }
}

/// A backhaul with the BLE leg beside it. `L` holds the leg: by value (the default, meshsim
/// and tests), or by reference (the firmware: the leg lives outside the mesh's heap block,
/// which then is the size it was without the leg).
pub struct WithBle<B, L: BorrowMut<BleLeg> = BleLeg> {
    pub inner: B,
    pub ble: L,
}

impl<B, L: BorrowMut<BleLeg>> Deref for WithBle<B, L> {
    type Target = B;
    fn deref(&self) -> &B {
        &self.inner
    }
}

impl<B, L: BorrowMut<BleLeg>> DerefMut for WithBle<B, L> {
    fn deref_mut(&mut self) -> &mut B {
        &mut self.inner
    }
}

impl<B: Backhaul + LegHost> WithBle<B> {
    pub fn new(inner: B) -> WithBle<B> {
        WithBle { inner, ble: BleLeg::new() }
    }
}

impl<B: Backhaul + LegHost, L: BorrowMut<BleLeg>> WithBle<B, L> {
    /// The backhaul with a leg held elsewhere (the firmware's: by reference).
    pub fn with_leg(inner: B, ble: L) -> WithBle<B, L> {
        WithBle { inner, ble }
    }

    fn now(&self) -> i64 {
        self.inner.clock_us().max(self.ble.borrow().now_us)
    }

    /// One frame from the link (a whole p2p frame), received at `now_us`. True if it went
    /// to the mesh. Any Splanc frame of the link's peer is taken: the link is the peer
    /// the stack chose (or that chose this lamp), and the stack decides as for the air
    /// (sealed frames must open, plain ones are hellos, invites and joins).
    pub fn on_ble(&mut self, now_us: i64, frame: &[u8]) -> bool {
        self.on_ble_at(now_us, now_us, frame)
    }

    /// [`WithBle::on_ble`] for a frame that arrived at `rx_us`, before this pass took it: a
    /// time beacon is paired with its arrival.
    pub fn on_ble_at(&mut self, now_us: i64, rx_us: i64, frame: &[u8]) -> bool {
        let b: &mut BleLeg = self.ble.borrow_mut();
        b.now_us = b.now_us.max(now_us);
        b.stats.rx += 1;
        let Some(l) = b.link.filter(|_| b.enabled) else {
            b.stats.rx_no_link += 1;
            return false;
        };
        let Some(p) = p2p::parse(frame).filter(|p| p.kind == p2p::KIND_MESH_V1 && p.payload.len() <= MTU) else {
            b.stats.rx_not_splanc += 1;
            return false;
        };
        let Ok(h) = Header::decode(p.payload) else {
            b.stats.rx_not_splanc += 1;
            return false;
        };
        // What the air queues: plain frames (hellos, invites, joins), and sealed frames of
        // the mesh the stack holds a key for. Another mesh's frames never reach the stack.
        if !b.readable.takes(&h) {
            b.stats.rx_other_mesh += 1;
            return false;
        }
        let me = self.inner.own_mac();
        if p.sa == me || l.mac.is_some_and(|m| m != p.sa) {
            b.stats.rx_bad_src += 1;
            return false;
        }
        if !b.admit_rx(now_us) {
            b.stats.rx_limited += 1;
            return false;
        }
        let l = b.link.as_mut().unwrap();
        l.mac = Some(p.sa);
        // A sealed frame of this mesh keeps the link past PROVE_US; the peer counts as a
        // neighbour (and a peripheral learns its id) only once the stack opens one.
        l.ours |= h.epoch != crate::envelope::EPOCH_PLAIN && matches!(b.readable, crate::backhaul::Readable::Mesh(id) if id == h.mesh_id);
        l.last_rx_us = now_us;
        l.rx += 1;
        let meta = RxMeta { len: p.payload.len(), rssi_dbm: l.rssi, rx_us, air_us: 0, src_mac: p.sa, backhaul: BLE_BACKHAUL };
        if !self.inner.inject_rx(meta, p.payload, AIR_RESERVE) {
            self.ble.borrow_mut().stats.rx_full += 1;
            return false;
        }
        self.ble.borrow_mut().stats.rx_taken += 1;
        true
    }

    /// A frame to the inner backhaul and, where the link is its way, over the link: once
    /// per mesh packet ([`Flood`]), in its class.
    fn send_leg(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass, flood: Option<Flood>) -> Result<(), Busy> {
        let now = self.now();
        let leg: &BleLeg = self.ble.borrow();
        let up = leg.enabled && leg.link.is_some();
        let peer = leg.peer();
        let mac = self.inner.own_mac();
        let prio = match flood {
            Some(f) if class == TxClass::Data => Some(Prio::of_flood(f.prio)),
            _ => Prio::of(class, frame.len()),
        };
        // Came over the link, or went already: not again.
        let once = up && flood.is_some_and(|f| self.ble.borrow().carried(f.key));
        if once {
            self.ble.borrow_mut().stats.tx_once += 1;
        }
        // A unicast to the link's peer: over the link only.
        if up && dst.is_some() && dst == peer {
            let Some(prio) = prio else { return self.inner.send_class(frame, dst, class) };
            if once {
                return Ok(());
            }
            let b: &mut BleLeg = self.ble.borrow_mut();
            let da = b.link.and_then(|l| l.mac).unwrap_or(p2p::BROADCAST);
            return if b.queue(&mac, &da, frame, prio, class == TxClass::Time) {
                if let Some(f) = flood {
                    b.note(f.key);
                }
                Ok(())
            } else {
                Err(Busy)
            };
        }
        let r = self.inner.send_class(frame, dst, class);
        // Broadcasts, and unicasts the inner backhaul cannot reach, go over the link too
        // (the link frame names the destination; the peer relays or drops it). Not the air's
        // time beacon: its stamp is the air's; the link gets its own (`send_time_to`).
        if let (true, Some(prio), false, false) = (up, prio, class == TxClass::Time, once) {
            if dst.is_none_or(|d| !self.inner.reaches(d, now)) && self.ble.borrow_mut().queue(&mac, &p2p::BROADCAST, frame, prio, false) {
                if let Some(f) = flood {
                    self.ble.borrow_mut().note(f.key);
                }
            }
        }
        r
    }

    /// Send what the tick queued, within the budget (call outside the tick, from the task
    /// that owns the connection). Returns how many frames went out.
    pub fn flush_ble(&mut self, now_us: i64, tx: &mut dyn BleTx) -> usize {
        let b: &mut BleLeg = self.ble.borrow_mut();
        b.now_us = b.now_us.max(now_us);
        if b.link.is_none() || !b.enabled {
            if let Some(m) = b.mem.as_deref_mut() {
                m.reset();
            }
            return 0;
        }
        b.refill(now_us);
        let mut n = 0;
        while let Some(i) = b.next() {
            let Some(m) = b.mem.as_deref_mut() else { break };
            let len = m.txq[i].len as usize;
            if (b.tokens as usize) < len || !tx.ready() {
                break;
            }
            if !tx.send(&m.txq[i].buf[..len]) {
                b.stats.tx_err += 1;
                break;
            }
            m.txq[i].used = false;
            let time = m.txq[i].time;
            b.tokens -= len as u32;
            if time {
                let (done_us, err_us) = tx.departs_us().unwrap_or((now_us, i64::MAX / 4));
                b.stamp = Some(TxStamp { armed_us: now_us, done_us, err_us: err_us.clamp(0, i32::MAX as i64) as i32, air_us: 0 });
                b.stamp_waits = false;
                if let Some(iv) = tx.confirms() {
                    b.slot_us = iv as u32;
                    b.stamp_waits = true;
                }
            }
            b.stats.tx += 1;
            if let Some(l) = b.link.as_mut() {
                l.tx += 1;
                l.last_tx_us = now_us;
            }
            n += 1;
        }
        n
    }
}

impl<B: Backhaul + LegHost, L: BorrowMut<BleLeg>> Backhaul for WithBle<B, L> {
    fn mtu(&self) -> usize {
        self.inner.mtu().min(MTU)
    }

    fn send(&mut self, frame: &[u8], dst: Option<NodeId>) -> Result<(), Busy> {
        self.send_class(frame, dst, TxClass::Data)
    }

    fn send_class(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass) -> Result<(), Busy> {
        self.send_leg(frame, dst, class, None)
    }

    fn send_flood(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass, flood: Flood) -> Result<(), Busy> {
        self.send_leg(frame, dst, class, Some(flood))
    }

    fn bulk_room(&self) -> bool {
        self.inner.bulk_room() && self.ble.borrow().bulk_room()
    }

    fn take_tx_stamp(&mut self) -> Option<TxStamp> {
        self.inner.take_tx_stamp()
    }

    fn links(&self, now_us: i64, out: &mut [Link]) -> usize {
        let mut n = self.inner.links(now_us, out);
        let leg: &BleLeg = self.ble.borrow();
        // Only a peer the stack opens frames of (BleLink::live): a lamp of another mesh, one
        // that only claims an id, or one that went quiet is no neighbour.
        let Some((l, node)) = leg.link.filter(|l| l.live(now_us)).and_then(|l| l.node.map(|n| (l, n))) else { return n };
        let tx_pct = match Link::tx_pct_of(l.tx, leg.stats.tx_err) {
            crate::topo::TX_UNKNOWN => BLE_TX_UNKNOWN,
            p => BLE_TX_BASE + p,
        };
        let link = Link { node, rssi: l.rssi, tx_pct, range: None };
        // The link replaces a radio entry for the same node, or the weakest when full.
        if let Some(e) = out[..n].iter_mut().find(|e| e.node == node) {
            *e = link;
        } else if n < out.len() {
            out[n] = link;
            n += 1;
        } else if let Some(last) = out.last_mut() {
            *last = link;
        }
        n
    }

    fn range_out(&mut self, now_us: i64, out: &mut [u8]) -> Option<(NodeId, usize)> {
        self.inner.range_out(now_us, out)
    }

    fn range_in(&mut self, now_us: i64, from: NodeId, body: &[u8]) {
        self.inner.range_in(now_us, from, body)
    }

    fn link_range(&self, now_us: i64, node: NodeId) -> Option<LinkRange> {
        self.inner.link_range(now_us, node)
    }

    fn recv(&mut self, buf: &mut [u8]) -> Option<RxMeta> {
        self.inner.recv(buf)
    }

    fn may_send(&self, now_us: i64) -> bool {
        self.inner.may_send(now_us)
    }

    fn opened(&mut self, now_us: i64, meta: &RxMeta, src: NodeId) {
        if meta.backhaul == BLE_BACKHAUL {
            self.ble.borrow_mut().opened_from_link(now_us, src);
        } else {
            self.inner.opened(now_us, meta, src);
        }
    }

    fn peer_away(&mut self, now_us: i64, node: NodeId) {
        // The inner backhaul stops unicasts to it (ctrldrop C11). A link to it closes when it
        // goes (its disconnect), and frames for it stop with the unicasts.
        self.inner.peer_away(now_us, node)
    }

    fn ble_leg(&mut self) -> Option<&mut BleLeg> {
        Some(self.ble.borrow_mut())
    }

    fn reaches_directly(&self, node: NodeId, now_us: i64) -> bool {
        self.inner.reaches(node, now_us)
    }

    fn set_readable(&mut self, r: crate::backhaul::Readable) {
        let b: &mut BleLeg = self.ble.borrow_mut();
        if b.readable != r {
            // A key for another mesh (or a first one): what proved the peer before does not.
            let now = b.now_us;
            if let Some(l) = b.link.as_mut().filter(|l| l.proven_us.is_none()) {
                l.ours = false;
                l.wait_from_us = l.wait_from_us.max(now);
            }
        }
        b.readable = r;
        self.inner.set_readable(r);
    }

    fn set_mesh(&mut self, mesh_id: Option<u32>) {
        self.inner.set_mesh(mesh_id);
    }
}

impl LegHost for crate::wifi_p2p::WifiP2p {
    fn inject_rx(&mut self, meta: RxMeta, payload: &[u8], keep_free: usize) -> bool {
        self.inject(meta, payload, keep_free)
    }
    fn own_mac(&self) -> [u8; 6] {
        self.cfg.mac
    }
    fn clock_us(&self) -> i64 {
        self.now_us()
    }
    fn reaches(&self, node: NodeId, now_us: i64) -> bool {
        self.hears(node, now_us)
    }
}

impl LegHost for crate::ip_leg::WithIp {
    fn inject_rx(&mut self, meta: RxMeta, payload: &[u8], keep_free: usize) -> bool {
        self.air.inject(meta, payload, keep_free)
    }
    fn own_mac(&self) -> [u8; 6] {
        self.air.cfg.mac
    }
    fn clock_us(&self) -> i64 {
        self.air.now_us().max(self.ip.now_us)
    }
    fn reaches(&self, node: NodeId, now_us: i64) -> bool {
        self.air.hears(node, now_us) || self.ip.peer_of(node, now_us).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wifi_p2p::{P2pConfig, WifiP2p};
    use std::vec::Vec;

    const A: [u8; 6] = [0x02, 0, 0, 0, 0x10, 0x01];
    const B: [u8; 6] = [0x02, 0, 0, 0, 0x20, 0x02];
    const MESH: u32 = 0x5350_4c42;

    #[derive(Default)]
    struct Sent(Vec<Vec<u8>>, bool);
    impl BleTx for Sent {
        fn send(&mut self, f: &[u8]) -> bool {
            if self.1 {
                return false;
            }
            self.0.push(f.to_vec());
            true
        }
    }

    fn lamp(mac: [u8; 6]) -> WithBle<WifiP2p> {
        let mut cfg = P2pConfig::new(mac);
        cfg.mesh_id = Some(MESH);
        let mut l = WithBle::new(WifiP2p::new(cfg, 6));
        // The firmware lends this when a link comes up; the tests keep it lent.
        l.ble.lend(Box::leak(Box::new(LinkMem::new())));
        l.ble.lasting = true;
        l
    }

    /// As the firmware runs it: [`lamp`] without lasting links.
    fn shipped(mac: [u8; 6], mesh: bool) -> WithBle<WifiP2p> {
        let mut l = lamp(mac);
        l.ble.lasting = LASTING_LINKS;
        l.set_readable(if mesh { crate::backhaul::Readable::Mesh(MESH) } else { crate::backhaul::Readable::Plain });
        l
    }

    /// Lasting links are off: a member asks for no parent, says it takes no link, and closes at
    /// once one that an older build makes to it.
    #[test]
    fn a_member_neither_makes_nor_takes_a_lasting_link() {
        let t = 100_000_000;
        let mut b = shipped(B, true);
        b.ble.poll(t, false, false, false);
        assert!(!b.ble.linkable());
        assert!(!b.ble.orphan(t + 10 * ORPHAN_US, true));
        assert!(!b.ble.request(t, [9; 6], 0x2002, Why::Parent));
        assert_eq!(b.ble.take_order(), None);
        b.ble.link_up(t, LinkRole::Peripheral, [7; 6], -45);
        assert_eq!(b.ble.take_order(), Some(Order::Disconnect));
        b.ble.link_down(t + 50_000);
        assert!(!b.ble.request(t + 60_000, [9; 6], 0x2002, Why::Deliver), "the phone's turn");
        assert!(b.ble.request(t + 50_000 + PHONE_GAP_US, [9; 6], 0x2002, Why::Deliver), "an invite still goes");
    }

    /// Every link ends after SHORT_LINK_US on either end, whatever the other lamp does: it talks
    /// on, it is silent, an invite is still on its way. Then a phone has PHONE_GAP_US.
    #[test]
    fn a_short_link_ends_on_this_lamps_own_clock() {
        let t = 1_000_000;
        for (mesh, role, talks, inviting) in
            [(true, LinkRole::Central, false, false), (true, LinkRole::Central, true, true), (false, LinkRole::Peripheral, false, false), (false, LinkRole::Peripheral, true, false)]
        {
            let mut b = shipped(B, mesh);
            if role == LinkRole::Central {
                assert!(b.ble.request(t, [7; 6], 0x1001, Why::Deliver));
                b.ble.take_order();
            }
            b.ble.link_up(t, role, [7; 6], -45);
            for k in 1..=20 {
                if talks {
                    assert!(b.on_ble(t + k * 1_000_000, &link_frame(&A, MESH, true)));
                    assert!(b.recv(&mut [0u8; MTU]).is_some());
                }
                b.ble.poll(t + k * 1_000_000, false, false, inviting);
                assert_eq!(b.ble.take_order(), None, "{role:?} up at {k} s");
            }
            b.ble.poll(t + SHORT_LINK_US + 1, false, false, inviting);
            assert_eq!(b.ble.take_order(), Some(Order::Disconnect), "{role:?} talks {talks}");
            // Still up: ordered again only after CLOSE_RETRY_US, and counted once.
            let closed = t + SHORT_LINK_US + 1;
            for k in 1..=20 {
                b.ble.poll(closed + k * CLOSE_RETRY_US / 20, false, false, inviting);
                assert_eq!(b.ble.take_order(), None);
            }
            b.ble.poll(closed + CLOSE_RETRY_US + 1, false, false, inviting);
            assert_eq!(b.ble.take_order(), Some(Order::Disconnect), "again after CLOSE_RETRY_US");
            assert_eq!(b.ble.stats.closed_idle, 1);
            let down = closed + CLOSE_RETRY_US + 50_000;
            b.ble.link_down(down);
            b.ble.poll(down + PHONE_GAP_US - 1, false, false, inviting);
            assert!(!b.ble.linkable());
            assert!(!b.ble.request(down + PHONE_GAP_US - 1, [7; 6], 0x1001, Why::Deliver));
            b.ble.poll(down + PHONE_GAP_US, false, false, inviting);
            assert_eq!(b.ble.linkable(), !mesh, "only a lamp in no mesh is linked again");
        }
    }

    /// An invite's target is linked three times, 20 s apart, then once a minute; a new invite
    /// starts again.
    #[test]
    fn an_invites_links_get_rarer() {
        let mut b = shipped(B, true);
        let mut t = 1_000_000;
        let mut at = Vec::new();
        for _ in 0..400 {
            b.ble.poll(t, false, false, false);
            if !b.ble.busy() && !b.ble.delivery_waits(0x1001, t) && b.ble.request(t, [7; 6], 0x1001, Why::Deliver) {
                at.push(t / 1_000_000);
            }
            t += 1_000_000;
        }
        let gaps: Vec<i64> = at.windows(2).map(|w| w[1] - w[0]).collect();
        assert!(gaps[..2].iter().all(|g| (20..30).contains(g)) && gaps[2..].iter().all(|g| *g >= 60), "{gaps:?}");
        assert!(b.ble.delivery_waits(0x1001, at[at.len() - 1] * 1_000_000 + 30_000_000));
        b.ble.invited_anew(0x1001);
        assert!(!b.ble.delivery_waits(0x1001, at[at.len() - 1] * 1_000_000 + 30_000_000));
    }

    /// The firmware holds the leg by reference: the backhaul in the mesh's heap block grows
    /// by one pointer, not by the leg (`mesh_ffi.rs` pins the block to main's size on the C6).
    #[test]
    fn a_leg_held_by_reference_costs_the_block_one_pointer() {
        assert_eq!(
            core::mem::size_of::<WithBle<WifiP2p, &'static mut BleLeg>>(),
            core::mem::size_of::<WifiP2p>().next_multiple_of(core::mem::align_of::<usize>()) + core::mem::size_of::<usize>()
        );
        // And the link's ring and keys are not in the leg either: only lent.
        assert!(core::mem::size_of::<BleLeg>() < 512, "{}", core::mem::size_of::<BleLeg>());
        assert!(core::mem::size_of::<LinkMem>() > TXQ * FRAME_MAX);
        // The leg works the same by reference.
        let leg: &'static mut BleLeg = Box::leak(Box::new(BleLeg::new()));
        let mut cfg = P2pConfig::new(A);
        cfg.mesh_id = Some(MESH);
        let mut a = WithBle::with_leg(WifiP2p::new(cfg, 6), leg);
        a.ble.lend(Box::leak(Box::new(LinkMem::new())));
        a.ble.link_up(1_000, LinkRole::Central, [9; 6], -60);
        a.send_class(&sealed(0x1001, 60), None, TxClass::Data).unwrap();
        assert_eq!(a.ble.tx_pending(), 1);
    }

    /// The link's memory is lent only while a link is up: without it nothing is queued
    /// (and nothing breaks), and it comes back only once the link is down.
    #[test]
    fn link_memory_is_lent_while_linked_and_reclaimed_after() {
        let mut cfg = P2pConfig::new(A);
        cfg.mesh_id = Some(MESH);
        let mut a = WithBle::new(WifiP2p::new(cfg, 6));
        assert!(!a.ble.has_mem());
        a.ble.link_up(1_000, LinkRole::Central, [9; 6], -60);
        // Up with nothing lent (the firmware's allocation failed): the air still carries it.
        a.send_class(&sealed(0x1001, 60), None, TxClass::Data).unwrap();
        assert_eq!((a.ble.tx_pending(), a.ble.stats.tx_err), (0, 1));
        assert_eq!(a.inner.tx_pending(), 1, "the air is unaffected");
        assert!(!a.ble.carried(1));
        assert_eq!(a.flush_ble(2_000, &mut Sent::default()), 0);
        // Lent: frames queue and go.
        a.ble.lend(Box::leak(Box::new(LinkMem::new())));
        a.send_class(&sealed(0x1001, 60), None, TxClass::Data).unwrap();
        assert_eq!(a.ble.tx_pending(), 1);
        assert!(a.ble.reclaim().is_none(), "not while the link is up");
        assert_eq!(a.flush_ble(3_000, &mut Sent::default()), 1);
        a.send_class(&sealed(0x1001, 60), None, TxClass::Data).unwrap();
        // Down: emptied, and the firmware takes it back to free it.
        a.ble.link_down(4_000);
        assert_eq!(a.ble.tx_pending(), 0);
        let m = a.ble.reclaim().expect("reclaimed after the link went down");
        assert!(m.txq.iter().all(|s| !s.used));
        assert!(!a.ble.has_mem() && a.ble.reclaim().is_none());
        // A new link with fresh memory starts empty.
        a.ble.lend(m);
        a.ble.link_up(5_000, LinkRole::Peripheral, [8; 6], -60);
        assert_eq!(a.ble.tx_pending(), 0);
    }

    /// A neighbour that says it is leaving (ctrldrop C11) reaches the backhaul under the leg:
    /// it stops spending airtime on unicasts to it.
    #[test]
    fn peer_away_reaches_the_inner_backhaul() {
        use crate::envelope::{seal, MicLen};
        let mut a = WithBle::new(WifiP2p::new(P2pConfig::new(A), 1));
        let h = Header { mesh_id: 5, epoch: 1, src: 0x2002, counter: 7, long: true };
        let mut body = [0u8; 64];
        let n = seal(&[9; 16], MicLen::M8, &h, b"hello", &mut body).unwrap();
        let mut f = [0u8; FRAME_MAX];
        let len = p2p::encode(&p2p::BROADCAST, &B, 1, p2p::KIND_MESH_V1, &body[..n], &mut f).unwrap();
        a.inner.on_frame(1_000, &f[..len], None);
        assert!(a.inner.hears(0x2002, 1_000), "B is a neighbour");
        assert_eq!(a.inner.stats.peers_away, 0);
        a.peer_away(2_000, 0x2002);
        assert_eq!(a.inner.stats.peers_away, 1, "forwarded to the air");
    }

    fn sealed(src: NodeId, len: usize) -> Vec<u8> {
        let h = Header { mesh_id: MESH, epoch: 0, src, counter: 7, long: true };
        let mut b = h.encode().to_vec();
        let n = len.max(b.len());
        b.resize(n, 0xAB);
        b
    }

    #[test]
    fn prio_classes() {
        assert_eq!(Prio::of(TxClass::Range, 10), None);
        assert_eq!(Prio::of(TxClass::Time, 40), Some(Prio::High));
        assert_eq!(Prio::of(TxClass::Discovery, 40), Some(Prio::High));
        assert_eq!(Prio::of(TxClass::Data, 60), Some(Prio::Normal));
        assert_eq!(Prio::of(TxClass::Data, 200), Some(Prio::Bulk));
    }

    #[test]
    fn frames_cross_a_link_both_ways_like_the_air() {
        let (mut a, mut b) = (lamp(A), lamp(B));
        assert!(a.ble.request(0, [9; 6], 0x2002, Why::Parent));
        assert_eq!(a.ble.take_order(), Some(Order::Connect { addr: [9; 6], node: 0x2002, gentle: false }));
        assert!(!a.ble.linkable());
        a.ble.link_up(1_000, LinkRole::Central, [9; 6], -60);
        b.ble.link_up(1_000, LinkRole::Peripheral, [8; 6], -61);
        assert_eq!(a.ble.peer(), Some(0x2002));
        assert_eq!(b.ble.peer(), None, "the peripheral learns its peer from the first frame");
        // A broadcast goes on the air and over the link.
        let f = sealed(0x1001, 60);
        a.send_class(&f, None, TxClass::Data).unwrap();
        let mut s = Sent::default();
        assert_eq!(a.flush_ble(2_000, &mut s), 1);
        assert!(b.on_ble(2_100, &s.0[0]));
        assert_eq!(b.ble.peer(), None, "not before the stack opened a frame from it");
        b.ble.opened_from_link(2_200, 0x1001);
        assert_eq!(b.ble.peer(), Some(0x1001));
        let mut buf = [0u8; MTU];
        let m = b.recv(&mut buf).unwrap();
        assert_eq!((m.backhaul, m.len, m.src_mac, m.rx_us), (BLE_BACKHAUL, f.len(), A, 2_100));
        assert_eq!(&buf[..m.len], &f[..]);
        // A unicast to the peer goes over the link only (b's air queue stays empty).
        let g = sealed(0x2002, 50);
        b.send_class(&g, Some(0x1001), TxClass::Data).unwrap();
        let mut s2 = Sent::default();
        assert_eq!(b.flush_ble(3_000, &mut s2), 1);
        assert_eq!(b.inner.tx_pending(), 0, "nothing on b's air");
        // Taken by a loop pass 9 ms after it arrived: the stack gets the arrival.
        assert!(a.on_ble_at(12_100, 3_100, &s2.0[0]));
        assert_eq!(a.ble.link.unwrap().last_rx_us, 12_100);
        // Another source on the same link is refused.
        let mut other = s2.0[0].clone();
        other[10..16].copy_from_slice(&[0x02, 0, 0, 0, 0x30, 0x03]);
        assert!(!a.on_ble(3_200, &other));
        assert_eq!(a.ble.stats.rx_bad_src, 1);
        // Ranging never crosses.
        a.send_class(&sealed(0x1001, 30), None, TxClass::Range).unwrap();
        assert_eq!(a.ble.tx_pending(), 0);
        // The topology shows the link as BLE, once the stack opened a frame from it.
        let mut out = [Link::EMPTY; 4];
        assert_eq!(a.links(4_000, &mut out), 0, "no neighbour before");
        a.ble.opened_from_link(3_100, 0x2002);
        let n = a.links(4_000, &mut out);
        assert_eq!(n, 1);
        assert_eq!((out[0].node, out[0].tx_pct), (0x2002, BLE_TX_BASE + 100));
    }

    #[test]
    fn unknown_unicasts_go_over_the_link_known_ones_stay_on_the_air() {
        let mut a = lamp(A);
        a.ble.link_up(0, LinkRole::Peripheral, [9; 6], -60);
        // A BLE-only member: the air knows nobody, so everything goes to its parent.
        a.send_class(&sealed(0x1001, 40), Some(0x5555), TxClass::Data).unwrap();
        assert_eq!(a.ble.tx_pending(), 1);
    }

    #[test]
    fn budget_paces_and_bulk_leaves_room_for_control_and_time() {
        let mut a = lamp(A);
        a.ble.request(0, [9; 6], 0x2002, Why::Parent);
        a.ble.link_up(0, LinkRole::Central, [9; 6], -60);
        let to = Some(0x2002);
        let bulk = |a: &mut WithBle<WifiP2p>, len| a.send_class(&sealed(0x1001, len), to, TxClass::Data);
        // Bulk takes at most its share of the queue; the node holds its own bulk back then.
        for _ in 0..BULK_SLOTS {
            bulk(&mut a, 200).unwrap();
        }
        assert!(!a.bulk_room() && !a.ble.bulk_room());
        assert_eq!(bulk(&mut a, 200), Err(Busy), "bulk beyond its share is refused");
        assert_eq!(a.ble.stats.dropped, [0, 0, 1]);
        // Control and time still get in, and the queue fills with them.
        a.send_class(&sealed(0x1001, 60), to, TxClass::Data).unwrap();
        a.send_class(&sealed(0x1001, 40), to, TxClass::Time).unwrap();
        assert_eq!(a.ble.tx_pending(), TXQ);
        // A full queue: control takes the newest bulk frame's slot.
        a.send_class(&sealed(0x1001, 60), to, TxClass::Data).unwrap();
        assert_eq!(a.ble.stats.dropped, [0, 0, 2]);
        let mut s = Sent::default();
        // Time first, then control, then bulk; the burst covers this queue.
        assert_eq!(a.flush_ble(0, &mut s), TXQ);
        assert!(s.0[0].len() < 100 && s.0[1].len() < 120 && s.0[3].len() > 200, "{:?}", s.0.iter().map(|f| f.len()).collect::<Vec<_>>());
        assert!(a.bulk_room());
        // Paced: a burst's worth of pages goes at once, then the budget's rate.
        let (mut sent, mut t, first) = (0, 1, s.0.len());
        while sent < 30 {
            if a.bulk_room() {
                bulk(&mut a, 240).unwrap();
            }
            sent += a.flush_ble(t, &mut s);
            t += 10_000;
        }
        let bytes: usize = s.0[first..].iter().map(|f| f.len()).sum();
        let rate = (bytes as i64 - BURST_B as i64) * 1_000_000 / t;
        assert!(rate <= BUDGET_BPS as i64 * 11 / 10, "paced at {rate} B/s");
        assert_eq!(a.ble.stats.dropped, [0, 0, 2], "paced, not dropped");
        // A link that cannot take a frame now (its credit window) keeps it.
        struct Full;
        impl BleTx for Full {
            fn ready(&self) -> bool {
                false
            }
            fn send(&mut self, _: &[u8]) -> bool {
                unreachable!()
            }
        }
        a.send_class(&sealed(0x1001, 40), to, TxClass::Data).unwrap();
        let before = a.ble.tx_pending();
        assert_eq!(a.flush_ble(t + 2_000_000, &mut Full), 0);
        assert_eq!(a.ble.tx_pending(), before);
        // A failing send keeps the frame.
        let mut bad = Sent(Vec::new(), true);
        assert_eq!(a.flush_ble(t + 3_000_000, &mut bad), 0);
        assert_eq!(a.ble.tx_pending(), before);
    }

    #[test]
    fn a_mesh_packet_crosses_a_link_once() {
        let (mut a, mut b) = (lamp(A), lamp(B));
        a.ble.link_up(0, LinkRole::Central, [9; 6], -60);
        b.ble.link_up(0, LinkRole::Peripheral, [8; 6], -60);
        let f = sealed(0x1001, 60);
        let p = Flood { key: 0x1001_0007_00, prio: swarm_net::mesh::PRIO_NORMAL };
        // Sent once over the link; the same packet again (another relay of it) is not.
        a.send_flood(&f, None, TxClass::Data, p).unwrap();
        a.send_flood(&f, None, TxClass::Data, p).unwrap();
        assert_eq!((a.ble.tx_pending(), a.ble.stats.tx_once), (1, 1));
        // A retry is another attempt: it goes.
        a.send_flood(&f, None, TxClass::Data, Flood { key: p.key + 1, ..p }).unwrap();
        assert_eq!(a.ble.tx_pending(), 2);
        // b got it over the link: its relay goes to its air, never back over the link.
        b.ble.note_from_link(p.key);
        b.send_flood(&f, None, TxClass::Data, p).unwrap();
        assert_eq!((b.ble.tx_pending(), b.ble.stats.tx_once), (0, 1));
        assert_eq!(b.inner.tx_pending(), 1, "still on b's air");
        // Nor as a unicast to the peer it came from.
        b.send_flood(&f, Some(0x1001), TxClass::Data, p).unwrap();
        assert_eq!(b.ble.tx_pending(), 0);
        // The swarm's classes map onto the link's: bulk is bulk, high is time's class.
        assert_eq!(Prio::of_flood(swarm_net::mesh::PRIO_BULK), Prio::Bulk);
        assert_eq!(Prio::of_flood(swarm_net::mesh::PRIO_HIGH), Prio::High);
        // A new link forgets what the last one carried.
        b.ble.link_down(1);
        b.ble.link_up(2, LinkRole::Peripheral, [8; 6], -60);
        assert!(!b.ble.carried(p.key));
    }

    #[test]
    fn rx_is_rate_limited_and_needs_a_link() {
        let (mut a, mut b) = (lamp(A), lamp(B));
        let mut s = Sent::default();
        a.ble.link_up(0, LinkRole::Central, [9; 6], -60);
        for _ in 0..3 {
            a.send_class(&sealed(0x1001, 30), None, TxClass::Data).unwrap();
        }
        a.flush_ble(0, &mut s);
        assert!(!b.on_ble(0, &s.0[0]), "no link");
        assert_eq!(b.ble.stats.rx_no_link, 1);
        b.ble.link_up(0, LinkRole::Peripheral, [8; 6], -60);
        let mut taken = 0;
        let mut buf = [0u8; MTU];
        for i in 0..(RX_BURST + 4) {
            if b.on_ble(10, &s.0[(i % 3) as usize]) {
                taken += 1;
            }
            while b.recv(&mut buf).is_some() {}
        }
        assert_eq!(taken, RX_BURST);
        assert_eq!(b.ble.stats.rx_limited, 4);
    }

    /// A time beacon's stamp counts once its arrival is confirmed, and not if it missed more
    /// connection events than its error allows for, whatever the link's interval is.
    #[test]
    fn a_late_time_beacon_gives_no_stamp() {
        for (role, slot) in [(LinkRole::Central, 50_000i64), (LinkRole::Peripheral, 50_000), (LinkRole::Central, 100_000), (LinkRole::Peripheral, 100_000)] {
            for (late, k) in [(3_000, 0), (slot + 3_000, 1), (2 * slot + 3_000, 2), (9 * slot, 2)] {
                let mut a = lamp(A).ble;
                a.link_up(0, role, [7; 6], -60);
                a.slot_us = slot as u32;
                a.stamp = Some(TxStamp { armed_us: 0, done_us: 1_000_000, err_us: 100, air_us: 0 });
                a.stamp_waits = true;
                assert_eq!(a.take_stamp(), None, "not confirmed yet");
                a.delivered(1_000_000 + late);
                assert_eq!(a.stats.confirmed[k], 1, "{late} us late at {slot}");
                let err = a.take_stamp().unwrap().err_us;
                let used = k == 0 || k == 1 && role == LinkRole::Peripheral;
                assert_eq!(i64::from(err) <= crate::meshtime::MAX_STAMP_ERR_US, used, "{role:?}, {late} us late at {slot}: {err}");
            }
        }
        let mut a = lamp(A).ble;
        a.link_up(0, LinkRole::Central, [7; 6], -60);
        (a.stamp, a.stamp_waits) = (Some(TxStamp::default()), true);
        a.link_down(1);
        a.delivered(2);
        assert_eq!(a.take_stamp(), None, "the link went first");
    }

    /// An attempt that ran out (or was given up) is cancelled before any other is asked for, in
    /// whatever order the reasons come: the cancel is the firmware's next order even if another
    /// link is wanted in the same pass, and none is asked for until the old attempt is over.
    #[test]
    fn a_cancel_is_never_replaced_by_the_next_attempt() {
        for first in [Why::Discover, Why::Deliver, Why::Parent] {
            for second in [Why::Discover, Why::Deliver, Why::Parent] {
                for (given_up, reported) in [(false, true), (false, false), (true, true), (true, false)] {
                    let case = format!("{first:?} then {second:?}, given up {given_up}, reported {reported}");
                    let mut a = lamp(A).ble;
                    assert!(a.request(0, [9; 6], 0x2002, first));
                    assert!(matches!(a.take_order(), Some(Order::Connect { .. })));
                    let t = CONNECT_TIMEOUT_US + 1;
                    if given_up {
                        a.close();
                    } else {
                        a.poll(t, false, false, false);
                    }
                    assert!(!a.request(t, [7; 6], 0x3003, second), "{case}");
                    assert_eq!(a.take_order(), Some(Order::Disconnect), "{case}");
                    assert!(a.busy() && !a.linkable(), "{case}");
                    a.poll(t + 1_000_000, false, false, false);
                    assert!(!a.request(t + 1_000_000, [7; 6], 0x3003, second), "{case}");
                    assert_eq!(a.take_order(), None, "{case}");
                    // Over: as soon as the firmware says so, or after CANCEL_WAIT_US.
                    let mut end = t + 1_000_001;
                    if reported {
                        a.link_down(end);
                    } else {
                        end = t + CANCEL_WAIT_US + 1;
                        a.poll(end, false, false, false);
                    }
                    assert!(!a.busy(), "{case}");
                    let end = end.max(a.pause_until_s as i64 * 1_000_000);
                    assert!(a.request(end, [7; 6], 0x3003, second), "{case}");
                    assert!(matches!(a.take_order(), Some(Order::Connect { addr: [7, ..], .. })), "{case}");
                }
            }
        }
        // Given up before the firmware took it: nothing to cancel.
        let mut a = lamp(A).ble;
        a.request(0, [9; 6], 0x2002, Why::Deliver);
        a.close();
        assert_eq!((a.take_order(), a.busy()), (None, false));
    }

    #[test]
    fn links_time_out_and_close_when_done() {
        let mut a = lamp(A);
        assert!(a.ble.request(0, [9; 6], 0x2002, Why::Discover));
        assert!(!a.ble.request(0, [7; 6], 0x3003, Why::Parent), "one at a time");
        assert!(matches!(a.ble.take_order(), Some(Order::Connect { gentle: true, .. })));
        a.ble.poll(CONNECT_TIMEOUT_US + 1, false, false, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect));
        a.ble.link_down(CONNECT_TIMEOUT_US + 1);
        assert!(!a.ble.busy());
        assert!(a.ble.tried_recently(0x2002, Why::Discover, CONNECT_TIMEOUT_US + 1));
        assert!(!a.ble.tried_recently(0x2002, Why::Deliver, CONNECT_TIMEOUT_US + 1), "per reason");
        assert!(!a.ble.tried_recently(0x2002, Why::Discover, RETRY_US + 1));
        // An invite's attempt that ran out: the next one soon.
        // It takes the whole radio, so it ends before a change's last copy is sent.
        let t = CONNECT_TIMEOUT_US + 2;
        a.ble.request(t, [9; 6], 0x2002, Why::Deliver);
        assert!(matches!(a.ble.take_order(), Some(Order::Connect { gentle: false, .. })));
        a.ble.poll(t + DELIVER_CONNECT_US, false, false, false);
        assert_eq!(a.ble.take_order(), None);
        a.ble.poll(t + DELIVER_CONNECT_US + 1, false, false, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect));
        a.ble.link_down(t + DELIVER_CONNECT_US + 1);
        let copies: i64 = (0..crate::stack::RESEND_TRIES as u32).map(|k| crate::stack::RESEND_US << k).sum();
        assert!(DELIVER_CONNECT_US + 100_000 < copies);
        assert!(a.ble.tried_within(0x2002, Why::Deliver, t + DELIVER_CONNECT_US + 1, DELIVER_RETRY_US));
        assert!(!a.ble.tried_within(0x2002, Why::Deliver, t + 1 + DELIVER_RETRY_US, DELIVER_RETRY_US));
        // A discovery link closes once the hello arrived.
        a.ble.request(RETRY_US + 2, [9; 6], 0x2002, Why::Discover);
        a.ble.link_up(RETRY_US + 3, LinkRole::Central, [9; 6], -60);
        a.ble.poll(RETRY_US + 4, false, false, false);
        assert_eq!(a.ble.take_order(), None);
        a.ble.poll(RETRY_US + 5, false, true, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect));
        a.ble.link_down(RETRY_US + 6);
        // Not while an invite goes over it, however long the lamp takes; then as before.
        let t = RETRY_US + 10;
        a.ble.request(t, [9; 6], 0x2002, Why::Discover);
        a.ble.link_up(t, LinkRole::Central, [9; 6], -60);
        a.ble.poll(t + DISCOVER_LINK_US + 1, false, true, true);
        assert_eq!(a.ble.take_order(), None, "the invite's only way");
        // The invite is over (its beacon says it joined, or it ran out): time to prove it.
        a.ble.readable = crate::backhaul::Readable::Mesh(1);
        let end = t + DISCOVER_LINK_US + 1 + PROVE_US;
        a.ble.poll(end, false, true, false);
        assert_eq!(a.ble.take_order(), None);
        a.ble.poll(end + 1, false, false, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect), "it never joined");
        a.ble.link_down(end + 2);
        a.ble.readable = crate::backhaul::Readable::Any;
        // A parent link stays while its peer has no other path.
        let t = RETRY_US * 2;
        a.ble.request(t, [7; 6], 0x3003, Why::Parent);
        a.ble.link_up(t, LinkRole::Central, [7; 6], -60);
        a.ble.poll(t + IDLE_CLOSE_US * 2, false, false, false);
        assert_eq!(a.ble.take_order(), None);
        a.ble.poll(t + IDLE_CLOSE_US * 2, true, false, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect));
        // Orphan: a member that opened nothing from the air for 30 s.
        a.ble.link_down(t);
        a.ble.last_air_us = t;
        assert!(!a.ble.orphan(t + ORPHAN_US, true));
        assert!(a.ble.orphan(t + ORPHAN_US + 1, true));
        assert!(!a.ble.orphan(t + ORPHAN_US + 1, false));
    }

    /// mesh_ble_proof in trains 1226-455 and -456: a lamp up for 50.6 s joined and asked a
    /// fellow member for a link 0.1 s later, before that member's first beacon.
    #[test]
    fn a_lamp_that_just_joined_listens_before_it_wants_a_parent() {
        const S: i64 = 1_000_000;
        let wants = |up: i64, joined: i64, heard: Option<i64>| {
            // The first instant (0.1 s passes) at which the lamp is an orphan.
            let mut a = lamp(A);
            (0..1200).map(|k| up + k * S / 10).find(|&now| {
                if heard.is_some_and(|h| now >= h && now - S / 10 < h) {
                    a.ble.last_air_us = now;
                }
                let member = now >= joined;
                a.ble.listen_first(now, member);
                a.ble.orphan(now, member)
            })
        };
        // Listening for a mesh since boot, joined at 50.6 s; the other member's beacon at 51.1 s.
        let joined = 50_600_000;
        assert_eq!(wants(S, joined, Some(joined + S / 2)), Some(joined + S / 2 + ORPHAN_US + S / 10));
        // Nobody on the air (a Bluetooth-only lamp): its parent 3 s after joining.
        let w = wants(S, joined, None).unwrap();
        assert!((joined + JOIN_LISTEN_US..=joined + JOIN_LISTEN_US + S / 5).contains(&w), "{w}");
        // A member whose mesh starts late (MESH ON long after boot) listens first too.
        let w = wants(joined, 0, None).unwrap();
        assert!((joined + JOIN_LISTEN_US..=joined + JOIN_LISTEN_US + S / 5).contains(&w), "{w}");
        // One that restarts keeps the longer wait: its Wi-Fi is still coming up.
        assert!(wants(2 * S, 0, None).unwrap() >= ORPHAN_US);
    }

    /// Ten lamps heard once and out of reach since: more than the attempts remembered. The
    /// Nearby list open for 10 minutes, the member asks one at a time, with a pause between.
    #[test]
    fn unreachable_lamps_cost_a_bounded_share_of_the_radio() {
        const S: i64 = 1_000_000;
        let (mut a, mut attempts, mut trying) = (lamp(A), 0, 0);
        for k in 0..6_000 {
            let now = 60 * S + k * S / 10;
            a.ble.poll(now, false, false, false);
            if let Some(n) = (1..=10).find(|&n| !a.ble.tried_recently(n, Why::Discover, now)) {
                attempts += a.ble.request(now, [n as u8; 6], n, Why::Discover) as u32;
            }
            trying += a.ble.connecting.is_some() as u32;
            a.ble.take_order();
        }
        assert!((12..=20).contains(&attempts), "{attempts} attempts in 10 min");
        assert!(trying <= 6_000 * 13 / 100, "trying for {trying} of 6000 passes");
        // An orphan still asks for its parent, and an invite its target, at once.
        let now = 700 * S;
        a.ble.link_down(now);
        a.ble.request(now, [9; 6], 9, Why::Discover);
        a.ble.poll(now + CONNECT_TIMEOUT_US + 1, false, false, false);
        a.ble.link_down(now + CONNECT_TIMEOUT_US + 1);
        assert!(!a.ble.request(now + 5 * S, [8; 6], 8, Why::Discover));
        assert!(a.ble.request(now + 5 * S, [7; 6], 7, Why::Parent));
    }

    /// A member link to a lamp that turns out to be on Wi-Fi goes soon: each lamp has one
    /// Bluetooth connection, and a phone may want it.
    #[test]
    fn a_link_to_a_member_heard_on_wifi_is_short() {
        let mut a = lamp(A);
        let t = 60_000_000;
        assert!(a.ble.request(t, [9; 6], 0x2002, Why::Parent));
        a.ble.take_order();
        a.ble.link_up(t, LinkRole::Central, [9; 6], -60);
        a.ble.poll(t + SPARE_LINK_US, true, false, false);
        assert_eq!(a.ble.take_order(), None);
        a.ble.poll(t + SPARE_LINK_US + 1, false, false, false);
        assert_eq!(a.ble.take_order(), None, "its only path to the mesh: kept");
        a.ble.poll(t + SPARE_LINK_US + 2, true, false, false);
        assert_eq!(a.ble.take_order(), Some(Order::Disconnect));
    }

    /// A frame of mesh `mesh`, sealed (epoch 1) unless `plain`, from `sa` over the link.
    fn link_frame(sa: &[u8; 6], mesh: u32, plain: bool) -> Vec<u8> {
        let h = Header { mesh_id: mesh, epoch: if plain { 0 } else { 1 }, src: node_id_from_mac(sa), counter: 9, long: true };
        let mut body = h.encode().to_vec();
        body.resize(40, 0xCD);
        let mut f = [0u8; FRAME_MAX];
        let n = p2p::encode(&p2p::BROADCAST, sa, 1, p2p::KIND_MESH_V1, &body, &mut f).unwrap();
        f[..n].to_vec()
    }

    /// A member (it holds this mesh's key) as a peripheral.
    fn member_peripheral(t: i64) -> WithBle<WifiP2p> {
        let mut b = lamp(B);
        b.set_readable(crate::backhaul::Readable::Mesh(MESH));
        b.ble.link_up(t, LinkRole::Peripheral, [7; 6], -45);
        b
    }

    fn counted(b: &WithBle<WifiP2p>, t: i64) -> usize {
        let mut out = [Link::default(); 4];
        b.links(t, &mut out)
    }

    /// 1225-415 mesh_neighbour (`mesh/peers` = 3, want 2): a lamp of another mesh linked to
    /// a member as its central. Its sealed frames never reach the stack, it is never a
    /// neighbour (nor does the member learn an id from it), and the member closes the link
    /// after PROVE_US, so it cannot keep a member of this mesh off the one connection.
    #[test]
    fn a_lamp_of_another_mesh_is_no_neighbour_and_loses_the_link() {
        const STRANGER: [u8; 6] = [0x02, 0, 0, 0, 0x40, 0x04];
        let t = 1_000_000;
        let mut b = member_peripheral(t);
        let mut buf = [0u8; MTU];
        for k in 0..20 {
            assert!(!b.on_ble(t + k * 100_000, &link_frame(&STRANGER, 0x0BAD_0BAD, false)));
        }
        assert_eq!(b.ble.stats.rx_other_mesh, 20);
        assert!(b.recv(&mut buf).is_none(), "nothing of another mesh is queued for the stack");
        assert_eq!((b.ble.peer(), b.ble.proven_peer(), counted(&b, t + 2_000_000)), (None, None, 0));
        // Its plain frames (a hello, an invite) still go up, as on the air: never counted.
        assert!(b.on_ble(t + 2_100_000, &link_frame(&STRANGER, 0x0BAD_0BAD, true)));
        assert!(b.recv(&mut buf).is_some());
        assert_eq!(counted(&b, t + 2_200_000), 0);
        b.ble.poll(t + PROVE_US, false, false, false);
        assert_eq!(b.ble.take_order(), None, "kept until PROVE_US");
        b.ble.poll(t + PROVE_US + 1, false, false, false);
        assert_eq!(b.ble.take_order(), Some(Order::Disconnect));
        assert_eq!(b.ble.stats.closed_foreign, 1);
        b.ble.link_down(t + PROVE_US + 50_000);
        assert!(b.ble.linkable(), "free for this mesh's members again");
    }

    /// A member whose first frames the stack cannot open yet (just booted: no counter
    /// reservation, a short header before a long one, a stale epoch) keeps its link once it
    /// sent one sealed frame of this mesh, even just before PROVE_US; it counts as a
    /// neighbour, and the peripheral learns its id, when the stack opens one.
    #[test]
    fn a_slow_member_keeps_its_link_and_counts_once_opened() {
        let t = 1_000_000;
        let mut b = member_peripheral(t);
        let mut buf = [0u8; MTU];
        assert!(b.on_ble(t + PROVE_US - 1, &link_frame(&A, MESH, false)));
        assert!(b.recv(&mut buf).is_some(), "this mesh's sealed frames go to the stack");
        assert_eq!((b.ble.peer(), counted(&b, t + PROVE_US)), (None, 0), "not opened yet");
        for k in 1..=30 {
            b.ble.poll(t + k * 1_000_000, false, false, false);
            assert_eq!(b.ble.take_order(), None, "kept at {k} s");
        }
        // Another member's frame carried over the link (the peer relays it unchanged, or a
        // stranger replays it) proves nothing: only one the peer sealed.
        b.ble.opened_from_link(t + 20_000_000, 0x3003);
        assert_eq!((b.ble.proven_peer(), b.ble.stats.proof_other_src), (None, 1));
        b.ble.opened_from_link(t + 25_000_000, 0x1001);
        assert_eq!((b.ble.peer(), b.ble.proven_peer()), (Some(0x1001), Some(0x1001)));
        assert_eq!(counted(&b, t + 25_000_000), 1);
        assert_eq!((b.ble.stats.prove_ms, b.ble.stats.prove_ms_max, b.ble.stats.closed_foreign), (25_000, 25_000, 0));
    }

    /// Forced-link HITL (#1200): a BLE-only member's mesh went off with its link up, and its
    /// parent counted it in `mesh/peers` for minutes. A proven peer counts while its frames
    /// keep opening; silent for SILENT_US, it drops out and the link is closed.
    #[test]
    fn a_proven_peer_that_goes_quiet_stops_counting_and_loses_the_link() {
        let t = 1_000_000;
        let mut b = member_peripheral(t);
        let mut buf = [0u8; MTU];
        assert!(b.on_ble(t + 100_000, &link_frame(&A, MESH, false)));
        assert!(b.recv(&mut buf).is_some());
        b.ble.opened_from_link(t + 100_000, 0x1001);
        // Talking: a frame opened every second keeps it counted and linked, well past SILENT_US.
        let mut last = t + 100_000;
        for k in 1..=30 {
            last = t + 100_000 + k * 1_000_000;
            b.ble.opened_from_link(last, 0x1001);
            b.ble.poll(last, false, false, false);
            assert_eq!(b.ble.take_order(), None, "kept at {k} s");
            assert_eq!(counted(&b, last), 1);
        }
        // Quiet from here (the connection stays up).
        assert_eq!((counted(&b, last + SILENT_US), b.ble.proven_peer()), (1, Some(0x1001)));
        b.ble.poll(last + SILENT_US, false, false, false);
        assert_eq!(b.ble.take_order(), None, "kept until SILENT_US");
        assert_eq!(counted(&b, last + SILENT_US + 1), 0, "no neighbour once quiet");
        b.ble.poll(last + SILENT_US + 1, false, false, false);
        assert_eq!(b.ble.proven_peer(), None);
        assert_eq!(b.ble.take_order(), Some(Order::Disconnect));
        assert_eq!((b.ble.stats.closed_silent, b.ble.stats.closed_foreign), (1, 0));
        // Until the firmware reports it down: counted once, ordered again only now and then
        // (the HITL saw closed_foreign climb by one each loop pass).
        let closed = last + SILENT_US + 1;
        for k in 1..=10 {
            b.ble.poll(closed + k * 100_000, false, false, false);
            assert_eq!(b.ble.take_order(), None, "not again at {k}00 ms");
        }
        b.ble.poll(closed + CLOSE_RETRY_US + 1, false, false, false);
        assert_eq!(b.ble.take_order(), Some(Order::Disconnect), "again after CLOSE_RETRY_US");
        assert_eq!(b.ble.stats.closed_silent, 1);
        b.ble.link_down(closed + CLOSE_RETRY_US + 50_000);
        assert!(b.ble.linkable());
    }

    /// A lamp that joins over its link (an invite delivered by the central) waits for proof
    /// from then, not from the link coming up long before.
    #[test]
    fn joining_over_the_link_restarts_the_wait() {
        let t = 1_000_000;
        let mut b = lamp(B);
        b.set_readable(crate::backhaul::Readable::Plain);
        b.ble.link_up(t, LinkRole::Peripheral, [7; 6], -45);
        b.ble.poll(t + 2 * PROVE_US, false, false, false);
        b.set_readable(crate::backhaul::Readable::Mesh(MESH));
        b.ble.poll(t + 2 * PROVE_US + 100_000, false, false, false);
        assert_eq!(b.ble.take_order(), None, "just joined: the wait starts now");
        assert!(b.on_ble(t + 2 * PROVE_US + 600_000, &link_frame(&A, MESH, false)));
        b.ble.opened_from_link(t + 2 * PROVE_US + 600_000, 0x1001);
        assert_eq!(b.ble.stats.prove_ms, 600);
    }

    /// A lamp that is in no mesh is linked by members to read its hello or deliver an
    /// invite: only plain frames cross, and it never closes that link for want of proof.
    #[test]
    fn a_lamp_in_no_mesh_keeps_a_discovery_link() {
        let t = 1_000_000;
        let mut b = lamp(B);
        b.set_readable(crate::backhaul::Readable::Plain);
        b.ble.link_up(t, LinkRole::Peripheral, [7; 6], -45);
        assert!(b.on_ble(t + 100_000, &link_frame(&A, MESH, true)));
        assert!(!b.on_ble(t + 200_000, &link_frame(&A, MESH, false)), "sealed: no key");
        b.ble.poll(t + 3 * PROVE_US, false, false, false);
        assert_eq!(b.ble.take_order(), None);
    }
}
