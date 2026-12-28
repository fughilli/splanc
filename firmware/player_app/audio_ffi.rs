//! The microphone (docs/design/audio.md): the C ABI the capture side
//! (audio_i2s.cpp) drives, the hop handoff to the loop task, the `audio_*`
//! uniform-pool values, the onset feed for the mesh beat tracker, and get_audio.
//!
//! **RAM only while something listens.** Every byte lives in one block the capture
//! side allocates ([`lm_audio_block_size`]), hands over in [`lm_audio_begin`] and takes
//! back with [`lm_audio_end`]; boards without a mic never call them, and this module's
//! statics are a pointer and a few words. The capture runs only while an effect reads the
//! sound or the beat, or an app asks for it ([`note_use`], [`lm_audio_wanted`]): the mesh
//! needs the memory otherwise.
//!
//! **Threads.**
//! - The capture task owns [`Block::pipe`] and the producer end of the hop ring
//!   ([`lm_audio_feed`]): the features are computed there, off the loop task.
//! - The loop task drains the ring under the player mutex ([`lm_audio_drain`]),
//!   stamps each hop on mesh time, keeps the newest hop for the pool and get_audio,
//!   and feeds the beat tracker.
//! - The render task reads the newest hop under the same mutex (uniform_pool.rs).
//!
//! **Mesh time.** mesh_ffi.rs (loop task) reports mesh time − local time on each
//! tick ([`lm_mesh_time_offset`]); a hop's local capture µs plus that offset is its
//! mesh µs. With no mesh (or a stale report) the hop keeps local time and
//! `mesh_time` reads false.

use core::ffi::c_char;
#[cfg(feature = "host_store")]
use core::ptr::addr_of_mut;
use core::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, Ordering};

use ledmapper_audio::ring::HopRing;
use ledmapper_audio::{Hop, Pipeline, BANDS, BAND_EDGES_HZ, FS, HOP};

use super::{client_arm, heap_spare, write_arm, CArm, PbOut};

/// ServerMessage.audio_state.
const ARM_AUDIO_STATE: u32 = 79;
/// ServerMessage.audio_pcm (raw samples; telemetry_ffi.rs).
const ARM_AUDIO_PCM: u32 = 88;
/// Hops in flight between the capture task and the loop task (160 ms).
const RING: usize = 16;
/// get_audio history (640 ms).
pub const FRAMES: usize = 64;
pub const FRAME_BYTES: usize = 12;
/// No hop for this long: not running (the pool stops writing, get_audio says so).
const STALE_US: i64 = 500_000;
/// A mesh-time report older than this is not trusted.
const MESH_STALE_US: i64 = 2_000_000;

/// Loop-task state (under the player mutex).
struct LoopSide {
    latest: Hop,
    have: bool,
    /// Local µs of the newest hop's ingestion.
    last_ingest_us: i64,
    ingest_age_us: u32,
    frames: [[u8; FRAME_BYTES]; FRAMES],
    /// Hops ingested (= the newest frame's seq).
    seq: u32,
    mesh_time: bool,
}

/// Everything, in the capture side's heap block.
pub struct Block {
    pipe: Pipeline,
    ring: HopRing<RING>,
    capture_hz: u32,
    mic: [u8; 16],
    mic_len: u8,
    cycles: Option<unsafe extern "C" fn() -> u32>,
    // Capture-task counters (read anywhere).
    hops: AtomicU32,
    cycles_sum: AtomicU32,
    cycles_n: AtomicU32,
    hop_cycles: AtomicU32,
    overflows: AtomicU32,
    clipped: AtomicU32,
    lp: LoopSide,
}

const BLOCK_INIT: Block = Block {
    pipe: Pipeline::new(2 * FS, 0),
    ring: HopRing::new(),
    capture_hz: 2 * FS,
    mic: [0; 16],
    mic_len: 0,
    cycles: None,
    hops: AtomicU32::new(0),
    cycles_sum: AtomicU32::new(0),
    cycles_n: AtomicU32::new(0),
    hop_cycles: AtomicU32::new(0),
    overflows: AtomicU32::new(0),
    clipped: AtomicU32::new(0),
    lp: LoopSide {
        latest: Hop {
            seq: 0,
            t_local_us: 0,
            t_valid: false,
            level: 0.0,
            peak: 0.0,
            bands: [0.0; BANDS],
            onset: 0.0,
            flux: 0.0,
            low_flux: 0.0,
            level_dbfs: 0.0,
            peak_dbfs: 0.0,
            band_dbfs: [0.0; BANDS],
            floor_dbfs: 0.0,
            ceil_dbfs: 0.0,
            clipped: false,
        },
        have: false,
        last_ingest_us: 0,
        ingest_age_us: 0,
        frames: [[0; FRAME_BYTES]; FRAMES],
        seq: 0,
        mesh_time: false,
    },
};

/// The capture stops this long after the last use (an effect change, an app's next poll).
const IDLE_MS: u32 = 5_000;
/// The board has a microphone: its name (NUL-terminated), null without one.
static PRESENT: AtomicPtr<c_char> = AtomicPtr::new(core::ptr::null_mut());
/// Something used the sound since the last [`lm_audio_wanted`].
static USED: AtomicBool = AtomicBool::new(false);
/// Loop task: when that was (ms, wrapping; 0 = not lately).
static USED_MS: AtomicU32 = AtomicU32::new(0);

/// An effect reads the sound or the beat, or an app asked for them: any task.
#[inline]
pub(crate) fn note_use() {
    if MIC {
        USED.store(true, Ordering::Relaxed);
    }
}

/// C ABI over [`note_use`] (the MIC console).
#[no_mangle]
pub extern "C" fn lm_audio_note_use() {
    note_use()
}

/// This board has a microphone called `mic` (NUL-terminated, never freed): apps are told so
/// whether or not it is capturing.
#[no_mangle]
pub extern "C" fn lm_audio_present(mic: *const c_char) {
    PRESENT.store(mic as *mut c_char, Ordering::Release);
}

/// Whether the capture should run now: used within the last [`IDLE_MS`]. Loop task.
#[no_mangle]
pub extern "C" fn lm_audio_wanted(now_ms: u32) -> bool {
    if USED.load(Ordering::Relaxed) {
        USED.store(false, Ordering::Relaxed);
        USED_MS.store(now_ms.max(1), Ordering::Relaxed);
    }
    let at = USED_MS.load(Ordering::Relaxed);
    let wanted = at != 0 && now_ms.wrapping_sub(at) < IDLE_MS;
    if !wanted {
        USED_MS.store(0, Ordering::Relaxed);
    }
    wanted
}

/// The capture has ended: forget the block and return it for the caller to free (null
/// without one), and free the beat's.
///
/// # Safety
/// Loop task, player mutex held (the render task reads the block under it), the capture task
/// gone.
#[no_mangle]
pub unsafe extern "C" fn lm_audio_end() -> *mut u8 {
    AUDIO_LIVE.store(false, Ordering::Release);
    let p = BLOCK.load(Ordering::Acquire);
    BLOCK.store(core::ptr::null_mut(), Ordering::Release);
    OVERFLOW.store(false, Ordering::Relaxed);
    super::beat_ffi::mic_stopped();
    p as *mut u8
}

static BLOCK: AtomicPtr<Block> = AtomicPtr::new(core::ptr::null_mut());
/// The driver reported a DMA overflow: the capture task re-anchors its clock.
static OVERFLOW: AtomicBool = AtomicBool::new(false);
/// The newest hop is fresh: lm_fx_update / the pool may use it.
pub static AUDIO_LIVE: AtomicBool = AtomicBool::new(false);

// Mesh time − local time (loop task only: mesh_ffi.rs ticks there, and the drain).
static mut MESH_OFF_US: i64 = 0;
static mut MESH_STATE: u32 = 0;
static mut MESH_AT_US: i64 = i64::MIN;

/// Whether this image is for a board with a microphone (BUILD.bazel player_ffi_listen): the
/// others leave the microphone's replies out.
pub(crate) const MIC: bool = cfg!(any(lm_beat_listen, test, feature = "host_store"));

#[inline(always)]
fn block() -> Option<&'static mut Block> {
    if !MIC {
        return None;
    }
    let p = BLOCK.load(Ordering::Acquire);
    // SAFETY: lm_audio_begin's block. lm_audio_end takes it back on the loop task, with the
    // capture task gone and the player mutex held, so no reader is inside; each field has
    // one writer context (see the module doc).
    (!p.is_null()).then(|| unsafe { &mut *p })
}

/// Bytes the capture side must allocate for [`lm_audio_begin`].
#[no_mangle]
pub extern "C" fn lm_audio_block_size() -> usize {
    core::mem::size_of::<Block>()
}

/// Its alignment.
#[no_mangle]
pub extern "C" fn lm_audio_block_align() -> usize {
    core::mem::align_of::<Block>()
}

/// Take the block and start. `capture_hz`: 32000 (decimated) or 16000;
/// `mic_delay_us`: the part's own latency; `mic`: its name (NUL-terminated);
/// `cycles`: a free-running CPU cycle counter (optional, for hop_cycles).
/// False (block untouched) on a bad size, alignment or rate, or while it has one.
///
/// # Safety
/// Loop task (or boot), player mutex held, no capture task; `mem` is `len` writable bytes,
/// not freed before [`lm_audio_end`] returns them.
#[no_mangle]
pub unsafe extern "C" fn lm_audio_begin(
    mem: *mut u8,
    len: usize,
    capture_hz: u32,
    mic_delay_us: i32,
    mic: *const c_char,
    cycles: Option<unsafe extern "C" fn() -> u32>,
) -> bool {
    if mem.is_null()
        || len < lm_audio_block_size()
        || (mem as usize) % lm_audio_block_align() != 0
        || !(capture_hz == FS || capture_hz == 2 * FS)
        || !BLOCK.load(Ordering::Acquire).is_null()
    {
        return false;
    }
    let p = mem as *mut Block;
    p.write(BLOCK_INIT);
    let b = &mut *p;
    b.pipe.configure(capture_hz, mic_delay_us as i64);
    b.capture_hz = capture_hz;
    b.cycles = cycles;
    if !mic.is_null() {
        let mut n = 0;
        while n < b.mic.len() && *mic.add(n) != 0 {
            b.mic[n] = *mic.add(n) as u8;
            n += 1;
        }
        b.mic_len = n as u8;
    }
    BLOCK.store(p, Ordering::Release);
    true
}

/// One DMA buffer of raw 32-bit slots (mono), read at local µs `t_read_us`.
/// Returns the hops it completed. Capture task only.
///
/// # Safety
/// `slots` points at `n` readable i32.
#[no_mangle]
pub unsafe extern "C" fn lm_audio_feed(slots: *const i32, n: usize, t_read_us: i64) -> u32 {
    let Some(b) = block() else { return 0 };
    if slots.is_null() {
        return 0;
    }
    // Load + store, not swap: no atomic read-modify-write on the C3.
    if OVERFLOW.load(Ordering::Acquire) {
        OVERFLOW.store(false, Ordering::Release);
        b.pipe.resync();
    }
    let c0 = b.cycles.map(|f| f());
    let mut made = 0u32;
    let ring = &b.ring;
    let pcm = pcm_enter();
    b.pipe.feed_tapped(
        core::slice::from_raw_parts(slots, n),
        Some(t_read_us),
        |h| {
            ring.push(h);
            made += 1;
        },
        |s| {
            if let Some(r) = pcm {
                pcm_put(r, s);
            }
        },
    );
    if let Some(r) = pcm {
        pcm_anchor(r, t_read_us);
        pcm_leave();
    }
    if let (Some(f), Some(c0)) = (b.cycles, c0) {
        let dc = f().wrapping_sub(c0);
        let s = b.cycles_sum.load(Ordering::Relaxed).wrapping_add(dc);
        let k = b.cycles_n.load(Ordering::Relaxed) + made;
        // Publish a mean per hop every 32 hops.
        if k >= 32 {
            b.hop_cycles.store(s / k, Ordering::Relaxed);
            b.cycles_sum.store(0, Ordering::Relaxed);
            b.cycles_n.store(0, Ordering::Relaxed);
        } else {
            b.cycles_sum.store(s, Ordering::Relaxed);
            b.cycles_n.store(k, Ordering::Relaxed);
        }
    }
    b.hops.store(b.hops.load(Ordering::Relaxed).wrapping_add(made), Ordering::Relaxed);
    b.clipped.store(b.pipe.clipped_samples(), Ordering::Relaxed);
    made
}

/// The I2S driver dropped DMA buffers (its queue overflowed): any context, ISR included.
#[no_mangle]
pub extern "C" fn lm_audio_overflow() {
    OVERFLOW.store(true, Ordering::Release);
    if let Some(b) = block() {
        b.overflows.store(b.overflows.load(Ordering::Relaxed).wrapping_add(1), Ordering::Relaxed);
    }
}

/// Mesh time − local time, µs, and the mesh time state as reported (`SyncReport`: 0
/// unsynced, 1 forming, 2 synced, 3 degraded: synced, no quorum lately), on each mesh tick.
///
/// # Safety
/// Loop task (mesh_ffi.rs ns_mesh_tick), like every reader.
#[no_mangle]
pub unsafe extern "C" fn lm_mesh_time_offset(mesh_minus_local_us: i64, state: u32, now_us: i64) {
    MESH_OFF_US = mesh_minus_local_us;
    MESH_STATE = state;
    MESH_AT_US = now_us;
}

/// Local µs → mesh µs, and whether that is real mesh time (a synced mesh reported
/// within [`MESH_STALE_US`]); local µs + the last known offset otherwise.
///
/// # Safety
/// Loop task.
pub(crate) unsafe fn mesh_time_us(local_us: i64, now_us: i64) -> (i64, bool) {
    let fresh = now_us.saturating_sub(MESH_AT_US) <= MESH_STALE_US;
    (local_us + MESH_OFF_US, fresh && MESH_STATE >= 2)
}

/// CONTRACT with the mesh beat tracker (docs/design/audio.md §5): one call per hop,
/// in order, on the loop task under the player mutex. `t_mesh_us`: the instant the
/// hop describes on mesh time (local time when `mesh_time` is false in get_audio);
/// `onset`: spectral flux, dB/bin, half-wave rectified over all bins 62 Hz-8 kHz;
/// `low_flux`: the same below 200 Hz; `level`: the AGC'd level 0..1.
///
/// Feeds the leaderless beat tracker (beat_ffi.rs, docs/design/beat-mesh.md).
#[inline]
fn beat_feed(t_mesh_us: i64, onset: f32, low_flux: f32, level: f32) {
    super::beat_ffi::feed_onset(t_mesh_us, onset, low_flux, level);
    #[cfg(feature = "host_store")]
    // SAFETY: the host tests' recorder; loop task only.
    unsafe {
        let r = &mut *addr_of_mut!(BEAT_FEED_LOG);
        if r.1 < r.0.len() {
            r.0[r.1] = (t_mesh_us, onset, low_flux, level);
            r.1 += 1;
        }
    }
}

/// Host tests: the first 256 beat_feed calls (t_mesh_us, onset, low_flux, level), count.
#[cfg(feature = "host_store")]
pub static mut BEAT_FEED_LOG: ([(i64, f32, f32, f32); 256], usize) = ([(0, 0.0, 0.0, 0.0); 256], 0);

fn q8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// Drain the capture task's hops: newest values for the pool, the get_audio history,
/// the beat tracker. `now_us`: local µs (esp_timer).
///
/// # Safety
/// Loop task, player mutex held.
#[no_mangle]
pub unsafe extern "C" fn lm_audio_drain(now_us: i64) {
    let Some(b) = block() else { return };
    let lp = &mut b.lp;
    while let Some(h) = b.ring.pop() {
        lp.seq = lp.seq.wrapping_add(1);
        let f = &mut lp.frames[lp.seq as usize % FRAMES];
        f[0] = q8(h.level);
        f[1] = q8(h.peak);
        for i in 0..BANDS {
            f[2 + i] = q8(h.bands[i]);
        }
        f[10] = q8(h.onset);
        f[11] = h.clipped as u8;
        lp.latest = h;
        lp.have = true;
        lp.last_ingest_us = now_us;
        if h.t_valid {
            lp.ingest_age_us = now_us.saturating_sub(h.t_local_us).clamp(0, u32::MAX as i64) as u32;
            let (_, mesh) = mesh_time_us(h.t_local_us, now_us);
            lp.mesh_time = mesh;
            // The beat stamps on its own view of the mesh clock (the one it re-expresses
            // its state in when the clock steps), so the two can never disagree.
            let t = super::beat_ffi::mesh_time_us(h.t_local_us);
            #[cfg(lm_beat_listen)]
            let (flux, low, level) = super::lab::hop(t, h.flux, h.low_flux, h.level);
            #[cfg(not(lm_beat_listen))]
            let (flux, low, level) = (h.flux, h.low_flux, h.level);
            beat_feed(t, flux, low, level);
        }
    }
    AUDIO_LIVE.store(lp.have && now_us.saturating_sub(lp.last_ingest_us) <= STALE_US, Ordering::Release);
}

/// The newest hop while audio is live (the pool's `audio_*` values).
///
/// # Safety
/// Under the player mutex.
pub(crate) unsafe fn live_hop() -> Option<Hop> {
    note_use();
    if !AUDIO_LIVE.load(Ordering::Acquire) {
        return None;
    }
    block().map(|b| b.lp.latest)
}

/// The console's status line: `u` = {hops, ingested seq, overflows, clipped samples,
/// dropped hops, hop cycles, running, mesh_time}, `f` = {level dBFS, peak dBFS, floor dBFS,
/// flux, low flux, level, onset}. False with no mic.
///
/// # Safety
/// Loop task, player mutex held; `u` and `f` writable for 8 and 7 values.
#[no_mangle]
pub unsafe extern "C" fn lm_audio_status(u: *mut u32, f: *mut f32, now_us: i64) -> bool {
    let Some(b) = block() else { return false };
    if u.is_null() || f.is_null() {
        return false;
    }
    let lp = &b.lp;
    let running = lp.have && now_us.saturating_sub(lp.last_ingest_us) <= STALE_US;
    let uv = [
        b.hops.load(Ordering::Relaxed),
        lp.seq,
        b.overflows.load(Ordering::Relaxed),
        b.clipped.load(Ordering::Relaxed),
        b.ring.dropped(),
        b.hop_cycles.load(Ordering::Relaxed),
        running as u32,
        lp.mesh_time as u32,
    ];
    let h = &lp.latest;
    let fv = [h.level_dbfs, h.peak_dbfs, h.floor_dbfs, h.flux, h.low_flux, h.level, h.onset];
    core::ptr::copy_nonoverlapping(uv.as_ptr(), u, uv.len());
    core::ptr::copy_nonoverlapping(fv.as_ptr(), f, fv.len());
    true
}

// -- protocol -----------------------------------------------------------------

trait PbExt {
    fn float(&mut self, field: u32, v: f32);
    fn floats(&mut self, field: u32, vs: &[f32]);
}

impl PbExt for PbOut<'_> {
    fn float(&mut self, field: u32, v: f32) {
        if v != 0.0 {
            self.fixed32(field, v.to_bits());
        }
    }
    fn floats(&mut self, field: u32, vs: &[f32]) {
        let mut tmp = [0u8; 4 * (BANDS + 1)];
        let n = vs.len().min(BANDS + 1);
        for (i, v) in vs[..n].iter().enumerate() {
            tmp[4 * i..4 * i + 4].copy_from_slice(&v.to_le_bytes());
        }
        self.bytes(field, &tmp[..4 * n]);
    }
}

/// The microphone's name, up to the `mic` field's 16 bytes (empty without one).
fn mic_name<'a>() -> &'a [u8] {
    let p = PRESENT.load(Ordering::Acquire);
    if p.is_null() {
        return &[];
    }
    // SAFETY: NUL-terminated and never freed (lm_audio_present).
    unsafe {
        let mut n = 0;
        while n < 16 && *p.add(n) != 0 {
            n += 1;
        }
        core::slice::from_raw_parts(p as *const u8, n)
    }
}

fn write_state(w: &mut PbOut, b: Option<&Block>, since: u32, now_us: i64) {
    let Some(b) = b else {
        // A microphone that isn't capturing: present, not running.
        let name = mic_name();
        if !name.is_empty() {
            w.uint(1, 1);
            w.bytes(3, name);
            w.uint(4, FS as u64);
        }
        return;
    };
    let lp = &b.lp;
    w.uint(1, 1);
    let running = lp.have && now_us.saturating_sub(lp.last_ingest_us) <= STALE_US;
    if running {
        w.uint(2, 1);
    }
    if b.mic_len > 0 {
        w.bytes(3, &b.mic[..b.mic_len as usize]);
    }
    w.uint(4, FS as u64);
    w.uint(5, b.capture_hz as u64);
    w.uint(6, (HOP as u64 * 1_000_000) / FS as u64);
    w.uint(7, lp.seq as u64);
    // The frames after `since` (or the newest FRAMES), oldest first.
    let held = (lp.seq as usize).min(FRAMES);
    let want = if since == 0 { held } else { (lp.seq.wrapping_sub(since) as usize).min(held) };
    if want > 0 {
        w.uint(8, want as u64);
        // Written straight from the ring (no 768 B copy on loopTask's stack).
        w.key(9, 2);
        w.varint((want * FRAME_BYTES) as u64);
        for i in 0..want {
            let s = lp.seq.wrapping_sub((want - 1 - i) as u32);
            for &b in &lp.frames[s as usize % FRAMES] {
                w.byte(b);
            }
        }
    }
    w.uint(10, FRAME_BYTES as u64);
    let h = &lp.latest;
    if lp.have {
        w.float(11, h.level);
        w.float(12, h.peak);
        w.floats(13, &h.bands);
        w.float(14, h.onset);
        w.float(15, h.level_dbfs);
        w.float(16, h.peak_dbfs);
        w.float(17, h.floor_dbfs);
        w.float(18, h.ceil_dbfs);
        w.floats(19, &h.band_dbfs);
        w.float(20, h.flux);
        w.float(21, h.low_flux);
    }
    w.floats(22, &BAND_EDGES_HZ);
    w.uint(23, b.clipped.load(Ordering::Relaxed) as u64);
    w.uint(24, b.overflows.load(Ordering::Relaxed) as u64);
    w.uint(25, b.ring.dropped() as u64);
    w.uint(26, b.hops.load(Ordering::Relaxed) as u64);
    w.uint(27, b.hop_cycles.load(Ordering::Relaxed) as u64);
    if lp.mesh_time {
        w.uint(28, 1);
    }
    w.uint(29, lp.ingest_age_us as u64);
    // The beat as the renderer sees it (its published snapshot, read without a lock).
    let (active, dropped) = super::beat_ffi::status();
    if active {
        w.uint(34, 1);
        if let Some(o) = super::beat_ffi::peek() {
            w.float(30, o.bpm);
            w.float(31, o.phase);
            w.uint(32, o.count as u64);
            w.float(33, o.conf);
        }
    }
    w.uint(35, dropped as u64);
}

/// A telemetry push (telemetry_ffi.rs): audio_state with the hops after `since`, and the
/// newest seq (the next push's `since`). (0, since) when there is no microphone or no new
/// hop.
///
/// # Safety
/// Loop task, player mutex held.
pub(crate) unsafe fn push_audio(since: u32, now_us: i64, out: *mut u8, out_cap: usize) -> (i32, u32) {
    note_use();
    let Some(b) = block() else { return (0, since) };
    let seq = b.lp.seq;
    if since != 0 && seq == since {
        return (0, since);
    }
    let b = &*b;
    (write_arm(out, out_cap, ARM_AUDIO_STATE, |w| write_state(w, Some(b), since, now_us)), seq)
}

// -- raw samples (telemetry_ffi's audio_pcm pushes; the agent's record_audio) ---------

/// Raw-sample ring: 0.5 s at FS, mu-law. On the heap only while an app streams raw samples
/// ([`pcm_enable`]). The capture task writes; the loop task reads. Slots the producer has
/// lapped are detected and skipped (the reader re-checks `head` after copying), so a slow
/// reader sees a gap, never mixed data. Zeroed is a fresh stream.
const PCM_N: u32 = 8192;
struct PcmRing {
    buf: core::cell::UnsafeCell<[u8; PCM_N as usize]>,
    /// Samples written since streaming started (producer).
    head: AtomicU32,
    /// Samples read (consumer).
    tail: AtomicU32,
    /// Where the stream is in time: after the capture task's last read, `head` stood at
    /// `anchor_idx` and the read returned at local µs `anchor_t` (low 32 bits; the reader
    /// restores the rest from its own clock). A seqlock pairs the two.
    anchor_seq: AtomicU32,
    anchor_idx: AtomicU32,
    anchor_t: AtomicU32,
}

/// The ring, published to the capture task. Loop task: made, retired and freed.
static PCM: AtomicPtr<PcmRing> = AtomicPtr::new(core::ptr::null_mut());
/// A retired ring the capture task was still inside: freed by a later [`pcm_reap`].
static PCM_OLD: AtomicPtr<PcmRing> = AtomicPtr::new(core::ptr::null_mut());
/// The capture task is inside the ring.
static PCM_BUSY: AtomicBool = AtomicBool::new(false);

/// The capture task's ring for one read: null while nothing streams. Sequentially consistent
/// against [`pcm_reap`]: either this sees no ring, or that sees the flag.
fn pcm_enter<'a>() -> Option<&'a PcmRing> {
    PCM_BUSY.store(true, Ordering::SeqCst);
    // SAFETY: not freed while PCM_BUSY.
    let p = unsafe { PCM.load(Ordering::SeqCst).as_ref() };
    if p.is_none() {
        PCM_BUSY.store(false, Ordering::SeqCst);
    }
    p
}
fn pcm_leave() {
    PCM_BUSY.store(false, Ordering::SeqCst);
}

/// G.711 mu-law of a 16-bit sample (the standard encoder: bias 0x84, clip 32635).
pub fn mulaw(s: i16) -> u8 {
    const BIAS: i32 = 0x84;
    let mut x = s as i32;
    let sign = if x < 0 { 0x80 } else { 0 };
    if x < 0 {
        x = -x;
    }
    x = x.min(32635) + BIAS;
    let exp = (31 - (x as u32).leading_zeros()) as i32 - 7; // 0..=7
    let mant = (x >> (exp + 3)) & 0x0f;
    !(sign | (exp << 4) | mant) as u8
}

/// Its inverse (tests; the host decoders mirror it).
pub fn mulaw_decode(u: u8) -> i16 {
    let u = !u as i32;
    let exp = (u >> 4) & 7;
    let mant = u & 0x0f;
    let x = (((mant << 3) + 0x84) << exp) - 0x84;
    (if u & 0x80 != 0 { -x } else { x }) as i16
}

#[inline]
fn pcm_put(r: &PcmRing, s: i16) {
    let h = r.head.load(Ordering::Relaxed);
    // SAFETY: the producer's slot (one producer, the capture task; one consumer, the loop
    // task, which discards it if it read it mid-write).
    unsafe { (*r.buf.get())[(h % PCM_N) as usize] = mulaw(s) };
    r.head.store(h.wrapping_add(1), Ordering::Release);
}

fn pcm_anchor(r: &PcmRing, t_read_us: i64) {
    let s = r.anchor_seq.load(Ordering::Relaxed);
    r.anchor_seq.store(s.wrapping_add(1), Ordering::Release);
    r.anchor_idx.store(r.head.load(Ordering::Relaxed), Ordering::Relaxed);
    r.anchor_t.store(t_read_us as u32, Ordering::Relaxed);
    r.anchor_seq.store(s.wrapping_add(2), Ordering::Release);
}

/// Local µs of sample `idx` (from the last anchor), or None mid-write on every try.
fn pcm_time_of(r: &PcmRing, idx: u32, now_us: i64) -> Option<i64> {
    for _ in 0..4 {
        let s = r.anchor_seq.load(Ordering::Acquire);
        if s & 1 != 0 {
            continue;
        }
        let (ai, at) = (r.anchor_idx.load(Ordering::Relaxed), r.anchor_t.load(Ordering::Relaxed));
        if r.anchor_seq.load(Ordering::Acquire) != s {
            continue;
        }
        let t_anchor = now_us - (now_us as u32).wrapping_sub(at) as i64;
        // The newest sample of a read is ~its return time; earlier ones are 1/FS apart.
        return Some(t_anchor - (ai.wrapping_sub(idx) as i32 as i64) * 1_000_000 / FS as i64);
    }
    None
}

/// Start (from the next sample, counting from 0) or stop streaming raw samples. False: the
/// heap can't spare the ring (heap_spare.rs), nothing streams. Loop task.
pub(crate) fn pcm_enable(on: bool) -> bool {
    let p = PCM.load(Ordering::Relaxed);
    if !p.is_null() {
        // At most one waits: a new ring is made only once the last one is freed.
        PCM_OLD.store(p, Ordering::Relaxed);
        PCM.store(core::ptr::null_mut(), Ordering::SeqCst);
    }
    pcm_reap();
    if !on {
        return true;
    }
    if !PCM_OLD.load(Ordering::Relaxed).is_null() || !heap_spare::room_for::<PcmRing>(true) {
        return false;
    }
    let p = heap_spare::alloc::<PcmRing>();
    if p.is_null() {
        return false;
    }
    // SAFETY: a fresh block; all-zero is a valid ring.
    unsafe { core::ptr::write_bytes(p, 0, 1) };
    PCM.store(p, Ordering::SeqCst);
    true
}

/// Free a retired ring once the capture task is out of it. Loop task, every pass.
pub(crate) fn pcm_reap() {
    let p = PCM_OLD.load(Ordering::Relaxed);
    if !p.is_null() && !PCM_BUSY.load(Ordering::SeqCst) {
        PCM_OLD.store(core::ptr::null_mut(), Ordering::Relaxed);
        // SAFETY: unpublished, and nobody is inside it.
        unsafe { heap_spare::free(p) };
    }
}

/// An audio_pcm push of the samples not yet sent (at most what fits): its length and the
/// tail to commit once sent ([`pcm_commit`]); (0, _) with nothing new.
///
/// # Safety
/// Loop task; `out` writable for `out_cap`.
pub(crate) unsafe fn push_pcm(out: *mut u8, out_cap: usize) -> (i32, u32) {
    note_use();
    const MAX: u32 = 1600; // 100 ms, 1.6 KB: inside the 2 KB reply buffer and TCP window
    let Some(ring) = PCM.load(Ordering::Relaxed).as_ref() else { return (0, 0) };
    let mut tmp = [0u8; MAX as usize];
    let h = ring.head.load(Ordering::Acquire);
    let mut t = ring.tail.load(Ordering::Relaxed);
    if h.wrapping_sub(t) > PCM_N {
        t = h.wrapping_sub(PCM_N);
    }
    let n = h.wrapping_sub(t).min(MAX);
    if n == 0 {
        return (0, t);
    }
    let buf = &*ring.buf.get();
    for i in 0..n {
        tmp[i as usize] = buf[(t.wrapping_add(i) % PCM_N) as usize];
    }
    // Anything the producer lapped while we copied is suspect: drop it from the front.
    let h2 = ring.head.load(Ordering::Acquire);
    let skip = h2.wrapping_sub(PCM_N).wrapping_sub(t);
    let skip = if (skip as i32) > 0 { skip.min(n) } else { 0 };
    let first = t.wrapping_add(skip);
    let end = t.wrapping_add(n);
    if skip == n {
        return (0, end);
    }
    let body = &tmp[skip as usize..n as usize];
    let t_mesh = pcm_time_of(ring, first, super::clock_ffi::raw_mono_us()).map(super::beat_ffi::mesh_time_us);
    (
        write_arm(out, out_cap, ARM_AUDIO_PCM, |w| {
            w.uint(1, first as u64);
            w.uint(2, FS as u64);
            w.bytes(3, body);
            if let Some(t) = t_mesh {
                w.uint(5, t as u64);
            }
        }),
        end,
    )
}

/// lab/mini-field: the samples not yet handed out (at most 100 ms): their first index, its
/// mesh time, and the mu-law bytes. False when nothing streams.
#[cfg(lm_beat_listen)]
pub(crate) fn lab_pcm(f: impl FnOnce(u32, i64, &[u8])) -> bool {
    note_use();
    // SAFETY: the loop task's; only it frees the ring.
    let Some(ring) = (unsafe { PCM.load(Ordering::Relaxed).as_ref() }) else { return false };
    let h = ring.head.load(Ordering::Acquire);
    let mut t = ring.tail.load(Ordering::Relaxed);
    if h.wrapping_sub(t) > PCM_N {
        t = h.wrapping_sub(PCM_N);
    }
    let n = h.wrapping_sub(t).min(480);
    if n < 160 {
        return true;
    }
    let mut tmp = [0u8; 480];
    // SAFETY: as push_pcm.
    let buf = unsafe { &*ring.buf.get() };
    for i in 0..n {
        tmp[i as usize] = buf[(t.wrapping_add(i) % PCM_N) as usize];
    }
    // SAFETY: esp_timer is up.
    let now = unsafe { super::clock_ffi::raw_mono_us() };
    let m = pcm_time_of(ring, t, now).map_or(0, super::beat_ffi::mesh_time_us);
    f(t, m, &tmp[..n as usize]);
    ring.tail.store(t.wrapping_add(n), Ordering::Relaxed);
    true
}

/// The push [`push_pcm`] built was sent: advance past it.
pub(crate) fn pcm_commit(end: u32) {
    // SAFETY: the loop task's; only it frees the ring.
    if let Some(r) = unsafe { PCM.load(Ordering::Relaxed).as_ref() } {
        r.tail.store(end, Ordering::Relaxed);
    }
}

/// Whether this board has a microphone (capturing or not).
pub(crate) fn has_mic() -> bool {
    MIC && (!PRESENT.load(Ordering::Acquire).is_null() || block().is_some())
}

/// get_audio -> audio_state, zero-copy into `out`. `now_us`: local µs.
///
/// # Safety
/// Loop task, player mutex held.
pub(crate) unsafe fn handle_get_audio(frame: &[u8], now_us: i64, out: *mut u8, out_cap: usize) -> i32 {
    let since = match client_arm(frame) {
        Some(CArm::GetAudio(m)) => m.since_seq(),
        _ => 0,
    };
    note_use();
    let b = block().map(|b| &*b);
    write_arm(out, out_cap, ARM_AUDIO_STATE, |w| write_state(w, b, since, now_us))
}

#[cfg(test)]
mod pcm_ring_tests {
    use super::*;

    /// The ring exists only while streaming, and is freed only with the capture task out of it.
    #[test]
    fn lives_while_streaming_and_outlives_a_capture_in_progress() {
        let have = || !PCM.load(Ordering::Relaxed).is_null();
        assert!(!have() && pcm_enter().is_none());

        heap_spare::TEST_ROOM.store(false, Ordering::Relaxed);
        assert!(!pcm_enable(true) && !have(), "no room: refused");
        heap_spare::TEST_ROOM.store(true, Ordering::Relaxed);

        assert!(pcm_enable(true) && have());
        let r = pcm_enter().expect("streaming");
        pcm_put(r, 1000);
        // Stopped during a capture read: unpublished, kept until the read is over.
        assert!(pcm_enable(false) && !have());
        pcm_put(r, -1000);
        assert_eq!(r.head.load(Ordering::Relaxed), 2);
        assert!(!pcm_enable(true), "not while the old one is in use");
        assert!(!PCM_OLD.load(Ordering::Relaxed).is_null());
        pcm_leave();
        pcm_reap();
        assert!(PCM_OLD.load(Ordering::Relaxed).is_null());

        // A new stream counts from 0.
        assert!(pcm_enable(true));
        assert_eq!(pcm_enter().unwrap().head.load(Ordering::Relaxed), 0);
        pcm_leave();
        assert!(pcm_enable(false) && !have() && PCM_OLD.load(Ordering::Relaxed).is_null());
    }
}

#[cfg(test)]
mod mulaw_tests {
    use super::{mulaw, mulaw_decode};

    #[test]
    fn mulaw_round_trips_within_its_step() {
        // G.711 reference points.
        assert_eq!(mulaw(0), 0xff);
        assert_eq!(mulaw(-1), 0x7f);
        assert_eq!(mulaw(32767), 0x80);
        assert_eq!(mulaw(-32768), 0x00);
        for s in (-32768i32..=32767).step_by(7) {
            let s = s as i16;
            let d = mulaw_decode(mulaw(s)) as i32;
            // The step doubles per segment: 1/16 of the magnitude plus the bias region.
            let tol = (s as i32).abs() / 16 + 8;
            assert!((d - s as i32).abs() <= tol.max(8) + 4, "{s} -> {d}");
        }
    }
}
