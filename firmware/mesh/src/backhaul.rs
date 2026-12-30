//! The backhaul seam (docs/design/mesh.md §3.2): one radio or link that carries mesh frames.
//!
//! The swarm (`swarm_net`, //firmware/mesh/swarm) has no radio seam: upstream's UWB radio task
//! drove it from its TDMA schedule. A backhaul owns framing below the mesh (802.11 action
//! frames, UDP datagrams, UWB frames), the channel, the rate and pacing; the mesh layer hands
//! it opaque frames and gets opaque frames back, with their metadata. [`crate::Node`] drives
//! `swarm_net` from these calls.

/// A mesh node id (u16, derived from the factory MAC; design §3.3). `0xFFFF` is broadcast.
pub type NodeId = u16;

/// Which of a node's backhauls a frame came in on (a node with two relays across them).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct BackhaulId(pub u8);

/// Which sealed frames this node can open (its guard's key, [`crate::security`]): a backhaul
/// with a bounded receive queue leaves the others out of it, so frames of meshes the node
/// holds no key for cannot crowd out the plain frames it waits for (an invite, an advert).
/// Plain frames ([`crate::envelope::EPOCH_PLAIN`]) are always taken.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Readable {
    /// Every frame (no guard state given yet; tests that drive a backhaul alone).
    #[default]
    Any,
    /// Plain frames only: no key.
    Plain,
    /// Plain frames, and sealed frames of this mesh.
    Mesh(u32),
}

impl Readable {
    /// Whether a frame with this envelope header is worth queueing.
    pub fn takes(self, h: &crate::envelope::Header) -> bool {
        match self {
            Readable::Any => true,
            _ if h.epoch == crate::envelope::EPOCH_PLAIN => true,
            Readable::Plain => false,
            Readable::Mesh(id) => h.mesh_id == id,
        }
    }
}

/// What a frame is for, so a backhaul can pick how to carry it (M3, design §4.1/§4.3): on
/// 802.11, discovery (beacons, adverts, joins) always goes out as one broadcast, where a lost
/// frame costs nothing (the next one comes within a second); data can go as unicasts with
/// MAC ACKs and retries to each neighbour instead (`wifi_p2p::GroupPolicy`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum TxClass {
    /// Beacons, adverts, join traffic: periodic, loss tolerated.
    Discovery,
    /// Mesh packets (floods, relays, page protocol): must arrive.
    #[default]
    Data,
    /// A time beacon (M4, [`crate::meshtime`]): one broadcast, never retried (a retry would
    /// carry the first attempt's stamp), whose completion the backhaul stamps
    /// ([`Backhaul::take_tx_stamp`]).
    Time,
    /// A ranging message ([`crate::ranging`]): one hop, ACKed unicast (the ACK is the
    /// exchange), never a fan-out.
    Range,
}

/// When a frame went out on this node's clock (µs): armed, and done (the midpoint of the
/// bracket between the last poll that saw it in flight and the one that saw it done; the
/// bracket's half-width is `err_us`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TxStamp {
    pub armed_us: i64,
    pub done_us: i64,
    pub err_us: i32,
    /// The frame's time on air, if receivers stamp its start ([`RxMeta::air_us`]); else 0.
    pub air_us: u16,
}

/// Which mesh packet a frame carries, for a leg that must send each packet once
/// ([`crate::ble_leg`]): `key` names the copy (`origin`, `id`, `attempt`), `prio` is the
/// swarm's relay class (`swarm_net::mesh::PRIO_*`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flood {
    pub key: u64,
    pub prio: usize,
}

impl Flood {
    pub fn of(h: &swarm_net::mesh::Header, prio: usize) -> Flood {
        Flood { key: (h.origin as u64) << 24 | (h.id as u64) << 8 | h.attempt as u64, prio }
    }
}

/// Back-pressure: the backhaul cannot queue the frame now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Busy;

/// What the backhaul knows about a received frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RxMeta {
    /// Frame length in the caller's buffer.
    pub len: usize,
    pub rssi_dbm: i8,
    /// Hardware RX timestamp, on this node's clock (µs).
    pub rx_us: i64,
    /// The frame's time on air if `rx_us` marks its start (the 802.11 RX vector does), so
    /// that `rx_us + air_us` is its end, which is what the sender stamps; else 0.
    pub air_us: u16,
    /// Link address of the sender, for unicast replies (backhauls without MACs make one up).
    pub src_mac: [u8; 6],
    pub backhaul: BackhaulId,
}

/// One radio (or link) that carries mesh frames. Implementations own framing, channel, rate
/// and pacing; the mesh layer sees opaque frames.
pub trait Backhaul {
    /// Largest mesh frame (after the security envelope, from M2) this backhaul carries. The
    /// mesh layer sizes its packets from it ([`crate::link::mesh_payload_for_mtu`]).
    fn mtu(&self) -> usize;
    /// Queue a frame. `dst = None` broadcasts; `Some(id)` is a link-layer unicast to that node
    /// (the backhaul maps ids to link addresses). Never blocks; `Busy` is back-pressure. A
    /// backhaul reports a full queue through [`Backhaul::may_send`] first, so `Busy` is a race
    /// and the frame is dropped (the flood's redundancy and want-ack retries cover it).
    fn send(&mut self, frame: &[u8], dst: Option<NodeId>) -> Result<(), Busy>;
    /// [`Backhaul::send`] with what the frame is for. Backhauls that carry every frame the
    /// same way keep this default.
    fn send_class(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass) -> Result<(), Busy> {
        let _ = class;
        self.send(frame, dst)
    }
    /// [`Backhaul::send_class`] of a frame that carries a mesh packet. Backhauls that send
    /// every copy keep this default.
    fn send_flood(&mut self, frame: &[u8], dst: Option<NodeId>, class: TxClass, flood: Flood) -> Result<(), Busy> {
        let _ = flood;
        self.send_class(frame, dst, class)
    }
    /// The completion of the last [`TxClass::Time`] frame (taken once), for the two-step
    /// stamp. Backhauls that cannot tell when a frame went out keep the default.
    fn take_tx_stamp(&mut self) -> Option<TxStamp> {
        None
    }
    /// The links to the neighbours this backhaul tracks (heard recently), for the mesh
    /// topology ([`crate::topo`]): up to `out.len()`, strongest first; returns how many.
    /// Backhauls that track none keep the default.
    fn links(&self, now_us: i64, out: &mut [crate::topo::Link]) -> usize {
        let _ = (now_us, out);
        0
    }
    /// Link ranging ([`crate::ranging`]) on backhauls with fine timestamps: the next probe
    /// or stamp report to send (its destination and length in `out`, at most
    /// [`crate::ranging::MSG_MAX`] bytes). Backhauls that cannot range keep the defaults.
    fn range_out(&mut self, now_us: i64, out: &mut [u8]) -> Option<(NodeId, usize)> {
        let _ = (now_us, out);
        None
    }
    /// A ranging message from neighbour `from`.
    fn range_in(&mut self, now_us: i64, from: NodeId, body: &[u8]) {
        let _ = (now_us, from, body);
    }
    /// The measured range to neighbour `node` (this node ranged it).
    fn link_range(&self, now_us: i64, node: NodeId) -> Option<crate::ranging::LinkRange> {
        let _ = (now_us, node);
        None
    }
    /// Neighbour `node` said it is leaving (ctrldrop C11): stop spending airtime on it (no
    /// more unicasts to it) until it is heard again. Backhauls with no per-peer sends keep
    /// the default.
    /// The guard opened a frame this backhaul delivered (`meta`), sealed by `src`: the sender
    /// is a member of this mesh. Only such a neighbour counts in [`Backhaul::links`] (a frame
    /// that merely names this mesh's id in its clear header proves nothing). Backhauls that
    /// list no links keep the default.
    fn opened(&mut self, now_us: i64, meta: &RxMeta, src: NodeId) {
        let _ = (now_us, meta, src);
    }
    fn peer_away(&mut self, now_us: i64, node: NodeId) {
        let _ = (now_us, node);
    }
    /// Next received frame, copied into `buf` (at least `mtu()` bytes), with its metadata.
    fn recv(&mut self, buf: &mut [u8]) -> Option<RxMeta>;
    /// The sealed frames this node can open now (the stack says so every tick). Backhauls
    /// that queue every frame keep the default.
    fn set_readable(&mut self, _r: Readable) {}
    /// The mesh this node belongs to or is joining (None: none). The stack says so before and
    /// after every tick, so every way in or out of a mesh ends here: a backhaul that keeps
    /// neighbours keeps those of this mesh only (#2518).
    fn set_mesh(&mut self, _mesh_id: Option<u32>) {}
    /// Whether this node may transmit now (its TDMA slot on UWB; on 802.11 whenever the TX
    /// queue has room).
    fn may_send(&self, now_us: i64) -> bool;
    /// Whether a unicast to `node` reaches it without the BLE leg (it is heard on the air or
    /// over IP). Backhauls that cannot tell keep the default.
    fn reaches_directly(&self, node: NodeId, now_us: i64) -> bool {
        let _ = (node, now_us);
        false
    }
    /// Whether a bulk frame this node originates would be carried now (the BLE leg paces
    /// bulk to its link). Backhauls that take bulk whenever they take frames keep the default.
    fn bulk_room(&self) -> bool {
        true
    }
    /// The BLE leg beside this backhaul ([`crate::ble_leg::WithBle`]), for the stack's link
    /// planning. Backhauls without one keep the default.
    fn ble_leg(&mut self) -> Option<&mut crate::ble_leg::BleLeg> {
        None
    }
}
