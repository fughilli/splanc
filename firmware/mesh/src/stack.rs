//! One device's mesh: [`Node`] (swarm_net over a backhaul) behind the envelope
//! ([`MeshSecurity`]), membership ([`Membership`]), admin sessions ([`Sessions`], and a
//! [`GatewaySession`] while an app is connected and unlocked), rotation ([`Rekeyer`],
//! [`RekeyMember`]), the port policy ([`Router`]) and the device's capacity class.
//!
//! This is the firmware-side runtime M3 drives from the netstack loop, a Pi runs in its std
//! build, and `meshsim` runs N of. It never blocks and never allocates: [`MeshStack::tick`]
//! does a bounded amount of work and reports through a callback ([`Event`]), so nothing here
//! can stall rendering (the owner's rule: effects keep running).
//!
//! **Capacity classes** (design §10.6): every advert carries the node's class (C6, P4 + C6,
//! Pi) and its relay credit (free relay slots). A C6 keeps `swarm_net`'s small queues, relays
//! bulk late (so a custodian's relay usually cancels its own) and drops bulk first under
//! pressure. A custodian (P4, Pi) relays bulk early, spills what its C6-side queue cannot hold
//! into a deep store on the P4 or in the Pi's RAM ([`CustodianStore`], [`MeshStack::pump_custodian`])
//! and releases it only while its neighbours advertise credit; page requests prefer
//! custodians as servers, so they carry the retransmissions.

#[cfg(feature = "custodian_spill")]
use swarm_net::mesh::Relay;
use swarm_net::mesh::BROADCAST;
use swarm_net::net::NetOf;
use swarm_net::update::Flash;

use crate::admin::{self, AdminGate, Delegation, GatewaySession, Grant, GrantReject, SessionMsg, Sessions, UnlockError};
use crate::backhaul::{Backhaul, NodeId, RxMeta};
use crate::blob::{BlobDone, BlobStore, Blobs, Fetch, Hash, NoBlobs, SceneMsg};
use crate::crypto::{key_hash, DeviceKey, Entropy, KeyHash};
use crate::devlog::{self, Ask, InFlight, MemberLimit};
use crate::envelope::{Header, MicLen};
use crate::look::{LookMsg, Verdict};
use crate::gateway::{self, CapsMsg, Fanout, ReplyMsg, StatusMsg, CAPS_EVERY_US, STATUS_EVERY_US, T_CAPS, T_STATUS};
use crate::topo::{self, Link, PoseKnown, Topo, TopoLocal, TopoMsg, T_TOPO};
#[cfg(feature = "open_mode")]
use crate::guest::{FollowEvent, Follower};
#[cfg(feature = "open_mode")]
use crate::membership::Follow;
use crate::membership::{Credentials, Groups, MeshState, Membership, Mode, Note, Out, Phase, ProvisionSource};
use crate::link::Here;
use crate::meshtime::{MeshTime, ShowEpoch, TimeBeacon, BEACON_MAX};
#[cfg(feature = "open_mode")]
use crate::msg::GuestHello;
use crate::discovery::{mesh_tag, Beacon, Disco, Hello, Kind, Role as LampRole, T_HELLO};
use crate::invite::{Decide, Delivery, Invite, InviteCmd, InviteRx, InviteState, Inviting, INVITE_FOR_US, INVITING, T_INVITE};
use crate::ble_leg::{Why, BLE_BACKHAUL, LINK_LONG_US, ORPHAN_US, PARENT_DELAY_MAX_US, PARENT_HEARD_US, PARENT_RETRY_US};
use crate::nearby::{GatewayNearby, NearbyAsk, NearbyDevices, NearbyEntry, NearbyMeshes, NearbyReport, Reporter, Via, NONCE_OLD_US, NONCE_RENEW_US, T_NEARBY, T_NEARBY_ASK};

/// Nearby table sizes (design §5.4): a lamp's own view, other meshes, a gateway's merge.
pub const NEARBY_DEVICES: usize = 8;
pub const NEARBY_MESHES: usize = 4;
pub const GATEWAY_NEARBY: usize = 16;
use crate::msg::{Advert, Capacity, Class, Command as MemberCommand, PendingJoin, T_ADVERT, T_PENDING_JOIN, T_PROBE};
use crate::node::{MtuTooSmall, Node, NodeConfig, Rx};
use crate::ports::{ControlHeader, Inbound, Port, Role, RouteCtx, RouteReject, Router, Targets, SESSION_ENVELOPE};
use crate::rekey::{NewKeys, RekeyMember, RekeyMsg, RekeyOrder, Rekeyer};
use crate::security::{Domain, FrameGuard, MeshSecurity};
use crate::wallclock::{ClockStatus, LocalWall, WallMesh, WallRecord, Zone, RECORD_MAX, T_CLOCK_STATUS, T_CLOCK_TELL};

/// Largest plain frame (a `JoinAccept` in its envelope) plus room.
pub const PLAIN_MAX: usize = 192;
/// Neighbours whose class and credit a node tracks.
pub const NEIGHBOURS: usize = 8;
/// A gateway re-broadcasts its grant this often (members missing it also ask).
pub const GRANT_EVERY_US: i64 = 5_000_000;
/// Capacity-aware sources space bulk packets at least this far apart: credit in a 1 Hz advert
/// is far too slow to pace a burst (the stress sweep pushed 88 packets in 140 ms through a
/// 4-slot C6 cut vertex), so the pace itself is the backpressure.
pub const BULK_GAP_US: i64 = 20_000;
/// A gateway asks the app for a renewed grant this long before its grant expires, so a live
/// show never waits on a renewal (§7.9).
pub const RENEW_AHEAD_S: u32 = 600;
/// Session crypto jobs a gateway queues for its low-priority crypto task (member Acks; a
/// member that is not served re-acks).
pub const CRYPTO_ACKS: usize = 2;
/// A gateway sends under a rotation's new key once every member acked, or after this long.
pub const SWITCH_AFTER_US: i64 = 20_000_000;
/// The largest live update body (a compact batch of uniforms, §5.4 / Q13; the app's mesh
/// inner cap).
pub const LIVE_MAX: usize = crate::live::LIVE_MAX;
/// Outbox slots a live update leaves free when it is queued (a C6's outbox holds 4): a
/// committed or awaited control, an ack or a reply that arrives mid-drag finds room.
pub const LIVE_RESERVE: usize = 2;
/// The largest hop limit (the MeshPacket field's bound).
pub const MAX_HOPS: u8 = 15;
/// How often a node floods its diameter probe, and how long an observation counts.
pub const PROBE_EVERY_US: i64 = 60_000_000;
pub const DIAMETER_WINDOW_US: i64 = 300_000_000;
/// The first bulk port (`swarm_net` relays it at the lowest priority).
pub const BULK_FROM: u8 = Port::Bulk as u8;

/// Who may start a show epoch (owner desk #79). Mesh time is shared by every member, and a
/// new epoch re-times every scheduled change on all of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EpochPolicy {
    /// Only a fixture an admin session is open on (the gateway), for a time base that
    /// session's own connection set (or its own console); members only follow. Desk #79's
    /// recommended option. Locked and open modes later need a signed epoch (`TIME_BASE`).
    GatewaySession,
    /// Any member whose app (or console) sets a time base (M4's behaviour).
    AnyMember,
}

/// The one switch desk #79 decides ([`MeshStack::originate_epoch`] applies it). On a mesh
/// with an admin key (mesh M7) the epoch is always the admin session's: only a connection
/// that presented a grant may start one, and members take it only from that session's
/// signed `TIME_BASE` (beacon gossip of any other epoch is ignored, [`MeshTime::authorise`]).
pub const EPOCH_POLICY: EpochPolicy = EpochPolicy::GatewaySession;

/// Where a request to start a show epoch came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EpochSource {
    /// The app's `set_time_base` on this device's connection `conn`.
    Connection(usize),
    /// The device's serial console (physical access; tests).
    Console,
}

/// Default time a gateway collects member answers to a relayed control.
pub const REPLY_TIMEOUT_US: i64 = 2_000_000;

/// Awaited commands a gateway keeps to send again (#955): a relayed control goes out as one
/// unacked broadcast, delivered to each neighbour by a few link attempts within ~15 ms, so a
/// member deaf for longer than that (measured: a Pi bridge, 1 to 9 % of controls) never got it
/// and the operation timed out. While the operation still waits for a member, the gateway
/// sends the same sealed command again after [`RESEND_US`], then after twice that. A member
/// that already took it refuses the copy (its sequence is not new: `admin::Sessions`), so
/// nothing is applied twice; one that missed it takes it and answers. Only commands under a
/// granted session that fit one packet of up to [`RESEND_BYTES`] are kept (envelope trust has
/// no sequence check; the uniforms, power and effect switches measured are 60 to 100 B). One
/// slot, the latest command: the mesh block has no room for more (mesh_ffi.rs BLOCK_MAX). An
/// overdue one goes out once more before the next takes the slot (`MeshStack::resend_displaced`).
pub const RESENDS: usize = 1;
pub const RESEND_US: i64 = 400_000;
pub const RESEND_TRIES: u8 = 2;
pub const RESEND_BYTES: usize = 192;
/// Members a kept command is sealed anew for at most (1225-424 mesh_invite): listed by the
/// gateway (their status was heard) but not in its session roster when it sealed the command,
/// so the command carried no entry for them and they dropped it as not theirs. They get one
/// fresh sequence of their own (they never had the first, so nothing applies twice) and every
/// later copy repeats it.
pub const RESEND_LATE: usize = 4;
/// A gateway waiting for a member that is not in its roster offers its grant at once rather
/// than at its next [`GRANT_EVERY_US`] broadcast, at most this often.
pub const GRANT_PROMPT_US: i64 = 1_000_000;

/// An optional time (µs) in 8 bytes: `Option<i64>` takes 16 in the mesh block, and the stack
/// keeps several (its next advert, grant, status...). `i64::MIN` is none; no clock reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OptUs(i64);

impl OptUs {
    pub const NONE: OptUs = OptUs(i64::MIN);

    pub const fn some(t: i64) -> OptUs {
        OptUs(t)
    }

    pub fn get(self) -> Option<i64> {
        (self.0 != i64::MIN).then_some(self.0)
    }

    /// The time, set to `t` first if none.
    pub fn get_or_insert(&mut self, t: i64) -> i64 {
        if self.0 == i64::MIN {
            self.0 = t;
        }
        self.0
    }

    pub fn is_none_or(self, f: impl FnOnce(i64) -> bool) -> bool {
        self.get().is_none_or(f)
    }
}

/// A control nobody answers goes out once more after this, while lamps may be looking around: a
/// look ([`crate::camp::LOOK_US`]) that began just before it is over by then.
pub const AGAIN_AFTER_US: i64 = 1_300_000;

/// So often: one copy can get lost on the air, and no other lamp passes it on to the one that
/// missed it if its own look comes next (their turns are 1.5 s apart). By the second, those are
/// both back.
pub const AGAIN_TIMES: u8 = 2;
/// Different controls kept to say again, and the room for their bodies together.
const AGAIN_KEPT: usize = 4;
const AGAIN_BYTES: usize = 192;

/// The controls to say again, oldest first: sequence and body, which seal to the same packet
/// again, so a lamp that has it refuses the copy.
struct Again {
    /// This lamp has just moved with the group: not before the last one followed (the finder,
    /// [`crate::camp::TELL_US`]).
    after_us: i64,
    due_us: [i64; AGAIN_KEPT],
    seq: [u64; AGAIN_KEPT],
    session: u32,
    n: u8,
    left: [u8; AGAIN_KEPT],
    len: [u8; AGAIN_KEPT],
    /// The bodies, one after the other.
    buf: [u8; AGAIN_BYTES],
}

impl Again {
    const NONE: Again = Again { after_us: i64::MIN, due_us: [0; AGAIN_KEPT], seq: [0; AGAIN_KEPT], session: 0, n: 0, left: [0; AGAIN_KEPT], len: [0; AGAIN_KEPT], buf: [0; AGAIN_BYTES] };

    /// Where body `i` begins (`n`: where the free room does).
    fn at(&self, i: usize) -> usize {
        self.len[..i].iter().map(|&l| l as usize).sum()
    }

    fn body(&self, i: usize) -> &[u8] {
        let at = self.at(i);
        &self.buf[at..at + self.len[i] as usize]
    }

    fn remove(&mut self, i: usize) {
        let (at, n) = (self.at(i), self.n as usize);
        self.buf.copy_within(at + self.len[i] as usize.., at);
        // (`rotate_left` would bring 1.2 kB of code along.)
        for k in i + 1..n {
            (self.due_us[k - 1], self.seq[k - 1], self.left[k - 1], self.len[k - 1]) = (self.due_us[k], self.seq[k], self.left[k], self.len[k]);
        }
        self.n -= 1;
    }

    fn room(&self, len: usize) -> bool {
        (self.n as usize) < AGAIN_KEPT && self.at(self.n as usize) + len <= AGAIN_BYTES
    }

    /// A newer value of kept controls (this gateway's or another's): they are not said again.
    fn replaced_by(&mut self, body: &[u8]) {
        for i in (0..self.n as usize).rev() {
            if same_control(self.body(i), body) {
                self.remove(i);
            }
        }
    }

    fn push(&mut self, due_us: i64, seq: u64, body: &[u8]) {
        let i = self.n as usize;
        let at = self.at(i);
        self.buf[at..at + body.len()].copy_from_slice(body);
        (self.due_us[i], self.seq[i], self.left[i], self.len[i]) = (due_us, seq, AGAIN_TIMES, body.len() as u8);
        self.n += 1;
    }
}

/// `new` is the same control as `old` for the same lamps (or all), with a newer value.
fn same_control(old: &[u8], new: &[u8]) -> bool {
    match (ControlHeader::decode(old), ControlHeader::decode(new)) {
        (Some((a, old)), Some((b, new))) => (a.targets == b.targets || b.targets == Targets::All) && crate::late::replaces(old, new),
        _ => false,
    }
}

#[derive(Clone, Copy)]
struct Resend {
    conn: usize,
    op_id: u32,
    port: u8,
    due_us: i64,
    left: u8,
    len: u16,
    buf: [u8; RESEND_BYTES],
    /// The members sealed anew ([`RESEND_LATE`]) and their sequence (0: none yet).
    late_seq: u64,
    late: [NodeId; RESEND_LATE],
    late_n: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StackConfig {
    pub node: NodeConfig,
    pub mic: MicLen,
    /// How often a member sends its advert (§5.3 BEACON's public part).
    pub advert_us: i64,
    /// The persisted counter high-water mark (§7.5).
    pub counter_mark: u64,
    pub firmware: u32,
    /// The public key firmware and blob manifests are signed with (the page protocol).
    pub fw_key: [u8; 65],
    pub class: Class,
    /// Capacity-aware relaying (bulk bias, spill, page-server preference, credit-paced bulk).
    /// Off: every node behaves as a C6 (the uniform-small-queue baseline of the sweeps).
    pub capacity_aware: bool,
    /// Hops a packet this node originates may take when `adaptive_hops` is off (a
    /// per-install setting, up to 15; the swarm's 3 is too few for line venues).
    pub hop_limit: u8,
    /// Adapt the hop limit to the mesh's diameter (§10.6): the most hops any packet took to
    /// reach this node or its neighbours in the last 5 min, plus one (2..=15), discovered by
    /// a probe flood at the maximum limit once a minute.
    pub adaptive_hops: bool,
    /// The time beacon period (M4, [`crate::meshtime`]); 0: no mesh time.
    pub time_beacon_us: i64,
}

impl Default for StackConfig {
    fn default() -> Self {
        StackConfig {
            node: NodeConfig::default(),
            mic: MicLen::M8,
            advert_us: 1_000_000,
            counter_mark: 0,
            firmware: 0,
            fw_key: [0; 65],
            class: Class::C6,
            capacity_aware: true,
            hop_limit: 5,
            adaptive_hops: true,
            time_beacon_us: crate::meshtime::BEACON_US,
        }
    }
}

/// Members with a catch-up tried for a missed change, at most (more: tried sooner again).
const HEALS: usize = 4;
/// The gap before the next try for the same lamp and change: never given up.
const HEAL_WAIT_S: [u32; 4] = [0, 60, 120, 600];
/// A change this fresh may still be on its way (fetch, switch, its first announcement).
pub const HEAL_QUIET_S: u32 = 10;

#[derive(Clone, Copy, Default)]
struct Heal {
    node: NodeId,
    tries: u8,
    /// The group look's id (its first bytes) that was sent.
    id: u32,
    at_s: u32,
}

pub fn hash_tag(h: &Hash) -> u32 {
    u32::from_le_bytes([h[0], h[1], h[2], h[3]])
}

/// What happened, for the device (dispatch, persist, tell the app).
#[derive(Debug, PartialEq, Eq)]
pub enum Event<'a> {
    /// Relayed control for this node (§5.4): dispatch `inner` as a ClientMessage.
    Control { origin: NodeId, header: ControlHeader, inner: &'a [u8] },
    /// Another non-membership port's packet (reply, status, scene, time base, bulk).
    Packet { origin: NodeId, port: Port, body: &'a [u8], admin: bool },
    /// A device waits for approval (gateway: "New fixture nearby: admit?").
    Pending(PendingJoin),
    /// A guest said hello (open mode).
    #[cfg(feature = "open_mode")]
    Guest(GuestHello),
    /// This device joined (or re-keyed): persist the mesh state.
    Joined { epoch: u8 },
    /// A rotation installed a new epoch (and site secret): persist the mesh state.
    Rekeyed { epoch: u8 },
    /// Membership state changed (groups, mode, allow-list): persist it.
    StateChanged,
    /// Persist this frame-counter mark before it is needed (§7.5; once per 2^16 frames).
    PersistCounter(u64),
    /// A newer show epoch (§6.3, M4) arrived in a time beacon: map it onto this device's
    /// time base.
    ShowEpoch(ShowEpoch),
    /// The admin session's wall-clock record (RTC PR-8, [`crate::wallclock`]) is now in
    /// force here ([`MeshStack::wall`]): offer it to the device's clock.
    WallClock { gen: u32, origin: NodeId },
    /// An admin session's gateway confirmed our freshness: its commands are accepted.
    SessionSynced { session: u32, gateway: NodeId },
    /// Gateway: this session's grant expires at `not_after` (mesh seconds); the app should
    /// sign a renewal (same session, later expiry) and present it with `unlock`.
    GrantRenewalDue { session: u32, not_after: u32 },
    /// The admin ejected this device (mesh M7, issue #571's seam): its mesh state is gone;
    /// the firmware forgets the persisted state and turns the mesh off.
    Ejected,
    /// Member (M6): every blob `msg` names is held (fetched and hash-checked): apply it as
    /// the scene says (at `apply_at`, at once, or only hold it) and answer the gateway when
    /// it asked ([`MeshStack::reply`]).
    Scene { origin: NodeId, msg: SceneMsg },
    /// Member (M6): a scene's blob could not be had (code: [`SceneFail`]); answered already.
    SceneFailed { origin: NodeId, op_id: u32, code: u16 },
    /// A blob fetch finished (M6; logging).
    Blob(BlobDone),
    /// Gateway (M6): the first phase of [`MeshStack::distribute`] is over: `have` of `of`
    /// targets hold the blob. The device now picks the show-clock time and calls
    /// [`MeshStack::distribute_apply`].
    Fetched { op_id: u32, have: usize, of: usize },
    /// Gateway (M6): `node` (re)joined the session after the scene changed: send it the
    /// current scene (a catch-up share, [`SceneMsg::CATCH_UP`]).
    CatchUp { node: NodeId },
    #[cfg(feature = "open_mode")]
    FollowStarted { mesh_id: u32 },
    #[cfg(feature = "open_mode")]
    FollowStopped,
    /// Discovery (§7.3a): this device, in no mesh, heard open mesh `mesh_id` and is asking
    /// to join it ([`Event::Joined`] follows once a member admits it).
    Discovered { mesh_id: u32 },
    /// Discovery gave up on open mesh `mesh_id` (not admitted in time) and listens again.
    DiscoveryLost { mesh_id: u32 },
    /// Member: gateway `origin` reads this device's log ([`crate::devlog`]): `inner` is a
    /// `ClientMessage{get_device_log}` (on the read-only list; within this member's rate cap).
    /// The device answers it after its relayed controls, with [`MeshStack::answer_log`]
    /// (one frame: at most [`MeshStack::log_answer_cap`] bytes), or not at all.
    DevLogRequest { origin: NodeId, req_id: u16, inner: &'a [u8] },
    /// Gateway: the member's answer to the read in flight (`msg`: its
    /// `ServerMessage{device_log}`), for the app connection `read.conn`.
    DevLogAnswer { read: InFlight, msg: &'a [u8] },
    /// Gateway: the read in flight got no answer in [`devlog::TIMEOUT_US`].
    DevLogTimeout { read: InFlight },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendError {
    /// The connection has not presented a valid grant.
    Locked,
    /// Not a member (no key yet).
    NotMember,
    /// No member has acknowledged the session yet.
    NoRecipients,
    /// Too big for one mesh packet, or the mesh's TX queue is full.
    TooBig,
    QueueFull,
    /// The frame counter's reservation has not been persisted yet.
    Counter,
    /// The rekey order does not verify or does not match the keys.
    BadOrder,
    /// Only the admin key's own session may do this (a delegate's may not): switching the
    /// mesh between open and closed (§7.3a).
    AdminOnly,
    /// An invite names a nonce its lamp may no longer honour: nothing was sent, and the members
    /// were asked for the lamp's hello of now.
    StaleNonce,
}

/// Where a custodian keeps relays its C6-side queue cannot hold: P4 RAM over SDIO, or a Pi's
/// RAM. A standalone C6 has none ([`NoStore`]).
#[cfg(feature = "custodian_spill")]
pub trait CustodianStore<const P: usize> {
    /// Keep a relay; false if the store is full (the relay is dropped).
    fn push(&mut self, now_us: i64, r: Relay<P>) -> bool;
    /// The oldest relay ready to go back (its SDIO transfer, if any, done).
    fn pop(&mut self, now_us: i64) -> Option<Relay<P>>;
    fn len(&self) -> usize;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// A standalone C6: no custodian store.
#[cfg(feature = "custodian_spill")]
pub struct NoStore;

#[cfg(feature = "custodian_spill")]
impl<const P: usize> CustodianStore<P> for NoStore {
    fn push(&mut self, _: i64, _: Relay<P>) -> bool {
        false
    }
    fn pop(&mut self, _: i64) -> Option<Relay<P>> {
        None
    }
    fn len(&self) -> usize {
        0
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Neighbour {
    pub id: NodeId,
    pub capacity: Capacity,
    pub diameter: u8,
    /// The channel its advert announces (§4.2: where the mesh is).
    pub channel: u8,
    /// The free relay slots plus one it said in its last time beacon (0: before 1.20.0, see
    /// its advert).
    pub room: u8,
    /// Its last advert, and its last time beacon, sealed: only then is it a member. In ms
    /// ([`stamp`]), wrapping: the table is eight times this struct, in MESH ON's block.
    heard_ms: u32,
    proven_ms: u32,
}

/// `now_us` in ms, wrapping after 49 days; 0 is kept for "never".
fn stamp(now_us: i64) -> u32 {
    ((now_us / 1000) as u32).max(1)
}

impl Neighbour {
    /// How long ago its last advert was (µs).
    pub fn age_us(&self, now_us: i64) -> i64 {
        i64::from(stamp(now_us).wrapping_sub(self.heard_ms)) * 1000
    }

    /// When its last time beacon came, if one did.
    fn proven_at(&self, now_us: i64) -> Option<i64> {
        (self.proven_ms != 0).then(|| now_us - i64::from(stamp(now_us).wrapping_sub(self.proven_ms)) * 1000)
    }

    /// A member's frame came from it in the last `us`.
    fn proven(&self, now_us: i64, us: i64) -> bool {
        self.proven_at(now_us).is_some_and(|t| now_us - t < us)
    }
}

/// Why a member could not have a scene's blob (the code in its `REPLY`).
pub mod scene_fail {
    pub const TOO_BIG: u16 = 0xb001;
    pub const NO_ROOM: u16 = 0xb002;
    pub const BAD_HASH: u16 = 0xb003;
    pub const STALLED: u16 = 0xb004;
}
pub use scene_fail as SceneFail;

/// A scene a member works on (fetching its blobs).
#[derive(Clone, Copy, Debug)]
struct PendingScene {
    origin: NodeId,
    msg: SceneMsg,
    /// Handed over already. Kept so that a copy of it ([`APPLY_AGAIN_US`]) is known for one.
    done: bool,
}

/// When a share's first message (fetch) goes out again to the members that have not answered,
/// after the first send (#2332). It is one unacked broadcast like any control ([`RESENDS`]),
/// and a member that missed it left the whole mesh waiting for [`FETCH_TIMEOUT_US`]. Fetching
/// an effect takes 0.3 s, over a BLE link 1.4 s: a copy sent into that takes a control's
/// place in the link's queue, so the first one waits until such a member is done.
const FETCH_AGAIN_US: [i64; 3] = [2_000_000, 4_500_000, 8_000_000];
/// The same for the second message (apply): twice before the switch, which comes 250 ms after
/// the send unless the app asks for another time, and once after it (late, but not lost).
const APPLY_AGAIN_US: [i64; 3] = [80_000, 160_000, 600_000];

/// A gateway's two-phase share (M6): fetch everywhere, then apply on one frame. It is kept
/// through the second phase for its copies ([`MeshStack::share_again`]).
#[derive(Clone, Copy, Debug)]
pub struct Distribution {
    pub conn: usize,
    pub op_id: u32,
    /// The time this phase's message carries: when the group's look changes (first phase, 0:
    /// none), when to apply (second, unused with `now`).
    pub apply_at: u32,
    pub targets: Targets,
    pub blob: (Hash, u16),
    pub fetched: bool,
    /// Second phase: every target was told to apply; only copies may follow.
    pub applying: bool,
    pub now: bool,
    /// Copies of this phase's message sent so far ([`UNSENT`]: not even the message itself).
    pub again: u8,
    /// The copy being sent takes several packets, one a tick: the last node it went to
    /// (0: none is under way).
    pub reached: NodeId,
}

/// [`Distribution::again`]: the second phase's message found no room in the outbox (#2386).
const UNSENT: u8 = u8::MAX;

impl Distribution {
    /// The operation of the first phase.
    pub fn fetch_op(&self) -> u32 {
        self.op_id ^ 0x8000_0000
    }

    /// This phase's message.
    fn msg(&self) -> Option<SceneMsg> {
        let (op, flags) = match (self.applying, self.now) {
            (false, _) => (self.fetch_op(), SceneMsg::WANT_REPLY),
            (true, false) => (self.op_id, SceneMsg::WANT_REPLY | SceneMsg::APPLY),
            (true, true) => (self.op_id, SceneMsg::WANT_REPLY | SceneMsg::APPLY | SceneMsg::NOW),
        };
        SceneMsg::new(op, flags, self.apply_at, self.targets, &[self.blob])
    }
}

/// Catch-ups a gateway queues (members that synced after a scene change).
pub const CATCHUPS: usize = 4;
/// A member's second session ack within this of the catch-up its first one started (the
/// same scene) does not start another: the member already has that one coming, and a second
/// share of the same op would wait out its whole timeout unanswered (a member answers an op
/// once), holding the control queue (and every device-log read) that long (#1424 M4).
pub const CATCHUP_REPEAT_US: i64 = 5_000_000;
/// How long a gateway collects "have" answers before applying anyway.
pub const FETCH_TIMEOUT_US: i64 = 12_000_000;

/// A command waiting for its session to sync (one at a time: the newest wins).
struct Held<const P: usize> {
    origin: NodeId,
    port: u8,
    len: usize,
    buf: [u8; P],
}

/// A member of this mesh that can be a BLE parent (its beacon: linkable, not itself an
/// orphan), the strongest heard lately.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Orphan {
    pub node: NodeId,
    pub addr: [u8; 6],
    pub rssi: i8,
    pub first_us: i64,
    pub last_us: i64,
}

pub struct MeshStack<B: Backhaul, const P: usize, K: DeviceKey, E: Entropy, const R: usize = 16> {
    pub node: Node<B, P, MeshSecurity>,
    pub membership: Membership,
    pub router: Router,
    pub sessions: Sessions,
    /// This device as a gateway: the session it holds a grant for, and its roster.
    pub gateway: Option<GatewaySession<R>>,
    pub rekeyer: Option<Rekeyer>,
    pub rekey_member: RekeyMember,
    #[cfg(feature = "open_mode")]
    pub follower: Follower,
    pub gate: AdminGate,
    pub dev: K,
    pub rng: E,
    pub neighbours: [Option<Neighbour>; NEIGHBOURS],
    cfg: StackConfig,
    next_advert_us: OptUs,
    /// When the last member's time beacon came: on the air, over BLE.
    beacon_us: [OptUs; 2],
    /// The newest word on where the mesh is.
    near: crate::camp::Near,
    next_grant_us: OptUs,
    last_bulk_us: OptUs,
    /// The (mesh id, epoch, key) installed in the envelope.
    installed: Option<(u32, u8, [u8; 16])>,
    held: Option<Held<P>>,
    /// The pending live updates ([`crate::live`]: latest-wins, merged before they are
    /// sealed, queued only while the outbox keeps [`LIVE_RESERVE`] slots free).
    live: crate::live::Table,
    /// A member's recent control writes, to apply a late relayed control only where nothing
    /// newer wrote ([`crate::late`], ctrldrop C12).
    late: crate::late::LateTable,
    /// Live updates merged into (or replacing) a pending one before it could be sent (the
    /// airtime-bound rate).
    pub live_coalesced: u32,
    /// Live updates sent, and the op id of the last one (for measurement).
    pub live_sent: u32,
    pub live_last_op: u32,
    /// This member said (or still has to say) it is leaving ([`MeshStack::announce_leaving`]).
    leaving_due: bool,
    pub leaving_sent: u32,
    /// The most hops a packet took to reach us, and when (adaptive hop limit).
    hops_seen: (u8, i64),
    next_probe_us: OptUs,
    /// Session crypto waiting for [`MeshStack::run_crypto`]: the newest grant needing a
    /// verify, and member Acks needing an ECDH (gateway).
    pending_grant: Option<Grant>,
    /// An invite this lamp decided to verify (a crypto job), and its invite state (§6.3).
    pending_invite: Option<Invite>,
    pub invite_rx: InviteRx,
    /// Invites this member carries to lamps it hears (§6.2).
    deliveries: [Option<Delivery>; 2],
    /// Gateway: the invites it repeats until their lamps have joined.
    inviting: [Option<Inviting>; INVITING],
    /// A member of this mesh that could be this lamp's BLE parent (its beacon), for
    /// [`MeshStack::plan_ble`] when this lamp is an orphan.
    ble_parent: Option<Orphan>,
    /// The link [`MeshStack::plan_ble`] is waiting to ask for: device, reason, since when.
    ble_want: Option<(NodeId, Why, i64)>,
    /// A delegation certificate waiting for its verify (verified before the grant it
    /// precedes).
    pending_deleg: Option<Delegation>,
    pending_acks: [Option<SessionMsg>; CRYPTO_ACKS],
    /// The grant (session, not_after) a renewal was last asked for; (0, 0): none (a grant
    /// never expires at 0).
    renewal_asked: (u32, u32),
    /// Session crypto jobs run so far (ECDSA verifies and ECDHs).
    pub crypto_jobs: u32,
    plain_tx: [u8; PLAIN_MAX],
    plain_sealed: [u8; PLAIN_MAX + 32],
    /// Mesh time (M4): time beacons, the neighbour fits, the show epoch.
    pub time: MeshTime,
    next_time_us: OptUs,
    /// Gateway (M5): the member table and the relayed controls it collects answers for.
    pub fanout: Fanout<R>,
    /// Awaited commands kept to send again to members that have not answered (#955), and
    /// the operation the next `send_admin` belongs to (set by `send_control_collect`).
    resend: [Option<Resend>; RESENDS],
    keep_for: Option<(usize, u32)>,
    /// This device's status as the firmware last reported it, and what was last broadcast.
    status_local: Option<StatusMsg>,
    status_sent: Option<StatusMsg>,
    next_status_us: OptUs,
    /// What this device can hold as the firmware reported it, what was last broadcast and
    /// when it goes out again ([`CapsMsg`]).
    caps_local: Option<CapsMsg>,
    caps_sent: Option<CapsMsg>,
    next_caps_us: OptUs,
    /// The group's last change this device knows ([`LookMsg`]): goes out behind its
    /// capabilities, and what other lamps announce is held against it.
    pub look: LookMsg,
    look_sent: LookMsg,
    /// Mesh time jumped by this many seconds since the firmware last took it: its stored change
    /// times move along.
    pub look_jump_s: i32,
    /// The change time a share's first phase carried: (its blob hash's first bytes, that).
    pub share_at: (u32, u32),
    /// Members sent a catch-up for having missed a change: the next one waits longer.
    heals: [Heal; HEALS],
    /// Another lamp knows a newer change of the group than this one (its node, that change):
    /// nothing is done about it here (its word is not signed by an admin), the app is told.
    pub behind: Option<(NodeId, LookMsg)>,
    pub healed: u32,
    /// This device's room pose and when its topology goes out ([`crate::topo`]), and the hops
    /// of the application packet being delivered.
    pub topo: TopoLocal,
    rx_hops: u8,
    /// Epoch requests refused by [`EPOCH_POLICY`].
    pub epochs_refused: u32,
    /// Mode switches refused: not from the admin key's own session (§7.3a).
    pub mode_refused: u32,
    /// Gateway on a signed mesh (M7): the epoch it originated still has to go out as the
    /// session's `TIME_BASE` (it is also re-sent with every grant broadcast).
    epoch_announce: bool,
    /// Signed `TIME_BASE` commands sent (gateway) and taken (member).
    pub epochs_sent: u32,
    pub epochs_signed: u32,
    /// The wall clock on mesh time (RTC PR-8): the record in force and when to send ours.
    pub wall: WallMesh,
    /// Blobs and scenes (M6): the bulk side, the scene this member works on, the gateway's
    /// share in progress, its scene generation and the members to catch up.
    pub blobs: Blobs,
    scene: Option<PendingScene>,
    pub dist: Option<Distribution>,
    pub scene_gen: u32,
    /// When the look last changed through this gateway: mesh seconds + 1 on synced mesh
    /// time, 0 when not known (mesh time was not synced). A catch-up carries it, so a member
    /// can keep a look it loaded itself after that change ([`MeshStack::scene_changed`]).
    pub scene_s: u32,
    catchup: [Option<NodeId>; CATCHUPS],
    /// None goes out before this: the last one could not be sent whole ([`MeshStack::catch_up_later`]).
    pub catchup_after: OptUs,
    /// Tries in a row that could not go out whole (up to 255).
    pub catchup_fails: u8,
    /// The last catch-up started: (member, scene generation, when; none: no catch-up yet).
    catchup_last: (NodeId, u32, OptUs),
    pub scenes_in: u32,
    pub scenes_failed: u32,
    pub catchups: u32,
    /// Kiosk visitor packets sent / received (D-720, the `VISITOR` port).
    pub visitor_out: u32,
    pub visitor_in: u32,
    /// Device-log reads (docs/design/device-log.md): the gateway's admission and read in
    /// flight, and the member's own answer rate cap.
    pub devlog: devlog::Gate,
    pub devlog_member: MemberLimit,
    /// Member: requests refused by the read-only list.
    pub devlog_refused: u32,
    /// Discovery (docs/design/mesh-discovery-invite.md §5): presence hellos and what was heard.
    pub disco: Disco,
    /// Nearby tables (design §5.4–5.6): lamps in no mesh this lamp hears, other meshes it
    /// hears, its reporting state, and (on a gateway whose app watches) the merged list.
    pub nearby: NearbyDevices<NEARBY_DEVICES>,
    pub nearby_meshes: NearbyMeshes<NEARBY_MESHES>,
    pub reporter: Reporter,
    pub gw_nearby: GatewayNearby<GATEWAY_NEARBY>,
    /// Mesh-only members (design §18): where a camped member's radio belongs.
    pub camp: crate::camp::Camp,
    /// This lamp has no AP to be on now, though it may join one (the transport's: no Wi-Fi
    /// credentials, or its router has been away): it looks for the mesh's channel as a
    /// camped member does. Not stored, and it never keeps the lamp from its router.
    pub search: bool,
    /// This lamp is on a router now (the transport's): the contact the others look for.
    pub on_router: bool,
    /// Don't look around now (the firmware's: an app is connected, a timed change is close).
    pub stay: bool,
    /// The last control, effect or visitor's play heard over the mesh ([`crate::camp::DRIVEN_US`]).
    driven_us: OptUs,
    /// Gateway: the controls nobody answers, to say again ([`MeshStack::keep_again`]).
    again: Again,
    pub said_again: u32,
    /// Beacons as up to 1.19.5: nothing beside the time (the simulator's mixed mesh).
    #[cfg(feature = "host")]
    pub plain_beacon: bool,
}

impl<B: Backhaul, const P: usize, K: DeviceKey, E: Entropy, const R: usize> MeshStack<B, P, K, E, R> {
    pub fn new(me: NodeId, mac: [u8; 6], backhaul: B, dev: K, rng: E, cfg: StackConfig) -> Result<Self, MtuTooSmall> {
        let mut m = core::mem::MaybeUninit::<Self>::uninit();
        // SAFETY: init_in writes every field on Ok; on Err it wrote nothing.
        unsafe {
            Self::init_in(m.as_mut_ptr(), me, mac, backhaul, dev, rng, cfg)?;
            Ok(m.assume_init())
        }
    }

    /// [`MeshStack::new`] built in place at `dst` (firmware: in its heap block, with ~a
    /// tenth of the stack a by-value build needs; mesh M3).
    ///
    /// # Safety
    /// `dst` is valid for writes. On `Ok` every field is initialised; on `Err` none is.
    pub unsafe fn init_in(dst: *mut Self, me: NodeId, mac: [u8; 6], backhaul: B, dev: K, rng: E, cfg: StackConfig) -> Result<(), MtuTooSmall> {
        Self::init_in_with(dst, me, mac, |p| p.write(backhaul), |p| p.write(dev), rng, cfg)
    }

    /// [`MeshStack::init_in`] with the backhaul and the device key built in place too
    /// (`backhaul` and `dev` initialise their slots), and every field built in its own
    /// frame ([`put`]): the stack this needs is the largest single field's, not the sum of
    /// all of them. The firmware builds the mesh on the tick's 14 KB stack this way, with
    /// no separate ~26 KB create stack to find in the heap.
    ///
    /// # Safety
    /// As [`MeshStack::init_in`]; `backhaul` and `dev` must initialise their slots. On
    /// `Err` nothing is left initialised (`dev` was not called).
    pub unsafe fn init_in_with(
        dst: *mut Self,
        me: NodeId,
        mac: [u8; 6],
        backhaul: impl FnOnce(*mut B),
        dev: impl FnOnce(*mut K),
        mut rng: E,
        mut cfg: StackConfig,
    ) -> Result<(), MtuTooSmall> {
        use core::ptr::addr_of_mut;
        if !cfg.capacity_aware {
            cfg.class = Class::C6;
        }
        let seed = rng.u32();
        let c = cfg;
        Node::init_in_with(
            addr_of_mut!((*dst).node),
            |np: *mut NetOf<P>| {
                NetOf::<P>::init_in(np, me, None, c.fw_key, c.firmware, seed);
                let net = &mut *np;
                net.mesh.cfg.high_ports = Port::HIGH_PRIORITY;
                net.mesh.cfg.hop_limit = c.hop_limit.clamp(1, MAX_HOPS);
                net.mesh.cfg.bulk_from = BULK_FROM;
                // No relay-delay bias by class (`bulk_relay_bias` stays 0): the stress sweep
                // showed a custodian relaying early makes a C6 cut vertex hear the duplicate
                // and cancel the only relay toward the far side (far-cluster delivery 3 %).
                // The flood's RSSI-based delay is what gives coverage; capacity must not
                // override it.
                #[cfg(feature = "custodian_spill")]
                if c.capacity_aware {
                    net.mesh.spill = c.class.custodian();
                }
            },
            backhaul,
            |gp: *mut MeshSecurity, mtu| put(gp, || MeshSecurity::new(me, c.mic, mtu, c.counter_mark)),
            cfg.node,
        )?;
        dev(addr_of_mut!((*dst).dev));
        #[cfg(feature = "open_mode")]
        let kh = key_hash(&(*dst).dev.public_key());
        macro_rules! w {
            ($f:ident, $v:expr) => {
                put(addr_of_mut!((*dst).$f), || $v)
            };
        }
        w!(membership, Membership::new(me, mac, cfg.firmware));
        w!(router, Router::new());
        w!(sessions, Sessions::new());
        w!(gateway, None);
        w!(rekeyer, None);
        w!(rekey_member, RekeyMember::default());
        #[cfg(feature = "open_mode")]
        w!(follower, Follower::new(Follow::Off, me, kh, cfg.firmware));
        w!(gate, AdminGate::new());
        w!(rng, rng);
        w!(neighbours, [None; NEIGHBOURS]);
        w!(cfg, cfg);
        w!(next_advert_us, OptUs::NONE);
        w!(beacon_us, [OptUs::NONE; 2]);
        w!(near, crate::camp::Near { at_us: 0, channel: 0, contact: crate::camp::NOT_SAID });
        w!(next_grant_us, OptUs::NONE);
        w!(last_bulk_us, OptUs::NONE);
        w!(installed, None);
        w!(held, None);
        w!(live, crate::live::Table::new());
        w!(late, crate::late::LateTable::new());
        w!(live_coalesced, 0);
        w!(live_sent, 0);
        w!(live_last_op, 0);
        w!(leaving_due, false);
        w!(leaving_sent, 0);
        w!(hops_seen, (0, 0));
        MeshTime::init_in(addr_of_mut!((*dst).time), me);
        w!(next_time_us, OptUs::NONE);
        w!(next_probe_us, OptUs::NONE);
        w!(pending_grant, None);
        w!(pending_invite, None);
        w!(invite_rx, InviteRx::default());
        w!(deliveries, [None; 2]);
        w!(inviting, [None; INVITING]);
        w!(ble_parent, None);
        w!(ble_want, None);
        w!(pending_deleg, None);
        w!(pending_acks, [None; CRYPTO_ACKS]);
        w!(renewal_asked, (0, 0));
        w!(crypto_jobs, 0);
        w!(plain_tx, [0; PLAIN_MAX]);
        w!(plain_sealed, [0; PLAIN_MAX + 32]);
        w!(fanout, Fanout::new());
        w!(resend, [None; RESENDS]);
        w!(keep_for, None);
        w!(status_local, None);
        w!(status_sent, None);
        w!(next_status_us, OptUs::NONE);
        w!(caps_local, None);
        w!(caps_sent, None);
        w!(next_caps_us, OptUs::NONE);
        w!(look, LookMsg::default());
        w!(look_sent, LookMsg::default());
        w!(share_at, (0, 0));
        w!(heals, [Heal::default(); HEALS]);
        w!(behind, None);
        w!(look_jump_s, 0);
        w!(healed, 0);
        w!(topo, TopoLocal::new());
        w!(rx_hops, 0);
        w!(epochs_refused, 0);
        w!(mode_refused, 0);
        w!(epoch_announce, false);
        w!(epochs_sent, 0);
        w!(epochs_signed, 0);
        w!(wall, WallMesh::new());
        w!(blobs, Blobs::new());
        w!(scene, None);
        w!(dist, None);
        w!(scene_gen, 0);
        w!(scene_s, 0);
        w!(catchup, [None; CATCHUPS]);
        w!(catchup_after, OptUs::NONE);
        w!(catchup_fails, 0);
        w!(catchup_last, (0, 0, OptUs::NONE));
        w!(scenes_in, 0);
        w!(scenes_failed, 0);
        w!(catchups, 0);
        w!(visitor_out, 0);
        w!(visitor_in, 0);
        w!(devlog, devlog::Gate::new());
        w!(devlog_member, MemberLimit::new());
        w!(devlog_refused, 0);
        w!(disco, Disco::new());
        w!(nearby, NearbyDevices::new());
        w!(nearby_meshes, NearbyMeshes::new());
        w!(reporter, Reporter::new());
        w!(gw_nearby, GatewayNearby::new());
        w!(camp, crate::camp::Camp::default());
        w!(on_router, false);
        w!(stay, false);
        w!(driven_us, OptUs::NONE);
        w!(again, Again::NONE);
        w!(said_again, 0);
        #[cfg(feature = "host")]
        w!(plain_beacon, false);
        w!(search, false);
        Ok(())
    }

    /// Mesh seconds (grant expiry, M5): mesh time once synced, the local clock before.
    pub fn mesh_s(&self, now_us: i64) -> u32 {
        let t = if self.time.synced() { self.time.mesh_us(now_us) } else { now_us };
        (t.max(0) / 1_000_000) as u32
    }

    /// No admin key is provisioned: a dev closed mesh (desk #67), where relayed control is
    /// trusted on the envelope ([`crate::ports`]).
    pub fn envelope_trust(&self) -> bool {
        self.membership.admin_key().is_none()
    }

    pub fn me(&self) -> NodeId {
        self.membership.me
    }

    pub fn class(&self) -> Class {
        self.cfg.class
    }

    pub fn key_hash(&self) -> KeyHash {
        key_hash(&self.dev.public_key())
    }

    pub fn scratch_len(&self) -> usize {
        self.node.scratch_len()
    }

    /// Provision (either path, §7.9) and start looking for the mesh.
    pub fn provision(&mut self, now_us: i64, c: &Credentials, source: ProvisionSource) {
        self.membership.provision(c, source, now_us);
        // A look (or sweep) begun in the mesh before is over: nothing would end it in this one, which
        // knows no router yet, and what waits for its end would wait for good.
        self.camp.reset();
        self.sync_keys(now_us);
    }

    /// The persisted mesh state at boot (mesh M7): as provisioned, searching first.
    pub fn restore(&mut self, now_us: i64, s: MeshState) {
        self.membership.restore(s, now_us);
        self.sync_keys(now_us);
    }

    /// Leave the mesh (the app's `mesh_admin.leave`, or the admin's eject): every credential,
    /// session and key is dropped; nothing is sealed or accepted until provisioned again.
    pub fn leave(&mut self) {
        let id = self.node.guard.mesh_id;
        self.membership.leave();
        self.node.guard.set_none(id);
        self.installed = None;
        self.sessions = Sessions::new();
        self.gateway = None;
        self.rekeyer = None;
        self.rekey_member = RekeyMember::default();
        self.gate = AdminGate::new();
        self.held = None;
        self.live.clear();
        self.late.clear();
        self.pending_grant = None;
        self.pending_deleg = None;
        self.pending_acks = [None; CRYPTO_ACKS];
        self.epoch_announce = false;
        self.time.epoch_allowed = None;
        self.wall.clear();
        self.scene = None;
        self.dist = None;
        self.catchup = [None; CATCHUPS];
        self.catchup_after = OptUs::NONE;
        self.catchup_fails = 0;
        self.fanout.members.iter_mut().flatten().for_each(|m| m.set_owed(false));
        self.catchup_last = (0, 0, OptUs::NONE);
    }

    /// Connection `conn` holds a grant for this gateway's live session (not envelope trust).
    pub fn signing_session(&self, conn: usize) -> bool {
        match (self.gate.session(conn), self.gateway.as_ref()) {
            (Some(s), Some(g)) => s != SESSION_ENVELOPE && g.grant.session == s,
            _ => false,
        }
    }

    /// A connection holding a signing session, if any (the console's epochs go out under it).
    pub fn signing_conn(&self) -> Option<usize> {
        // Live connections first; then the grant an app left behind (D-534).
        (0..admin::MAX_CONNECTIONS).chain(core::iter::once(admin::DETACHED)).find(|&c| self.signing_session(c))
    }

    /// The `mesh_follow` device setting (§7.2).
    #[cfg(feature = "open_mode")]
    pub fn set_follow(&mut self, f: Follow) {
        self.membership.follow = f;
        self.follower.setting = f;
    }

    /// Discovery (§7.3a): while in no mesh, join the first open mesh heard. Off by default;
    /// the firmware turns it on for a device that is in no mesh.
    pub fn set_discover(&mut self, on: bool) {
        self.membership.discover = on;
    }

    fn sync_keys(&mut self, now_us: i64) {
        let Some(s) = self.membership.state else { return };
        let g = &mut self.node.guard;
        if s.has_key() {
            let want = (s.mesh_id, s.epoch, s.mesh_key);
            if self.installed != Some(want) {
                g.set_member(now_us, s.mesh_id, s.epoch, &s.mesh_key);
                self.installed = Some(want);
            }
        } else if g.domain() != Domain::Guest {
            g.set_none(s.mesh_id);
            self.installed = None;
        }
    }

    fn may_transmit(&self) -> bool {
        self.node.guard.domain() == Domain::Member && matches!(self.membership.phase(), Phase::Member | Phase::Joining)
    }

    /// This device's presence hello (design §5.2), now. Whether it went out.
    pub fn send_hello(&mut self, now_us: i64) -> bool {
        let fresh = self.rng.u32();
        let h = Hello {
            node: self.me(),
            mac: self.membership.mac,
            kind: self.disco.kind,
            firmware: self.membership.firmware,
            key_hash: self.key_hash(),
            nonce: self.disco.nonces.current(now_us, &mut || fresh),
            channel: self.disco.channel,
            flags: self.disco.flags,
            ble_suffix: self.disco.ble_suffix,
        };
        let mut b = [0u8; Hello::LEN];
        let ok = h.encode(&mut b).is_some() && self.node.send_plain(&b, &mut self.plain_sealed);
        if ok {
            self.disco.stats.hellos_sent += 1;
        }
        ok
    }

    /// A presence beacon a BLE scan heard (design §5.1), from the firmware.
    pub fn hear_beacon(&mut self, now_us: i64, addr: [u8; 6], rssi: i8, b: &Beacon) {
        self.disco.on_beacon(now_us, rssi, b);
        let mine = self.membership.state.map(|s| mesh_tag(s.mesh_id));
        if b.role == LampRole::None {
            self.nearby.hear_beacon(now_us, addr, rssi, b);
        } else if Some(b.mesh_tag) != mine {
            self.nearby_meshes.hear_beacon(now_us, rssi, b);
        } else {
            // A member of this mesh (it may have just joined): not nearby-to-invite any more.
            self.nearby.forget(b.node);
            self.gw_nearby.forget(b.node);
            for d in self.deliveries.iter_mut() {
                if d.is_some_and(|d| d.cmd.target == b.node) {
                    *d = None;
                }
            }
        }
        if Some(b.mesh_tag) == mine && b.role != LampRole::None && !b.invitable && b.linkable && b.node != self.me() {
            // A member of this mesh that could be a parent: linkable, and not an orphan itself
            // (on a member's beacon the invitable bit means "wants a parent", design §7.2).
            let keep = self.ble_parent.is_none_or(|o| o.node == b.node || rssi > o.rssi || now_us - o.last_us > PARENT_HEARD_US);
            if keep {
                let first_us = self.ble_parent.filter(|o| o.node == b.node).map_or(now_us, |o| o.first_us);
                self.ble_parent = Some(Orphan { node: b.node, addr, rssi, first_us, last_us: now_us });
            }
        }
    }

    /// Whether this lamp may count as a BLE orphan (design §7.2): a member with no control
    /// session, and not still joining over Wi-Fi (the parent scan waits until that join
    /// failed, no mesh heard, or timed out, membership::WIFI_JOIN_US).
    pub fn may_orphan(&self, now_us: i64, session: bool) -> bool {
        self.membership.state.is_some() && !session && !self.membership.joining_over_wifi(now_us)
    }

    /// Plan the BLE leg (design §7.2), once per discovery pass. `session`: an app holds a
    /// control session on this lamp (it is a gateway, or busy: it never links as central).
    /// Returns whether this member wants a BLE parent: its beacon says so, and it scans for
    /// one ([`crate::discovery::Situation::orphan`]).
    pub fn plan_ble(&mut self, now_us: i64, session: bool) -> bool {
        let me = self.me();
        let member = self.membership.state.is_some();
        let asked = self.reporter.asked(now_us) || self.gw_nearby.watch_until_us > now_us;
        let mesh_s = self.mesh_s(now_us);
        // What the link's peer is: heard on Wi-Fi lately, or done with discovery.
        let peer = self.node.backhaul.ble_leg().and_then(|b| b.peer());
        let peer_dev = peer.and_then(|p| self.nearby.get(p)).copied();
        // Its frames over the link make it a neighbour too: only the air (or IP) counts.
        let peer_elsewhere = peer.is_some_and(|p| peer_dev.is_some_and(|d| d.wifi_heard(now_us, ORPHAN_US)) || self.node.backhaul.reaches_directly(p, now_us));
        let discovered = peer_dev.is_some_and(|d| d.key_within(now_us, NONCE_RENEW_US));
        // An invite for the peer is on its way: over this link, whatever it was made for.
        let inviting = self.deliveries.iter().flatten().any(|d| Some(d.cmd.target) == peer && d.live(now_us, mesh_s));
        let may_orphan = self.may_orphan(now_us, session);
        if let Some(b) = self.node.backhaul.ble_leg() {
            // Until it may be an orphan at all: a lamp that got its key still joins for some seconds.
            b.listen_first(now_us, may_orphan);
        }
        let am_orphan = self.node.backhaul.ble_leg().is_some_and(|b| b.orphan(now_us, may_orphan));
        let parent = self.ble_parent.filter(|o| now_us - o.last_us < PARENT_HEARD_US);
        // Choose a link to ask for (only a member with no session and no link): the first
        // reason that applies, and its device.
        let mut want: Option<([u8; 6], NodeId, i8, Why)> = None;
        if member && !session {
            // 1. Deliver an invite to a target heard only over BLE.
            for d in self.deliveries.iter().flatten().filter(|d| d.wants_link()) {
                let live = d.live(now_us, mesh_s);
                let joined = self.neighbours.iter().flatten().any(|n| n.id == d.cmd.target && n.proven_at(now_us).is_some_and(|t| d.heard_since(now_us, t)));
                let tried = self.node.backhaul.ble_leg().is_some_and(|b| b.delivery_waits(d.cmd.target, now_us));
                if let Some(x) = self.nearby.get(d.cmd.target).filter(|x| live && !joined && !tried && x.linkable && x.ble_addr != [0; 6] && now_us - x.last_us < crate::invite::HEARD_US && !x.wifi_heard(now_us, crate::invite::WIFI_REACH_US)) {
                    want = Some((x.ble_addr, x.node, x.rssi, Why::Deliver));
                    break;
                }
            }
            // 2. Hearing no mesh on Wi-Fi: link to the strongest member heard (the orphan
            //    scans and asks, so the members never scan for orphans).
            if want.is_none() && am_orphan {
                let tried = self.node.backhaul.ble_leg().is_some_and(|b| b.tried_within(parent.map_or(0, |o| o.node), Why::Parent, now_us, PARENT_RETRY_US));
                want = parent.filter(|_| !tried).map(|o| (o.addr, o.node, o.rssi, Why::Parent));
            }
            // 3. While the app's Nearby list is open: read a BLE-only device's hello, and again
            //    before its nonce is too old to invite with.
            if want.is_none() && asked {
                let leg = self.node.backhaul.ble_leg();
                let tried = |n: NodeId| leg.as_ref().is_some_and(|b| b.tried_recently(n, Why::Discover, now_us));
                want = self
                    .nearby
                    .iter(now_us)
                    .filter(|x| x.role == LampRole::None && !x.key_within(now_us, NONCE_RENEW_US) && x.linkable && x.ble_addr != [0; 6] && !tried(x.node))
                    .max_by_key(|x| (x.key_hash.is_none(), x.rssi))
                    .map(|x| (x.ble_addr, x.node, x.rssi, Why::Discover));
            }
        }
        // Several members may hear the device: the strongest links first, the weaker wait
        // longer (the peripheral takes one connection; a loser's attempt times out).
        let ready = match (want, self.ble_want) {
            (None, _) => {
                self.ble_want = None;
                false
            }
            // The orphan chose its parent: no race to settle.
            (Some((_, _, _, Why::Parent)), _) => true,
            (Some((_, node, rssi, why)), Some((n, w, since))) if n == node && w == why => {
                now_us - since >= ((-40 - rssi as i64).clamp(0, 40) * PARENT_DELAY_MAX_US) / 40
            }
            (Some((_, node, _, why)), _) => {
                self.ble_want = Some((node, why, now_us));
                false
            }
        };
        let Some(b) = self.node.backhaul.ble_leg() else { return false };
        b.poll(now_us, peer_elsewhere, discovered, inviting);
        if let (true, Some((addr, node, _, why))) = (ready, want) {
            if node != me && !b.busy() && b.request(now_us, addr, node, why) {
                self.ble_want = None;
                if why == Why::Parent {
                    self.ble_parent = None;
                }
            }
        }
        b.orphan(now_us, may_orphan)
    }

    /// The RSSI a BLE address was last heard at (a nearby lamp's or a parent's beacon).
    pub fn ble_rssi(&self, addr: [u8; 6], now_us: i64) -> Option<i8> {
        self.nearby
            .iter(now_us)
            .find(|d| d.ble_addr == addr)
            .map(|d| d.rssi)
            .or_else(|| self.ble_parent.filter(|o| o.addr == addr).map(|o| o.rssi))
    }

    /// Invite a nearby lamp (design §6): the admin's signed command to every member, which
    /// admits the lamp's key and has members that hear it deliver the invite.
    /// The command goes out again until the lamp is a member ([`MeshStack::keep_inviting`]).
    /// Refused ([`SendError::StaleNonce`]) if the lamp has given out a newer nonce or this one
    /// is too old: the lamp could drop it, and would tell nobody (issue #1814).
    pub fn invite(&mut self, now_us: i64, conn: usize, c: InviteCmd) -> Result<usize, SendError> {
        // A lamp that isn't listed goes out unchecked, on purpose: a member may still hear it.
        let known = self.gw_nearby.get(c.target).filter(|l| l.e.has_key);
        if known.is_some_and(|l| l.e.nonce != c.nonce || !l.invitable_key(now_us)) {
            // Only for one who may invite: a stranger must not make the members listen.
            if self.gate.session(conn).is_none() {
                return Err(SendError::Locked);
            }
            self.gw_nearby.ask_now(now_us);
            return Err(SendError::StaleNonce);
        }
        let nonce_s = known.map_or(0, |l| l.nonce_age_s(now_us));
        let in_no_mesh = known.is_some_and(|l| l.e.role == LampRole::None);
        let r = self.command(now_us, conn, &MemberCommand::Invite(c))?;
        let mut i = Inviting::new(c.target, conn, nonce_s, now_us, self.rng.u32());
        // It left, perhaps without telling: a member's own frames take it off that list.
        i.old_entry = in_no_mesh;
        let slot = (self.inviting.iter())
            .position(|x| x.is_some_and(|x| x.target == c.target))
            .or_else(|| self.inviting.iter().position(|x| x.is_none_or(|x| x.state != InviteState::Asking)))
            .unwrap_or_else(|| (0..self.inviting.len()).max_by_key(|&k| self.inviting[k].map_or(0, |x| x.age_ms(now_us))).unwrap_or(0));
        self.inviting[slot] = Some(i);
        Ok(r)
    }

    /// The invites this gateway sent lately, and how each goes.
    pub fn invites(&self) -> impl Iterator<Item = &Inviting> {
        self.inviting.iter().flatten()
    }

    /// Gateway: send each invite again until its lamp is a member, or it ran out (design §6.2).
    /// One command per gap ([`INVITE_GAPS_MS`]), never while a lamp control is being repeated.
    fn keep_inviting(&mut self, now_us: i64) {
        for k in 0..self.inviting.len() {
            let Some(mut i) = self.inviting[k].filter(|i| matches!(i.state, InviteState::Asking | InviteState::Expired)) else { continue };
            let was = i.state;
            // A member: it answered this session's grant (removing a lamp drops its entry), or
            // a status it sealed came after the invite went out.
            let age = i.age_ms(now_us);
            let joined = (!i.old_entry && self.gateway.as_ref().is_some_and(|g| g.entry(i.target).is_some())) || self.fanout.member(now_us, i.target).is_some_and(|m| now_us - m.seen_us < age as i64 * 1000);
            let cmd = self.deliveries.iter().flatten().find(|d| d.cmd.target == i.target).map(|d| d.cmd);
            if joined {
                i.state = InviteState::Joined;
            } else if i.state == InviteState::Expired {
                continue;
            } else if age as i64 * 1000 > INVITE_FOR_US || self.gate.session(i.conn as usize).is_none() || cmd.is_none() {
                i.state = InviteState::GaveUp;
            } else if (i.nonce_s as i64) * 1_000_000 + age as i64 * 1000 >= NONCE_OLD_US {
                i.state = InviteState::Expired;
            } else if i.due(now_us) && self.resend.iter().all(|r| r.is_none()) {
                if let Some(c) = cmd {
                    if self.command(now_us, i.conn as usize, &MemberCommand::Invite(c)).is_ok() {
                        self.invite_rx.stats.repeated += 1;
                        i.sent(now_us, self.rng.u32());
                    }
                }
            }
            if i.state == InviteState::Expired && was != i.state {
                self.gw_nearby.ask_now(now_us);
            }
            self.inviting[k] = Some(i);
        }
    }

    /// A physical confirmation on this lamp (touch, button, console `MESH CONFIRM`): opens the
    /// pairing window and releases a held invite to verification (§6.4).
    pub fn confirm_invite(&mut self, now_us: i64) -> bool {
        match self.invite_rx.confirm(now_us) {
            Some(inv) => {
                self.pending_invite = Some(inv);
                true
            }
            None => false,
        }
    }

    /// A member: carry an invite command to its target (once per nonce).
    fn carry(&mut self, now_us: i64, c: &MemberCommand) {
        let MemberCommand::Invite(cmd) = *c else { return };
        self.invite_rx.stats.carried += 1;
        let jitter = (self.rng.u32() % 300_000) as i64;
        if let Some(d) = self.deliveries.iter_mut().flatten().find(|d| d.cmd.nonce == cmd.nonce && d.cmd.target == cmd.target) {
            d.repeat(now_us, jitter);
            return;
        }
        // Room: the same lamp's older invite, a free slot, one with its tries used (not one this
        // gateway still repeats, if there is a choice), else the first.
        let asking = |t: NodeId| self.inviting.iter().flatten().any(|i| i.target == t && i.state == InviteState::Asking);
        let slot = (self.deliveries.iter().position(|d| d.is_some_and(|d| d.cmd.target == cmd.target)))
            .or_else(|| self.deliveries.iter().position(|d| d.is_none()))
            .or_else(|| self.deliveries.iter().position(|d| d.is_some_and(|d| d.done() && !asking(d.cmd.target))))
            .or_else(|| self.deliveries.iter().position(|d| d.is_some_and(|d| d.done())))
            .unwrap_or(0);
        self.deliveries[slot] = Some(Delivery::new(cmd, now_us, jitter));
        if let Some(b) = self.node.backhaul.ble_leg() {
            b.invited_anew(cmd.target);
        }
    }

    /// Deliver carried invites to targets this lamp hears (plain frames, a few tries).
    fn deliver_invites(&mut self, now_us: i64) {
        let Some(s) = self.membership.state else { return };
        let Some(admin_key) = s.admin_key else { return };
        let mesh_s = self.mesh_s(now_us);
        let linked = self.node.backhaul.ble_leg().filter(|b| b.link.is_some()).and_then(|b| b.peer());
        for i in 0..self.deliveries.len() {
            let Some(mut d) = self.deliveries[i] else { continue };
            // Reachable: its hellos are heard on Wi-Fi, or a BLE link to it is up (a target
            // heard only by its beacon waits for plan_ble's link).
            let heard = linked == Some(d.cmd.target) || self.nearby.get(d.cmd.target).is_some_and(|x| x.wifi_heard(now_us, crate::invite::WIFI_REACH_US));
            let live = d.live(now_us, mesh_s);
            // Expired, or delivered: the target is a member now (a neighbour of this mesh).
            let joined = self.neighbours.iter().flatten().any(|n| n.id == d.cmd.target && n.proven_at(now_us).is_some_and(|t| d.heard_since(now_us, t)));
            if !live || joined {
                self.deliveries[i] = None;
                continue;
            }
            if linked == Some(d.cmd.target) {
                d.link_up(now_us);
            }
            if heard && d.due(now_us) {
                let inv = Invite { mesh_id: s.mesh_id, channel: s.channel, mode: s.mode, admin_key, cmd: d.cmd };
                let mut b = [0u8; Invite::LEN];
                if let Some(n) = inv.encode(&mut b) {
                    if self.node.send_plain(&b[..n], &mut self.plain_sealed) {
                        self.invite_rx.stats.delivered += 1;
                    }
                }
            }
            self.deliveries[i] = Some(d);
        }
    }

    /// X: an invite frame arrived (design §6.3; the plain-frame path, and a BLE leg later).
    pub fn on_invite(&mut self, now_us: i64, inv: &Invite) {
        let me = self.me();
        let kh = self.key_hash();
        let mine = self.membership.state.map(|s| (s.mesh_id, s.admin_key));
        let nonces = self.disco.nonces;
        if self.invite_rx.decide(now_us, inv, me, &kh, |n| nonces.honours(n), mine) == Decide::Verify && self.pending_invite.is_none() {
            self.pending_invite = Some(*inv);
        }
    }

    /// X: verify a decided invite and join (a crypto job).
    fn accept_invite(&mut self, now_us: i64, inv: &Invite) {
        if self.membership.state.is_some() {
            return; // joined meanwhile (another invite, the app)
        }
        if !inv.verify() {
            self.invite_rx.stats.bad_sig += 1;
            return;
        }
        self.invite_rx.stats.accepted += 1;
        let c = Credentials { mesh_id: inv.mesh_id, channel: inv.channel, mode: inv.mode, admin_key: Some(inv.admin_key), ..Credentials::default() };
        self.provision(now_us, &c, ProvisionSource::Invited);
    }

    /// A gateway's app opened (`on`) or closed its Nearby list: while open, the gateway asks
    /// members for reports and merges them (design §5.6).
    pub fn watch_nearby(&mut self, now_us: i64, on: bool) {
        self.gw_nearby.watch(now_us, on);
    }

    /// Whether a gateway's `NearbyAsk` is in force here (members boost their scan, §5.3).
    pub fn nearby_asked(&self, now_us: i64) -> bool {
        self.reporter.asked(now_us)
    }

    fn merge_own_nearby(&mut self, now_us: i64) {
        let me = self.me();
        let mut tmp = [None; NEARBY_DEVICES];
        for (i, d) in self.nearby.iter(now_us).filter(|d| d.role == LampRole::None).take(NEARBY_DEVICES).enumerate() {
            tmp[i] = Some(NearbyEntry::of(d, now_us));
        }
        for e in tmp.into_iter().flatten() {
            self.gw_nearby.merge(now_us, me, e);
        }
    }

    /// This device's presence beacon now (design §5.1): its role, the mesh tag, its node id.
    pub fn beacon(&self, gateway: bool, invitable: bool, busy: bool, linkable: bool) -> Beacon {
        let mesh = self.membership.state.map(|s| s.mesh_id);
        let role = match mesh {
            None => LampRole::None,
            Some(_) if gateway => LampRole::Gateway,
            Some(_) if self.disco.kind == Kind::Pi => LampRole::Host,
            Some(_) => LampRole::Member,
        };
        Beacon { role, invitable, busy, linkable, kind: self.disco.kind, mesh_tag: mesh.map(mesh_tag).unwrap_or(0), node: self.me() }
    }

    fn send_plain_buf(&mut self, n: usize) {
        let body = self.plain_tx;
        self.node.send_plain(&body[..n], &mut self.plain_sealed);
    }

    fn handle_note(&mut self, now_us: i64, note: Note, on: &mut dyn FnMut(Event<'_>)) {
        match note {
            Note::None => {}
            Note::KeysChanged => {
                self.sync_keys(now_us);
                if let Some(s) = self.membership.state.filter(|_| self.membership.is_member()) {
                    on(Event::Joined { epoch: s.epoch });
                }
            }
            Note::StateChanged => on(Event::StateChanged),
            Note::Pending(p) => on(Event::Pending(p)),
            Note::Discovered(mesh_id) => {
                // Plain frames now go out under the open mesh's id (the join request).
                self.sync_keys(now_us);
                on(Event::Discovered { mesh_id });
            }
            #[cfg(feature = "open_mode")]
            Note::Guest(g) => on(Event::Guest(g)),
        }
    }

    /// This node's estimate of the mesh diameter: its own and its neighbours' observations
    /// from the last 5 minutes.
    pub fn diameter(&self, now_us: i64) -> u8 {
        let own = if now_us - self.hops_seen.1 < DIAMETER_WINDOW_US { self.hops_seen.0 } else { 0 };
        self.neighbours.iter().flatten().filter(|n| n.proven(now_us, DIAMETER_WINDOW_US)).map(|n| n.diameter).fold(own.max(1), u8::max)
    }

    /// The hop limit this node originates with now.
    pub fn hop_limit(&self, now_us: i64) -> u8 {
        if self.cfg.adaptive_hops {
            (self.diameter(now_us) + 1).clamp(2, MAX_HOPS)
        } else {
            self.cfg.hop_limit.clamp(1, MAX_HOPS)
        }
    }

    fn note_neighbour(&mut self, now_us: i64, id: NodeId, capacity: Capacity, diameter: u8, channel: u8) {
        let i = self
            .neighbours
            .iter()
            .position(|n| n.is_some_and(|n| n.id == id))
            .or_else(|| self.neighbours.iter().position(|n| n.is_none()))
            // Full: a member stays before one that only advertises, then the latest.
            .unwrap_or_else(|| (0..NEIGHBOURS).min_by_key(|&i| self.neighbours[i].map_or((false, i64::MIN), |n| (n.proven(now_us, 5_000_000), -n.age_us(now_us)))).unwrap_or(0));
        let (proven_ms, room) = self.neighbours[i].filter(|n| n.id == id).map_or((0, 0), |n| (n.proven_ms, n.room));
        self.neighbours[i] = Some(Neighbour { id, capacity, diameter, channel, room, heard_ms: stamp(now_us), proven_ms });
        if self.cfg.capacity_aware {
            let mut pref = [0xFFFFu16; swarm_net::update::PREFERRED];
            for (p, n) in pref.iter_mut().zip(self.neighbours.iter().flatten().filter(|n| n.capacity.class.custodian() && n.proven(now_us, 5_000_000))) {
                *p = n.id;
            }
            self.node.net.updater.set_preferred(&pref);
        }
    }

    /// May this node originate the next bulk packet now? Room in its outbox and on its BLE
    /// link (paced to the link), and (capacity-
    /// aware) every constrained neighbour advertising at least two free relay slots: a source
    /// holds bulk back (in its own deep store, on a custodian) instead of overrunning the C6s
    /// that must relay it.
    pub fn bulk_clear_to_send(&self, now_us: i64) -> bool {
        let paced = self.last_bulk_us.is_none_or(|t| now_us - t >= BULK_GAP_US);
        self.node.net.mesh.can_send() && self.node.backhaul.bulk_room() && (!self.cfg.capacity_aware || (paced && self.min_neighbour_credit(now_us) >= 2))
    }

    /// Originate one bulk packet (broadcast on `BULK`) if [`MeshStack::bulk_clear_to_send`].
    pub fn send_bulk(&mut self, now_us: i64, body: &[u8]) -> Result<u16, SendError> {
        if !self.bulk_clear_to_send(now_us) {
            return Err(SendError::QueueFull);
        }
        let id = self.send(BROADCAST, Port::Bulk, body, false)?;
        self.last_bulk_us = OptUs::some(now_us);
        Ok(id)
    }

    /// The channel the newest time beacon of our mesh names (§4.2), if any in 10 s.
    pub fn heard_channel(&self, now_us: i64) -> Option<u8> {
        self.newest(now_us).map(|n| n.channel)
    }

    /// A member's time beacon (sealed): only this says who is a member, that the mesh is here and
    /// where it is ([`crate::camp`]). Every member sends two a second.
    /// True: the state changed (persist it: once in a membership).
    #[inline(never)]
    fn note_here(&mut self, now_us: i64, src: NodeId, meta: &RxMeta, here: Here) -> bool {
        let ble = meta.backhaul == BLE_BACKHAUL;
        // When it was on the air: the radio may have moved on since.
        let at_us = if (0..1_000_000).contains(&(now_us - meta.rx_us)) { meta.rx_us } else { now_us };
        self.beacon_us[usize::from(ble)] = OptUs::some(at_us);
        let contact = here.contact();
        if contact != crate::camp::NOT_SAID {
            self.near = crate::camp::Near { at_us, channel: here.channel, contact };
            self.camp.contact(now_us, contact);
        } else if !ble {
            // Up to 1.19.5 it says neither: it is where it was heard.
            let home = self.membership.state.map_or(0, |s| s.channel);
            self.near = crate::camp::Near { at_us, channel: self.camp.channel_at(at_us, home), contact };
        }
        // (Not by an advert alone: a share waits for everyone
        // on the gateway's list.)
        self.fanout.touch(now_us, src);
        if let Some(n) = self.neighbours.iter_mut().flatten().find(|n| n.id == src) {
            (n.room, n.proven_ms) = (here.room, stamp(now_us));
        }
        match self.membership.state.as_mut().filter(|s| contact < crate::camp::NO_CONTACT && !s.knows_router) {
            Some(s) => {
                s.knows_router = true;
                true
            }
            None => false,
        }
    }

    /// A plain frame of our mesh, for a lamp that can't read its beacons
    /// ([`Self::note_here`]). One
    /// with an older key (`epoch`, before this frame) asks where its sweep hears of a later one;
    /// the answer carries the site secret's proof, so the mesh is here.
    #[inline(never)]
    fn plain_here(&mut self, now_us: i64, meta: &RxMeta, body: &[u8], epoch: Option<u8>) {
        let ble = meta.backhaul == BLE_BACKHAUL;
        let sweep = self.membership.state.and_then(|s| self.camp.sweep_channel(s.channel)).filter(|_| !ble);
        let channel = match Advert::decode(body) {
            Some(a) if self.membership.waiting() => a.channel,
            Some(a) => {
                if sweep.is_some() && self.membership.ask_here(now_us, a.epoch) {
                    self.camp.ask_here(now_us);
                }
                return;
            }
            None => match (sweep, self.membership.state) {
                (Some(ch), Some(s)) if Some(s.epoch) != epoch && s.has_key() && s.site_secret.is_some() => ch,
                _ => return,
            },
        };
        self.beacon_us[usize::from(ble)] = OptUs::some(now_us);
        self.near = crate::camp::Near { at_us: now_us, channel, contact: crate::camp::NOT_SAID };
    }

    /// What this member's time beacon says ([`Here`]).
    fn here(&self, now_us: i64) -> Here {
        #[cfg(feature = "host")]
        if self.plain_beacon {
            return Here::default();
        }
        Here::new(self.said_channel(), self.said_contact(now_us), self.node.net.mesh.relay_room() as u8)
    }

    /// The channel this lamp says the mesh is on: while it sweeps, the one its radio is on.
    fn said_channel(&self) -> u8 {
        self.membership.state.map_or(0, |s| self.camp.sweep_channel(s.channel).unwrap_or(s.channel))
    }

    /// Sweeping, it knows of no router here: what it heard was on the channel it left. A group
    /// would follow a younger contact to a channel where nobody stays.
    fn said_contact(&self, now_us: i64) -> u8 {
        if self.camp.sweeping() { crate::camp::NO_CONTACT } else { self.camp.contact_age(now_us, self.on_router) }
    }

    fn newest(&self, now_us: i64) -> Option<crate::camp::Near> {
        Some(self.near).filter(|n| n.channel != 0 && now_us - n.at_us < 10_000_000)
    }

    /// This lamp's turn to look around ([`crate::camp::Turn`]): by its place among the lamps it
    /// hears, on mesh time.
    fn turn(&self, now_us: i64) -> crate::camp::Turn {
        let me = self.me();
        let (mut rank, mut of) = (0, 1);
        for n in self.neighbours.iter().flatten().filter(|n| n.proven(now_us, 10_000_000)) {
            of += 1;
            rank += u8::from(n.id < me);
        }
        let clock_us = if self.time.synced() { self.time.mesh_us(now_us) } else { now_us };
        crate::camp::Turn { clock_us, rank, of, hold: self.stay || self.on_router, driven: self.driven_us.get().is_some_and(|t| now_us - t < crate::camp::DRIVEN_US) }
    }

    /// Mesh-only members (design §18), and lamps with no AP for now ([`MeshStack::search`]):
    /// the channel the radio belongs on now (home, the channel our mesh's adverts announce,
    /// or a sweep's), or None when this lamp does neither. A new home is set in the state
    /// (`.home`: the caller persists it).
    /// `tuned`: the radio is on its channel this pass (false: the router's search has it
    /// elsewhere, and that time does not count).
    /// Call once per pass, before the tick.
    pub fn camp_step(&mut self, now_us: i64, tuned: bool) -> Option<crate::camp::CampStep> {
        if self.on_router {
            // Just (back) on a router, or on another channel with it: whoever is here, or looks
            // here now, hears it at once.
            if self.camp.contact_age(now_us, false) > 1 {
                self.next_advert_us = OptUs::some(now_us);
            }
            self.camp.contact(now_us, 0);
            if let Some(s) = self.membership.state.as_mut() {
                s.knows_router = true;
            }
        }
        let Some(s) = self.membership.state.filter(|s| s.camp || self.search) else {
            self.camp.reset();
            return None;
        };
        let waiting = self.membership.waiting();
        self.camp.set_waiting(waiting);
        if self.camp.asking(now_us) {
            self.membership.ask_now(now_us);
        }
        // A sweep looks for the mesh on the air; until then a BLE link's beacons count too.
        let ble = self.beacon_us[1].get().filter(|_| !self.camp.sweeping());
        let heard = self.beacon_us[0].get().max(ble);
        // This lamp's own full-duty Bluetooth connect holds the radio: not listening on the
        // channel. A gentle one (a quarter of the air) leaves Wi-Fi the radio, so it counts.
        let listening = tuned && !self.node.backhaul.ble_leg().is_some_and(|b| {
            matches!(b.connecting, Some((crate::ble_leg::Order::Connect { gentle: false, .. }, _, _)))
        });
        let near = self.newest(now_us);
        let away = self.camp.looking();
        let looked = if s.knows_router && !waiting { self.camp.scout(now_us, s.channel, near, listening, self.turn(now_us)) } else { None };
        if away && !self.camp.looking() {
            // Back: a neighbour that streams has given it up meanwhile, and sends to it again
            // once it hears it (wifi_p2p.rs AWAY_AFTER). (The radio is home by then.)
            self.node.beacon_by(now_us + 20_000);
        }
        // Another lamp's channel counts if its contact is no older than ours is stale (else the
        // finder would follow those it just told back).
        let stale = self.camp.contact_age(now_us, false) == crate::camp::NO_CONTACT;
        let announced = near.filter(|n| !s.knows_router || waiting || n.contact < crate::camp::NO_CONTACT || stale && n.channel < s.channel || self.camp.sweeping()).map(|n| n.channel);
        let step = looked.unwrap_or_else(|| self.camp.step(now_us, self.me(), s.channel, heard, announced, listening));
        if let Some(h) = step.home {
            self.set_channel(h);
            self.again.after_us = now_us + crate::camp::TELL_US + 500_000;
            for t in &mut self.again.due_us {
                *t = (*t).max(self.again.after_us);
            }
        }
        Some(step)
    }

    /// Set the channel this member's adverts announce (AP-anchored: the AP's, §4.2).
    pub fn set_channel(&mut self, ch: u8) {
        if let Some(s) = self.membership.state.as_mut() {
            s.channel = ch;
        }
    }

    /// The lowest relay credit of any member heard recently (custodians release stored bulk only
    /// while it is positive): from its sealed beacon, before 1.20.0 from its advert.
    pub fn min_neighbour_credit(&self, now_us: i64) -> u8 {
        self.neighbours.iter().flatten().filter(|n| n.proven(now_us, 3_000_000) && !n.capacity.class.custodian()).map(|n| n.room.checked_sub(1).unwrap_or(n.capacity.credit)).min().unwrap_or(u8::MAX)
    }

    /// Run the device's mesh for one step: receive, timers, adverts, sessions, the mesh slot,
    /// deliver. `scratch` must hold `scratch_len()` bytes. Bounded work; never blocks.
    pub fn tick(&mut self, now_us: i64, flash: &mut dyn Flash, scratch: &mut [u8], on: &mut dyn FnMut(Event<'_>)) {
        self.tick_blobs(now_us, flash, &mut NoBlobs, scratch, on);
    }

    /// [`MeshStack::tick`] for a device that keeps blobs (M6: effect sharing, catch-up).
    pub fn tick_blobs(&mut self, now_us: i64, flash: &mut dyn Flash, store: &mut dyn BlobStore, scratch: &mut [u8], on: &mut dyn FnMut(Event<'_>)) {
        // Signed epochs (M7): with an admin key, only the session's TIME_BASE sets the epoch.
        self.time.epoch_signed = !self.envelope_trust();
        self.forget_silent(now_us);
        // 0. The last time beacon's completion (two-step stamp, M4).
        if let Some(st) = self.node.backhaul.take_tx_stamp() {
            self.time.on_stamp(st.done_us, st.err_us.into());
            self.time.air_us = st.air_us;
        }
        if let Some(st) = self.node.backhaul.ble_leg().and_then(|b| b.take_stamp()) {
            self.time.on_link_stamp(st.done_us, st.err_us.into());
        }
        self.time.slot_us = self.node.backhaul.ble_leg().map_or(0, |b| b.slot_us);
        // 1. Receive: link frames into the mesh, plain frames to membership, time beacons
        // to mesh time. The backhaul queues only the sealed frames the guard can open (set
        // again after the tick, for a key installed meanwhile).
        let readable = self.node.guard.readable();
        self.node.backhaul.set_readable(readable);
        self.node.backhaul.set_mesh(self.membership.mesh_id());
        // A new BLE link: long headers for a while, so its peer opens the first frame it
        // gets from this lamp (MeshSecurity::long_until).
        if let Some(up) = self.node.backhaul.ble_leg().and_then(|b| b.link.map(|l| l.up_us)) {
            self.node.guard.long_until(up + LINK_LONG_US);
        }
        // A linked lamp that the air does not reach gets the flood from this one alone: another
        // member relaying a packet first must not cancel this one's relay, which is the link's
        // copy too (one more short broadcast on the air, from this member only).
        let link = self.node.backhaul.ble_leg().filter(|b| b.link.is_some()).map(|b| b.peer());
        self.node.net.mesh.relays_owed = link.is_some_and(|p| p.is_none_or(|p| !self.node.backhaul.reaches_directly(p, now_us)));
        loop {
            // More application packets in one pass than the queue holds (a room's answers to one
            // command, #2386): hand over what is there and read on.
            if !self.node.net.app_room() {
                self.deliver_apps(now_us, store, on);
            }
            let before = self.node.guard.stats;
            match self.node.poll_rx(now_us, flash, scratch) {
                Rx::Idle => break,
                Rx::Handled => {
                    let after = self.node.guard.stats;
                    if after.opened > before.opened {
                        self.membership.note_rx(true);
                        if self.node.last_backhaul != BLE_BACKHAUL {
                            if let Some(b) = self.node.backhaul.ble_leg() {
                                b.last_air_us = now_us;
                            }
                        }
                    } else if after.bad_mic > before.bad_mic {
                        self.membership.note_rx(false);
                    }
                }
                Rx::Plain { meta, header, body } => {
                    if body.first() == Some(&T_HELLO) {
                        // Presence (design §5.2): never answered, never membership's.
                        match Hello::decode(body) {
                            Some(h) => {
                                let via = if meta.backhaul == BLE_BACKHAUL { Via::Ble } else { Via::Wifi };
                                self.disco.on_hello(now_us, meta.rssi_dbm, &h);
                                self.nearby.hear_hello(now_us, meta.rssi_dbm, via, &h);
                            }
                            None => self.disco.stats.bad += 1,
                        }
                        continue;
                    }
                    if body.first() == Some(&T_INVITE) {
                        match Invite::decode(body) {
                            Some(inv) => self.on_invite(now_us, &inv),
                            None => self.invite_rx.stats.not_mine += 1,
                        }
                        continue;
                    }
                    // Another mesh's advert: it is nearby (design §5.4), whatever else happens.
                    if body.first() == Some(&T_ADVERT) && Some(header.mesh_id) != self.membership.mesh_id() {
                        if let Some(a) = Advert::decode(body) {
                            self.nearby_meshes.hear_advert(now_us, meta.rssi_dbm, header.mesh_id, header.src, a.channel, a.mode);
                        }
                    }
                    let mut buf = [0u8; PLAIN_MAX];
                    let n = body.len().min(PLAIN_MAX);
                    buf[..n].copy_from_slice(&body[..n]);
                    let epoch = self.membership.state.map(|s| s.epoch);
                    self.on_plain(now_us, &header, &buf[..n], on);
                    if Some(header.mesh_id) == self.membership.mesh_id() {
                        self.plain_here(now_us, &meta, &buf[..n], epoch);
                    }
                }
                Rx::Time { meta, src, body, here } => {
                    if self.note_here(now_us, src, &meta, here) {
                        on(Event::StateChanged);
                    }
                    match TimeBeacon::decode(body) {
                    Some(b) => {
                        if let Some(e) = self.time.on_beacon_air(now_us, src, meta.rx_us, meta.air_us, &b) {
                            on(Event::ShowEpoch(e));
                        }
                    }
                    None => self.time.stats.bad += 1,
                    }
                }
                Rx::Range { src, body, .. } => self.node.backhaul.range_in(now_us, src, body),
            }
        }
        // 2. Membership timers (bounded).
        for _ in 0..4 {
            let was = self.membership.phase();
            let out = self.membership.poll(now_us, &self.dev, &mut self.rng, &mut self.plain_tx);
            if let Some(mesh_id) = self.membership.take_lost() {
                on(Event::DiscoveryLost { mesh_id });
            }
            if self.membership.phase() != was {
                self.sync_keys(now_us);
                if self.membership.is_member() {
                    on(Event::Joined { epoch: self.membership.state.map(|s| s.epoch).unwrap_or(0) });
                }
            }
            match out {
                None => break,
                Some(Out::Plain(n)) => self.send_plain_buf(n),
                Some(Out::Mesh { port, len }) => {
                    let body = self.plain_tx;
                    self.node.net.send(BROADCAST, port as u8, &body[..len], false);
                }
            }
        }
        // 2b. Presence hellos while in no mesh (discovery, design §5.2).
        if self.membership.state.is_some() || !self.disco.hello {
            self.disco.disarm(); // the first hello comes at once after a leave
        } else if self.disco.hello_ready(now_us) {
            let jitter = (self.rng.u32() % 2_000_001) as i64 - 1_000_000;
            if self.disco.hello_due(now_us, jitter) && !self.send_hello(now_us) {
                // Not sent (no counter reserved yet, a full queue): try again shortly.
                self.disco.retry(now_us + 500_000);
            }
        }
        // 3. Adverts while a member, with this node's capacity.
        if self.membership.is_member() && now_us >= self.next_advert_us.get_or_insert(now_us) {
            // Jittered like the beacon (a quarter of the period), so adverts never fall in step.
            let jitter = (self.rng.u32() as i64).rem_euclid((self.cfg.advert_us / 4).max(1));
            self.next_advert_us = OptUs::some(now_us + self.cfg.advert_us - jitter);
            let mtu = (self.node.mtu() + self.node.guard.overhead()) as u16;
            let capacity = Capacity { class: self.cfg.class, credit: self.node.net.mesh.relay_room() as u8 };
            let epoch = self.node.guard.epoch().unwrap_or(0);
            let diameter = self.diameter(now_us);
            let on = self.said_channel();
            let contact = self.said_contact(now_us);
            if let Some(n) = self.membership.advert(&mut self.rng, 0, mtu, capacity, epoch, diameter, on, contact, &mut self.plain_tx) {
                self.send_plain_buf(n);
            }
        }
        // 3b. The time beacon (M4): one hop, broadcast, its completion stamped.
        let period = self.cfg.time_beacon_us;
        if period > 0 && self.membership.is_member() && now_us >= self.next_time_us.get_or_insert(now_us) {
            let jitter = (self.rng.u32() as i64).rem_euclid((period / 4).max(1));
            self.next_time_us = OptUs::some(now_us + period - jitter);
            let b = self.time.beacon(now_us);
            let jump = self.time.take_yielded();
            if jump != 0 {
                // The rest that is kept in mesh time was made in the old one.
                self.wall.rebase(jump);
                let s = (jump / 1_000_000).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32;
                self.scene_s = LookMsg::moved(self.scene_s, s);
                self.share_at.1 = LookMsg::moved(self.share_at.1, s);
                self.look.rebase(s);
                if let Some((_, l)) = self.behind.as_mut() {
                    l.rebase(s);
                }
                self.look_jump_s = self.look_jump_s.saturating_add(s);
            }
            let mut body = [0u8; BEACON_MAX];
            let here = self.here(now_us);
            let sent = match b.encode(&mut body) {
                Some(n) => self.node.send_time(now_us, &body[..n], here, &mut self.plain_tx, &mut self.plain_sealed),
                None => false,
            };
            if !sent {
                self.time.cancel_pending();
            }
            // Its own beacon to a BLE link's peer that has no other path (design §4).
            let peer = self.node.backhaul.ble_leg().filter(|b| b.link.is_some()).and_then(|b| b.peer());
            if let Some(p) = peer.filter(|&p| !self.node.backhaul.reaches_directly(p, now_us)) {
                let b = self.time.link_beacon(now_us);
                let sent = match b.encode(&mut body) {
                    Some(n) => self.node.send_time_to(now_us, Some(p), &body[..n], here, &mut self.plain_tx, &mut self.plain_sealed),
                    None => false,
                };
                if !sent {
                    self.time.cancel_link_pending();
                }
            }
        }
        // 3c. Link ranging (crate::ranging, off unless enabled on the backhaul): one probe or
        // stamp report per pass at most, one hop, ACKed unicast.
        if self.membership.is_member() {
            let mut body = [0u8; crate::ranging::MSG_MAX];
            if let Some((dst, n)) = self.node.backhaul.range_out(now_us, &mut body) {
                self.node.send_range(now_us, dst, &body[..n], &mut self.plain_tx, &mut self.plain_sealed);
            }
        }
        // 4. The follower (guests).
        #[cfg(feature = "open_mode")]
        match self.follower.poll(now_us) {
            FollowEvent::Stopped => self.follow_stopped(on),
            FollowEvent::Hello(h) => {
                if let Some(n) = h.encode(&mut self.plain_tx) {
                    self.send_plain_buf(n);
                }
            }
            _ => {}
        }
        // 5. Sessions: unconfirmed acks; the gateway's grant; a rotation in progress.
        if self.membership.is_member() {
            if let Some((gw, ack)) = self.sessions.due_ack(now_us, self.me(), &self.dev) {
                self.send_session(gw, &ack, false);
            }
            if let Some(g) = self.gateway.as_ref().map(|g| g.grant) {
                // Ask for a renewal well before expiry, once per expiry.
                let now_s = self.mesh_s(now_us);
                if g.not_after.saturating_sub(now_s) <= RENEW_AHEAD_S && self.renewal_asked != (g.session, g.not_after) {
                    self.renewal_asked = (g.session, g.not_after);
                    on(Event::GrantRenewalDue { session: g.session, not_after: g.not_after });
                }
                // Due, or the clock stepped back past the period (admin.rs due_ack).
                let next = self.next_grant_us.get_or_insert(now_us);
                if now_us >= next || next - now_us > GRANT_EVERY_US {
                    self.next_grant_us = OptUs::some(now_us + GRANT_EVERY_US);
                    self.send_grant(BROADCAST);
                    // The epoch this gateway originated goes again with the grant, for
                    // members that joined or rebooted since (M7).
                    self.epoch_announce |= self.time.epoch.is_some_and(|e| e.origin == self.me());
                }
            }
            if self.epoch_announce && self.node.net.mesh.can_send() {
                self.announce_epoch(now_us);
            }
            // The wall clock (RTC PR-8): a gateway whose own clock is set sends it on mesh time.
            if self.node.net.mesh.can_send() {
                self.announce_wall(now_us);
            }
            // Only when the outbox has room: a packet the mesh can't queue would be lost
            // until the next round (a C6 gateway's outbox holds 4).
            if let (Some(rk), Some(gs), true) = (self.rekeyer.as_mut(), self.gateway.as_ref(), self.node.net.mesh.can_send()) {
                let mut b = [0u8; 200];
                if let Some(n) = rk.next_packet(now_us, gs, &mut b) {
                    self.node.net.send(BROADCAST, Port::Freshness as u8, &b[..n], false);
                }
            }
        }
        // 5. (cont.) The pending live updates go out as soon as the mesh can queue them.
        self.flush_live(now_us);
        // 5a. The adaptive hop limit, and its probe flood (the first within 10 s of joining).
        if self.membership.is_member() {
            self.node.net.mesh.cfg.hop_limit = self.hop_limit(now_us);
            if self.cfg.adaptive_hops {
                let first = now_us + (self.rng.u32() % 10_000_000) as i64;
                if now_us >= self.next_probe_us.get_or_insert(first) {
                    self.next_probe_us = OptUs::some(now_us + PROBE_EVERY_US);
                    self.node.net.mesh.send_with_hops(BROADCAST, Port::Status as u8, &[T_PROBE], false, MAX_HOPS);
                }
            }
        }
        // 5b. The rotation's switch: a gateway once everyone acked (or after 20 s), others as
        // soon as they hear a frame under the new key (only its holders can make one).
        let gw_ready = self.rekeyer.as_ref().is_some_and(|rk| rk.done_us.is_some() || now_us - rk.started_us >= SWITCH_AFTER_US);
        if self.node.guard.next_epoch().is_some() && (self.node.guard.take_heard_next() || gw_ready) {
            self.node.guard.switch_to_next(now_us);
        }
        // 5c. Blobs (M6): the next request, chunk or announcement, paced like all bulk (one
        // hop: every holder serves its neighbours), and a stalled fetch given up.
        if let Some(d) = self.blobs.poll(now_us, store) {
            self.on_blob_done(d, on);
        }
        if self.membership.is_member() && self.bulk_clear_to_send(now_us) {
            let mut b = [0u8; crate::blob::BULK_MAX];
            if let Some((dest, n)) = self.blobs.next(now_us, store, &mut b) {
                let hops = if dest == BROADCAST || self.is_neighbour(now_us, dest) { 0 } else { self.node.net.mesh.cfg.hop_limit };
                if self.node.net.mesh.send_with_hops(dest, Port::Bulk as u8, &b[..n], false, hops).is_some() {
                    self.last_bulk_us = OptUs::some(now_us);
                }
            }
        }
        // 6. The mesh slot.
        if self.may_transmit() {
            self.node.run_slot(now_us, flash, scratch);
        }
        if let Some(m) = self.node.guard.wants_counter_reservation() {
            on(Event::PersistCounter(m));
        }
        // 6a. A "leaving" note still to go out (the outbox was full when it was asked for).
        if self.leaving_due {
            self.send_leaving();
        }
        // 6b. Member status (M5): every 10 s and on a change, once the firmware reported one.
        let mut sent_status = false;
        if self.membership.is_member() && self.node.net.mesh.can_send() {
            if let Some(st) = self.status_local {
                let due = self.next_status_us.is_none_or(|t| now_us >= t) || self.status_sent.is_none_or(|s| st.differs(&s));
                if due {
                    let mut b = [0u8; gateway::STATUS_LEN];
                    if let Some(n) = st.encode(&mut b) {
                        if self.node.net.send(BROADCAST, Port::Status as u8, &b[..n], false).is_some() {
                            self.status_sent = Some(st);
                            let jitter = (self.rng.u32() as i64).rem_euclid(STATUS_EVERY_US / 4);
                            self.next_status_us = OptUs::some(now_us + STATUS_EVERY_US - jitter);
                            sent_status = true;
                        }
                    }
                }
            }
        }
        // 6c. Topology (room pose + neighbours, crate::topo): not in the same pass as a status.
        if !sent_status && self.membership.is_member() && self.node.net.mesh.can_send() && self.topo.due(now_us) {
            let mut links = [Link::EMPTY; topo::NEIGHBOURS];
            let n = self.node.backhaul.links(now_us, &mut links);
            let m = self.topo.message(now_us, &links[..n]);
            let mut b = [0u8; topo::TOPO_MAX];
            if let Some(len) = m.encode(&mut b) {
                if self.node.net.send(BROADCAST, Port::Status as u8, &b[..len], false).is_some() {
                    let jitter = (self.rng.u32() as i64).rem_euclid(topo::TOPO_EVERY_US / 4);
                    self.topo.sent(now_us, &m, topo::TOPO_EVERY_US - jitter);
                    sent_status = true;
                }
            }
        }
        // 6f. Invites this member carries (design §6.2).
        if self.membership.is_member() && self.deliveries.iter().any(|d| d.is_some()) {
            self.deliver_invites(now_us);
        }
        // 6e. Nearby (design §5.6): a watched gateway asks and merges its own view; a member
        // answers an ask (jittered, suppressed) or, unasked, reports a new lamp rarely.
        if self.membership.is_member() && self.node.net.mesh.can_send() {
            if let Some(a) = self.gw_nearby.poll_ask(now_us) {
                let mut b = [0u8; 4];
                if let Some(n) = a.encode(&mut b) {
                    let _ = self.node.net.send(BROADCAST, Port::Status as u8, &b[..n], false);
                }
            }
            // While watched, the gateway's own view goes into the list as it changes.
            if now_us < self.gw_nearby.watch_until_us && self.nearby.changed() {
                self.merge_own_nearby(now_us);
            }
            if !sent_status {
                if let Some(r) = self.reporter.poll(now_us, &mut self.nearby) {
                    let mut b = [0u8; NearbyReport::MAX_LEN];
                    if let Some(n) = r.encode(&mut b) {
                        sent_status = self.node.net.send(BROADCAST, Port::Status as u8, &b[..n], false).is_some();
                    }
                }
            }
        }
        // 6d. The wall clock's status (RTC PR-8): its own small packet, not in the same pass.
        if !sent_status && self.wall.reported && self.membership.is_member() && self.node.net.mesh.can_send() {
            let st = self.wall.status();
            if self.wall.status_due(now_us, &st) {
                let mut b = [0u8; ClockStatus::LEN];
                if let Some(n) = st.encode(&mut b) {
                    if self.node.net.send(BROADCAST, Port::Status as u8, &b[..n], false).is_some() {
                        self.wall.status_went(now_us, st);
                        sent_status = true;
                    }
                }
            }
        }
        if !sent_status && self.node.net.mesh.can_send() {
            if let Some((to, r)) = self.wall.tells(now_us, self.me()) {
                let mut b = [T_CLOCK_TELL; 1 + RECORD_MAX];
                if let Some(n) = r.encode(self.time.mesh_us(now_us), &mut b[1..]) {
                    self.node.net.send(to, Port::Status as u8, &b[..1 + n], true);
                    sent_status = true;
                }
            }
        }
        // 6f. What this device can hold (CapsMsg): once a minute and on a change, not in the
        // same pass as the others.
        if !sent_status && self.membership.is_member() && self.node.net.mesh.can_send() {
            if let Some(c) = self.caps_local {
                if self.next_caps_us.is_none_or(|t| now_us >= t) || self.caps_sent != Some(c) || self.look_sent != self.look {
                    let mut b = [0u8; CapsMsg::MAX_LEN + LookMsg::LEN];
                    if let Some(mut n) = c.encode(&mut b) {
                        if self.look.known() {
                            self.look.encode(&mut b[n..]);
                            n += LookMsg::LEN;
                        }
                        if self.node.net.send(BROADCAST, Port::Status as u8, &b[..n], false).is_some() {
                            self.caps_sent = Some(c);
                            self.look_sent = self.look;
                            let jitter = (self.rng.u32() as i64).rem_euclid(CAPS_EVERY_US / 4);
                            self.next_caps_us = OptUs::some(now_us + CAPS_EVERY_US - jitter);
                        }
                    }
                }
            }
        }
        self.fanout.poll(now_us);
        self.resend_due(now_us);
        self.say_again(now_us);
        self.share_again(now_us);
        self.keep_inviting(now_us);
        if let Some(read) = self.devlog.poll(now_us) {
            on(Event::DevLogTimeout { read });
        }
        // 7. Deliver application packets through the port policy.
        self.deliver_apps(now_us, store, on);
        // 8. Scenes (M6): the member's blobs, the gateway's share and its catch-ups.
        self.scene_step(now_us, store, on);
        if let Some(d) = self.dist.as_mut().filter(|d| !d.fetched && !d.applying) {
            if let Some(r) = self.fanout.take_done_op(d.fetch_op()) {
                d.fetched = true;
                let have = r.status[..r.n].iter().filter(|s| **s == gateway::Status::Ok).count();
                on(Event::Fetched { op_id: d.op_id, have, of: r.n });
            }
        }
        if !self.distributing() && self.catchup_after.get().is_none_or(|t| now_us >= t) {
            // (The list has no gaps: they are taken from the front and put at the back.)
            if let Some(node) = self.catchup[0].take() {
                self.catchup.rotate_left(1);
                if let Some(m) = self.fanout.members.iter_mut().flatten().find(|m| m.owed()) {
                    m.set_owed(false);
                    let next = m.node;
                    self.queue_catch_up(next);
                }
                self.catchups += 1;
                self.catchup_last = (node, self.scene_gen, OptUs::some(now_us));
                on(Event::CatchUp { node });
            }
        }
        // A key this tick installed (a join, a rotation): its frames are queued from now on.
        let readable = self.node.guard.readable();
        self.node.backhaul.set_readable(readable);
        self.node.backhaul.set_mesh(self.membership.mesh_id());
    }

    /// Hand the queued application packets over, in order of arrival.
    fn deliver_apps(&mut self, now_us: i64, store: &mut dyn BlobStore, on: &mut dyn FnMut(Event<'_>)) {
        while let Some(pkt) = self.node.net.next_app() {
            if pkt.hops >= self.hops_seen.0 || now_us - self.hops_seen.1 >= DIAMETER_WINDOW_US {
                self.hops_seen = (pkt.hops, now_us);
            }
            self.rx_hops = pkt.hops;
            self.deliver(now_us, pkt.origin, pkt.port, &pkt.payload[..pkt.len], store, on);
        }
    }

    /// A beacon older than every window counts as none, before its clock wraps ([`stamp`]).
    fn forget_silent(&mut self, now_us: i64) {
        for n in self.neighbours.iter_mut().flatten() {
            if !n.proven(now_us, DIAMETER_WINDOW_US) {
                n.proven_ms = 0;
            }
        }
    }

    fn is_neighbour(&self, now_us: i64, id: NodeId) -> bool {
        self.neighbours.iter().flatten().any(|n| n.id == id && n.proven(now_us, 5_000_000))
    }

    // ---- Blobs and scenes (M6, crate::blob) ----

    fn on_blob_done(&mut self, d: BlobDone, on: &mut dyn FnMut(Event<'_>)) {
        on(Event::Blob(d));
        let (BlobDone::BadHash(h) | BlobDone::Stalled(h)) = d else { return };
        if self.scene.is_some_and(|p| !p.done && p.msg.blobs().iter().any(|b| b.0 == h)) {
            let code = if matches!(d, BlobDone::BadHash(_)) { SceneFail::BAD_HASH } else { SceneFail::STALLED };
            self.fail_scene(code, on);
        }
    }

    fn fail_scene(&mut self, code: u16, on: &mut dyn FnMut(Event<'_>)) {
        let Some(p) = self.scene.take_if(|p| !p.done) else { return };
        self.scenes_failed += 1;
        if p.msg.want_reply() {
            let _ = self.reply(p.origin, &ReplyMsg { op_id: p.msg.op_id, status: gateway::Status::Failed, arm: gateway::arm::SUBMIT_EFFECT as u8, code });
        }
        on(Event::SceneFailed { origin: p.origin, op_id: p.msg.op_id, code });
    }

    /// The member's scene: fetch the first blob it lacks; once all are held, hand it over.
    fn scene_step(&mut self, now_us: i64, store: &mut dyn BlobStore, on: &mut dyn FnMut(Event<'_>)) {
        let Some(p) = self.scene.filter(|p| !p.done) else { return };
        // A member that reaches the origin only through its BLE link asks the link's peer
        // (one hop, paced to the link) instead of pulling every chunk across the mesh.
        let parent = self.node.backhaul.ble_leg().filter(|b| b.link.is_some()).and_then(|b| b.peer());
        let hint = match parent {
            Some(peer) if !self.node.backhaul.reaches_directly(p.origin, now_us) => peer,
            _ => p.origin,
        };
        for &(h, size) in p.msg.blobs() {
            match self.blobs.fetch(now_us, &h, size as usize, hint, store) {
                Fetch::Have => continue,
                Fetch::Started => return,
                Fetch::TooBig => return self.fail_scene(SceneFail::TOO_BIG, on),
                Fetch::NoRoom => return self.fail_scene(SceneFail::NO_ROOM, on),
            }
        }
        self.scene = Some(PendingScene { done: true, ..p });
        on(Event::Scene { origin: p.origin, msg: p.msg });
    }

    /// The scene this member is fetching blobs for: (op id, blobs held, blobs named).
    pub fn scene_pending(&self) -> Option<(u32, usize)> {
        self.scene.filter(|p| !p.done).map(|p| (p.msg.op_id, p.msg.n as usize))
    }

    /// Gateway: send scene `msg` under connection `conn`'s session to its targets (all synced
    /// members, or `msg.targets`' nodes), and collect their answers for `timeout_us` when it
    /// wants replies. Returns the packets sent.
    pub fn share(&mut self, now_us: i64, conn: usize, msg: &SceneMsg, timeout_us: i64) -> Result<usize, SendError> {
        self.share_as(now_us, conn, msg, timeout_us, gateway::arm::SUBMIT_EFFECT as u8)
    }

    /// [`MeshStack::share`] whose result reports `arm` (a group module's scene: 144).
    pub fn share_as(&mut self, now_us: i64, conn: usize, msg: &SceneMsg, timeout_us: i64, arm: u8) -> Result<usize, SendError> {
        let mut b = [0u8; SceneMsg::MAX_LEN];
        let n = msg.encode(&mut b).ok_or(SendError::TooBig)?;
        let only = match msg.targets {
            Targets::Nodes { ids, n } => Some((ids, n as usize)),
            _ => None,
        };
        let only_slice = only.as_ref().map(|(ids, n)| &ids[..*n]);
        let sent = self.send_admin(now_us, conn, Port::Scene, &b[..n], only_slice)?;
        self.share_begins(now_us, conn, msg, timeout_us, arm);
        Ok(sent)
    }

    /// `msg` is on its way (or about to be): wait for the answers to it.
    fn share_begins(&mut self, now_us: i64, conn: usize, msg: &SceneMsg, timeout_us: i64, arm: u8) {
        if arm != gateway::arm::SUBMIT_MODULE as u8 {
            // An effect change: pending live moves were for the effect it replaces.
            self.live.drop_all();
        }
        if msg.want_reply() {
            let me = self.me();
            self.fanout.begin(now_us, conn, msg.op_id, arm, &msg.targets, timeout_us, me);
        }
    }

    /// Gateway: share blob `blob` (it is in this device's store) with `targets` in two
    /// phases. First every target fetches it and answers "have" (up to `fetch_timeout_us`);
    /// then [`Event::Fetched`] asks the device for the show-clock time, and
    /// [`MeshStack::distribute_apply`] tells every target to apply it then, so all switch on
    /// one frame. A member that had no blob by then applies it as soon as it does (late).
    pub fn distribute(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, blob: (Hash, u16), fetch_timeout_us: i64) -> Result<usize, SendError> {
        // When the group's look changes, on this gateway's clock: without APPLY this field was
        // unused (0; older members ignore it). Every lamp then stores the same time.
        let whole = matches!(targets, Targets::All);
        let at = if whole { self.synced_mesh_s(now_us).map_or(0, |t| t.saturating_add(1)) } else { 0 };
        let d = Distribution { conn, op_id, apply_at: at, targets, blob, fetched: false, applying: false, now: false, again: 0, reached: 0 };
        let n = self.share(now_us, conn, &d.msg().ok_or(SendError::TooBig)?, fetch_timeout_us)?;
        self.dist = Some(d);
        if matches!(targets, Targets::All) {
            self.scene_changed(now_us); // (a change for some fixtures is theirs)
        }
        Ok(n)
    }

    /// Gateway: the second phase: apply at `apply_at` on the show clock (None: at once),
    /// collecting answers for `timeout_us`. The share is over (its result is `op_id`'s).
    /// The receipts for a large mesh's "have" answers can fill the outbox right now: the
    /// message then goes out from the next ticks ([`MeshStack::share_again`]).
    pub fn distribute_apply(&mut self, now_us: i64, apply_at: Option<u32>, timeout_us: i64) -> Result<SceneMsg, SendError> {
        let d = self.dist.take().filter(|d| !d.applying).ok_or(SendError::NoRecipients)?;
        let mut d = Distribution { apply_at: apply_at.unwrap_or(0), applying: true, now: apply_at.is_none(), again: 0, reached: 0, ..d };
        let msg = d.msg().ok_or(SendError::TooBig)?;
        match self.share(now_us, d.conn, &msg, timeout_us) {
            Err(SendError::QueueFull) => {
                d.again = UNSENT;
                self.share_begins(now_us, d.conn, &msg, timeout_us, gateway::arm::SUBMIT_EFFECT as u8);
            }
            r => _ = r?,
        }
        self.dist = Some(d);
        Ok(msg)
    }

    /// Gateway: a share is in its first phase (targets fetch), or its second is about to go.
    /// The next share waits for that: it would take the place of a switch message still unsent.
    pub fn distributing(&self) -> bool {
        self.dist.is_some_and(|d| !d.applying || d.again == UNSENT)
    }

    /// Gateway: send this phase's message of the share again when a copy is due, only to the
    /// targets that have not answered (#2332). Sealed anew: a member that missed it may have
    /// taken a later control since, and refuses the old sequence. One that took it but whose
    /// answer was lost knows the copy ([`PendingScene::done`]). One packet a tick, in node
    /// order, and only while that leaves a control a free slot in the outbox: a large mesh's copy takes more
    /// packets than the outbox holds.
    fn share_again(&mut self, now_us: i64) {
        let Some(d) = self.dist else { return };
        if d.fetched && !d.applying {
            return; // the device picks the time
        }
        let op = if d.applying { d.op_id } else { d.fetch_op() };
        let Some(started) = self.fanout.started(d.conn, op) else {
            if d.applying {
                self.dist = None; // answered, or out of time
            }
            return;
        };
        let after: &[i64] = if d.applying { &APPLY_AGAIN_US } else { &FETCH_AGAIN_US };
        if d.again != UNSENT && after.get(d.again as usize).is_none_or(|&t| now_us - started < t) {
            return;
        }
        let mesh = &self.node.net.mesh;
        if mesh.outbox_free() < mesh.outbox_cap().min(2) {
            return; // the next tick looks again
        }
        let Some(msg) = d.msg() else { return };
        let mut b = [0u8; SceneMsg::MAX_LEN];
        let Some(len) = msg.encode(&mut b) else { return };
        let mut wait = [0 as NodeId; R];
        let n = self.fanout.waiting_nodes(d.conn, op, &mut wait);
        // Envelope trust has no roster, and one packet reaches everybody.
        let envelope = self.gate.session(d.conn) == Some(SESSION_ENVELOPE);
        let synced = |x: NodeId| envelope || self.gateway.as_ref().is_some_and(|g| g.entry(x).is_some());
        let mut to = [0 as NodeId; 16];
        let per = if envelope { 1 } else { admin::recipients_per_packet(self.node.max_payload(), len).min(to.len()) };
        let (mut k, mut reached) = (0, d.reached);
        while k < per {
            let Some(x) = wait[..n].iter().copied().filter(|&x| x > reached && synced(x)).min() else { break };
            to[k] = x;
            reached = x;
            k += 1;
        }
        if k == 0 && d.reached == 0 {
            if n > 0 {
                // Listed, but their session handshake is still to come: it goes out as soon as
                // that ran.
                self.prompt_grant(now_us);
            }
            return;
        }
        if k > 0 {
            if self.send_admin(now_us, d.conn, Port::Scene, &b[..len], Some(&to[..k])).is_err() {
                return; // (the session is over: so is the operation, soon)
            }
            self.fanout.stats.resent += (d.again != UNSENT) as u32;
        }
        let all = envelope || k < per;
        if let Some(d) = self.dist.as_mut() {
            d.reached = if all { 0 } else { reached };
            d.again = d.again.wrapping_add(all as u8); // (UNSENT: sent now, no copy yet)
        }
    }

    /// Gateway: the look changed through this session (a share, or relayed control that is
    /// part of the scene: an effect, committed uniforms, brightness, crossfade). Members that
    /// sync with the session from now on get a catch-up.
    /// `now_us` stamps the change on mesh time ([`MeshStack::scene_s`]).
    pub fn scene_changed(&mut self, now_us: i64) {
        self.scene_gen = self.scene_gen.wrapping_add(1).max(1);
        self.scene_s = self.synced_mesh_s(now_us).map_or(0, |t| t.saturating_add(1));
    }

    /// Mesh time is one shared with another lamp ([`crate::meshtime::MeshTime::from_peers`]).
    pub fn time_from_peers(&self) -> bool {
        self.time.from_peers()
    }

    /// Mesh seconds on synced mesh time; None before this node is synced (its own clock then,
    /// which other nodes can't compare against).
    pub fn synced_mesh_s(&self, now_us: i64) -> Option<u32> {
        self.time.synced().then(|| (self.time.mesh_us(now_us).max(0) / 1_000_000) as u32)
    }

    /// The change time the first phase of the share of `hash` carried (0: none).
    pub fn share_time(&self, hash: &Hash) -> u32 {
        if self.share_at.0 == hash_tag(hash) { self.share_at.1 } else { 0 }
    }

    /// Another lamp announced the group's last change it knows (docs/design/mesh-m6.md "A
    /// lamp that missed a change").
    fn on_look(&mut self, now_us: i64, node: NodeId, l: &LookMsg) {
        match self.look.against(l) {
            Verdict::Leave => {
                if self.behind.is_some_and(|(n, _)| n == node) {
                    self.behind = None;
                }
                if l.id == self.look.id && self.look.known() {
                    // It has it: the next miss is a new one.
                    for h in self.heals.iter_mut().filter(|h| h.node == node) {
                        *h = Heal::default();
                    }
                }
            }
            Verdict::Behind => self.behind = Some((node, *l)),
            Verdict::Missed => {
                // Only with an admin's session, and not into a share, a fetch or its wake.
                let quiet = self.synced_mesh_s(now_us).is_some_and(|s| s >= self.look.at_s.saturating_add(HEAL_QUIET_S));
                if !quiet || self.dist.is_some() || self.scene_pending().is_some() || self.signing_conn().is_none() {
                    return;
                }
                let now_s = (now_us / 1_000_000) as u32;
                let id = u32::from_le_bytes([self.look.id[0], self.look.id[1], self.look.id[2], self.look.id[3]]);
                let i = self.heals.iter().position(|h| h.node == node && h.tries > 0).unwrap_or_else(|| {
                    // A free entry, else the one tried longest ago.
                    (0..HEALS).min_by_key(|&i| if self.heals[i].tries == 0 { 0 } else { self.heals[i].at_s.saturating_add(1) }).unwrap_or(0)
                });
                let h = &mut self.heals[i];
                if h.node != node || h.id != id {
                    *h = Heal { node, id, tries: 0, at_s: 0 };
                }
                let wait = HEAL_WAIT_S[usize::from(h.tries).min(HEAL_WAIT_S.len() - 1)];
                if h.tries > 0 && now_s.wrapping_sub(h.at_s) < wait {
                    return;
                }
                h.tries = h.tries.saturating_add(1);
                h.at_s = now_s;
                self.healed += 1;
                self.queue_catch_up(node);
            }
        }
    }

    /// Gateway: `node`'s catch-up could not go out whole now (no memory for the effect's copy, no
    /// room in the outbox): it is owed still, and comes up again at `at_us`, made anew from what the
    /// group shows then. The other members owed one come first.
    pub fn catch_up_later(&mut self, node: NodeId, at_us: i64) {
        self.catchup_after = OptUs::some(at_us);
        self.catchup_fails = self.catchup_fails.saturating_add(1);
        self.queue_catch_up(node);
    }

    /// Gateway: send `node` a catch-up (a member that missed a change: it failed or was away).
    pub fn queue_catch_up(&mut self, node: NodeId) {
        if node == self.me() || self.catchup.contains(&Some(node)) {
            return;
        }
        if let Some(slot) = self.catchup.iter_mut().find(|c| c.is_none()) {
            *slot = Some(node);
        } else if let Some(m) = self.fanout.members.iter_mut().flatten().find(|m| m.node == node) {
            m.set_owed(true);
        }
    }

    #[cfg(feature = "custodian_spill")]
    /// A custodian's queue pump (P4 + C6, Pi): move what the drop policy evicted into the
    /// store, and put stored relays back while there is room here and credit next door.
    /// Call every tick on a custodian; a C6 doesn't.
    pub fn pump_custodian(&mut self, now_us: i64, store: &mut dyn CustodianStore<P>) {
        let mesh = &mut self.node.net.mesh;
        if let Some(r) = mesh.take_spilled() {
            if !store.push(now_us, r) {
                mesh.stats.dropped_full += 1;
            }
        }
        let credit = self.min_neighbour_credit(now_us);
        let mesh = &mut self.node.net.mesh;
        if credit > 0 && mesh.relay_room() > 1 {
            if let Some(r) = store.pop(now_us) {
                if !mesh.requeue_relay(r) {
                    store.push(now_us, r);
                }
            }
        }
    }

    /// The time beacon period (µs; 0 stops mesh time beacons).
    pub fn set_time_beacon_us(&mut self, us: i64) {
        self.cfg.time_beacon_us = us.max(0);
        self.next_time_us = OptUs::NONE;
    }

    /// A show epoch (set, or cleared) for this device (§6.3), from `by`: originate the next
    /// generation in mesh time if [`EPOCH_POLICY`] lets `by` start one; every member's beacons
    /// gossip it from then on. None: refused (the device keeps following the mesh's epoch).
    /// The one seam owner desk #79 decides.
    pub fn originate_epoch(&mut self, by: EpochSource, epoch_mesh_us: Option<i64>) -> Option<ShowEpoch> {
        // A mesh with an admin key (M7): only a grant's session, and the epoch goes out as
        // its signed TIME_BASE (members ignore any other). The console, too, needs one.
        let signed = !self.envelope_trust();
        let allowed = match (signed, EPOCH_POLICY, by) {
            (true, _, EpochSource::Connection(conn)) => self.signing_session(conn),
            (true, _, EpochSource::Console) => self.signing_conn().is_some(),
            (false, EpochPolicy::AnyMember, _) | (false, _, EpochSource::Console) => true,
            (false, EpochPolicy::GatewaySession, EpochSource::Connection(conn)) => self.gate.is_unlocked(conn),
        };
        if !allowed {
            self.epochs_refused += 1;
            return None;
        }
        let e = self.time.originate(epoch_mesh_us);
        self.epoch_announce = signed;
        Some(e)
    }

    /// Send the epoch this gateway originated as its session's signed `TIME_BASE`.
    /// A catch-up's show epoch, to `node` only, right before its scene: the member's clock
    /// is then on the mesh's when the scene's state lands. The epoch this gateway holds,
    /// whoever originated it (a member takes any epoch the admin session signs): the
    /// gateway that started it may be the fixture that just rebooted. Unicast, so a
    /// gateway holding an older epoch can't move the rest of the mesh back.
    pub fn announce_epoch_to(&mut self, now_us: i64, node: NodeId) {
        let (Some(conn), Some(e)) = (self.signing_conn(), self.time.epoch) else { return };
        if !self.node.net.mesh.can_send() {
            return;
        }
        let mut b = [0u8; ShowEpoch::LEN];
        let Some(n) = e.encode(&mut b) else { return };
        if self.send_admin(now_us, conn, Port::TimeBase, &b[..n], Some(&[node])).is_ok() {
            self.epochs_sent += 1;
        }
    }

    fn announce_epoch(&mut self, now_us: i64) {
        let (Some(conn), Some(e)) = (self.signing_conn(), self.time.epoch) else {
            self.epoch_announce = false;
            return;
        };
        if e.origin != self.me() {
            self.epoch_announce = false;
            return;
        }
        let mut b = [0u8; ShowEpoch::LEN];
        let Some(n) = e.encode(&mut b) else { return };
        match self.send_admin(now_us, conn, Port::TimeBase, &b[..n], None) {
            Ok(_) => {
                self.epochs_sent += 1;
                self.epoch_announce = false;
            }
            // No member confirmed yet: the next grant round tries again.
            Err(SendError::NoRecipients) => self.epoch_announce = false,
            Err(_) => {}
        }
    }

    /// The connection the wall-clock record goes out under: a signing session, or on a dev
    /// mesh with no admin key (envelope trust) any connection that opened the gateway.
    fn clock_conn(&self) -> Option<usize> {
        self.signing_conn().or_else(|| if self.envelope_trust() { (0..admin::MAX_CONNECTIONS).find(|&c| self.gate.is_unlocked(c)) } else { None })
    }

    /// The device's own wall clock (None: invalid) and zone, each pass (RTC PR-8). A gateway
    /// whose clock is set and not from the mesh originates the record from it.
    pub fn set_local_wall(&mut self, l: Option<LocalWall>, zone: Zone) {
        self.wall.set_local(l, zone);
    }

    /// [`crate::wallclock::WallMesh::follow_pick`], once mesh time is known.
    pub fn wall_follow_pick(&mut self, now_us: i64) {
        if self.time.synced() {
            self.wall.follow_pick(now_us, self.time.mesh_us(now_us), self.time.err_us);
        }
    }

    /// The wall clock in force here mapped onto the local clock: `(UTC − local µs, UTC − mesh
    /// µs, its error now µs)`. None without a record or before mesh time is synced.
    pub fn wall_map(&self, now_us: i64) -> Option<(i64, i64, i64)> {
        let r = self.wall.rec?;
        if !self.time.synced() {
            return None;
        }
        let err = self.wall.err_now(now_us, if self.wall.own { 0 } else { self.time.err_us })?;
        Some((r.wall_minus_mesh_us.saturating_add(self.time.clock.offset_us), r.wall_minus_mesh_us, err))
    }

    /// Send this gateway's wall clock as its session's `CLOCK` record when it is due
    /// ([`crate::wallclock`]).
    fn announce_wall(&mut self, now_us: i64) {
        if !self.time.synced() {
            return;
        }
        let Some(conn) = self.clock_conn() else { return };
        let Some(c) = self.wall.candidate(now_us, self.time.mesh_us(now_us), self.time.err_us) else { return };
        let to = self.gateway.as_ref().map_or(0, |g| g.roster().count().min(255)) as u8;
        if !self.wall.due(now_us, &c, to) {
            return;
        }
        let mut probe = c;
        probe.gen = self.wall.rec.map_or(0, |r| r.gen).wrapping_add(1);
        probe.origin = self.me();
        let mut b = [0u8; RECORD_MAX];
        let Some(n) = probe.encode(self.time.mesh_us(now_us), &mut b) else { return };
        #[cfg(feature = "host")]
        let n = if self.wall.v1 { n - crate::wallclock::LATER } else { n };
        match self.send_admin(now_us, conn, Port::Clock, &b[..n], None) {
            // No member confirmed yet: it is still this node's clock (its schedules map
            // through it); it goes out again once one is.
            Ok(_) | Err(SendError::NoRecipients) => {
                self.wall.sent(now_us, self.me(), c, to);
            }
            Err(_) => {}
        }
    }

    fn send_session(&mut self, to: NodeId, m: &SessionMsg, want_ack: bool) {
        let mut b = [0u8; 200];
        if let Some(n) = m.encode(&mut b) {
            self.node.net.send(to, Port::Freshness as u8, &b[..n], want_ack && to != BROADCAST);
        }
    }

    fn on_plain(&mut self, now_us: i64, h: &Header, body: &[u8], on: &mut dyn FnMut(Event<'_>)) {
        if body.first() == Some(&T_ADVERT) {
            if let Some(a) = Advert::decode(body) {
                if Some(h.mesh_id) == self.membership.mesh_id() {
                    self.note_neighbour(now_us, h.src, a.capacity, a.diameter, a.channel);
                }
                #[cfg(feature = "open_mode")]
                if self.membership.state.is_none() && !self.membership.discover {
                    match self.follower.on_advert(now_us, h, &a) {
                        FollowEvent::Started { mesh_id, open_key } => {
                            self.node.guard.set_guest(mesh_id, open_key);
                            on(Event::FollowStarted { mesh_id });
                        }
                        FollowEvent::Stopped => self.follow_stopped(on),
                        _ => {}
                    }
                    return;
                }
            }
        }
        let (out, note) = self.membership.on_plain(now_us, h, body, &self.dev, &mut self.plain_tx);
        if let Some(Out::Plain(n)) = out {
            self.send_plain_buf(n);
        }
        self.handle_note(now_us, note, on);
    }

    #[cfg(feature = "open_mode")]
    fn follow_stopped(&mut self, on: &mut dyn FnMut(Event<'_>)) {
        let id = self.node.guard.mesh_id;
        self.node.guard.set_none(id);
        on(Event::FollowStopped);
    }

    fn deliver(&mut self, now_us: i64, origin: NodeId, port: u8, payload: &[u8], store: &mut dyn BlobStore, on: &mut dyn FnMut(Event<'_>)) {
        // A session's Confirm releases the packet held for it (on_freshness): delivered
        // here in turn, never from inside the first delivery, so the stack is one
        // deliver_one deep whatever arrives (the stack-bound gate allows no recursion).
        let mut next = self.deliver_one(now_us, origin, port, payload, store, on);
        while let Some(h) = next {
            next = self.deliver_one(now_us, h.origin, h.port, &h.buf[..h.len], store, on);
        }
    }

    /// One packet of [`Self::deliver`]. Returns the held packet a Confirm released.
    fn deliver_one(&mut self, now_us: i64, origin: NodeId, port: u8, payload: &[u8], store: &mut dyn BlobStore, on: &mut dyn FnMut(Event<'_>)) -> Option<Held<P>> {
        #[cfg(feature = "open_mode")]
        let role = if self.node.guard.domain() == Domain::Guest { Role::Guest } else { Role::Member };
        #[cfg(not(feature = "open_mode"))]
        let role = Role::Member;
        let ctx = RouteCtx {
            mesh_id: self.node.guard.mesh_id,
            me: self.me(),
            role,
            groups: self.membership.groups(),
            mesh_time_s: self.mesh_s(now_us),
            envelope_trust: self.envelope_trust(),
        };
        let r = self.router.route(&ctx, &mut self.sessions, origin, port, payload);
        let Inbound { origin, port, body, admin, cmd } = match r {
            Ok(i) => i,
            Err(RouteReject::Held { session }) => {
                // Hold it (the newest wins) and ask the gateway for the grant if we lack it.
                if payload.len() <= P {
                    let mut buf = [0u8; P];
                    buf[..payload.len()].copy_from_slice(payload);
                    self.held = Some(Held { origin, port, len: payload.len(), buf });
                }
                if self.sessions.get(session).is_none() {
                    self.send_session(origin, &SessionMsg::Request { session, node: self.me() }, false);
                }
                return None;
            }
            Err(_) => return None,
        };
        // Sealed by a member: it is not "nearby, can join" any more, and what was heard of it
        // before it joined (its hello's nonce) dies with that life: a lamp that leaves
        // restarts its discovery with fresh nonces, and an invite naming an old one is stale.
        self.nearby.forget(origin);
        self.gw_nearby.forget(origin);
        if matches!(port, Port::Control | Port::Scene | Port::Visitor) {
            self.driven_us = OptUs::some(now_us);
        }
        match port {
            Port::Freshness => return self.on_freshness(now_us, origin, body, on),
            Port::Bulk => {
                if let Some(d) = self.blobs.on_packet(now_us, origin, body, store) {
                    self.on_blob_done(d, on);
                }
            }
            Port::Scene if admin => {
                // The admin session's scene (M6): authoritative; one at a time, the newest.
                let msg = SceneMsg::decode(body).map(|m| SceneMsg { flags: m.flags & !SceneMsg::VISITOR, ..m });
                // A copy of the one this member works on, or has applied: its answer, which
                // repeats by itself, was lost. (A finished fetch is answered again; catch-ups
                // use one op id for all.)
                if self.scene.is_some_and(|p| p.origin == origin && Some(p.msg) == msg && p.msg.flags & SceneMsg::CATCH_UP == 0 && (!p.done || p.msg.flags & SceneMsg::APPLY != 0)) {
                    return None;
                }
                if let Some(c) = cmd {
                    // An effect share takes the decks: older relayed uniforms mean nothing now.
                    self.late.note_scene(c.session, c.seq);
                }
                if let Some(msg) = msg {
                    if msg.targets.includes(self.me(), &self.membership.groups()) {
                        if msg.flags & SceneMsg::APPLY == 0 && msg.apply_at != 0 && msg.n > 0 {
                            // (Noted now: a slow fetch is still going when the second phase
                            // replaces this one.)
                            self.share_at = (hash_tag(&msg.blobs[0].0), msg.apply_at);
                        }
                        self.scenes_in += 1;
                        self.scene = Some(PendingScene { origin, msg, done: false });
                    }
                }
            }
            Port::Membership => {
                if let Some(c) = MemberCommand::decode(body) {
                    if let MemberCommand::SetMode { .. } | MemberCommand::Invite(_) = c {
                        // Admin-only (§7.3a): a session the admin key itself granted, never a
                        // delegate's (share links). Envelope trust (a dev mesh) has neither.
                        let delegated = admin && admin::Command::parse(payload).is_none_or(|sc| self.sessions.get(sc.session).is_none_or(|s| s.by.is_some()));
                        if delegated {
                            self.mode_refused += 1;
                            return None;
                        }
                    }
                    if let MemberCommand::Eject { node, key_hash } = c {
                        // Only an authenticated command reaches here (admin session, or
                        // envelope trust on a dev mesh); it names this device by id and key.
                        if node == self.me() && key_hash == self.key_hash() {
                            self.leave();
                            on(Event::Ejected);
                        }
                        return None;
                    }
                    let note = self.membership.on_command(now_us, &c);
                    self.carry(now_us, &c);
                    self.handle_note(now_us, note, on);
                }
            }
            Port::TimeBase if admin => {
                // The admin session's show epoch (M7, desk #79): authoritative.
                if let Some(e) = ShowEpoch::decode(body) {
                    self.epochs_signed += 1;
                    if let Some(e) = self.time.authorise(e) {
                        on(Event::ShowEpoch(e));
                    }
                }
            }
            // The wall clock (RTC PR-8). Admin-class: signed, or envelope trust on a dev mesh
            // (the router refuses envelope framing on a mesh that holds an admin key).
            Port::Clock => match WallRecord::decode(body) {
                Some((r, sent_ms)) => {
                    #[cfg(feature = "host")]
                    let (r, sent_ms) = if self.wall.v1 { (WallRecord { time: Default::default(), place: Default::default(), ..r }, None) } else { (r, sent_ms) };
                    let r = if self.wall.late(now_us, &r, sent_ms) {
                        None
                    } else if self.time.shared() { self.wall.to_ours(self.time.mesh_us(now_us), self.time.gap_us(), r, sent_ms) } else { Some(r) };
                    if let Some(r) = r {
                        if self.wall.take(now_us, self.me(), r) {
                            self.wall.stamped(sent_ms);
                            on(Event::WallClock { gen: r.gen, origin: r.origin });
                        }
                    }
                }
                None => self.wall.stats.bad += 1,
            },
            // A member knows a later decision of the user than this gateway sent.
            Port::Status if body.first() == Some(&T_CLOCK_TELL) => {
                #[cfg(feature = "host")]
                if self.wall.v1 {
                    return None;
                }
                if let (Some((r, sent_ms)), true) = (WallRecord::decode(&body[1..]), self.clock_conn().is_some()) {
                    let r = if self.time.shared() { self.wall.to_ours(self.time.mesh_us(now_us), self.time.gap_us(), r, sent_ms) } else { Some(r) };
                    if let Some(r) = r.filter(|r| self.wall.knows_less(r)) {
                        if self.wall.take(now_us, self.me(), r) {
                            on(Event::WallClock { gen: r.gen, origin: r.origin });
                        }
                    }
                }
            }
            Port::Status if body.first() == Some(&T_PROBE) => {}
            Port::Status if body.first() == Some(&T_NEARBY_ASK) => {
                if let Some(a) = NearbyAsk::decode(body) {
                    let jitter = (self.rng.u32() % 2_000_000) as i64;
                    self.reporter.on_ask(now_us, &a, jitter);
                }
            }
            Port::Status if body.first() == Some(&T_NEARBY) => {
                if let Some(r) = NearbyReport::decode(body) {
                    self.reporter.overheard(&r, &self.nearby);
                    if now_us < self.gw_nearby.watch_until_us {
                        for e in r.entries() {
                            self.gw_nearby.merge(now_us, origin, *e);
                        }
                    }
                }
            }
            Port::Status if body.first() == Some(&T_PENDING_JOIN) => {
                if let Some(p) = PendingJoin::decode(body) {
                    let note = self.membership.on_pending(&p);
                    self.handle_note(now_us, note, on);
                }
            }
            Port::Status if body.first() == Some(&gateway::T_LEAVING) => {
                // A member going off the air (an update, a planned restart): stop waiting for
                // it, here and on the radio, until it is heard again (ctrldrop C11).
                self.fanout.leaving(now_us, origin);
                self.node.backhaul.peer_away(now_us, origin);
            }
            Port::Status if body.first() == Some(&T_STATUS) => {
                if let Some(st) = StatusMsg::decode(body) {
                    self.fanout.on_status(now_us, origin, st);
                    self.fanout.note_hops(origin, self.rx_hops.saturating_add(1));

                }
            }
            Port::Status if body.first() == Some(&T_CAPS) => {
                if let Some(c) = CapsMsg::decode(body) {
                    self.fanout.on_caps(now_us, origin, c);
                    if let Some(l) = body.get(CapsMsg::MAX_LEN..).and_then(LookMsg::decode) {
                        self.on_look(now_us, origin, &l);
                    }
                }
            }
            Port::Status if body.first() == Some(&T_CLOCK_STATUS) => {
                if let Some(c) = ClockStatus::decode(body) {
                    self.fanout.on_clock(now_us, origin, c);
                    self.wall.heard(origin, &c);
                }
            }
            Port::Status if body.first() == Some(&T_TOPO) => {
                if let Some(t) = TopoMsg::decode(body) {
                    self.fanout.on_topo(now_us, origin, &t);
                    self.fanout.note_hops(origin, self.rx_hops.saturating_add(1));
                }
            }
            Port::Reply if body.first() == Some(&gateway::T_REPLY) => {
                if let Some(r) = ReplyMsg::decode(body) {
                    self.fanout.on_reply(now_us, origin, &r);
                }
            }
            Port::Control => {
                if let Some((mut header, inner)) = ControlHeader::decode(body) {
                    self.fanout.touch(now_us, origin);
                    // VISITOR is the receiver's verdict on the port, never the sender's flag.
                    header.flags &= !ControlHeader::VISITOR;
                    if cmd.is_none_or(|c| !c.late) {
                        // Another gateway's: a copy of this one's older value must not undo it.
                        self.again.replaced_by(body);
                    }
                    // A control older than one already applied (flooded, it came the long way
                    // round): only what nothing newer superseded (ctrldrop C12).
                    let inner = match cmd {
                        Some(c) if c.late => match self.late.late(c.session, c.seq, inner) {
                            crate::late::Late::Apply => inner,
                            crate::late::Late::Stripped(n) => &self.late.buf[..n],
                            crate::late::Late::Refuse => return None,
                        },
                        Some(c) => {
                            self.late.note(c.session, c.seq, inner);
                            inner
                        }
                        None => inner,
                    };
                    on(Event::Control { origin, header, inner });
                }
            }
            // Kiosk visitor play (D-720): the device checks its own kiosk before acting on it.
            Port::Visitor => self.on_visitor(now_us, origin, body, on),
            // Device-log reads: the member's side (read-only list, its rate cap) and the
            // gateway's (only the answer to the read in flight).
            Port::DevLog => {
                if let Some((req_id, inner)) = devlog::decode_request(body) {
                    if gateway::read_arm(inner).is_err() {
                        self.devlog_refused += 1;
                    } else if self.devlog_member.allow(now_us) {
                        on(Event::DevLogRequest { origin, req_id, inner });
                    }
                } else if let Some((req_id, msg)) = devlog::decode_answer(body) {
                    if let Some(read) = self.devlog.on_answer(origin, req_id) {
                        on(Event::DevLogAnswer { read, msg });
                    }
                }
            }
            _ => on(Event::Packet { origin, port, body, admin }),
        }
        None
    }

    fn on_freshness(&mut self, now_us: i64, origin: NodeId, body: &[u8], on: &mut dyn FnMut(Event<'_>)) -> Option<Held<P>> {
        let me = self.me();
        let mesh_id = self.node.guard.mesh_id;
        if let Some(m) = SessionMsg::decode(body) {
            match m {
                SessionMsg::Grant(g) => {
                    if g.gateway == me {
                        return None;
                    }
                    if !self.sessions.knows_signer(&g) {
                        // A delegate's grant: its certificate first. Being verified now, or
                        // ask the gateway for it (it sends the certificate, then the grant).
                        let pending = self.pending_deleg.is_some_and(|d| g.by == Some(d.hash()));
                        if pending {
                            self.pending_grant = Some(g);
                        } else {
                            self.send_session(g.gateway, &SessionMsg::Request { session: g.session, node: me }, false);
                        }
                        return None;
                    }
                    if self.sessions.needs_crypto(&g) {
                        // A new session or a renewal: verify off this path (run_crypto).
                        self.pending_grant = Some(g);
                        return None;
                    }
                    let admin_key = self.membership.admin_key().copied();
                    let revoked = self.membership.revoked();
                    if let Ok(Some(ack)) = self.sessions.on_grant(now_us, self.mesh_s(now_us), &g, admin_key.as_ref(), &revoked, mesh_id, me, &self.dev, &mut self.rng) {
                        self.send_session(g.gateway, &ack, false);
                    }
                }
                SessionMsg::Delegation(d) => {
                    if self.sessions.delegation_needs_crypto(&d) {
                        self.pending_deleg = Some(d);
                    }
                }
                SessionMsg::Ack { .. } => {
                    // The Ack's MAC needs an ECDH with the member's key: queue it for
                    // run_crypto (a member whose Ack is dropped here re-acks).
                    if self.gateway.is_some() {
                        if let Some(slot) = self.pending_acks.iter_mut().find(|a| a.is_none()) {
                            *slot = Some(m);
                        }
                    }
                }
                SessionMsg::Confirm { session, .. } => {
                    if let Some((gw, ctr)) = self.sessions.on_confirm(origin, &m, me) {
                        // The gateway's counter, vouched for by its device key: this also
                        // re-syncs its per-hop replay state (undoing any insider's inflation).
                        self.node.guard.sync_source(now_us, gw, ctr);
                        on(Event::SessionSynced { session, gateway: gw });
                        // The packet held for this session goes next: returned to
                        // deliver's loop, not delivered from here (no recursion).
                        return self.held.take();
                    }
                }
                SessionMsg::Request { session, .. } => {
                    if self.gateway.as_ref().is_some_and(|g| g.grant.session == session) {
                        self.send_grant(BROADCAST);
                    }
                }
            }
            return None;
        }
        if let Some(m) = RekeyMsg::decode(body) {
            if let RekeyMsg::Ack { .. } = m {
                if let (Some(rk), Some(gs)) = (self.rekeyer.as_mut(), self.gateway.as_ref()) {
                    rk.on_ack(now_us, &m, gs);
                }
                return None;
            }
            let admin_key = self.membership.admin_key().copied();
            let (keys, ack) = self.rekey_member.on_msg(&m, origin, me, mesh_id, &self.sessions, admin_key.as_ref());
            if let Some(k) = keys {
                self.install(now_us, &k, on);
            }
            if let Some(a) = ack {
                let mut b = [0u8; 32];
                if let Some(n) = a.encode(&mut b) {
                    self.node.net.send(origin, Port::Freshness as u8, &b[..n], false);
                }
            }
        }
        None
    }

    /// New keys from a rotation: persisted at once, accepted on receive at once, used to
    /// send only at the switch (§7.6).
    fn install(&mut self, _now_us: i64, k: &NewKeys, on: &mut dyn FnMut(Event<'_>)) {
        self.membership.install_rekey(k);
        if let Some(s) = self.membership.state {
            self.node.guard.stage_next(s.mesh_id, k.epoch, &k.mesh_key);
            self.installed = Some((s.mesh_id, k.epoch, k.mesh_key));
        }
        // Delegates now on the revocation list: their certificates and sessions go, here
        // and, if this gateway signs for one, its gateway session and unlocked connections.
        let revoked = self.membership.revoked();
        self.sessions.drop_revoked(&revoked);
        if let Some(gs) = self.gateway.as_ref().filter(|gs| gs.grant.by.is_some_and(|h| revoked.contains(&h))) {
            let session = gs.grant.session;
            self.gate.drop_session(session);
            self.gateway = None;
            self.next_grant_us = OptUs::NONE;
        }
        on(Event::Rekeyed { epoch: k.epoch });
    }

    /// Session crypto waiting (a grant to verify, Acks to check).
    pub fn crypto_pending(&self) -> bool {
        self.pending_invite.is_some() || self.pending_grant.is_some() || self.pending_deleg.is_some() || self.pending_acks.iter().any(|a| a.is_some())
    }

    /// Run one session crypto job (an ECDSA verify plus an ECDH, or one ECDH). Firmware
    /// calls this from a low-priority task, never from the render path: it costs
    /// milliseconds on a C6 (estimated; measured in M3a) and only happens at unlock, on a
    /// gateway switch, at grant renewal and when a member (re)joins a session — never per
    /// command (design §7.9). Returns whether it did anything.
    pub fn run_crypto(&mut self, now_us: i64) -> bool {
        let me = self.me();
        let mesh_id = self.node.guard.mesh_id;
        if let Some(inv) = self.pending_invite.take() {
            self.crypto_jobs += 1;
            self.accept_invite(now_us, &inv);
            return true;
        }
        if let Some(d) = self.pending_deleg.take() {
            self.crypto_jobs += 1;
            let admin_key = self.membership.admin_key().copied();
            let revoked = self.membership.revoked();
            self.sessions.on_delegation(&d, admin_key.as_ref(), mesh_id, self.mesh_s(now_us), &revoked);
            return true;
        }
        if let Some(g) = self.pending_grant.take() {
            self.crypto_jobs += 1;
            let admin_key = self.membership.admin_key().copied();
            let revoked = self.membership.revoked();
            match self.sessions.on_grant(now_us, self.mesh_s(now_us), &g, admin_key.as_ref(), &revoked, mesh_id, me, &self.dev, &mut self.rng) {
                Ok(Some(ack)) => self.send_session(g.gateway, &ack, false),
                // Its certificate was refused or never came: ask again.
                Err(GrantReject::UnknownDelegate) => self.send_session(g.gateway, &SessionMsg::Request { session: g.session, node: me }, false),
                _ => {}
            }
            return true;
        }
        if let Some(m) = self.pending_acks.iter_mut().find_map(|a| a.take()) {
            self.crypto_jobs += 1;
            let counter = self.node.guard.current_counter();
            if let Some(gs) = self.gateway.as_mut() {
                if let Some((to, conf)) = gs.on_ack(&m, &self.dev, mesh_id, me, counter) {
                    self.send_session(to, &conf, false);
                    for i in self.inviting.iter_mut().flatten().filter(|i| i.target == to) {
                        i.old_entry = false;
                    }
                    // A member synced after the look changed (it joined, or rebooted): it
                    // gets the current scene (M6).
                    let (n, g, at) = self.catchup_last;
                    let repeat = at.get().is_some_and(|at| n == to && g == self.scene_gen && now_us - at < CATCHUP_REPEAT_US);
                    if self.scene_gen != 0 && !repeat {
                        self.queue_catch_up(to);
                    }
                }
            }
            return true;
        }
        false
    }

    // ---- Gateway side (any fixture an app or bridge is connected to, §8.2) ----

    /// `mesh_unlock{grant}` on connection `conn` (§7.9): the app signed a grant for this
    /// gateway. The grant is broadcast; members ack, and are commanded once confirmed.
    ///
    /// A grant a delegate signed comes with its certificate (`delegation`), which this
    /// gateway then sends ahead of every broadcast of the grant.
    pub fn unlock(&mut self, now_us: i64, conn: usize, grant: &Grant, delegation: Option<&Delegation>) -> Result<(), UnlockError> {
        let mesh_id = self.membership.mesh_id().unwrap_or(0);
        let admin_key = self.membership.admin_key().copied();
        let revoked = self.membership.revoked();
        let my_key = self.dev.public_key();
        self.gate.unlock(now_us, self.mesh_s(now_us), conn, grant, delegation, admin_key.as_ref(), &revoked, mesh_id, self.me(), &my_key)?;
        let delegation = grant.by.and(delegation.copied());
        match self.gateway.as_mut() {
            // A renewal keeps the roster and its pairwise keys; members verify the new expiry.
            Some(gs) if gs.grant.session == grant.session => {
                if gs.renew(*grant, delegation) {
                    self.next_grant_us = OptUs::some(now_us);
                }
            }
            _ => {
                self.gateway = Some(GatewaySession::new(*grant, delegation));
                self.next_grant_us = OptUs::some(now_us);
            }
        }
        Ok(())
    }

    /// Send the gateway session's grant, its delegate's certificate first.
    fn send_grant(&mut self, to: NodeId) {
        let Some((g, d)) = self.gateway.as_ref().map(|gs| (gs.grant, gs.delegation)) else { return };
        if let Some(d) = d {
            self.send_session(to, &SessionMsg::Delegation(d), false);
        }
        self.send_session(to, &SessionMsg::Grant(g), false);
    }

    /// Originate an admin-class packet for an unlocked connection: MAC'd for each recipient
    /// in the session roster (all of it, or `only`), split over as many packets as needed.
    /// `MEMBERSHIP` commands also apply here. Returns the number of packets sent.
    pub fn send_admin(&mut self, now_us: i64, conn: usize, port: Port, body: &[u8], only: Option<&[NodeId]>) -> Result<usize, SendError> {
        // Commands own the air: no device-log read for a while (sent or refused for room).
        self.devlog.note_control(now_us);
        let session = self.gate.session(conn).ok_or(SendError::Locked)?;
        if !self.membership.is_member() {
            return Err(SendError::NotMember);
        }
        if port == Port::Membership && (body.first() == Some(&crate::msg::T_SET_MODE) || body.first() == Some(&crate::invite::T_INVITE_CMD)) {
            // Admin-only (§7.3a): the admin key's own session, never a delegate's (members
            // refuse one anyway). Envelope trust (a dev mesh, no admin key) has no delegates.
            if session != SESSION_ENVELOPE && self.gateway.as_ref().is_none_or(|g| g.grant.session != session || g.grant.by.is_some()) {
                return Err(SendError::AdminOnly);
            }
        }
        if session == SESSION_ENVELOPE {
            // Envelope trust (a dev closed mesh): one packet, no per-receiver MACs; targets
            // are in the control header. Refused here if an admin key appeared since.
            if !self.envelope_trust() {
                return Err(SendError::Locked);
            }
            let seq = self.node.guard.next_sequence().ok_or(SendError::Counter)?;
            let mut buf = [0u8; 256];
            let len = admin::seal_command(self.node.guard.mesh_id, SESSION_ENVELOPE, seq, port as u8, body, &[], &mut buf).ok_or(SendError::TooBig)?;
            if len > self.node.max_payload() {
                return Err(SendError::TooBig);
            }
            self.node.net.send(BROADCAST, port as u8, &buf[..len], false).ok_or(SendError::QueueFull)?;
            if port == Port::Membership {
                if let Some(c) = MemberCommand::decode(body) {
                    self.membership.on_command(now_us, &c);
                    self.carry(now_us, &c);
                }
            }
            return Ok(1);
        }
        let gs = self.gateway.as_ref().filter(|g| g.grant.session == session).ok_or(SendError::Locked)?;
        let mut rec = [(0u16, [0u8; 16]); R];
        let mut n = 0;
        for e in gs.roster().filter(|e| only.is_none_or(|o| o.contains(&e.node))) {
            rec[n] = (e.node, e.key);
            n += 1;
        }
        if n == 0 {
            // No other member online: a membership command (admit, eject, block, groups) is
            // still the gateway's own to apply, so a lone gateway can admit the fixture
            // waiting to join (D-519 bench). Anything else has nobody to reach.
            if port == Port::Membership {
                if let Some(c) = MemberCommand::decode(body) {
                    self.membership.on_command(now_us, &c);
                    self.carry(now_us, &c);
                    return Ok(0);
                }
            }
            return Err(SendError::NoRecipients);
        }
        let per = admin::recipients_per_packet(self.node.max_payload(), body.len());
        if per == 0 {
            return Err(SendError::TooBig);
        }
        let mesh_id = self.node.guard.mesh_id;
        let mut packets = 0;
        if self.keep_for.is_some() && n <= per && admin::COMMAND_HEADER + n * admin::ENTRY_LEN + body.len() <= RESEND_BYTES {
            // (Before this command has its sequence: a copy sealed anew takes one as well, and a
            // lamp refuses what is older than the last it took.)
            self.resend_displaced(now_us);
        }
        for chunk in rec[..n].chunks(per) {
            let seq = self.node.guard.next_sequence().ok_or(SendError::Counter)?;
            let mut buf = [0u8; 256];
            let len = admin::seal_command(mesh_id, session, seq, port as u8, body, chunk, &mut buf).ok_or(SendError::TooBig)?;
            self.node.net.send(BROADCAST, port as u8, &buf[..len], false).ok_or(SendError::QueueFull)?;
            packets += 1;
            if packets == 1 && n <= per {
                if let Some((conn, op_id)) = self.keep_for {
                    if len <= RESEND_BYTES {
                        self.keep_resend(now_us, conn, op_id, port as u8, &buf[..len]);
                    }
                } else if port == Port::Control {
                    self.keep_again(now_us, session, seq, body);
                }
            }
        }
        if port == Port::Membership {
            if let Some(c) = MemberCommand::decode(body) {
                self.membership.on_command(now_us, &c);
                self.carry(now_us, &c);
            }
        }
        Ok(packets)
    }

    /// Keep a control nobody answers (a slider's move, an agent's stream) to say again, if this
    /// group is out of touch with its router: a lamp on a look has missed it. A newer value of the
    /// same control takes its place; it goes out once none came for [`AGAIN_AFTER_US`]. The same
    /// sequence, so a lamp that has it refuses it, and what is newer there stays ([`crate::late`]).
    fn keep_again(&mut self, now_us: i64, session: u32, seq: u64, body: &[u8]) {
        let looking = !self.on_router && self.membership.state.is_some_and(|s| s.knows_router) && self.camp.contact_age(now_us, false) == crate::camp::NO_CONTACT;
        if !(looking || now_us < self.again.after_us) || body.len() > AGAIN_BYTES {
            return;
        }
        if self.again.session != session {
            (self.again.session, self.again.n) = (session, 0);
        }
        self.again.replaced_by(body);
        while !self.again.room(body.len()) {
            // The oldest makes room: its copy goes now.
            self.say(0);
            self.again.remove(0);
        }
        self.again.push(self.again.after_us.max(now_us + AGAIN_AFTER_US), seq, body);
    }

    /// Say kept control `i` again. False: no room in the outbox.
    fn say(&mut self, i: usize) -> bool {
        let (session, seq, body) = (self.again.session, self.again.seq[i], self.again.body(i));
        let Some(gs) = self.gateway.as_ref().filter(|g| g.grant.session == session) else { return true };
        let only = ControlHeader::decode(body).map(|(h, _)| h.targets);
        let mut rec = [(0u16, [0u8; 16]); R];
        let mut n = 0;
        for e in gs.roster().filter(|e| !matches!(only, Some(Targets::Nodes { ids, n }) if !ids[..n as usize].contains(&e.node))) {
            rec[n] = (e.node, e.key);
            n += 1;
        }
        if n == 0 || n > admin::recipients_per_packet(self.node.max_payload(), body.len()) {
            return true;
        }
        let mut buf = [0u8; 256];
        let Some(len) = admin::seal_command(self.node.guard.mesh_id, session, seq, Port::Control as u8, body, &rec[..n], &mut buf) else { return true };
        let sent = self.node.net.send(BROADCAST, Port::Control as u8, &buf[..len], false).is_some();
        self.said_again += u32::from(sent);
        sent
    }

    /// Say the kept controls that are due, one a pass.
    fn say_again(&mut self, now_us: i64) {
        if self.camp.looking() {
            return;
        }
        // (No room in the outbox: the next pass tries again.)
        let Some(i) = (0..self.again.n as usize).find(|&i| now_us >= self.again.due_us[i]) else { return };
        if self.say(i) {
            self.again.left[i] -= 1;
            self.again.due_us[i] = now_us + AGAIN_AFTER_US;
            if self.again.left[i] == 0 {
                self.again.remove(i);
            }
        }
    }

    /// Before the next awaited command takes the kept one's place: if a member still hasn't
    /// answered that one, not even after its first copy, it goes out once more, ahead of the new
    /// one. A lamp on a look ([`crate::camp::LOOK_US`]) missed both, and is back by now if the
    /// commands come once a second. (One sent less than [`RESEND_US`] ago isn't overdue.)
    fn resend_displaced(&mut self, now_us: i64) {
        // Up to two copies ([`MeshStack::resend_copies`]), and room left for the new command.
        if self.node.net.mesh.outbox_free() < 3 || self.resend.iter().any(|r| r.is_none()) {
            return;
        }
        let Some(r) = self.resend.iter().flatten().min_by_key(|r| r.due_us).copied() else { return };
        let in_time = |deadline| now_us + RESEND_US / 2 < deadline; // (as in `resend_due`)
        let overdue = r.left < RESEND_TRIES && self.fanout.still_waiting(r.conn, r.op_id).is_some_and(|(n, d)| n > 0 && in_time(d));
        if overdue && self.resend_copies(now_us, &r).0 == Some(true) {
            self.fanout.stats.resent += 1;
        }
    }

    /// Keep an awaited command to send again ([`RESEND_US`]): a free slot, else the oldest.
    fn keep_resend(&mut self, now_us: i64, conn: usize, op_id: u32, port: u8, bytes: &[u8]) {
        let i = self.resend.iter().position(|r| r.is_none()).unwrap_or_else(|| (0..RESENDS).min_by_key(|&i| self.resend[i].map_or(i64::MIN, |r| r.due_us)).unwrap_or(0));
        let mut r = Resend { conn, op_id, port, due_us: now_us + RESEND_US, left: RESEND_TRIES, len: bytes.len() as u16, buf: [0; RESEND_BYTES], late_seq: 0, late: [0; RESEND_LATE], late_n: 0 };
        r.buf[..bytes.len()].copy_from_slice(bytes);
        self.resend[i] = Some(r);
    }

    /// Keep an awaited control nobody could get yet (an empty roster): sealed for no recipient,
    /// so [`MeshStack::resend_due`] sends it whole once waiting members are in the roster. One
    /// too big to keep is not sent at all: its operation reports the members missing.
    fn keep_unsent(&mut self, now_us: i64, conn: usize, h: &ControlHeader, inner: &[u8]) -> Result<(), SendError> {
        let session = self.gate.session(conn).ok_or(SendError::Locked)?;
        let mut b = [0u8; 256];
        let n = h.encode(inner, &mut b).ok_or(SendError::TooBig)?;
        let mut buf = [0u8; RESEND_BYTES];
        if let Some(len) = admin::seal_command(self.node.guard.mesh_id, session, 0, Port::Control as u8, &b[..n], &[], &mut buf) {
            self.keep_resend(now_us, conn, h.op_id, Port::Control as u8, &buf[..len]);
        }
        Ok(())
    }

    /// Send a control kept by [`MeshStack::keep_unsent`] to the members it waits for that are in
    /// the roster now, sealed as a first send (any number of them); from then on it is kept as
    /// any other. False: none is there yet, or there is no room; try again shortly.
    fn send_unsent(&mut self, now_us: i64, r: &Resend) -> bool {
        let Some(cmd) = admin::Command::parse(&r.buf[..r.len as usize]) else { return false };
        let mut wait = [0 as NodeId; R];
        let nw = self.fanout.waiting_nodes(r.conn, r.op_id, &mut wait);
        self.keep_for = Some((r.conn, r.op_id));
        let sent = self.send_admin(now_us, r.conn, Port::Control, cmd.body, Some(&wait[..nw]));
        self.keep_for = None;
        if sent.is_err() {
            self.prompt_grant(now_us);
        }
        sent.is_ok()
    }

    /// Send the kept commands that are due again while their operation still waits for a
    /// member; forget those whose operation finished, ran out of tries or of time.
    fn resend_due(&mut self, now_us: i64) {
        for i in 0..RESENDS {
            let Some(r) = self.resend[i].as_mut() else { continue };
            let deadline = match self.fanout.still_waiting(r.conn, r.op_id) {
                Some((waiting, d)) if waiting > 0 => d,
                _ => {
                    self.resend[i] = None;
                    continue;
                }
            };
            if now_us < r.due_us {
                continue;
            }
            // A copy that could not arrive and be answered before the deadline is airtime spent
            // for nothing.
            if now_us + RESEND_US / 2 >= deadline {
                self.resend[i] = None;
                continue;
            }
            let r = *r;
            if admin::Command::parse(&r.buf[..r.len as usize]).is_some_and(|c| c.recipients().next().is_none()) {
                // Sent: kept anew by the send, or (more than one packet) not kept at all.
                self.resend[i] = None;
                if !self.send_unsent(now_us, &r) {
                    self.resend[i] = Some(Resend { due_us: now_us + RESEND_US / 8, ..r });
                }
                continue;
            }
            let (sent, late) = self.resend_copies(now_us, &r);
            let Some(slot) = self.resend[i].as_mut() else { continue };
            if let Some((seq, ids, n)) = late {
                (slot.late_seq, slot.late, slot.late_n) = (seq, ids, n);
            }
            let r = slot;
            match sent {
                Some(true) => {
                    self.fanout.stats.resent += 1;
                    r.left -= 1;
                    r.due_us = now_us + 2 * RESEND_US;
                    if r.left == 0 {
                        self.resend[i] = None;
                    }
                }
                Some(false) => {
                    // No outbox room now: try again shortly (counted once per refusal).
                    self.fanout.stats.resend_dropped += 1;
                    r.due_us = now_us + RESEND_US / 8;
                }
                // Only members the roster does not hold yet wait (their handshake is running):
                // look again shortly.
                None => r.due_us = now_us + RESEND_US / 8,
            }
        }
    }

    /// Send kept command `r` again: the same bytes if a member it was sealed for still waits,
    /// and a copy sealed for the waiting members it had no entry for that are in the roster now
    /// (their sequence fixed at the first such copy). Whether anything went out (None: nothing
    /// to send yet; Some(false): the outbox refused it), and the late members' sequence and ids
    /// if this call fixed them.
    #[allow(clippy::type_complexity)]
    fn resend_copies(&mut self, now_us: i64, r: &Resend) -> (Option<bool>, Option<(u64, [NodeId; RESEND_LATE], u8)>) {
        let Some(cmd) = admin::Command::parse(&r.buf[..r.len as usize]) else { return (None, None) };
        let mut wait = [0 as NodeId; R];
        let nw = self.fanout.waiting_nodes(r.conn, r.op_id, &mut wait);
        let wait = &wait[..nw];
        let mut sent = None;
        if wait.iter().any(|&w| cmd.recipients().any(|x| x == w)) {
            sent = Some(self.node.net.send(BROADCAST, r.port, &r.buf[..r.len as usize], false).is_some());
        }
        let (mut seq, mut ids, mut n, mut fixed) = (r.late_seq, r.late, r.late_n as usize, None);
        let missing = |w: &NodeId| !cmd.recipients().any(|x| x == *w);
        if n == 0 && wait.iter().any(missing) {
            // Fix the late set now: the waiting members with no entry that the roster holds.
            let Some(gs) = self.gateway.as_ref().filter(|g| g.grant.session == cmd.session) else { return (sent, None) };
            for &w in wait.iter().filter(|w| missing(w)) {
                if n < RESEND_LATE && gs.entry(w).is_some() {
                    ids[n] = w;
                    n += 1;
                }
            }
            if wait.iter().filter(|w| missing(w)).any(|&w| gs.entry(w).is_none()) {
                self.prompt_grant(now_us);
            }
            if n > 0 {
                let Some(s) = self.node.guard.next_sequence() else { return (sent, None) };
                seq = s;
                fixed = Some((seq, ids, n as u8));
            }
        }
        if n > 0 && ids[..n].iter().any(|&l| wait.contains(&l)) {
            let Some(gs) = self.gateway.as_ref().filter(|g| g.grant.session == cmd.session) else { return (sent, fixed) };
            let mut rec = [(0u16, [0u8; 16]); RESEND_LATE];
            let mut k = 0;
            for &l in &ids[..n] {
                if let Some(e) = gs.entry(l) {
                    rec[k] = (l, e.key);
                    k += 1;
                }
            }
            let mut buf = [0u8; 256];
            if let Some(len) = admin::seal_command(self.node.guard.mesh_id, cmd.session, seq, r.port, cmd.body, &rec[..k], &mut buf).filter(|&l| l <= self.node.max_payload()) {
                let ok = self.node.net.send(BROADCAST, r.port, &buf[..len], false).is_some();
                self.fanout.stats.resealed += ok as u32;
                sent = Some(ok || sent == Some(true));
            }
        }
        (sent, fixed)
    }

    /// Offer the gateway's grant now (a member it waits for has no roster entry), unless one
    /// went out less than [`GRANT_PROMPT_US`] ago.
    fn prompt_grant(&mut self, now_us: i64) {
        if let Some(next) = self.next_grant_us.get() {
            if next - now_us <= GRANT_EVERY_US - GRANT_PROMPT_US {
                self.next_grant_us = OptUs::some(now_us);
            }
        }
    }

    /// Kiosk visitor play (D-720) from this gateway: `kind ‖ body` on the `VISITOR` port to
    /// every member (each checks its targets, its own kiosk and the visitor arm list). No
    /// admin session: the visitor's guest pass was checked by this device's kiosk.
    pub fn send_visitor(&mut self, kind: u8, body: &[u8]) -> Result<usize, SendError> {
        let mut b = [0u8; 1 + SceneMsg::MAX_LEN + 192];
        let n = body.len();
        *b.first_mut().ok_or(SendError::TooBig)? = kind;
        b.get_mut(1..1 + n).ok_or(SendError::TooBig)?.copy_from_slice(body);
        self.send(BROADCAST, Port::Visitor, &b[..1 + n], false)?;
        self.visitor_out += 1;
        Ok(1)
    }

    /// Kiosk visitor control (D-720): `inner` to `targets` on the `VISITOR` port, collecting
    /// the answers for `timeout_us` when `want_reply` (as [`MeshStack::send_control_collect`]).
    #[allow(clippy::too_many_arguments)]
    pub fn send_visitor_control(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, inner: &[u8], want_reply: (bool, u8, i64)) -> Result<usize, SendError> {
        let (want, arm, timeout_us) = want_reply;
        self.devlog.note_control(now_us);
        let h = ControlHeader { op_id, flags: if want { ControlHeader::WANT_REPLY } else { 0 }, targets };
        let mut b = [0u8; 256];
        let n = h.encode(inner, &mut b).ok_or(SendError::TooBig)?;
        self.send_visitor(crate::gateway::visitor::CONTROL, &b[..n])?;
        if want {
            let me = self.me();
            return Ok(self.fanout.begin(now_us, conn, op_id, arm, &targets, timeout_us, me));
        }
        Ok(0)
    }

    /// Kiosk visitor scene (D-720): the visitor's own effect (`msg`'s blob, in this device's
    /// store) to `msg.targets` on the `VISITOR` port; each target fetches and loads it.
    pub fn send_visitor_scene(&mut self, now_us: i64, conn: usize, msg: &SceneMsg, timeout_us: i64) -> Result<usize, SendError> {
        self.devlog.note_control(now_us);
        let mut b = [0u8; SceneMsg::MAX_LEN];
        let n = msg.encode(&mut b).ok_or(SendError::TooBig)?;
        self.send_visitor(crate::gateway::visitor::SCENE, &b[..n])?;
        if msg.want_reply() {
            let me = self.me();
            return Ok(self.fanout.begin(now_us, conn, msg.op_id, gateway::arm::SUBMIT_EFFECT as u8, &msg.targets, timeout_us, me));
        }
        Ok(0)
    }

    fn on_visitor(&mut self, now_us: i64, origin: NodeId, body: &[u8], on: &mut dyn FnMut(Event<'_>)) {
        let Some((&kind, rest)) = body.split_first() else { return };
        self.visitor_in += 1;
        let me = self.me();
        let groups = self.membership.groups();
        match kind {
            crate::gateway::visitor::CONTROL => {
                if let Some((mut header, inner)) = ControlHeader::decode(rest) {
                    if header.targets.includes(me, &groups) {
                        self.fanout.touch(now_us, origin);
                        header.flags |= ControlHeader::VISITOR;
                        on(Event::Control { origin, header, inner });
                    }
                }
            }
            crate::gateway::visitor::SCENE => {
                if let Some(mut msg) = SceneMsg::decode(rest) {
                    if msg.targets.includes(me, &groups) {
                        msg.flags |= SceneMsg::VISITOR;
                        self.scenes_in += 1;
                        self.scene = Some(PendingScene { origin, msg, done: false });
                    }
                }
            }
            _ => {}
        }
    }

    /// Relayed control (§8.2 fan-out).
    pub fn send_control(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, inner: &[u8]) -> Result<usize, SendError> {
        self.send_control_with(now_us, conn, ControlHeader::new(op_id, targets), inner)
    }

    /// Relayed control that collects the targets' answers (M5): sent like
    /// [`MeshStack::send_control`] with the want-reply flag, and an operation in
    /// [`MeshStack::fanout`] that finishes when every live target answered or `timeout_us`
    /// passed ([`Fanout::take_done`]). Returns the members it expects answers from.
    #[allow(clippy::too_many_arguments)]
    pub fn send_control_collect(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, inner: &[u8], arm: u8, timeout_us: i64) -> Result<usize, SendError> {
        let h = ControlHeader { op_id, flags: ControlHeader::WANT_REPLY, targets };
        self.keep_for = Some((conn, op_id));
        let sent = self.send_control_with(now_us, conn, h, inner);
        self.keep_for = None;
        match sent {
            // The session's roster is empty: it was unlocked moments ago and no member has
            // answered its grant yet (or there is no other member). The members listed get the
            // command once they are in the roster (resend_due), and the caller gets its answer
            // either way: at once if nobody is listed.
            Err(SendError::NoRecipients) => self.keep_unsent(now_us, conn, &h, inner)?,
            sent => {
                sent?;
            }
        }
        let me = self.me();
        let n = self.fanout.begin(now_us, conn, op_id, arm, &targets, timeout_us, me);
        // A member it waits for that the roster lacks (listed before its session handshake) got
        // no entry in the command: offer the grant now, so the copy at RESEND_US reaches it.
        let mut wait = [0 as NodeId; R];
        let nw = self.fanout.waiting_nodes(conn, op_id, &mut wait);
        if self.gateway.as_ref().is_some_and(|g| wait[..nw].iter().any(|&w| g.entry(w).is_none())) {
            self.prompt_grant(now_us);
        }
        Ok(n)
    }

    /// Open the gateway's admin session on connection `conn` without a grant: only on a mesh
    /// with no admin key (envelope trust, desk #67). With an admin key the app must present a
    /// grant ([`MeshStack::unlock`], M7).
    pub fn open_gateway(&mut self, conn: usize) -> Result<(), UnlockError> {
        if !self.envelope_trust() {
            return Err(UnlockError::BadGrant);
        }
        self.gate.open_envelope(conn)
    }

    /// Connection `conn` opened or closed: whatever session it held is gone.
    pub fn connection_changed(&mut self, conn: usize) {
        // Its device-log read (if any) answers nobody now.
        self.devlog.conn_closed(conn.min(u8::MAX as usize) as u8);
        // The app went away, but the grant it unlocked is still good (members keep its
        // session until it expires). Keep it on the detached slot so this gateway still
        // catches up a member that reboots or rejoins, and re-announces its show epoch,
        // while no app is connected. Nothing else can use that slot; a new unlock
        // replaces the gateway session, and the old one then signs nothing.
        // Its pending live moves: its session can't sign them now.
        self.live.drop_conn(conn);
        if conn != admin::DETACHED && self.signing_session(conn) {
            self.gate.detach(conn);
        } else {
            self.gate.connection_changed(conn);
        }
    }

    /// A member's answer to relayed control `op_id` from `gateway` (ACKed unicast, desk #70).
    pub fn reply(&mut self, gateway: NodeId, r: &ReplyMsg) -> Result<u16, SendError> {
        let mut b = [0u8; gateway::REPLY_LEN];
        let n = r.encode(&mut b).ok_or(SendError::TooBig)?;
        self.send(gateway, Port::Reply, &b[..n], true)
    }

    /// This member is about to go off the air (an update hands it to the loader, a planned
    /// restart): tell the gateway, so it stops waiting for this member's answers at once
    /// instead of after each operation's timeout (ctrldrop C11). Broadcast on the `STATUS`
    /// port (any gateway of the mesh hears it); queued for the next tick if the outbox is
    /// full. The firmware gives the radio a few hundred ms before it restarts. False if this
    /// device is not a member (nobody to tell).
    pub fn announce_leaving(&mut self) -> bool {
        if !self.membership.is_member() {
            return false;
        }
        self.leaving_due = true;
        self.send_leaving();
        true
    }

    fn send_leaving(&mut self) {
        let b = [gateway::T_LEAVING, gateway::Away::Leaving as u8];
        if self.node.net.send(BROADCAST, Port::Status as u8, &b, false).is_some() {
            self.leaving_due = false;
            self.leaving_sent += 1;
        }
    }

    /// The firmware's view of this device for its status broadcasts (M5).
    pub fn set_status(&mut self, st: StatusMsg) {
        self.status_local = Some(st);
    }

    /// What this device can hold, for its capability broadcasts ([`CapsMsg`]); a change goes
    /// out at once.
    pub fn set_caps(&mut self, c: CapsMsg) {
        self.caps_local = Some(c);
    }

    /// This device's room pose for its topology broadcasts ([`crate::topo`]); nothing goes
    /// out until the firmware reports one (`Unposed` counts). A change goes out at once.
    pub fn set_pose(&mut self, p: PoseKnown) {
        self.topo.set_pose(p);
    }

    /// A peer's latest topology (room pose, neighbours, hops) as this node heard it: every
    /// member keeps every live member's, not only the gateway.
    pub fn peer_topo(&self, now_us: i64, node: NodeId) -> Option<&Topo> {
        self.fanout.member(now_us, node).map(|m| &m.topo)
    }

    /// This node's own radio links (what its topology reports), strongest first.
    pub fn links(&self, now_us: i64, out: &mut [Link]) -> usize {
        self.node.backhaul.links(now_us, out)
    }

    fn send_control_with(&mut self, now_us: i64, conn: usize, h: ControlHeader, inner: &[u8]) -> Result<usize, SendError> {
        if crate::live::classify(inner).is_none() {
            // Not a live move: what it supersedes among the pending ones goes (a committed
            // set's slots, everything on an effect change), so a pending move sent after it
            // never undoes it.
            self.live.supersede(inner);
        }
        let targets = h.targets;
        let mut b = [0u8; 256];
        let n = h.encode(inner, &mut b).ok_or(SendError::TooBig)?;
        let only = match targets {
            Targets::Nodes { ids, n } => Some((ids, n as usize)),
            _ => None,
        };
        let only_slice = only.as_ref().map(|(ids, n)| &ids[..*n]);
        self.send_admin(now_us, conn, Port::Control, &b[..n], only_slice)
    }

    /// A live update (a fader drag: uncommitted uniforms, §5.4). Coalesced: it merges into
    /// the pending live update of its stream (or replaces it, an opaque body), so the mesh
    /// always carries the newest value at whatever rate its airtime allows, and live traffic
    /// never queues behind itself. Members interpolate between the updates they get on their
    /// own render clock ([`crate::interp`]). `inner` is a compact batch of uniforms (≤
    /// [`LIVE_MAX`] bytes).
    pub fn send_live(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, inner: &[u8]) -> Result<(), SendError> {
        if !self.gate.is_unlocked(conn) {
            return Err(SendError::Locked);
        }
        if inner.len() > LIVE_MAX {
            return Err(SendError::TooBig);
        }
        self.devlog.note_control(now_us);
        // An opaque body (not a set_uniforms live move) is one stream of its own.
        let key = crate::live::classify(inner).unwrap_or(crate::live::Key { deck: u32::MAX, effect: 0 });
        self.stage_live(now_us, conn, op_id, targets, key, inner);
        self.flush_live(now_us);
        Ok(())
    }

    /// Gateway: relay `inner` to `targets` with no answers collected (the app's
    /// fire-and-forget `mesh_send`). A live move ([`crate::live::classify`]: an uncommitted,
    /// seq'd, unscheduled `set_uniforms`) is never refused for a full outbox: it merges into
    /// the pending move of its stream and goes out as soon as the outbox has room, so a 60 Hz
    /// drag is relayed latest-wins at the airtime's pace. Anything else is sent as
    /// [`MeshStack::send_control`]. Ok(None): sent as a control; Ok(Some(s)): a live move,
    /// staged (it may also have gone out at once). The refusals are a send's (locked, not a
    /// member, no recipients, too big), never `QueueFull`.
    pub fn relay_control(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, inner: &[u8]) -> Result<Option<crate::live::Staged>, SendError> {
        let Some(key) = crate::live::classify(inner) else {
            return self.send_control(now_us, conn, op_id, targets, inner).map(|_| None);
        };
        // What a send would refuse, it refuses now (the caller handles "no recipients").
        let need = self.control_packets(conn, &targets, inner.len())?;
        if need > self.node.net.mesh.outbox_cap() {
            return Err(SendError::TooBig);
        }
        self.devlog.note_control(now_us);
        let staged = self.stage_live(now_us, conn, op_id, targets, key, inner);
        self.flush_live(now_us);
        Ok(Some(staged))
    }

    /// Pending live updates (not yet queued), and those dropped unsent (superseded, or pushed
    /// out by a third stream with no outbox room).
    pub fn live_pending(&self) -> usize {
        self.live.len()
    }

    /// Late relayed controls ([`crate::late`]): delivered whole, without superseded slots,
    /// and refused (superseded, or older than what the table remembers).
    pub fn late_applied(&self) -> u32 {
        self.late.applied
    }

    pub fn late_stripped(&self) -> u32 {
        self.late.stripped
    }

    pub fn late_refused(&self) -> u32 {
        self.late.refused
    }

    pub fn live_dropped(&self) -> u32 {
        self.live.dropped
    }

    fn stage_live(&mut self, now_us: i64, conn: usize, op_id: u32, targets: Targets, key: crate::live::Key, inner: &[u8]) -> crate::live::Staged {
        loop {
            match self.live.stage(conn, op_id, targets, key, inner) {
                Some(s) => {
                    if s != crate::live::Staged::New {
                        self.live_coalesced += 1;
                    }
                    return s;
                }
                // Every slot holds another stream: the oldest goes now if it can, else it is
                // dropped (its values come back with the app's commit).
                None => {
                    let n = self.live.len();
                    self.flush_live(now_us);
                    if self.live.len() == n {
                        self.live.take_oldest();
                        self.live.dropped += 1;
                    }
                }
            }
        }
    }

    /// Queue pending live updates, oldest first, while the outbox keeps [`LIVE_RESERVE`]
    /// slots free after them (a lone C6's 4: at most two live packets wait in it).
    fn flush_live(&mut self, now_us: i64) {
        while let Some((conn, targets, len)) = self.live.oldest().map(|e| (e.conn, e.targets, e.len)) {
            let need = match self.control_packets(conn, &targets, len) {
                Ok(n) => n,
                Err(_) => {
                    // Its session or recipients are gone: nobody to send it to.
                    self.live.take_oldest();
                    self.live.dropped += 1;
                    continue;
                }
            };
            let cap = self.node.net.mesh.outbox_cap();
            let reserve = LIVE_RESERVE.min(cap.saturating_sub(need));
            if self.node.net.mesh.outbox_free() < need + reserve {
                return;
            }
            let Some(e) = self.live.take_oldest() else { return };
            if self.send_control(now_us, e.conn, e.op_id, e.targets, e.inner()).is_ok() {
                self.live_sent += 1;
                self.live_last_op = e.op_id;
            } else {
                self.live.dropped += 1;
            }
        }
    }

    /// The packets a relayed control of `inner_len` bytes to `targets` takes under `conn`'s
    /// session (as [`MeshStack::send_admin`] splits it), or what a send would refuse.
    fn control_packets(&self, conn: usize, targets: &Targets, inner_len: usize) -> Result<usize, SendError> {
        let session = self.gate.session(conn).ok_or(SendError::Locked)?;
        if !self.membership.is_member() {
            return Err(SendError::NotMember);
        }
        let mut hb = [0u8; 32];
        let body = ControlHeader::new(0, *targets).encode(&[], &mut hb).ok_or(SendError::TooBig)? + inner_len;
        if session == SESSION_ENVELOPE {
            return if self.envelope_trust() { Ok(1) } else { Err(SendError::Locked) };
        }
        let gs = self.gateway.as_ref().filter(|g| g.grant.session == session).ok_or(SendError::Locked)?;
        let only = match targets {
            Targets::Nodes { ids, n } => Some(&ids[..*n as usize]),
            _ => None,
        };
        let n = gs.roster().filter(|e| only.is_none_or(|o| o.contains(&e.node))).count();
        if n == 0 {
            return Err(SendError::NoRecipients);
        }
        let per = admin::recipients_per_packet(self.node.max_payload(), body);
        if per == 0 {
            return Err(SendError::TooBig);
        }
        Ok(n.div_ceil(per))
    }

    pub fn command(&mut self, now_us: i64, conn: usize, c: &MemberCommand) -> Result<usize, SendError> {
        let mut b = [0u8; 200];
        let n = c.encode(&mut b).ok_or(SendError::TooBig)?;
        self.send_admin(now_us, conn, Port::Membership, &b[..n], None)
    }

    pub fn admit(&mut self, now_us: i64, conn: usize, p: &PendingJoin) -> Result<usize, SendError> {
        self.command(now_us, conn, &MemberCommand::Admit { node: p.node, key_hash: p.key_hash })
    }

    pub fn assign_groups(&mut self, now_us: i64, conn: usize, node: NodeId, groups: &[u8]) -> Result<usize, SendError> {
        self.command(now_us, conn, &MemberCommand::AssignGroups { node, groups: Groups::from_slice(groups) })
    }

    /// Eject one member (M7; issue #571's seam): it leaves the mesh. Not a removal (no
    /// rotation): use [`MeshStack::rotate`] with a revocation to keep it out.
    pub fn eject(&mut self, now_us: i64, conn: usize, node: NodeId, key_hash: KeyHash) -> Result<usize, SendError> {
        let n = self.command(now_us, conn, &MemberCommand::Eject { node, key_hash })?;
        // It leaves on receipt: the app's member list drops it now (the e2e saw it listed
        // for the 30 s MEMBER_STALE_US), and the session's commands stop MAC'ing for it.
        self.fanout.forget(now_us, node);
        if let Some(gs) = self.gateway.as_mut() {
            gs.remove(node);
        }
        Ok(n)
    }

    /// Switch the whole mesh's mode (open / closed / locked; admin-only, §7.3a). The
    /// generation is mesh seconds (or one more than this gateway's, if that is later), so a
    /// later switch from any gateway supersedes an earlier one from another, members that
    /// joined since included (they start at 0).
    pub fn set_mode(&mut self, now_us: i64, conn: usize, mode: Mode) -> Result<usize, SendError> {
        let generation = self.membership.state.map(|s| s.generation).unwrap_or(0).wrapping_add(1).max(self.mesh_s(now_us));
        self.command(now_us, conn, &MemberCommand::SetMode { mode, generation })
    }

    /// Rotate the mesh key and the site secret (§7.6): the app's signed `order` for these
    /// keys; every roster member except `exclude` gets them. The gateway installs them too.
    #[allow(clippy::too_many_arguments)]
    pub fn rotate(&mut self, now_us: i64, conn: usize, order: RekeyOrder, mesh_key: &[u8; 16], site_secret: &[u8; 32], exclude: &[NodeId], on: &mut dyn FnMut(Event<'_>)) -> Result<(), SendError> {
        let session = self.gate.session(conn).ok_or(SendError::Locked)?;
        let gs = self.gateway.as_ref().filter(|g| g.grant.session == session).ok_or(SendError::Locked)?;
        let admin_key = self.membership.admin_key().copied().ok_or(SendError::BadOrder)?;
        let rk = Rekeyer::start(now_us, gs, order, mesh_key, site_secret, &admin_key, exclude, &mut self.rng).ok_or(SendError::BadOrder)?;
        self.rekeyer = Some(rk);
        // The removed get no wrap, and no command MACs from now on (M7).
        if let Some(gs) = self.gateway.as_mut() {
            for &n in exclude {
                gs.remove(n);
            }
        }
        for &n in exclude {
            self.fanout.forget(now_us, n);
        }
        let keys = NewKeys { epoch: order.epoch, mesh_key: *mesh_key, site_secret: *site_secret, rev_version: order.rev_version, revoked: order.revoked, n_revoked: order.n_revoked };
        self.install(now_us, &keys, on);
        Ok(())
    }

    /// Gateway: is the mesh's control queue empty? Nothing originated waits in the outbox
    /// (controls, replies, acks, status), no live update is pending, no relayed control or
    /// share still collects answers.
    pub fn control_queue_idle(&self) -> bool {
        self.node.net.mesh.outbox_used() == 0 && self.live.is_empty() && self.fanout.pending() == 0 && !self.distributing()
    }

    /// Gateway: read member `ask.node`'s device log for app connection `conn`
    /// ([`crate::devlog`]): admitted by [`devlog::Gate::admit`], one unACKed unicast on the
    /// `DEVLOG` port; the answer comes as [`Event::DevLogAnswer`] (or [`Event::DevLogTimeout`]).
    /// `Err(Ok(r))`: refused (`busy`), nothing sent; `Err(Err(e))`: the mesh could not send it.
    pub fn request_log(&mut self, now_us: i64, conn: u8, ask: &Ask) -> Result<u16, Result<devlog::Refusal, SendError>> {
        if !self.membership.is_member() {
            return Err(Err(SendError::NotMember));
        }
        let node = ask.node as NodeId;
        if ask.node > u32::from(NodeId::MAX) || node == self.me() || self.fanout.member(now_us, node).is_none() {
            return Err(Err(SendError::NoRecipients));
        }
        let idle = self.control_queue_idle();
        self.devlog.admit(now_us, idle).map_err(Ok)?;
        let req_id = self.devlog.begin(now_us, conn, node, *ask);
        let mut b = [0u8; 48];
        let n = devlog::member_request(req_id, ask, &mut b).ok_or(Err(SendError::TooBig))?;
        if let Err(e) = self.send(node, Port::DevLog, &b[..n], false) {
            self.devlog.abort();
            return Err(Err(e));
        }
        Ok(req_id)
    }

    /// Member: the most `ServerMessage{device_log}` bytes one answer carries (one frame).
    pub fn log_answer_cap(&self) -> usize {
        self.node.max_payload().saturating_sub(devlog::HDR)
    }

    /// Member: answer gateway `origin`'s read `req_id` ([`Event::DevLogRequest`]) with `msg`
    /// (a `ServerMessage{device_log}` of at most [`MeshStack::log_answer_cap`] bytes): one
    /// unACKed unicast at the lowest priority.
    pub fn answer_log(&mut self, origin: NodeId, req_id: u16, msg: &[u8]) -> Result<u16, SendError> {
        let mut b = [0u8; PLAIN_MAX];
        let n = devlog::encode_answer(req_id, msg, &mut b).ok_or(SendError::TooBig)?;
        self.send(origin, Port::DevLog, &b[..n], false)
    }

    /// A non-admin packet (reply, status, bulk) to `dest` (BROADCAST for all).
    pub fn send(&mut self, dest: NodeId, port: Port, body: &[u8], want_ack: bool) -> Result<u16, SendError> {
        if !self.membership.is_member() {
            return Err(SendError::NotMember);
        }
        if body.len() > self.node.max_payload() {
            return Err(SendError::TooBig);
        }
        self.node.net.send(dest, port as u8, body, want_ack).ok_or(SendError::QueueFull)
    }

    /// Send to this member's radio neighbours only (hop limit 0: never relayed). A topic's
    /// local scope (docs/design/mesh-messaging.md §2.6): N - 1 transmissions where a flood
    /// costs about N x (N - 1).
    pub fn send_local(&mut self, port: Port, body: &[u8]) -> Result<u16, SendError> {
        if !self.membership.is_member() {
            return Err(SendError::NotMember);
        }
        if body.len() > self.node.max_payload() {
            return Err(SendError::TooBig);
        }
        self.node.net.mesh.send_with_hops(BROADCAST, port as u8, body, false, 0).ok_or(SendError::QueueFull)
    }
}

/// Write `f()` into `dst` from a frame of its own (never inlined): a by-value temporary of
/// a big field lives only as long as this call, so building a struct field by field through
/// it needs the stack of its largest field, not of all of them at once.
///
/// # Safety
/// `dst` is valid for writes.
#[inline(never)]
pub(crate) unsafe fn put<T>(dst: *mut T, f: impl FnOnce() -> T) {
    dst.write(f())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_keys::{HostKey, TestRng};

    struct NoFlash;
    impl swarm_net::update::Flash for NoFlash {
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

    /// The clock a lamp's last beacon is kept in wraps after 49.7 days. A lamp that went away
    /// must not be taken for a direct neighbour again then, nor its distance count.
    #[test]
    fn a_lamp_long_gone_stays_gone_when_the_clock_wraps() {
        const S: i64 = 1_000_000;
        const WRAP: i64 = (1 << 32) * 1000;
        let air = crate::loopback::Air::new(1);
        let mut s: MeshStack<_, 200, _, _, 16> =
            MeshStack::new(7, [2, 0, 0, 0, 0, 7], air.port(0, 7, 250), HostKey::from_seed(7), TestRng(9), StackConfig::default()).unwrap();
        let t0 = 1000 * S;
        s.note_neighbour(t0, 9, Capacity { class: Class::C6, credit: 3 }, 5, 1);
        s.neighbours.iter_mut().flatten().for_each(|n| n.proven_ms = stamp(t0));
        assert!(s.is_neighbour(t0 + 4 * S, 9) && s.diameter(t0 + 4 * S) == 5);
        let own = s.diameter(t0 + 400 * S);
        let mut scratch = vec![0u8; s.scratch_len()];
        let (mut near, mut far, mut t) = (0, 0, t0 + 400 * S);
        while t < t0 + 2 * WRAP + 400 * S {
            s.tick(t, &mut NoFlash, &mut scratch, &mut |_| {});
            near += i64::from(s.is_neighbour(t, 9));
            far += i64::from(s.diameter(t) != own);
            // By the second around each wrap, by the minute between them.
            let past = (t - t0) % WRAP;
            t += if past < 400 * S || WRAP - past <= 120 * S { S } else { 60 * S };
        }
        assert_eq!((near, far), (0, 0), "seconds as a direct neighbour, seconds its distance counted, over two wraps");
    }
}
