//! The beat (docs/design/beat-mesh.md): the audio front end's onsets in, the mesh's `BEAT`
//! port in and out, and the `audio_bpm` / `audio_beat_phase` / `audio_beat` /
//! `audio_beat_conf` uniforms out, around one [`splanc_beat::Node`].
//!
//! **Who calls what.**
//! - The audio task: [`feed_onset`] every 10 ms hop (the audio contract; C:
//!   [`lm_beat_feed_onset`]), stamped with [`mesh_time_us`].
//! - The mesh (mesh_ffi.rs, C6 builds, loopTask): [`lm_beat_poll`] every tick with the mesh
//!   clock's offset, [`lm_beat_rx`] per `BEAT` packet, [`lm_beat_tx`] to drain what to send.
//! - The render task: [`frame_out`] (uniform_pool.rs), under the player mutex.
//!
//! **No locks that wait.** The node belongs to whichever of the audio task and the mesh
//! takes the try-lock [`OWNER`]; the other one's input waits in a lock-free single-producer
//! ring (hops from the audio task, packets from the mesh) for the owner's next pass, and
//! outbound bodies wait in a ring the mesh drains. The renderer (a small `Copy` value) is
//! published to the render task through a seqlock, as the sensor and clock snapshots are.
//!
//! **No RAM until there is a beat.** The node (≈9 KB on a C6, pooling 7 streams; ≈6 KB on
//! a C3 badge, its own microphone only) is allocated on the first hop or the first `BEAT`
//! packet; a fixture with no microphone and no neighbour with one never pays for it. With
//! no microphone a fixture still renders its neighbours' beat.
//!
//! **Mesh time.** Everything in the node is mesh time: local esp_timer + the offset the mesh
//! reports (0 with no mesh: a node alone simply runs on its own clock). A jump in that offset
//! (mesh time stepped: a join, a founding, a > 50 ms correction; mesh.md §6.2) is handed to
//! the node as a clock step, which re-anchors its beat instead of glitching it.

use core::ptr::{addr_of, addr_of_mut};
use core::sync::atomic::{fence, AtomicBool, AtomicPtr, AtomicU32, Ordering};

use splanc_beat::render::{BeatOut, Renderer};
use splanc_beat::wire::MAX_BODY;

use crate::clock_ffi::raw_mono_us;

/// The node: own + 6 neighbours' streams on mesh builds, its own alone elsewhere (the
/// concrete types keep its code in splanc_beat, built for size).
// The node: a mesh player with a microphone pools and tracks (`lm_beat_listen`: the
// :player_ffi_listen build, splanc.mini); one without only follows its neighbours' beat
// (no pool or tracker code in the image); no mesh (C3 badge, P4) tracks its own mic alone.
#[cfg(all(lm_mesh, lm_beat_listen))]
type BeatNode = splanc_beat::fw::MeshNode;
#[cfg(all(lm_mesh, not(lm_beat_listen)))]
type BeatNode = splanc_beat::fw::FollowerNode;
#[cfg(not(lm_mesh))]
type BeatNode = splanc_beat::fw::SoloNode;
/// Streams one node pools.
pub const STREAMS: usize = BeatNode::STREAMS;

/// An offset change bigger than this between two passes is a step, not a slew (slews move
/// ≤ 0.5 ms/s).
const STEP_DETECT_US: i64 = 2_000;
/// The owner's pass runs at most this often from the mesh's poll (hops run it every 10 ms).
const POLL_EVERY_US: i64 = 5_000;

// -- the node and its owner -----------------------------------------------------------------

static NODE: AtomicPtr<BeatNode> = AtomicPtr::new(core::ptr::null_mut());
/// The try-lock: whoever holds it owns the node (and the owner-only statics below).
static OWNER: AtomicBool = AtomicBool::new(false);
/// Owner-only: the mesh offset the node runs on, and the last pass.
static mut APPLIED_OFF: Option<i64> = None;
static mut LAST_PASS_US: i64 = i64::MIN;

#[cfg(target_os = "none")]
extern "C" {
    fn heap_caps_aligned_alloc(align: usize, size: usize, caps: u32) -> *mut u8;
}
#[cfg(target_os = "none")]
const CAPS_INTERNAL: u32 = (1 << 2) | (1 << 11);

#[cfg(target_os = "none")]
unsafe fn alloc_node() -> *mut BeatNode {
    heap_caps_aligned_alloc(core::mem::align_of::<BeatNode>(), core::mem::size_of::<BeatNode>(), CAPS_INTERNAL) as *mut BeatNode
}

#[cfg(not(target_os = "none"))]
extern "C" {
    fn posix_memalign(out: *mut *mut u8, align: usize, size: usize) -> i32;
}

#[cfg(not(target_os = "none"))]
unsafe fn alloc_node() -> *mut BeatNode {
    let mut p = core::ptr::null_mut();
    if posix_memalign(&mut p, core::mem::align_of::<BeatNode>().max(8), core::mem::size_of::<BeatNode>()) != 0 {
        return core::ptr::null_mut();
    }
    p as *mut BeatNode
}

// -- single-producer rings ------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Hop {
    t: i64,
    onset: f32,
    low: f32,
    level: f32,
}

const HOPS: usize = 16;
static mut HOP_Q: [Hop; HOPS] = [Hop { t: 0, onset: 0.0, low: 0.0, level: 0.0 }; HOPS];
static HOP_W: AtomicU32 = AtomicU32::new(0);
static HOP_R: AtomicU32 = AtomicU32::new(0);

#[derive(Clone, Copy)]
struct Body {
    origin: u16,
    len: u8,
    b: [u8; MAX_BODY],
}

const EMPTY_BODY: Body = Body { origin: 0, len: 0, b: [0; MAX_BODY] };
const RXQ: usize = 8;
static mut RX_Q: [Body; RXQ] = [EMPTY_BODY; RXQ];
static RX_W: AtomicU32 = AtomicU32::new(0);
static RX_R: AtomicU32 = AtomicU32::new(0);
const TXQ: usize = 4;
static mut TX_Q: [Body; TXQ] = [EMPTY_BODY; TXQ];
static TX_W: AtomicU32 = AtomicU32::new(0);
static TX_R: AtomicU32 = AtomicU32::new(0);

/// A packet arrived since the node was last created (the next pass creates it).
static HAVE_RX: AtomicBool = AtomicBool::new(false);
/// Dropped for a full ring (diagnostics).
static DROPPED: AtomicU32 = AtomicU32::new(0);

// -- seqlocked values -----------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Mesh {
    /// Mesh time − esp_timer (µs); 0 without mesh time.
    off: i64,
    ok: bool,
    me: u16,
}

static MESH_SEQ: AtomicU32 = AtomicU32::new(0);
static mut MESH: Mesh = Mesh { off: 0, ok: false, me: 0 };

/// The renderer and the mesh offset it runs on, published together: a frame never pairs a
/// clock re-anchored for a step with the offset from before it, or the other way round.
#[derive(Clone, Copy, PartialEq)]
struct Snap {
    r: Renderer,
    off: i64,
}

static SNAP_SEQ: AtomicU32 = AtomicU32::new(0);
static mut SNAP: Snap = Snap { r: Renderer::new(), off: 0 };
/// Render task only: the last snapshot read whole.
static mut SNAP_LAST: Snap = Snap { r: Renderer::new(), off: 0 };

/// The node's debug view (beat_debug pushes), republished by the owner every
/// [`DEBUG_EVERY_US`], with the mesh offset it was taken under.
static DEBUG_SEQ: AtomicU32 = AtomicU32::new(0);
static mut DEBUG: Option<(splanc_beat::node::DebugView, i64)> = None;
static mut DEBUG_AT_US: i64 = i64::MIN;
const DEBUG_EVERY_US: i64 = 100_000;

unsafe fn seq_write<T: Copy>(seq: &AtomicU32, dst: *mut T, v: T) {
    let s = seq.load(Ordering::Relaxed);
    seq.store(s.wrapping_add(1), Ordering::Relaxed);
    fence(Ordering::Release);
    core::ptr::write_volatile(dst, v);
    fence(Ordering::Release);
    seq.store(s.wrapping_add(2), Ordering::Release);
}

/// Bounded: a reader that preempted the writer mid-publish must not spin.
unsafe fn seq_read<T: Copy>(seq: &AtomicU32, src: *const T) -> Option<T> {
    for _ in 0..4 {
        let s1 = seq.load(Ordering::Acquire);
        if s1 & 1 == 0 {
            let v = core::ptr::read_volatile(src);
            fence(Ordering::Acquire);
            if seq.load(Ordering::Relaxed) == s1 {
                return Some(v);
            }
        }
    }
    None
}

unsafe fn mesh_state() -> Mesh {
    seq_read(&MESH_SEQ, addr_of!(MESH)).unwrap_or(Mesh { off: 0, ok: false, me: 0 })
}

// -- the audio contract ---------------------------------------------------------------------

/// Mesh time (µs) at esp_timer instant `local_us`: what [`feed_onset`] wants its hops
/// stamped with. Without a mesh it is `local_us`. Any task.
pub fn mesh_time_us(local_us: i64) -> i64 {
    // SAFETY: a seqlocked read.
    local_us + unsafe { mesh_state() }.off
}

/// C ABI over [`mesh_time_us`].
#[no_mangle]
pub extern "C" fn lm_beat_mesh_time_us(local_us: i64) -> i64 {
    mesh_time_us(local_us)
}

/// The audio contract: one 10 ms hop, captured at mesh time `t_mesh_us` (latency-
/// compensated), its half-wave-rectified spectral flux over all bands (`onset`) and below
/// ~200 Hz (`low_flux`), and its loudness 0..1 (`level`). The audio task; never blocks.
pub fn feed_onset(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32) {
    let w = HOP_W.load(Ordering::Relaxed);
    if w.wrapping_sub(HOP_R.load(Ordering::Acquire)) as usize >= HOPS {
        DROPPED.fetch_add(1, Ordering::Relaxed);
    } else {
        // SAFETY: the producer's slot (single producer: the audio task).
        unsafe { (*addr_of_mut!(HOP_Q))[w as usize % HOPS] = Hop { t: t_mesh_us, onset, low: low_flux, level } };
        HOP_W.store(w.wrapping_add(1), Ordering::Release);
    }
    // SAFETY: the owner pass takes the try-lock.
    unsafe { pass(raw_mono_us(), true, false) };
}

/// C ABI over [`feed_onset`].
#[no_mangle]
pub extern "C" fn lm_beat_feed_onset(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32) {
    feed_onset(t_mesh_us, onset, low_flux, level)
}

// -- the mesh's side ------------------------------------------------------------------------

/// The mesh's tick (loopTask): mesh time is `local + mesh_minus_local_us` while `mesh_ok`
/// (a member with mesh time), this node is `me`. Runs the node if it is free.
///
/// # Safety
/// The mesh's task only (the single writer of the mesh offset and of the RX ring).
#[no_mangle]
pub unsafe extern "C" fn lm_beat_poll(now_local_us: i64, mesh_minus_local_us: i64, mesh_ok: bool, me: u16) {
    let m = Mesh { off: if mesh_ok { mesh_minus_local_us } else { 0 }, ok: mesh_ok, me };
    let cur = mesh_state();
    if cur.off != m.off || cur.ok != m.ok || cur.me != m.me {
        seq_write(&MESH_SEQ, addr_of_mut!(MESH), m);
    }
    let rx = HAVE_RX.swap(false, Ordering::AcqRel);
    pass(now_local_us, rx, rx);
}

/// One `BEAT` packet from `origin` (the mesh's task).
///
/// # Safety
/// The mesh's task only; `body` points at `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_beat_rx(origin: u16, body: *const u8, len: u32) {
    if body.is_null() || len == 0 || len as usize > MAX_BODY {
        return;
    }
    let w = RX_W.load(Ordering::Relaxed);
    if w.wrapping_sub(RX_R.load(Ordering::Acquire)) as usize >= RXQ {
        DROPPED.fetch_add(1, Ordering::Relaxed);
        return;
    }
    let s = &mut (*addr_of_mut!(RX_Q))[w as usize % RXQ];
    s.origin = origin;
    s.len = len as u8;
    s.b[..len as usize].copy_from_slice(core::slice::from_raw_parts(body, len as usize));
    RX_W.store(w.wrapping_add(1), Ordering::Release);
    // Applied by the next pass (lm_beat_poll right after the mesh's tick); its first one
    // creates the node: a fixture with no microphone still renders its neighbours' beat.
    HAVE_RX.store(true, Ordering::Release);
}

/// The next body to broadcast one hop on `BEAT` (`MeshStack::send_local`): its length, or
/// 0 if there is none (or `cap` is too small).
///
/// # Safety
/// The mesh's task only (the single consumer); `out` points at `cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_beat_tx(out: *mut u8, cap: u32) -> u32 {
    let r = TX_R.load(Ordering::Relaxed);
    if r == TX_W.load(Ordering::Acquire) || out.is_null() {
        return 0;
    }
    let s = &(*addr_of!(TX_Q))[r as usize % TXQ];
    let n = s.len as usize;
    if n > cap as usize {
        return 0;
    }
    core::ptr::copy_nonoverlapping(s.b.as_ptr(), out, n);
    TX_R.store(r.wrapping_add(1), Ordering::Release);
    n as u32
}

// -- the owner's pass -----------------------------------------------------------------------

/// Take the node if it is free: apply a mesh clock step, the packets and hops waiting, the
/// timers; queue what it sends; publish its renderer. `alloc`: there is a reason to create
/// the node (a hop or a packet). `force`: run even within [`POLL_EVERY_US`].
unsafe fn pass(now_local: i64, alloc: bool, force: bool) {
    if OWNER.compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed).is_err() {
        return;
    }
    let mut p = NODE.load(Ordering::Relaxed);
    let hops_waiting = HOP_W.load(Ordering::Acquire) != HOP_R.load(Ordering::Relaxed);
    let due = force || hops_waiting || now_local.saturating_sub(*addr_of!(LAST_PASS_US)) >= POLL_EVERY_US;
    if p.is_null() && alloc {
        p = alloc_node();
        if !p.is_null() {
            BeatNode::init_in_place(p, 0);
            NODE.store(p, Ordering::Release);
        }
    }
    if !p.is_null() && due {
        LAST_PASS_US = now_local;
        run(&mut *p, now_local);
    }
    OWNER.store(false, Ordering::Release);
}

unsafe fn run(n: &mut BeatNode, now_local: i64) {
    let m = mesh_state();
    n.set_id(m.me);
    n.set_mesh(m.ok);
    match *addr_of!(APPLIED_OFF) {
        Some(a) if (m.off - a).abs() > STEP_DETECT_US => n.clock_step(m.off - a),
        _ => {}
    }
    APPLIED_OFF = Some(m.off);
    let now = now_local + m.off;
    // Packets.
    let mut r = RX_R.load(Ordering::Relaxed);
    let w = RX_W.load(Ordering::Acquire);
    while r != w {
        let s = &(*addr_of!(RX_Q))[r as usize % RXQ];
        n.rx(now, s.origin, &s.b[..s.len as usize]);
        r = r.wrapping_add(1);
        RX_R.store(r, Ordering::Release);
    }
    // Hops.
    let mut r = HOP_R.load(Ordering::Relaxed);
    let w = HOP_W.load(Ordering::Acquire);
    while r != w {
        let h = (*addr_of!(HOP_Q))[r as usize % HOPS];
        r = r.wrapping_add(1);
        HOP_R.store(r, Ordering::Release);
        n.feed(h.t, h.onset, h.low, h.level);
    }
    n.tick(now);
    // Outbound.
    let mut b = [0u8; MAX_BODY];
    while let Some(len) = n.pop_tx(&mut b) {
        let w = TX_W.load(Ordering::Relaxed);
        if w.wrapping_sub(TX_R.load(Ordering::Acquire)) as usize >= TXQ {
            DROPPED.fetch_add(1, Ordering::Relaxed);
            continue;
        }
        let s = &mut (*addr_of_mut!(TX_Q))[w as usize % TXQ];
        s.len = len as u8;
        s.b[..len].copy_from_slice(&b[..len]);
        TX_W.store(w.wrapping_add(1), Ordering::Release);
    }
    let s = Snap { r: *n.renderer(), off: m.off };
    if s != *addr_of!(SNAP) {
        seq_write(&SNAP_SEQ, addr_of_mut!(SNAP), s);
    }
    if now_local.saturating_sub(*addr_of!(DEBUG_AT_US)) >= DEBUG_EVERY_US {
        DEBUG_AT_US = now_local;
        seq_write(&DEBUG_SEQ, addr_of_mut!(DEBUG), Some((n.0.debug_view(now), m.off)));
    }
}

/// The node's latest debug view and the mesh offset (mesh - local µs) it was taken under:
/// any task, no lock (None with no node yet, or a write in progress on every try).
pub fn debug_peek() -> Option<(splanc_beat::node::DebugView, i64)> {
    // SAFETY: DEBUG is only written under DEBUG_SEQ's seqlock; seq_read copies it out.
    unsafe { seq_read(&DEBUG_SEQ, addr_of!(DEBUG)) }.flatten()
}

// -- the render task ------------------------------------------------------------------------

/// The beat at this frame (render task, under the player mutex): None while there is none.
///
/// # Safety
/// Render task only (it owns the last-good copy).
pub(crate) unsafe fn frame_out() -> Option<BeatOut> {
    if let Some(s) = seq_read(&SNAP_SEQ, addr_of!(SNAP)) {
        *addr_of_mut!(SNAP_LAST) = s;
    }
    let s = &*addr_of!(SNAP_LAST);
    s.r.out(raw_mono_us() + s.off)
}

/// The beat now, for diagnostics (get_audio, the MIC console): any task, no lock. Reads
/// the published snapshot without touching the render task's last-good copy; None while
/// there is no beat or a write was in progress on every try.
pub fn peek() -> Option<BeatOut> {
    // SAFETY: SNAP is only written under SNAP_SEQ's seqlock; seq_read copies it out.
    // raw_mono_us reads the monotonic clock (any task).
    let s = unsafe { seq_read(&SNAP_SEQ, addr_of!(SNAP)) }?;
    s.r.out(unsafe { raw_mono_us() } + s.off)
}

/// C: the beat for the console. `out` = {bpm, phase, conf, count}; `dropped` = ring drops.
/// Returns 0 with no node, 1 with a node but no beat yet, 2 with a beat.
///
/// # Safety
/// `out` points at 4 floats and `dropped` at a u32 (either may be null).
#[no_mangle]
pub unsafe extern "C" fn lm_beat_peek(out: *mut f32, dropped: *mut u32) -> i32 {
    let (active, d) = status();
    if !dropped.is_null() {
        *dropped = d;
    }
    if !active {
        return 0;
    }
    let Some(o) = peek() else { return 1 };
    if !out.is_null() {
        *out = o.bpm;
        *out.add(1) = o.phase;
        *out.add(2) = o.conf;
        *out.add(3) = o.count as f32;
    }
    2
}

/// Diagnostics: (node allocated, ring drops).
pub fn status() -> (bool, u32) {
    (!NODE.load(Ordering::Acquire).is_null(), DROPPED.load(Ordering::Relaxed))
}
