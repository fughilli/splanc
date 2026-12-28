//! The beat (docs/design/beat-mesh.md): the audio front end's onsets in, the mesh's `BEAT`
//! port in and out, and the `audio_bpm` / `audio_beat_phase` / `audio_beat` /
//! `audio_beat_conf` uniforms out, around one [`splanc_beat::Node`].
//!
//! **Who calls what.**
//! - The loop task: [`feed_onset`] per 10 ms microphone hop (audio_ffi.rs `lm_audio_drain`),
//!   stamped with [`mesh_time_us`]; the mesh (mesh_ffi.rs, C6 builds) [`lm_beat_poll`] every
//!   tick with the mesh clock's offset, [`lm_beat_rx`] per `BEAT` packet, [`lm_beat_tx`] to
//!   drain what to send; the diagnostics.
//! - The render task: only [`frame_out`] (uniform_pool.rs), under the player mutex. The
//!   renderer (a small `Copy` value) is published to it through a seqlock, as the sensor and
//!   clock snapshots are.
//!
//! **No RAM until there is a beat to use.** Everything here (the node, the rings, the
//! snapshots) is one heap block, [`Beat`]; the statics are a pointer and a few flags.
//! - A microphone allocates it with its first hop, until its capture stops ([`mic_stopped`]).
//! - Without one, a fixture allocates it only while an effect reads the beat's uniforms
//!   ([`frame_out`]) and a neighbour sends one, and only if the heap can spare it
//!   ([`heap_spare`]): else the effect runs on without a beat and the mesh asks again every
//!   [`RETRY_MS`]. It is freed when no effect has read it for [`IDLE_MS`], or the mesh ends.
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
use crate::heap_spare;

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
/// A fixture without a microphone keeps its block this long after an effect last read the beat.
const IDLE_MS: u32 = 5_000;
/// ...and asks for one again this long after the heap had no room.
const RETRY_MS: u32 = 5_000;

// -- the block -------------------------------------------------------------------------------

/// Made and freed by the loop task.
static BEAT: AtomicPtr<Beat> = AtomicPtr::new(core::ptr::null_mut());
/// The render task is inside the block: it is not freed meanwhile.
static IN_RENDER: AtomicBool = AtomicBool::new(false);
/// An effect read the beat since the mesh's last poll.
static WANTED: AtomicBool = AtomicBool::new(false);
/// Loop task only: a packet arrived since the last poll; when an effect last wanted the beat
/// and when to ask for RAM again (ms, wrapping; 0 = never / now); bodies dropped for a full
/// ring (diagnostics).
static HAVE_RX: AtomicBool = AtomicBool::new(false);
static WANTED_MS: AtomicU32 = AtomicU32::new(0);
static RETRY_AT_MS: AtomicU32 = AtomicU32::new(0);
static DROPPED: AtomicU32 = AtomicU32::new(0);
/// Loop task only, with a microphone only: the mesh's last word, for the hops before the block
/// is made, so the first one is already on mesh time.
static mut MIC_MESH: Mesh = Mesh { off: 0, ok: false, me: 0 };

/// Everything the beat needs, on the heap. Zeroed is valid but for the node, `applied_off`
/// and the renderers, which [`create`] writes. The loop task's, but for `snap` (seqlocked)
/// and `snap_last` (the render task's).
struct Beat {
    node: BeatNode,
    /// A microphone feeds it: kept until its capture stops ([`mic_stopped`]).
    fed: bool,
    mesh: Mesh,
    /// The mesh offset the node runs on.
    applied_off: Option<i64>,
    last_pass_us: i64,
    rx: Ring<RXQ>,
    tx: Ring<TXQ>,
    snap_seq: AtomicU32,
    snap: Snap,
    /// The last snapshot the render task read whole.
    snap_last: Snap,
}

/// Bodies on their way between the mesh and the node.
struct Ring<const N: usize> {
    q: [Body; N],
    w: u32,
    r: u32,
}

impl<const N: usize> Ring<N> {
    /// False (and counted) when full.
    fn push(&mut self, origin: u16, b: &[u8]) -> bool {
        if self.w.wrapping_sub(self.r) as usize >= N || b.len() > MAX_BODY {
            DROPPED.store(DROPPED.load(Ordering::Relaxed).wrapping_add(1), Ordering::Relaxed);
            return false;
        }
        let s = &mut self.q[self.w as usize % N];
        s.origin = origin;
        s.len = b.len() as u8;
        s.b[..b.len()].copy_from_slice(b);
        self.w = self.w.wrapping_add(1);
        true
    }
    fn front(&self) -> Option<&Body> {
        (self.r != self.w).then(|| &self.q[self.r as usize % N])
    }
    fn pop(&mut self) {
        self.r = self.r.wrapping_add(1);
    }
}

/// Free the block. False: the render task is inside; the next poll tries again. (Sequentially
/// consistent against [`frame_out`]: either it sees no block, or this sees its flag.)
unsafe fn release(p: *mut Beat) -> bool {
    BEAT.store(core::ptr::null_mut(), Ordering::SeqCst);
    if IN_RENDER.load(Ordering::SeqCst) {
        BEAT.store(p, Ordering::SeqCst);
        return false;
    }
    heap_spare::free(p);
    true
}

/// Allocate and publish the block; null when the heap has none.
unsafe fn create() -> *mut Beat {
    let p = heap_spare::alloc::<Beat>();
    if p.is_null() {
        return p;
    }
    core::ptr::write_bytes(p, 0, 1);
    BeatNode::init_in_place(addr_of_mut!((*p).node), 0);
    addr_of_mut!((*p).applied_off).write(None);
    let none = Snap { r: Renderer::new(), off: 0 };
    addr_of_mut!((*p).snap).write(none);
    addr_of_mut!((*p).snap_last).write(none);
    BEAT.store(p, Ordering::SeqCst);
    p
}

// -- packets ---------------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Body {
    origin: u16,
    len: u8,
    b: [u8; MAX_BODY],
}

const RXQ: usize = 8;
const TXQ: usize = 4;

// -- seqlocked values -----------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Mesh {
    /// Mesh time − esp_timer (µs); 0 without mesh time.
    off: i64,
    ok: bool,
    me: u16,
}

/// The renderer and the mesh offset it runs on, published together: a frame never pairs a
/// clock re-anchored for a step with the offset from before it, or the other way round.
#[derive(Clone, Copy, PartialEq)]
struct Snap {
    r: Renderer,
    off: i64,
}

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

// -- the audio contract ---------------------------------------------------------------------

/// Mesh time (µs) at esp_timer instant `local_us`: what [`feed_onset`] wants its hops
/// stamped with. Without a mesh (or before the first hop) it is `local_us`. Loop task.
pub fn mesh_time_us(local_us: i64) -> i64 {
    let p = BEAT.load(Ordering::Relaxed);
    if p.is_null() {
        // SAFETY: the loop task's.
        return if STREAMS > 0 { local_us + unsafe { MIC_MESH.off } } else { local_us };
    }
    // SAFETY: the loop task's field, and only it frees the block.
    local_us + unsafe { (*p).mesh.off }
}

/// C ABI over [`mesh_time_us`].
#[no_mangle]
pub extern "C" fn lm_beat_mesh_time_us(local_us: i64) -> i64 {
    mesh_time_us(local_us)
}

/// The audio contract: one 10 ms hop, captured at mesh time `t_mesh_us` (latency-
/// compensated), its half-wave-rectified spectral flux over all bands (`onset`) and below
/// ~200 Hz (`low_flux`), and its loudness 0..1 (`level`). Loop task; never blocks. Nothing
/// in a build whose node only follows its neighbours ([`STREAMS`] 0).
pub fn feed_onset(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32) {
    if STREAMS == 0 {
        return;
    }
    // SAFETY: the loop task's block.
    unsafe {
        let mut p = BEAT.load(Ordering::Relaxed);
        if p.is_null() {
            p = create();
            if p.is_null() {
                return;
            }
            (*p).mesh = MIC_MESH;
        }
        (*p).fed = true;
        run(p, raw_mono_us(), Some((t_mesh_us, onset, low_flux, level)));
    }
}

/// The microphone's capture has stopped: free the block it fed. (An effect that still reads
/// the beat gets one again from a neighbour's packets, [`keep_or_free`].)
///
/// # Safety
/// Loop task, player mutex held (so [`frame_out`] is not running).
pub(crate) unsafe fn mic_stopped() {
    let p = BEAT.load(Ordering::Relaxed);
    if !p.is_null() && (*p).fed {
        (*p).fed = false;
        release(p);
    }
}

/// Bytes the beat allocates for a microphone's hops (its capture's memory check).
#[no_mangle]
pub extern "C" fn lm_beat_block_size() -> usize {
    if STREAMS > 0 { core::mem::size_of::<Beat>() } else { 0 }
}

/// C ABI over [`feed_onset`].
#[no_mangle]
pub extern "C" fn lm_beat_feed_onset(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32) {
    feed_onset(t_mesh_us, onset, low_flux, level)
}

// -- the mesh's side ------------------------------------------------------------------------

/// The mesh's tick: mesh time is `local + mesh_minus_local_us` while `mesh_ok` (a member with
/// mesh time), this node is `me` (0: the mesh has ended). Runs the node.
///
/// # Safety
/// Loop task only.
#[no_mangle]
pub unsafe extern "C" fn lm_beat_poll(now_local_us: i64, mesh_minus_local_us: i64, mesh_ok: bool, me: u16) {
    let rx = HAVE_RX.load(Ordering::Relaxed);
    HAVE_RX.store(false, Ordering::Relaxed);
    let mesh = Mesh { off: if mesh_ok { mesh_minus_local_us } else { 0 }, ok: mesh_ok, me };
    if STREAMS > 0 {
        MIC_MESH = mesh;
    }
    let p = keep_or_free((now_local_us / 1000) as u32, mesh_ok, me, rx);
    if p.is_null() {
        return;
    }
    (*p).mesh = mesh;
    if rx || now_local_us.saturating_sub((*p).last_pass_us) >= POLL_EVERY_US {
        run(p, now_local_us, None);
    }
}

/// Without a microphone: the block while an effect reads the beat on a mesh (made when a
/// neighbour sends one and there is room), freed otherwise. The block, or null.
unsafe fn keep_or_free(now_ms: u32, mesh_ok: bool, me: u16, rx: bool) -> *mut Beat {
    let p = BEAT.load(Ordering::Relaxed);
    if !p.is_null() && (*p).fed {
        return p;
    }
    if WANTED.load(Ordering::Relaxed) {
        WANTED.store(false, Ordering::Relaxed);
        WANTED_MS.store(now_ms.max(1), Ordering::Relaxed);
    }
    let at = WANTED_MS.load(Ordering::Relaxed);
    let wanted = at != 0 && now_ms.wrapping_sub(at) < IDLE_MS;
    if !wanted {
        WANTED_MS.store(0, Ordering::Relaxed);
    }
    if !p.is_null() {
        let keep = (wanted && me != 0) || !release(p);
        return if keep { p } else { core::ptr::null_mut() };
    }
    let retry = RETRY_AT_MS.load(Ordering::Relaxed);
    if !(wanted && mesh_ok && rx) || (retry != 0 && (now_ms.wrapping_sub(retry) as i32) < 0) {
        return p;
    }
    let p = if heap_spare::room_for::<Beat>(false) { create() } else { p };
    RETRY_AT_MS.store(if p.is_null() { now_ms.wrapping_add(RETRY_MS).max(1) } else { 0 }, Ordering::Relaxed);
    p
}

/// One `BEAT` packet from `origin`. With no block yet it is lost: the poll that follows makes
/// one if an effect wants the beat, and the neighbour's next packet comes in 250 ms.
///
/// # Safety
/// Loop task only; `body` points at `len` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_beat_rx(origin: u16, body: *const u8, len: u32) {
    if body.is_null() || len == 0 || len as usize > MAX_BODY {
        return;
    }
    HAVE_RX.store(true, Ordering::Relaxed);
    let p = BEAT.load(Ordering::Relaxed);
    if !p.is_null() {
        (*p).rx.push(origin, core::slice::from_raw_parts(body, len as usize));
        #[cfg(lm_beat_listen)]
        crate::lab::packet(Some(origin), core::slice::from_raw_parts(body, len as usize));
    }
}

/// The next body to broadcast one hop on `BEAT` (`MeshStack::send_local`): its length, or
/// 0 if there is none (or `cap` is too small).
///
/// # Safety
/// Loop task only; `out` points at `cap` bytes.
#[no_mangle]
pub unsafe extern "C" fn lm_beat_tx(out: *mut u8, cap: u32) -> u32 {
    let p = BEAT.load(Ordering::Relaxed);
    if p.is_null() || out.is_null() {
        return 0;
    }
    let tx = &mut (*p).tx;
    let Some(s) = tx.front() else { return 0 };
    let n = s.len as usize;
    if n > cap as usize {
        return 0;
    }
    core::ptr::copy_nonoverlapping(s.b.as_ptr(), out, n);
    #[cfg(lm_beat_listen)]
    crate::lab::packet(None, &s.b[..n]);
    tx.pop();
    n as u32
}

// -- a pass ---------------------------------------------------------------------------------

/// Apply a mesh clock step, the packets waiting, a microphone hop (mesh time, onset, low flux,
/// level) and the timers; queue what the node sends; publish its renderer.
unsafe fn run(p: *mut Beat, now_local: i64, hop: Option<(i64, f32, f32, f32)>) {
    (*p).last_pass_us = now_local;
    let Mesh { off, ok, me } = (*p).mesh;
    let n = &mut *addr_of_mut!((*p).node);
    n.set_id(me);
    n.set_mesh(ok);
    match (*p).applied_off {
        Some(a) if (off - a).abs() > STEP_DETECT_US => n.clock_step(off - a),
        _ => {}
    }
    (*p).applied_off = Some(off);
    let now = now_local + off;
    let rx = &mut *addr_of_mut!((*p).rx);
    while let Some(s) = rx.front() {
        n.rx(now, s.origin, &s.b[..s.len as usize]);
        rx.pop();
    }
    if STREAMS > 0 {
        if let Some((t, onset, low, level)) = hop {
            n.feed(t, onset, low, level);
        }
    }
    n.tick(now);
    let mut b = [0u8; MAX_BODY];
    while let Some(len) = n.pop_tx(&mut b) {
        (*addr_of_mut!((*p).tx)).push(me, &b[..len]);
    }
    let s = Snap { r: *n.renderer(), off };
    if s != *addr_of!((*p).snap) {
        seq_write(&(*p).snap_seq, addr_of_mut!((*p).snap), s);
    }
}

/// The node's debug view now, and the mesh offset (mesh - local µs) it is taken under. Loop
/// task; None without a node.
pub fn debug_peek() -> Option<(splanc_beat::node::DebugView, i64)> {
    crate::audio_ffi::note_use();
    let p = BEAT.load(Ordering::Relaxed);
    if p.is_null() {
        return None;
    }
    // SAFETY: the loop task's block.
    unsafe { (*p).applied_off.map(|off| ((*p).node.0.debug_view(raw_mono_us() + off), off)) }
}

/// lab/mini-field: the node itself, its mesh offset and the ring drops. Loop task.
#[cfg(lm_beat_listen)]
pub(crate) fn lab_view(f: impl FnOnce(&splanc_beat::node::Node<STREAMS>, i64, u32)) {
    let p = BEAT.load(Ordering::Relaxed);
    if p.is_null() {
        return;
    }
    // SAFETY: the loop task's block.
    unsafe {
        if let Some(off) = (*p).applied_off {
            f(&*addr_of!((*p).node.0), off, DROPPED.load(Ordering::Relaxed));
        }
    }
}

/// lab/mini-field: the mesh offset of the last [`frame_out`]. Render task.
#[cfg(lm_beat_listen)]
pub(crate) unsafe fn frame_off() -> Option<i64> {
    IN_RENDER.store(true, Ordering::SeqCst);
    let p = BEAT.load(Ordering::SeqCst);
    let off = if p.is_null() { None } else { Some((*addr_of!((*p).snap_last)).off) };
    IN_RENDER.store(false, Ordering::SeqCst);
    off
}

// -- the render task ------------------------------------------------------------------------

/// The beat at this frame (render task, under the player mutex): None while there is none.
///
/// # Safety
/// Render task only (it owns the last-good copy).
pub(crate) unsafe fn frame_out() -> Option<BeatOut> {
    WANTED.store(true, Ordering::Relaxed);
    crate::audio_ffi::note_use();
    IN_RENDER.store(true, Ordering::SeqCst);
    let p = BEAT.load(Ordering::SeqCst);
    let out = if p.is_null() {
        None
    } else {
        if let Some(s) = seq_read(&(*p).snap_seq, addr_of!((*p).snap)) {
            (*p).snap_last = s;
        }
        let s = &*addr_of!((*p).snap_last);
        s.r.out(raw_mono_us() + s.off)
    };
    IN_RENDER.store(false, Ordering::SeqCst);
    out
}

/// The beat now, for diagnostics (get_audio, the MIC console), without touching the render
/// task's last-good copy. Loop task.
pub fn peek() -> Option<BeatOut> {
    let p = BEAT.load(Ordering::Relaxed);
    if p.is_null() {
        return None;
    }
    // SAFETY: the loop task writes `snap`, and only it frees the block.
    unsafe {
        let s = addr_of!((*p).snap).read();
        s.r.out(raw_mono_us() + s.off)
    }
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

/// Diagnostics: (block allocated, ring drops).
pub fn status() -> (bool, u32) {
    (!BEAT.load(Ordering::Relaxed).is_null(), DROPPED.load(Ordering::Relaxed))
}
