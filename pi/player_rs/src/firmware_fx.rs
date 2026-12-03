//! `player_host --engine firmware`: the ESP32 firmware's own effects layer
//! (`//firmware/player_app:player_ffi_host_player`, i.e. ffi.rs at the host
//! player's capacity profile) driven through its C ABI the way the firmware's
//! `main.cpp` drives it.
//!
//! The default host engine (`crate`'s `fx.rs`, `HostFx`) re-implements a subset
//! (one deck, no keypoints / crossfade / textures / stored-map dump). This one
//! runs the device's code itself, so a fixture driven by it serves everything
//! the device's effects layer does: two decks + crossfade, keypoints and their
//! blends, uniform commits, textures, the stored map, the agent manifest, and
//! scheduled (apply_at) changes. The voxel cube's Art-Net player relies on it.
//!
//! * Every client frame goes through `lm_player_handle` (sharded uploads are
//!   reassembled here first, like main.cpp's `process_upload_chunk`, and a seq'd
//!   live control update is answered with its `ControlAck`).
//! * Each render tick does what `render_once` does: the clock observe, the
//!   scheduled changes due (`lm_sched_apply`), then the first source that is
//!   active: the mapping pattern, the counting probe, the effect (update() once,
//!   shade() per mapped LED over its stored position, on the shared time base
//!   when one is set: `lm_fx_clock`), else dark.
//! * Effect output gets the colour-correction LUT + global brightness
//!   (`cc_apply`); the calibration patterns stay raw for the camera.
//!
//! ffi.rs keeps ONE player in process-global statics (as on the device), so
//! there is at most one [`FxEngine`] per process and every call into it holds
//! the engine's lock (the firmware's `player_mutex`).
//!
//! Resume after a restart ([`FxEngine::restore`]): the fixture's state persists
//! in a state directory exactly as the device keeps it in littlefs (main.cpp
//! `persist_if_upload` / `fs_begin_and_restore`), and is replayed through the
//! same decode path before the first frame renders. See [`FxEngine::restore`]
//! for what is kept and when.

use ledmapper_player_ffi as ffi;
use ledmapper_player_ffi::effect_store as fxs;
use ledmapper_player_ffi::kiosk_ffi;
use ledmapper_player_rs::server::FrameHandler;
use ledmapper_player_rs::state_file::Store;
use ledmapper_player_rs::wire::{to_wire, Rgb, RGB_ORDER};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// The LEDs the engine can hold (ffi.rs `FX_TOPO_CAP`, led_caps.bzl).
pub const MAX_LEDS: usize = ffi::FX_TOPO_CAP;

/// Reply buffer for `lm_player_handle`: a get_stored_map window or an effect's
/// uniform manifest is the largest reply (well under this).
const REPLY_CAP: usize = 256 * 1024;
/// ClientMessage / ServerMessage arm numbers this layer needs (main.cpp's kArm*).
const ARM_SUBMIT_MAP: u32 = 13;
const SMSG_RESULT_READY: i32 = 8;
const ARM_SUBMIT_TOPOLOGY: i32 = 16;
const ARM_SUBMIT_EFFECT: i32 = 21;
const ARM_SET_EFFECT: i32 = 22;
const ARM_SET_UNIFORMS: i32 = 23;
const ARM_SET_COLOR_CORRECTION: i32 = 30;
const ARM_SET_FIXTURE_POSE: i32 = 37;
const ARM_BLEND_KEYPOINTS: i32 = 44;
const SMSG_WELCOME: i32 = 1;
const SMSG_PLAYBACK_STATE: i32 = 13;
const SMSG_ERROR: i32 = 9;

/// The persisted files, named as on the device's littlefs (`/lfs/<name>`).
const F_MAP: &str = "map.pb";
const F_TOPO: &str = "topo.pb";
const F_EFFECT: &str = "fx.pb";
const F_SEL: &str = "fx_sel.pb";
const F_POSE: &str = "pose.pb";
/// The last committed set_color_correction frame (the device keeps the LUT it
/// builds from it, `/lfs/colorcorr.lut`).
const F_CC: &str = "cc.pb";

static TAKEN: AtomicBool = AtomicBool::new(false);

/// Who the player says it is (welcome + agent manifest).
pub struct Identity {
    /// Stable MAC-style id (`02:…`, locally administered); the app and agent key
    /// trust + saved state on it.
    pub mac: String,
    pub name: String,
    pub version: String,
    /// SHA-256 (lowercase hex) of the TLS certificate, for the manifest's pin.
    pub cert_sha256: String,
    /// Whether that certificate persists across restarts.
    pub cert_persisted: bool,
}

/// One rendered frame.
#[derive(Debug, PartialEq)]
pub struct Frame {
    /// The pixels in WIRE order: RGB, or the counting probe's own order.
    pub px: Vec<Rgb>,
    /// The absolute mapping-pattern frame shown, while a capture runs.
    pub seq: Option<u32>,
}

struct Upload {
    kind: u32,
    next_seq: u32,
    frame: Vec<u8>,
}

struct Inner {
    /// The last effect frame: a cancelled shade keeps its LED's previous colour.
    frame: Vec<Rgb>,
    fx_time_s: f32,
    fx_frame: u32,
    /// Previous effect frame (player-clock ms); None = the next one starts fresh.
    fx_last_ms: Option<i64>,
    cc_gen: Option<u32>,
    lut: Option<Box<[[u8; 256]; 3]>>,
    upload: Option<Upload>,
    out: Vec<u8>,
    /// The state directory (None: memory only, or not restored yet).
    store: Option<Arc<Store>>,
    /// The map id [`FxEngine::seed_map`] seeded (an Art-Net layout's voxels).
    seed_id: Option<String>,
    /// The colour-correction generation last seen (a commit is persisted).
    cc_seen: u32,
}

/// The firmware effects player. See the module docs.
pub struct FxEngine {
    inner: Mutex<Inner>,
    cert_sha256: String,
}

impl FxEngine {
    /// Initialise the (process-global) FFI player for `led_count` LEDs on one
    /// channel. Fails if an engine already exists or the count is past the cap.
    pub fn new(led_count: u32, id: &Identity) -> Result<Self, String> {
        if led_count as usize > MAX_LEDS {
            return Err(format!("{led_count} LEDs: the effects engine holds at most {MAX_LEDS}"));
        }
        if TAKEN.swap(true, Ordering::SeqCst) {
            return Err("one FxEngine per process (ffi.rs state is global)".into());
        }
        let cap = MAX_LEDS as u32;
        // SAFETY: the engine is the only user of the ffi.rs globals (TAKEN), and
        // every pointer is to a live, correctly sized buffer.
        unsafe {
            ffi::lm_player_init(led_count.max(1));
            ffi::lm_set_led_limits(cap, cap);
            ffi::lm_led_count_seed(0, led_count);
            ffi::lm_player_set_identity(id.mac.as_ptr(), id.mac.len(), id.name.as_ptr(), id.name.len());
            ffi::lm_player_set_build_info(core::ptr::null(), 0, false, id.version.as_ptr(), id.version.len());
            let state = "ready";
            ffi::lm_set_tls_info(
                state.as_ptr(),
                state.len(),
                id.cert_sha256.as_ptr(),
                id.cert_sha256.len(),
                id.cert_persisted,
            );
        }
        Ok(Self {
            inner: Mutex::new(Inner {
                frame: Vec::new(),
                fx_time_s: 0.0,
                fx_frame: 0,
                fx_last_ms: None,
                cc_gen: None,
                lut: None,
                upload: None,
                out: vec![0; REPLY_CAP],
                store: None,
                seed_id: None,
                cc_seen: 0,
            }),
            cert_sha256: id.cert_sha256.clone(),
        })
    }

    /// Store a map (positions in metres, LED `i` at `positions[i]`) as if the
    /// app had uploaded it: the same submit_map decode path, so get_stored_map,
    /// `led.uv`, the room frame etc. all see it.
    ///
    /// A seeded map is never persisted (the layout file is its source); call it
    /// before [`FxEngine::restore`], which keeps it unless the app replaced it.
    pub fn seed_map(&self, map_id: &str, positions: &[[f32; 3]]) -> Result<(), String> {
        let frame = submit_map_frame(map_id, positions);
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let (reply, arm) = dispatch(&mut g.out, &frame, 0, 0);
        reply.map_err(|e| e.to_string())?;
        match arm {
            Some(SMSG_RESULT_READY) => {
                g.seed_id = Some(map_id.to_string());
                Ok(())
            }
            _ => Err(format!("seeded map {map_id:?} ({} LEDs) was rejected", positions.len())),
        }
    }

    /// Persist the fixture's state under `dir` from now on, and first replay
    /// what an earlier run left there, before any frame renders (no black blip,
    /// no flash of a default): the device's boot (main.cpp `fs_begin_and_restore`).
    ///
    /// Kept, when, and as on the device (`persist_if_upload`), each file written
    /// power-loss safe (state_file.rs: temp + fsync + rename, checksummed):
    ///
    /// * `fx.pb`: every accepted deck-A submit_effect (a shared effect landing on
    ///   deck A included); it clears `fx_sel.pb`.
    ///   Deck B, the crossfade and textures are runtime-only, as on the device.
    /// * `fx_sel.pb`: the LATEST deck-A set_effect, set_uniforms unless it has
    ///   `commit: false` (a live preview or a ramp's intermediate steps), or the
    ///   target of a committed blend_keypoints, written once it and the live
    ///   controls have been quiet for 1.5 s.
    /// * `map.pb` / `topo.pb`: an accepted submit_map (which clears `topo.pb`) /
    ///   submit_topology from the app. A map [`FxEngine::seed_map`] seeded is not
    ///   persisted: the app's map is recorded with the seed it replaced and only
    ///   restored while the seed is the same (the same layout); a different
    ///   layout file wins, and the stale app map is dropped.
    /// * `pose.pb`: a set_fixture_pose unless `commit: false`.
    /// * `cc.pb`: a committed set_color_correction.
    /// * keypoints (`kp_<effect>.<n>`), through ffi.rs's keypoint store hooks,
    ///   like the device's littlefs hooks (without them save_keypoint answers
    ///   `no_store`).
    ///
    /// Not kept, as on the device: the output brightness (a restart comes back at
    /// full), uncommitted uniforms, deck B / crossfade, the shared time base.
    /// Nothing is persisted while a kiosk lock is on. A missing file is skipped;
    /// an unreadable, corrupt or rejected one is skipped with a log line.
    pub fn restore(&self, dir: PathBuf) {
        let store = Arc::new(Store::open(dir));
        *HOOK_STORE.lock().expect("hook store") = Some(store.clone());
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let inner = &mut *g;
        // SAFETY: under the engine lock; the hooks stay valid for the process.
        unsafe {
            ffi::lm_kp_set_store(Some(hook_read), Some(hook_write), Some(hook_remove));
        }
        let replay = |out: &mut Vec<u8>, name: &str, frame: &[u8]| -> bool {
            match dispatch(out, frame, 0, 0) {
                (Ok(_), Some(SMSG_ERROR)) | (Err(_), _) => {
                    eprintln!("player_host: restoring {name}: rejected by the effects engine; skipped");
                    false
                }
                (Ok(_), _) => true,
            }
        };
        let seed = inner.seed_id.clone().unwrap_or_default();
        if let Some(rec) = store.read(F_MAP) {
            match split_map_record(&rec) {
                Some((s, frame)) if s == seed => {
                    if replay(&mut inner.out, F_MAP, frame) {
                        eprintln!("player_host: restored the app's map ({} B)", frame.len());
                    }
                }
                Some((s, _)) => {
                    eprintln!(
                        "player_host: the app's map was over layout {s:?}, now {seed:?}: keeping the layout's map"
                    );
                    store.remove(F_MAP);
                    store.remove(F_TOPO);
                }
                None => eprintln!("player_host: ignoring {F_MAP}: malformed record"),
            }
        }
        // The topology (validated against the stored map's id), then the effect
        // over them, its selection / committed uniforms, the pose, the correction.
        for name in [F_TOPO, F_EFFECT, F_SEL, F_POSE, F_CC] {
            if let Some(frame) = store.read(name) {
                if replay(&mut inner.out, name, &frame) && name == F_EFFECT {
                    eprintln!("player_host: resumed the persisted effect ({} B)", frame.len());
                }
            }
        }
        // SAFETY: under the engine lock.
        inner.cc_seen = unsafe { ffi::lm_color_correction_gen() };
        inner.store = Some(store);
    }

    /// Whether a coalesced uniform save is still settling.
    pub fn state_settling(&self) -> bool {
        let g = self.inner.lock().expect("fx engine mutex poisoned");
        g.store.as_ref().is_some_and(|s| s.settle_pending())
    }

    /// Write everything queued (a settling save too) and wait for it.
    pub fn flush_state(&self) {
        let store = self.inner.lock().expect("fx engine mutex poisoned").store.clone();
        if let Some(s) = store {
            s.flush();
        }
    }

    /// Run one client frame, returning the encoded reply (None: fire-and-forget).
    pub fn handle(&self, frame: &[u8], recv_ms: i64, send_ms: i64) -> Result<Option<Vec<u8>>, &'static str> {
        if frame.is_empty() {
            return Err("decode");
        }
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let inner = &mut *g;
        let mut ch = ffi::LmUploadChunk { upload_id: 0, seq: 0, payload_off: 0, payload_len: 0, kind: 0, last: 0 };
        // SAFETY: `frame` and `ch` are live for the call.
        match unsafe { ffi::lm_parse_upload_chunk(frame.as_ptr(), frame.len(), &mut ch) } {
            1 => {
                let off = ch.payload_off as usize;
                let payload = &frame[off..off + ch.payload_len as usize];
                // Window 0 starts a fresh upload; any other must be the next in order
                // (a stale / out-of-order window drops the upload, like the firmware).
                if ch.seq == 0 {
                    inner.upload = Some(Upload { kind: ch.kind, next_seq: 0, frame: Vec::new() });
                }
                let up = match inner.upload.as_mut() {
                    Some(u) if u.next_seq == ch.seq && u.kind == ch.kind => u,
                    _ => {
                        inner.upload = None;
                        return Err("out-of-order upload window");
                    }
                };
                up.frame.extend_from_slice(payload);
                up.next_seq += 1;
                if ch.last == 0 {
                    // SAFETY: `out` is a live buffer of the given length.
                    let n = unsafe {
                        ffi::lm_encode_chunk_ack(ch.upload_id, ch.seq, inner.out.as_mut_ptr(), inner.out.len())
                    };
                    return encoded(&inner.out, n);
                }
                // The reassembled bytes are one whole ClientMessage (submit_map /
                // submit_topology / submit_effect): decode it in RAM.
                let whole = inner.upload.take().map(|u| u.frame).unwrap_or_default();
                run(inner, &whole, recv_ms, send_ms)
            }
            0 => run(inner, frame, recv_ms, send_ms),
            _ => Err("decode"),
        }
    }

    /// The agent discovery manifest (`GET /.well-known/splanc.json`).
    pub fn manifest(&self) -> Vec<u8> {
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let out = &mut g.out;
        let sha = &self.cert_sha256;
        // SAFETY: `out` and `sha` are live for the call; the bundle args are null.
        let n = unsafe {
            ffi::lm_agent_manifest(
                out.as_mut_ptr(),
                out.len(),
                sha.as_ptr(),
                sha.len(),
                core::ptr::null(),
                0,
                core::ptr::null(),
                0,
            )
        };
        if n > 0 {
            out[..n as usize].to_vec()
        } else {
            b"{}".to_vec()
        }
    }

    /// Render the frame at `now_ms` (the player clock the WS handler stamps
    /// frames with) for an `n`-LED output. The pixels come back in wire order.
    pub fn render(&self, now_ms: i64, n: usize) -> Frame {
        let mut g = self.inner.lock().expect("fx engine mutex poisoned");
        let inner = &mut *g;
        // SAFETY (every ffi call below): under the engine lock (the firmware's
        // player_mutex), with pointers to live locals of the documented sizes.
        unsafe {
            ffi::lm_clock_observe(now_ms);
            // Changes scheduled on the shared time base land at the frame boundary,
            // before anything below reads the effect / crossfade / brightness.
            ffi::lm_sched_apply(now_ms);
            ffi::lm_pattern_expire(now_ms);
        }
        let mut rgb = [0u8; 3];

        // 1. The mapping pattern (an explicit capture preempts any show).
        let (mut epoch_ms, mut bit_period_us, mut cycle_frames, mut count) = (0i64, 0u32, 0u32, 0u32);
        if unsafe { ffi::lm_pattern_timing(&mut epoch_ms, &mut bit_period_us, &mut cycle_frames, &mut count) } {
            inner.fx_last_ms = None;
            let since_us = (now_ms - epoch_ms).max(0) as u64 * 1000;
            let seq = (since_us / u64::from(bit_period_us.max(1))) as u32;
            // The ABSOLUTE frame: the rolling stride masks by it (the core reduces
            // it modulo cycle_frames for the code itself).
            let px = (0..count)
                .map(|i| {
                    let mut c = [0u8; 3];
                    unsafe { ffi::lm_pattern_color(i, seq, c.as_mut_ptr()) };
                    c
                })
                .collect();
            unsafe { ffi::lm_pattern_frame_shown(seq, (now_ms * 1000) as u32) };
            return Frame { px, seq: Some(seq) };
        }

        // 2. The counting probe, in its own wire order.
        if unsafe { ffi::lm_counting_color(0, rgb.as_mut_ptr()) } {
            inner.fx_last_ms = None;
            let mut order = [0u8; 3];
            unsafe { ffi::lm_counting_color_order(order.as_mut_ptr()) };
            let len = unsafe { ffi::lm_counting_len() }.max(1);
            let px = (0..len)
                .map(|i| {
                    let mut c = [0u8; 3];
                    unsafe { ffi::lm_counting_color(i, c.as_mut_ptr()) };
                    to_wire(c, order)
                })
                .collect();
            return Frame { px, seq: None };
        }

        // 3. The effect: update() once, then shade() over each stored position.
        if unsafe { ffi::lm_fx_active() } {
            // Effect time follows the wall clock; a fresh entry steps a nominal 33 ms.
            let dt_ms = inner.fx_last_ms.map_or(33, |l| (now_ms - l).max(0));
            inner.fx_last_ms = Some(now_ms);
            let mut dt_s = dt_ms as f32 / 1000.0;
            inner.fx_time_s += dt_s;
            // A shared time base (multi-fixture) pins effect time and dt to the
            // common epoch, exactly as the device computes them.
            let mut time_s = inner.fx_time_s;
            if unsafe { ffi::lm_fx_clock(now_ms, dt_ms as u32, &mut time_s, &mut dt_s) } {
                inner.fx_time_s = time_s;
            }
            let seq = inner.fx_frame;
            inner.fx_frame = inner.fx_frame.wrapping_add(1);
            let mapped = unsafe { ffi::lm_map_len() };
            if inner.frame.len() < n {
                inner.frame.resize(n, [0; 3]);
            }
            refresh_lut(inner);
            let bright = unsafe { ffi::lm_brightness_u8() };
            unsafe { ffi::lm_tex_present(now_ms as u32) };
            if unsafe { ffi::lm_fx_update(inner.fx_time_s, dt_s, seq, mapped) } {
                let (mut id, mut xyz) = (0u32, [0f32; 3]);
                for i in 0..mapped {
                    if !unsafe { ffi::lm_map_led(i, &mut id, xyz.as_mut_ptr()) } {
                        continue; // no position: the LED stays dark
                    }
                    if unsafe { ffi::lm_fx_shade(i, xyz[0], xyz[1], xyz[2], rgb.as_mut_ptr()) } {
                        let id = id as usize;
                        if id >= inner.frame.len() {
                            inner.frame.resize(id + 1, [0; 3]);
                        }
                        inner.frame[id] = cc_apply(inner.lut.as_deref(), bright, rgb);
                    }
                }
            }
            // Effects go out RGB (the controllers' order), as the earlier player did.
            return Frame { px: inner.frame.iter().map(|&c| to_wire(c, RGB_ORDER)).collect(), seq: None };
        }

        // 4. Idle: dark (and the next effect starts from a clean frame).
        inner.fx_last_ms = None;
        inner.frame.iter_mut().for_each(|c| *c = [0; 3]);
        Frame { px: vec![[0; 3]; n], seq: None }
    }
}

impl Drop for FxEngine {
    /// Unhook the stores and write out what is still settling (a clean exit;
    /// the process-global ffi.rs state stays taken: one engine per process).
    fn drop(&mut self) {
        // SAFETY: under the engine lock (we own the engine).
        let store = {
            let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            unsafe {
                ffi::lm_kp_set_store(None, None, None);
            }
            g.store.take()
        };
        HOOK_STORE.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(s) = store {
            s.flush();
        }
    }
}

impl FrameHandler for FxEngine {
    fn handle(&self, frame: &[u8], recv_ms: i64, send_ms: i64) -> Result<Option<Vec<u8>>, &'static str> {
        FxEngine::handle(self, frame, recv_ms, send_ms)
    }
    fn manifest(&self) -> Option<Vec<u8>> {
        Some(FxEngine::manifest(self))
    }
}

/// One whole client frame under the engine lock: handled, then persisted as the
/// device persists it (main.cpp `dispatch_plain` + `persist_if_upload`).
fn run(inner: &mut Inner, frame: &[u8], recv_ms: i64, send_ms: i64) -> Result<Option<Vec<u8>>, &'static str> {
    let Some(store) = inner.store.clone() else {
        return dispatch(&mut inner.out, frame, recv_ms, send_ms).0;
    };
    // SAFETY: `frame` is live for the call.
    let req = unsafe { ffi::lm_envelope_arm(frame.as_ptr(), frame.len()) };
    let (reply, arm) = dispatch(&mut inner.out, frame, recv_ms, send_ms);
    persist(inner, &store, frame, req, arm);
    reply
}

/// main.cpp `persist_if_upload` (plus its `poll_color_correction` and the live
/// controls' timestamp), after `frame` (arm `req`) was answered with arm `reply`
/// (the legacy reply, before a ControlAck swap: persistence keys on it).
fn persist(inner: &mut Inner, store: &Store, frame: &[u8], req: i32, reply: Option<i32>) {
    // SAFETY (every ffi call): under the engine lock, right after the handle.
    unsafe {
        if ffi::lm_last_was_live_control() {
            store.note_live();
        }
        let cc = ffi::lm_color_correction_gen();
        if cc != inner.cc_seen {
            inner.cc_seen = cc;
            if req == ARM_SET_COLOR_CORRECTION && ffi::lm_color_correction_commit() != 0 {
                store.write(F_CC, frame);
            }
        }
        // A locked kiosk persists nothing a visitor does.
        if kiosk_ffi::lm_kiosk_msg_locked() {
            return;
        }
        match (reply, req) {
            (Some(SMSG_RESULT_READY), ARM_SUBMIT_EFFECT) if ffi::lm_power_take_store() != 0 => {
                // A lamp-power transition effect: the host player doesn't run the
                // power transitions (main.cpp power_poll), so it isn't kept.
                eprintln!("player_host: a power transition effect isn't kept on the host player");
            }
            (Some(SMSG_RESULT_READY), r) if r == ARM_SUBMIT_MAP as i32 => {
                let seed = inner.seed_id.as_deref().unwrap_or("");
                store.write(F_MAP, &map_record(seed, frame));
                store.remove(F_TOPO); // the previous topology no longer matches
            }
            (Some(SMSG_RESULT_READY), ARM_SUBMIT_TOPOLOGY) => store.write(F_TOPO, frame),
            (Some(SMSG_RESULT_READY), ARM_SUBMIT_EFFECT)
                if ffi::lm_fx_last_deck() == 0 && !fxs::lm_fxs_last_was_store() =>
            {
                store.write(F_EFFECT, frame);
                store.remove(F_SEL); // the old effect's selection / uniforms
            }
            (Some(SMSG_WELCOME), ARM_SET_FIXTURE_POSE) if ffi::lm_fixture_pose_commit() => store.write(F_POSE, frame),
            (Some(SMSG_PLAYBACK_STATE), ARM_SET_EFFECT | ARM_SET_UNIFORMS) if ffi::lm_fx_last_deck() == 0 => {
                // commit: false is a live preview: not saved.
                if req == ARM_SET_UNIFORMS && !ffi::lm_set_uniforms_commit() {
                    return;
                }
                store.write_settled(F_SEL, frame);
            }
            (Some(SMSG_PLAYBACK_STATE), ARM_BLEND_KEYPOINTS) if ffi::lm_kp_commit() => {
                // Its TARGET, as a set_uniforms frame: a blend still morphing
                // persists where it is going.
                let mut buf = vec![0u8; 4096];
                let n = ffi::lm_kp_commit_frame(buf.as_mut_ptr(), buf.len());
                if n > 0 {
                    store.write_settled(F_SEL, &buf[..n as usize]);
                }
            }
            _ => {}
        }
    }
}

/// `map.pb`'s record: the seed map id it replaced (u16 LE length + bytes; empty:
/// none), then the submit_map frame. One file, so the two never disagree.
fn map_record(seed: &str, frame: &[u8]) -> Vec<u8> {
    let mut r = Vec::with_capacity(2 + seed.len() + frame.len());
    r.extend_from_slice(&(seed.len() as u16).to_le_bytes());
    r.extend_from_slice(seed.as_bytes());
    r.extend_from_slice(frame);
    r
}

fn split_map_record(rec: &[u8]) -> Option<(&str, &[u8])> {
    let n = u16::from_le_bytes(rec.get(..2)?.try_into().ok()?) as usize;
    let seed = std::str::from_utf8(rec.get(2..2 + n)?).ok()?;
    Some((seed, rec.get(2 + n..)?))
}

/// The state directory ffi.rs's keypoint store hooks read and write
/// (the hooks are plain C function pointers: no context argument).
static HOOK_STORE: Mutex<Option<Arc<Store>>> = Mutex::new(None);

fn hook_store() -> Option<Arc<Store>> {
    HOOK_STORE.lock().ok()?.clone()
}

/// A store file name from the hooks (`kp_xxxxxxxx.n`): plain
/// characters only, so it can never leave the state directory.
unsafe fn hook_name(name: *const u8, len: usize) -> Option<String> {
    if name.is_null() || len == 0 || len > 32 {
        return None;
    }
    let s = std::str::from_utf8(std::slice::from_raw_parts(name, len)).ok()?;
    let ok = !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.');
    ok.then(|| s.to_string())
}

/// KpRead: the bytes copied (at most `cap`), -1 when absent.
unsafe extern "C" fn hook_read(name: *const u8, len: usize, buf: *mut u8, cap: usize) -> i32 {
    let (Some(n), Some(s)) = (hook_name(name, len), hook_store()) else { return -1 };
    match s.read(&n) {
        Some(d) if !d.is_empty() && !buf.is_null() => {
            let k = d.len().min(cap);
            std::ptr::copy_nonoverlapping(d.as_ptr(), buf, k);
            k as i32
        }
        _ => -1,
    }
}

/// KpWrite: queued (the device defers it past the player mutex too).
unsafe extern "C" fn hook_write(name: *const u8, len: usize, buf: *const u8, n: usize) -> bool {
    let (Some(f), Some(s)) = (hook_name(name, len), hook_store()) else { return false };
    if buf.is_null() && n > 0 {
        return false;
    }
    s.write(&f, if n == 0 { &[] } else { std::slice::from_raw_parts(buf, n) });
    true
}

unsafe extern "C" fn hook_remove(name: *const u8, len: usize) {
    if let (Some(f), Some(s)) = (hook_name(name, len), hook_store()) {
        s.remove(&f);
    }
}

/// `lm_player_handle` into `out`, swapping a live update's reply for its
/// ControlAck the way the firmware transport does. Also the arm of the legacy
/// reply (before that swap), which persistence keys on.
fn dispatch(
    out: &mut [u8],
    frame: &[u8],
    recv_ms: i64,
    send_ms: i64,
) -> (Result<Option<Vec<u8>>, &'static str>, Option<i32>) {
    // SAFETY: under the engine lock; `frame` and `out` are live for the call.
    let n = unsafe { ffi::lm_player_handle(frame.as_ptr(), frame.len(), recv_ms, send_ms, out.as_mut_ptr(), out.len()) };
    let arm = if n > 0 { reply_arm(&out[..n as usize]) } else { None };
    if n > 0 {
        // SAFETY: as above.
        let ack = unsafe { ffi::lm_take_control_ack(out.as_mut_ptr(), out.len()) };
        if ack > 0 {
            return (Ok(Some(out[..ack as usize].to_vec())), arm);
        }
    }
    (encoded(out, n), arm)
}

fn encoded(out: &[u8], n: i32) -> Result<Option<Vec<u8>>, &'static str> {
    match n {
        n if n > 0 => Ok(Some(out[..n as usize].to_vec())),
        0 => Ok(None),
        -2 => Err("reply too large"),
        _ => Err("decode"),
    }
}

/// The ServerMessage arm (field number) of an encoded reply.
fn reply_arm(reply: &[u8]) -> Option<i32> {
    // SAFETY: `reply` is live for the call.
    let r = unsafe { ffi::lm_envelope_arm(reply.as_ptr(), reply.len()) };
    (r >= 0).then_some(r)
}

/// Rebuild the colour-correction LUT when the profile generation changes
/// (color_correction.h `build_lut`).
fn refresh_lut(inner: &mut Inner) {
    // SAFETY: under the engine lock; `p` holds the 6 floats the call writes.
    let gen = unsafe { ffi::lm_color_correction_gen() };
    if inner.cc_gen == Some(gen) {
        return;
    }
    inner.cc_gen = Some(gen);
    let mut p = [0f32; 6];
    unsafe { ffi::lm_color_correction_params(p.as_mut_ptr()) };
    inner.lut = Some(Box::new(build_lut([p[0], p[1], p[2]], [p[3], p[4], p[5]])));
}

/// `out[c][v] = clamp(ceil((v/255)^gamma[c] * 255 * min_lum / lum[c]), 0, 255)`.
pub fn build_lut(gamma: [f32; 3], luminance: [f32; 3]) -> [[u8; 256]; 3] {
    let min_lum = luminance.iter().copied().fold(f32::INFINITY, f32::min);
    let mut lut = [[0u8; 256]; 3];
    for c in 0..3 {
        let g = if gamma[c] > 0.0 { gamma[c] } else { 1.0 };
        let balance = if luminance[c] > 0.0 { min_lum / luminance[c] } else { 1.0 };
        for (v, out) in lut[c].iter_mut().enumerate() {
            let y = ((v as f32 / 255.0).powf(g) * 255.0 * balance).ceil();
            *out = y.clamp(0.0, 255.0) as u8;
        }
    }
    lut
}

/// LUT then brightness (`Rgb::nscale8`: scale / 256), as the firmware's cc_apply.
fn cc_apply(lut: Option<&[[u8; 256]; 3]>, bright: u8, rgb: [u8; 3]) -> Rgb {
    let mut c = match lut {
        Some(l) => [l[0][rgb[0] as usize], l[1][rgb[1] as usize], l[2][rgb[2] as usize]],
        None => rgb,
    };
    if bright < 255 {
        for v in &mut c {
            *v = ((u16::from(*v) * u16::from(bright)) >> 8) as u8;
        }
    }
    c
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

fn len_field(out: &mut Vec<u8>, field: u32, body: &[u8]) {
    varint(out, u64::from((field << 3) | 2));
    varint(out, body.len() as u64);
    out.extend_from_slice(body);
}

/// `ClientMessage{submit_map{map{map_id, units, frame, led_count, leds[{id, xyz}]}}}`,
/// hand-encoded: the generated bindings' repeated-field capacity is far below a
/// voxel display's LED count.
pub fn submit_map_frame(map_id: &str, positions: &[[f32; 3]]) -> Vec<u8> {
    let mut map = Vec::with_capacity(positions.len() * 34 + 64);
    len_field(&mut map, 1, map_id.as_bytes());
    len_field(&mut map, 3, b"meters");
    len_field(&mut map, 4, b"gravity_leveled");
    varint(&mut map, 5 << 3);
    varint(&mut map, positions.len() as u64);
    let (mut led, mut xyz) = (Vec::with_capacity(40), Vec::with_capacity(24));
    for (i, p) in positions.iter().enumerate() {
        led.clear();
        xyz.clear();
        varint(&mut led, 1 << 3);
        varint(&mut led, i as u64);
        for v in p {
            xyz.extend_from_slice(&f64::from(*v).to_le_bytes());
        }
        len_field(&mut led, 2, &xyz);
        len_field(&mut map, 6, &led);
    }
    let mut submit = Vec::with_capacity(map.len() + 8);
    len_field(&mut submit, 1, &map);
    let mut frame = Vec::with_capacity(submit.len() + 8);
    len_field(&mut frame, ARM_SUBMIT_MAP, &submit);
    frame
}
