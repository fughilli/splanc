//! Membership (design §7.1–7.3, §7.6–7.8): what a device knows about its mesh and the join
//! state machines on both sides, as pure logic (no radio, no flash, no clock of its own).
//!
//! **Modes** (§7.1). Closed (default): a device with the site secret joins by itself; any
//! other is admitted by approval. Locked: only devices on the allow-list (device-key hashes).
//! Open ("open = full member", owner decision 2026-12-02, design §7.3a): any device that asks
//! is admitted as a full member without the site secret or the app's approval (revoked device
//! keys excepted), and gets the mesh key and the admin public key, never the admin secret.
//! (The M7b guest follow stream, [`crate::guest`], stays compiled out behind `open_mode`.)
//!
//! **Discovery** (§7.3a): a device in no mesh with [`Membership::discover`] on listens for
//! adverts that say [`Mode::Open`]; the first one it hears wins. It takes that mesh's id and
//! channel from the advert ([`ProvisionSource::Discovered`]) and asks to join without a proof;
//! once admitted it holds what a provisioned member holds and is persisted like one. A device
//! with a mesh (provisioned, restored or discovered) never discovers.
//!
//! **Provisioning** (§7.3, §7.9): [`Membership::provision`] takes [`Credentials`] from either
//! path the owner may choose, pre-provisioned (factory) or set from the app on site; both go
//! through the same call and the same state.
//!
//! **Self-configuring formation** (§7.9): the site secret derives the mesh key of the first
//! epoch, `HKDF(site secret, mesh id, "mesh key 1")`. A provisioned fixture listens for its
//! mesh's adverts for 5 s; hearing none, it starts beaconing as a member. Every fixture with
//! the site secret already holds the epoch-1 key, so islands that formed apart merge by
//! hearing each other, with no founder election and no key agreement. After a rotation
//! (epoch > 1, M7c) a site-secret device asks to join instead ([`msg::JoinRequest`] with a
//! proof); the highest epoch heard wins.
//!
//! **Joining** (§7.3): a joiner answers one member's advert with a `JoinRequest`. That member
//! admits it if the proof checks (closed/open), its key hash is on the allow-list (locked), or
//! the admin admitted it (approval; [`msg::Command::Admit`]); otherwise it tells the gateways
//! ([`msg::PendingJoin`]). Admission wraps the mesh key and the admin public key for the joiner under
//! ECDH(member, joiner) and HKDF (with the admin public key, authenticated), salted with the site secret when the joiner proved it (so
//! the joiner knows the mesh is genuine) and with the mesh id otherwise (approval joins trust
//! on first use, as the app's device pinning does).

use ledmapper_netstack::ccmp::{ccm_open, ccm_seal};

use crate::backhaul::NodeId;
use crate::crypto::{ct_eq, hkdf16, hmac, key_hash, DeviceKey, Entropy, KeyHash, PublicKey};
use crate::rekey::Revocations;
use crate::envelope::{Header, EPOCH_FIRST, EPOCH_PLAIN};
pub use crate::groups::Groups;
#[cfg(feature = "open_mode")]
use crate::guest::{GuestTable, GUESTS};
#[cfg(feature = "open_mode")]
use crate::msg::GuestHello;
use crate::msg::{self, Advert, Capacity, Command, JoinAccept, JoinRequest, PendingJoin};
use crate::ports::Port;
use crate::stack::OptUs;

/// How long a provisioned device listens for its mesh before beaconing itself (§7.9).
pub const SEARCH_US: i64 = 5_000_000;
/// A joiner repeats its request this often.
pub const JOIN_RETRY_US: i64 = 2_000_000;
/// Advert nonces a member honours (one per advert, ~4 s at the 1 s beacon).
pub const NONCES: usize = 4;
/// Join requests a member keeps while they wait for approval.
pub const PENDING: usize = 4;
/// How often a member re-tells gateways about the same pending join.
pub const PENDING_FORWARD_US: i64 = 10_000_000;
/// A join waiting for approval is forgotten once its node stops asking this long (it joined
/// through another member, or gave up): a waiting node re-asks every JOIN_RETRY_US.
pub const PENDING_STALE_US: i64 = 30_000_000;
/// An admission waits this long for the admitted device's next request.
pub const ADMITTED_US: i64 = 120_000_000;
pub const ADMITTED: usize = 4;
/// Undecryptable frames of our mesh and epoch (and none that decrypt) during the search that
/// mark our key as wrong.
pub const SUSPECT_BAD: u32 = 3;
/// A member forgets half of them every 2^this us (134 s), and counts no more than BAD_MAX: a few
/// stray ones fade within minutes, a mesh it can't read keeps the count up.
const BAD_FADE_SHIFT: u32 = 27;
const BAD_MAX: u32 = 4 * SUSPECT_BAD;
/// Pending joins a gateway lists for the app.
pub const GATEWAY_PENDING: usize = 8;
/// A member of an open mesh admits at most one device without a proof per this interval (each
/// admission is an ECDH on the member's receive path; a joiner re-asks every JOIN_RETRY_US).
pub const OPEN_ADMIT_GAP_US: i64 = 250_000;
/// A discovering device that latched onto an open mesh and was not admitted within this long
/// lets it go (the mesh closed, or refuses it) and listens again, skipping that mesh for as
/// long again.
pub const DISCOVER_GIVE_UP_US: i64 = 30_000_000;
/// A provisioned device joins its mesh over Wi-Fi for at most this long before its BLE leg
/// may scan for a parent (design §7.2): the search, a few join retries and the key reply.
/// A join that heard no mesh on Wi-Fi by the end of the search has failed already.
pub const WIFI_JOIN_US: i64 = 20_000_000;

pub const SITE_SECRET_LEN: usize = 32;
/// Locked mode's allow-list: up to 64 device-key hashes (§7.2).
pub const ALLOW_MAX: usize = 64;

/// The mesh mode (§7.1).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Mode {
    /// Open ("open = full member", §7.3a): any device that asks is admitted as a member
    /// (revoked keys excepted); devices in no mesh discover it from its adverts.
    Open = 0,
    /// Authenticated join: the site secret, or approval. The default.
    #[default]
    Closed = 1,
    /// Only approved devices (allow-list).
    Locked = 2,
}

impl Mode {
    pub const fn from_u8(v: u8) -> Option<Mode> {
        match v {
            0 => Some(Mode::Open),
            1 => Some(Mode::Closed),
            2 => Some(Mode::Locked),
            _ => None,
        }
    }

    /// A site-secret proof admits a device by itself.
    pub const fn site_secret_admits(self) -> bool {
        !matches!(self, Mode::Locked)
    }

    /// Any device may join without a proof or approval (open mode, §7.3a).
    pub const fn admits_anyone(self) -> bool {
        matches!(self, Mode::Open)
    }
}

/// What a mode change does (§7.6), for the gateway to carry out and the app to explain.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Transition {
    /// Rotate the mesh key to the members that stay (M7c distributes it).
    pub rotate_key: bool,
    /// The app proposes the current members as the allow-list and the owner confirms.
    pub propose_allow_list: bool,
    /// The allow-list is dropped (site-secret joins accepted again).
    pub drop_allow_list: bool,
    /// The open follow stream starts (`Some(true)`) or stops (`Some(false)`).
    pub follow_stream: Option<bool>,
    /// Former guests are listed with "Admit" (approval path).
    pub list_former_guests: bool,
}

/// §7.6's table.
pub fn transition(from: Mode, to: Mode) -> Transition {
    let mut t = Transition::default();
    match (from, to) {
        (a, b) if a == b => {}
        (Mode::Open, _) => {
            t.follow_stream = Some(false);
            t.list_former_guests = true;
            if to == Mode::Locked {
                t.propose_allow_list = true;
                t.rotate_key = true;
            }
        }
        (Mode::Closed, Mode::Locked) => {
            t.propose_allow_list = true;
            t.rotate_key = true;
        }
        (Mode::Locked, Mode::Closed) => t.drop_allow_list = true,
        (_, Mode::Open) => {
            t.follow_stream = Some(true);
            t.drop_allow_list = from == Mode::Locked;
        }
        _ => {}
    }
    t
}

/// Removing a member (§7.6): always a rotation; in closed (and open) mode the site secret
/// also needs rotating, or the removed device can rejoin with it (the app says so).
pub fn removal(mode: Mode) -> (Transition, bool) {
    (Transition { rotate_key: true, ..Transition::default() }, mode.site_secret_admits())
}

/// Where credentials came from (§7.9 step 1; the owner has not picked one, so both exist).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u8)]
pub enum ProvisionSource {
    /// Pre-provisioned before shipping (read from flash at boot).
    #[default]
    Factory = 0,
    /// Set from the app on site (BLE Improv at setup, or a direct wss/BLE `MeshJoin`).
    App = 1,
    /// Learned by discovery: an open mesh's advert, then its join (§7.3a).
    Discovered = 2,
    /// Invited by the mesh (docs/design/mesh-discovery-invite.md §6): accepted a signed invite.
    Invited = 3,
}

impl ProvisionSource {
    pub const fn from_u8(v: u8) -> ProvisionSource {
        match v {
            1 => ProvisionSource::App,
            2 => ProvisionSource::Discovered,
            3 => ProvisionSource::Invited,
            _ => ProvisionSource::Factory,
        }
    }
}

/// What provisioning hands a device: a mesh id, and any of the site secret, a mesh key, the
/// admin key. A device with only a mesh id joins by approval.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Credentials {
    pub mesh_id: u32,
    /// 0: derive from the mesh id (one of 1, 6, 11; §7.9) unless the venue AP sets it.
    pub channel: u8,
    pub mode: Mode,
    pub site_secret: Option<[u8; SITE_SECRET_LEN]>,
    /// (epoch, key): the app-provisioned path of §7.3 (`MeshJoin{key, epoch}`).
    pub mesh_key: Option<(u8, [u8; 16])>,
    /// The admin public key (§7.9): verifies session grants and rekey orders.
    pub admin_key: Option<PublicKey>,
    pub groups: Groups,
}

/// The mesh key a site secret gives at epoch 1.
pub fn site_mesh_key(site_secret: &[u8; SITE_SECRET_LEN], mesh_id: u32) -> [u8; 16] {
    hkdf16(&mesh_id.to_be_bytes(), site_secret, &[b"splanc mesh key 1"])
}

/// The channel a mesh id derives (1, 6 or 11) when there is no venue AP to follow.
pub const fn derived_channel(mesh_id: u32) -> u8 {
    [1, 6, 11][(mesh_id % 3) as usize]
}

/// The site-secret proof in a [`JoinRequest`]. Binds the advert nonce (freshness), the node
/// and its key (a captured proof is useless with another key).
pub fn join_proof(site_secret: &[u8; SITE_SECRET_LEN], mesh_id: u32, advert_nonce: u32, node: NodeId, kh: &KeyHash) -> [u8; 16] {
    let h = hmac(site_secret, &[b"SMjoin1", &mesh_id.to_be_bytes(), &advert_nonce.to_be_bytes(), &node.to_be_bytes(), kh]);
    let mut p = [0u8; 16];
    p.copy_from_slice(&h[..16]);
    p
}

fn note_changed(changed: bool) -> Note {
    if changed {
        Note::StateChanged
    } else {
        Note::None
    }
}

/// Locked mode's allow-list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AllowList {
    h: [KeyHash; ALLOW_MAX],
    n: u8,
}

impl Default for AllowList {
    fn default() -> Self {
        AllowList { h: [[0; 8]; ALLOW_MAX], n: 0 }
    }
}

impl AllowList {
    pub fn contains(&self, kh: &KeyHash) -> bool {
        self.h[..self.n as usize].iter().any(|h| ct_eq(h, kh))
    }
    /// False if full (the hash is not added).
    pub fn add(&mut self, kh: KeyHash) -> bool {
        if self.contains(&kh) {
            return true;
        }
        if self.n as usize >= ALLOW_MAX {
            return false;
        }
        self.h[self.n as usize] = kh;
        self.n += 1;
        true
    }
    pub fn remove(&mut self, kh: &KeyHash) {
        if let Some(i) = self.h[..self.n as usize].iter().position(|h| h == kh) {
            self.h[i] = self.h[self.n as usize - 1];
            self.n -= 1;
        }
    }
    pub fn clear(&mut self) {
        self.n = 0;
    }
    pub fn len(&self) -> usize {
        self.n as usize
    }
    pub fn is_empty(&self) -> bool {
        self.n == 0
    }
}

/// The persisted mesh state (§7.2): one small littlefs file, written only on membership
/// changes ([`MeshState::encode`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MeshState {
    pub mesh_id: u32,
    pub channel: u8,
    pub mode: Mode,
    /// The mode generation: orders `SetMode`s (a gateway sends the next one; an older or
    /// equal one with a different mode is ignored).
    pub generation: u32,
    /// [`EPOCH_PLAIN`] (0): no mesh key yet.
    pub epoch: u8,
    pub mesh_key: [u8; 16],
    pub site_secret: Option<[u8; SITE_SECRET_LEN]>,
    pub admin_key: Option<PublicKey>,
    /// Device keys the admin removed (signed list, checked at join; §7.6).
    pub revoked: Revocations,
    /// The pairwise key from this device's join and the member it was made with (for a
    /// `RekeyRequest`, M7c).
    pub pairwise: Option<(NodeId, [u8; 16])>,
    pub groups: Groups,
    pub allow: AllowList,
    /// The mesh owner's public key (§7.4, M7b: learned at join, trust on first use).
    pub owner_key: Option<PublicKey>,
    pub source: ProvisionSource,
    /// Mesh-only ("camp", design §18): never associate with an AP; the radio sits on
    /// `channel`. Set for an invited lamp; persisted (flags bit 4).
    pub camp: bool,
    /// A lamp of this mesh was on a router (persisted with the next change of the rest, flags
    /// bit 5): only then may this one look for the mesh while it hears others ([`crate::camp`]).
    pub knows_router: bool,
}

/// Bytes of [`MeshState::encode`].
pub const STATE_LEN: usize = 1 + 4 + 1 + 1 + 4 + 1 + 16 + 1 + 1 + 32 + 65 + Revocations::LEN + 2 + 16 + 1 + 8 + 1 + ALLOW_MAX * 8 + 65 + 4;
const STATE_VERSION: u8 = 1;

fn crc32(b: &[u8]) -> u32 {
    let mut c = !0u32;
    for &x in b {
        c ^= x as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
        }
    }
    !c
}

impl MeshState {
    pub fn has_key(&self) -> bool {
        self.epoch != EPOCH_PLAIN
    }

    pub fn encode(&self) -> [u8; STATE_LEN] {
        let mut b = [0u8; STATE_LEN];
        self.encode_into(&mut b);
        b
    }

    /// [`MeshState::encode`] into `b` (at least [`STATE_LEN`] bytes; firmware: a heap buffer,
    /// not an 0.8 KB stack temporary). Returns [`STATE_LEN`], or 0 if `b` is too small.
    pub fn encode_into(&self, out: &mut [u8]) -> usize {
        let Some(b) = out.get_mut(..STATE_LEN) else { return 0 };
        b.fill(0);
        let flags = (self.site_secret.is_some() as u8)
            | ((self.admin_key.is_some() as u8) << 1)
            | ((self.pairwise.is_some() as u8) << 2)
            | ((self.owner_key.is_some() as u8) << 3)
            | ((self.camp as u8) << 4)
            | ((self.knows_router as u8) << 5);
        let (pw_peer, pw_key) = self.pairwise.unwrap_or((0, [0; 16]));
        let mut w = msg::W::new(b);
        w.u8(STATE_VERSION).u32(self.mesh_id).u8(self.channel).u8(self.mode as u8).u32(self.generation).u8(self.epoch);
        w.put(&self.mesh_key).u8(flags).u8(self.source as u8);
        w.put(&self.site_secret.unwrap_or([0; 32])).put(&self.admin_key.unwrap_or([0; 65]));
        self.revoked.encode_into(&mut w);
        w.u16(pw_peer).put(&pw_key);
        w.u8(self.groups.n).put(&self.groups.ids).u8(self.allow.n).put(self.allow.h.as_flattened());
        w.put(&self.owner_key.unwrap_or([0; 65]));
        let n = w.done().unwrap_or(0);
        debug_assert_eq!(n, STATE_LEN - 4);
        let crc = crc32(&b[..STATE_LEN - 4]);
        b[STATE_LEN - 4..].copy_from_slice(&crc.to_be_bytes());
        STATE_LEN
    }

    pub fn decode(b: &[u8]) -> Option<MeshState> {
        if b.len() != STATE_LEN || crc32(&b[..STATE_LEN - 4]).to_be_bytes() != b[STATE_LEN - 4..] {
            return None;
        }
        let mut r = msg::R::new(&b[..STATE_LEN - 4]);
        (r.u8()? == STATE_VERSION).then_some(())?;
        let mesh_id = r.u32()?;
        let channel = r.u8()?;
        let mode = Mode::from_u8(r.u8()?)?;
        let generation = r.u32()?;
        let epoch = r.u8()?;
        let mesh_key = r.arr()?;
        let flags = r.u8()?;
        let source = ProvisionSource::from_u8(r.u8()?);
        let site: [u8; 32] = r.arr()?;
        let admin: [u8; 65] = r.arr()?;
        let revoked = Revocations::decode_from(&mut r)?;
        let pw_peer = r.u16()?;
        let pw_key: [u8; 16] = r.arr()?;
        let gn = r.u8()?;
        let gids: [u8; 8] = r.arr()?;
        let an = r.u8()?;
        if gn as usize > Groups::MAX || an as usize > ALLOW_MAX {
            return None;
        }
        let mut allow = AllowList { n: an, ..AllowList::default() };
        allow.h.as_flattened_mut().copy_from_slice(r.take(ALLOW_MAX * 8)?);
        let owner: [u8; 65] = r.arr()?;
        r.end()?;
        Some(MeshState {
            mesh_id,
            channel,
            mode,
            generation,
            epoch,
            mesh_key,
            site_secret: (flags & 1 != 0).then_some(site),
            admin_key: (flags & 2 != 0).then_some(admin),
            revoked,
            pairwise: (flags & 4 != 0).then_some((pw_peer, pw_key)),
            groups: Groups { ids: gids, n: gn },
            allow,
            owner_key: (flags & 8 != 0).then_some(owner),
            source,
            camp: flags & 16 != 0,
            knows_router: flags & 32 != 0,
        })
    }
}

/// Where this device is in joining its mesh.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    /// No mesh credentials (a guest may still follow an open mesh, [`crate::guest`]).
    Unprovisioned,
    /// Provisioned; listening for the mesh before acting (§7.9 step 2).
    Searching { until_us: i64 },
    /// Needs the mesh key for the epoch it heard: sending `JoinRequest`s.
    Joining,
    /// Holds the mesh key: sends and relays, answers joins.
    Member,
}

/// The device setting `mesh_follow` (§7.2).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Follow {
    /// Default for a device already in a mesh.
    #[default]
    Off,
    /// Follow any open mesh it hears (what a home-built fixture ships with).
    Open,
}

/// Something membership wants sent; the bytes are in the caller's `out` buffer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Out {
    /// A plain (epoch 0) frame body, one hop, broadcast.
    Plain(usize),
    /// A mesh packet (under the mesh key) on `port`, broadcast.
    Mesh { port: Port, len: usize },
}

/// What happened, for the stack to act on (re-key the envelope, tell the app).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Note {
    None,
    /// The mesh key or epoch changed (install it in the envelope); persist the state.
    KeysChanged,
    /// The state changed (groups, mode, allow-list): persist it.
    StateChanged,
    /// A gateway heard of a device waiting for approval.
    Pending(PendingJoin),
    /// A guest said hello (gateways list it).
    #[cfg(feature = "open_mode")]
    Guest(GuestHello),
    /// Discovery heard an open mesh and is asking to join it (`mesh_id`).
    Discovered(u32),
}

/// A newly set up lamp whose secret looked wrong searches afresh after this plus up to the jitter.
const LOOK_AGAIN_US: i64 = 15_000_000;
const LOOK_JITTER_US: u32 = 15_000_000;
/// How long a member asks for a newer key, and its pause after nobody gave it.
const ASK_GIVE_UP_US: i64 = 300_000_000;
const ASK_AGAIN_US: i64 = 60_000_000;
/// A member asks every [`JOIN_RETRY_US`] this long, then every [`ASK_SLOW_US`].
const ASK_FAST_US: i64 = 10_000_000;
const ASK_SLOW_US: i64 = 10_000_000;
/// ... and this often on a channel its sweep only visits ([`Membership::ask_here`]).
const ASK_HERE_US: i64 = 500_000;
/// Answers tried per request.
const ANSWERS_MAX: u8 = 3;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MembershipStats {
    pub adverts_heard: u32,
    pub join_requests_heard: u32,
    pub joins_admitted: u32,
    /// Requests with a proof that did not verify (wrong secret, stale nonce).
    pub bad_proofs: u32,
    /// Locked mode: a device not on the allow-list.
    pub not_allowed: u32,
    pub joins_pending: u32,
    pub accepts_ignored: u32,
    pub accepts_bad: u32,
    pub joined: u32,
    pub foreign_plain: u32,
    /// Join requests from a revoked device key.
    pub revoked: u32,
    pub malformed: u32,
    /// Open mode: devices admitted without a proof, and requests left for the joiner's next
    /// retry because one was admitted less than OPEN_ADMIT_GAP_US ago.
    pub open_admits: u32,
    pub open_throttled: u32,
    /// Discovery: open meshes latched onto, and given up on.
    pub discovered: u32,
    pub discover_gave_up: u32,
    /// Adverts that named a newer epoch than ours the first time (a rotation, or one damaged on
    /// the air: it takes a second to act on).
    pub newer_once: u32,
}

#[derive(Clone, Copy, Debug)]
struct PendingReq {
    req: JoinRequest,
    forwarded_us: Option<i64>,
    heard_us: i64,
}

#[derive(Clone, Copy, Debug)]
struct HeardAdvert {
    from: NodeId,
    advert: Advert,
}

#[derive(Clone, Copy, Debug)]
struct MyRequest {
    req_nonce: u32,
    advert_nonce: u32,
    with_proof: bool,
    sent_us: i64,
    /// Whose advert it answers.
    to: NodeId,
    /// Answers tried (a key agreement each), at most [`ANSWERS_MAX`].
    answers: u8,
}

/// How long after a first advert at a newer epoch a second one (any sender) still confirms it
/// (`Membership::newer`): members advertise every second, so a real new epoch is confirmed in
/// about one; two damaged adverts landing on the same epoch this close together are not seen.
const NEWER_WINDOW_S: u16 = 10;

/// One device's membership.
pub struct Membership {
    pub me: NodeId,
    pub mac: [u8; 6],
    pub firmware: u32,
    pub state: Option<MeshState>,
    pub follow: Follow,
    phase: Phase,
    /// Since when this node, which has a key, asks for a newer one; and the earliest next time.
    asking_us: OptUs,
    /// Restored at boot, not newly set up: its key has worked before.
    restored: bool,
    ask_again_us: i64,
    nonces: [u32; NONCES],
    nonce_i: usize,
    best: Option<HeardAdvert>,
    request: Option<MyRequest>,
    pending: [Option<PendingReq>; PENDING],
    rx_ok: u32,
    rx_bad: u32,
    /// The time (now_us >> BAD_FADE_SHIFT) `rx_bad` last faded at, in `poll`.
    bad_at: u8,
    key_suspect: bool,
    /// A newer epoch than ours heard in adverts: (that epoch, adverts at it, the first one's
    /// time in s, wrapping). Adverts are plain frames and the radio hands up damaged ones
    /// (#1793): one damaged epoch byte must not demote a keyed member, so a newer epoch counts
    /// from its second advert within NEWER_WINDOW_S (members advertise every second).
    newer: (u8, u8, u16),
    admitted: [Option<(KeyHash, i64)>; ADMITTED],
    /// Pending joins a gateway lists for the app ("New fixture nearby: admit?").
    pub gateway_pending: [Option<PendingJoin>; GATEWAY_PENDING],
    #[cfg(feature = "open_mode")]
    pub guests: GuestTable<GUESTS>,
    pub stats: MembershipStats,
    /// Discovery (§7.3a): with no mesh, join the first open mesh heard.
    pub discover: bool,
    /// When discovery latched onto its open mesh (None once admitted).
    discovered_us: Option<i64>,
    /// The open mesh discovery last gave up on, skipped until then.
    skip: Option<(u32, i64)>,
    /// The last proof-less admission into an open mesh (rate limit).
    last_open_admit_us: Option<i64>,
    /// The open mesh discovery gave up on, for the stack to report ([`Membership::take_lost`]).
    lost: Option<u32>,
    /// When the current search for the mesh began (provisioned or restored, not a member yet).
    join_since_us: Option<i64>,
}

impl Membership {
    pub fn new(me: NodeId, mac: [u8; 6], firmware: u32) -> Membership {
        Membership {
            me,
            mac,
            firmware,
            state: None,
            follow: Follow::Off,
            phase: Phase::Unprovisioned,
            asking_us: OptUs::NONE,
            restored: false,
            ask_again_us: 0,
            nonces: [0; NONCES],
            nonce_i: 0,
            best: None,
            request: None,
            pending: [None; PENDING],
            rx_ok: 0,
            rx_bad: 0,
            bad_at: 0,
            key_suspect: false,
            newer: (0, 0, 0),
            admitted: [None; ADMITTED],
            gateway_pending: [None; GATEWAY_PENDING],
            #[cfg(feature = "open_mode")]
            guests: GuestTable::new(),
            stats: MembershipStats::default(),
            discover: false,
            discovered_us: None,
            skip: None,
            last_open_admit_us: None,
            lost: None,
            join_since_us: None,
        }
    }

    /// Discovering: in no mesh, listening for an open one, or latched onto one and asking to
    /// join it (not admitted yet).
    pub fn discovering(&self) -> bool {
        self.discover && (self.state.is_none() || self.discovered_us.is_some())
    }

    /// The envelope's verdict on a frame of our mesh at our epoch: it decrypted (`ok`) or
    /// its MIC failed. Counted from each search's start.
    pub fn note_rx(&mut self, ok: bool) {
        if ok {
            self.rx_ok = self.rx_ok.saturating_add(1);
        } else {
            self.rx_bad = (self.rx_bad + 1).min(BAD_MAX);
        }
    }

    /// It holds a site secret, hears its mesh and has read none of it: set up with a wrong or an
    /// old secret, most likely. Only for the app, which tells the owner to set it up again:
    /// nothing else follows from it. One good frame ends it.
    /// Not said while a lamp asks to join: the owner can let that one in.
    pub fn reads_nothing(&self) -> bool {
        self.state.is_some_and(|s| s.site_secret.is_some())
            && self.rx_bad >= SUSPECT_BAD
            && self.rx_ok == 0
            && self.pending.iter().all(|p| p.is_none())
    }

    pub fn phase(&self) -> Phase {
        self.phase
    }

    pub fn is_member(&self) -> bool {
        self.phase == Phase::Member
    }

    pub fn mesh_id(&self) -> Option<u32> {
        self.state.map(|s| s.mesh_id)
    }

    /// Waiting to be let in, with no key yet: it can't read the mesh's beacons.
    pub fn waiting(&self) -> bool {
        self.state.is_some_and(|s| !s.has_key())
    }

    /// An advert named `epoch`, on a channel this lamp only visits: true if it asks for that key
    /// (or will, once a second advert says so). The next request goes at once, not when its pause
    /// ends on another channel.
    pub fn ask_here(&mut self, now_us: i64, epoch: u8) -> bool {
        let asks = self.phase == Phase::Joining || self.phase == Phase::Member && now_us >= self.ask_again_us && self.state.is_some_and(|s| epoch > s.epoch && s.site_secret.is_some());
        if asks {
            self.ask_now(now_us);
        }
        asks
    }

    /// The next request, [`ASK_HERE_US`] after the last one.
    pub fn ask_now(&mut self, now_us: i64) {
        if self.phase == Phase::Joining || self.asking_us.get().is_some() {
            if let Some(r) = self.request.as_mut().filter(|r| now_us - r.sent_us >= ASK_HERE_US) {
                r.sent_us = r.sent_us.min(now_us - ASK_SLOW_US);
            }
        }
    }

    pub fn mode(&self) -> Option<Mode> {
        self.state.map(|s| s.mode)
    }

    pub fn groups(&self) -> Groups {
        self.state.map(|s| s.groups).unwrap_or_default()
    }

    /// The revocation list (device keys and delegates the admin removed); empty with no mesh.
    pub fn revoked(&self) -> crate::rekey::Revocations {
        self.state.map(|s| s.revoked).unwrap_or_default()
    }

    pub fn admin_key(&self) -> Option<&PublicKey> {
        self.state.as_ref().and_then(|s| s.admin_key.as_ref())
    }

    /// Provision this device (either path) and start looking for the mesh. A site secret
    /// without a mesh key gives the epoch-1 key; a mesh key from the app is used as given.
    pub fn provision(&mut self, c: &Credentials, source: ProvisionSource, now_us: i64) -> Note {
        let (epoch, mesh_key) = match (c.mesh_key, c.site_secret) {
            (Some((e, k)), _) if e != EPOCH_PLAIN => (e, k),
            (_, Some(s)) => (EPOCH_FIRST, site_mesh_key(&s, c.mesh_id)),
            _ => (EPOCH_PLAIN, [0; 16]),
        };
        let channel = if c.channel == 0 { derived_channel(c.mesh_id) } else { c.channel };
        self.state = Some(MeshState {
            mesh_id: c.mesh_id,
            channel,
            mode: c.mode,
            generation: 0,
            epoch,
            mesh_key,
            site_secret: c.site_secret,
            admin_key: c.admin_key,
            revoked: Revocations::default(),
            pairwise: None,
            groups: c.groups,
            allow: AllowList::default(),
            owner_key: None,
            source,
            // An invited lamp never needs the router (§18): it camps on the mesh channel.
            camp: source == ProvisionSource::Invited,
            knows_router: false,
        });
        self.best = None;
        self.request = None;
        self.discovered_us = None;
        (self.rx_ok, self.rx_bad, self.key_suspect) = (0, 0, false);
        (self.asking_us, self.ask_again_us, self.restored) = (OptUs::NONE, 0, false);
        // An app-provisioned key is the app saying "you are a member": no need to search.
        self.phase = if c.mesh_key.is_some() && epoch != EPOCH_PLAIN {
            Phase::Member
        } else {
            Phase::Searching { until_us: now_us + SEARCH_US }
        };
        self.join_since_us = Some(now_us);
        Note::KeysChanged
    }

    /// Turn mesh-only mode on or off (design §18: the admin's `set_camp`, or new Wi-Fi
    /// credentials on the lamp). Returns whether it changed (the caller persists).
    pub fn set_camp(&mut self, on: bool) -> bool {
        match self.state.as_mut() {
            Some(s) if s.camp != on => {
                s.camp = on;
                true
            }
            _ => false,
        }
    }

    /// Leave the mesh (the app's `mesh_admin.leave`, or the admin's `Eject`, mesh M7): forget
    /// every credential; the device is unprovisioned again.
    pub fn leave(&mut self) {
        self.state = None;
        self.phase = Phase::Unprovisioned;
        (self.asking_us, self.ask_again_us, self.restored) = (OptUs::NONE, 0, false);
        self.best = None;
        self.request = None;
        self.pending = [None; PENDING];
        self.admitted = [None; ADMITTED];
        self.gateway_pending = [None; GATEWAY_PENDING];
        self.discovered_us = None;
        (self.rx_ok, self.rx_bad, self.key_suspect) = (0, 0, false);
        self.join_since_us = None;
    }

    /// One more advert at `epoch` (newer than ours): true from its second within
    /// NEWER_WINDOW_S of the first.
    fn newer_twice(&mut self, now_us: i64, epoch: u8) -> bool {
        let now_s = (now_us / 1_000_000) as u16;
        if self.newer.1 > 0 && self.newer.0 == epoch && now_s.wrapping_sub(self.newer.2) <= NEWER_WINDOW_S {
            self.newer.1 = self.newer.1.saturating_add(1);
        } else {
            self.newer = (epoch, 1, now_s);
            self.stats.newer_once += 1;
        }
        self.newer.1 >= 2
    }

    /// Restore persisted state at boot (as if provisioned; searching first).
    pub fn restore(&mut self, s: MeshState, now_us: i64) {
        self.state = Some(s);
        self.restored = true;
        self.discovered_us = None;
        (self.rx_ok, self.rx_bad, self.key_suspect) = (0, 0, false);
        self.phase = Phase::Searching { until_us: now_us + SEARCH_US };
        self.join_since_us = Some(now_us);
    }

    /// In its mesh for good: it holds a key and has worked on it, or had it saved. From here only
    /// an answer that carries the site secret's proof changes the key; the owner moves it over a
    /// connection to the lamp, or by a signed rotation. (What the adverts and other answers say
    /// changes nothing here.)
    fn settled(&self) -> bool {
        self.state.is_some_and(|s| s.has_key()) && (self.restored || self.phase == Phase::Member)
    }

    /// Whether this device is still joining its mesh over Wi-Fi (design §7.2): searching,
    /// or joining a mesh it heard on the air, for less than [`WIFI_JOIN_US`]. Its BLE leg
    /// does not scan for a parent meanwhile: the scan takes the shared radio (and BLE
    /// controller heap) from the join. A search that heard no mesh on Wi-Fi has failed:
    /// the BLE leg may look for a parent at once.
    pub fn joining_over_wifi(&self, now_us: i64) -> bool {
        let Some(t) = self.join_since_us else { return false };
        now_us - t < WIFI_JOIN_US
            && match self.phase {
                Phase::Searching { .. } => true,
                Phase::Joining => self.best.is_some(),
                Phase::Unprovisioned | Phase::Member => false,
            }
    }

    /// The advert this member sends with each beacon (a fresh join nonce each time).
    /// `epoch` is the epoch this node sends under (during a rotation, the old one until the
    /// switch, so members without the new key don't take the advert for a newer mesh).
    /// `on`: the channel the radio is on while it searches for the mesh, else the mesh's;
    /// `contact`: [`Advert::contact`].
    #[allow(clippy::too_many_arguments)]
    pub fn advert(&mut self, rng: &mut dyn Entropy, members: u8, mtu: u16, capacity: Capacity, epoch: u8, diameter: u8, on: u8, contact: u8, out: &mut [u8]) -> Option<usize> {
        let s = self.state.as_ref()?;
        if self.phase != Phase::Member {
            return None;
        }
        let nonce = rng.u32();
        self.nonces[self.nonce_i] = nonce;
        self.nonce_i = (self.nonce_i + 1) % NONCES;
        let epoch = if epoch == 0 { s.epoch } else { epoch };
        Advert { epoch, mode: s.mode, nonce, members, mtu, channel: on, contact, capacity, diameter }.encode(out)
    }

    /// Timers: the end of the search, join retries, forwarding pending joins. Call each tick
    /// until it returns None.
    pub fn poll(&mut self, now_us: i64, dev: &dyn DeviceKey, rng: &mut dyn Entropy, out: &mut [u8]) -> Option<Out> {
        let s = self.state?;
        let at = (now_us >> BAD_FADE_SHIFT) as u8;
        if at != self.bad_at {
            self.bad_at = at;
            if self.phase == Phase::Member {
                self.rx_bad /= 2;
            }
        }
        if let Phase::Searching { until_us } = self.phase {
            if now_us < until_us {
                return None;
            }
            let newer = self.best.is_some_and(|b| b.advert.epoch > s.epoch);
            // Our epoch's frames heard but none decrypted: the key (so the site secret) may be
            // wrong. It isn't a member then, and goes on asking with its proof: the search may
            // just have been disturbed.
            // Only a newly set up lamp may have the wrong one: a saved key has worked
            // (`settled`).
            self.key_suspect = !self.restored && self.rx_bad >= SUSPECT_BAD && self.rx_ok == 0;
            // A lamp with a key works on it: a later epoch's advert
            // only makes it ask, if it holds the site secret.
            self.phase = if s.has_key() && !self.key_suspect { Phase::Member } else { Phase::Joining };
            if self.phase == Phase::Member && newer && s.site_secret.is_some() {
                self.asking_us = OptUs::some(now_us);
            }
        }
        if self.discovered_us.is_some_and(|t| now_us - t >= DISCOVER_GIVE_UP_US) {
            // Not admitted in time (the mesh closed, or refuses this device): listen again,
            // skipping this mesh for as long again.
            self.skip = Some((s.mesh_id, now_us + DISCOVER_GIVE_UP_US));
            self.stats.discover_gave_up += 1;
            self.leave();
            self.lost = Some(s.mesh_id);
            return None;
        }
        if s.has_key() && self.phase == Phase::Joining {
            // Its secret looked wrong; perhaps the search was only disturbed. Until it is
            // admitted it asks, and looks again now and then.
            if self.ask_again_us == 0 {
                self.ask_again_us = now_us + LOOK_AGAIN_US + i64::from(rng.u32() % LOOK_JITTER_US);
            } else if now_us >= self.ask_again_us {
                self.phase = Phase::Searching { until_us: now_us + SEARCH_US };
                (self.rx_ok, self.rx_bad, self.key_suspect, self.ask_again_us) = (0, 0, false, 0);
                return None;
            }
        }
        if let Some(since) = self.asking_us.get() {
            // Ask for a later epoch's key for a
            // while, then pause.
            if now_us - since >= ASK_GIVE_UP_US {
                (self.asking_us, self.best, self.request) = (OptUs::NONE, None, None);
                self.key_suspect = false;
                self.ask_again_us = now_us + ASK_AGAIN_US;
                return None;
            }
        }
        // A member has a mesh to run: it asks a few times at once, then now and then.
        let gap = match self.asking_us.get() {
            Some(t) if self.phase == Phase::Member && now_us - t >= ASK_FAST_US => ASK_SLOW_US,
            _ => JOIN_RETRY_US,
        };
        let due = self.request.is_none_or(|r| now_us - r.sent_us >= gap);
        let ask = self.best.filter(|_| due && (self.phase == Phase::Joining || self.asking_us.get().is_some()));
        if let Some(best) = ask {
            let pk = dev.public_key();
            let kh = key_hash(&pk);
            // Holding a site secret it always proves it; without one its first join goes by approval.
            let proof = s.site_secret.map(|ss| join_proof(&ss, s.mesh_id, best.advert.nonce, self.me, &kh));
            let req_nonce = self.request.map(|r| r.req_nonce).unwrap_or_else(|| rng.u32());
            let req = JoinRequest {
                node: self.me,
                mac: self.mac,
                public_key: pk,
                firmware: self.firmware,
                req_nonce,
                advert_from: best.from,
                advert_nonce: best.advert.nonce,
                proof,
            };
            self.request = Some(MyRequest {
                req_nonce,
                advert_nonce: best.advert.nonce,
                with_proof: proof.is_some(),
                sent_us: now_us,
                to: best.from,
                answers: 0,
            });
            return req.encode(out).map(Out::Plain);
        }
        if self.phase == Phase::Member {
            // A node that stopped asking joined through another member (or gave up): forget
            // it, so its join isn't forwarded to the gateways forever (D-519 bench).
            for p in self.pending.iter_mut() {
                if p.is_some_and(|p| now_us - p.heard_us >= PENDING_STALE_US) {
                    *p = None;
                }
            }
            // Forward one join waiting for approval that the gateways have not heard lately.
            for p in self.pending.iter_mut().flatten() {
                if p.forwarded_us.is_none_or(|t| now_us - t >= PENDING_FORWARD_US) {
                    p.forwarded_us = Some(now_us);
                    let pj = PendingJoin {
                        node: p.req.node,
                        mac: p.req.mac,
                        key_hash: key_hash(&p.req.public_key),
                        firmware: p.req.firmware,
                        heard_by: self.me,
                    };
                    return pj.encode(out).map(|len| Out::Mesh { port: Port::Status, len });
                }
            }
        }
        None
    }

    /// A plain frame (epoch 0) arrived.
    pub fn on_plain(
        &mut self,
        now_us: i64,
        h: &Header,
        body: &[u8],
        dev: &dyn DeviceKey,
        out: &mut [u8],
    ) -> (Option<Out>, Note) {
        let Some(s) = self.state else {
            return (None, self.discover_from(now_us, h, body));
        };
        if h.mesh_id != s.mesh_id {
            self.stats.foreign_plain += 1;
            return (None, Note::None);
        }
        match body.first() {
            Some(&msg::T_ADVERT) => {
                let Some(a) = Advert::decode(body) else { return self.malformed() };
                self.stats.adverts_heard += 1;
                // A member takes a newer epoch from its second advert (`newer`): one advert
                // damaged on the air must not send it to ask for a key that does not exist.
                // Searching or joining, there is no membership to lose: the first counts.
                if self.phase == Phase::Member {
                    if a.epoch > s.epoch && s.site_secret.is_some() && now_us >= self.ask_again_us && (self.asking_us.get().is_some() || self.newer_twice(now_us, a.epoch)) {
                        // The mesh moved on (a rotation while we were away, or another island
                        // at a later epoch): ask whoever was heard last
                        // for its key, and stay a member on ours until a key that fits
                        // is here.
                        self.best = Some(HeardAdvert { from: h.src, advert: a });
                        self.asking_us.get_or_insert(now_us);
                    }
                    return (None, Note::None);
                }
                // Keep the newest epoch's advert, and the latest nonce from that sender. Once
                // was asked in vain, whoever was heard
                // last, and nobody twice while there is another.
                let take = match (self.best, self.request) {
                    (None, _) => true,
                    (Some(b), None) => a.epoch >= b.advert.epoch,
                    (Some(b), Some(r)) => a.epoch >= s.epoch && (h.src != r.to || b.from == r.to),
                };
                if take {
                    self.best = Some(HeardAdvert { from: h.src, advert: a });
                }
                (None, Note::None)
            }
            Some(&msg::T_JOIN_REQUEST) => {
                let Some(r) = JoinRequest::decode(body) else { return self.malformed() };
                self.on_join_request(now_us, &s, &r, dev, out)
            }
            Some(&msg::T_JOIN_ACCEPT) => {
                let Some(a) = JoinAccept::decode(body) else { return self.malformed() };
                (None, self.on_join_accept(h, &a, dev))
            }
            #[cfg(feature = "open_mode")]
            Some(&msg::T_GUEST_HELLO) => {
                let Some(g) = GuestHello::decode(body) else { return self.malformed() };
                if self.phase == Phase::Member && s.mode == Mode::Open && self.guests.hello(now_us, &g, body.len()) {
                    return (None, Note::Guest(g));
                }
                (None, Note::None)
            }
            _ => self.malformed(),
        }
    }

    /// No mesh: an open mesh's advert latches discovery onto it (the first heard wins).
    fn discover_from(&mut self, now_us: i64, h: &Header, body: &[u8]) -> Note {
        if !self.discover || body.first() != Some(&msg::T_ADVERT) {
            return Note::None;
        }
        let Some(a) = Advert::decode(body) else {
            self.stats.malformed += 1;
            return Note::None;
        };
        // Only an open mesh's members advertise Open: closed and locked meshes never attract
        // a discovering device. A mesh with no key yet (epoch 0) has nothing to give.
        if !a.mode.admits_anyone() || a.epoch == EPOCH_PLAIN || a.epoch == crate::envelope::EPOCH_OPEN || h.mesh_id == 0 {
            return Note::None;
        }
        if self.skip.is_some_and(|(id, until)| id == h.mesh_id && now_us < until) {
            return Note::None;
        }
        self.skip = None;
        self.state = Some(MeshState {
            mesh_id: h.mesh_id,
            channel: a.channel,
            mode: Mode::Open,
            generation: 0,
            epoch: EPOCH_PLAIN,
            mesh_key: [0; 16],
            site_secret: None,
            admin_key: None,
            revoked: Revocations::default(),
            pairwise: None,
            groups: Groups::default(),
            allow: AllowList::default(),
            owner_key: None,
            source: ProvisionSource::Discovered,
            camp: false,
            knows_router: false,
        });
        self.best = Some(HeardAdvert { from: h.src, advert: a });
        self.request = None;
        (self.rx_ok, self.rx_bad, self.key_suspect) = (0, 0, false);
        self.phase = Phase::Joining;
        self.discovered_us = Some(now_us);
        self.stats.discovered += 1;
        self.stats.adverts_heard += 1;
        Note::Discovered(h.mesh_id)
    }

    /// The open mesh discovery just gave up on (once).
    pub fn take_lost(&mut self) -> Option<u32> {
        self.lost.take()
    }

    fn malformed(&mut self) -> (Option<Out>, Note) {
        self.stats.malformed += 1;
        (None, Note::None)
    }

    fn proof_ok(&self, s: &MeshState, r: &JoinRequest, kh: &KeyHash) -> bool {
        let (Some(ss), Some(p)) = (s.site_secret, r.proof) else { return false };
        r.advert_from == self.me
            && self.nonces.contains(&r.advert_nonce)
            && r.advert_nonce != 0
            && ct_eq(&join_proof(&ss, s.mesh_id, r.advert_nonce, r.node, kh), &p)
    }

    fn on_join_request(&mut self, now_us: i64, s: &MeshState, r: &JoinRequest, dev: &dyn DeviceKey, out: &mut [u8]) -> (Option<Out>, Note) {
        // Only the member whose advert the joiner answered handles it (one reply, one
        // forward), and only members hold keys to give.
        if self.phase != Phase::Member || r.advert_from != self.me || r.node == self.me {
            return (None, Note::None);
        }
        self.stats.join_requests_heard += 1;
        let kh = key_hash(&r.public_key);
        if s.revoked.contains(&kh) {
            self.stats.revoked += 1;
            return (None, Note::None);
        }
        let proof = self.proof_ok(s, r, &kh);
        if r.proof.is_some() && !proof {
            self.stats.bad_proofs += 1;
        }
        let admitted = self.admitted.iter().flatten().any(|(h, until)| ct_eq(h, &kh) && now_us < *until);
        let ok = match s.mode {
            Mode::Locked => {
                let ok = s.allow.contains(&kh);
                if !ok {
                    self.stats.not_allowed += 1;
                }
                ok
            }
            Mode::Closed => proof || admitted,
            // Open (§7.3a): anyone not revoked, at most one proof-less admission (an ECDH
            // here) per OPEN_ADMIT_GAP_US; a throttled joiner is answered on its next retry.
            Mode::Open if proof || admitted => true,
            Mode::Open => {
                if self.last_open_admit_us.is_some_and(|t| now_us >= t && now_us - t < OPEN_ADMIT_GAP_US) {
                    self.stats.open_throttled += 1;
                    return (None, Note::None);
                }
                self.last_open_admit_us = Some(now_us);
                self.stats.open_admits += 1;
                true
            }
        };
        if !ok && r.proof.is_some() && !proof {
            // It holds another secret and takes no answer without ours: approving it would do
            // nothing, so it isn't listed. Its owner sets it up again.
            return (None, Note::None);
        }
        if !ok {
            // New to us: list it here too (this member may be the gateway the app is on).
            let note = if self.remember_pending(now_us, r) { self.on_pending(&self.pending_of(r)) } else { Note::None };
            return (None, note);
        }
        let salt = if proof { s.site_secret } else { None };
        match wrap_keys(dev, s, self.me, r, salt.as_ref(), out) {
            Some(n) => {
                self.stats.joins_admitted += 1;
                self.pending.iter_mut().for_each(|p| {
                    if p.is_some_and(|p| p.req.node == r.node) {
                        *p = None;
                    }
                });
                (Some(Out::Plain(n)), Note::None)
            }
            None => (None, Note::None),
        }
    }

    fn pending_of(&self, r: &JoinRequest) -> PendingJoin {
        PendingJoin { node: r.node, mac: r.mac, key_hash: key_hash(&r.public_key), firmware: r.firmware, heard_by: self.me }
    }

    /// Keep a join waiting for approval; true if it is new.
    fn remember_pending(&mut self, now_us: i64, r: &JoinRequest) -> bool {
        if let Some(p) = self.pending.iter_mut().flatten().find(|p| p.req.node == r.node) {
            p.req = *r;
            p.heard_us = now_us;
            return false;
        }
        self.stats.joins_pending += 1;
        let slot = match self.pending.iter().position(|p| p.is_none()) {
            Some(i) => i,
            None => {
                // Replace the one forwarded longest ago.
                let mut best = 0;
                for (i, p) in self.pending.iter().enumerate() {
                    if p.and_then(|p| p.forwarded_us) < self.pending[best].and_then(|p| p.forwarded_us) {
                        best = i;
                    }
                }
                best
            }
        };
        self.pending[slot] = Some(PendingReq { req: *r, forwarded_us: None, heard_us: now_us });
        true
    }

    fn on_join_accept(&mut self, h: &Header, a: &JoinAccept, dev: &dyn DeviceKey) -> Note {
        let Some(mut s) = self.state else { return Note::None };
        let mine = self.request.filter(|r| r.req_nonce == a.req_nonce && r.answers < ANSWERS_MAX);
        let asked = self.phase == Phase::Joining || (self.asking_us.get().is_some() && a.epoch > s.epoch);
        let mine = mine.filter(|r| r.with_proof || (s.site_secret.is_none() && !self.settled()));
        let (Some(r), true, true) = (mine, a.joiner == self.me, asked) else {
            self.stats.accepts_ignored += 1;
            return Note::None;
        };
        // A joiner that proved the site secret takes the reply only under it (the mesh is
        // genuine); an approval join takes the mesh-id salt (trust on first use).
        self.request = Some(MyRequest { answers: r.answers + 1, ..r });
        let salt = if r.with_proof { s.site_secret } else { None };
        let got = unwrap_keys(dev, &s, self.me, h.src, a, r.advert_nonce, salt.as_ref());
        let Some((mesh_key, admin, wrap)) = got else {
            self.stats.accepts_bad += 1;
            return Note::None;
        };
        // An admin key, once held, never changes by a join: another one is another mesh.
        // (A member without one, set up by an old app, says nothing about ours.)
        if s.admin_key.is_some() && admin.is_some() && admin != s.admin_key {
            self.stats.accepts_bad += 1;
            return Note::None;
        }
        s.epoch = a.epoch;
        s.mesh_key = mesh_key;
        s.mode = a.mode;
        if admin.is_some() {
            s.admin_key = admin;
        }
        s.pairwise = Some((h.src, wrap));
        self.state = Some(s);
        self.phase = Phase::Member;
        self.request = None;
        self.discovered_us = None;
        (self.asking_us, self.ask_again_us) = (OptUs::NONE, 0);
        (self.rx_ok, self.rx_bad, self.key_suspect) = (0, 0, false);
        self.stats.joined += 1;
        Note::KeysChanged
    }

    /// An authenticated admin command (the `MEMBERSHIP` port, tag checked by the router).
    /// [`Note::StateChanged`] (the transport then writes the state to flash) only if something
    /// that is stored changed: a gateway repeats an invite about 12 times.
    pub fn on_command(&mut self, now_us: i64, c: &Command) -> Note {
        let Some(s) = self.state.as_mut() else { return Note::None };
        let allowed = s.allow.n;
        match *c {
            Command::Admit { node: _, key_hash } | Command::Invite(crate::invite::InviteCmd { key_hash, .. }) => {
                if s.mode == Mode::Locked {
                    s.allow.add(key_hash);
                }
                // The same lamp's own slot (a repeated command must not push others out), else
                // a free one, else the one that ends first.
                let slot = (self.admitted.iter().position(|a| a.is_some_and(|(k, _)| k == key_hash)))
                    .or_else(|| (0..ADMITTED).min_by_key(|&i| self.admitted[i].map_or(i64::MIN, |(_, until)| until)))
                    .unwrap_or(0);
                self.admitted[slot] = Some((key_hash, now_us + ADMITTED_US));
                self.gateway_pending.iter_mut().for_each(|p| {
                    if p.is_some_and(|p| p.key_hash == key_hash) {
                        *p = None;
                    }
                });
                // Admitted: whichever member wraps its keys, this one stops forwarding it.
                self.pending.iter_mut().for_each(|p| {
                    if p.is_some_and(|p| crate::crypto::key_hash(&p.req.public_key) == key_hash) {
                        *p = None;
                    }
                });
                note_changed(s.allow.n != allowed)
            }
            Command::AssignGroups { node, groups } => {
                if node != self.me {
                    return Note::None;
                }
                let changed = s.groups != groups;
                s.groups = groups;
                note_changed(changed)
            }
            Command::SetMode { mode, generation } => {
                if generation <= s.generation {
                    return Note::None; // an older (or repeated) change
                }
                let t = transition(s.mode, mode);
                if t.drop_allow_list {
                    s.allow.clear();
                }
                s.mode = mode;
                s.generation = generation.max(s.generation);
                // TODO(M7c): `t.rotate_key` makes the gateway rotate the mesh key to the
                // members that stay (Rekey, §7.6); members accept both epochs for 60 s.
                Note::StateChanged
            }
            Command::AllowListAdd { hashes, n } => {
                for h in &hashes[..n as usize] {
                    s.allow.add(*h);
                }
                note_changed(s.allow.n != allowed)
            }
            // The stack acts on an eject for this device (it knows its own key).
            Command::Eject { .. } => Note::None,
        }
    }

    /// New keys from a rotation (verified by [`crate::rekey::RekeyMember`]): the new epoch's
    /// mesh key, the new site secret, and the revocation list.
    pub fn install_rekey(&mut self, k: &crate::rekey::NewKeys) -> Note {
        let Some(s) = self.state.as_mut() else { return Note::None };
        s.epoch = k.epoch;
        s.mesh_key = k.mesh_key;
        s.site_secret = Some(k.site_secret);
        s.revoked.apply(k.rev_version, &k.revoked[..k.n_revoked as usize]);
        Note::KeysChanged
    }

    /// A `PendingJoin` on the `STATUS` port: list it for the app (gateway side).
    pub fn on_pending(&mut self, p: &PendingJoin) -> Note {
        if self.admitted.iter().flatten().any(|(h, _)| *h == p.key_hash) {
            return Note::None;
        }
        let slot = self
            .gateway_pending
            .iter()
            .position(|g| g.is_some_and(|g| g.node == p.node))
            .or_else(|| self.gateway_pending.iter().position(|g| g.is_none()))
            .unwrap_or(0);
        self.gateway_pending[slot] = Some(*p);
        Note::Pending(*p)
    }
}

/// The 13-byte CCM nonce of a key wrap: unique per (joiner, member, epoch, request, advert).
fn wrap_nonce(joiner: NodeId, member: NodeId, epoch: u8, req_nonce: u32, advert_nonce: u32) -> [u8; 13] {
    let mut n = [0u8; 13];
    n[0..2].copy_from_slice(&joiner.to_be_bytes());
    n[2..4].copy_from_slice(&member.to_be_bytes());
    n[4] = epoch;
    n[5..9].copy_from_slice(&req_nonce.to_be_bytes());
    n[9..13].copy_from_slice(&advert_nonce.to_be_bytes());
    n
}

fn wrap_key(shared: &[u8; 32], mesh_id: u32, salt: Option<&[u8; 32]>, joiner: NodeId, member: NodeId, req_nonce: u32) -> [u8; 16] {
    let mid = mesh_id.to_be_bytes();
    let salt: &[u8] = match salt {
        Some(s) => s,
        None => &mid,
    };
    hkdf16(salt, shared, &[b"SMwrap1", &mid, &joiner.to_be_bytes(), &member.to_be_bytes(), &req_nonce.to_be_bytes()])
}

fn wrap_aad(mesh_id: u32, joiner: NodeId, epoch: u8, mode: Mode) -> [u8; 8] {
    let mut a = [0u8; 8];
    a[..4].copy_from_slice(&mesh_id.to_be_bytes());
    a[4..6].copy_from_slice(&joiner.to_be_bytes());
    a[6] = epoch;
    a[7] = mode as u8;
    a
}

/// Member side: a `JoinAccept` with the mesh key and the admin public key wrapped for the joiner.
fn wrap_keys(dev: &dyn DeviceKey, s: &MeshState, me: NodeId, r: &JoinRequest, salt: Option<&[u8; 32]>, out: &mut [u8]) -> Option<usize> {
    let shared = dev.ecdh(&r.public_key)?;
    let k = wrap_key(&shared, s.mesh_id, salt, r.node, me, r.req_nonce);
    let mut w = [0u8; msg::WRAPPED_PLAIN + msg::WRAP_TAG];
    w[..16].copy_from_slice(&s.mesh_key);
    if let Some(a) = s.admin_key {
        w[16..81].copy_from_slice(&a);
        w[81] = 1;
    }
    let nonce = wrap_nonce(r.node, me, s.epoch, r.req_nonce, r.advert_nonce);
    ccm_seal::<8>(&k, &nonce, &wrap_aad(s.mesh_id, r.node, s.epoch, s.mode), &mut w, msg::WRAPPED_PLAIN);
    JoinAccept { joiner: r.node, public_key: dev.public_key(), epoch: s.epoch, mode: s.mode, req_nonce: r.req_nonce, wrapped: w }.encode(out)
}

/// Joiner side: the mesh key, the admin public key (if sent) and the pairwise key.
fn unwrap_keys(
    dev: &dyn DeviceKey,
    s: &MeshState,
    me: NodeId,
    member: NodeId,
    a: &JoinAccept,
    advert_nonce: u32,
    salt: Option<&[u8; 32]>,
) -> Option<([u8; 16], Option<PublicKey>, [u8; 16])> {
    let shared = dev.ecdh(&a.public_key)?;
    let k = wrap_key(&shared, s.mesh_id, salt, me, member, a.req_nonce);
    let mut w = a.wrapped;
    let nonce = wrap_nonce(me, member, a.epoch, a.req_nonce, advert_nonce);
    let wlen = w.len();
    ccm_open::<8>(&k, &nonce, &wrap_aad(s.mesh_id, me, a.epoch, a.mode), &mut w, wlen)?;
    if a.epoch == EPOCH_PLAIN || a.epoch == crate::envelope::EPOCH_OPEN {
        return None;
    }
    let mut mk = [0u8; 16];
    mk.copy_from_slice(&w[..16]);
    let admin = (w[81] == 1).then(|| {
        let mut ak = [0u8; 65];
        ak.copy_from_slice(&w[16..81]);
        ak
    });
    Some((mk, admin, k))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_keys::{AdminSigner, HostKey, TestRng};

    const MESH: u32 = 0x5EED_0001;
    const SITE: [u8; 32] = [0x51; 32];

    fn creds(site: bool) -> Credentials {
        Credentials {
            mesh_id: MESH,
            site_secret: site.then_some(SITE),
            admin_key: Some(AdminSigner::from_secret(b"0123456789abcdef", MESH).public()),
            ..Credentials::default()
        }
    }

    struct Dev {
        m: Membership,
        k: HostKey,
        rng: TestRng,
    }

    impl Dev {
        fn new(id: NodeId) -> Dev {
            Dev { m: Membership::new(id, [2, 0, 0, 0, 0, id as u8], 0x0100), k: HostKey::from_seed(id as u64 + 1), rng: TestRng(id as u64 * 7 + 3) }
        }
        fn poll(&mut self, now: i64) -> Option<Vec<u8>> {
            let mut out = [0u8; 256];
            match self.m.poll(now, &self.k, &mut self.rng, &mut out)? {
                Out::Plain(n) | Out::Mesh { len: n, .. } => Some(out[..n].to_vec()),
            }
        }
        fn advert(&mut self) -> Vec<u8> {
            let mut out = [0u8; 64];
            let n = self.m.advert(&mut self.rng, 2, 250, Capacity::default(), 0, 1, 6, 0, &mut out).unwrap();
            out[..n].to_vec()
        }
        fn hear(&mut self, now: i64, from: NodeId, body: &[u8]) -> (Option<Vec<u8>>, Note) {
            let h = Header { mesh_id: MESH, epoch: 0, src: from, counter: 0, long: false };
            let mut out = [0u8; 256];
            let (o, n) = self.m.on_plain(now, &h, body, &self.k, &mut out);
            (o.map(|o| match o {
                Out::Plain(n) | Out::Mesh { len: n, .. } => out[..n].to_vec(),
            }), n)
        }
    }

    #[test]
    fn transitions_follow_the_design_table() {
        let t = transition(Mode::Open, Mode::Closed);
        assert_eq!((t.follow_stream, t.list_former_guests, t.rotate_key), (Some(false), true, false));
        let t = transition(Mode::Closed, Mode::Locked);
        assert!(t.propose_allow_list && t.rotate_key && t.follow_stream.is_none());
        let t = transition(Mode::Locked, Mode::Closed);
        assert!(t.drop_allow_list && !t.rotate_key);
        for from in [Mode::Closed, Mode::Locked] {
            let t = transition(from, Mode::Open);
            assert_eq!((t.follow_stream, t.rotate_key), (Some(true), false));
        }
        assert_eq!(transition(Mode::Closed, Mode::Closed), Transition::default());
        assert_eq!(removal(Mode::Closed), (Transition { rotate_key: true, ..Transition::default() }, true));
        assert!(!removal(Mode::Locked).1);
    }

    /// Another mesh in range, with keys of its own, at a later epoch.
    fn other_mesh() -> Dev {
        let mut x = Dev::new(66);
        let c = Credentials { site_secret: Some([0x99; 32]), admin_key: Some(AdminSigner::from_secret(b"another-secret!!", MESH).public()), ..creds(true) };
        x.m.provision(&Credentials { mode: Mode::Open, ..c }, ProvisionSource::App, 0);
        x.poll(SEARCH_US);
        assert!(x.m.is_member());
        x.m.state.as_mut().unwrap().epoch = 200;
        x
    }

    /// Two adverts of the other mesh, one second apart, then every join exchange they lead to.
    fn hear_other(d: &mut Dev, x: &mut Dev, now: i64) {
        for k in 0..2 {
            let adv = x.advert();
            d.hear(now + k * 1_000_000, 66, &adv);
        }
        for k in 2..60 {
            let t = now + k * 1_000_000;
            if t > now + SEARCH_US {
                assert!(d.m.is_member(), "a member at {k} s");
            }
            if let Some(req) = d.poll(t) {
                if let (Some(acc), _) = x.hear(t, d.m.me, &req) {
                    d.hear(t, 66, &acc);
                }
            }
        }
    }

    #[test]
    fn a_member_with_the_site_secret_stays_in_its_mesh() {
        let mut d = Dev::new(1);
        d.m.provision(&creds(true), ProvisionSource::App, 0);
        d.poll(SEARCH_US);
        let before = d.m.state.unwrap();
        hear_other(&mut d, &mut other_mesh(), 10_000_000);
        let s = d.m.state.unwrap();
        assert_eq!((s.mesh_key, s.admin_key, s.epoch), (before.mesh_key, before.admin_key, before.epoch));
        // The other mesh is gone: the member is one again (it answers joins, says hello).
        d.poll(400_000_000);
        assert!(d.m.is_member(), "still asking");
    }

    /// A restart beside the other mesh, with no other member on the air yet (the power came back):
    /// the lamp stays in its own.
    #[test]
    fn a_restarted_lamp_stays_in_its_mesh() {
        let mut d = Dev::new(1);
        d.m.provision(&creds(true), ProvisionSource::App, 0);
        d.poll(SEARCH_US);
        let before = d.m.state.unwrap();
        let mut d = Dev::new(1);
        d.m.restore(before, 0);
        for _ in 0..50 {
            d.m.note_rx(false);
        }
        hear_other(&mut d, &mut other_mesh(), 1_000_000);
        let s = d.m.state.unwrap();
        assert_eq!(s.admin_key, before.admin_key, "admin key");
        assert_eq!((s.mesh_key, s.epoch), (before.mesh_key, before.epoch), "mesh key");
        d.poll(400_000_000);
        assert!(d.m.is_member());
    }

    /// Two meshes side by side.
    /// A lamp that has been in its mesh stays there with or without the site secret: long in it
    /// or just restarted, with the air quiet or busy.
    #[test]
    fn a_saved_lamp_stays_in_its_mesh() {
        for site in [true, false] {
            for restarted in [false, true] {
                for noise in [0, 50] {
                    let mut a = Dev::new(1);
                    a.m.provision(&Credentials { mode: Mode::Open, ..creds(true) }, ProvisionSource::App, 0);
                    a.poll(SEARCH_US);
                    let mut d = Dev::new(3);
                    d.m.provision(&creds(site), ProvisionSource::App, 0);
                    let adv = a.advert();
                    d.hear(1_000_000, 1, &adv);
                    if let Some(req) = d.poll(SEARCH_US) {
                        let (acc, _) = a.hear(SEARCH_US, 3, &req);
                        d.hear(SEARCH_US, 1, &acc.unwrap());
                    }
                    assert!(d.m.is_member());
                    let before = d.m.state.unwrap();
                    let mut now = 20_000_000;
                    if restarted {
                        d = Dev::new(3);
                        d.m.restore(before, 0);
                        now = 1_000_000;
                    }
                    for _ in 0..noise {
                        d.m.note_rx(false);
                    }
                    let mut x = other_mesh();
                    x.m.state.as_mut().unwrap().admin_key = before.admin_key;
                    hear_other(&mut d, &mut x, now);
                    // And at the lamp's own epoch, where nothing looks newer.
                    x.m.state.as_mut().unwrap().epoch = before.epoch;
                    hear_other(&mut d, &mut x, now + 100_000_000);
                    assert_eq!(d.m.state, Some(before), "site={site} restarted={restarted} noise={noise}");
                    assert!(d.m.is_member());
                }
            }
        }
    }

    /// Just set up with the site secret, not a member yet, in a busy place:
    /// it asks with its proof and takes no other mesh's key.
    #[test]
    fn a_new_lamp_with_the_site_secret_joins_its_own_mesh() {
        for later in [false, true] {
            let mut d = Dev::new(1);
            d.m.provision(&creds(true), ProvisionSource::App, 0);
            let before = d.m.state.unwrap();
            let mut x = other_mesh();
            let xs = x.m.state.as_mut().unwrap();
            xs.admin_key = before.admin_key;
            if !later {
                xs.epoch = before.epoch;
            }
            let mut asked = 0;
            for k in 1..1200i64 {
                let t = k * 100_000;
                d.m.note_rx(false);
                if k % 5 == 0 {
                    let adv = x.advert();
                    d.hear(t, 66, &adv);
                }
                let Some(out) = d.poll(t) else { continue };
                let Some(r) = JoinRequest::decode(&out) else { continue };
                asked += 1;
                assert!(r.proof.is_some(), "asked without its proof");
                // The other mesh answers whatever it can wrap: with no salt, and with its own.
                let xs = x.m.state.unwrap();
                for salt in [None, xs.site_secret] {
                    let mut b = [0u8; 256];
                    let n = wrap_keys(&x.k, &xs, 66, &r, salt.as_ref(), &mut b).unwrap();
                    assert_eq!(d.hear(t, 66, &b[..n]).1, Note::None);
                }
            }
            assert!(asked > 3, "{asked}");
            assert_eq!(d.m.state, Some(before), "later={later}");
        }
    }

    /// Set up with a wrong site secret: approval can't let it in and isn't offered, it says that it
    /// reads nothing, also after a restart, and set up again with the right one it is in.
    #[test]
    fn a_wrong_site_secret_is_set_up_again() {
        let mut m = Dev::new(1);
        m.m.provision(&creds(true), ProvisionSource::Factory, 0);
        m.poll(SEARCH_US);
        let mut j = Dev::new(3);
        j.m.provision(&Credentials { site_secret: Some([9; 32]), ..creds(true) }, ProvisionSource::App, 0);
        assert!(!j.m.reads_nothing());
        let mut t = 0;
        for restart in [false, true] {
            if restart {
                let s = j.m.state.unwrap();
                j = Dev::new(3);
                j.m.restore(s, t);
            }
            let adv = m.advert();
            j.hear(t + 10, 1, &adv);
            for _ in 0..SUSPECT_BAD {
                j.m.note_rx(false);
            }
            t += SEARCH_US;
            if let Some(req) = j.poll(t) {
                assert!(JoinRequest::decode(&req).unwrap().proof.is_some());
                assert_eq!(m.hear(t, 3, &req), (None, Note::None), "neither let in nor listed");
            }
            assert!(j.m.reads_nothing(), "restart={restart}");
            assert_eq!(j.m.is_member(), restart);
        }
        assert!(m.m.pending.iter().all(|p| p.is_none()) && m.m.stats.bad_proofs == 1);
        j.m.leave();
        assert!(!j.m.reads_nothing());
        j.m.provision(&creds(true), ProvisionSource::App, t);
        j.m.note_rx(true);
        j.poll(t + SEARCH_US);
        assert!(j.m.is_member() && !j.m.reads_nothing());
        assert_eq!(j.m.state.unwrap().mesh_key, m.m.state.unwrap().mesh_key);
    }

    /// While a lamp asks to join, a lamp alone in its mesh says it is a member, also after a restart,
    /// so that the owner can let the other in.
    #[test]
    fn a_lone_member_can_let_a_lamp_in_after_unreadable_frames() {
        for restart in [false, true] {
            let mut m = Dev::new(1);
            m.m.provision(&creds(true), ProvisionSource::Factory, 0);
            m.poll(SEARCH_US);
            let mut t = SEARCH_US;
            if restart {
                let s = m.m.state.unwrap();
                m = Dev::new(1);
                m.m.restore(s, t);
                t += SEARCH_US;
                m.poll(t);
            }
            for _ in 0..4 * SUSPECT_BAD {
                m.m.note_rx(false);
            }
            assert!(m.m.is_member(), "restart={restart}");
            let mut j = Dev::new(3);
            j.m.provision(&Credentials { site_secret: None, ..creds(true) }, ProvisionSource::App, t);
            let adv = m.advert();
            j.hear(t + 10, 1, &adv);
            t += SEARCH_US;
            let req = j.poll(t).expect("it asks");
            assert!(matches!(m.hear(t, 3, &req).1, Note::Pending(_)));
            assert!(m.m.is_member() && !m.m.reads_nothing(), "restart={restart}: the owner can let it in");
        }
    }

    /// A lamp alone in its mesh since its start: a few stray frames it can't read are forgotten, even
    /// after many, while a mesh that goes on being unreadable stays reported without a gap.
    #[test]
    fn stray_unreadable_frames_are_forgotten() {
        let mut d = Dev::new(1);
        d.m.provision(&creds(true), ProvisionSource::App, 0);
        d.poll(SEARCH_US);
        assert!(d.m.is_member());
        for _ in 0..1000 {
            d.m.note_rx(false);
        }
        assert!(d.m.reads_nothing());
        let mut t = SEARCH_US;
        while d.m.reads_nothing() {
            t += 1_000_000;
            d.poll(t);
            assert!(t < 10 * 60_000_000, "never forgotten");
        }
        // One a day adds up to nothing.
        for _ in 0..10 {
            d.m.note_rx(false);
            for _ in 0..24 * 60 {
                t += 60_000_000;
                d.poll(t);
            }
            assert!(!d.m.reads_nothing());
        }
        // One every 20 s: reported within 2 minutes and from then on.
        for k in 0..200 {
            d.m.note_rx(false);
            t += 20_000_000;
            d.poll(t);
            assert!(d.m.reads_nothing() || k < 6, "{k}");
        }
        assert!(d.m.is_member(), "it works on throughout");
    }

    /// The answer to a request from before it joined
    /// comes late.
    #[test]
    fn a_member_keeps_its_key_on_an_early_answer() {
        let mut d = Dev::new(1);
        d.m.provision(&creds(true), ProvisionSource::App, 0);
        d.poll(SEARCH_US);
        let before = d.m.state.unwrap();
        let mut x = other_mesh();
        x.m.state.as_mut().unwrap().admin_key = before.admin_key;
        let req = (10..90).find_map(|k| {
            let adv = x.advert();
            d.hear(k * 1_000_000, 66, &adv);
            d.poll(k * 1_000_000).map(|r| (k * 1_000_000, r))
        });
        let (t, req) = req.expect("a later epoch makes it ask");
        d.m.request.as_mut().unwrap().with_proof = false;
        let r = JoinRequest::decode(&req).unwrap();
        let mut b = [0u8; 256];
        let n = wrap_keys(&x.k, &x.m.state.unwrap(), 66, &r, None, &mut b).unwrap();
        assert_eq!(d.hear(t, 66, &b[..n]).1, Note::None);
        assert_eq!(d.m.state, Some(before));
    }

    /// Invited, not admitted yet, and switched off meanwhile: no key to lose, so it still joins.
    #[test]
    fn a_lamp_that_waits_for_its_first_key_joins_after_a_restart() {
        let mut a = Dev::new(1);
        a.m.provision(&Credentials { mode: Mode::Open, ..creds(true) }, ProvisionSource::App, 0);
        a.poll(SEARCH_US);
        let mut c = Dev::new(3);
        c.m.provision(&creds(false), ProvisionSource::Invited, 0);
        let saved = c.m.state.unwrap();
        let mut c = Dev::new(3);
        c.m.restore(saved, 0);
        let adv = a.advert();
        c.hear(1_000_000, 1, &adv);
        let req = c.poll(SEARCH_US).expect("asks");
        let (acc, _) = a.hear(SEARCH_US, 3, &req);
        c.hear(SEARCH_US, 1, &acc.unwrap());
        assert!(c.m.is_member() && c.m.state.unwrap().mesh_key == a.m.state.unwrap().mesh_key);
    }

    /// The owner's own ways on stay open: a member that was away takes the later key of its
    /// own mesh, and a lamp that left (or was reset) joins any other one.
    #[test]
    fn the_owner_can_still_rekey_and_move_a_lamp() {
        let join = |c: &mut Dev, a: &mut Dev, now: i64| {
            for k in 0..8 {
                let t = now + k * 1_000_000;
                let adv = a.advert();
                c.hear(t, a.m.me, &adv);
                if let Some(req) = c.poll(t) {
                    if let (Some(acc), _) = a.hear(t, c.m.me, &req) {
                        c.hear(t, a.m.me, &acc);
                    }
                }
            }
        };
        let mut a = Dev::new(1);
        a.m.provision(&Credentials { mode: Mode::Open, ..creds(true) }, ProvisionSource::App, 0);
        a.poll(SEARCH_US);
        let mut c = Dev::new(3);
        c.m.provision(&creds(false), ProvisionSource::Invited, 0);
        join(&mut c, &mut a, 0);
        assert!(c.m.is_member());
        let st = a.m.state.as_mut().unwrap();
        (st.epoch, st.mesh_key) = (st.epoch + 1, [0x77; 16]);
        // It was off during a rotation,
        // and stays on its key (and works). The owner adds it
        // again over a connection to it.
        let before = c.m.state;
        join(&mut c, &mut a, 20_000_000);
        assert!(c.m.is_member() && c.m.state == before);
        c.m.leave();
        c.m.provision(&creds(false), ProvisionSource::App, 30_000_000);
        join(&mut c, &mut a, 30_000_000);
        assert!(c.m.is_member());
        assert_eq!(c.m.state.unwrap().mesh_key, [0x77; 16]);
        // One that holds the site secret takes the later key by itself.
        let mut p = Dev::new(4);
        p.m.provision(&creds(true), ProvisionSource::App, 0);
        p.poll(SEARCH_US);
        join(&mut p, &mut a, 20_000_000);
        assert_eq!(p.m.state.unwrap().mesh_key, [0x77; 16]);
        // Given away: it leaves, then its new owner sets it up.
        let mut x = other_mesh();
        c.m.leave();
        let theirs = Credentials { site_secret: None, admin_key: x.m.state.unwrap().admin_key, ..creds(false) };
        c.m.provision(&theirs, ProvisionSource::Invited, 40_000_000);
        join(&mut c, &mut x, 40_000_000);
        assert!(c.m.is_member());
        assert_eq!(c.m.state.unwrap().admin_key, x.m.state.unwrap().admin_key);
    }

    #[test]
    fn a_member_that_joined_by_approval_stays_in_its_mesh() {
        let mut a = Dev::new(1);
        a.m.provision(&Credentials { mode: Mode::Open, ..creds(true) }, ProvisionSource::App, 0);
        a.poll(SEARCH_US);
        let mut c = Dev::new(3);
        c.m.provision(&creds(false), ProvisionSource::Invited, 0);
        let adv = a.advert();
        c.hear(1_000_000, 1, &adv);
        let req = c.poll(SEARCH_US).unwrap();
        let (acc, _) = a.hear(SEARCH_US, 3, &req);
        c.hear(SEARCH_US, 1, &acc.unwrap());
        assert!(c.m.is_member());
        let before = c.m.state.unwrap();
        hear_other(&mut c, &mut other_mesh(), 10_000_000);
        let s = c.m.state.unwrap();
        assert_eq!(s.admin_key, before.admin_key, "admin key");
        assert_eq!((s.mesh_key, s.epoch), (before.mesh_key, before.epoch), "mesh key");
    }

    /// Out of an old mesh and back into the owner's, beside a node at a later
    /// epoch: the lamp works at once (it has the key).
    #[test]
    fn a_lamp_added_again_beside_another_mesh_works_at_once() {
        let mut x = other_mesh();
        let mut lamps = [Dev::new(1), Dev::new(2)];
        for (i, d) in lamps.iter_mut().enumerate() {
            d.m.provision(&creds(true), ProvisionSource::App, 0);
            let adv = x.advert();
            d.hear(1_000_000 + i as i64, 66, &adv);
            let _ = d.poll(SEARCH_US);
            assert!(d.m.is_member(), "waits for a key it can't get");
            let before = d.m.state.unwrap();
            hear_other(d, &mut x, SEARCH_US);
            let s = d.m.state.unwrap();
            assert_eq!((s.mesh_key, s.admin_key, s.epoch), (before.mesh_key, before.admin_key, before.epoch));
        }
        assert_eq!(lamps[0].m.state.unwrap().mesh_key, lamps[1].m.state.unwrap().mesh_key);
    }

    /// A joiner without the key hears another mesh at a later epoch and its own: it asks
    /// both.
    #[test]
    fn a_joiner_asks_its_own_mesh_beside_another_mesh() {
        for (others, first) in [(1u16, true), (1, false), (6, true), (6, false)] {
            joins_beside(others, first);
        }
    }

    fn joins_beside(others: u16, first: bool) {
        let mut x = other_mesh();
        let mut a = Dev::new(1);
        a.m.provision(&Credentials { mode: Mode::Open, ..creds(true) }, ProvisionSource::App, 0);
        a.poll(SEARCH_US);
        let mut c = Dev::new(3);
        c.m.provision(&creds(false), ProvisionSource::Invited, 0);
        for k in 1..60i64 {
            let t = k * 1_000_000;
            // Which one is heard last changes, as on the air.
            let own = if first { k % i64::from(others + 1) } else { (k * 5) % i64::from(others + 1) };
            for i in 0..=i64::from(others) {
                let (d, from) = if i == own { (&mut a, 1) } else { (&mut x, 100 + i as u16) };
                let adv = d.advert();
                c.hear(t, from, &adv);
            }
            if let Some(req) = c.poll(t) {
                for d in [&mut x, &mut a] {
                    if let (Some(acc), _) = d.hear(t, 3, &req) {
                        c.hear(t, d.m.me, &acc);
                    }
                }
            }
        }
        assert!(c.m.is_member(), "asked only the others ({others})");
        assert_eq!(c.m.state.unwrap().mesh_key, a.m.state.unwrap().mesh_key);
    }

    /// Later epochs named again and again, by one node or many, with answers that
    /// fit nothing. A lamp keeps its key and stays a member, new, restored or long in the mesh.
    #[test]
    fn a_lamp_keeps_its_key_beside_later_epochs() {
        for restored in [false, true] {
            for claimants in [1u16, 20] {
                let mut d = Dev::new(1);
                d.m.provision(&creds(true), ProvisionSource::App, 0);
                if restored {
                    let s = d.m.state.unwrap();
                    d = Dev::new(1);
                    d.m.restore(s, 0);
                }
                let before = d.m.state.unwrap();
                let mut x = other_mesh();
                let mut asked = 0;
                for k in 1..3000i64 {
                    let t = k * 250_000;
                    let from = 100 + (k as u16) % claimants;
                    x.m.state.as_mut().unwrap().epoch = 200 + (k % 40) as u8;
                    let adv = x.advert();
                    d.hear(t, from, &adv);
                    if t > SEARCH_US {
                        assert!(d.m.is_member(), "{t} restored={restored} claimants={claimants}");
                    }
                    let Some(req) = d.poll(t) else { continue };
                    asked += 1;
                    // Answers that don't fit.
                    let r = JoinRequest::decode(&req).unwrap();
                    let xs = x.m.state.unwrap();
                    for salt in [None, xs.site_secret] {
                        let mut b = [0u8; 256];
                        let n = wrap_keys(&x.k, &xs, from, &r, salt.as_ref(), &mut b).unwrap();
                        assert_eq!(d.hear(t, from, &b[..n]).1, Note::None);
                        b[n - 3] ^= 1;
                        assert_eq!(d.hear(t, from, &b[..n]).1, Note::None);
                    }
                }
                assert!((5..200).contains(&asked), "asks now and then: {asked}");
                let s = d.m.state.unwrap();
                assert_eq!((s.mesh_key, s.admin_key, s.epoch, s.site_secret), (before.mesh_key, before.admin_key, before.epoch, before.site_secret));
            }
        }
    }

    /// Unreadable frames under the mesh's own epoch during the search of a newly set up lamp: it looks
    /// again every 15 to 30 s, so it works within that time once they stop.
    #[test]
    fn a_disturbed_search_starts_again() {
        for stops_s in [6i64, 40, 400] {
            let mut d = Dev::new(1);
            d.m.provision(&creds(true), ProvisionSource::App, 0);
            let mut member_at = None;
            for k in 1..(stops_s + 60) * 10 {
                let t = k * 100_000;
                if t < stops_s * 1_000_000 {
                    d.m.note_rx(false);
                }
                let _ = d.poll(t);
                if d.m.is_member() {
                    member_at.get_or_insert(t);
                }
            }
            let t = member_at.expect("never got out");
            assert!(t >= stops_s * 1_000_000 && t <= stops_s * 1_000_000 + 40_000_000, "stopped {stops_s} s, member {t}");
        }
    }

    #[test]
    fn state_persists_byte_exact() {
        let mut d = Dev::new(3);
        d.m.provision(&Credentials { groups: Groups::from_slice(&[4, 9]), mode: Mode::Locked, ..creds(true) }, ProvisionSource::App, 0);
        let mut s = d.m.state.unwrap();
        s.allow.add([7; 8]);
        s.pairwise = Some((9, [3; 16]));
        assert!(!s.camp, "an app-provisioned lamp does not camp");
        s.camp = true;
        let b = s.encode();
        assert_eq!(MeshState::decode(&b), Some(s));
        let mut bad = b;
        bad[10] ^= 1;
        assert_eq!(MeshState::decode(&bad), None, "crc");
        assert_eq!(MeshState::decode(&b[..STATE_LEN - 1]), None);
    }

    /// Two fixtures with the site secret and nobody else: both search 5 s, hear nothing
    /// (or each other at the same epoch) and are members on the same derived key.
    #[test]
    fn self_configuring_formation() {
        let (mut a, mut b) = (Dev::new(1), Dev::new(2));
        a.m.provision(&creds(true), ProvisionSource::Factory, 0);
        b.m.provision(&creds(true), ProvisionSource::App, 1_000_000);
        assert_eq!(a.m.phase(), Phase::Searching { until_us: SEARCH_US });
        assert_eq!(a.poll(SEARCH_US), None);
        assert!(a.m.is_member(), "nobody heard: a starts the mesh");
        let adv = a.advert();
        b.hear(2_000_000, 1, &adv);
        assert_eq!(b.poll(SEARCH_US + 1_000_000), None);
        assert!(b.m.is_member(), "same epoch: no join exchange needed");
        assert_eq!(a.m.state.unwrap().mesh_key, b.m.state.unwrap().mesh_key);
        assert_eq!(a.m.state.unwrap().epoch, EPOCH_FIRST);
    }

    /// An invited lamp joins over Wi-Fi first (design §7.2): while it searches, and while it
    /// joins a mesh it heard on the air, its BLE leg must not scan for a parent (HITL
    /// touch-r1: the parent scan took the radio and the BLE controller's heap from the join).
    /// A search that heard no mesh, or a join past WIFI_JOIN_US, lets the BLE leg look.
    #[test]
    fn the_ble_parent_scan_waits_for_the_wifi_join() {
        let mut a = Dev::new(1);
        a.m.provision(&creds(true), ProvisionSource::Factory, 0);
        assert_eq!(a.poll(SEARCH_US), None);
        assert!(a.m.is_member());
        assert!(!a.m.joining_over_wifi(SEARCH_US), "a member is not joining");
        // Heard the mesh on Wi-Fi: joining over Wi-Fi until WIFI_JOIN_US.
        let mut c = Dev::new(3);
        c.m.provision(&creds(false), ProvisionSource::Invited, 0);
        assert!(c.m.joining_over_wifi(1_000_000), "searching");
        let adv = a.advert();
        c.hear(2_000_000, 1, &adv);
        let _ = c.poll(SEARCH_US);
        assert_eq!(c.m.phase(), Phase::Joining);
        assert!(c.m.joining_over_wifi(SEARCH_US + 1), "joining a mesh heard on Wi-Fi");
        assert!(c.m.joining_over_wifi(WIFI_JOIN_US - 1));
        assert!(!c.m.joining_over_wifi(WIFI_JOIN_US), "timed out: BLE may look");
        // Heard nothing on Wi-Fi: the join failed at the end of the search.
        let mut d = Dev::new(4);
        d.m.provision(&creds(false), ProvisionSource::Invited, 0);
        let _ = d.poll(SEARCH_US);
        assert_eq!(d.m.phase(), Phase::Joining);
        assert!(!d.m.joining_over_wifi(SEARCH_US + 1), "no mesh on Wi-Fi: BLE may look at once");
        // Left: not joining.
        c.m.leave();
        assert!(!c.m.joining_over_wifi(SEARCH_US + 2));
    }

    /// The mesh has rotated to epoch 2; a newcomer with the site secret proves it and gets
    /// the key (and the admin public key) from the member whose advert it answered.
    #[test]
    fn site_secret_join_after_a_rotation() {
        let mut m = Dev::new(1);
        m.m.provision(&Credentials { mesh_key: Some((2, [0x77; 16])), ..creds(true) }, ProvisionSource::App, 0);
        assert!(m.m.is_member());
        let mut j = Dev::new(2);
        j.m.provision(&Credentials { admin_key: None, ..creds(true) }, ProvisionSource::Factory, 0);
        let adv = m.advert();
        j.hear(100, 1, &adv);
        let req = j.poll(SEARCH_US).expect("the search ends in a request");
        assert_eq!(j.m.phase(), Phase::Member, "works on its derived epoch 1 until it has epoch 2");
        let r = JoinRequest::decode(&req).unwrap();
        assert!(r.proof.is_some());
        let (acc, _) = m.hear(SEARCH_US + 2, 2, &req);
        let acc = acc.expect("admitted by its proof");
        let (_, note) = j.hear(SEARCH_US + 3, 1, &acc);
        assert_eq!(note, Note::KeysChanged);
        let js = j.m.state.unwrap();
        assert_eq!((js.epoch, js.mesh_key), (2, [0x77; 16]));
        assert_eq!(js.admin_key, m.m.state.unwrap().admin_key, "the admin key delivered with the mesh key");
        assert!(j.m.is_member());
        assert_eq!(m.m.stats.joins_admitted, 1);
    }

    /// Without the secret: the member forwards a PendingJoin; nothing until an admin admits.
    #[test]
    fn approval_join() {
        let mut m = Dev::new(1);
        m.m.provision(&creds(true), ProvisionSource::Factory, 0);
        m.poll(SEARCH_US);
        let mut j = Dev::new(2);
        j.m.provision(&creds(false), ProvisionSource::Factory, 0);
        let adv = m.advert();
        j.hear(10, 1, &adv);
        let req = j.poll(SEARCH_US).expect("the search ends in a request");
        assert_eq!(j.m.phase(), Phase::Joining);
        assert_eq!(JoinRequest::decode(&req).unwrap().proof, None);
        let (o, note) = m.hear(SEARCH_US + 2, j.m.me, &req);
        assert_eq!(o, None, "not admitted yet");
        assert!(matches!(note, Note::Pending(p) if p.node == j.m.me), "listed on this member too");
        let fwd = m.poll(SEARCH_US + 3).expect("pending forwarded to the gateways");
        let pj = PendingJoin::decode(&fwd).unwrap();
        assert_eq!((pj.node, pj.heard_by), (j.m.me, 1));
        assert_eq!(m.poll(SEARCH_US + 4), None, "once per 10 s");
        // The gateway lists it; the admin admits; the joiner's next request is accepted.
        assert_eq!(m.m.on_pending(&pj), Note::Pending(pj));
        assert_eq!(m.m.on_command(SEARCH_US + 5, &Command::Admit { node: pj.node, key_hash: pj.key_hash }), Note::None, "nothing to store");
        assert!(m.m.gateway_pending.iter().all(|p| p.is_none()));
        let adv = m.advert();
        j.hear(SEARCH_US + 6, 1, &adv);
        assert_eq!(j.poll(SEARCH_US + 7), None, "retries every 2 s");
        let t = SEARCH_US + 1 + JOIN_RETRY_US;
        let req = j.poll(t).expect("asks again, with the newest nonce");
        let acc = m.hear(t + 1, j.m.me, &req).0.expect("admitted");
        assert_eq!(j.hear(t + 2, 1, &acc).1, Note::KeysChanged);
        assert_eq!(j.m.state.unwrap().mesh_key, m.m.state.unwrap().mesh_key);
    }

    /// The gateway repeats an invite until its lamp joins: one admission, however often it is
    /// said. More lamps than there is room for push out the one that ends first.
    #[test]
    fn a_repeated_admission_keeps_the_others() {
        let mut m = Dev::new(1);
        m.m.provision(&creds(true), ProvisionSource::Factory, 0);
        let mut admit = |t: i64, k: u8| m.m.on_command(t, &Command::Admit { node: k as NodeId, key_hash: [k; 8] });
        admit(1, 1);
        for t in 2..20 {
            admit(t, 2);
        }
        for (t, k) in [(20, 3), (21, 4), (22, 5)] {
            admit(t, k);
        }
        let mut left: Vec<u8> = m.m.admitted.iter().flatten().map(|(k, _)| k[0]).collect();
        left.sort();
        assert_eq!(left, [2, 3, 4, 5]);
    }

    /// Locked: a valid site-secret proof is not enough; the allow-list is.
    #[test]
    fn locked_mode_admits_only_the_allow_list() {
        let mut m = Dev::new(1);
        m.m.provision(&Credentials { mode: Mode::Locked, mesh_key: Some((3, [0x33; 16])), ..creds(true) }, ProvisionSource::App, 0);
        let mut j = Dev::new(2);
        j.m.provision(&creds(true), ProvisionSource::Factory, 0);
        let adv = m.advert();
        j.hear(10, 1, &adv);
        let req = j.poll(SEARCH_US).unwrap();
        assert_eq!(m.hear(SEARCH_US + 2, 2, &req).0, None);
        assert_eq!(m.m.stats.not_allowed, 1);
        // Approve it: Admit in locked mode puts it on the allow-list (persisted).
        let kh = key_hash(&j.k.public_key());
        m.m.on_command(SEARCH_US + 3, &Command::Admit { node: 2, key_hash: kh });
        assert!(m.m.state.unwrap().allow.contains(&kh));
        let adv = m.advert();
        j.hear(SEARCH_US + 4, 1, &adv);
        let t = SEARCH_US + 1 + JOIN_RETRY_US;
        let req = j.poll(t).unwrap();
        let acc = m.hear(t + 1, 2, &req).0.expect("on the allow-list");
        assert_eq!(j.hear(t + 2, 1, &acc).1, Note::KeysChanged);
        assert_eq!(j.m.state.unwrap().mode, Mode::Locked);
    }

    /// Replayed, stale and misdirected join traffic does nothing.
    #[test]
    fn join_replays_and_forgeries() {
        let mut m = Dev::new(1);
        m.m.provision(&Credentials { mesh_key: Some((2, [0x77; 16])), ..creds(true) }, ProvisionSource::App, 0);
        let mut j = Dev::new(2);
        j.m.provision(&creds(true), ProvisionSource::Factory, 0);
        let adv = m.advert();
        j.hear(10, 1, &adv);
        let req = j.poll(SEARCH_US).unwrap();
        // The nonce ages out after NONCES more adverts: the same proof is then refused.
        for _ in 0..NONCES {
            m.advert();
        }
        assert_eq!(m.hear(SEARCH_US + 2, 2, &req).0, None);
        assert_eq!(m.m.stats.bad_proofs, 1);
        // A request naming another member's advert is not ours to answer.
        let mut r = JoinRequest::decode(&req).unwrap();
        r.advert_from = 9;
        let mut b = [0u8; 200];
        let n = r.encode(&mut b).unwrap();
        assert_eq!(m.hear(SEARCH_US + 3, 2, &b[..n]).0, None);
        // A JoinAccept for someone else, or with the wrong request nonce, is ignored.
        let adv = m.advert();
        j.hear(SEARCH_US + 4, 1, &adv);
        let req = j.poll(SEARCH_US + 1 + JOIN_RETRY_US).unwrap();
        let acc = m.hear(SEARCH_US + 6, 2, &req).0.unwrap();
        let mut a = JoinAccept::decode(&acc).unwrap();
        a.req_nonce ^= 1;
        let n = a.encode(&mut b).unwrap();
        assert_eq!(j.hear(SEARCH_US + 7, 1, &b[..n]).1, Note::None);
        // A forged accept from an outsider (its own key, so the wrap does not verify under
        // the site-secret salt).
        let mut evil = Dev::new(66);
        evil.m.provision(&Credentials { site_secret: Some([0xEE; 32]), mesh_key: Some((2, [0xEE; 16])), ..creds(true) }, ProvisionSource::App, 0);
        let r = JoinRequest::decode(&req).unwrap();
        let mut b2 = [0u8; 200];
        let es = evil.m.state.unwrap();
        let n = wrap_keys(&evil.k, &es, 1, &r, es.site_secret.as_ref(), &mut b2).unwrap();
        assert_eq!(j.hear(SEARCH_US + 8, 1, &b2[..n]).1, Note::None);
        assert_eq!(j.m.stats.accepts_bad, 1);
        // The real one still works.
        assert_eq!(j.hear(SEARCH_US + 9, 1, &acc).1, Note::KeysChanged);
    }

    #[test]
    fn a_member_hearing_a_newer_epoch_asks_to_join() {
        let mut a = Dev::new(1);
        a.m.provision(&creds(true), ProvisionSource::Factory, 0);
        a.poll(SEARCH_US);
        assert!(a.m.is_member());
        let mut b = Dev::new(2);
        b.m.provision(&Credentials { mesh_key: Some((4, [4; 16])), ..creds(true) }, ProvisionSource::App, 0);
        let adv = b.advert();
        a.hear(SEARCH_US + 1, 2, &adv);
        assert_eq!(a.m.phase(), Phase::Member, "one advert at a newer epoch: not yet (#1793)");
        let adv = b.advert();
        a.hear(SEARCH_US + 1, 2, &adv);
        assert_eq!(a.m.phase(), Phase::Member, "a member until it has the new key");
        let req = a.poll(SEARCH_US + 2).expect("asks at once (no request yet)");
        let acc = b.hear(SEARCH_US + 3, 1, &req).0.unwrap();
        a.hear(SEARCH_US + 4, 2, &acc);
        assert_eq!((a.m.state.unwrap().epoch, a.m.is_member()), (4, true));
    }

    /// A member's neighbour's advert damaged on the air into a newer epoch (#1793): the member
    /// stays a member, keeps its best advert, and a later real advert at its own epoch changes
    /// nothing; a second damaged one at another epoch does not add up with the first.
    #[test]
    fn one_damaged_advert_does_not_demote_a_member() {
        let mut a = Dev::new(1);
        a.m.provision(&creds(true), ProvisionSource::Factory, 0);
        a.poll(SEARCH_US);
        assert!(a.m.is_member());
        let epoch = a.m.state.unwrap().epoch;
        let mut b = Dev::new(2);
        b.m.provision(&creds(true), ProvisionSource::Factory, 0);
        b.poll(SEARCH_US);
        assert!(b.m.is_member());
        let mut adv = b.advert();
        assert_eq!(adv[1], epoch, "the advert's epoch byte");
        adv[1] = epoch ^ 0x40;
        a.hear(SEARCH_US + 1, 2, &adv);
        assert_eq!(a.m.phase(), Phase::Member);
        assert_eq!(a.m.stats.newer_once, 1);
        a.hear(SEARCH_US + 2, 2, &b.advert());
        assert_eq!(a.m.phase(), Phase::Member);
        let mut adv = b.advert();
        adv[1] = epoch ^ 0x10;
        a.hear(SEARCH_US + 3, 2, &adv);
        assert_eq!((a.m.phase(), a.m.stats.newer_once), (Phase::Member, 2));
        assert!(a.poll(SEARCH_US + 4).is_none(), "no join request");
        // The same damaged epoch again, but long after: a first again, not a second.
        a.hear(SEARCH_US + 3 + (NEWER_WINDOW_S as i64 + 1) * 1_000_000, 2, &adv);
        assert_eq!((a.m.phase(), a.m.stats.newer_once), (Phase::Member, 3));
    }

    /// An open mesh's member (epoch 3, an admin key, a site secret it never hands out).
    fn open_member(id: NodeId) -> Dev {
        let mut m = Dev::new(id);
        m.m.provision(&Credentials { mode: Mode::Open, mesh_key: Some((3, [0x33; 16])), ..creds(true) }, ProvisionSource::App, 0);
        assert!(m.m.is_member());
        m
    }

    fn discoverer(id: NodeId) -> Dev {
        let mut d = Dev::new(id);
        d.m.discover = true;
        d
    }

    fn hear_from(d: &mut Dev, now: i64, mesh_id: u32, from: NodeId, body: &[u8]) -> Note {
        let h = Header { mesh_id, epoch: 0, src: from, counter: 0, long: false };
        let mut out = [0u8; 256];
        d.m.on_plain(now, &h, body, &d.k, &mut out).1
    }

    /// Open = full member (§7.3a): a device in no mesh hears the open advert, asks without a
    /// proof, and is admitted with the mesh key, the epoch, the mode and the admin public key
    /// (never the site secret); its state persists and restores like a provisioned member's.
    #[test]
    fn an_open_mesh_admits_a_discovering_device() {
        let mut m = open_member(1);
        let mut j = discoverer(2);
        assert!(j.m.discovering());
        let adv = m.advert();
        assert_eq!(j.hear(10, 1, &adv).1, Note::Discovered(MESH));
        assert_eq!(j.m.phase(), Phase::Joining);
        let req = j.poll(20).expect("asks at once");
        assert_eq!(JoinRequest::decode(&req).unwrap().proof, None);
        let (acc, note) = m.hear(30, 2, &req);
        assert_eq!(note, Note::None, "not listed for approval");
        let acc = acc.expect("admitted without a proof");
        assert_eq!(j.hear(40, 1, &acc).1, Note::KeysChanged);
        assert!(j.m.is_member() && !j.m.discovering());
        let s = j.m.state.unwrap();
        assert_eq!((s.mesh_id, s.epoch, s.mesh_key, s.mode), (MESH, 3, [0x33; 16], Mode::Open));
        assert_eq!(s.admin_key, m.m.state.unwrap().admin_key, "the admin public key, to verify grants");
        assert_eq!((s.site_secret, s.source), (None, ProvisionSource::Discovered));
        assert_eq!((m.m.stats.open_admits, m.m.stats.joins_admitted), (1, 1));
        // Persisted and restored (a reboot): a member again after the search.
        let back = MeshState::decode(&s.encode()).expect("persists");
        assert_eq!(back, s);
        let mut r = Dev::new(2);
        r.m.discover = true;
        r.m.restore(back, 0);
        assert_eq!(r.poll(SEARCH_US), None);
        assert!(r.m.is_member());
    }

    #[test]
    fn a_closed_mesh_ignores_a_discovering_device() {
        let mut m = Dev::new(1);
        m.m.provision(&Credentials { mesh_key: Some((3, [0x33; 16])), ..creds(true) }, ProvisionSource::App, 0);
        let mut j = discoverer(2);
        let adv = m.advert();
        assert_eq!(j.hear(10, 1, &adv).1, Note::None);
        assert!(j.m.state.is_none() && j.m.discovering());
        assert_eq!(j.poll(JOIN_RETRY_US * 3), None, "nothing to ask");
        // Discovery off (the default): an open mesh is ignored too.
        let mut o = open_member(3);
        let mut off = Dev::new(4);
        let adv = o.advert();
        assert_eq!(off.hear(10, 3, &adv).1, Note::None);
        assert!(off.m.state.is_none());
    }

    #[test]
    fn a_revoked_device_is_not_admitted_to_an_open_mesh() {
        let mut m = open_member(1);
        let mut j = discoverer(2);
        let kh = key_hash(&j.k.public_key());
        m.m.state.as_mut().unwrap().revoked.apply(1, &[kh]);
        let adv = m.advert();
        j.hear(10, 1, &adv);
        let req = j.poll(20).unwrap();
        assert_eq!(m.hear(30, 2, &req), (None, Note::None));
        assert_eq!((m.m.stats.revoked, m.m.stats.open_admits), (1, 0));
        // It gives up after DISCOVER_GIVE_UP_US and skips this mesh for as long again.
        assert_eq!(j.poll(10 + DISCOVER_GIVE_UP_US), None);
        assert_eq!((j.m.state, j.m.take_lost()), (None, Some(MESH)));
        assert_eq!(j.m.stats.discover_gave_up, 1);
        let adv = m.advert();
        assert_eq!(j.hear(20 + DISCOVER_GIVE_UP_US, 1, &adv).1, Note::None, "skipped");
        // Another open mesh is still joined.
        let mut other = Dev::new(5);
        other.m.provision(&Credentials { mesh_id: MESH + 1, mode: Mode::Open, mesh_key: Some((2, [0x22; 16])), ..creds(false) }, ProvisionSource::App, 0);
        let adv = other.advert();
        assert_eq!(hear_from(&mut j, 30 + DISCOVER_GIVE_UP_US, MESH + 1, 5, &adv), Note::Discovered(MESH + 1));
    }

    /// The first open mesh heard wins; a device that holds a mesh never discovers another.
    #[test]
    fn discovery_joins_one_mesh_only() {
        let mut a = open_member(1);
        let mut b = Dev::new(5);
        b.m.provision(&Credentials { mesh_id: MESH + 1, mode: Mode::Open, mesh_key: Some((2, [0x22; 16])), ..creds(false) }, ProvisionSource::App, 0);
        let mut j = discoverer(2);
        let adv_a = a.advert();
        let adv_b = b.advert();
        assert_eq!(j.hear(10, 1, &adv_a).1, Note::Discovered(MESH));
        assert_eq!(hear_from(&mut j, 11, MESH + 1, 5, &adv_b), Note::None);
        assert_eq!(j.m.mesh_id(), Some(MESH));
        // A provisioned device (closed mesh MESH + 1) with discovery on ignores open MESH.
        let mut p = discoverer(3);
        p.m.provision(&Credentials { mesh_id: MESH + 1, ..creds(true) }, ProvisionSource::App, 0);
        assert!(!p.m.discovering());
        assert_eq!(p.hear(10, 1, &adv_a).1, Note::None);
        assert_eq!(p.m.mesh_id(), Some(MESH + 1));
    }

    /// Proof-less admissions are spaced OPEN_ADMIT_GAP_US apart (each is an ECDH); the
    /// throttled joiner gets in on its next request.
    #[test]
    fn open_admissions_are_rate_limited() {
        let mut m = open_member(1);
        let (mut j1, mut j2) = (discoverer(2), discoverer(3));
        let adv = m.advert();
        j1.hear(10, 1, &adv);
        j2.hear(10, 1, &adv);
        let r1 = j1.poll(20).unwrap();
        let r2 = j2.poll(20).unwrap();
        assert!(m.hear(30, 2, &r1).0.is_some());
        assert_eq!(m.hear(40, 3, &r2).0, None, "throttled");
        assert_eq!(m.m.stats.open_throttled, 1);
        let adv = m.advert();
        j2.hear(50, 1, &adv);
        let r2 = j2.poll(20 + JOIN_RETRY_US).expect("retries");
        let acc = m.hear(30 + JOIN_RETRY_US, 3, &r2).0.expect("admitted on the retry");
        assert_eq!(j2.hear(40 + JOIN_RETRY_US, 1, &acc).1, Note::KeysChanged);
    }

    /// A closed mesh switched open admits without approval; switched back, it lists the
    /// joiner for approval again.
    #[test]
    fn set_mode_open_then_closed() {
        let mut m = Dev::new(1);
        m.m.provision(&Credentials { mesh_key: Some((3, [0x33; 16])), ..creds(true) }, ProvisionSource::App, 0);
        assert_eq!(m.m.on_command(0, &Command::SetMode { mode: Mode::Open, generation: 100 }), Note::StateChanged);
        let mut j = discoverer(2);
        let adv = m.advert();
        assert_eq!(j.hear(10, 1, &adv).1, Note::Discovered(MESH));
        let req = j.poll(20).unwrap();
        assert!(m.hear(30, 2, &req).0.is_some());
        m.m.on_command(40, &Command::SetMode { mode: Mode::Closed, generation: 101 });
        let mut k = Dev::new(3);
        k.m.provision(&creds(false), ProvisionSource::Factory, 0);
        let adv = m.advert();
        k.hear(50, 1, &adv);
        let req = k.poll(SEARCH_US).unwrap();
        let (o, note) = m.hear(SEARCH_US + 1, 3, &req);
        assert_eq!(o, None);
        assert!(matches!(note, Note::Pending(_)));
    }

    /// A gateway repeats its commands. Each copy wrote the 820 B of mesh.bin again (HITL: 160
    /// times in 10 minutes of invites): only one that changes what is stored may.
    #[test]
    fn a_repeated_command_is_not_stored_again() {
        let mut d = Dev::new(5);
        d.m.provision(&creds(true), ProvisionSource::Factory, 0);
        let lamp = |b: u8| Command::Admit { node: 7, key_hash: [b; 8] };
        let stored = d.m.state.unwrap().encode();
        for k in 0..12 {
            assert_eq!(d.m.on_command(k, &lamp(1)), Note::None);
        }
        assert!(d.m.admitted.iter().flatten().any(|(k, _)| *k == [1; 8]), "admitted all the same");
        assert!(d.m.state.unwrap().encode() == stored, "nothing to store");
        let groups = Command::AssignGroups { node: 5, groups: Groups::from_slice(&[1, 2]) };
        assert_eq!((d.m.on_command(20, &groups), d.m.on_command(21, &groups)), (Note::StateChanged, Note::None));
        // Locked: a lamp let in is on the stored list, once.
        let g = d.m.state.unwrap().generation;
        d.m.on_command(22, &Command::SetMode { mode: Mode::Locked, generation: g + 1 });
        assert_eq!((d.m.on_command(23, &lamp(1)), d.m.on_command(24, &lamp(1))), (Note::StateChanged, Note::None));
        let mut hashes = [[0u8; 8]; Command::ALLOW_BATCH];
        (hashes[0], hashes[1]) = ([1; 8], [2; 8]);
        let list = Command::AllowListAdd { hashes, n: 2 };
        assert_eq!((d.m.on_command(25, &list), d.m.on_command(26, &list)), (Note::StateChanged, Note::None));
    }

    #[test]
    fn commands() {
        let mut d = Dev::new(5);
        d.m.provision(&creds(true), ProvisionSource::Factory, 0);
        assert_eq!(d.m.on_command(0, &Command::AssignGroups { node: 6, groups: Groups::from_slice(&[1]) }), Note::None);
        assert_eq!(d.m.on_command(0, &Command::AssignGroups { node: 5, groups: Groups::from_slice(&[1, 2]) }), Note::StateChanged);
        assert_eq!(d.m.groups().as_slice(), &[1, 2]);
        let g = d.m.state.unwrap().generation;
        assert_eq!(d.m.on_command(0, &Command::SetMode { mode: Mode::Locked, generation: g + 1 }), Note::StateChanged);
        assert_eq!(d.m.mode(), Some(Mode::Locked));
        assert_eq!(d.m.on_command(0, &Command::SetMode { mode: Mode::Open, generation: g }), Note::None, "stale");
        let mut hashes = [[0u8; 8]; Command::ALLOW_BATCH];
        hashes[0] = [1; 8];
        d.m.on_command(0, &Command::AllowListAdd { hashes, n: 1 });
        assert!(d.m.state.unwrap().allow.contains(&[1; 8]));
        let g = d.m.state.unwrap().generation;
        d.m.on_command(0, &Command::SetMode { mode: Mode::Closed, generation: g + 1 });
        assert!(d.m.state.unwrap().allow.is_empty(), "locked -> closed drops the allow-list");
    }
}
