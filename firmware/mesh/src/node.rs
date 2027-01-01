//! A mesh node over one backhaul: drives the ported `swarm_net` stack from the
//! [`Backhaul`] calls (design §3.1 item 1, §3.2).
//!
//! Upstream the UWB radio task called `Net::on_mesh` / `on_summary` / `on_fw_*` with each
//! frame it decoded and asked `Net::next_tx` for frames in its TDMA slot. A backhaul without
//! TDMA has no slots, so [`Node::tick`] runs a virtual slot timer (5 ms, the swarm's slot)
//! that drives the relay delays, and sends the node's Summary in a BEACON (the swarm sent it
//! in every POLL). The MAC's CSMA handles collisions.
//!
//! The backhaul's MTU sets the mesh payload limit ([`link::mesh_payload_for_mtu`]); the
//! mesh's capacity `P` (a const parameter of [`NetOf`]) sizes its buffers.
//!
//! Every frame passes a [`FrameGuard`] (M2): the security envelope ([`MeshSecurity`]) seals
//! each link frame on the way out and opens it on the way in, and its overhead comes off the
//! MTU before the payload is sized. [`Plain`] (no envelope) keeps M1's behaviour.
//!
//! [`MeshSecurity`]: crate::security::MeshSecurity

use swarm_net::net::NetOf;
use swarm_net::update::Flash;

use crate::backhaul::{Backhaul, BackhaulId, Flood, NodeId, RxMeta, TxClass};
use crate::envelope::Header;
use crate::link::{self, Frame, Reject, MIN_MTU, Here};
use crate::security::{FrameGuard, Opened, Plain};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NodeConfig {
    /// The virtual slot: relay delays count in these (the swarm's TDMA slot is 5 ms).
    pub slot_us: i64,
    /// Frames sent per slot at most (pacing; the swarm sent up to 3 per UWB slot).
    pub frames_per_slot: u8,
    /// How often the node's Summary goes out in a BEACON.
    pub beacon_us: i64,
    /// Bytes of each backhaul frame taken by anything around the link frame other than the
    /// guard (whose own overhead is added to this; the envelope is the guard's).
    pub frame_overhead: usize,
}

impl Default for NodeConfig {
    fn default() -> NodeConfig {
        NodeConfig { slot_us: 5_000, frames_per_slot: 3, beacon_us: 1_000_000, frame_overhead: 0 }
    }
}

/// The backhaul cannot carry the swarm's own frames.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MtuTooSmall {
    /// The backhaul's MTU less `frame_overhead`.
    pub mtu: usize,
    pub min: usize,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NodeStats {
    pub rx: u32,
    /// Malformed frames and other link versions.
    pub rx_rejected: u32,
    /// Well-formed frames that are not the mesh layer's (ranging).
    pub rx_not_mesh: u32,
    /// Our own frames heard back.
    pub rx_own: u32,
    pub tx: u32,
    pub beacons: u32,
    /// Frames dropped on `Busy` (see [`Backhaul::send`]).
    pub tx_busy: u32,
    /// Frames that did not encode (cannot happen within the MTU; counted, not panicked).
    pub tx_encode_failed: u32,
    /// Frames the guard would not seal (no key, counter spent).
    pub tx_unsealed: u32,
    /// Frames the guard dropped (bad MIC, replay, foreign mesh; the guard's stats say which).
    pub rx_guarded: u32,
    /// Plain frames handed to the caller ([`Node::poll_rx`]) or, from `tick`, dropped.
    pub rx_plain: u32,
    /// `tick` calls skipped because the scratch buffer was shorter than `scratch_len()`.
    pub scratch_short: u32,
    /// Time beacons sent and received (M4).
    pub time_tx: u32,
    pub time_rx: u32,
}

/// What [`Node::poll_rx`] did with one received frame.
#[derive(Debug, PartialEq, Eq)]
pub enum Rx<'a> {
    /// Nothing received.
    Idle,
    /// A link frame, fed to the mesh (or dropped and counted).
    Handled,
    /// A plain frame (membership traffic) for the caller.
    Plain { meta: RxMeta, header: Header, body: &'a [u8] },
    /// A time beacon from neighbour `src` (opened; M4) for the caller.
    Time { meta: RxMeta, src: NodeId, body: &'a [u8], here: Here },
    /// A ranging message from neighbour `src` to this node (opened) for the caller.
    Range { meta: RxMeta, src: NodeId, body: &'a [u8] },
}

/// What [`Node::on_rx`] hands up instead of feeding the mesh.
#[derive(Debug, PartialEq, Eq)]
pub enum Up<'f> {
    Plain(Header, &'f [u8]),
    Time(NodeId, &'f [u8], Here),
    Range(NodeId, &'f [u8]),
}

pub struct Node<B: Backhaul, const P: usize, G: FrameGuard = Plain> {
    pub net: NetOf<P>,
    pub backhaul: B,
    pub guard: G,
    pub cfg: NodeConfig,
    pub stats: NodeStats,
    /// The backhaul MTU less `frame_overhead` and the guard's overhead.
    mtu: usize,
    next_slot_us: Option<i64>,
    next_beacon_us: Option<i64>,
    /// The leg the last received frame came on.
    pub last_backhaul: BackhaulId,
}

impl<B: Backhaul, const P: usize> Node<B, P, Plain> {
    /// Wrap `net` around `backhaul` without an envelope (M1).
    pub fn new(net: NetOf<P>, backhaul: B, cfg: NodeConfig) -> Result<Node<B, P, Plain>, MtuTooSmall> {
        Self::with_guard(net, backhaul, Plain, cfg)
    }
}

impl<B: Backhaul, const P: usize, G: FrameGuard> Node<B, P, G> {
    /// The largest body `Net::next_tx` produces at capacity `P`.
    pub const BODY_MAX: usize = NetOf::<P>::MAX_FRAME;
    /// The largest link frame this node builds.
    pub const FRAME_MAX: usize = link::link_overhead(true, Self::BODY_MAX) + Self::BODY_MAX;

    /// Wrap `net` around `backhaul` behind `guard`: the mesh payload limit comes from the
    /// backhaul's MTU less the guard's overhead.
    pub fn with_guard(net: NetOf<P>, backhaul: B, guard: G, cfg: NodeConfig) -> Result<Node<B, P, G>, MtuTooSmall> {
        let mut n = core::mem::MaybeUninit::<Self>::uninit();
        // SAFETY: init_in writes every field on Ok; on Err it wrote nothing.
        unsafe {
            Self::init_in(n.as_mut_ptr(), |p| p.write(net), backhaul, guard, cfg)?;
            Ok(n.assume_init())
        }
    }

    /// [`Node::with_guard`] built in place at `dst`, the net written by `net` (given its
    /// slot): firmware builds a ~16 KB `MeshStack` this way without ~50 KB of stack
    /// temporaries (mesh M3: a by-value build overflowed a 40 KB task stack).
    ///
    /// # Safety
    /// `dst` is valid for writes; on `Ok` every field is initialised, on `Err` none is and
    /// `net` was not called. `net` must initialise its slot.
    pub unsafe fn init_in(dst: *mut Self, net: impl FnOnce(*mut NetOf<P>), backhaul: B, guard: G, cfg: NodeConfig) -> Result<(), MtuTooSmall> {
        Self::init_in_with(dst, net, |p| p.write(backhaul), |p, _| p.write(guard), cfg)
    }

    /// [`Node::init_in`] with the backhaul and the guard built in place too: `backhaul`
    /// initialises its slot, then `guard` its own, given the backhaul's MTU. Nothing big is
    /// ever a by-value temporary on the caller's stack (firmware: the mesh is built on the
    /// tick's 14 KB stack).
    ///
    /// # Safety
    /// As [`Node::init_in`]; `backhaul` and `guard` must initialise their slots. On `Err`
    /// both are dropped again and `net` was not called.
    pub unsafe fn init_in_with(
        dst: *mut Self,
        net: impl FnOnce(*mut NetOf<P>),
        backhaul: impl FnOnce(*mut B),
        guard: impl FnOnce(*mut G, usize),
        cfg: NodeConfig,
    ) -> Result<(), MtuTooSmall> {
        use core::ptr::addr_of_mut;
        let bp = addr_of_mut!((*dst).backhaul);
        backhaul(bp);
        let gp = addr_of_mut!((*dst).guard);
        guard(gp, (*bp).mtu());
        let mtu = (*bp).mtu().saturating_sub(cfg.frame_overhead + (*gp).overhead());
        if mtu < MIN_MTU {
            core::ptr::drop_in_place(gp);
            core::ptr::drop_in_place(bp);
            return Err(MtuTooSmall { mtu, min: MIN_MTU });
        }
        let np = addr_of_mut!((*dst).net);
        net(np);
        (*np).mesh.set_max_payload(link::mesh_payload_for_mtu(mtu));
        addr_of_mut!((*dst).cfg).write(cfg);
        addr_of_mut!((*dst).stats).write(NodeStats::default());
        addr_of_mut!((*dst).mtu).write(mtu);
        addr_of_mut!((*dst).next_slot_us).write(None);
        addr_of_mut!((*dst).next_beacon_us).write(None);
        addr_of_mut!((*dst).last_backhaul).write(BackhaulId(0));
        Ok(())
    }

    /// The link-frame MTU this node sizes frames for (the backhaul's, less overheads).
    pub fn mtu(&self) -> usize {
        self.mtu
    }

    /// The largest app payload this node sends or relays: the smaller of the mesh capacity
    /// `P` and what the backhaul MTU carries.
    pub fn max_payload(&self) -> usize {
        self.net.mesh.max_payload()
    }

    /// Bytes of scratch [`Node::tick`] needs: a received frame (up to the backhaul's MTU) or
    /// a body, its link frame and the sealed frame.
    pub fn scratch_len(&self) -> usize {
        let tx = Self::BODY_MAX + Self::FRAME_MAX + self.backhaul.mtu();
        let rx = self.backhaul.mtu();
        if rx > tx {
            rx
        } else {
            tx
        }
    }

    /// One received backhaul frame (for backhauls that hand frames over themselves; `tick`
    /// drains [`Backhaul::recv`] through this). The guard opens it in place; a link frame
    /// goes to the mesh, a plain frame comes back to the caller.
    pub fn on_rx<'f>(&mut self, now_us: i64, frame: &'f mut [u8], meta: &RxMeta, flash: &mut dyn Flash) -> Option<Up<'f>> {
        // The sealing node, from the clear header (the guard opens the frame in place).
        let src = crate::envelope::Header::decode(frame).map(|h| h.src);
        match self.guard.open(now_us, frame) {
            Opened::Link(r) => {
                // Opened: its sender is a member, and only now a neighbour (Backhaul::links).
                if let Ok(src) = src {
                    self.backhaul.opened(now_us, meta, src);
                }
                let frame: &'f [u8] = frame;
                self.on_link(&frame[r], meta, flash)
            }
            Opened::Plain { header, body } => {
                self.stats.rx_plain += 1;
                Some(Up::Plain(header, &frame[body]))
            }
            Opened::Dropped => {
                self.stats.rx_guarded += 1;
                None
            }
        }
    }

    /// One link frame (already opened). A time beacon or a ranging message is not the
    /// swarm's: it comes back (its sender and body) for the caller.
    pub fn on_link<'f>(&mut self, frame: &'f [u8], meta: &RxMeta, flash: &mut dyn Flash) -> Option<Up<'f>> {
        let r = match link::decode(frame) {
            Ok(r) => r,
            Err(Reject::NotMesh) => {
                self.stats.rx_not_mesh += 1;
                return None;
            }
            Err(_) => {
                self.stats.rx_rejected += 1;
                return None;
            }
        };
        let me = self.net.me();
        if r.src == me {
            self.stats.rx_own += 1;
            return None;
        }
        self.stats.rx += 1;
        let t = meta.rx_us;
        match r.frame {
            Frame::Mesh(b) => {
                // A packet that came over a BLE link never goes back over it.
                if meta.backhaul == crate::ble_leg::BLE_BACKHAUL {
                    if let (Some(h), Some(leg)) = (swarm_net::mesh::Header::peek(b), self.backhaul.ble_leg()) {
                        leg.note_from_link(Flood::of(&h, 0).key);
                    }
                }
                self.net.on_mesh(t, b, meta.rssi_dbm as f32, flash)
            }
            Frame::FwRequest { dest, payload } => {
                if dest == me {
                    self.net.on_fw_request(t, payload);
                }
            }
            Frame::FwData(b) => self.net.on_fw_data(t, b, flash),
            Frame::FwManifest(b) => self.net.on_fw_manifest(b, flash),
            Frame::Summary(s) => self.net.on_summary(t, r.src, s),
            Frame::Time { body, here } => {
                self.stats.time_rx += 1;
                return Some(Up::Time(r.src, body, here));
            }
            Frame::Range { dest, payload } => {
                if dest == me {
                    return Some(Up::Range(r.src, payload));
                }
            }
        }
        None
    }

    /// Receive one frame from the backhaul: a link frame goes to the mesh, a plain frame is
    /// returned (its bytes in `scratch`). `scratch` must hold the backhaul's MTU.
    pub fn poll_rx<'s>(&mut self, now_us: i64, flash: &mut dyn Flash, scratch: &'s mut [u8]) -> Rx<'s> {
        let Some(meta) = self.backhaul.recv(scratch) else { return Rx::Idle };
        self.last_backhaul = meta.backhaul;
        let len = meta.len.min(scratch.len());
        match self.on_rx(now_us, &mut scratch[..len], &meta, flash) {
            Some(Up::Plain(header, body)) => Rx::Plain { meta, header, body },
            Some(Up::Time(src, body, here)) => Rx::Time { meta, src, body, here },
            Some(Up::Range(src, body)) => Rx::Range { meta, src, body },
            None => Rx::Handled,
        }
    }

    /// Send a time beacon body (one hop, broadcast, sealed; [`TxClass::Time`] so the
    /// backhaul stamps its completion). `frame` and `sealed` are scratch for the link frame
    /// and the envelope.
    pub fn send_time(&mut self, now_us: i64, body: &[u8], here: Here, frame: &mut [u8], sealed: &mut [u8]) -> bool {
        self.send_time_to(now_us, None, body, here, frame, sealed)
    }

    /// [`Node::send_time`] to one neighbour (a BLE link's peer: the link carries it alone).
    #[allow(clippy::too_many_arguments)]
    pub fn send_time_to(&mut self, now_us: i64, dst: Option<NodeId>, body: &[u8], here: Here, frame: &mut [u8], sealed: &mut [u8]) -> bool {
        if !self.guard.can_seal() {
            return false;
        }
        let Some(m) = link::encode(self.net.me(), Frame::Time { body, here }, frame) else {
            self.stats.tx_encode_failed += 1;
            return false;
        };
        let Some(k) = self.guard.seal(now_us, &frame[..m], sealed) else {
            self.stats.tx_unsealed += 1;
            return false;
        };
        match self.backhaul.send_class(&sealed[..k], dst, TxClass::Time) {
            Ok(()) => {
                self.stats.tx += 1;
                self.stats.time_tx += 1;
                true
            }
            Err(_) => {
                self.stats.tx_busy += 1;
                false
            }
        }
    }

    /// Send a ranging message body to neighbour `dest` (one hop, unicast, sealed,
    /// [`TxClass::Range`]). `frame` and `sealed` are scratch for the link frame and the
    /// envelope.
    pub fn send_range(&mut self, now_us: i64, dest: NodeId, body: &[u8], frame: &mut [u8], sealed: &mut [u8]) -> bool {
        if !self.guard.can_seal() {
            return false;
        }
        let Some(m) = link::encode(self.net.me(), Frame::Range { dest, payload: body }, frame) else {
            self.stats.tx_encode_failed += 1;
            return false;
        };
        let Some(k) = self.guard.seal(now_us, &frame[..m], sealed) else {
            self.stats.tx_unsealed += 1;
            return false;
        };
        match self.backhaul.send_class(&sealed[..k], Some(dest), TxClass::Range) {
            Ok(()) => {
                self.stats.tx += 1;
                true
            }
            Err(_) => {
                self.stats.tx_busy += 1;
                false
            }
        }
    }

    /// Send a plain frame (membership traffic, one hop, broadcast) through the guard.
    pub fn send_plain(&mut self, body: &[u8], scratch: &mut [u8]) -> bool {
        let Some(n) = self.guard.seal_plain(body, scratch) else {
            self.stats.tx_unsealed += 1;
            return false;
        };
        match self.backhaul.send_class(&scratch[..n], None, TxClass::Discovery) {
            Ok(()) => {
                self.stats.tx += 1;
                true
            }
            Err(_) => {
                self.stats.tx_busy += 1;
                false
            }
        }
    }

    /// Run the node: drain received frames (plain frames are counted and dropped: use
    /// [`Node::poll_rx`] to handle them), then [`Node::run_slot`]. Call often (every slot or
    /// faster). `scratch` must hold `scratch_len()` bytes.
    pub fn tick(&mut self, now_us: i64, flash: &mut dyn Flash, scratch: &mut [u8]) {
        if scratch.len() < self.scratch_len() {
            self.stats.scratch_short += 1;
            return;
        }
        while self.poll_rx(now_us, flash, scratch) != Rx::Idle {}
        self.run_slot(now_us, flash, scratch);
    }

    /// Make the next [`Node::run_slot`] a slot boundary: something just queued goes out in
    /// that call instead of waiting for the slot timer.
    pub fn slot_now(&mut self) {
        self.next_slot_us = None;
    }

    /// Send the next beacon at `at_us` at the latest.
    pub fn beacon_by(&mut self, at_us: i64) {
        self.next_beacon_us = Some(self.next_beacon_us.map_or(at_us, |t| t.min(at_us)));
    }

    /// At each virtual slot boundary: advance the mesh's slot, do its housekeeping, send a
    /// due beacon and up to `frames_per_slot` frames, each sealed by the guard. Between
    /// boundaries only the mesh's timers run.
    pub fn run_slot(&mut self, now_us: i64, flash: &mut dyn Flash, scratch: &mut [u8]) {
        if scratch.len() < self.scratch_len() {
            self.stats.scratch_short += 1;
            return;
        }
        let next = *self.next_slot_us.get_or_insert(now_us);
        if now_us < next {
            self.net.poll(now_us, flash);
            return;
        }
        // Late by more than a slot (a long tick gap): restart the timer instead of bursting.
        let late = now_us - next >= self.cfg.slot_us;
        self.next_slot_us = Some(if late { now_us } else { next } + self.cfg.slot_us);
        self.net.on_my_slot();
        self.net.poll(now_us, flash);

        let me = self.net.me();
        let (body, rest) = scratch.split_at_mut(Self::BODY_MAX);
        let (frame, sealed) = rest.split_at_mut(Self::FRAME_MAX);
        let beacon_due = now_us >= *self.next_beacon_us.get_or_insert(now_us);
        if beacon_due && self.backhaul.may_send(now_us) && self.guard.can_seal() {
            let (s, n) = self.net.summary();
            if let Some(m) = link::encode(me, Frame::Summary(&s[..n]), frame) {
                if let Some(k) = self.guard.seal(now_us, &frame[..m], sealed) {
                    if self.backhaul.send_class(&sealed[..k], None, TxClass::Discovery).is_ok() {
                        self.stats.beacons += 1;
                        // Up to a quarter of the period early, varying per node and beacon, so
                        // nodes that powered up together never beacon in step.
                        let j = (me as u32).wrapping_mul(2_654_435_761).wrapping_add(self.stats.beacons.wrapping_mul(40_503)) as i64;
                        let jitter = j.rem_euclid((self.cfg.beacon_us / 4).max(1));
                        self.next_beacon_us = Some(now_us + self.cfg.beacon_us - jitter);
                    }
                }
            }
        }
        for _ in 0..self.cfg.frames_per_slot {
            if !self.backhaul.may_send(now_us) {
                break;
            }
            let Some((kind, n)) = self.net.next_tx(now_us, body, flash) else { break };
            let f = Frame::from_tx(kind, &body[..n]);
            let Some(m) = link::encode(me, f, frame) else {
                self.stats.tx_encode_failed += 1;
                continue;
            };
            let Some(k) = self.guard.seal(now_us, &frame[..m], sealed) else {
                self.stats.tx_unsealed += 1;
                continue;
            };
            // A mesh packet says which packet it is, so a BLE link carries each once.
            let flood = match f {
                Frame::Mesh(b) => swarm_net::mesh::Header::peek(b).map(|h| Flood::of(&h, self.net.mesh.cfg.priority(h.port))),
                _ => None,
            };
            let r = match flood {
                Some(fl) => self.backhaul.send_flood(&sealed[..k], f.dst(), TxClass::Data, fl),
                None => self.backhaul.send_class(&sealed[..k], f.dst(), TxClass::Data),
            };
            match r {
                Ok(()) => self.stats.tx += 1,
                Err(_) => self.stats.tx_busy += 1,
            }
        }
    }
}
