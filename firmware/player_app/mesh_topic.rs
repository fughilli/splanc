//! Topics on the netstack player (docs/design/mesh-messaging.md §2-3): this member's
//! publications out, other members' topics into the uniform pool, and the neighbour topics.
//! A submodule of mesh_ffi.rs. The topic state ([`Topics`], ~2 KB) is a heap allocation of
//! its own ([`TopicSlot`]), not part of MESH ON's block: the block is what a re-form after
//! MESH OFF must find in one piece (mesh_ffi.rs `BLOCK_MAX`). It exists only on a lamp that
//! uses topics, made after the tick (loopTask; never on the frame path or in the stack's
//! receive) when the first of these happens:
//! - this member has something to publish (a running IMU, a local driver export, `MESH
//!   TOPIC fake on`), checked every [`TOPO_EVERY_US`];
//! - a topic packet arrives while a loaded effect subscribes to a topic from the mesh (the
//!   pool says so: `lm_topic_reads`). Without a subscriber the packet is dropped: nothing
//!   here would use its value;
//! - a `MESH TOPIC` setting, or a `MESH TOPICS` query (the console, the agent's
//!   list_topics): from then on this lamp records the publishers it hears.
//! It is freed with the mesh. If the heap has no room, topics stay unavailable until the next
//! MESH ON (logged once); the mesh itself is unaffected. The neighbour topics need none of
//! it: they are posted only while a loaded effect reads them, and `MESH TOPICS` works them
//! out when asked.
//!
//! - **Out.** One packet per pacer slot on [`Port::Topic`] carries the native IMU's `imu/*`
//!   (when a sensor runs, or `MESH TOPIC fake on`) and the topics local drivers export
//!   (`export vec3 spin : topic "rock/spin"`, uniform_pool.rs `lm_topic_local`). Sent on
//!   change at the pacer's rate (default 20 Hz), a keepalive every 500 ms otherwise. What does
//!   not fit goes in the next packet: the topic sent longest ago first ([`topic::Turns`]).
//!   Local scope (one hop) by default; `MESH TOPIC scope mesh` floods.
//! - **In.** A packet's records go to the pool's mailbox (`lm_topic_post`) with their age on
//!   this fixture's clock (mesh time stamps), and to the `MESH TOPICS` report.
//! - **Neighbours.** Every [`TOPO_EVERY_US`]: `mesh/peers` (live one-hop neighbours) and
//!   `mesh/nearest` (the nearest one's direction in this fixture's frame and its distance:
//!   the FTM range when ranged, else the room poses; -1 with neither), posted locally, never
//!   sent.

use splanc_mesh::ports::Port;
use splanc_mesh::topic::{self, imu, Header, Origins, Pacer, Scope, Turns, Writer};
use splanc_mesh::topo::{self, Link, PoseKnown, NEIGHBOURS};
use splanc_mesh::NodeId;

use crate::member_record as mr;
use crate::mesh_heap::HeapBox;
use crate::{Buf, Mesh, P};

/// What the loaded effects' topic-bound uniforms read (uniform_pool.rs `lm_topic_reads`).
pub const READS_MESH: u32 = 1;
pub const READS_PEERS: u32 = 2;
pub const READS_NEAREST: u32 = 4;

extern "C" {
    // uniform_pool.rs (docs/design/mesh-messaging.md §2.5).
    fn lm_topic_reads() -> u32;
    fn lm_topic_imu_sample(out: *mut f32, cap: u32) -> u32;
    fn lm_topic_post(name: *const u8, name_len: usize, vals: *const f32, n: usize, origin: u16, at_us: i64) -> bool;
    fn lm_topic_forget_mesh();
    fn lm_topic_local(k: u32, name: *mut u8, name_len: *mut u8, vals: *mut f32, gen: *mut u32) -> u32;
    fn lm_topic_mb_stats(posted: *mut u32, full: *mut u32);
    fn lm_topic_pub(hz: *mut u32, mesh_scope: *mut bool, prefix: *mut u8, prefix_len: *mut u8) -> u32;
}

/// Local driver topics tracked (uniform_pool.rs `OUT_CAP`).
const LOCAL: usize = 4;
/// Topics this member can publish: the IMU's, then its drivers'.
const IMU: usize = imu::TOPICS.len();
const OWN: usize = IMU + LOCAL;
/// Topics a receiver lists in `MESH TOPICS` (the first heard keep their rows).
pub const SEEN: usize = 8;
/// The neighbour topics' period.
pub const TOPO_EVERY_US: i64 = 250_000;
/// `mesh/nearest`'s distance with neither a range nor poses.
pub const NO_DISTANCE: f32 = -1.0;

#[derive(Clone, Copy, Default)]
pub(crate) struct Seen {
    name: [u8; topic::NAME_MAX],
    name_len: u8,
    width: u8,
    origin: NodeId,
    n: u32,
    last_us: i64,
}

/// Where MESH ON's block keeps the topic state: a pointer to its allocation (none until the
/// first use), and one word: the neighbour topics' last period and two flags. 8 B on the
/// riscv32 players, which puts MESH ON's block back where it was before topics (BLOCK_MAX).
/// All-zero bytes are the empty slot (the block is built zeroed).
#[derive(Default)]
pub(crate) struct TopicSlot {
    st: Option<HeapBox<Topics>>,
    /// [`SLOT_FAILED`], [`SLOT_WANTED`], and the low bits: the last [`TOPO_EVERY_US`] period
    /// the neighbour topics / publisher check ran in (uptime / period, wrapping in ~8 years).
    bits: u32,
}

/// The allocation failed: topics stay unavailable until the next MESH ON.
const SLOT_FAILED: u32 = 1 << 31;
/// A topic packet arrived before the state existed (dropped: the next one is kept).
const SLOT_WANTED: u32 = 1 << 30;
const SLOT_PERIOD: u32 = SLOT_WANTED - 1;

impl TopicSlot {
    pub(crate) fn get(&self) -> Option<&Topics> {
        self.st.as_deref()
    }

    pub(crate) fn get_mut(&mut self) -> Option<&mut Topics> {
        self.st.as_deref_mut()
    }

    pub(crate) fn failed(&self) -> bool {
        self.bits & SLOT_FAILED != 0
    }

    /// The tick's receive saw a topic packet with no state to stash it in.
    pub(crate) fn want(&mut self) {
        self.bits |= SLOT_WANTED;
    }

    fn take_wanted(&mut self) -> bool {
        let w = self.bits & SLOT_WANTED != 0;
        self.bits &= !SLOT_WANTED;
        w
    }

    /// True once per [`TOPO_EVERY_US`] period.
    fn new_period(&mut self, now_us: i64) -> bool {
        let p = (now_us / TOPO_EVERY_US) as u32 & SLOT_PERIOD;
        if p == self.bits & SLOT_PERIOD {
            return false;
        }
        self.bits = (self.bits & !SLOT_PERIOD) | p;
        true
    }
}

/// The topic state, allocated on first use (after the tick: loopTask, below render). False if
/// it does not exist and cannot be made.
pub(crate) fn ensure(m: &mut Mesh) -> bool {
    if m.topics.st.is_some() {
        return true;
    }
    if m.topics.failed() {
        return false;
    }
    // SAFETY: init_in_place writes a whole Topics into the fresh allocation.
    match unsafe { HeapBox::new_in_place(Topics::init_in_place) } {
        Some(b) => {
            m.topics.st = Some(b);
            true
        }
        None => {
            m.topics.bits |= SLOT_FAILED;
            let n = core::mem::size_of::<Topics>();
            m.log(format_args!("[mesh] topics: no room for their state ({n} B): unavailable until the next MESH ON"));
            false
        }
    }
}

/// A member's topic state (console `MESH TOPIC ...`, `MESH TOPICS`): on the heap, in its
/// [`TopicSlot`].
pub(crate) struct Topics {
    pub(crate) pacer: Pacer,
    pub(crate) scope: Scope,
    /// Synthetic IMU values (the HITL's IMU on a rig without one).
    pub(crate) fake: bool,
    seq: u16,
    /// The IMU's event counters last sent (a step goes at the next slot).
    events: [f32; 2],
    /// Local driver topics' change counters last sent.
    local_gen: [u32; LOCAL],
    pub(crate) tx: u32,
    pub(crate) tx_refused: u32,
    pub(crate) tx_bytes: u32,
    pub(crate) tx_records: u32,
    pub(crate) rx: Origins,
    /// Packets from this node itself (never applied).
    pub(crate) rx_self: u32,
    /// Records the pool's mailbox was too busy to take.
    pub(crate) post_busy: u32,
    pub(crate) seen: [Seen; SEEN],
    /// Topic packets copied out of the stack's tick, applied after it ([`drain_inbox`]).
    /// Here rather than in `ns_mesh_tick`'s frame: that frame is the base of the deepest
    /// tick path (blobs -> session crypto), which the front end's 15 KB meshtick stack
    /// carries (frontend_stack_bound_test).
    pub(crate) inbox: [Option<Inbound>; 4],
    /// The set_topic{publish} generation applied (uniform_pool.rs `lm_topic_pub`).
    pub_gen: u32,
    /// Put before every published name (`rock/`): set_topic{publish}.
    pub(crate) prefix: [u8; mr::PREFIX],
    pub(crate) prefix_len: u8,
    /// When each own topic last went out (the IMU's, then the drivers').
    turns: Turns<OWN>,
    /// Each own topic's sends in the current rate window, its start, and the last window's
    /// rates x10.
    win_n: [u8; OWN],
    win_start_us: i64,
    rate_x10: [u16; OWN],
}

/// The publish rate's window.
const RATE_WINDOW_US: i64 = 2_000_000;

impl Default for Topics {
    fn default() -> Self {
        Topics {
            pacer: Pacer::default(),
            scope: Scope::Local,
            fake: false,
            seq: 0,
            events: [0.0; 2],
            local_gen: [0; LOCAL],
            tx: 0,
            tx_refused: 0,
            tx_bytes: 0,
            tx_records: 0,
            rx: Origins::default(),
            rx_self: 0,
            post_busy: 0,
            seen: [Seen::default(); SEEN],
            inbox: [None; 4],
            pub_gen: 0,
            prefix: [0; mr::PREFIX],
            prefix_len: 0,
            turns: Turns::default(),
            win_n: [0; OWN],
            win_start_us: 0,
            rate_x10: [0; OWN],
        }
    }
}

impl Topics {
    /// Initialise in place (no ~1 KB temporary on loopTask's stack): every field is plain
    /// integers or arrays of them, valid as zero bytes, except the few written after.
    ///
    /// # Safety
    /// `p` points at writable, uninitialised memory for a `Topics`.
    pub(crate) unsafe fn init_in_place(p: *mut Topics) {
        use core::ptr::addr_of_mut as f;
        p.write_bytes(0, 1);
        f!((*p).pacer).write(Pacer::default());
        f!((*p).scope).write(Scope::Local);
        f!((*p).fake).write(false);
        for i in 0..4 {
            f!((*p).inbox[i]).write(None);
        }
    }

    /// Reset the receive side (console `MESH TOPIC reset`).
    pub(crate) fn reset_rx(&mut self) {
        self.rx = Origins::default();
        self.rx_self = 0;
        self.post_busy = 0;
        self.seen = [Seen::default(); SEEN];
    }
}

/// The topic state, or return: every function below runs only once it exists.
macro_rules! st {
    ($m:expr) => {
        match $m.topics.st.as_deref_mut() {
            Some(t) => t,
            None => return,
        }
    };
}

/// Copy a received topic packet out of the tick (the tick borrows the stack): up to 4 per tick,
/// the newest kept.
pub(crate) type Inbound = (NodeId, u8, [u8; P]);

pub(crate) fn stash(inb: &mut [Option<Inbound>; 4], origin: NodeId, body: &[u8]) {
    let i = inb.iter().position(|s| s.is_none()).unwrap_or_else(|| {
        inb.rotate_left(1);
        inb.len() - 1
    });
    let mut b = [0u8; P];
    let n = body.len().min(P);
    b[..n].copy_from_slice(&body[..n]);
    inb[i] = Some((origin, n as u8, b));
}

/// The packets [`stash`]ed during the tick, in order, through [`rx`].
// Out of line, like rx / tx / neighbours: what it copies stays off ns_mesh_tick's frame.
#[inline(never)]
pub(crate) fn drain_inbox(m: &mut Mesh, now_us: i64) {
    // A packet came with no state to keep it: worth one only if a loaded effect subscribes.
    if m.topics.take_wanted() && reads() & READS_MESH != 0 {
        ensure(m);
    }
    for i in 0..4 {
        let Some((origin, n, b)) = m.topics.get_mut().and_then(|t| t.inbox[i].take()) else { continue };
        rx(m, now_us, origin, &b[..n as usize]);
    }
}

/// A received topic packet: counted per origin, its records into the pool with their age.
// Out of line: its packet buffers stay off ns_mesh_tick's frame, which the deepest tick
// path (blobs -> session crypto) carries (the front end's 15 KB meshtick stack bound).
#[inline(never)]
pub(crate) fn rx(m: &mut Mesh, now_us: i64, origin: NodeId, body: &[u8]) {
    if m.topics.get().is_none() {
        return;
    }
    if origin == m.stack.me() {
        st!(m).rx_self += 1;
        return;
    }
    let mesh_now = m.stack.time.synced().then(|| m.stack.time.mesh_us(now_us));
    // Validate first (decode delivers nothing from a bad packet), then accept by sequence.
    let Some((h, _)) = topic::decode(body, |_, _| {}) else {
        st!(m).rx.bad += 1;
        return;
    };
    let lat = mesh_now.and_then(|t| h.latency_us(t));
    let first = st!(m).rx.o.iter().all(|s| s.rx == 0 || s.origin != origin);
    if !st!(m).rx.slot(origin).accept(origin, h.seq, now_us, lat) {
        return;
    }
    if first {
        m.log(format_args!("[mesh] topic rx first from={origin:04x} seq={} lat_us={}", h.seq, lat.unwrap_or(-1)));
    }
    // A negative latency (a clock step) or none: produced now.
    let at = now_us - lat.unwrap_or(0).max(0) as i64;
    let t = st!(m);
    let mut busy = 0;
    topic::decode(body, |name, vals| {
        // SAFETY: loop task (the pool's one poster); pointers valid for the call.
        if !unsafe { lm_topic_post(name.as_ptr(), name.len(), vals.as_ptr(), vals.len(), origin, at) } {
            busy += 1;
        }
        note_seen(&mut t.seen, name, vals.len(), origin, now_us);
    });
    t.post_busy += busy;
}

fn note_seen(seen: &mut [Seen; SEEN], name: &[u8], width: usize, origin: NodeId, now_us: i64) {
    let i = seen
        .iter()
        .position(|s| s.name_len as usize == name.len() && &s.name[..name.len()] == name && s.origin == origin)
        .or_else(|| seen.iter().position(|s| s.name_len == 0));
    let Some(i) = i else { return };
    let s = &mut seen[i];
    s.name[..name.len()].copy_from_slice(name);
    s.name_len = name.len() as u8;
    s.width = width as u8;
    s.origin = origin;
    s.n += 1;
    s.last_us = now_us;
}

/// The publication settings set_topic{publish} gave (rate, scope, prefix), once per change.
fn apply_settings(t: &mut Topics) {
    let (mut hz, mut mesh, mut prefix, mut n) = (0u32, false, [0u8; mr::PREFIX], 0u8);
    // SAFETY: four out-params; loop task (the settings' only writer and reader).
    let gen = unsafe { lm_topic_pub(&mut hz, &mut mesh, prefix.as_mut_ptr(), &mut n) };
    if gen == 0 || gen == t.pub_gen {
        return;
    }
    t.pub_gen = gen;
    t.pacer.set_hz(hz);
    t.scope = if mesh { Scope::Mesh } else { Scope::Local };
    t.prefix = prefix;
    t.prefix_len = n.min(mr::PREFIX as u8);
}

/// `name` with this member's prefix into `buf`; None when the result is too long to publish.
fn prefixed<'a>(t: &Topics, name: &[u8], buf: &'a mut [u8; topic::NAME_MAX]) -> Option<&'a [u8]> {
    let p = t.prefix_len as usize;
    let n = p + name.len();
    if n > topic::NAME_MAX {
        return None;
    }
    buf[..p].copy_from_slice(&t.prefix[..p]);
    buf[p..n].copy_from_slice(name);
    Some(&buf[..n])
}

/// This member's publications: one packet per due pacer slot.
// Out of line: its packet buffers stay off ns_mesh_tick's frame (see `Topics::inbox`).
#[inline(never)]
pub(crate) fn tx(m: &mut Mesh, now_us: i64) {
    apply_settings(st!(m));
    // On a look at another channel (camp.rs) nobody of the group hears it: the slot stays open, and
    // the newest values go out once this lamp is back (a tap is a counter, so none is lost).
    if !st!(m).pacer.slot_open(now_us) || !m.stack.membership.is_member() || m.stack.camp.looking() {
        return;
    }
    // The IMU (or synthetic values).
    let imu_vals = if st!(m).fake {
        Some(imu::fake_vals(st!(m).seq))
    } else {
        let mut v = [0.0f32; imu::N_VALS];
        // SAFETY: v holds N_VALS floats.
        (unsafe { lm_topic_imu_sample(v.as_mut_ptr(), v.len() as u32) } as usize == v.len()).then_some(v)
    };
    // Local driver topics.
    let mut local: [([u8; topic::NAME_MAX + 1], u8, [f32; topic::VALS_MAX], u8, u32); LOCAL] =
        [([0; topic::NAME_MAX + 1], 0, [0.0; topic::VALS_MAX], 0, 0); LOCAL];
    let mut n_local = 0;
    for k in 0..LOCAL {
        let (name, nl, vals, w, gen) = &mut local[n_local];
        let mut l = 0u8;
        // SAFETY: the buffers hold NAME_MAX + 1 bytes (the pool's names are 24) and VALS_MAX
        // floats.
        let width = unsafe { lm_topic_local(k as u32, name.as_mut_ptr(), &mut l, vals.as_mut_ptr(), gen) };
        if width == 0 {
            break;
        }
        *nl = l;
        *w = width as u8;
        n_local += 1;
    }
    let (fake, events) = (st!(m).fake, st!(m).events);
    let changed_imu = imu_vals.is_some_and(|v| fake || imu::moving(&v) || [v[imu::EVENTS[0]], v[imu::EVENTS[1]]] != events);
    if imu_vals.is_none() && n_local == 0 {
        return;
    }
    // What can go out: a topic whose prefixed name is too long, or whose value is no number,
    // never can, and must not count as waiting.
    let t = st!(m);
    let now_ms = (now_us / 1000) as u32;
    let mut nb = [0u8; topic::NAME_MAX];
    let (mut own, mut changed_local, mut overdue) = (0u16, false, false);
    for k in 0..OWN {
        let ok = match k.checked_sub(IMU) {
            None => imu_vals.is_some_and(|v| {
                let (name, i, n) = imu::TOPICS[k];
                prefixed(t, name.as_bytes(), &mut nb).is_some() && v[i..i + n].iter().all(|x| x.is_finite())
            }),
            Some(l) => l < n_local && {
                let (name, nl, vals, w, gen) = &local[l];
                let ok = prefixed(t, &name[..*nl as usize], &mut nb).is_some_and(topic::valid_name)
                    && vals[..*w as usize].iter().all(|x| x.is_finite());
                changed_local |= ok && *gen != t.local_gen[l];
                ok
            },
        };
        if ok {
            own |= 1 << k;
            overdue |= t.turns.overdue(k, now_ms);
        }
    }
    if own == 0 || !t.pacer.due(now_us, changed_imu || changed_local || overdue) {
        return;
    }
    let stamp = m.stack.time.synced().then(|| m.stack.time.mesh_us(now_us));
    let mut b = [0u8; P];
    let cap = m.stack.node.max_payload().min(P);
    let Some(mut w) = Writer::new(&mut b[..cap], Header::new(st!(m).seq, stamp, st!(m).scope, st!(m).fake)) else {
        return;
    };
    // The topic that has waited longest first, then whatever else still fits.
    let (mut left, mut done) = (own, 0u16);
    while let Some(k) = st!(m).turns.next(left, now_ms) {
        left &= !(1 << k);
        let (name, vals) = match (k.checked_sub(IMU), &imu_vals) {
            (Some(l), _) => (&local[l].0[..local[l].1 as usize], &local[l].2[..local[l].3 as usize]),
            (None, Some(v)) => (imu::TOPICS[k].0.as_bytes(), &v[imu::TOPICS[k].1..][..imu::TOPICS[k].2]),
            (None, None) => continue,
        };
        if prefixed(st!(m), name, &mut nb).is_some_and(|full| w.push(full, vals)) {
            done |= 1 << k;
        }
    }
    if w.is_empty() {
        return;
    }
    let (len, records) = (w.len(), w.records());
    // A refusal (outbox full) waits for the next slot: the next values replace these.
    st!(m).pacer.sent(now_us);
    let r = match st!(m).scope {
        Scope::Local => m.stack.send_local(Port::Topic, &b[..len]),
        Scope::Mesh => m.stack.send(swarm_net::mesh::BROADCAST, Port::Topic, &b[..len], false),
    };
    match r {
        Ok(_) => {
            let t = st!(m);
            t.tx += 1;
            t.tx_bytes = t.tx_bytes.wrapping_add(len as u32);
            t.tx_records = t.tx_records.wrapping_add(records as u32);
            t.seq = t.seq.wrapping_add(1);
            t.turns.mark(done, now_ms);
            if now_us - t.win_start_us >= RATE_WINDOW_US {
                let span = (now_us - t.win_start_us).max(1);
                let first = t.win_start_us == 0;
                for (r, n) in t.rate_x10.iter_mut().zip(&mut t.win_n) {
                    *r = if first { 0 } else { (i64::from(*n) * 10_000_000 / span).min(i64::from(u16::MAX)) as u16 };
                    *n = 0;
                }
                t.win_start_us = now_us;
            }
            for k in (0..OWN).filter(|k| done & 1 << k != 0) {
                t.win_n[k] = t.win_n[k].saturating_add(1);
                if let Some(l) = k.checked_sub(IMU) {
                    t.local_gen[l] = local[l].4;
                }
            }
            if let Some(v) = imu_vals {
                // The counters whose topics went.
                for (e, i) in t.events.iter_mut().zip(imu::EVENTS) {
                    if imu::TOPICS.iter().enumerate().any(|(k, x)| x.1 == i && done & 1 << k != 0) {
                        *e = v[i];
                    }
                }
            }
        }
        Err(_) => st!(m).tx_refused += 1,
    }
}

/// What the loaded effects read from the mesh's topics (uniform_pool.rs).
fn reads() -> u32 {
    // SAFETY: a plain read of the pool's per-deck flags (loop task, where binds happen).
    unsafe { lm_topic_reads() }
}

/// Whether this member has a topic to publish: a running IMU (or synthetic values asked for:
/// they need the state already), or a local driver export.
fn has_publication() -> bool {
    let mut v = [0.0f32; imu::N_VALS];
    let (mut name, mut nl, mut vals, mut gen) = ([0u8; topic::NAME_MAX + 1], 0u8, [0.0f32; topic::VALS_MAX], 0u32);
    // SAFETY: the buffers hold N_VALS floats / NAME_MAX + 1 bytes / VALS_MAX floats / a u32.
    unsafe {
        lm_topic_imu_sample(v.as_mut_ptr(), v.len() as u32) as usize == v.len()
            || lm_topic_local(0, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) != 0
    }
}

/// This member's one-hop neighbours and the nearest one: (peers, [direction in this
/// fixture's frame, distance m]): the FTM range when ranged, else the room poses; distance
/// [`NO_DISTANCE`] with neither.
pub(crate) fn nearest(m: &Mesh, now_us: i64) -> (u8, [f32; 4]) {
    let mut links = [Link::default(); NEIGHBOURS];
    let n = m.stack.links(now_us, &mut links);
    let own = match m.stack.topo.pose {
        PoseKnown::Posed(p) => Some(p),
        _ => None,
    };
    // Nearest: the shortest measured range; else the closest posed peer; else the strongest.
    let mut best: Option<([f32; 3], f32)> = None;
    for l in &links[..n] {
        let pose_way = own.and_then(|o| match m.stack.peer_topo(now_us, l.node).map(|t| t.pose) {
            Some(PoseKnown::Posed(p)) => topo::toward(&o, &p),
            _ => None,
        });
        let range_m = l.range.map(|r| r.range_cm as f32 / 100.0);
        let cand = match (range_m, pose_way) {
            (Some(r), Some((d, _))) => Some((d, r)),
            (Some(r), None) => Some(([0.0; 3], r)),
            (None, Some(w)) => Some(w),
            (None, None) => None,
        };
        if let Some(c) = cand {
            if best.is_none_or(|b| c.1 < b.1) {
                best = Some(c);
            }
        }
    }
    let nearest = match best {
        Some((d, r)) => [d[0], d[1], d[2], r],
        None => [0.0, 0.0, 0.0, NO_DISTANCE],
    };
    (n as u8, nearest)
}

/// Every [`TOPO_EVERY_US`]: the topic state made for a member that has something to publish,
/// and the neighbour topics (`mesh/peers`, `mesh/nearest`) posted locally, each only while a
/// loaded effect reads it (they need no topic state).
// Out of line: its buffers stay off ns_mesh_tick's frame (see `Topics::inbox`).
#[inline(never)]
pub(crate) fn neighbours(m: &mut Mesh, now_us: i64) {
    if !m.topics.new_period(now_us) {
        return;
    }
    if m.topics.st.is_none() && !m.topics.failed() && m.stack.membership.is_member() && has_publication() {
        ensure(m);
    }
    let r = reads();
    if r & (READS_PEERS | READS_NEAREST) == 0 {
        return;
    }
    let (n, near) = nearest(m, now_us);
    // SAFETY: loop task; the arrays outlive the calls.
    unsafe {
        if r & READS_PEERS != 0 {
            let peers = [n as f32];
            lm_topic_post(b"mesh/peers".as_ptr(), 10, peers.as_ptr(), 1, 0, now_us);
        }
        if r & READS_NEAREST != 0 {
            lm_topic_post(b"mesh/nearest".as_ptr(), 12, near.as_ptr(), 4, 0, now_us);
        }
    }
}

/// Row `k` of this member's mesh topic records (member_record.rs, after the player's rows):
/// the PUBLISHER row, then each topic it publishes (the IMU's and its drivers', as sent last),
/// then each topic it heard, with that publisher's rate, loss and latency. False past the last.
pub(crate) fn member_row(m: &Mesh, k: usize, now_us: i64, out: &mut [u8; mr::SIZE]) -> bool {
    // No topic state yet (nothing published or heard since MESH ON): no rows.
    let Some(t) = m.topics.get() else { return false };
    if k == 0 {
        let hz = if m.stack.membership.is_member() { u16::from(t.pacer.hz) } else { 0 };
        *out = mr::publisher(hz, t.scope == Scope::Mesh, t.fake, t.tx, t.tx_refused, &t.prefix[..t.prefix_len as usize]);
        return true;
    }
    let scope = (t.scope == Scope::Mesh) as u8;
    let now_ms = (now_us / 1000) as u32;
    let mut i = k - 1;
    let mut nb = [0u8; topic::NAME_MAX];
    // Its own topics, each with its own age and rate: only those that did go out.
    for k in 0..OWN {
        let Some(age) = t.turns.age_ms(k, now_ms) else { continue };
        let (mut name, mut nl, mut vals, mut gen) = ([0u8; topic::NAME_MAX + 1], 0u8, [0.0f32; topic::VALS_MAX], 0u32);
        let (name, width) = match k.checked_sub(IMU) {
            None => (imu::TOPICS[k].0.as_bytes(), imu::TOPICS[k].2 as u32),
            Some(l) => {
                // SAFETY: the buffers hold NAME_MAX + 1 bytes and VALS_MAX floats (see tx).
                let w = unsafe { lm_topic_local(l as u32, name.as_mut_ptr(), &mut nl, vals.as_mut_ptr(), &mut gen) };
                (&name[..(nl as usize).min(topic::NAME_MAX)], w)
            }
        };
        let Some(full) = prefixed(t, name, &mut nb).filter(|_| width != 0) else { continue };
        if i == 0 {
            *out = mr::topic(&mr::Topic {
                role: mr::ROLE_PUBLISHES,
                width: width as u8,
                flags: scope,
                rate_x10: t.rate_x10[k],
                age_ms: Some(age.min(u32::MAX - 1)),
                name: full,
                ..mr::Topic::default()
            });
            return true;
        }
        i -= 1;
    }
    let Some(s) = t.seen.iter().filter(|s| s.name_len != 0).nth(i) else { return false };
    let r = t.rx.o.iter().find(|r| r.rx > 0 && r.origin == s.origin);
    *out = mr::topic(&mr::Topic {
        role: mr::ROLE_HEARD,
        width: s.width,
        flags: 0,
        origin: s.origin,
        rate_x10: r.map_or(0, |r| r.rate_x10().min(u32::from(u16::MAX)) as u16),
        age_ms: Some(((now_us - s.last_us).max(0) / 1000).min(i64::from(u32::MAX - 1)) as u32),
        lost: r.map_or(0, |r| r.lost.min(u32::from(u16::MAX)) as u16),
        lat_p50_ms: r.and_then(|r| r.lat_pct_ms(50)).map(|v| v.min(u32::from(u16::MAX - 1)) as u16),
        name: &s.name[..s.name_len as usize],
    });
    true
}

fn milli(v: f32) -> i32 {
    (v * 1000.0) as i32
}

/// The mesh is going off: its topic values stop being current.
pub(crate) fn forget() {
    // SAFETY: an atomic flag.
    unsafe { lm_topic_forget_mesh() };
}

/// `MESH TOPICS` (report group 8): line 0 what this member publishes, 1..=ORIGINS the
/// publishers heard, then one line per topic heard.
pub(crate) fn report(m: &Mesh, idx: u32, now: i64, w: &mut Buf<'_>) -> Option<core::fmt::Result> {
    use core::fmt::Write;
    let idx = idx as usize;
    let Some(t) = m.topics.get() else {
        // No room for it (a `MESH TOPICS` query makes it otherwise).
        let (peers, near) = nearest(m, now);
        return (idx == 0).then(|| {
            write!(w, "[mesh] topic state={} peers={peers} nearest_milli={},{},{},{}", if m.topics.failed() { "no_memory" } else { "none" }, milli(near[0]), milli(near[1]), milli(near[2]), milli(near[3]))
        });
    };
    if idx == 0 {
        let (mut posted, mut full) = (0u32, 0u32);
        // SAFETY: two out-params.
        unsafe { lm_topic_mb_stats(&mut posted, &mut full) };
        let (peers, nearest) = nearest(m, now);
        return Some(write!(
            w,
            "[mesh] topic tx hz={} scope={} fake={} tx={} refused={} bytes={} records={} seq={} peers={} nearest_milli={},{},{},{} mb_posted={} mb_full={} post_busy={}",
            t.pacer.hz,
            if t.scope == Scope::Local { "local" } else { "mesh" },
            t.fake as u8,
            t.tx,
            t.tx_refused,
            t.tx_bytes,
            t.tx_records,
            t.seq,
            peers,
            // Thousandths as integers: float formatting would pull ~15 KB of flash in.
            milli(nearest[0]),
            milli(nearest[1]),
            milli(nearest[2]),
            milli(nearest[3]),
            posted,
            full,
            t.post_busy,
        ));
    }
    let k = idx - 1;
    if k < topic::ORIGINS {
        let r = &t.rx.o[k];
        let avg = if r.lat_n > 0 { r.lat_sum_us / r.lat_n as i64 } else { -1 };
        let pct = |p| r.lat_pct_ms(p).map_or(-1, |v| v as i64);
        return Some(write!(
            w,
            "[mesh] topic rx k={k} n={} from={:04x} seq={} lost={} stale={} bad={} self={} rate_x10={} age_ms={} lat_n={} lat_min_us={} lat_avg_us={} lat_max_us={} lat_p50_ms={} lat_p95_ms={} lat_p99_ms={}",
            r.rx,
            r.origin,
            r.last_seq,
            r.lost,
            r.stale,
            t.rx.bad,
            t.rx_self,
            r.rate_x10(),
            if r.rx > 0 { (now - r.last_us) / 1000 } else { -1 },
            r.lat_n,
            if r.lat_n > 0 { r.lat_min_us } else { -1 },
            avg,
            if r.lat_n > 0 { r.lat_max_us } else { -1 },
            pct(50),
            pct(95),
            pct(99),
        ));
    }
    let s = t.seen.get(k - topic::ORIGINS)?;
    if s.name_len == 0 {
        return None;
    }
    let name = core::str::from_utf8(&s.name[..s.name_len as usize]).unwrap_or("?");
    Some(write!(w, "[mesh] topic name={name} width={} from={:04x} n={} age_ms={}", s.width, s.origin, s.n, (now - s.last_us) / 1000))
}
